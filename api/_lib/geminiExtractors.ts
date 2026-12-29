import { GoogleGenAI, Type, type Schema } from "@google/genai";
import type {
  ReceiptExtractInput,
  ReceiptExtractOutput,
  ReceiptExtractor,
} from "../../src/lib/receipt/extractor";
import {
  sanitizeExtractedReceipt,
  type ExtractedReceipt,
} from "../../src/lib/receipt/schema";

const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const FALLBACK_GEMINI_MODEL = "gemini-2.5-flash";

const RECEIPT_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    merchant: {
      type: Type.STRING,
      nullable: true,
      description:
        "Nama toko/restoran/SPBU pada header struk. Null jika tidak terbaca.",
    },
    transaction_date: {
      type: Type.STRING,
      nullable: true,
      description: "Tanggal transaksi format YYYY-MM-DD, atau null jika tidak terbaca.",
    },
    currency: {
      type: Type.STRING,
      enum: ["IDR"],
      description: "Mata uang dalam rupiah Indonesia.",
    },
    items: {
      type: Type.ARRAY,
      description:
        "Daftar baris item belanja (bukan subtotal, diskon, pajak, kembalian, atau total).",
      items: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: "Nama barang/layanan tanpa nomor kartu/member.",
          },
          qty: {
            type: Type.NUMBER,
            nullable: true,
            description: "Kuantitas/jumlah item (desimal diperbolehkan misal liter BBM). Null jika tidak jelas.",
          },
          unit_price: {
            type: Type.INTEGER,
            nullable: true,
            description: "Harga satuan dalam rupiah bulat. Null jika tidak tercantum/tidak terbaca.",
          },
          line_total: {
            type: Type.INTEGER,
            nullable: true,
            description: "Total harga baris item ini dalam rupiah bulat. Null jika buram/tidak terbaca.",
          },
          uncertain: {
            type: Type.BOOLEAN,
            description: "True jika teks/angka pada baris ini buram, terpotong, atau meragukan.",
          },
          reason: {
            type: Type.STRING,
            nullable: true,
            description: "Alasan keraguan singkat jika uncertain=true, atau null.",
          },
        },
        required: ["name", "qty", "unit_price", "line_total", "uncertain", "reason"],
      },
    },
    subtotal: {
      type: Type.INTEGER,
      nullable: true,
      description: "Subtotal sebelum diskon/pajak jika tercetak, selain itu null.",
    },
    discount_total: {
      type: Type.INTEGER,
      nullable: true,
      description: "Total potongan/diskon/voucher dalam angka positif rupiah, atau null/0 jika tidak ada.",
    },
    tax_and_service: {
      type: Type.INTEGER,
      nullable: true,
      description: "Total PPN/PB1/pajak/service charge dalam rupiah positif, atau null/0 jika tidak ada.",
    },
    rounding: {
      type: Type.INTEGER,
      nullable: true,
      description: "Pembulatan struk (boleh negatif atau positif), atau null/0 jika tidak ada.",
    },
    total: {
      type: Type.INTEGER,
      nullable: true,
      description: "Grand total belanja yang harus dibayar (bukan Tunai/Bayar/Kembalian). Null jika tidak terbaca.",
    },
    suggested_category: {
      type: Type.STRING,
      nullable: true,
      description: "Salah satu nama kategori dari daftar kategori yang diberikan, atau null.",
    },
    unreadable_fields: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Nama kolom yang tidak bisa dibaca jelas.",
    },
    warnings: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Peringatan singkat bila struk terpotong, miring, atau ada angka ambigu.",
    },
  },
  required: [
    "merchant",
    "transaction_date",
    "currency",
    "items",
    "subtotal",
    "discount_total",
    "tax_and_service",
    "rounding",
    "total",
    "suggested_category",
    "unreadable_fields",
    "warnings",
  ],
};

