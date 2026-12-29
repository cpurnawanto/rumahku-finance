import type { IncomingMessage } from "node:http";
import {
  GeminiVisionExtractor,
  getServerGeminiModelConfig,
  PaddleOcrGeminiTextExtractor,
} from "./_lib/geminiExtractors.js";
import { parseMultipartFormData, readRawRequestBuffer } from "./_lib/multipart.js";
import { extractReceiptWithValidation } from "./_lib/pipeline.js";
import type {
  ReceiptExtractionOptions,
  ReceiptExtractor,
} from "./_lib/receiptCore.js";

const USER_SCAN_ERROR_MESSAGE = "Gagal memindai, coba lagi";

interface ApiRequest extends Partial<IncomingMessage> {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface ApiResponse {
  setHeader?(name: string, value: string): void;
  status(code: number): ApiResponse;
  json(payload: unknown): void;
  write?(chunk: string): boolean;
  end?(chunk?: string): void;
  flushHeaders?(): void;
}

interface ParsedScanRequest {
  categories: string[];
  imageBase64?: string;
  mimeType?: string;
  rawText?: string;
  extractor?: string;
  options?: ReceiptExtractionOptions;
}

function parseCategoriesValue(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((c) => String(c));
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((c) => String(c)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseOptionsValue(raw: unknown): ReceiptExtractionOptions | undefined {
  if (raw && typeof raw === "object") return raw as ReceiptExtractionOptions;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object"
        ? (parsed as ReceiptExtractionOptions)
        : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

async function readScanRequest(req: ApiRequest): Promise<ParsedScanRequest> {
  const rawCt = req.headers["content-type"];
  const contentType = Array.isArray(rawCt) ? rawCt[0] : rawCt ?? "";

  if (contentType.toLowerCase().includes("multipart/form-data")) {
    let rawBuf: Buffer;
    if (Buffer.isBuffer(req.body)) {
      rawBuf = req.body;
    } else if (typeof req.body === "string") {
      rawBuf = Buffer.from(req.body, "latin1");
    } else {
      rawBuf = await readRawRequestBuffer(req);
    }

    const parsed = parseMultipartFormData(rawBuf, contentType);
    const imageFile = parsed.files.image;

    return {
      categories: parseCategoriesValue(parsed.fields.categories),
      imageBase64:
        imageFile && imageFile.buffer.length > 0
          ? imageFile.buffer.toString("base64")
          : undefined,
      mimeType: imageFile?.mimeType || parsed.fields.mimeType || undefined,
      rawText: parsed.fields.rawText,
      extractor: parsed.fields.extractor,
      options: parseOptionsValue(parsed.fields.options),
    };
  }

  let body: Record<string, unknown> = {};
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    body = req.body as Record<string, unknown>;
  } else if (typeof req.body === "string") {
    body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : {};
  } else if (typeof req.on === "function") {
    const rawBuf = await readRawRequestBuffer(req);
    const text = rawBuf.toString("utf8").trim();
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  return {
    categories: parseCategoriesValue(body.categories),
    imageBase64: typeof body.imageBase64 === "string" ? body.imageBase64 : undefined,
    mimeType: typeof body.mimeType === "string" ? body.mimeType : undefined,
    rawText: typeof body.rawText === "string" ? body.rawText : undefined,
    extractor: typeof body.extractor === "string" ? body.extractor : undefined,
    options: parseOptionsValue(body.options),
  };
}

async function verifyAuthenticatedUser(authHeader: string | undefined): Promise<boolean> {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "")
    .trim()
    .replace(/\/$/, "");
  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ""
  ).trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    return true;
  }

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }

  const token = authHeader.slice(7).trim();
  if (!token) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const resp = await fetch(`${supabaseUrl}/auth/v1/user`, {
      method: "GET",
      signal: controller.signal,
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${token}`,
      },
    });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function sendSse(res: ApiResponse, event: string, data: unknown): void {
  res.write?.(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const handlerStartedAt = Date.now();
  const rawAccept = req.headers.accept;
  const acceptHeader = Array.isArray(rawAccept) ? rawAccept[0] : rawAccept ?? "";
  const wantsSse =
    acceptHeader.includes("text/event-stream") && typeof res.write === "function";

  try {
    if (req.method === "GET") {
      const cfg = getServerGeminiModelConfig();
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(200).json({
        ok: true,
        hasGeminiKey: Boolean((process.env.GEMINI_API_KEY || "").trim()),
        hasDevAlertWebhook: Boolean((process.env.DEV_ALERT_WEBHOOK_URL || "").trim()),
        model: cfg.primaryModel,
        fallbackModel: cfg.fallbackModel,
        node: process.version,
      });
      return;
    }

    if (req.method !== "POST") {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      console.error("[SCAN_RECEIPT_ERROR] GEMINI_API_KEY belum diatur di server.");
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(500).json({ error: USER_SCAN_ERROR_MESSAGE });
      return;
    }

    const rawAuth = req.headers.authorization;
    const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
    const [isAuthed, parsedReq] = await Promise.all([
      verifyAuthenticatedUser(authHeader),
      readScanRequest(req),
    ]);
    if (!isAuthed) {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(401).json({ error: "Sesi login tidak valid. Silakan masuk ulang." });
      return;
    }

    const { categories, imageBase64, mimeType, rawText, options } = parsedReq;

    const requestedExtractor =
      parsedReq.extractor === "paddleocr-gemini-text" || (rawText && !imageBase64)
        ? "paddleocr-gemini-text"
        : "gemini-vision";

    const extractor: ReceiptExtractor =
      requestedExtractor === "paddleocr-gemini-text"
        ? new PaddleOcrGeminiTextExtractor(apiKey)
        : new GeminiVisionExtractor(apiKey);

    if (wantsSse) {
      res.setHeader?.("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader?.("Cache-Control", "no-cache, no-transform");
      res.setHeader?.("Connection", "keep-alive");
      res.flushHeaders?.();
      sendSse(res, "uploaded", { serverReceivedAt: Date.now() });
    } else {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
    }

    const elapsedBeforeGeminiMs = Date.now() - handlerStartedAt;
    // Keep total handler wall time safely inside Vercel's 10s limit
    const remainingWallBudgetMs = Math.max(2_500, 8_800 - elapsedBeforeGeminiMs);

    const result = await extractReceiptWithValidation(extractor, {
      imageBase64,
      mimeType,
      rawText,
      categories,
      options,
      remainingBudgetMs: remainingWallBudgetMs,
      onFirstToken: wantsSse
        ? (elapsedMs) => sendSse(res, "first_token", { firstTokenMs: elapsedMs })
        : undefined,
    });

    console.info(
      "[SCAN_RECEIPT_OK]",
      JSON.stringify({
        model: result.model,
        fallbackUsed: result.fallbackUsed,
        attempts: result.attempts,
        firstTokenMs: result.timings.firstTokenMs,
        responseCompleteMs: result.timings.responseCompleteMs,
        valid: result.validation.valid,
      })
    );

    if (wantsSse) {
      sendSse(res, "result", result);
      res.end?.();
    } else {
      res.status(200).json(result);
    }
  } catch (err) {
    const technicalMessage =
      err instanceof Error ? err.stack || err.message : String(err);
    console.error("[SCAN_RECEIPT_ERROR]", technicalMessage);

    // Never leak raw server/model/stack errors to end users
    if (wantsSse) {
      sendSse(res, "error", { error: USER_SCAN_ERROR_MESSAGE });
      res.end?.();
    } else {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(500).json({ error: USER_SCAN_ERROR_MESSAGE });
    }
  }
}
