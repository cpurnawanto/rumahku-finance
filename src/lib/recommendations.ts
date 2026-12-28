import type {
  AnnualSavingPlan,
  AnnualSavingUse,
  Budget,
  Category,
  Transaction,
} from "../domain";
import { formatIDR } from "../money";
import { computeAnnualSavingSummary, isSavingCategoryName } from "./annualPlan";
import { activeTransactions, getMonthKey } from "./finance";

export type ProjectionStatus =
  | "over"
  | "risk"
  | "watch"
  | "underutilized"
  | "healthy";

export interface BudgetProjectionItem {
  categoryId: string;
  categoryName: string;
  planned: number;
  actual: number;
  projected: number;
  actualPct: number;
  projectedPct: number;
  remainingBudget: number;
  projectedDelta: number; // positive = projected overrun, negative = projected leftover
  safeDailyLimit: number;
  txCount: number;
  status: ProjectionStatus;
}

export interface UnbudgetedSpendItem {
  categoryId: string | null;
  categoryName: string;
  actual: number;
  txCount: number;
}

export type InsightTone = "danger" | "saving" | "optimize" | "good";

export interface AgentInsight {
  id: string;
  tone: InsightTone;
  tag: string;
  message: string;
  categoryId?: string;
}

export interface RecommendationAnalysis {
  daysInMonth: number;
  elapsedDays: number;
  remainingDays: number;
  monthProgressPct: number;
  isPastMonth: boolean;
  isFutureMonth: boolean;
  totalBudgeted: number;
  totalActualInBudgeted: number;
  totalProjectedInBudgeted: number;
  projections: BudgetProjectionItem[];
  unbudgeted: UnbudgetedSpendItem[];
  insights: AgentInsight[];
}

function getMonthDayMetrics(monthKey: string, referenceDate = new Date()) {
  const [year, month] = monthKey.split("-").map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const currentMonthKey = `${referenceDate.getFullYear()}-${String(
    referenceDate.getMonth() + 1
  ).padStart(2, "0")}-01`;

  if (monthKey < currentMonthKey) {
    return {
      daysInMonth,
      elapsedDays: daysInMonth,
      remainingDays: 0,
      monthProgressPct: 1,
      isPastMonth: true,
      isFutureMonth: false,
    };
  }

  if (monthKey > currentMonthKey) {
    return {
      daysInMonth,
      elapsedDays: 0,
      remainingDays: daysInMonth,
      monthProgressPct: 0,
      isPastMonth: false,
      isFutureMonth: true,
    };
  }

  const elapsedDays = Math.max(1, Math.min(daysInMonth, referenceDate.getDate()));
  const remainingDays = Math.max(0, daysInMonth - elapsedDays);
  return {
    daysInMonth,
    elapsedDays,
    remainingDays,
    monthProgressPct: elapsedDays / daysInMonth,
    isPastMonth: false,
    isFutureMonth: false,
  };
}

