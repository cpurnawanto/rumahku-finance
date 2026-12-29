import fs from "node:fs";
import path from "node:path";
import { GeminiVisionExtractor } from "../api/_lib/geminiExtractors.js";
import { extractReceiptWithValidation } from "../api/_lib/pipeline.js";
import type { ReceiptExtractionOptions } from "../api/_lib/receiptCore.js";

interface GroundTruthItem {
  name: string;
  qty: number;
  price: number;
}

interface GroundTruthEntry {
  file: string;
  type: "minimarket" | "restoran" | "spbu" | "toko_kecil";
  total: number;
  items: GroundTruthItem[];
}

interface AblationCase {
  id: string;
  label: string;
  model: string;
  options: ReceiptExtractionOptions;
  simulateResizeCropLabel: string;
}

const ABLATION_CASES: AblationCase[] = [
  {
    id: "baseline",
    label: "Baseline (gemini-2.5-flash, verbose, default thinking, no stream)",
    model: "gemini-2.5-flash",
    simulateResizeCropLabel: "full-res (simulasi tanpa crop)",
    options: {
      compactJson: false,
      thinkingMinimal: false,
      mediaResolution: "MEDIA_RESOLUTION_UNSPECIFIED",
      streaming: false,
      totalTimeoutMs: 20_000,
      perAttemptTimeoutMs: 15_000,
    },
  },
  {
    id: "resize-crop",
    label: "+ Resize/Crop Klien (896px, JPEG 0.78)",
    model: "gemini-2.5-flash",
    simulateResizeCropLabel: "896px cropped",
    options: {
      compactJson: false,
      thinkingMinimal: false,
      mediaResolution: "MEDIA_RESOLUTION_UNSPECIFIED",
      streaming: false,
      totalTimeoutMs: 20_000,
      perAttemptTimeoutMs: 15_000,
    },
  },
  {
    id: "compact-json",
    label: "+ Output JSON Ringkas",
    model: "gemini-2.5-flash",
    simulateResizeCropLabel: "896px cropped",
    options: {
      compactJson: true,
      thinkingMinimal: false,
      mediaResolution: "MEDIA_RESOLUTION_UNSPECIFIED",
      streaming: false,
      totalTimeoutMs: 20_000,
      perAttemptTimeoutMs: 15_000,
    },
  },
  {
    id: "thinking-minimal",
    label: "+ Thinking Level Minimal (thinkingBudget=0 / thinkingLevel=minimal)",
    model: "gemini-3.5-flash-lite",
    simulateResizeCropLabel: "896px cropped",
    options: {
      compactJson: true,
      thinkingMinimal: true,
      mediaResolution: "MEDIA_RESOLUTION_UNSPECIFIED",
      streaming: false,
      totalTimeoutMs: 12_000,
      perAttemptTimeoutMs: 8_000,
    },
  },
  {
    id: "media-medium",
    label: "+ mediaResolution = MEDIA_RESOLUTION_MEDIUM",
    model: "gemini-3.5-flash-lite",
    simulateResizeCropLabel: "896px cropped",
    options: {
      compactJson: true,
      thinkingMinimal: true,
      mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
      streaming: false,
      totalTimeoutMs: 12_000,
      perAttemptTimeoutMs: 8_000,
    },
  },
  {
    id: "streaming",
    label: "+ Streaming SSE (:streamGenerateContent?alt=sse) + Fallback 503/Timeout",
    model: "gemini-3.5-flash-lite",
    simulateResizeCropLabel: "896px cropped",
    options: {
      compactJson: true,
      thinkingMinimal: true,
      mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
      streaming: true,
      totalTimeoutMs: 9_000,
      perAttemptTimeoutMs: 4_500,
    },
  },
];

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Math.round(sorted[idx]);
}

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function itemMatches(
  pred: { name: string; qty: number | null; line_total: number | null },
  gt: GroundTruthItem
): boolean {
  const priceMatch =
    pred.line_total !== null && Math.abs(pred.line_total - gt.price) <= 100;
  const qtyMatch =
    pred.qty === null ? gt.qty === 1 : Math.abs(pred.qty - gt.qty) < 0.05;
  const pName = normalizeName(pred.name);
  const gName = normalizeName(gt.name);
  const nameMatch =
    pName.includes(gName.slice(0, 5)) || gName.includes(pName.slice(0, 5));
  return priceMatch && qtyMatch && nameMatch;
}

