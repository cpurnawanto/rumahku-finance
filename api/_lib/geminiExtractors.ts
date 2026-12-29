import {
  sanitizeExtractedReceipt,
  type ExtractedReceipt,
  type ReceiptExtractInput,
  type ReceiptExtractOutput,
  type ReceiptExtractor,
  type ReceiptExtractionOptions,
} from "./receiptCore.js";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_GEMINI_MODELS = ["gemini-2.5-flash-lite", "gemini-2.5-flash"];

const DEFAULT_TOTAL_TIMEOUT_MS = 9_000;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 4_500;

const VERBOSE_RECEIPT_SCHEMA = {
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
            description: "Kuantitas/jumlah item. Null jika tidak jelas.",
          },
          unit_price: {
            type: "INTEGER",
            nullable: true,
            description: "Harga satuan rupiah bulat. Null jika tidak ada.",
          },
          line_total: {
            type: "INTEGER",
            nullable: true,
            description: "Total harga baris item rupiah bulat. Null jika buram.",
          },
          uncertain: {
            type: "BOOLEAN",
            description: "True jika teks/angka buram atau meragukan.",
          },
          reason: {
            type: "STRING",
            nullable: true,
            description: "Alasan singkat jika uncertain=true, selain itu null.",
          },
        },
        required: ["name", "qty", "unit_price", "line_total", "uncertain", "reason"],
      },
    },
    subtotal: { type: "INTEGER", nullable: true },
    discount_total: { type: "INTEGER", nullable: true },
    tax_and_service: { type: "INTEGER", nullable: true },
    rounding: { type: "INTEGER", nullable: true },
    total: { type: "INTEGER", nullable: true },
    suggested_category: { type: "STRING", nullable: true },
    unreadable_fields: { type: "ARRAY", items: { type: "STRING" } },
    warnings: { type: "ARRAY", items: { type: "STRING" } },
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

/**
 * Compact JSON schema reduces output token count ~50% (shorter keys, fewer null fields)
 * while maintaining strict schema adherence.
 */
