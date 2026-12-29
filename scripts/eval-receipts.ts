import fs from "node:fs";
import path from "node:path";
import {
  GeminiVisionExtractor,
  PaddleOcrGeminiTextExtractor,
} from "../api/_lib/geminiExtractors";
import { extractReceiptWithValidation } from "../api/_lib/pipeline";
import type { ReceiptExtractor } from "../src/lib/receipt/extractor";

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

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function itemMatches(pred: { name: string; qty: number | null; line_total: number | null }, gt: GroundTruthItem): boolean {
  const priceMatch = pred.line_total !== null && Math.abs(pred.line_total - gt.price) <= 100;
  const qtyMatch = pred.qty === null ? gt.qty === 1 : Math.abs(pred.qty - gt.qty) < 0.05;
  const pName = normalizeName(pred.name);
  const gName = normalizeName(gt.name);
  const nameMatch = pName.includes(gName.slice(0, 5)) || gName.includes(pName.slice(0, 5));
  return priceMatch && qtyMatch && nameMatch;
}

async function main() {
  const datasetDir = path.resolve("benchmarks/receipts");
  const manifestPath = path.join(datasetDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    console.log(
      "Dataset uji belum ditemukan di benchmarks/receipts/manifest.json.\n" +
        "Letakkan foto struk + manifest.json (minimal 30 struk) untuk menjalankan benchmark."
    );
    return;
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("Set GEMINI_API_KEY terlebih dahulu sebelum menjalankan evaluasi.");
  }

  const entries = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as GroundTruthEntry[];
  const extractors: ReceiptExtractor[] = [new GeminiVisionExtractor(apiKey)];
  if (process.env.PADDLE_OCR_URL) {
    extractors.push(new PaddleOcrGeminiTextExtractor(apiKey));
  }

  for (const extractor of extractors) {
    let totalOk = 0;
    let totalItems = 0;
    let matchedItems = 0;
    let falsePass = 0;
    let latencySum = 0;
    let costSum = 0;

    for (const entry of entries) {
      const imgPath = path.join(datasetDir, entry.file);
      const base64 = fs.readFileSync(imgPath).toString("base64");
      const res = await extractReceiptWithValidation(extractor, {
        imageBase64: base64,
        mimeType: "image/jpeg",
        categories: ["Food", "Jajan", "PKRT", "Transportation", "Lainnya"],
      });

      latencySum += res.latencyMs;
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
    console.log({
      extractor: extractor.id,
      receipts: entries.length,
      totalAccuracyPct: Number(((totalOk / n) * 100).toFixed(1)),
      itemAccuracyPct: Number(((matchedItems / Math.max(1, totalItems)) * 100).toFixed(1)),
      falsePassCount: falsePass,
      avgLatencyMs: Math.round(latencySum / n),
      avgCostUsd: Number((costSum / n).toFixed(5)),
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
