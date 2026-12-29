export interface ExtractedReceiptItem {
  name: string;
  qty: number | null;
  unit_price: number | null;
  line_total: number | null;
  uncertain: boolean;
  reason: string | null;
}

export interface ExtractedReceipt {
  merchant: string | null;
  transaction_date: string | null;
  currency: "IDR";
  items: ExtractedReceiptItem[];
  subtotal: number | null;
  discount_total: number | null;
  tax_and_service: number | null;
  rounding: number | null;
  total: number | null;
  suggested_category: string | null;
  unreadable_fields: string[];
  warnings: string[];
}

export interface ArithmeticValidationResult {
  valid: boolean;
  itemsSum: number;
  expectedTotal: number | null;
  diff: number | null;
  flaggedItemIndices: number[];
  totalFlagged: boolean;
  issues: string[];
  summaryForRetry: string;
}

export type ReceiptExtractorId =
  | "gemini-vision"
  | "paddleocr-gemini-text"
  | "text-fallback";

export type MediaResolutionOption =
  | "MEDIA_RESOLUTION_UNSPECIFIED"
  | "MEDIA_RESOLUTION_LOW"
  | "MEDIA_RESOLUTION_MEDIUM"
  | "MEDIA_RESOLUTION_HIGH";

export interface ReceiptExtractionOptions {
  compactJson?: boolean;
  thinkingMinimal?: boolean;
  mediaResolution?: MediaResolutionOption;
  streaming?: boolean;
  totalTimeoutMs?: number;
  perAttemptTimeoutMs?: number;
  skipRetryOnTimeout?: boolean;
}

export interface ReceiptStageTimings {
  preprocessMs: number | null;
  uploadMs: number | null;
  firstTokenMs: number | null;
  responseCompleteMs: number;
  validationMs: number;
  totalMs: number;
}

export interface ReceiptScanResponse {
  extractor: ReceiptExtractorId;
  model: string;
  fallbackUsed: boolean;
  attempts: number;
  latencyMs: number;
  estimatedCostUsd: number | null;
  timings: ReceiptStageTimings;
  receipt: ExtractedReceipt;
  validation: ArithmeticValidationResult;
  needsReview: boolean;
}

export interface ReceiptExtractInput {
  imageBase64?: string;
  mimeType?: string;
  rawText?: string;
  categories: string[];
  retryHint?: string;
  options?: ReceiptExtractionOptions;
  remainingBudgetMs?: number;
  onFirstToken?: (elapsedMs: number) => void;
}

export interface ReceiptExtractOutput {
  receipt: ExtractedReceipt;
  model: string;
  fallbackUsed?: boolean;
  firstTokenMs?: number | null;
  responseCompleteMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number | null;
}

export interface ReceiptExtractor {
  readonly id: ReceiptExtractorId;
  readonly label: string;
  extract(input: ReceiptExtractInput): Promise<ReceiptExtractOutput>;
}

const CARD_PAN_RE = /\b(?:\d[ -]?){12,19}\b/g;
const MASKED_CARD_RE =
  /\b(?:x{2,}|[*]{2,})[\s-]*(?:x{2,}|[*]{2,}|\d{4})[\s-]*(?:\d{4}|x{4}|[*]{4})\b/gi;
const SENSITIVE_LABEL_RE =
  /\b(card(?:\s*no)?|kartu(?:\s*no)?|no\.?\s*kartu|member(?:\s*id)?|id\s*member|no\.?\s*ang(?:gota)?|rek(?:ening)?|virtual\s*account|va\b|cvv|pin|approval(?:\s*code)?|auth(?:\s*code)?|trace(?:\s*no)?|mid|tid)\s*[:#=-]?\s*[A-Za-z0-9*-]{4,}/gi;
const PHONE_RE = /\b(?:\+62|62|0)8\d{8,12}\b/g;

export function maskSensitiveText(input: string): string {
  if (!input) return input;
  return input
    .replace(SENSITIVE_LABEL_RE, (_m, label: string) => `${label}: [DISENSOR]`)
    .replace(CARD_PAN_RE, "[NO_KARTU_DISENSOR]")
    .replace(MASKED_CARD_RE, "[NO_KARTU_DISENSOR]")
    .replace(PHONE_RE, "[NO_HP_DISENSOR]")
    .replace(/\s+/g, " ")
    .trim();
}

function toSafeIntOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const num = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(num)) return null;
  return Math.round(num);
}

function toSafeQtyOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const num = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Number(num.toFixed(3));
}

const DISCOUNT_LINE_RE =
  /\b(hemat(?:\s+produk)?|diskon|disc\.?|voucher|potongan(?:\s+harga)?|kupon|cashback|rebate|total\s+hemat(?:\s+member)?)\b/i;

function isInlineDiscountRow(name: string, lineTotal: number | null): boolean {
  if (lineTotal !== null && lineTotal < 0) return true;
  if (DISCOUNT_LINE_RE.test(name) && lineTotal !== null && lineTotal > 0) {
    // Only treat positive-printed discount rows as discounts when the name itself is a discount/voucher label
    return /^\s*(?:hemat|diskon|disc\.?|voucher|potongan|kupon|cashback|rebate|total\s+hemat)/i.test(
      name
    );
  }
  return false;
}

export function sanitizeExtractedReceipt(raw: ExtractedReceipt): ExtractedReceipt {
  const cleanDate =
    raw.transaction_date && /^\d{4}-\d{2}-\d{2}$/.test(raw.transaction_date.trim())
      ? raw.transaction_date.trim()
      : null;

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const cleanItems: ExtractedReceiptItem[] = [];
  let inlineDiscountSum = 0;

  for (const item of rawItems) {
    const rawName = maskSensitiveText(String(item.name ?? ""));
    const rawLineTotal = toSafeIntOrNull(item.line_total);

    if (isInlineDiscountRow(rawName, rawLineTotal)) {
      if (rawLineTotal !== null && rawLineTotal !== 0) {
        inlineDiscountSum += Math.abs(rawLineTotal);
      }
      continue;
    }

    const lineTotal = rawLineTotal;
    const unitPrice = toSafeIntOrNull(item.unit_price);
    const qty = toSafeQtyOrNull(item.qty);
    const uncertain = Boolean(item.uncertain) || lineTotal === null;
    cleanItems.push({
      name: rawName,
      qty,
      unit_price: unitPrice,
      line_total: lineTotal,
      uncertain,
      reason: item.reason ? maskSensitiveText(String(item.reason)) : null,
    });
  }

  const rawDiscount = toSafeIntOrNull(raw.discount_total);
  const absRawDiscount = rawDiscount !== null ? Math.abs(rawDiscount) : null;
  const taxAndService = toSafeIntOrNull(raw.tax_and_service);
  const rounding = toSafeIntOrNull(raw.rounding);
  const total = toSafeIntOrNull(raw.total);

  let finalDiscount = absRawDiscount;
  if (inlineDiscountSum > 0) {
    if (!absRawDiscount || absRawDiscount === 0) {
      finalDiscount = inlineDiscountSum;
    } else if (total !== null) {
      const itemsSum = cleanItems.reduce((acc, it) => acc + (it.line_total ?? 0), 0);
      const baseAdd = (taxAndService ?? 0) + (rounding ?? 0);
      const diffExisting = Math.abs(total - (itemsSum - absRawDiscount + baseAdd));
      const diffCombined = Math.abs(
        total - (itemsSum - (absRawDiscount + inlineDiscountSum) + baseAdd)
      );
      if (diffCombined < diffExisting && diffCombined <= 100) {
        finalDiscount = absRawDiscount + inlineDiscountSum;
      }
    }
  }

  return {
    merchant: raw.merchant ? maskSensitiveText(String(raw.merchant)) : null,
    transaction_date: cleanDate,
    currency: "IDR",
    items: cleanItems,
    subtotal: toSafeIntOrNull(raw.subtotal),
    discount_total: finalDiscount,
    tax_and_service: taxAndService,
    rounding,
    total,
    suggested_category: raw.suggested_category
      ? String(raw.suggested_category).trim()
      : null,
    unreadable_fields: Array.isArray(raw.unreadable_fields)
      ? raw.unreadable_fields.map((s) => maskSensitiveText(String(s))).filter(Boolean)
      : [],
    warnings: Array.isArray(raw.warnings)
      ? raw.warnings.map((s) => maskSensitiveText(String(s))).filter(Boolean)
      : [],
  };
}

const LINE_TOLERANCE_IDR = 100;
const TOTAL_TOLERANCE_IDR = 100;

