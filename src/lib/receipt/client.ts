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
  imageBlob?: Blob;
  imageBase64?: string;
  mimeType?: string;
  rawText?: string;
  categories: string[];
  options?: ReceiptExtractionOptions;
  preprocessMs?: number;
  onStage?: (stage: "uploaded" | "first_token", info?: { firstTokenMs?: number }) => void;
}

const CLIENT_TOTAL_TIMEOUT_MS = 11_500;
const USER_GENERIC_SCAN_ERROR = "Gagal memindai, coba lagi";

class ClientHttpStatusError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function callScanReceiptOnce(
  params: ScanReceiptApiParams,
  accessToken: string | undefined
): Promise<ReceiptScanResponse> {
  const { preprocessMs, onStage, imageBlob, ...payload } = params;

  const mergedOptions: ReceiptExtractionOptions = {
    compactJson: true,
    thinkingMinimal: true,
    mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
    streaming: true,
    totalTimeoutMs: 8_500,
    perAttemptTimeoutMs: 4_500,
    ...payload.options,
  };

  const headers: Record<string, string> = {
    Accept: "text/event-stream",
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  let requestBody: BodyInit;
  if (imageBlob) {
    // Binary multipart/form-data avoids the +33% base64 JSON payload bloat on mobile networks
    const ext = imageBlob.type === "image/webp" ? "webp" : "jpg";
    const form = new FormData();
    form.append("image", imageBlob, `receipt.${ext}`);
    form.append("categories", JSON.stringify(payload.categories));
    form.append("extractor", payload.extractor ?? "gemini-vision");
    form.append("mimeType", imageBlob.type || payload.mimeType || "image/jpeg");
    form.append("options", JSON.stringify(mergedOptions));
    requestBody = form;
  } else {
    headers["Content-Type"] = "application/json";
    requestBody = JSON.stringify({
      ...payload,
      options: mergedOptions,
    });
  }

  const controller = new AbortController();
  const timeoutMs =
    (mergedOptions.totalTimeoutMs ?? 8_500) + 2_500 || CLIENT_TOTAL_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchStartedAt = performance.now();

  try {
    const resp = await fetch("/api/scan-receipt", {
      method: "POST",
      headers,
      signal: controller.signal,
      body: requestBody,
    });

    const contentType = resp.headers.get("content-type") ?? "";

    // Stream SSE events if server responds with text/event-stream
    if (resp.ok && contentType.includes("text/event-stream") && resp.body) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let uploadMs: number | null = null;
      let finalResult: ReceiptScanResponse | null = null;

      const processSseBlock = (block: string) => {
        const eventLine = block.split("\n").find((l) => l.startsWith("event:"));
        const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
        if (!dataLine) return;

        const eventName = eventLine ? eventLine.slice(6).trim() : "message";
        const jsonStr = dataLine.slice(5).trim();
        if (!jsonStr) return;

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
          console.error("[SCAN_RECEIPT_CLIENT_SSE_ERROR]", parsed.error);
          throw new ClientHttpStatusError(500, USER_GENERIC_SCAN_ERROR);
        } else if (eventName === "result") {
          finalResult = parsed as unknown as ReceiptScanResponse;
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          processSseBlock(block);
        }
      }

      if (buffer.trim()) {
        processSseBlock(buffer);
      }

      if (!finalResult) {
        console.error("[SCAN_RECEIPT_CLIENT_ERROR] SSE ended without result.");
        throw new ClientHttpStatusError(502, USER_GENERIC_SCAN_ERROR);
      }

      const clientRoundTripMs = Math.round(performance.now() - fetchStartedAt);
      const completedResult = finalResult as ReceiptScanResponse;
      return {
        ...completedResult,
        timings: {
          ...completedResult.timings,
          preprocessMs: preprocessMs ?? completedResult.timings.preprocessMs,
          uploadMs: uploadMs ?? completedResult.timings.uploadMs,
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
      console.error(
        `[SCAN_RECEIPT_CLIENT_HTTP_${resp.status}]`,
        parsed?.error || snippet
      );
      if (resp.status === 401 && parsed?.error) {
        throw new ClientHttpStatusError(401, parsed.error);
      }
      throw new ClientHttpStatusError(resp.status, USER_GENERIC_SCAN_ERROR);
    }
    if (!parsed) {
      console.error("[SCAN_RECEIPT_CLIENT_ERROR] Non-JSON response:", rawText.slice(0, 140));
      throw new ClientHttpStatusError(502, USER_GENERIC_SCAN_ERROR);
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
  } finally {
    clearTimeout(timer);
  }
}

export async function callScanReceiptApi(
  params: ScanReceiptApiParams
): Promise<ReceiptScanResponse> {
  const { data } = await supabase.auth.getSession();
  const accessToken = data.session?.access_token;
  const startedAt = performance.now();

  try {
    return await callScanReceiptOnce(params, accessToken);
  } catch (err) {
    const elapsedMs = performance.now() - startedAt;
    const isAuthError = err instanceof ClientHttpStatusError && err.status === 401;
    // Automatically absorb 1 quick transient network/cold-start hiccup (< 4.5s) instead of making the user click Coba Lagi
    if (!isAuthError && elapsedMs < 4_500) {
      console.warn("[SCAN_RECEIPT_CLIENT_AUTO_RETRY]", Math.round(elapsedMs), err);
      try {
        return await callScanReceiptOnce(params, accessToken);
      } catch (retryErr) {
        console.error("[SCAN_RECEIPT_CLIENT_EXCEPTION]", retryErr);
        if (retryErr instanceof ClientHttpStatusError && retryErr.status === 401) {
          throw retryErr;
        }
        throw new Error(USER_GENERIC_SCAN_ERROR);
      }
    }

    console.error("[SCAN_RECEIPT_CLIENT_EXCEPTION]", err);
    if (isAuthError && err instanceof Error) {
      throw err;
    }
    throw new Error(USER_GENERIC_SCAN_ERROR);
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
