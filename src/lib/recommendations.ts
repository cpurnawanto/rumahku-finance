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

export interface ShuraCheckItem {
  id: string;
  question: string;
  status: "ok" | "warn" | "info";
  summary: string;
}

export interface ShariahFinancialProfile {
  essentialTotal: number;
  goodwillAndSavingTotal: number;
  lifestyleTotal: number;
  essentialSharePct: number;
  goodwillAndSavingSharePct: number;
  lifestyleSharePct: number;
  smallLeakCount: number;
  smallLeakTotal: number;
  sedekahTotal: number;
  savingTotal: number;
  cashflowSurplus: number;
  emergencyFund1M: number;
  emergencyFund3M: number;
  emergencyFund6M: number;
  sinkingFundAnnualTotal: number;
  sinkingFundMonthlyAvg: number;
  shuraChecklist: ShuraCheckItem[];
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
  shariahProfile: ShariahFinancialProfile;
}

type SpendPattern = "essential" | "goodwill_saving" | "lifestyle";

function classifyCategoryPattern(categoryName: string): SpendPattern {
  const name = categoryName.trim().toLowerCase();
  if (/saving|tabungan|sedekah|zakat|infak|wakaf|gift/.test(name)) {
    return "goodwill_saving";
  }
  if (/jajan|hiburan|olahraga|personal|lainnya/.test(name)) {
    return "lifestyle";
  }
  return "essential";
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

  const catNameById = new Map(categories.map((c) => [c.id, c.name]));

  const spendMap = new Map<string, { total: number; count: number }>();
  let essentialTotal = 0;
  let goodwillAndSavingTotal = 0;
  let lifestyleTotal = 0;
  let smallLeakCount = 0;
  let smallLeakTotal = 0;
  let sedekahTotal = 0;
  let savingTotal = 0;

  for (const tx of active) {
    const key = tx.category_id ?? "__uncategorized__";
    const cur = spendMap.get(key) ?? { total: 0, count: 0 };
    cur.total += tx.amount;
    cur.count += 1;
    spendMap.set(key, cur);

    const catName = tx.category_id
      ? catNameById.get(tx.category_id) ?? "Lainnya"
      : "Lainnya";
    const pattern = classifyCategoryPattern(catName);
    if (pattern === "essential") essentialTotal += tx.amount;
    else if (pattern === "goodwill_saving") goodwillAndSavingTotal += tx.amount;
    else lifestyleTotal += tx.amount;

    if (/sedekah|zakat|infak|wakaf/i.test(catName)) {
      sedekahTotal += tx.amount;
    }
    if (isSavingCategoryName(catName)) {
      savingTotal += tx.amount;
    }

    // Track small recurring lifestyle/admin/parking leaks (< Rp50.000, Hal 8 Panduan)
    const isSmallLeakCandidate =
      pattern === "lifestyle" ||
      /biaya administrasi/i.test(catName) ||
      /parkir|kopi|ongkir|admin/i.test(tx.description);
    if (isSmallLeakCandidate && tx.amount > 0 && tx.amount <= 50_000) {
      smallLeakCount += 1;
      smallLeakTotal += tx.amount;
    }
  }

  const budgetMap = new Map<string, number>();
  let plannedIncomeTotal = 0;
  for (const b of budgets) {
    if (b.month !== monthKey || b.planned_amount <= 0) continue;
    const cat = categories.find((c) => c.id === b.category_id);
    if (cat?.type === "income") {
      plannedIncomeTotal += b.planned_amount;
    } else {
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

  const patternSum = Math.max(1, essentialTotal + goodwillAndSavingTotal + lifestyleTotal);
  const essentialSharePct = Math.round((essentialTotal / patternSum) * 100);
  const goodwillAndSavingSharePct = Math.round(
    (goodwillAndSavingTotal / patternSum) * 100
  );
  const lifestyleSharePct = Math.max(
    0,
    100 - essentialSharePct - goodwillAndSavingSharePct
  );
  const cashflowSurplus = totalIncome - totalExpense;

  const overCount = projections.filter((p) => p.status === "over").length;
  const riskCount = projections.filter((p) => p.status === "risk").length;

  // 5 Pertanyaan Evaluasi Bulanan: Rapat Keuangan 30 Menit (Hal 30 Panduan)
  const shuraChecklist: ShuraCheckItem[] = [
    {
      id: "shura-income",
      question: "1. Apakah penghasilan bulan ini sesuai perkiraan?",
      status:
        plannedIncomeTotal > 0
          ? totalIncome >= plannedIncomeTotal * 0.9
            ? "ok"
            : "warn"
          : "info",
      summary:
        plannedIncomeTotal > 0
          ? `Tercatat ${formatIDR(totalIncome)} dari rencana ${formatIDR(
              plannedIncomeTotal
            )} (${Math.round((totalIncome / plannedIncomeTotal) * 100)}%).`
          : `Pemasukan tercatat ${formatIDR(
              totalIncome
            )}. Isi target pemasukan di Anggaran Bulanan agar pembandingan otomatis.`,
    },
    {
      id: "shura-over",
      question: "2. Pos mana yang melebihi anggaran, dan mengapa?",
      status: overCount > 0 || riskCount > 0 ? "warn" : "ok",
      summary:
        overCount > 0
          ? `${overCount} pos sudah lewat batas & ${riskCount} pos rawan jebol. Diskusikan penyebabnya dengan tenang tanpa menyalahkan.`
          : riskCount > 0
          ? `${riskCount} pos diproyeksikan melewati batas di akhir bulan bila laju saat ini berlanjut.`
          : "Tidak ada pos beranggaran yang melebihi batas.",
    },
    {
      id: "shura-obligations",
      question: "3. Apakah kewajiban, zakat (jika wajib), sedekah & tagihan ditunaikan?",
      status: sedekahTotal > 0 ? "ok" : "info",
      summary: `Kebutuhan pokok & kewajiban tersalurkan ${formatIDR(
        essentialTotal
      )}; pos Sedekah tercatat ${formatIDR(
        sedekahTotal
      )}. Ingat pisahkan zakat wajib (periksa nisab & haul dengan amil Syafi'i) dari sedekah sukarela.`,
    },
    {
      id: "shura-future",
      question: "4. Apakah dana darurat, dana berkala & tabungan tujuan bertambah?",
      status:
        annualSummary.shortfalls.length > 0
          ? "warn"
          : savingTotal > 0
          ? "ok"
          : "info",
      summary:
        annualSummary.shortfalls.length > 0
          ? `Setoran Savings bulan ini ${formatIDR(
              savingTotal
            )}, namun rencana tahunan masih kurang di ${
              annualSummary.shortfalls[0].monthLabel
            }.`
          : `Setoran Savings bulan ini ${formatIDR(
              savingTotal
            )}. Patokan bertahap dana darurat mulai dari 1x pengeluaran pokok (${formatIDR(
              essentialTotal
            )}).`,
    },
    {
      id: "shura-action",
      question: "5. Apa satu perbaikan kecil bulan depan?",
      status:
        cashflowSurplus < 0 || smallLeakTotal >= 150_000 ? "warn" : "ok",
      summary:
        cashflowSurplus < 0
          ? `Fokus kembalikan arus kas positif (saat ini defisit ${formatIDR(
              Math.abs(cashflowSurplus)
            )}) dengan memangkas pos non-pokok sebelum menambah target tabungan.`
          : smallLeakTotal >= 150_000
          ? `Kebocoran kecil berulang mencapai ${formatIDR(
              smallLeakTotal
            )} (${smallLeakCount}x). Terapkan jeda 24–72 jam untuk pembelian non-pokok.`
          : "Pertahankan pencatatan hari yang sama & satu perbaikan kecil yang realistis bersama pasangan.",
    },
  ];

  const shariahProfile: ShariahFinancialProfile = {
    essentialTotal,
    goodwillAndSavingTotal,
    lifestyleTotal,
    essentialSharePct,
    goodwillAndSavingSharePct,
    lifestyleSharePct,
    smallLeakCount,
    smallLeakTotal,
    sedekahTotal,
    savingTotal,
    cashflowSurplus,
    emergencyFund1M: essentialTotal,
    emergencyFund3M: essentialTotal * 3,
    emergencyFund6M: essentialTotal * 6,
    sinkingFundAnnualTotal: annualSummary.totalPlannedUse,
    sinkingFundMonthlyAvg: Math.round(annualSummary.totalPlannedUse / 12),
    shuraChecklist,
  };

  const insights = buildInsights({
    metrics,
    projections,
    unbudgeted,
    totalIncome,
    totalExpense,
    annualSummary,
    currentMonthAnnualRow,
    shariahProfile,
  });

  return {
    ...metrics,
    totalBudgeted,
    totalActualInBudgeted,
    totalProjectedInBudgeted,
    projections,
    unbudgeted,
    insights,
    shariahProfile,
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
  shariahProfile: ShariahFinancialProfile;
}): AgentInsight[] {
  const {
    metrics,
    projections,
    unbudgeted,
    totalIncome,
    totalExpense,
    annualSummary,
    currentMonthAnnualRow,
    shariahProfile,
  } = params;
  const insights: AgentInsight[] = [];

  const overItems = projections.filter((p) => p.status === "over");
  const riskItems = projections.filter((p) => p.status === "risk");
  const underItems = projections.filter((p) => p.status === "underutilized");

  // 1. Hal 9 & 30: Jika arus kas masih negatif, perbaiki arus kas sebelum mengejar investasi/tabungan
  if (totalIncome > 0 && totalExpense > totalIncome) {
    const deficit = totalExpense - totalIncome;
    insights.push({
      id: "cashflow-negative",
      tone: "danger",
      tag: "Arus Kas Defisit · Prinsip Prioritas",
      message: `Pengeluaran sementara melebihi pemasukan ${formatIDR(
        deficit
      )}. Sesuai panduan keluarga, fokus perbaiki arus kas (pangkas keinginan non-pokok tanpa berutang konsumtif) dan jangan paksakan target tabungan jika kebutuhan pokok terganggu.`,
    });
  }

  if (projections.length === 0) {
    insights.push({
      id: "no-budgets",
      tone: "optimize",
      tag: "Susun Anggaran Berbasis Kebutuhan",
      message:
        "Belum ada target anggaran bulan ini. Susun berdasarkan kebutuhan nyata (pangan, rumah/KPR, utilitas, kesehatan, pendidikan, sedekah, lalu Savings) di tab Anggaran agar asisten AI bisa memantau keseimbangannya.",
    });
  }

  // 2. Pos yang sudah melewati batas
  for (const item of overItems.slice(0, 2)) {
    const overBy = item.actual - item.planned;
    const isLifestyle = classifyCategoryPattern(item.categoryName) === "lifestyle";
    insights.push({
      id: `over-${item.categoryId}`,
      tone: "danger",
      tag: `Melebihi Batas · ${item.categoryName}`,
      categoryId: item.categoryId,
      message: isLifestyle
        ? `Pos gaya hidup ${item.categoryName} melewati batas ${formatIDR(
            overBy
          )} (${item.actualPct}%). Terapkan masa jeda 24–72 jam sebelum membeli hal non-pokok sampai akhir bulan.`
        : `Pos ${item.categoryName} melewati batas ${formatIDR(
            overBy
          )} (${item.actualPct}%). Tinjau penyebabnya saat musyawarah bulanan dan geser dari pos non-pokok yang masih longgar tanpa menambah utang.`,
    });
  }

  // 3. Pos yang berpotensi melebihi batas di akhir bulan
  for (const item of riskItems.slice(0, 2)) {
    const pacePct = Math.round(metrics.monthProgressPct * 100);
    const isLifestyle = classifyCategoryPattern(item.categoryName) === "lifestyle";
    const guidance = isLifestyle
      ? ` Gunakan daftar belanja & jeda 24–72 jam untuk menekan pembelian impulsif.`
      : ` Jaga batas aman ${formatIDR(item.safeDailyLimit)}/hari pada ${
          metrics.remainingDays
        } hari tersisa.`;
    insights.push({
      id: `risk-${item.categoryId}`,
      tone: "saving",
      tag: `Rawan Melebihi · ${item.categoryName}`,
      categoryId: item.categoryId,
      message: `${item.categoryName} sudah terpakai ${item.actualPct}% (bulan berjalan ${pacePct}%) dengan proyeksi ${formatIDR(
        item.projected
      )}.${guidance}`,
    });
  }

  // 4. Hal 8: Kebocoran kecil berulang (kopi, jajan, parkir, ongkir, admin)
  if (shariahProfile.smallLeakCount >= 5 && shariahProfile.smallLeakTotal >= 150_000) {
    insights.push({
      id: "small-leaks",
      tone: "saving",
      tag: `Kebocoran Kecil (${shariahProfile.smallLeakCount}x)`,
      message: `Pembelian kecil berulang (≤ Rp50rb seperti jajan, kopi, parkir, biaya admin) sudah terkumpul ${formatIDR(
        shariahProfile.smallLeakTotal
      )}. Mengurangi sebagian kebiasaan kecil ini memberi ruang tambahan bagi Dana Darurat atau Sedekah.`,
    });
  }

  // 5. Pos yang belum optimal dimanfaatkan (dengan pertimbangan arus kas & prinsip Syariah)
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
    const isSavings = isSavingCategoryName(item.categoryName);
    const isSedekah = /sedekah|zakat|infak/i.test(item.categoryName);

    if (isSavings) {
      insights.push({
        id: `under-${item.categoryId}`,
        tone: "optimize",
        tag: `Belum Optimal · ${item.categoryName}`,
        categoryId: item.categoryId,
        message:
          shariahProfile.cashflowSurplus < 0
            ? `Target ${item.categoryName} baru ${item.actualPct}% namun arus kas sedang defisit. Menurut panduan, menurunkan setoran sementara bukan kegagalan agar kebutuhan pokok & kewajiban tetap aman.`
            : `Setoran ${item.categoryName} baru ${item.actualPct}% dari ${formatIDR(
                item.planned
              )}. Lakukan pemindahan dana ${formatIDR(
                item.remainingBudget
              )} di awal gajian sesuai kantong tujuan (Dana Darurat / Dana Berkala), bukan menunggu sisa akhir bulan.`,
      });
    } else if (isSedekah) {
      insights.push({
        id: `under-${item.categoryId}`,
        tone: "optimize",
        tag: `Pos Kebaikan · ${item.categoryName}`,
        categoryId: item.categoryId,
        message: `Alokasi ${item.categoryName} baru tersalurkan ${item.actualPct}% (sisa ${formatIDR(
          item.remainingBudget
        )}). Tunaikan komitmen rutin sesuai kemampuan tanpa berutang, dan bedakan pencatatannya dari zakat wajib (periksa nisab & haul dengan amil Syafi'i).`,
      });
    } else {
      insights.push({
        id: `under-${item.categoryId}`,
        tone: "optimize",
        tag: `Belum Optimal · ${item.categoryName}`,
        categoryId: item.categoryId,
        message: `Pos ${item.categoryName} baru terpakai ${item.actualPct}% (masih ada ${formatIDR(
          item.remainingBudget
        )}). Bila tidak diperlukan bulan ini, sisanya dapat dialihkan ke Dana Darurat atau Dana Berkala.`,
      });
    }
  }

  // 6. Pengeluaran tanpa budget
  if (unbudgeted.length > 0 && unbudgeted[0].actual >= 100_000) {
    const top = unbudgeted[0];
    insights.push({
      id: `unbudgeted-${top.categoryId ?? "none"}`,
      tone: "saving",
      tag: `Belum Ada Batas · ${top.categoryName}`,
      message: `Pengeluaran ${top.categoryName} mencapai ${formatIDR(
        top.actual
      )} (${top.txCount}x) tanpa anggaran. Catat batas wajarnya di tab Anggaran agar tidak menggerus kebutuhan wajib.`,
    });
  }

  // 7. Dana Berkala / Sinking Fund dari Rencana Tahunan (Hal 11)
  if (annualSummary.shortfalls.length > 0) {
    const first = annualSummary.shortfalls[0];
    const needContext =
      first.useTitles.length > 0 ? ` (${first.useTitles.join(", ")})` : "";
    insights.push({
      id: `annual-shortfall-${first.month}`,
      tone: "saving",
      tag: `Dana Berkala · Defisit ${first.monthLabel}`,
      message: `Kebutuhan berkala bulan ${first.monthLabel}${needContext} berpotensi minus ${formatIDR(
        first.deficit
      )}. Pisahkan sebagai pos Dana Berkala sebesar +${formatIDR(
        first.extraPerMonthNeeded
      )}/bulan sebelum ${first.monthLabel} agar tidak dianggap "darurat" dan merusak anggaran bulanan.`,
    });
  } else if (
    currentMonthAnnualRow &&
    currentMonthAnnualRow.plannedSave > currentMonthAnnualRow.actualSave &&
    shariahProfile.cashflowSurplus >= 0
  ) {
    const need = currentMonthAnnualRow.plannedSave - currentMonthAnnualRow.actualSave;
    insights.push({
      id: `annual-save-month-${currentMonthAnnualRow.month}`,
      tone: "optimize",
      tag: `Setoran Berkala ${currentMonthAnnualRow.label}`,
      message: `Sesuai kalender Rencana Tahunan, masih perlu menyisihkan ${formatIDR(
        need
      )} ke pos Savings bulan ini agar kebutuhan tahun ${annualSummary.year} tetap aman.`,
    });
  }

  // 8. Ringkasan sehat bila semua terkendali
  if (
    projections.length > 0 &&
    overItems.length === 0 &&
    riskItems.length === 0 &&
    shariahProfile.cashflowSurplus >= 0
  ) {
    insights.unshift({
      id: "all-healthy",
      tone: "good",
      tag: "Tertib & Seimbang",
      message: `Arus kas surplus ${formatIDR(
        shariahProfile.cashflowSurplus
      )} tanpa pos yang diproyeksikan jebol. Pertahankan pencatatan jujur di hari yang sama dan sempatkan evaluasi 30 menit bersama pasangan.`,
    });
  }

  return insights;
}