const COMPACT_RECEIPT_SCHEMA = {
  type: "OBJECT",
  properties: {
    m: { type: "STRING", nullable: true, description: "Merchant" },
    d: { type: "STRING", nullable: true, description: "YYYY-MM-DD" },
    cat: { type: "STRING", nullable: true, description: "Category" },
    it: {
      type: "ARRAY",
      description: "Items (no total/tax/discount/change lines)",
      items: {
        type: "OBJECT",
        properties: {
          n: { type: "STRING", description: "Item name" },
          q: { type: "NUMBER", nullable: true, description: "Qty" },
          up: { type: "INTEGER", nullable: true, description: "Unit IDR" },
          lt: { type: "INTEGER", nullable: true, description: "Line total IDR" },
          u: { type: "BOOLEAN", description: "Uncertain?" },
          r: { type: "STRING", nullable: true, description: "Reason if uncertain" },
        },
        required: ["n", "lt", "u"],
      },
    },
    sub: { type: "INTEGER", nullable: true },
    disc: { type: "INTEGER", nullable: true },
    tax: { type: "INTEGER", nullable: true },
    rnd: { type: "INTEGER", nullable: true },
    tot: { type: "INTEGER", nullable: true, description: "Grand total IDR" },
    unr: { type: "ARRAY", items: { type: "STRING" } },
    warn: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["m", "d", "it", "tot"],
};

interface CompactReceiptPayload {
  m?: string | null;
  d?: string | null;
  cat?: string | null;
  it?: Array<{
    n?: string;
    q?: number | null;
    up?: number | null;
    lt?: number | null;
    u?: boolean;
    r?: string | null;
  }>;
  sub?: number | null;
  disc?: number | null;
  tax?: number | null;
  rnd?: number | null;
  tot?: number | null;
  unr?: string[];
  warn?: string[];
}

function expandCompactReceipt(raw: CompactReceiptPayload): ExtractedReceipt {
  return {
    merchant: raw.m ?? null,
    transaction_date: raw.d ?? null,
    currency: "IDR",
    items: (Array.isArray(raw.it) ? raw.it : []).map((row) => ({
      name: row.n ?? "",
      qty: row.q ?? 1,
      unit_price: row.up ?? null,
      line_total: row.lt ?? null,
      uncertain: Boolean(row.u),
      reason: row.r ?? null,
    })),
    subtotal: raw.sub ?? null,
    discount_total: raw.disc ?? null,
    tax_and_service: raw.tax ?? null,
    rounding: raw.rnd ?? null,
    total: raw.tot ?? null,
    suggested_category: raw.cat ?? null,
    unreadable_fields: Array.isArray(raw.unr) ? raw.unr : [],
    warnings: Array.isArray(raw.warn) ? raw.warn : [],
  };
}

function buildInstructionPrompt(
  categories: string[],
  compactJson: boolean,
  retryHint?: string
): string {
  const categoryList = categories.length > 0 ? categories.join(", ") : "Food, Lainnya";
  const lines = compactJson
    ? [
        "Ekstrak struk belanja Indonesia ke JSON sesuai skema.",
        "Aturan: jangan mengarang angka (buram=null, u=true+r); abaikan nomor kartu/member/PIN/HP; titik/koma ribuan IDR (,00 diabaikan); tot=Grand Total (bukan Tunai/Kembalian).",
        `Pilih cat dari: [${categoryList}].`,
      ]
    : [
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
    lines.push("", "PERBAIKI SELISIH:", retryHint);
  }
  return lines.join("\n");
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

function buildGenerationConfig(
  model: string,
  options: Required<
    Pick<ReceiptExtractionOptions, "compactJson" | "thinkingMinimal" | "mediaResolution">
  >,
  includeMediaResolution = true
): Record<string, unknown> {
  const lower = model.toLowerCase();
  const config: Record<string, unknown> = {
    responseMimeType: "application/json",
    responseSchema: options.compactJson
      ? COMPACT_RECEIPT_SCHEMA
      : VERBOSE_RECEIPT_SCHEMA,
  };

  if (!lower.includes("3.5-flash-lite")) {
    config.temperature = 0;
  }

  if (options.thinkingMinimal) {
    if (lower.includes("gemini-2.5")) {
      config.thinkingConfig = { thinkingBudget: 0 };
    } else {
      config.thinkingConfig = { thinkingLevel: "minimal" };
    }
  }

  if (
    includeMediaResolution &&
    options.mediaResolution !== "MEDIA_RESOLUTION_UNSPECIFIED"
  ) {
    config.mediaResolution = options.mediaResolution;
  }

  return config;
}

class GeminiCallError extends Error {
  readonly status?: number;
  readonly isTimeout: boolean;

  constructor(message: string, status?: number, isTimeout = false) {
    super(message);
    this.status = status;
    this.isTimeout = isTimeout;
  }
}

async function callGeminiOnce(params: {
  apiKey: string;
  model: string;
  parts: GeminiPart[];
  generationConfig: Record<string, unknown>;
  streaming: boolean;
  timeoutMs: number;
  onFirstToken?: (elapsedMs: number) => void;
}): Promise<{
  rawText: string;
  usage?: GeminiRestResponse["usageMetadata"];
  firstTokenMs: number | null;
  responseCompleteMs: number;
}> {
  const {
    apiKey,
    model,
    parts,
    generationConfig,
    streaming,
    timeoutMs,
    onFirstToken,
  } = params;

  const action = streaming ? "streamGenerateContent?alt=sse&" : "generateContent?";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:${action}key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs));
  const startedAt = Date.now();

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig,
      }),
    });

    if (!resp.ok) {
      const errData = (await resp.json().catch(() => ({}))) as GeminiRestResponse;
      const errMsg = errData?.error?.message || `HTTP ${resp.status}`;
      throw new GeminiCallError(`Gemini (${model}): ${errMsg}`, resp.status, false);
    }

    if (!streaming || !resp.body) {
      const data = (await resp.json().catch(() => ({}))) as GeminiRestResponse;
      const rawText =
        data.candidates?.[0]?.content?.parts?.find((p) => typeof p.text === "string")
          ?.text ?? "";
      if (!rawText) {
        throw new GeminiCallError(`Gemini (${model}) mengembalikan respons kosong.`);
      }
      const elapsed = Date.now() - startedAt;
      onFirstToken?.(elapsed);
      return {
        rawText,
        usage: data.usageMetadata,
        firstTokenMs: elapsed,
        responseCompleteMs: elapsed,
      };
    }

    // Parse SSE stream progressively to record exact firstTokenMs
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let firstTokenMs: number | null = null;
    let usage: GeminiRestResponse["usageMetadata"] | undefined;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr || jsonStr === "[DONE]") continue;

        let chunk: GeminiRestResponse;
        try {
          chunk = JSON.parse(jsonStr) as GeminiRestResponse;
        } catch {
          continue;
        }

        if (chunk.usageMetadata) {
          usage = chunk.usageMetadata;
        }
        const chunkParts = chunk.candidates?.[0]?.content?.parts ?? [];
        for (const part of chunkParts) {
          if (typeof part.text === "string" && part.text.length > 0) {
            if (firstTokenMs === null) {
              firstTokenMs = Date.now() - startedAt;
              onFirstToken?.(firstTokenMs);
            }
            fullText += part.text;
          }
        }
      }
    }

    if (!fullText) {
      throw new GeminiCallError(`Gemini (${model}) stream tidak menghasilkan teks.`);
    }

    return {
      rawText: fullText,
      usage,
      firstTokenMs,
      responseCompleteMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (err instanceof GeminiCallError) throw err;
    const isAbort = err instanceof Error && err.name === "AbortError";
    if (isAbort) {
      throw new GeminiCallError(
        `Gemini (${model}) melebihi batas waktu (${timeoutMs}ms).`,
        504,
        true
      );
    }
    throw new GeminiCallError(
      err instanceof Error ? err.message : `Gagal memanggil Gemini (${model}).`
    );
  } finally {
    clearTimeout(timer);
  }
}

