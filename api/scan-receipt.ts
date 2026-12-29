import type { IncomingMessage } from "node:http";
import {
  GeminiVisionExtractor,
  PaddleOcrGeminiTextExtractor,
} from "./_lib/geminiExtractors.js";
import { extractReceiptWithValidation } from "./_lib/pipeline.js";
import type {
  ReceiptExtractionOptions,
  ReceiptExtractor,
} from "./_lib/receiptCore.js";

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

async function readJsonBody(req: ApiRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === "object") {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === "string") {
    return req.body ? (JSON.parse(req.body) as Record<string, unknown>) : {};
  }
  if (typeof req.on === "function") {
    const chunks: Buffer[] = [];
    for await (const chunk of req as AsyncIterable<Buffer | string>) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }
  return {};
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

  const resp = await fetch(`${supabaseUrl}/auth/v1/user`, {
    method: "GET",
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${token}`,
    },
  });
  return resp.ok;
}

function sendSse(res: ApiResponse, event: string, data: unknown): void {
  res.write?.(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const rawAccept = req.headers.accept;
  const acceptHeader = Array.isArray(rawAccept) ? rawAccept[0] : rawAccept ?? "";
  const wantsSse =
    acceptHeader.includes("text/event-stream") && typeof res.write === "function";

  try {
    if (req.method === "GET") {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(200).json({
        ok: true,
        hasGeminiKey: Boolean((process.env.GEMINI_API_KEY || "").trim()),
        model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
        node: process.version,
      });
      return;
    }

    if (req.method !== "POST") {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    const rawAuth = req.headers.authorization;
    const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
    const isAuthed = await verifyAuthenticatedUser(authHeader);
    if (!isAuthed) {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(401).json({ error: "Sesi login tidak valid. Silakan masuk ulang." });
      return;
    }

    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(500).json({
        error:
          "GEMINI_API_KEY belum diatur di server Vercel (Settings -> Environment Variables).",
      });
      return;
    }

    const body = await readJsonBody(req);
    const categories = Array.isArray(body.categories)
      ? body.categories.map((c) => String(c))
      : [];
    const imageBase64 =
      typeof body.imageBase64 === "string" ? body.imageBase64 : undefined;
    const mimeType = typeof body.mimeType === "string" ? body.mimeType : undefined;
    const rawText = typeof body.rawText === "string" ? body.rawText : undefined;
    const options =
      body.options && typeof body.options === "object"
        ? (body.options as ReceiptExtractionOptions)
        : undefined;

    const requestedExtractor =
      body.extractor === "paddleocr-gemini-text" || (rawText && !imageBase64)
        ? "paddleocr-gemini-text"
        : "gemini-vision";

    const extractor: ReceiptExtractor =
      requestedExtractor === "paddleocr-gemini-text"
        ? new PaddleOcrGeminiTextExtractor(apiKey)
        : new GeminiVisionExtractor(apiKey);

    if (wantsSse) {
      // Flush SSE headers immediately so client can measure exact upload completion
      res.setHeader?.("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader?.("Cache-Control", "no-cache, no-transform");
      res.setHeader?.("Connection", "keep-alive");
      res.flushHeaders?.();
      sendSse(res, "uploaded", { serverReceivedAt: Date.now() });
    } else {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
    }

    const result = await extractReceiptWithValidation(extractor, {
      imageBase64,
      mimeType,
      rawText,
      categories,
      options,
      onFirstToken: wantsSse
        ? (elapsedMs) => sendSse(res, "first_token", { firstTokenMs: elapsedMs })
        : undefined,
    });

    if (wantsSse) {
      sendSse(res, "result", result);
      res.end?.();
    } else {
      res.status(200).json(result);
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Gagal memproses ekstraksi struk.";
    if (wantsSse) {
      sendSse(res, "error", { error: message });
      res.end?.();
    } else {
      res.setHeader?.("Content-Type", "application/json; charset=utf-8");
      res.status(500).json({ error: message });
    }
  }
}
