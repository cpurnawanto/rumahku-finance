export type TransactionType = "income" | "expense";
export type CategoryType = TransactionType;

export interface Transaction {
  id: string;
  household_id: string;
  type: TransactionType;
  amount: number; // integer rupiah
  transaction_date: string; // YYYY-MM-DD
  category_id: string;
  description: string;
  paid_by: string; // auth user UUID of Candra or Bila
  created_by: string; // auth user UUID who entered the record
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Category {
  id: string;
  household_id: string;
  name: string;
  type: CategoryType;
  is_active: boolean;
  sort_order: number;
}

export interface Budget {
  id: string;
  household_id: string;
  category_id: string;
  month: string; // first day of month
  planned_amount: number;
}

export interface MonthlyBalance {
  id: string;
  household_id: string;
  month: string; // first day of month
  opening_balance: number;
}

export interface TransactionDraft {
  type: TransactionType;
  amount: number;
  transaction_date: string;
  category_id: string;
  description: string;
  paid_by: string;
}
