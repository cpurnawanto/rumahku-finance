import { createClient } from "@supabase/supabase-js";
import {
  GeminiVisionExtractor,
  PaddleOcrGeminiTextExtractor,
} from "./_lib/geminiExtractors";
import { extractReceiptWithValidation } from "./_lib/pipeline";
import type { ReceiptExtractor } from "../src/lib/receipt/extractor";

interface ApiRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface ApiResponse {
  status(code: number): ApiResponse;
  json(payload: unknown): void;
}

async function verifyAuthenticatedUser(authHeader: string | undefined): Promise<boolean> {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim();
  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ""
  ).trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    return true; // Local dev without Supabase env configured on server
  }

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }

  const token = authHeader.slice(7).trim();
  if (!token) return false;

  const client = createClient(supabaseUrl, supabaseAnonKey);
  const { data, error } = await client.auth.getUser(token);
  return !error && Boolean(data.user);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const rawAuth = req.headers.authorization;
  const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  const isAuthed = await verifyAuthenticatedUser(authHeader);
  if (!isAuthed) {
    res.status(401).json({ error: "Sesi login tidak valid. Silakan masuk ulang." });
    return;
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    res.status(500).json({
      error:
        "GEMINI_API_KEY belum diatur di server Vercel (Settings -> Environment Variables).",
    });
    return;
  }

  try {
    const body = (typeof req.body === "string" ? JSON.parse(req.body) : req.body) as {
      extractor?: string;
      imageBase64?: string;
      mimeType?: string;
      rawText?: string;
      categories?: string[];
    };

    const categories = Array.isArray(body?.categories) ? body.categories : [];
    const requestedExtractor =
      body?.extractor === "paddleocr-gemini-text" || (body?.rawText && !body?.imageBase64)
        ? "paddleocr-gemini-text"
        : "gemini-vision";

    const extractor: ReceiptExtractor =
      requestedExtractor === "paddleocr-gemini-text"
        ? new PaddleOcrGeminiTextExtractor(apiKey)
        : new GeminiVisionExtractor(apiKey);

    const result = await extractReceiptWithValidation(extractor, {
      imageBase64: body?.imageBase64,
      mimeType: body?.mimeType,
      rawText: body?.rawText,
      categories,
    });

    res.status(200).json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Gagal memproses ekstraksi struk.";
    res.status(400).json({ error: message });
  }
}