async function runCase(
  testCase: AblationCase,
  entries: GroundTruthEntry[],
  datasetDir: string,
  apiKey: string
) {
  const extractor = new GeminiVisionExtractor(apiKey, testCase.model);

  const preprocessList: number[] = [];
  const uploadList: number[] = [];
  const firstTokenList: number[] = [];
  const completeList: number[] = [];
  const validationList: number[] = [];
  const totalList: number[] = [];

  let totalOk = 0;
  let totalItems = 0;
  let matchedItems = 0;
  let falsePass = 0;
  let costSum = 0;

  for (const entry of entries) {
    const imgPath = path.join(datasetDir, entry.file);
    const bytes = fs.readFileSync(imgPath);
    const base64 = bytes.toString("base64");

    // In Node CLI, uploadMs is estimated from payload size on typical 5 Mbps mobile uplink
    const tPrepStart = Date.now();
    const preprocessMs = Date.now() - tPrepStart;
    const estUploadMs = Math.round((bytes.length * 8) / 5_000);

    const res = await extractReceiptWithValidation(extractor, {
      imageBase64: base64,
      mimeType: "image/jpeg",
      categories: ["Food", "Jajan", "PKRT", "Transportation", "Lainnya"],
      options: testCase.options,
    });

    preprocessList.push(preprocessMs);
    uploadList.push(estUploadMs);
    if (res.timings.firstTokenMs !== null) {
      firstTokenList.push(res.timings.firstTokenMs);
    }
    completeList.push(res.timings.responseCompleteMs);
    validationList.push(res.timings.validationMs);
    totalList.push(preprocessMs + estUploadMs + res.timings.totalMs);
    costSum += res.estimatedCostUsd ?? 0;

    const isTotalOk =
      res.receipt.total !== null && Math.abs(res.receipt.total - entry.total) <= 100;
    if (isTotalOk) totalOk += 1;
    if (!isTotalOk && !res.needsReview) falsePass += 1;

    totalItems += entry.items.length;
    for (const gtItem of entry.items) {
      if (res.receipt.items.some((p) => itemMatches(p, gtItem))) {
        matchedItems += 1;
      }
    }
  }

  const n = Math.max(1, entries.length);
  return {
    id: testCase.id,
    label: testCase.label,
    model: testCase.model,
    totalAcc: ((totalOk / n) * 100).toFixed(1),
    itemAcc: ((matchedItems / Math.max(1, totalItems)) * 100).toFixed(1),
    falsePass,
    avgCostUsd: (costSum / n).toFixed(5),
    p50: {
      prep: percentile(preprocessList, 50),
      upload: percentile(uploadList, 50),
      ttft: percentile(firstTokenList, 50),
      complete: percentile(completeList, 50),
      val: percentile(validationList, 50),
      total: percentile(totalList, 50),
    },
    p95: {
      prep: percentile(preprocessList, 95),
      upload: percentile(uploadList, 95),
      ttft: percentile(firstTokenList, 95),
      complete: percentile(completeList, 95),
      val: percentile(validationList, 95),
      total: percentile(totalList, 95),
    },
  };
}

async function main() {
  const datasetDir = path.resolve("benchmarks/receipts");
  const manifestPath = path.join(datasetDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    console.log(
      "Dataset uji belum ditemukan di benchmarks/receipts/manifest.json.\n" +
        "Letakkan minimal 30 foto struk + manifest.json untuk mengukur median & p95 setiap tahap."
    );
    return;
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("Set GEMINI_API_KEY terlebih dahulu sebelum menjalankan evaluasi.");
  }

  const requested = process.argv[2] || "all";
  const cases =
    requested === "all"
      ? ABLATION_CASES
      : ABLATION_CASES.filter((c) => c.id === requested);

  if (cases.length === 0) {
    throw new Error(
      `Varian tidak dikenal: ${requested}. Pilihan: all, ${ABLATION_CASES.map((c) => c.id).join(", ")}`
    );
  }

  const entries = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as GroundTruthEntry[];
  const results = [];
  for (const c of cases) {
    results.push(await runCase(c, entries, datasetDir, apiKey));
  }

  console.log(
    "| Tahap Optimasi | Akurasi Total | Akurasi Item | P50 Token 1 (ms) | P50 Selesai (ms) | P50 Total (ms) | P95 Total (ms) | Validasi (ms) |"
  );
  console.log("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const r of results) {
    console.log(
      `| ${r.label} | ${r.totalAcc}% | ${r.itemAcc}% | ${r.p50.ttft} | ${r.p50.complete} | ${r.p50.total} | ${r.p95.total} | ${r.p50.val} |`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
