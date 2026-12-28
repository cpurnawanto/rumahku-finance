import Dexie, { type Table } from "dexie";
import type {
  AnnualSavingPlan,
  AnnualSavingUse,
  Budget,
  Category,
  HouseholdMember,
  MonthlyBalance,
  SyncConflict,
  Transaction,
} from "../domain";

export type QueueEntity =
  | "transaction"
  | "budget"
  | "monthly_balance"
  | "category"
  | "annual_saving_plan"
  | "annual_saving_use";
export type QueueAction = "upsert" | "delete";

export interface SyncQueueItem {
  seq?: number;
  entity: QueueEntity;
  action: QueueAction;
  record_id: string;
  household_id: string;
  client_mutation_id: string;
  base_updated_at?: string | null;
  payload: Record<string, unknown>;
  created_at: string;
  retries: number;
  last_error?: string | null;
}

export interface MetaEntry {
  key: string;
  value: string;
}

class RumahkuDatabase extends Dexie {
  transactions!: Table<Transaction, string>;
  categories!: Table<Category, string>;
  budgets!: Table<Budget, string>;
  monthlyBalances!: Table<MonthlyBalance, string>;
  annualSavingPlans!: Table<AnnualSavingPlan, string>;
  annualSavingUses!: Table<AnnualSavingUse, string>;
  members!: Table<HouseholdMember, string>;
  syncQueue!: Table<SyncQueueItem, number>;
  conflicts!: Table<SyncConflict, string>;
  meta!: Table<MetaEntry, string>;

  constructor() {
    super("rumahku-finance-db");
    this.version(1).stores({
      transactions: "id, household_id, transaction_date, category_id, paid_by, sync_status, deleted_at",
      categories: "id, household_id, type, name",
      budgets: "id, household_id, month, category_id",
      monthlyBalances: "id, household_id, month",
      members: "user_id, household_id",
      syncQueue: "++seq, entity, record_id, household_id, created_at",
      conflicts: "id, transaction_id, detected_at",
      meta: "key",
    });
    this.version(2).stores({
      transactions: "id, household_id, transaction_date, category_id, paid_by, sync_status, deleted_at",
      categories: "id, household_id, type, name",
      budgets: "id, household_id, month, category_id",
      monthlyBalances: "id, household_id, month",
      annualSavingPlans: "id, household_id, year, month",
      members: "user_id, household_id",
      syncQueue: "++seq, entity, record_id, household_id, created_at",
      conflicts: "id, transaction_id, detected_at",
      meta: "key",
    });
    this.version(3).stores({
      transactions: "id, household_id, transaction_date, category_id, paid_by, sync_status, deleted_at",
      categories: "id, household_id, type, name",
      budgets: "id, household_id, month, category_id",
      monthlyBalances: "id, household_id, month",
      annualSavingPlans: "id, household_id, year, month",
      annualSavingUses: "id, household_id, target_date, deleted_at",
      members: "user_id, household_id",
      syncQueue: "++seq, entity, record_id, household_id, created_at",
      conflicts: "id, transaction_id, detected_at",
      meta: "key",
    });
  }
}

export const db = new RumahkuDatabase();

db.on("versionchange", () => {
  db.close();
});

export async function getMeta(key: string): Promise<string | null> {
  const row = await db.meta.get(key);
  return row ? row.value : null;
}

export async function setMeta(key: string, value: string): Promise<void> {
  await db.meta.put({ key, value });
}
