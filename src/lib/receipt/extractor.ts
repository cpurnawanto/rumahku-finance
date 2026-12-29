import type { ExtractedReceipt, ReceiptExtractorId } from "./schema";

export interface ReceiptExtractInput {
  imageBase64?: string;
  mimeType?: string;
  rawText?: string;
  categories: string[];
  retryHint?: string;
}

export interface ReceiptExtractOutput {
  receipt: ExtractedReceipt;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number | null;
}

/**
 * Pluggable receipt extraction contract so vision multimodal models
 * and OCR+LLM pipelines can be swapped without changing callers.
 */
export interface ReceiptExtractor {
  readonly id: ReceiptExtractorId;
  readonly label: string;
  extract(input: ReceiptExtractInput): Promise<ReceiptExtractOutput>;
}
