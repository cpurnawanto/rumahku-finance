import type {
  ReceiptExtractInput,
  ReceiptExtractor,
} from "../../src/lib/receipt/extractor";
import {
  sanitizeExtractedReceipt,
  validateReceiptArithmetic,
  type ReceiptScanResponse,
} from "../../src/lib/receipt/schema";

/**
 * Runs a ReceiptExtractor with strict schema sanitization, arithmetic verification,
 * and at most ONE automatic re-extraction pass carrying the exact discrepancy.
 */
export async function extractReceiptWithValidation(
  extractor: ReceiptExtractor,
  input: ReceiptExtractInput
): Promise<ReceiptScanResponse> {
  const startedAt = Date.now();
  let totalCostUsd: number | null = null;

  // Attempt 1
  const first = await extractor.extract(input);
  if (typeof first.estimatedCostUsd === "number") {
    totalCostUsd = first.estimatedCostUsd;
  }

  let receipt = sanitizeExtractedReceipt(first.receipt);
  let validation = validateReceiptArithmetic(receipt);
  let attempts = 1;
  let modelUsed = first.model;

  // Retry once if arithmetic fails or critical total/items are missing
  if (!validation.valid) {
    attempts = 2;
    const second = await extractor.extract({
      ...input,
      retryHint: validation.summaryForRetry,
    });
    if (typeof second.estimatedCostUsd === "number") {
      totalCostUsd = Number(((totalCostUsd ?? 0) + second.estimatedCostUsd).toFixed(6));
    }
    const candidateReceipt = sanitizeExtractedReceipt(second.receipt);
    const candidateValidation = validateReceiptArithmetic(candidateReceipt);
    modelUsed = second.model;

    // Prefer retry result if valid or has fewer issues
    if (
      candidateValidation.valid ||
      candidateValidation.issues.length <= validation.issues.length
    ) {
      receipt = candidateReceipt;
      validation = candidateValidation;
    }
  }

  const needsReview =
    !validation.valid ||
    receipt.merchant === null ||
    receipt.transaction_date === null ||
    receipt.warnings.length > 0 ||
    receipt.unreadable_fields.length > 0;

  return {
    extractor: extractor.id,
    model: modelUsed,
    attempts,
    latencyMs: Date.now() - startedAt,
    estimatedCostUsd: totalCostUsd,
    receipt,
    validation,
    needsReview,
  };
}