export function analyzeMonthRecommendations(
  monthKey: string,
  transactions: Transaction[],
  categories: Category[],
  budgets: Budget[],
  totalIncome: number,
  totalExpense: number,
  annualPlans: AnnualSavingPlan[] = [],
  annualUses: AnnualSavingUse[] = [],
  referenceDate = new Date()
): RecommendationAnalysis {
  const metrics = getMonthDayMetrics(monthKey, referenceDate);
  const active = activeTransactions(transactions).filter(
    (tx) => getMonthKey(tx.transaction_date) === monthKey && tx.type === "expense"
  );

  const spendMap = new Map<string, { total: number; count: number }>();
  for (const tx of active) {
    const key = tx.category_id ?? "__uncategorized__";
    const cur = spendMap.get(key) ?? { total: 0, count: 0 };
    cur.total += tx.amount;
    cur.count += 1;
    spendMap.set(key, cur);
  }

  const budgetMap = new Map<string, number>();
  for (const b of budgets) {
    if (b.month === monthKey && b.planned_amount > 0) {
      budgetMap.set(b.category_id, b.planned_amount);
    }
  }

  const projections: BudgetProjectionItem[] = [];
  const unbudgeted: UnbudgetedSpendItem[] = [];

  for (const cat of categories) {
    if (cat.type !== "expense" || !cat.is_active) continue;
    const planned = budgetMap.get(cat.id) ?? 0;
    const stat = spendMap.get(cat.id) ?? { total: 0, count: 0 };
    const actual = stat.total;

    if (planned <= 0) {
      if (actual > 0) {
        unbudgeted.push({
          categoryId: cat.id,
          categoryName: cat.name,
          actual,
          txCount: stat.count,
        });
      }
      continue;
    }

    const projected =
      metrics.isPastMonth || metrics.elapsedDays === 0
        ? actual
        : Math.round((actual / metrics.elapsedDays) * metrics.daysInMonth);

    const actualPct = Math.round((actual / planned) * 100);
    const projectedPct = Math.round((projected / planned) * 100);
    const remainingBudget = planned - actual;
    const projectedDelta = projected - planned;
    const safeDailyLimit =
      metrics.remainingDays > 0
        ? Math.max(0, Math.floor(remainingBudget / metrics.remainingDays))
        : Math.max(0, remainingBudget);

    const isSavingPos = isSavingCategoryName(cat.name);
    let status: ProjectionStatus = "healthy";
    if (isSavingPos) {
      // Saving diperlakukan sebagai pengeluaran wajib: mencapai/melebihi target itu baik.
      if (actual >= planned) {
        status = "healthy";
      } else if (metrics.monthProgressPct >= 0.4 && actualPct < 80) {
        status = "underutilized";
      }
    } else if (actual > planned) {
      status = "over";
    } else if (projected > planned) {
      status = "risk";
    } else if (projected >= planned * 0.85) {
      status = "watch";
    } else if (
      metrics.monthProgressPct >= 0.4 &&
      actualPct <= Math.round(metrics.monthProgressPct * 100 * 0.45) &&
      actualPct < 40
    ) {
      status = "underutilized";
    }

    projections.push({
      categoryId: cat.id,
      categoryName: cat.name,
      planned,
      actual,
      projected,
      actualPct,
      projectedPct,
      remainingBudget,
      projectedDelta,
      safeDailyLimit,
      txCount: stat.count,
      status,
    });
  }

  unbudgeted.sort((a, b) => b.actual - a.actual);

  const statusRank: Record<ProjectionStatus, number> = {
    over: 0,
    risk: 1,
    watch: 2,
    underutilized: 3,
    healthy: 4,
  };
  projections.sort((a, b) => {
    const rankDiff = statusRank[a.status] - statusRank[b.status];
    return rankDiff !== 0 ? rankDiff : b.projectedPct - a.projectedPct;
  });

  const totalBudgeted = projections.reduce((s, p) => s + p.planned, 0);
  const totalActualInBudgeted = projections.reduce((s, p) => s + p.actual, 0);
  const totalProjectedInBudgeted = projections.reduce((s, p) => s + p.projected, 0);

  const selectedYear = Number(monthKey.slice(0, 4));
  const selectedMonthNum = Number(monthKey.slice(5, 7));
  const annualSummary = computeAnnualSavingSummary(
    selectedYear,
    annualPlans,
    annualUses,
    transactions,
    categories
  );
  const currentMonthAnnualRow = annualSummary.months.find(
    (m) => m.month === selectedMonthNum
  );

  const insights = buildInsights({
    metrics,
    projections,
    unbudgeted,
    totalIncome,
    totalExpense,
    annualSummary,
    currentMonthAnnualRow,
  });

  return {
    ...metrics,
    totalBudgeted,
    totalActualInBudgeted,
    totalProjectedInBudgeted,
    projections,
    unbudgeted,
    insights,
  };
}

