import type { AnnualSavingPlan, Category, Transaction } from "../domain";
import { activeTransactions } from "./finance";

export const SHORT_MONTHS_ID = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
];

export const FULL_MONTHS_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

export interface AnnualMonthRow {
  month: number; // 1..12
  label: string;
  shortLabel: string;
  plannedSave: number;
  plannedUse: number;
  note: string;
  actualSave: number;
  actualUse: number;
  plannedCumulativeBalance: number;
  actualCumulativeBalance: number;
  planRecord?: AnnualSavingPlan;
}

export interface AnnualShortfall {
  month: number;
  monthLabel: string;
  deficit: number;
  extraPerMonthNeeded: number;
  note: string;
}

export interface AnnualPlanSummary {
  year: number;
  openingSavingsBalance: number;
  openingPlanRecord?: AnnualSavingPlan;
  totalPlannedSave: number;
  totalPlannedUse: number;
  totalActualSave: number;
  totalActualUse: number;
  projectedYearEndBalance: number;
  months: AnnualMonthRow[];
  shortfalls: AnnualShortfall[];
  lowestProjectedBalance: number;
}

export function isSavingCategoryName(name: string): boolean {
  return /^(savings?|tabungan)$/i.test(name.trim());
}

export function computeAnnualSavingSummary(
  year: number,
  plans: AnnualSavingPlan[],
  transactions: Transaction[],
  categories: Category[]
): AnnualPlanSummary {
  const yearPlans = plans.filter((p) => p.year === year);
  const openingPlanRecord = yearPlans.find((p) => p.month === 0);
  const openingSavingsBalance = openingPlanRecord?.planned_save ?? 0;

  const planByMonth = new Map<number, AnnualSavingPlan>();
  for (const p of yearPlans) {
    if (p.month >= 1 && p.month <= 12) planByMonth.set(p.month, p);
  }

  const savingExpenseCatIds = new Set(
    categories
      .filter((c) => c.type === "expense" && isSavingCategoryName(c.name))
      .map((c) => c.id)
  );
  const savingIncomeCatIds = new Set(
    categories
      .filter((c) => c.type === "income" && isSavingCategoryName(c.name))
      .map((c) => c.id)
  );

  const actualSaveByMonth = new Array<number>(13).fill(0);
  const actualUseByMonth = new Array<number>(13).fill(0);

  for (const tx of activeTransactions(transactions)) {
    const txYear = Number(tx.transaction_date.slice(0, 4));
    if (txYear !== year) continue;
    const txMonth = Number(tx.transaction_date.slice(5, 7));
    if (txMonth < 1 || txMonth > 12) continue;

    if (tx.type === "expense" && tx.category_id && savingExpenseCatIds.has(tx.category_id)) {
      actualSaveByMonth[txMonth] += tx.amount;
    } else if (
      tx.type === "income" &&
      tx.category_id &&
      savingIncomeCatIds.has(tx.category_id)
    ) {
      actualUseByMonth[txMonth] += tx.amount;
    }
  }

  let runningPlanned = openingSavingsBalance;
  let runningActual = openingSavingsBalance;
  let totalPlannedSave = 0;
  let totalPlannedUse = 0;
  let totalActualSave = 0;
  let totalActualUse = 0;
  let lowestProjectedBalance = openingSavingsBalance;

  const months: AnnualMonthRow[] = [];
  const shortfalls: AnnualShortfall[] = [];

  for (let m = 1; m <= 12; m++) {
    const rec = planByMonth.get(m);
    const plannedSave = rec?.planned_save ?? 0;
    const plannedUse = rec?.planned_use ?? 0;
    const note = rec?.note ?? "";
    const actualSave = actualSaveByMonth[m];
    const actualUse = actualUseByMonth[m];

    runningPlanned += plannedSave - plannedUse;
    runningActual += actualSave - actualUse;

    totalPlannedSave += plannedSave;
    totalPlannedUse += plannedUse;
    totalActualSave += actualSave;
    totalActualUse += actualUse;

    if (runningPlanned < lowestProjectedBalance) {
      lowestProjectedBalance = runningPlanned;
    }

    if (runningPlanned < 0) {
      const deficit = Math.abs(runningPlanned);
      shortfalls.push({
        month: m,
        monthLabel: FULL_MONTHS_ID[m - 1],
        deficit,
        extraPerMonthNeeded: Math.ceil(deficit / m),
        note,
      });
    }

    months.push({
      month: m,
      label: FULL_MONTHS_ID[m - 1],
      shortLabel: SHORT_MONTHS_ID[m - 1],
      plannedSave,
      plannedUse,
      note,
      actualSave,
      actualUse,
      plannedCumulativeBalance: runningPlanned,
      actualCumulativeBalance: runningActual,
      planRecord: rec,
    });
  }

  return {
    year,
    openingSavingsBalance,
    openingPlanRecord,
    totalPlannedSave,
    totalPlannedUse,
    totalActualSave,
    totalActualUse,
    projectedYearEndBalance: runningPlanned,
    months,
    shortfalls,
    lowestProjectedBalance,
  };
}