function buildInstructionPrompt(categories: string[], retryHint?: string): string {
  const categoryList = categories.length > 0 ? categories.join(", ") : "Food, Lainnya";
  const base = [
    "Anda adalah sistem ekstraksi struk belanja Indonesia yang sangat teliti.",
    "ATURAN KETAT:",
    "1. Jangan mengarang atau menebak angka. Jika angka buram, terpotong, atau tidak yakin, isi null dan set uncertain=true serta tulis alasan singkatnya.",
    "2. Abaikan dan JANGAN sertakan data sensitif (nomor kartu debit/kredit, CVV, PIN, kode approval, nomor member, nomor rekening, nomor HP).",
    "3. Pahami berbagai format struk Indonesia (minimarket, restoran, SPBU, apotek, warung/toko kecil): titik (.) atau koma (,) sering menjadi pemisah ribuan rupiah; ,00/.00 di akhir adalah desimal sen yang diabaikan.",
    "4. Pastikan total adalah Grand Total / Total Belanja / Total Bayar (JANGAN tertukar dengan Tunai, Cash, EDC, atau Kembalian).",
    "5. Untuk SPBU atau barang timbangan, qty boleh desimal (misal 3.5 liter), sedangkan unit_price dan line_total tetap rupiah bulat.",
    `6. Pilih suggested_category paling relevan hanya dari daftar ini: [${categoryList}].`,
  ];

  if (retryHint) {
    base.push(
      "",
      "PERBAIKAN EKSTRAKSI ULANG:",
      retryHint,
      "Periksa ulang setiap baris item, qty, diskon, pajak/service, dan grand total pada struk secara cermat agar penjumlahan cocok."
    );
  }

  return base.join("\n");
}

function estimateGeminiCostUsd(
  model: string,
  inputTokens: number | undefined,
  outputTokens: number | undefined
): number | null {
  if (inputTokens === undefined || outputTokens === undefined) return null;
  // Rates from Google Gemini Developer API pricing (USD per 1M tokens)
  const isLegacy25 = model.includes("2.5-flash");
  const isLite = model.includes("flash-lite");
  let inRate = 0.75; // gemini-3.8-flash intro rate (standard $1.50)
  let outRate = 3.75; // gemini-3.8-flash intro rate (standard $7.50)
  if (isLite) {
    inRate = 0.1;
    outRate = 0.4;
  } else if (isLegacy25) {
    inRate = 0.3;
    outRate = 2.5;
  }
  const usd = (inputTokens * inRate + outputTokens * outRate) / 1_000_000;
  return Number(usd.toFixed(6));
}

async function generateWithModelFallback(
  ai: GoogleGenAI,
  preferredModel: string,
  contents: Array<{
    role: "user";
    parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    >;
  }>
) {
  try {
    const res = await ai.models.generateContent({
      model: preferredModel,
      contents,
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: RECEIPT_RESPONSE_SCHEMA,
      },
    });
    return { res, modelUsed: preferredModel };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const shouldFallback =
      preferredModel !== FALLBACK_GEMINI_MODEL &&
      (/404|not found|not supported|deprecated/i.test(msg));
    if (!shouldFallback) throw err;

    const res = await ai.models.generateContent({
      model: FALLBACK_GEMINI_MODEL,
      contents,
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: RECEIPT_RESPONSE_SCHEMA,
      },
    });
    return { res, modelUsed: FALLBACK_GEMINI_MODEL };
  }
}

export class GeminiVisionExtractor implements ReceiptExtractor {
  readonly id = "gemini-vision" as const;
  readonly label = "Gemini Multimodal Vision";
  private readonly apiKey: string;
  private readonly model: string;

  constructor(apiKey: string, model?: string) {
    this.apiKey = apiKey;
    this.model = model || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  }

  async extract(input: ReceiptExtractInput): Promise<ReceiptExtractOutput> {
    if (!input.imageBase64) {
      throw new Error("Gambar struk diperlukan untuk mode Gemini Vision.");
    }
    const ai = new GoogleGenAI({ apiKey: this.apiKey });
    const prompt = buildInstructionPrompt(input.categories, input.retryHint);

    const { res, modelUsed } = await generateWithModelFallback(ai, this.model, [
      {
        role: "user",
        parts: [
          { text: prompt },
          {
            inlineData: {
              mimeType: input.mimeType || "image/jpeg",
              data: input.imageBase64,
            },
          },
        ],
      },
    ]);

    if (!res.text) {
      throw new Error("Gemini mengembalikan respons kosong.");
    }

    const parsed = JSON.parse(res.text) as ExtractedReceipt;
    const receipt = sanitizeExtractedReceipt(parsed);
    const inputTokens = res.usageMetadata?.promptTokenCount;
    const outputTokens = res.usageMetadata?.candidatesTokenCount;

    return {
      receipt,
      model: modelUsed,
      inputTokens,
      outputTokens,
      estimatedCostUsd: estimateGeminiCostUsd(modelUsed, inputTokens, outputTokens),
    };
  }
}