function buildInsights(params: {
  metrics: ReturnType<typeof getMonthDayMetrics>;
  projections: BudgetProjectionItem[];
  unbudgeted: UnbudgetedSpendItem[];
  totalIncome: number;
  totalExpense: number;
  annualSummary: ReturnType<typeof computeAnnualSavingSummary>;
  currentMonthAnnualRow?: ReturnType<typeof computeAnnualSavingSummary>["months"][number];
}): AgentInsight[] {
  const {
    metrics,
    projections,
    unbudgeted,
    totalIncome,
    totalExpense,
    annualSummary,
    currentMonthAnnualRow,
  } = params;
  const insights: AgentInsight[] = [];

  const overItems = projections.filter((p) => p.status === "over");
  const riskItems = projections.filter((p) => p.status === "risk");
  const underItems = projections.filter((p) => p.status === "underutilized");

  if (projections.length === 0) {
    insights.push({
      id: "no-budgets",
      tone: "optimize",
      tag: "Mulai Atur Anggaran",
      message:
        "Belum ada target anggaran bulan ini. Isi target pada tab Anggaran agar asisten AI bisa memproyeksikan pos yang rawan jebol dan pos yang belum terpakai optimal.",
    });
  }

  for (const item of overItems.slice(0, 2)) {
    const overBy = item.actual - item.planned;
    insights.push({
      id: `over-${item.categoryId}`,
      tone: "danger",
      tag: `Overbudget · ${item.categoryName}`,
      categoryId: item.categoryId,
      message: `Pos ${item.categoryName} sudah melewati batas ${formatIDR(
        overBy
      )} (${item.actualPct}%). Hentikan pengeluaran non-darurat di pos ini sampai tutup bulan atau geser dari pos yang masih longgar.`,
    });
  }

  for (const item of riskItems.slice(0, 2)) {
    const pacePct = Math.round(metrics.monthProgressPct * 100);
    const freqHint =
      item.txCount >= 4
        ? ` Tercatat ${item.txCount}x transaksi—pangkas sekitar 20% frekuensi untuk hemat ${formatIDR(
            Math.round(item.projected * 0.2)
          )}.`
        : "";
    insights.push({
      id: `risk-${item.categoryId}`,
      tone: "saving",
      tag: `Rawan Melebihi · ${item.categoryName}`,
      categoryId: item.categoryId,
      message: `${item.categoryName} sudah terpakai ${item.actualPct}% (bulan berjalan ${pacePct}%) dan diproyeksikan tembus ${formatIDR(
        item.projected
      )}. Jaga belanja maks ${formatIDR(item.safeDailyLimit)}/hari di ${
        metrics.remainingDays
      } hari tersisa.${freqHint}`,
    });
  }

  const priorityOptimizeNames = [
    "savings",
    "saving",
    "sedekah",
    "pendidikan",
    "health/medical",
    "home",
  ];
  const sortedUnder = underItems.slice().sort((a, b) => {
    const aPri = priorityOptimizeNames.includes(a.categoryName.toLowerCase()) ? 0 : 1;
    const bPri = priorityOptimizeNames.includes(b.categoryName.toLowerCase()) ? 0 : 1;
    return aPri !== bPri ? aPri - bPri : b.remainingBudget - a.remainingBudget;
  });

  for (const item of sortedUnder.slice(0, 2)) {
    const isSavingsOrSocial = /saving|sedekah|pendidikan/i.test(item.categoryName);
    insights.push({
      id: `under-${item.categoryId}`,
      tone: "optimize",
      tag: `Belum Optimal · ${item.categoryName}`,
      categoryId: item.categoryId,
      message: isSavingsOrSocial
        ? `Alokasi ${item.categoryName} baru terpakai ${item.actualPct}% dari target ${formatIDR(
            item.planned
          )}. Masih ada ruang ${formatIDR(
            item.remainingBudget
          )} yang sebaiknya segera direalisasikan sebelum akhir bulan.`
        : `Pos ${item.categoryName} baru terpakai ${item.actualPct}% sehingga masih ada sisa ${formatIDR(
            item.remainingBudget
          )}. Jika tidak terpakai, sebagian anggarannya bisa dialihkan ke tabungan atau menutup pos yang defisit.`,
    });
  }

  if (unbudgeted.length > 0 && unbudgeted[0].actual >= 100_000) {
    const top = unbudgeted[0];
    insights.push({
      id: `unbudgeted-${top.categoryId ?? "none"}`,
      tone: "saving",
      tag: `Belum Ada Budget · ${top.categoryName}`,
      message: `Pengeluaran ${top.categoryName} sudah mencapai ${formatIDR(
        top.actual
      )} (${top.txCount}x) namun belum punya batas anggaran. Pertimbangkan pasang batas di tab Anggaran.`,
    });
  }

  if (annualSummary.shortfalls.length > 0) {
    const first = annualSummary.shortfalls[0];
    const needContext =
      first.useTitles.length > 0 ? ` (${first.useTitles.join(", ")})` : "";
    insights.push({
      id: `annual-shortfall-${first.month}`,
      tone: "saving",
      tag: `Rencana Tahunan · Defisit ${first.monthLabel}`,
      message: `Keperluan di bulan ${first.monthLabel}${needContext} membuat tabungan kurang ${formatIDR(
        first.deficit
      )}. Tambah setoran pos Savings sekitar ${formatIDR(
        first.extraPerMonthNeeded
      )}/bulan sebelum ${first.monthLabel}.`,
    });
  } else if (
    currentMonthAnnualRow &&
    currentMonthAnnualRow.plannedSave > currentMonthAnnualRow.actualSave
  ) {
    const need = currentMonthAnnualRow.plannedSave - currentMonthAnnualRow.actualSave;
    insights.push({
      id: `annual-save-month-${currentMonthAnnualRow.month}`,
      tone: "optimize",
      tag: `Target Nabung ${currentMonthAnnualRow.label}`,
      message: `Sesuai rencana tahunan, pos Savings bulan ini masih perlu setor ${formatIDR(
        need
      )} lagi agar rencana penggunaan tahun ${annualSummary.year} tetap aman.`,
    });
  }

  if (
    projections.length > 0 &&
    overItems.length === 0 &&
    riskItems.length === 0
  ) {
    const netNote =
      totalIncome > 0 && totalExpense <= totalIncome
        ? `Arus kas surplus ${formatIDR(totalIncome - totalExpense)} bulan ini.`
        : "Semua pos beranggaran berada di jalur aman hingga akhir bulan.";
    insights.unshift({
      id: "all-healthy",
      tone: "good",
      tag: "Keuangan Terkendali",
      message: `Laju pengeluaran keluarga terkendali tanpa pos yang diproyeksikan jebol. ${netNote}`,
    });
  }

  return insights;
}
