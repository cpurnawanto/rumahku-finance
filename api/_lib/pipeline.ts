import {
  sanitizeExtractedReceipt,
  validateReceiptArithmetic,
  type ReceiptExtractInput,
  type ReceiptExtractor,
  type ReceiptScanResponse,
} from "./receiptCore.js";

const DEFAULT_TOTAL_BUDGET_MS = 8_500;
const MIN_RETRY_BUDGET_MS = 3_000;

/**
 * Runs a ReceiptExtractor with strict schema sanitization, arithmetic verification,
 * total timeout budget, stage timing telemetry, and at most ONE re-extraction pass.
 */
export async function extractReceiptWithValidation(
  extractor: ReceiptExtractor,
  input: ReceiptExtractInput
): Promise<ReceiptScanResponse> {
  const startedAt = Date.now();
  const totalBudgetMs =
    input.options?.totalTimeoutMs ??
    (Number(process.env.GEMINI_TOTAL_TIMEOUT_MS) || DEFAULT_TOTAL_BUDGET_MS);

  let totalCostUsd: number | null = null;
  let validationMs = 0;

  // Attempt 1
  const first = await extractor.extract({
    ...input,
    remainingBudgetMs: input.remainingBudgetMs ?? totalBudgetMs,
  });
  if (typeof first.estimatedCostUsd === "number") {
    totalCostUsd = first.estimatedCostUsd;
  }

  const v1Start = Date.now();
  let receipt = sanitizeExtractedReceipt(first.receipt);
  let validation = validateReceiptArithmetic(receipt);
  validationMs += Date.now() - v1Start;

  let attempts = 1;
  let modelUsed = first.model;
  let fallbackUsed = Boolean(first.fallbackUsed);
  let firstTokenMs = first.firstTokenMs ?? null;
  let responseCompleteMs = first.responseCompleteMs ?? Date.now() - startedAt;

  // Retry once ONLY if arithmetic fails AND enough total timeout budget remains
  const remainingAfterFirst = totalBudgetMs - (Date.now() - startedAt);
  if (!validation.valid && remainingAfterFirst >= MIN_RETRY_BUDGET_MS) {
    attempts = 2;
    try {
      const second = await extractor.extract({
        ...input,
        retryHint: validation.summaryForRetry,
        remainingBudgetMs: Math.min(remainingAfterFirst, 4_200),
        options: {
          ...input.options,
          // Upgrade Pass 2 visual resolution to crisp tiled HIGH when Pass 1 has arithmetic mismatch
          mediaResolution: "MEDIA_RESOLUTION_HIGH",
        },
      });
      if (typeof second.estimatedCostUsd === "number") {
        totalCostUsd = Number(((totalCostUsd ?? 0) + second.estimatedCostUsd).toFixed(6));
      }

      const v2Start = Date.now();
      const candidateReceipt = sanitizeExtractedReceipt(second.receipt);
      const candidateValidation = validateReceiptArithmetic(candidateReceipt);
      validationMs += Date.now() - v2Start;

      modelUsed = second.model;
      fallbackUsed = fallbackUsed || Boolean(second.fallbackUsed);
      responseCompleteMs = Date.now() - startedAt - validationMs;

      if (
        candidateValidation.valid ||
        candidateValidation.issues.length <= validation.issues.length
      ) {
        receipt = candidateReceipt;
        validation = candidateValidation;
      }
    } catch {
      // Keep first-pass receipt for manual review if retry times out or fails
    }
  }

  const totalServerMs = Date.now() - startedAt;
  const needsReview =
    !validation.valid ||
    receipt.merchant === null ||
    receipt.transaction_date === null ||
    receipt.warnings.length > 0 ||
    receipt.unreadable_fields.length > 0;

  return {
    extractor: extractor.id,
    model: modelUsed,
    fallbackUsed,
    attempts,
    latencyMs: totalServerMs,
    estimatedCostUsd: totalCostUsd,
    timings: {
      preprocessMs: null,
      uploadMs: null,
      firstTokenMs,
      responseCompleteMs,
      validationMs,
      totalMs: totalServerMs,
    },
    receipt,
    validation,
    needsReview,
  };
}
