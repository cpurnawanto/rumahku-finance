import type { Category, ReceiptItem } from "../domain";
import { todayISO } from "./finance";

export interface ParsedReceipt {
  merchant: string;
  transactionDate: string;
  items: ReceiptItem[];
  totalAmount: number;
  suggestedCategoryId: string | null;
  rawText: string;
}

const MONTH_ID_MAP: Record<string, string> = {
  jan: "01",
  januari: "01",
  feb: "02",
  februari: "02",
  mar: "03",
  maret: "03",
  apr: "04",
  april: "04",
  mei: "05",
  may: "05",
  jun: "06",
  juni: "06",
  jul: "07",
  juli: "07",
  agu: "08",
  agustus: "08",
  aug: "08",
  sep: "09",
  september: "09",
  okt: "10",
  oktober: "10",
  oct: "10",
  nov: "11",
  november: "11",
  des: "12",
  desember: "12",
  dec: "12",
};

const SUMMARY_LINE_RE =
  /\b(sub\s*total|subtotal|grand\s*total|total\s*belanja|total\s*harga|total|jumlah|tunai|cash|kembali|kembalian|change|ppn|tax|pajak|diskon|discount|potongan|hemat|qris|debit|kredit|credit|gopay|ovo|dana|shopeepay|bca|mandiri|bri|bni|member|poin|point|anda\s+hemat)\b/i;

const NOISE_LINE_RE =
  /\b(npwp|telp|tlp|phone|jl\.|jalan|kasir|cashier|struk|receipt|terima\s+kasih|thank\s+you|selamat|instagram|www\.|http|no\.|trx|nota|tanggal|date|waktu|time)\b/i;

/**
 * Enhances a photo of a paper receipt on an offscreen canvas (grayscale + contrast boost)
 * before passing it to Tesseract OCR.
 */
export async function preprocessReceiptImage(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Gagal membaca gambar struk"));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Format gambar tidak didukung"));
    el.src = dataUrl;
  });

  const maxWidth = 1400;
  const scale = img.width > maxWidth ? maxWidth / img.width : 1;
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;

  ctx.drawImage(img, 0, 0, width, height);
  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;

  // Grayscale + moderate contrast stretch for thermal receipt readability
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const contrasted = Math.min(255, Math.max(0, (lum - 128) * 1.45 + 132));
    d[i] = contrasted;
    d[i + 1] = contrasted;
    d[i + 2] = contrasted;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.9);
}

function parseRupiahToken(token: string): number {
  const cleaned = token
    .replace(/rp/gi, "")
    .replace(/[oO]/g, "0")
    .replace(/[^\d.,]/g, "")
    .trim();
  if (!cleaned) return 0;

  // Handle trailing ,00 or .00 decimals on POS receipts (e.g. 74,500.00 or 74.500,00)
  const withoutTrailingDecimals = cleaned.replace(/([.,])00$/, "");
  const digits = withoutTrailingDecimals.replace(/[^\d]/g, "");
  const num = Number(digits);
  if (!Number.isFinite(num) || num < 100 || num > 500_000_000) return 0;
  return Math.round(num);
}

function extractTrailingPrice(line: string): { label: string; price: number } | null {
  // Match trailing price like "74.500", "Rp 29.000", "18,500", "36000"
  const match = line.match(/(?:rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+|\d{4,9})(?:[.,]00)?\s*$/i);
  if (!match || match.index === undefined) return null;
  const price = parseRupiahToken(match[1]);
  if (price <= 0) return null;
  const label = line.slice(0, match.index).replace(/[:\-–|]+$/, "").trim();
  return { label, price };
}

