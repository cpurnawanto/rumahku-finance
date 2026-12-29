import type {
  AnnualSavingPlan,
  AnnualSavingUse,
  Budget,
  Category,
  CategoryType,
  Household,
  HouseholdMember,
  MonthlyBalance,
  Transaction,
  TransactionDraft,
} from "../domain";
import { db, setMeta, type SyncQueueItem } from "./db";
import {
  DEFAULT_DEC_2026_MONTH,
  DEFAULT_DEC_2026_OPENING_BALANCE,
  INITIAL_CATEGORY_PRESETS,
} from "./presets";
import { getErrorMessage, isSupabaseConfigured, supabase } from "./supabase";

export interface SyncFlushResult {
  synced: number;
  failed: number;
  conflicts: number;
  offline: boolean;
}

function nowISO(): string {
  return new Date().toISOString();
}

function stripLocalFields(tx: Transaction) {
  const base: Record<string, unknown> = {
    id: tx.id,
    household_id: tx.household_id,
    type: tx.type,
    amount: tx.amount,
    transaction_date: tx.transaction_date,
    category_id: tx.category_id,
    description: tx.description,
    paid_by: tx.paid_by,
    created_by: tx.created_by,
    client_mutation_id: tx.client_mutation_id,
    deleted_at: tx.deleted_at,
  };
  if (tx.receipt_items && tx.receipt_items.length > 0) {
    base.receipt_items = tx.receipt_items;
  }
  return base;
}

export async function saveTransactionLocal(
  householdId: string,
  currentUserId: string,
  draft: TransactionDraft,
  existing?: Transaction | null
): Promise<Transaction> {
  const timestamp = nowISO();
  const mutationId = crypto.randomUUID();
  const items = draft.receipt_items ?? existing?.receipt_items ?? [];

  const record: Transaction = existing
    ? {
        ...existing,
        type: draft.type,
        amount: Math.round(draft.amount),
        transaction_date: draft.transaction_date,
        category_id: draft.type === "transfer" ? null : draft.category_id,
        description: draft.description.trim(),
        paid_by: draft.paid_by,
        receipt_items: items,
        client_mutation_id: existing.client_mutation_id ?? mutationId,
        updated_at: timestamp,
        sync_status: "pending",
        sync_error: null,
      }
    : {
        id: crypto.randomUUID(),
        household_id: householdId,
        type: draft.type,
        amount: Math.round(draft.amount),
        transaction_date: draft.transaction_date,
        category_id: draft.type === "transfer" ? null : draft.category_id,
        description: draft.description.trim(),
        paid_by: draft.paid_by,
        receipt_items: items,
        created_by: currentUserId,
        client_mutation_id: mutationId,
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null,
        sync_status: "pending",
        sync_error: null,
      };

  await db.transactions.put(record);
  await db.syncQueue.add({
    entity: "transaction",
    action: "upsert",
    record_id: record.id,
    household_id: householdId,
    client_mutation_id: mutationId,
    base_updated_at: existing?.sync_status === "synced" ? existing.updated_at : null,
    payload: stripLocalFields(record),
    created_at: timestamp,
    retries: 0,
    last_error: null,
  });

  return record;
}

export async function softDeleteTransactionLocal(tx: Transaction): Promise<void> {
  const timestamp = nowISO();
  const mutationId = crypto.randomUUID();
  const updated: Transaction = {
    ...tx,
    deleted_at: timestamp,
    updated_at: timestamp,
    sync_status: "pending",
    sync_error: null,
  };

  await db.transactions.put(updated);
  await db.syncQueue.add({
    entity: "transaction",
    action: "upsert",
    record_id: updated.id,
    household_id: updated.household_id,
    client_mutation_id: mutationId,
    base_updated_at: tx.sync_status === "synced" ? tx.updated_at : null,
    payload: stripLocalFields(updated),
    created_at: timestamp,
    retries: 0,
    last_error: null,
  });
}

