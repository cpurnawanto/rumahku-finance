import type { Category, HouseholdMember, MonthlyBalance, Transaction } from "../domain";

export interface MonthSummary {
  month: string;
  openingBalance: number;
  totalIncome: number;
  totalExpense: number;
  totalTransfer: number;
  endingBalance: number;
  transactionCount: number;
}

export interface CategorySummaryRow {
  categoryId: string | null;
  categoryName: string;
  total: number;
  count: number;
  share: number;
}

export interface PayerSummaryRow {
  userId: string;
  displayName: string;
  incomeTotal: number;
  expenseTotal: number;
  transferTotal: number;
  count: number;
}

export function getMonthKey(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(y, m - 1 + deltaMonths, 1);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}-01`;
}

export function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(y, m - 1, 1);
  return new Intl.DateTimeFormat("id-ID", {
    month: "long",
    year: "numeric",
  }).format(d);
}

export function formatShortDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
  }).format(dt);
}

export function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function activeTransactions(transactions: Transaction[]): Transaction[] {
  return transactions.filter((t) => !t.deleted_at);
}

/**
 * Resolves the opening balance for a target month:
 * 1. Explicit entry in monthly_balances for `month` takes precedence.
 * 2. Otherwise rolls forward from the latest prior explicit monthly_balance.
 */
export function resolveOpeningBalance(
  month: string,
  monthlyBalances: MonthlyBalance[],
  transactions: Transaction[]
): { amount: number; isExplicit: boolean } {
  const explicit = monthlyBalances.find((b) => b.month === month);
  if (explicit) {
    return { amount: explicit.opening_balance, isExplicit: true };
  }

  const active = activeTransactions(transactions);
  const priorBalances = monthlyBalances
    .filter((b) => b.month < month)
    .sort((a, b) => a.month.localeCompare(b.month));

  const anchor = priorBalances.at(-1);
  if (!anchor) {
    // Roll up all transactions before this month from 0
    let net = 0;
    for (const tx of active) {
      if (getMonthKey(tx.transaction_date) < month) {
        if (tx.type === "income") net += tx.amount;
        else if (tx.type === "expense") net -= tx.amount;
      }
    }
    return { amount: net, isExplicit: false };
  }

  let running = anchor.opening_balance;
  for (const tx of active) {
    const txMonth = getMonthKey(tx.transaction_date);
    if (txMonth >= anchor.month && txMonth < month) {
      if (tx.type === "income") running += tx.amount;
      else if (tx.type === "expense") running -= tx.amount;
    }
  }
  return { amount: running, isExplicit: false };
}

export function computeMonthSummary(
  month: string,
  transactions: Transaction[],
  monthlyBalances: MonthlyBalance[]
): MonthSummary {
  const active = activeTransactions(transactions);
  const { amount: openingBalance } = resolveOpeningBalance(
    month,
    monthlyBalances,
    active
  );

  let totalIncome = 0;
  let totalExpense = 0;
  let totalTransfer = 0;
  let transactionCount = 0;

  for (const tx of active) {
    if (getMonthKey(tx.transaction_date) !== month) continue;
    transactionCount += 1;
    if (tx.type === "income") totalIncome += tx.amount;
    else if (tx.type === "expense") totalExpense += tx.amount;
    else if (tx.type === "transfer") totalTransfer += tx.amount;
  }

  return {
    month,
    openingBalance,
    totalIncome,
    totalExpense,
    totalTransfer,
    endingBalance: openingBalance + totalIncome - totalExpense,
    transactionCount,
  };
}

export function computeCategoryBreakdown(
  month: string,
  type: "income" | "expense",
  transactions: Transaction[],
  categories: Category[]
): CategorySummaryRow[] {
  const catMap = new Map(categories.map((c) => [c.id, c.name]));
  const totals = new Map<string, { total: number; count: number }>();

  let grandTotal = 0;
  for (const tx of activeTransactions(transactions)) {
    if (getMonthKey(tx.transaction_date) !== month || tx.type !== type) continue;
    const key = tx.category_id ?? "__uncategorized__";
    const cur = totals.get(key) ?? { total: 0, count: 0 };
    cur.total += tx.amount;
    cur.count += 1;
    totals.set(key, cur);
    grandTotal += tx.amount;
  }

  return Array.from(totals.entries())
    .map(([key, stat]) => ({
      categoryId: key === "__uncategorized__" ? null : key,
      categoryName:
        key === "__uncategorized__" ? "Tanpa Kategori" : catMap.get(key) ?? "Lainnya",
      total: stat.total,
      count: stat.count,
      share: grandTotal > 0 ? Math.round((stat.total / grandTotal) * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total);
}

export function computePayerBreakdown(
  month: string,
  transactions: Transaction[],
  members: HouseholdMember[]
): PayerSummaryRow[] {
  const map = new Map<string, PayerSummaryRow>();
  for (const m of members) {
    map.set(m.user_id, {
      userId: m.user_id,
      displayName: m.display_name,
      incomeTotal: 0,
      expenseTotal: 0,
      transferTotal: 0,
      count: 0,
    });
  }

  for (const tx of activeTransactions(transactions)) {
    if (getMonthKey(tx.transaction_date) !== month) continue;
    const row = map.get(tx.paid_by) ?? {
      userId: tx.paid_by,
      displayName: "Anggota",
      incomeTotal: 0,
      expenseTotal: 0,
      transferTotal: 0,
      count: 0,
    };
    if (tx.type === "income") row.incomeTotal += tx.amount;
    else if (tx.type === "expense") row.expenseTotal += tx.amount;
    else row.transferTotal += tx.amount;
    row.count += 1;
    map.set(tx.paid_by, row);
  }

  return Array.from(map.values());
}
