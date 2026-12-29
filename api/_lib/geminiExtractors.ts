import {
  sanitizeExtractedReceipt,
  type ExtractedReceipt,
  type ReceiptExtractInput,
  type ReceiptExtractOutput,
  type ReceiptExtractor,
} from "./receiptCore.js";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_GEMINI_MODELS = ["gemini-2.5-flash-lite", "gemini-2.5-flash"];

const RECEIPT_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    merchant: {
      type: "STRING",
      nullable: true,
      description:
        "Nama toko/restoran/SPBU pada header struk. Null jika tidak terbaca.",
    },
    transaction_date: {
      type: "STRING",
      nullable: true,
      description: "Tanggal transaksi format YYYY-MM-DD, atau null jika tidak terbaca.",
    },
    currency: {
      type: "STRING",
      enum: ["IDR"],
      description: "Mata uang dalam rupiah Indonesia.",
    },
    items: {
      type: "ARRAY",
      description:
        "Daftar baris item belanja (bukan subtotal, diskon, pajak, kembalian, atau total).",
      items: {
        type: "OBJECT",
        properties: {
          name: {
            type: "STRING",
            description: "Nama barang/layanan tanpa nomor kartu/member.",
          },
          qty: {
            type: "NUMBER",
            nullable: true,
            description:
              "Kuantitas/jumlah item (desimal diperbolehkan misal liter BBM). Null jika tidak jelas.",
          },
          unit_price: {
            type: "INTEGER",
            nullable: true,
            description:
              "Harga satuan dalam rupiah bulat. Null jika tidak tercantum/tidak terbaca.",
          },
          line_total: {
            type: "INTEGER",
            nullable: true,
            description:
              "Total harga baris item ini dalam rupiah bulat. Null jika buram/tidak terbaca.",
          },
          uncertain: {
            type: "BOOLEAN",
            description:
              "True jika teks/angka pada baris ini buram, terpotong, atau meragukan.",
          },
          reason: {
            type: "STRING",
            nullable: true,
            description: "Alasan keraguan singkat jika uncertain=true, atau null.",
          },
        },
        required: ["name", "qty", "unit_price", "line_total", "uncertain", "reason"],
      },
    },
    subtotal: {
      type: "INTEGER",
      nullable: true,
      description: "Subtotal sebelum diskon/pajak jika tercetak, selain itu null.",
    },
    discount_total: {
      type: "INTEGER",
      nullable: true,
      description:
        "Total potongan/diskon/voucher dalam angka positif rupiah, atau null/0 jika tidak ada.",
    },
    tax_and_service: {
      type: "INTEGER",
      nullable: true,
      description:
        "Total PPN/PB1/pajak/service charge dalam rupiah positif, atau null/0 jika tidak ada.",
    },
    rounding: {
      type: "INTEGER",
      nullable: true,
      description: "Pembulatan struk (boleh negatif atau positif), atau null/0 jika tidak ada.",
    },
    total: {
      type: "INTEGER",
      nullable: true,
      description:
        "Grand total belanja yang harus dibayar (bukan Tunai/Bayar/Kembalian). Null jika tidak terbaca.",
    },
    suggested_category: {
      type: "STRING",
      nullable: true,
      description:
        "Salah satu nama kategori dari daftar kategori yang diberikan, atau null.",
    },
    unreadable_fields: {
      type: "ARRAY",
      items: { type: "STRING" },
      description: "Nama kolom yang tidak bisa dibaca jelas.",
    },
    warnings: {
      type: "ARRAY",
      items: { type: "STRING" },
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
  const isLegacy25 = model.includes("2.5-flash");
  const isLite = model.includes("flash-lite");
  let inRate = 0.75;
  let outRate = 3.75;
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

type GeminiPart =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } };

interface GeminiRestResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