export async function saveBudgetLocal(
  householdId: string,
  categoryId: string,
  month: string,
  plannedAmount: number,
  existing?: Budget
): Promise<Budget> {
  const timestamp = nowISO();
  const record: Budget = {
    id: existing?.id ?? crypto.randomUUID(),
    household_id: householdId,
    category_id: categoryId,
    month,
    planned_amount: Math.max(0, Math.round(plannedAmount)),
    updated_at: timestamp,
  };

  await db.budgets.put(record);
  await db.syncQueue.add({
    entity: "budget",
    action: "upsert",
    record_id: record.id,
    household_id: householdId,
    client_mutation_id: crypto.randomUUID(),
    payload: {
      id: record.id,
      household_id: record.household_id,
      category_id: record.category_id,
      month: record.month,
      planned_amount: record.planned_amount,
    },
    created_at: timestamp,
    retries: 0,
    last_error: null,
  });

  return record;
}

export async function saveMonthlyBalanceLocal(
  householdId: string,
  month: string,
  openingBalance: number,
  existing?: MonthlyBalance
): Promise<MonthlyBalance> {
  const timestamp = nowISO();
  const record: MonthlyBalance = {
    id: existing?.id ?? crypto.randomUUID(),
    household_id: householdId,
    month,
    opening_balance: Math.round(openingBalance),
    updated_at: timestamp,
  };

  await db.monthlyBalances.put(record);
  await db.syncQueue.add({
    entity: "monthly_balance",
    action: "upsert",
    record_id: record.id,
    household_id: householdId,
    client_mutation_id: crypto.randomUUID(),
    payload: {
      id: record.id,
      household_id: record.household_id,
      month: record.month,
      opening_balance: record.opening_balance,
    },
    created_at: timestamp,
    retries: 0,
    last_error: null,
  });

  return record;
}

export async function createCategoryLocal(
  householdId: string,
  name: string,
  type: CategoryType,
  sortOrder: number
): Promise<Category> {
  const record: Category = {
    id: crypto.randomUUID(),
    household_id: householdId,
    name: name.trim(),
    type,
    is_active: true,
    sort_order: sortOrder,
  };
  await db.categories.put(record);
  await db.syncQueue.add({
    entity: "category",
    action: "upsert",
    record_id: record.id,
    household_id: householdId,
    client_mutation_id: crypto.randomUUID(),
    payload: record as unknown as Record<string, unknown>,
    created_at: nowISO(),
    retries: 0,
    last_error: null,
  });
  return record;
}

export async function saveAnnualSavingPlanLocal(
  householdId: string,
  year: number,
  month: number,
  plannedSave: number,
  plannedUse: number,
  note: string,
  existing?: AnnualSavingPlan
): Promise<AnnualSavingPlan> {
  const timestamp = nowISO();
  const record: AnnualSavingPlan = {
    id: existing?.id ?? crypto.randomUUID(),
    household_id: householdId,
    year,
    month,
    planned_save: Math.max(0, Math.round(plannedSave)),
    planned_use: Math.max(0, Math.round(plannedUse)),
    note: note.trim(),
    updated_at: timestamp,
  };

  await db.annualSavingPlans.put(record);
  await db.syncQueue.add({
    entity: "annual_saving_plan",
    action: "upsert",
    record_id: record.id,
    household_id: householdId,
    client_mutation_id: crypto.randomUUID(),
    payload: {
      id: record.id,
      household_id: record.household_id,
      year: record.year,
      month: record.month,
      planned_save: record.planned_save,
      planned_use: record.planned_use,
      note: record.note,
    },
    created_at: timestamp,
    retries: 0,
    last_error: null,
  });

  return record;
}

export async function saveAnnualSavingUseLocal(
  householdId: string,
  title: string,
  targetDate: string,
  amount: number,
  notes: string,
  existing?: AnnualSavingUse | null
): Promise<AnnualSavingUse> {
  const timestamp = nowISO();
  const record: AnnualSavingUse = {
    id: existing?.id ?? crypto.randomUUID(),
    household_id: householdId,
    title: title.trim(),
    target_date: targetDate,
    amount: Math.max(1, Math.round(amount)),
    notes: notes.trim(),
    deleted_at: null,
    updated_at: timestamp,
  };

  await db.annualSavingUses.put(record);
  await db.syncQueue.add({
    entity: "annual_saving_use",
    action: "upsert",
    record_id: record.id,
    household_id: householdId,
    client_mutation_id: crypto.randomUUID(),
    payload: {
      id: record.id,
      household_id: record.household_id,
      title: record.title,
      target_date: record.target_date,
      amount: record.amount,
      notes: record.notes,
      deleted_at: null,
    },
    created_at: timestamp,
    retries: 0,
    last_error: null,
  });

  return record;
}

