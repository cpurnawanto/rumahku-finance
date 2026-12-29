import { supabase } from "../supabase";
import {
  maskSensitiveText,
  type ExtractedReceipt,
  type ReceiptExtractionOptions,
  type ReceiptExtractorId,
  type ReceiptScanResponse,
} from "./schema";

export interface ScanReceiptApiParams {
  extractor?: ReceiptExtractorId;
  imageBase64?: string;
  mimeType?: string;
  rawText?: string;
  categories: string[];
  options?: ReceiptExtractionOptions;
  preprocessMs?: number;
  onStage?: (stage: "uploaded" | "first_token", info?: { firstTokenMs?: number }) => void;
}

const CLIENT_TOTAL_TIMEOUT_MS = 11_000;

export async function callScanReceiptApi(
  params: ScanReceiptApiParams
): Promise<ReceiptScanResponse> {
  const { preprocessMs, onStage, ...payload } = params;
  const { data } = await supabase.auth.getSession();
  const accessToken = data.session?.access_token;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const controller = new AbortController();
  const timeoutMs =
    (params.options?.totalTimeoutMs ?? 9_000) + 2_000 || CLIENT_TOTAL_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchStartedAt = performance.now();

  try {
    const resp = await fetch("/api/scan-receipt", {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        ...payload,
        options: {
          compactJson: true,
          thinkingMinimal: true,
          mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
          streaming: true,
          totalTimeoutMs: 9_000,
          perAttemptTimeoutMs: 4_500,
          ...payload.options,
        },
      }),
    });

    const contentType = resp.headers.get("content-type") ?? "";

    // Stream SSE events if server responds with text/event-stream
    if (resp.ok && contentType.includes("text/event-stream") && resp.body) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let uploadMs: number | null = null;
      let finalResult: ReceiptScanResponse | null = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";

        for (const block of blocks) {
          const eventLine = block.split("\n").find((l) => l.startsWith("event:"));
          const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
          if (!dataLine) continue;

          const eventName = eventLine ? eventLine.slice(6).trim() : "message";
          const jsonStr = dataLine.slice(5).trim();
          if (!jsonStr) continue;

          const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
          if (eventName === "uploaded") {
            uploadMs = Math.round(performance.now() - fetchStartedAt);
            onStage?.("uploaded");
          } else if (eventName === "first_token") {
            onStage?.("first_token", {
              firstTokenMs:
                typeof parsed.firstTokenMs === "number" ? parsed.firstTokenMs : undefined,
            });
          } else if (eventName === "error") {
            throw new Error(
              typeof parsed.error === "string"
                ? parsed.error
                : "Ekstraksi struk gagal di server."
            );
          } else if (eventName === "result") {
            finalResult = parsed as unknown as ReceiptScanResponse;
          }
        }
      }

      if (!finalResult) {
        throw new Error("Stream server berakhir tanpa hasil ekstraksi.");
      }

      const clientRoundTripMs = Math.round(performance.now() - fetchStartedAt);
      return {
        ...finalResult,
        timings: {
          ...finalResult.timings,
          preprocessMs: preprocessMs ?? finalResult.timings.preprocessMs,
          uploadMs: uploadMs ?? finalResult.timings.uploadMs,
          totalMs: (preprocessMs ?? 0) + clientRoundTripMs,
        },
      };
    }

    // Standard JSON fallback
    const uploadMs = Math.round(performance.now() - fetchStartedAt);
    const rawText = await resp.text();
    let parsed: (ReceiptScanResponse & { error?: string }) | null = null;
    try {
      parsed = JSON.parse(rawText) as ReceiptScanResponse & { error?: string };
    } catch {
      parsed = null;
    }

    if (!resp.ok) {
      const snippet = rawText ? rawText.replace(/<[^>]+>/g, " ").trim().slice(0, 140) : "";
      throw new Error(
        parsed?.error ||
          `Server ekstraksi struk gagal (HTTP ${resp.status})${snippet ? `: ${snippet}` : "."}`
      );
    }
    if (!parsed) {
      throw new Error("Respons server tidak valid (bukan JSON).");
    }

    return {
      ...parsed,
      timings: {
        ...parsed.timings,
        preprocessMs: preprocessMs ?? parsed.timings?.preprocessMs ?? null,
        uploadMs,
        totalMs: (preprocessMs ?? 0) + uploadMs,
      },
    };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("Waktu tunggu scan struk habis. Coba foto ulang yang lebih jelas.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export interface SaveTestCaseParams {
  householdId: string;
  userId: string;
  extractorUsed: string;
  modelUsed: string;
  rawExtracted: ExtractedReceipt;
  correctedTruth: {
    merchant: string;
    transaction_date: string;
    items: Array<{ name: string; qty: number; price: number }>;
    total: number;
    category_name: string | null;
  };
  arithmeticValid: boolean;
}

export async function saveReceiptCorrectionTestCase(
  params: SaveTestCaseParams
): Promise<void> {
  const sanitizedTruth = {
    merchant: maskSensitiveText(params.correctedTruth.merchant),
    transaction_date: params.correctedTruth.transaction_date,
    items: params.correctedTruth.items.map((it) => ({
      name: maskSensitiveText(it.name),
      qty: it.qty,
      price: it.price,
    })),
    total: params.correctedTruth.total,
    category_name: params.correctedTruth.category_name,
  };

  const { error } = await supabase.from("receipt_test_cases").insert({
    household_id: params.householdId,
    created_by: params.userId,
    extractor_used: params.extractorUsed,
    model_used: params.modelUsed,
    raw_extracted: params.rawExtracted,
    corrected_truth: sanitizedTruth,
    arithmetic_valid: params.arithmeticValid,
    notes: "Koreksi pengguna disetujui",
  });

  if (error) {
    console.warn("Gagal menyimpan data uji koreksi struk:", error.message);
  }
}