function buildGenerationConfig(model: string): Record<string, unknown> {
  const lower = model.toLowerCase();
  const base: Record<string, unknown> = {
    responseMimeType: "application/json",
    responseSchema: RECEIPT_RESPONSE_SCHEMA,
  };

  if (lower.includes("gemini-2.5")) {
    base.temperature = 0;
    base.thinkingConfig = { thinkingBudget: 0 };
  } else {
    // Gemini 3.x models support thinkingLevel; minimal minimizes latency for JSON extraction.
    // Note: gemini-3.5-flash-lite ignores/forbids custom temperature on some endpoints.
    if (!lower.includes("3.5-flash-lite")) {
      base.temperature = 0;
    }
    base.thinkingConfig = { thinkingLevel: "minimal" };
  }

  return base;
}

async function callGeminiRest(
  apiKey: string,
  model: string,
  parts: GeminiPart[]
): Promise<{ rawText: string; usage?: GeminiRestResponse["usageMetadata"] }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: buildGenerationConfig(model),
    }),
  });

  const data = (await resp.json().catch(() => ({}))) as GeminiRestResponse;
  if (!resp.ok) {
    const errMsg = data?.error?.message || `HTTP ${resp.status}`;
    const err = new Error(`Gemini (${model}): ${errMsg}`) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }

  const rawText =
    data.candidates?.[0]?.content?.parts?.find((p) => typeof p.text === "string")?.text ?? "";
  if (!rawText) {
    throw new Error(`Gemini (${model}) mengembalikan respons kosong.`);
  }
  return { rawText, usage: data.usageMetadata };
}

async function generateWithModelFallback(
  apiKey: string,
  preferredModel: string,
  parts: GeminiPart[]
) {
  const candidates = [
    preferredModel,
    ...FALLBACK_GEMINI_MODELS.filter((m) => m !== preferredModel),
  ];

  let lastError: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    try {
      const out = await callGeminiRest(apiKey, model, parts);
      return { ...out, modelUsed: model };
    } catch (err) {
      lastError = err;
      const status = (err as { status?: number })?.status;
      const msg = err instanceof Error ? err.message : String(err);
      const isRecoverable =
        i < candidates.length - 1 &&
        (status === 404 ||
          status === 400 ||
          /404|not found|not supported|deprecated|unknown field/i.test(msg));
      if (!isRecoverable) throw err;
    }
  }
  throw lastError;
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
    const prompt = buildInstructionPrompt(input.categories, input.retryHint);

    const { rawText, usage, modelUsed } = await generateWithModelFallback(
      this.apiKey,
      this.model,
      [
        { text: prompt },
        {
          inline_data: {
            mime_type: input.mimeType || "image/jpeg",
            data: input.imageBase64,
          },
        },
      ]
    );

    const parsed = JSON.parse(rawText) as ExtractedReceipt;
    const receipt = sanitizeExtractedReceipt(parsed);
    const inputTokens = usage?.promptTokenCount;
    const outputTokens = usage?.candidatesTokenCount;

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

export class PaddleOcrGeminiTextExtractor implements ReceiptExtractor {
  readonly id = "paddleocr-gemini-text" as const;
  readonly label = "PaddleOCR + Gemini Text LLM";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly paddleUrl: string;

  constructor(apiKey: string, model?: string, paddleUrl?: string) {
    this.apiKey = apiKey;
    this.model =
      model ||
      process.env.GEMINI_TEXT_MODEL ||
      process.env.GEMINI_MODEL ||
      DEFAULT_GEMINI_MODEL;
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

    const prompt = [
      buildInstructionPrompt(input.categories, input.retryHint),
      "",
      "TEKS STRUK HASIL OCR:",
      ocrText,
    ].join("\n");

    const { rawText, usage, modelUsed } = await generateWithModelFallback(
      this.apiKey,
      this.model,
      [{ text: prompt }]
    );

    const parsed = JSON.parse(rawText) as ExtractedReceipt;
    const receipt = sanitizeExtractedReceipt(parsed);
    const inputTokens = usage?.promptTokenCount;
    const outputTokens = usage?.candidatesTokenCount;

    return {
      receipt,
      model: modelUsed,
      inputTokens,
      outputTokens,
      estimatedCostUsd: estimateGeminiCostUsd(modelUsed, inputTokens, outputTokens),
    };
  }
}