export async function softDeleteAnnualSavingUseLocal(
  item: AnnualSavingUse
): Promise<void> {
  const timestamp = nowISO();
  const updated: AnnualSavingUse = {
    ...item,
    deleted_at: timestamp,
    updated_at: timestamp,
  };

  await db.annualSavingUses.put(updated);
  await db.syncQueue.add({
    entity: "annual_saving_use",
    action: "upsert",
    record_id: updated.id,
    household_id: updated.household_id,
    client_mutation_id: crypto.randomUUID(),
    payload: {
      id: updated.id,
      household_id: updated.household_id,
      title: updated.title,
      target_date: updated.target_date,
      amount: updated.amount,
      notes: updated.notes,
      deleted_at: timestamp,
    },
    created_at: timestamp,
    retries: 0,
    last_error: null,
  });
}

export async function resolveConflictUseLocal(conflictId: string): Promise<void> {
  const conflict = await db.conflicts.get(conflictId);
  if (!conflict) return;

  const timestamp = nowISO();
  const local = {
    ...conflict.local_version,
    updated_at: timestamp,
    sync_status: "pending" as const,
    sync_error: null,
  };
  await db.transactions.put(local);
  await db.syncQueue.add({
    entity: "transaction",
    action: "upsert",
    record_id: local.id,
    household_id: local.household_id,
    client_mutation_id: crypto.randomUUID(),
    base_updated_at: null, // Force apply chosen version
    payload: stripLocalFields(local),
    created_at: timestamp,
    retries: 0,
    last_error: null,
  });
  await db.conflicts.delete(conflictId);
}

export async function resolveConflictUseServer(conflictId: string): Promise<void> {
  const conflict = await db.conflicts.get(conflictId);
  if (!conflict) return;

  await db.transactions.put({
    ...conflict.server_version,
    sync_status: "synced",
    sync_error: null,
  });
  await db.conflicts.delete(conflictId);
}

async function processQueueItem(item: SyncQueueItem): Promise<"synced" | "conflict"> {
  if (item.entity === "transaction") {
    const id = item.record_id;
    // Check server version if we edited a previously synced record
    if (item.base_updated_at) {
      const { data: remoteRow, error: fetchError } = await supabase
        .from("transactions")
        .select("*")
        .eq("id", id)
        .maybeSingle();

      if (fetchError) throw fetchError;
      if (
        remoteRow &&
        new Date(remoteRow.updated_at).getTime() >
          new Date(item.base_updated_at).getTime()
      ) {
        const localRow = await db.transactions.get(id);
        if (localRow) {
          await db.conflicts.put({
            id: `conflict-${id}`,
            transaction_id: id,
            local_version: localRow,
            server_version: {
              ...(remoteRow as Transaction),
              sync_status: "synced",
              sync_error: null,
            },
            detected_at: nowISO(),
          });
          return "conflict";
        }
      }
    }

    let { data, error } = await supabase
      .from("transactions")
      .upsert(item.payload, { onConflict: "id" })
      .select("*")
      .single();

    // Fallback if 006_receipt_items.sql has not been applied yet in Supabase
    if (
      error &&
      "receipt_items" in item.payload &&
      (error.code === "42703" || error.code === "PGRST204")
    ) {
      const { receipt_items: _ignored, ...withoutItems } = item.payload;
      const retry = await supabase
        .from("transactions")
        .upsert(withoutItems, { onConflict: "id" })
        .select("*")
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) throw error;
    const localExisting = await db.transactions.get(id);
    await db.transactions.put({
      ...(data as Transaction),
      receipt_items:
        (data as Transaction).receipt_items ?? localExisting?.receipt_items ?? [],
      sync_status: "synced",
      sync_error: null,
    });
    return "synced";
  }

  if (item.entity === "budget") {
    const { data, error } = await supabase
      .from("budgets")
      .upsert(item.payload, { onConflict: "household_id,category_id,month" })
      .select("*")
      .single();
    if (error) throw error;
    await db.budgets.put(data as Budget);
    return "synced";
  }

  if (item.entity === "monthly_balance") {
    const { data, error } = await supabase
      .from("monthly_balances")
      .upsert(item.payload, { onConflict: "household_id,month" })
      .select("*")
      .single();
    if (error) throw error;
    await db.monthlyBalances.put(data as MonthlyBalance);
    return "synced";
  }

  if (item.entity === "category") {
    const { data, error } = await supabase
      .from("categories")
      .upsert(item.payload, { onConflict: "household_id,type,name" })
      .select("*")
      .single();
    if (error) throw error;
    await db.categories.put(data as Category);
    return "synced";
  }

  if (item.entity === "annual_saving_plan") {
    const { data, error } = await supabase
      .from("annual_saving_plans")
      .upsert(item.payload, { onConflict: "household_id,year,month" })
      .select("*")
      .single();
    if (error) throw error;
    await db.annualSavingPlans.put(data as AnnualSavingPlan);
    return "synced";
  }

  if (item.entity === "annual_saving_use") {
    const { data, error } = await supabase
      .from("annual_saving_uses")
      .upsert(item.payload, { onConflict: "id" })
      .select("*")
      .single();
    if (error) throw error;
    await db.annualSavingUses.put(data as AnnualSavingUse);
    return "synced";
  }

  return "synced";
}

