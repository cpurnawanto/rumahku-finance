import type { CategoryType } from "../domain";

export interface CategoryPreset {
  name: string;
  type: CategoryType;
  sort_order: number;
}

export const DEFAULT_DEC_2026_MONTH = "2026-12-01";
export const DEFAULT_DEC_2026_OPENING_BALANCE = 5_300_000;

export const INITIAL_EXPENSE_CATEGORIES: string[] = [
  "Food",
  "Home",
  "PKRT",
  "KPR",
  "Transportation",
  "Buah",
  "Jajan",
  "Health/medical",
  "Personal",
  "Internet",
  "Pendidikan",
  "Hiburan&olahraga",
  "Arisan",
  "Sedekah",
  "Gift",
  "Perjadin",
  "Savings",
  "ponti",
  "biaya administrasi",
  "Perawatan Kendaraan",
  "Lainnya",
];

export const INITIAL_INCOME_CATEGORIES: string[] = [
  "Gaji Induk candra",
  "gaji induk bila",
  "Uang Makan candra",
  "uang makan bila",
  "Tukin candra",
  "tukin bila",
  "honor pengadaan candra",
  "honor ppabp bila",
  "lembur bila",
  "saving",
  "Lainnya",
];

export const INITIAL_CATEGORY_PRESETS: CategoryPreset[] = [
  ...INITIAL_EXPENSE_CATEGORIES.map((name, idx) => ({
    name,
    type: "expense" as const,
    sort_order: idx + 1,
  })),
  ...INITIAL_INCOME_CATEGORIES.map((name, idx) => ({
    name,
    type: "income" as const,
    sort_order: idx + 1,
  })),
];