function extractDateFromText(text: string): string {
  const iso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  }

  const dmy = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|\d{2})\b/);
  if (dmy) {
    const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    const month = Number(dmy[2]);
    const day = Number(dmy[1]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  const textMonth = text.match(/\b(\d{1,2})\s+([a-zA-Z]+)\s+(20\d{2}|\d{2})\b/);
  if (textMonth) {
    const m = MONTH_ID_MAP[textMonth[2].toLowerCase()];
    if (m) {
      const year = textMonth[3].length === 2 ? `20${textMonth[3]}` : textMonth[3];
      return `${year}-${m}-${textMonth[1].padStart(2, "0")}`;
    }
  }

  return todayISO();
}

function extractQtyPrefix(label: string): { cleanName: string; qty: number } {
  const prefixMatch = label.match(/^(\d{1,3})\s*[xX×*]\s+(.+)$/);
  if (prefixMatch) {
    return {
      qty: Math.max(1, Number(prefixMatch[1])),
      cleanName: prefixMatch[2].trim(),
    };
  }
  const suffixMatch = label.match(/^(.+?)\s+(\d{1,3})\s*[xX×*]$/);
  if (suffixMatch) {
    return {
      qty: Math.max(1, Number(suffixMatch[2])),
      cleanName: suffixMatch[1].trim(),
    };
  }
  // Handle "2 x 18.000" style leftover
  const cleanName = label.replace(/\s+\d+\s*[xX×]\s*[\d.,]+$/, "").trim();
  return { qty: 1, cleanName };
}

function suggestCategoryId(
  combinedText: string,
  categories: Category[]
): string | null {
  const expenseCats = categories.filter((c) => c.type === "expense" && c.is_active);
  const findByName = (re: RegExp) =>
    expenseCats.find((c) => re.test(c.name))?.id ?? null;

  const lower = combinedText.toLowerCase();
  if (/\b(pertamina|spbu|pertamax|pertalite|bensin|parkir|tol|grab|gojek|maxim)\b/.test(lower)) {
    return findByName(/transportation|kendaraan/i);
  }
  if (/\b(apotek|kimia farma|k24|halodoc|klinik|rs|dokter|obat|vitamin|paracetamol)\b/.test(lower)) {
    return findByName(/health|medical/i);
  }
  if (/\b(pln|listrik|token|pdam|wifi|biznet|indihome|gas)\b/.test(lower)) {
    return findByName(/home|internet/i);
  }
  if (/\b(deterjen|sabun|pewangi|molto|rinso|sunlight|tisu|spons|pembersih|pkrt)\b/.test(lower)) {
    return findByName(/pkrt/i);
  }
  if (/\b(boba|mixue|momoyo|kopi|janji jiwa|fore|es|snack|roti|risol|donat|jajan)\b/.test(lower)) {
    return findByName(/jajan|food/i);
  }
  if (/\b(buah|apel|pisang|jeruk|mangga|melon|semangka|anggur)\b/.test(lower)) {
    return findByName(/buah|food/i);
  }
  return findByName(/^food$/i) ?? expenseCats[0]?.id ?? null;
}

export function parseReceiptText(
  rawText: string,
  categories: Category[]
): ParsedReceipt {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length >= 2);

  // Pick merchant from early non-numeric header lines
  let merchant = "Belanja Struk";
  for (const line of lines.slice(0, 5)) {
    if (
      !NOISE_LINE_RE.test(line) &&
      !SUMMARY_LINE_RE.test(line) &&
      /[a-zA-Z]{3,}/.test(line) &&
      !extractTrailingPrice(line)
    ) {
      merchant = line.replace(/[^a-zA-Z0-9\s.&'-]/g, "").trim() || merchant;
      break;
    }
  }

  const transactionDate = extractDateFromText(rawText);
  const items: ReceiptItem[] = [];
  let explicitTotal = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const parsed = extractTrailingPrice(line);

    if (SUMMARY_LINE_RE.test(line)) {
      if (/\b(grand\s*total|total\s*belanja|total\s*harga|^total|jumlah)\b/i.test(line)) {
        if (parsed && parsed.price > explicitTotal) {
          explicitTotal = parsed.price;
        } else if (!parsed && i + 1 < lines.length) {
          const nextPrice = extractTrailingPrice(lines[i + 1]);
          if (nextPrice && !nextPrice.label && nextPrice.price > explicitTotal) {
            explicitTotal = nextPrice.price;
          }
        }
      }
      continue;
    }

    if (NOISE_LINE_RE.test(line)) continue;

    if (parsed && parsed.label && /[a-zA-Z]{2,}/.test(parsed.label)) {
      const { cleanName, qty } = extractQtyPrefix(parsed.label);
      if (cleanName.length >= 2) {
        items.push({
          id: crypto.randomUUID(),
          name: cleanName,
          qty,
          price: parsed.price,
        });
      }
    } else if (
      !parsed &&
      /[a-zA-Z]{3,}/.test(line) &&
      i + 1 < lines.length &&
      /^\s*(?:qty|[\d]+\s*[xX×*]|rp)/i.test(lines[i + 1])
    ) {
      // Handle 2-line POS format:
      // Line 1: "BERAS PANDAN WANGI 5KG"
      // Line 2: "1 x 74.500     74.500"
      const nextParsed = extractTrailingPrice(lines[i + 1]);
      if (nextParsed && nextParsed.price > 0) {
        const qtyMatch = lines[i + 1].match(/^\s*(\d{1,3})\s*[xX×*]/);
        items.push({
          id: crypto.randomUUID(),
          name: line,
          qty: qtyMatch ? Math.max(1, Number(qtyMatch[1])) : 1,
          price: nextParsed.price,
        });
        i += 1;
      }
    }
  }

  const itemsSum = items.reduce((s, item) => s + item.price, 0);
  const totalAmount = explicitTotal > 0 ? explicitTotal : itemsSum;
  const suggestedCategoryId = suggestCategoryId(
    `${merchant} ${items.map((x) => x.name).join(" ")}`,
    categories
  );

  return {
    merchant,
    transactionDate,
    items,
    totalAmount,
    suggestedCategoryId,
    rawText,
  };
}