export function validateReceiptArithmetic(
  receipt: ExtractedReceipt
): ArithmeticValidationResult {
  const issues: string[] = [];
  const flaggedSet = new Set<number>();
  let totalFlagged = false;

  if (receipt.total === null || receipt.total <= 0) {
    totalFlagged = true;
    issues.push("Total belanja tidak terbaca atau bernilai null.");
  }

  if (receipt.items.length === 0) {
    issues.push("Tidak ada rincian item yang berhasil diekstrak.");
  }

  let itemsSum = 0;
  let hasNullLineTotal = false;

  receipt.items.forEach((item, idx) => {
    const rowLabel = `Baris ${idx + 1} (${item.name || "Tanpa nama"})`;

    if (item.line_total === null || item.line_total <= 0) {
      hasNullLineTotal = true;
      flaggedSet.add(idx);
      issues.push(`${rowLabel}: harga item tidak terbaca.`);
      return;
    }

    itemsSum += item.line_total;

    if (item.uncertain) {
      flaggedSet.add(idx);
      issues.push(`${rowLabel}: ${item.reason || "ditandai ragu oleh OCR"}.`);
    }

    if (item.qty !== null && item.unit_price !== null) {
      const calc = Math.round(item.qty * item.unit_price);
      const calcFromGrams =
        item.qty >= 20 ? Math.round((item.qty / 1000) * item.unit_price) : null;
      const matchesDirect = Math.abs(calc - item.line_total) <= LINE_TOLERANCE_IDR;
      const matchesGrams =
        calcFromGrams !== null &&
        Math.abs(calcFromGrams - item.line_total) <= LINE_TOLERANCE_IDR;

      if (!matchesDirect && !matchesGrams) {
        flaggedSet.add(idx);
        issues.push(
          `${rowLabel}: ${item.qty} x ${item.unit_price} = ${calc}, berbeda dengan subtotal baris ${item.line_total}.`
        );
      }
    }
  });

  const discount = receipt.discount_total ?? 0;
  const taxAndService = receipt.tax_and_service ?? 0;
  const rounding = receipt.rounding ?? 0;

  let expectedTotal: number | null = null;
  let diff: number | null = null;

  if (receipt.items.length > 0 && !hasNullLineTotal) {
    expectedTotal = itemsSum - discount + taxAndService + rounding;

    if (receipt.subtotal !== null) {
      const matchesGrossSubtotal =
        Math.abs(itemsSum - receipt.subtotal) <= TOTAL_TOLERANCE_IDR;
      // Supermarkets like Super Indo print "Sub Total" net after inline HEMAT/discount
      const matchesNetSubtotal =
        discount > 0 &&
        Math.abs(itemsSum - discount - receipt.subtotal) <= TOTAL_TOLERANCE_IDR;
      if (!matchesGrossSubtotal && !matchesNetSubtotal) {
        issues.push(
          `Jumlah rincian item (${itemsSum}) berbeda dengan subtotal tercetak (${receipt.subtotal}).`
        );
      }
    }

    if (receipt.total !== null) {
      diff = receipt.total - expectedTotal;
      if (Math.abs(diff) > TOTAL_TOLERANCE_IDR) {
        totalFlagged = true;
        issues.push(
          `Selisih total: rincian (${itemsSum}) - diskon (${discount}) + pajak/service (${taxAndService}) + pembulatan (${rounding}) = ${expectedTotal}, sedangkan total struk = ${receipt.total} (selisih ${diff > 0 ? `+${diff}` : diff}).`
        );
      }
    }
  }

  if (receipt.unreadable_fields.length > 0) {
    issues.push(`Field tidak terbaca: ${receipt.unreadable_fields.join(", ")}.`);
  }

  const valid =
    issues.length === 0 &&
    !totalFlagged &&
    flaggedSet.size === 0 &&
    receipt.total !== null &&
    receipt.items.length > 0;

  const summaryForRetry =
    issues.length > 0
      ? `Validasi aritmetika gagal: ${issues.join(" ")}`
      : "";

  return {
    valid,
    itemsSum,
    expectedTotal,
    diff,
    flaggedItemIndices: Array.from(flaggedSet).sort((a, b) => a - b),
    totalFlagged,
    issues,
    summaryForRetry,
  };
}