interface PaddleOcrLine {
  text: string;
  bbox?: number[][];
  confidence?: number;
}

function layoutSortOcrLines(lines: PaddleOcrLine[]): string {
  const positioned = lines
    .filter((l) => l.text && l.text.trim())
    .map((l) => {
      const pts = Array.isArray(l.bbox) ? l.bbox : [];
      const ys = pts.map((p) => p[1] ?? 0);
      const xs = pts.map((p) => p[0] ?? 0);
      const topY = ys.length > 0 ? Math.min(...ys) : 0;
      const leftX = xs.length > 0 ? Math.min(...xs) : 0;
      const height = ys.length > 0 ? Math.max(12, Math.max(...ys) - topY) : 16;
      return { text: l.text.trim(), topY, leftX, height };
    })
    .sort((a, b) => a.topY - b.topY);

  // Group words/boxes that sit on roughly the same horizontal baseline
  const rows: typeof positioned[] = [];
  for (const item of positioned) {
    const lastRow = rows.at(-1);
    if (
      lastRow &&
      Math.abs(item.topY - lastRow[0].topY) <= Math.max(10, lastRow[0].height * 0.55)
    ) {
      lastRow.push(item);
    } else {
      rows.push([item]);
    }
  }

  return rows
    .map((row) =>
      row
        .sort((a, b) => a.leftX - b.leftX)
        .map((r) => r.text)
        .join("   ")
    )
    .join("\n");
}

/**
 * Pipeline (b): PaddleOCR (via PADDLE_OCR_URL microservice) or raw OCR text -> Gemini Text LLM.
 */
export class PaddleOcrGeminiTextExtractor implements ReceiptExtractor {
  readonly id = "paddleocr-gemini-text" as const;
  readonly label = "PaddleOCR + Gemini Text LLM";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly paddleUrl: string;

  constructor(apiKey: string, model?: string, paddleUrl?: string) {
    this.apiKey = apiKey;
    this.model = model || process.env.GEMINI_TEXT_MODEL || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
    this.paddleUrl = paddleUrl || process.env.PADDLE_OCR_URL || "";
  }

  async extract(input: ReceiptExtractInput): Promise<ReceiptExtractOutput> {
    let ocrText = input.rawText?.trim() ?? "";

    if (!ocrText && input.imageBase64) {
      if (!this.paddleUrl) {
        throw new Error(
          "Layanan PaddleOCR (PADDLE_OCR_URL) belum dikonfigurasi di server. Gunakan mode Gemini Vision."
        );
      }

      const ocrResp = await fetch(this.paddleUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image_base64: input.imageBase64,
          mime_type: input.mimeType || "image/jpeg",
        }),
      });

      if (!ocrResp.ok) {
        throw new Error(`PaddleOCR endpoint gagal (${ocrResp.status}).`);
      }

      const ocrData = (await ocrResp.json()) as {
        text?: string;
        lines?: PaddleOcrLine[];
      };
      ocrText = Array.isArray(ocrData.lines)
        ? layoutSortOcrLines(ocrData.lines)
        : (ocrData.text ?? "").trim();
    }

    if (!ocrText) {
      throw new Error("Teks OCR struk kosong.");
    }

    const ai = new GoogleGenAI({ apiKey: this.apiKey });
    const prompt = [
      buildInstructionPrompt(input.categories, input.retryHint),
      "",
      "TEKS STRUK HASIL OCR:",
      ocrText,
    ].join("\n");

    const { res, modelUsed } = await generateWithModelFallback(ai, this.model, [
      {
        role: "user",
        parts: [{ text: prompt }],
      },
    ]);

    if (!res.text) {
      throw new Error("Gemini Text LLM mengembalikan respons kosong.");
    }

    const parsed = JSON.parse(res.text) as ExtractedReceipt;
    const receipt = sanitizeExtractedReceipt(parsed);
    const inputTokens = res.usageMetadata?.promptTokenCount;
    const outputTokens = res.usageMetadata?.candidatesTokenCount;

    return {
      receipt,
      model: modelUsed,
      inputTokens,
      outputTokens,
      estimatedCostUsd: estimateGeminiCostUsd(modelUsed, inputTokens, outputTokens),
    };
  }
}