async function generateWithFallbackAndBudget(params: {
  apiKey: string;
  preferredModel: string;
  parts: GeminiPart[];
  options: Required<
    Pick<
      ReceiptExtractionOptions,
      | "compactJson"
      | "thinkingMinimal"
      | "mediaResolution"
      | "streaming"
      | "totalTimeoutMs"
      | "perAttemptTimeoutMs"
    >
  >;
  remainingBudgetMs?: number;
  onFirstToken?: (elapsedMs: number) => void;
}) {
  const { apiKey, preferredModel, parts, options, remainingBudgetMs, onFirstToken } = params;
  const candidates = [
    preferredModel,
    ...FALLBACK_GEMINI_MODELS.filter((m) => m !== preferredModel),
  ];

  const budgetStart = Date.now();
  const totalBudget = remainingBudgetMs ?? options.totalTimeoutMs;
  let lastError: unknown;

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const elapsed = Date.now() - budgetStart;
    const remaining = totalBudget - elapsed;
    if (remaining < 700) break;

    const attemptTimeout = Math.min(options.perAttemptTimeoutMs, remaining);
    let includeMediaResolution =
      options.mediaResolution !== "MEDIA_RESOLUTION_UNSPECIFIED";

    try {
      const out = await callGeminiOnce({
        apiKey,
        model,
        parts,
        generationConfig: buildGenerationConfig(model, options, includeMediaResolution),
        streaming: options.streaming,
        timeoutMs: attemptTimeout,
        onFirstToken,
      });
      return { ...out, modelUsed: model, fallbackUsed: i > 0 };
    } catch (err) {
      lastError = err;
      const status = err instanceof GeminiCallError ? err.status : undefined;
      const isTimeout = err instanceof GeminiCallError ? err.isTimeout : false;
      const msg = err instanceof Error ? err.message : String(err);

      // If this model rejects mediaResolution with 400, retry same model without it
      if (
        includeMediaResolution &&
        status === 400 &&
        /mediaResolution|media_resolution|unknown/i.test(msg)
      ) {
        const rem2 = totalBudget - (Date.now() - budgetStart);
        if (rem2 >= 700) {
          try {
            const out = await callGeminiOnce({
              apiKey,
              model,
              parts,
              generationConfig: buildGenerationConfig(model, options, false),
              streaming: options.streaming,
              timeoutMs: Math.min(options.perAttemptTimeoutMs, rem2),
              onFirstToken,
            });
            return { ...out, modelUsed: model, fallbackUsed: i > 0 };
          } catch (innerErr) {
            lastError = innerErr;
          }
        }
      }

      const shouldFallback =
        i < candidates.length - 1 &&
        (isTimeout ||
          status === 503 ||
          status === 504 ||
          status === 502 ||
          status === 500 ||
          status === 429 ||
          status === 408 ||
          status === 404 ||
          status === 400 ||
          /503|unavailable|overloaded|timeout|not found|not supported|deprecated/i.test(
            msg
          ));

      if (!shouldFallback) throw lastError;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Batas waktu ekstraksi struk terlampaui.");
}

function resolveOptions(opts?: ReceiptExtractionOptions) {
  return {
    compactJson: opts?.compactJson ?? true,
    thinkingMinimal: opts?.thinkingMinimal ?? true,
    mediaResolution: opts?.mediaResolution ?? "MEDIA_RESOLUTION_MEDIUM",
    streaming: opts?.streaming ?? true,
    totalTimeoutMs:
      opts?.totalTimeoutMs ??
      (Number(process.env.GEMINI_TOTAL_TIMEOUT_MS) || DEFAULT_TOTAL_TIMEOUT_MS),
    perAttemptTimeoutMs:
      opts?.perAttemptTimeoutMs ??
      (Number(process.env.GEMINI_ATTEMPT_TIMEOUT_MS) || DEFAULT_ATTEMPT_TIMEOUT_MS),
  };
}

function parseModelReceiptJson(rawText: string, compactJson: boolean): ExtractedReceipt {
  const rawObj = JSON.parse(rawText) as ExtractedReceipt & CompactReceiptPayload;
  const normalized = compactJson ? expandCompactReceipt(rawObj) : rawObj;
  return sanitizeExtractedReceipt(normalized);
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
    const opts = resolveOptions(input.options);
    const prompt = buildInstructionPrompt(
      input.categories,
      opts.compactJson,
      input.retryHint
    );

    const { rawText, usage, modelUsed, fallbackUsed, firstTokenMs, responseCompleteMs } =
      await generateWithFallbackAndBudget({
        apiKey: this.apiKey,
        preferredModel: this.model,
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: input.mimeType || "image/jpeg",
              data: input.imageBase64,
            },
          },
        ],
        options: opts,
        remainingBudgetMs: input.remainingBudgetMs,
        onFirstToken: input.onFirstToken,
      });

    const receipt = parseModelReceiptJson(rawText, opts.compactJson);
    const inputTokens = usage?.promptTokenCount;
    const outputTokens = usage?.candidatesTokenCount;

    return {
      receipt,
      model: modelUsed,
      fallbackUsed,
      firstTokenMs,
      responseCompleteMs,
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
    const opts = resolveOptions(input.options);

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
      buildInstructionPrompt(input.categories, opts.compactJson, input.retryHint),
      "",
      "TEKS OCR:",
      ocrText,
    ].join("\n");

    const { rawText, usage, modelUsed, fallbackUsed, firstTokenMs, responseCompleteMs } =
      await generateWithFallbackAndBudget({
        apiKey: this.apiKey,
        preferredModel: this.model,
        parts: [{ text: prompt }],
        options: opts,
        remainingBudgetMs: input.remainingBudgetMs,
        onFirstToken: input.onFirstToken,
      });

    const receipt = parseModelReceiptJson(rawText, opts.compactJson);
    const inputTokens = usage?.promptTokenCount;
    const outputTokens = usage?.candidatesTokenCount;

    return {
      receipt,
      model: modelUsed,
      fallbackUsed,
      firstTokenMs,
      responseCompleteMs,
      inputTokens,
      outputTokens,
      estimatedCostUsd: estimateGeminiCostUsd(modelUsed, inputTokens, outputTokens),
    };
  }
}
