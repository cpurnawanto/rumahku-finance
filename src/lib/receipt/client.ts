import { supabase } from "../supabase";
import {
  maskSensitiveText,
  type ExtractedReceipt,
  type ReceiptExtractorId,
  type ReceiptScanResponse,
} from "./schema";

export interface ScanReceiptApiParams {
  extractor?: ReceiptExtractorId;
  imageBase64?: string;
  mimeType?: string;
  rawText?: string;
  categories: string[];
}

export async function callScanReceiptApi(
  params: ScanReceiptApiParams
): Promise<ReceiptScanResponse> {
  const { data } = await supabase.auth.getSession();
  const accessToken = data.session?.access_token;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const resp = await fetch("/api/scan-receipt", {
    method: "POST",
    headers,
    body: JSON.stringify(params),
  });

  const body = (await resp.json().catch(() => ({}))) as ReceiptScanResponse & {
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      body.error || `Server ekstraksi struk gagal (HTTP ${resp.status}).`
    );
  }
  return body;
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
    // Non-blocking if migration 007 hasn't been applied yet
    console.warn("Gagal menyimpan data uji koreksi struk:", error.message);
  }
}
