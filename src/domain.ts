export type TransactionType = "income" | "expense" | "transfer";
export type CategoryType = "income" | "expense";
export type SyncStatus = "synced" | "pending" | "failed";

export interface Profile {
  id: string;
  display_name: string;
  created_at?: string;
}

export interface Household {
  id: string;
  name: string;
  created_at?: string;
}

export interface HouseholdMember {
  household_id: string;
  user_id: string;
  role: "owner" | "member";
  display_name: string;
}

export interface ReceiptItem {
  id: string;
  name: string;
  qty: number;
  price: number; // total line price in integer rupiah
}

export interface Transaction {
  id: string;
  household_id: string;
  type: TransactionType;
  amount: number; // integer rupiah (BIGINT)
  transaction_date: string; // YYYY-MM-DD
  category_id: string | null;
  description: string;
  paid_by: string; // auth user UUID of Candra or Bila
  created_by: string; // auth user UUID who entered the record
  client_mutation_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  receipt_items?: ReceiptItem[];
  sync_status?: SyncStatus;
  sync_error?: string | null;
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
  month: string; // YYYY-MM-01
  planned_amount: number;
  updated_at?: string;
}

export interface MonthlyBalance {
  id: string;
  household_id: string;
  month: string; // YYYY-MM-01
  opening_balance: number;
  updated_at?: string;
}

export interface TransactionDraft {
  id?: string;
  type: TransactionType;
  amount: number;
  transaction_date: string;
  category_id: string | null;
  description: string;
  paid_by: string;
  receipt_items?: ReceiptItem[];
}

export interface SyncConflict {
  id: string;
  transaction_id: string;
  local_version: Transaction;
  server_version: Transaction;
  detected_at: string;
}

export interface AnnualSavingPlan {
  id: string;
  household_id: string;
  year: number;
  month: number; // 0 = Saldo awal tahun, 1..12 = Jan..Des
  planned_save: number; // target setor ke pos Savings (expense)
  planned_use: number; // rencana pencairan pos Saving (income)
  note: string;
  updated_at?: string;
}

export interface AnnualSavingUse {
  id: string;
  household_id: string;
  title: string; // e.g. "Aqiqah anak", "Liburan ke Jawa"
  target_date: string; // YYYY-MM-DD
  amount: number; // integer rupiah
  notes: string;
  deleted_at: string | null;
  updated_at?: string;
}
