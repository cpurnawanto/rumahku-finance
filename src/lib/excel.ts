import * as XLSX from "xlsx";
import type {
  Budget,
  Category,
  HouseholdMember,
  MonthlyBalance,
  Transaction,
  TransactionType,
} from "../domain";
import { activeTransactions, computeMonthSummary, getMonthKey } from "./finance";

export function exportHouseholdWorkbook(
  month: string,
  householdName: string,
  transactions: Transaction[],
  categories: Category[],
  budgets: Budget[],
  monthlyBalances: MonthlyBalance[],
  members: HouseholdMember[]
): void {
  const catMap = new Map(categories.map((c) => [c.id, c.name]));
  const memberMap = new Map(members.map((m) => [m.user_id, m.display_name]));
  const active = activeTransactions(transactions).filter(
    (t) => getMonthKey(t.transaction_date) === month
  );

  const summary = computeMonthSummary(month, transactions, monthlyBalances);

  const summaryRows = [
    { Komponen: "Keluarga", Nilai: householdName },
    { Komponen: "Periode", Nilai: month.slice(0, 7) },
    { Komponen: "Saldo Awal", Nilai: summary.openingBalance },
    { Komponen: "Total Pemasukan (Income)", Nilai: summary.totalIncome },
    { Komponen: "Total Pengeluaran (Expense)", Nilai: summary.totalExpense },
    { Komponen: "Saldo Akhir", Nilai: summary.endingBalance },
    {
      Komponen: "Total Transfer Internal (Tidak Mengubah Saldo)",
      Nilai: summary.totalTransfer,
    },
    { Komponen: "Jumlah Transaksi", Nilai: summary.transactionCount },
  ];

  const txRows = active
    .slice()
    .sort((a, b) => a.transaction_date.localeCompare(b.transaction_date))
    .map((tx) => ({
      Tanggal: tx.transaction_date,
      Jenis:
        tx.type === "income"
          ? "Pemasukan"
          : tx.type === "expense"
          ? "Pengeluaran"
          : "Transfer Internal",
      Kategori: tx.category_id ? catMap.get(tx.category_id) ?? "Lainnya" : "Transfer",
      Nominal: tx.amount,
      Keterangan: tx.description,
      Pembayar: memberMap.get(tx.paid_by) ?? tx.paid_by,
      Dicatat_Oleh: memberMap.get(tx.created_by) ?? tx.created_by,
      Status_Sync:
        tx.sync_status === "pending"
          ? "Menunggu internet"
          : tx.sync_status === "failed"
          ? "Gagal sinkronisasi"
          : "Tersinkronisasi",
    }));

  const expenseSpent = new Map<string, number>();
  for (const tx of active) {
    if (tx.type !== "expense" || !tx.category_id) continue;
    expenseSpent.set(
      tx.category_id,
      (expenseSpent.get(tx.category_id) ?? 0) + tx.amount
    );
  }

  const budgetRows = categories
    .filter((c) => c.type === "expense")
    .map((c) => {
      const b = budgets.find((item) => item.month === month && item.category_id === c.id);
      const planned = b?.planned_amount ?? 0;
      const actual = expenseSpent.get(c.id) ?? 0;
      return {
        Kategori: c.name,
        Anggaran: planned,
        Realisasi: actual,
        Selisih: planned - actual,
      };
    });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), "Ringkasan");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(txRows), "Transaksi");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(budgetRows), "Anggaran");

  XLSX.writeFile(wb, `RUMAHKU-Finance-${month.slice(0, 7)}.xlsx`);
}

export interface ImportedRowPreview {
  rowIndex: number;
  transaction_date: string;
  type: TransactionType;
  categoryName: string;
  amount: number;
  description: string;
  payerHint: string;
  needsTransferReview: boolean;
}

function normalizeDateCell(raw: unknown): string {
  if (typeof raw === "number") {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed) {
      return `${parsed.y}-${String(parsed.m).padStart(2, "0")}-${String(
        parsed.d
      ).padStart(2, "0")}`;
    }
  }
  const text = String(raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const dmy = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  return "2026-12-01";
}

function parseAmountCell(raw: unknown): number {
  if (typeof raw === "number") return Math.abs(Math.round(raw));
  const cleaned = String(raw ?? "")
    .replace(/[^\d-]/g, "")
    .trim();
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? Math.abs(Math.round(parsed)) : 0;
}

export async function parseExcelTransactionsPreview(
  file: File
): Promise<ImportedRowPreview[]> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const sheetName =
    wb.SheetNames.find((n) => /transaksi|expense|income|cash/i.test(n)) ??
    wb.SheetNames[0];
  const sheet = wb.Sheets[sheetName];
  if (!sheet) return [];

  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
  });

  const previews: ImportedRowPreview[] = [];
  rows.forEach((row, idx) => {
    const entries = Object.entries(row);
    const findVal = (re: RegExp) =>
      entries.find(([k]) => re.test(k.trim()))?.[1] ?? "";

    const rawAmount = findVal(/nominal|amount|jumlah|rp|nilai/i);
    const amount = parseAmountCell(rawAmount);
    if (amount <= 0) return;

    const rawType = String(findVal(/jenis|type|tipe/i)).toLowerCase();
    const rawCategory = String(findVal(/kategori|category/i)).trim() || "Lainnya";
    const rawDesc = String(findVal(/keterangan|deskripsi|note|catatan|desc/i)).trim();
    const rawPayer = String(findVal(/pembayar|paid|oleh|akun/i)).trim();
    const rawDate = findVal(/tanggal|date|tgl/i);

    const lowerCombined = `${rawCategory} ${rawDesc}`.toLowerCase();
    const looksLikeTransfer =
      /transfer|\btf\b|saving|tabungan/.test(lowerCombined) ||
      /transfer/.test(rawType);

    let type: TransactionType = "expense";
    if (looksLikeTransfer) {
      type = "transfer";
    } else if (/income|pemasukan|masuk/.test(rawType)) {
      type = "income";
    }

    previews.push({
      rowIndex: idx + 2,
      transaction_date: normalizeDateCell(rawDate),
      type,
      categoryName: rawCategory,
      amount,
      description: rawDesc || rawCategory,
      payerHint: rawPayer,
      needsTransferReview: looksLikeTransfer,
    });
  });

  return previews;
}