export async function flushSyncQueue(householdId: string): Promise<SyncFlushResult> {
  if (!isSupabaseConfigured || !navigator.onLine) {
    return { synced: 0, failed: 0, conflicts: 0, offline: true };
  }

  const items = await db.syncQueue
    .where("household_id")
    .equals(householdId)
    .sortBy("seq");

  let synced = 0;
  let failed = 0;
  let conflicts = 0;

  for (const item of items) {
    if (item.seq === undefined) continue;
    try {
      const outcome = await processQueueItem(item);
      await db.syncQueue.delete(item.seq);
      if (outcome === "conflict") conflicts += 1;
      else synced += 1;
    } catch (err) {
      failed += 1;
      const msg = getErrorMessage(err, "Gagal sinkronisasi");
      await db.syncQueue.update(item.seq, {
        retries: item.retries + 1,
        last_error: msg,
      });
      if (item.entity === "transaction") {
        await db.transactions.update(item.record_id, {
          sync_status: "failed",
          sync_error: msg,
        });
      }
    }
  }

  return { synced, failed, conflicts, offline: false };
}

export interface HouseholdBootstrap {
  household: Household | null;
  members: HouseholdMember[];
}

export async function fetchMyHousehold(userId: string): Promise<HouseholdBootstrap> {
  if (!isSupabaseConfigured || !navigator.onLine) {
    const cachedMembers = await db.members.toArray();
    const first = cachedMembers[0];
    if (!first) return { household: null, members: [] };
    return {
      household: { id: first.household_id, name: "RUMAHKU" },
      members: cachedMembers,
    };
  }

  const { data: myMembership, error: memberErr } = await supabase
    .from("household_members")
    .select("household_id, role")
    .eq("user_id", userId)
    .limit(1)
    .maybeSingle();

  if (memberErr) throw memberErr;
  if (!myMembership) {
    return { household: null, members: [] };
  }

  const householdId = myMembership.household_id as string;

  const [
    { data: hh, error: hhErr },
    { data: rawMembers, error: rawErr },
    { data: profiles, error: profErr },
  ] = await Promise.all([
    supabase.from("households").select("*").eq("id", householdId).single(),
    supabase
      .from("household_members")
      .select("household_id, user_id, role")
      .eq("household_id", householdId),
    supabase.from("profiles").select("id, display_name"),
  ]);

  if (hhErr) throw hhErr;
  if (rawErr) throw rawErr;
  if (profErr) throw profErr;

  const profileMap = new Map(
    (profiles ?? []).map((p: { id: string; display_name: string }) => [
      p.id,
      p.display_name,
    ])
  );

  const members: HouseholdMember[] = (rawMembers ?? []).map(
    (m: { household_id: string; user_id: string; role: "owner" | "member" }) => ({
      household_id: m.household_id,
      user_id: m.user_id,
      role: m.role,
      display_name: profileMap.get(m.user_id) ?? "Anggota",
    })
  );

  await db.members.clear();
  if (members.length > 0) {
    await db.members.bulkPut(members);
  }
  await setMeta("activeHouseholdId", householdId);
  if (hh?.name) await setMeta("householdName", hh.name as string);

  return {
    household: (hh as Household) ?? { id: householdId, name: "Keluarga" },
    members,
  };
}

export async function pullHouseholdData(householdId: string): Promise<void> {
  if (!isSupabaseConfigured || !navigator.onLine) return;

  const [catRes, budRes, balRes, txRes, planRes, useRes] = await Promise.all([
    supabase
      .from("categories")
      .select("*")
      .eq("household_id", householdId)
      .order("sort_order", { ascending: true }),
    supabase.from("budgets").select("*").eq("household_id", householdId),
    supabase.from("monthly_balances").select("*").eq("household_id", householdId),
    supabase
      .from("transactions")
      .select("*")
      .eq("household_id", householdId)
      .order("transaction_date", { ascending: false }),
    supabase.from("annual_saving_plans").select("*").eq("household_id", householdId),
    supabase
      .from("annual_saving_uses")
      .select("*")
      .eq("household_id", householdId)
      .order("target_date", { ascending: true }),
  ]);

  if (catRes.error) throw catRes.error;
  if (budRes.error) throw budRes.error;
  if (balRes.error) throw balRes.error;
  if (txRes.error) throw txRes.error;
  // Ignore missing table error if optional annual plan/use migrations are not applied yet
  const planMissingTable =
    planRes.error &&
    (planRes.error.code === "42P01" || planRes.error.code === "PGRST205");
  if (planRes.error && !planMissingTable) throw planRes.error;

  const useMissingTable =
    useRes.error &&
    (useRes.error.code === "42P01" || useRes.error.code === "PGRST205");
  if (useRes.error && !useMissingTable) throw useRes.error;

  const pendingOrFailed = await db.transactions
    .where("household_id")
    .equals(householdId)
    .filter((t) => t.sync_status === "pending" || t.sync_status === "failed")
    .toArray();
  const dirtyIds = new Set(pendingOrFailed.map((t) => t.id));

  await db.transaction(
    "rw",
    [
      db.categories,
      db.budgets,
      db.monthlyBalances,
      db.transactions,
      db.annualSavingPlans,
      db.annualSavingUses,
    ],
    async () => {
      await db.categories.where("household_id").equals(householdId).delete();
      if (catRes.data?.length) await db.categories.bulkPut(catRes.data as Category[]);

      await db.budgets.where("household_id").equals(householdId).delete();
      if (budRes.data?.length) await db.budgets.bulkPut(budRes.data as Budget[]);

      await db.monthlyBalances.where("household_id").equals(householdId).delete();
      if (balRes.data?.length) {
        await db.monthlyBalances.bulkPut(balRes.data as MonthlyBalance[]);
      }

      if (!planMissingTable) {
        await db.annualSavingPlans.where("household_id").equals(householdId).delete();
        if (planRes.data?.length) {
          await db.annualSavingPlans.bulkPut(planRes.data as AnnualSavingPlan[]);
        }
      }

      if (!useMissingTable) {
        await db.annualSavingUses.where("household_id").equals(householdId).delete();
        if (useRes.data?.length) {
          await db.annualSavingUses.bulkPut(useRes.data as AnnualSavingUse[]);
        }
      }

      // Remove stale synced rows that no longer exist on the server, keeping local dirty rows
      await db.transactions
        .where("household_id")
        .equals(householdId)
        .filter((t) => !dirtyIds.has(t.id))
        .delete();

      const cleanRemote = ((txRes.data ?? []) as Transaction[])
        .filter((r) => !dirtyIds.has(r.id))
        .map((r) => ({ ...r, sync_status: "synced" as const, sync_error: null }));

      if (cleanRemote.length > 0) {
        await db.transactions.bulkPut(cleanRemote);
      }
    }
  );

  await setMeta("lastSyncedAt", nowISO());
}

export async function seedDecember2026Defaults(householdId: string): Promise<void> {
  const categoryRows = INITIAL_CATEGORY_PRESETS.map((p) => ({
    household_id: householdId,
    name: p.name,
    type: p.type,
    is_active: true,
    sort_order: p.sort_order,
  }));

  const { error: catError } = await supabase
    .from("categories")
    .upsert(categoryRows, { onConflict: "household_id,type,name" });
  if (catError) throw catError;

  const { error: balError } = await supabase.from("monthly_balances").upsert(
    {
      household_id: householdId,
      month: DEFAULT_DEC_2026_MONTH,
      opening_balance: DEFAULT_DEC_2026_OPENING_BALANCE,
    },
    { onConflict: "household_id,month" }
  );
  if (balError) throw balError;

  await pullHouseholdData(householdId);
}
