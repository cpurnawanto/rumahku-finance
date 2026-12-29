import { useCallback, useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Copy,
  Home,
  List,
  PieChart,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import type {
  AnnualSavingPlan,
  AnnualSavingUse,
  Budget,
  Category,
  CategoryType,
  Household,
  HouseholdMember,
  MonthlyBalance,
  SyncConflict,
  Transaction,
  TransactionDraft,
  TransactionType,
} from "./domain";
import { formatIDR } from "./money";
import { AnnualPlanView } from "./components/AnnualPlanView";
import { AuthScreen } from "./components/AuthScreen";
import { CurrencyInput } from "./components/CurrencyInput";
import { MonthlyBudgetView } from "./components/MonthlyBudgetView";
import { RecommendationsTab } from "./components/RecommendationsTab";
import { ScanReceiptModal } from "./components/ScanReceiptModal";
import { TransactionModal } from "./components/TransactionModal";
import { db } from "./lib/db";
import {
  activeTransactions,
  computeCategoryBreakdown,
  computeMonthSummary,
  computePayerBreakdown,
  formatMonthLabel,
  formatShortDate,
  getMonthKey,
  resolveOpeningBalance,
  shiftMonthKey,
} from "./lib/finance";
import { DEFAULT_DEC_2026_MONTH } from "./lib/presets";
import {
  getErrorMessage,
  isSupabaseConfigured,
  supabase,
  supabaseHost,
} from "./lib/supabase";
import {
  createCategoryLocal,
  fetchMyHousehold,
  flushSyncQueue,
  pullHouseholdData,
  resolveConflictUseLocal,
  resolveConflictUseServer,
  saveAnnualSavingPlanLocal,
  saveAnnualSavingUseLocal,
  saveBudgetLocal,
  saveMonthlyBalanceLocal,
  saveTransactionLocal,
  seedDecember2026Defaults,
  softDeleteAnnualSavingUseLocal,
  softDeleteTransactionLocal,
} from "./lib/sync";

type TabId = "home" | "transactions" | "budgets" | "recommendations";
type TxFilter = "all" | TransactionType | "unsynced";

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [household, setHousehold] = useState<Household | null>(null);
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [householdChecked, setHouseholdChecked] = useState(false);

  const [categories, setCategories] = useState<Category[]>([]);
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [monthlyBalances, setMonthlyBalances] = useState<MonthlyBalance[]>([]);
  const [annualPlans, setAnnualPlans] = useState<AnnualSavingPlan[]>([]);
  const [annualUses, setAnnualUses] = useState<AnnualSavingUse[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [queueCount, setQueueCount] = useState(0);

  const [activeTab, setActiveTab] = useState<TabId>("home");
  const [budgetViewMode, setBudgetViewMode] = useState<"monthly" | "annual">("monthly");
  const [selectedYear, setSelectedYear] = useState(2026);
  const [selectedMonth, setSelectedMonth] = useState(DEFAULT_DEC_2026_MONTH);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [syncing, setSyncing] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [txModalOpen, setTxModalOpen] = useState(false);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);

  const [txFilter, setTxFilter] = useState<TxFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [editingBalance, setEditingBalance] = useState(false);
  const [balanceAmount, setBalanceAmount] = useState(0);

  const [editingBudgetCat, setEditingBudgetCat] = useState<Category | null>(null);
  const [budgetAmount, setBudgetAmount] = useState(0);

  const reloadLocal = useCallback(async (householdId: string) => {
    const [cats, buds, bals, plans, uses, txs, confs, pendingQueue] = await Promise.all([
      db.categories.where("household_id").equals(householdId).sortBy("sort_order"),
      db.budgets.where("household_id").equals(householdId).toArray(),
      db.monthlyBalances.where("household_id").equals(householdId).toArray(),
      db.annualSavingPlans.where("household_id").equals(householdId).toArray(),
      db.annualSavingUses.where("household_id").equals(householdId).toArray(),
      db.transactions.where("household_id").equals(householdId).toArray(),
      db.conflicts.toArray(),
      db.syncQueue.where("household_id").equals(householdId).count(),
    ]);

    txs.sort((a, b) => {
      const cmp = b.transaction_date.localeCompare(a.transaction_date);
      return cmp !== 0 ? cmp : b.created_at.localeCompare(a.created_at);
    });

    setCategories(cats);
    setBudgets(buds);
    setMonthlyBalances(bals);
    setAnnualPlans(plans);
    setAnnualUses(uses);
    setTransactions(txs);
    setConflicts(confs);
    setQueueCount(pendingQueue);
  }, []);

  const syncNow = useCallback(
    async (householdId: string) => {
      if (!isSupabaseConfigured || !navigator.onLine) return;
      setSyncing(true);
      try {
        await flushSyncQueue(householdId);
        await pullHouseholdData(householdId);
        await reloadLocal(householdId);
      } catch (err) {
        setStatusBanner(getErrorMessage(err, "Sinkronisasi sementara gagal."));
      } finally {
        setSyncing(false);
      }
    },
    [reloadLocal]
  );

  // Auth listener
  useEffect(() => {
    if (!isSupabaseConfigured) {
      setAuthReady(true);
      return;
    }

    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session ?? null);
      setAuthReady(true);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setAuthReady(true);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  // Load household & data on login
  const loadHousehold = useCallback(async () => {
    if (!session?.user) {
      setHousehold(null);
      setMembers([]);
      setHouseholdChecked(false);
      return;
    }
    try {
      setStatusBanner(null);
      const info = await fetchMyHousehold(session.user.id);
      setHousehold(info.household);
      setMembers(info.members);
      setHouseholdChecked(true);
      if (info.household) {
        await reloadLocal(info.household.id);
        await syncNow(info.household.id);
      }
    } catch (err) {
      setHouseholdChecked(true);
      setStatusBanner(getErrorMessage(err, "Gagal memuat data rumah tangga."));
    }
  }, [session, reloadLocal, syncNow]);

  useEffect(() => {
    loadHousehold();
  }, [loadHousehold]);

  // Warm up OpenCV WASM quietly during idle time so receipt scanning feels instant
  useEffect(() => {
    if (!household) return;
    const timer = setTimeout(() => {
      import("./lib/receipt/opencvPreprocess").then((m) => m.warmUpOpenCV());
    }, 1800);
    return () => clearTimeout(timer);
  }, [household]);

  // Online/offline listeners
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (household) syncNow(household.id);
    };
    const onOffline = () => setIsOnline(false);

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [household, syncNow]);

  // Realtime updates across Candra & Bila devices
  useEffect(() => {
    if (!household || !isSupabaseConfigured) return;
    const hhId = household.id;
    const channel = supabase
      .channel(`household-${hhId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "transactions", filter: `household_id=eq.${hhId}` },
        () => {
          pullHouseholdData(hhId).then(() => reloadLocal(hhId));
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "budgets", filter: `household_id=eq.${hhId}` },
        () => {
          pullHouseholdData(hhId).then(() => reloadLocal(hhId));
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "monthly_balances",
          filter: `household_id=eq.${hhId}`,
        },
        () => {
          pullHouseholdData(hhId).then(() => reloadLocal(hhId));
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "annual_saving_plans",
          filter: `household_id=eq.${hhId}`,
        },
        () => {
          pullHouseholdData(hhId).then(() => reloadLocal(hhId));
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "annual_saving_uses",
          filter: `household_id=eq.${hhId}`,
        },
        () => {
          pullHouseholdData(hhId).then(() => reloadLocal(hhId));
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [household, reloadLocal]);

  const memberMap = useMemo(
    () => new Map(members.map((m) => [m.user_id, m.display_name])),
    [members]
  );

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories]
  );

  const monthSummary = useMemo(
    () => computeMonthSummary(selectedMonth, transactions, monthlyBalances),
    [selectedMonth, transactions, monthlyBalances]
  );

  const openingBalanceMeta = useMemo(
    () => resolveOpeningBalance(selectedMonth, monthlyBalances, transactions),
    [selectedMonth, monthlyBalances, transactions]
  );

  const monthTransactions = useMemo(
    () =>
      activeTransactions(transactions).filter(
        (t) => getMonthKey(t.transaction_date) === selectedMonth
      ),
    [transactions, selectedMonth]
  );

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return monthTransactions.filter((tx) => {
      if (txFilter === "unsynced") {
        if (tx.sync_status !== "pending" && tx.sync_status !== "failed") return false;
      } else if (txFilter !== "all" && tx.type !== txFilter) {
        return false;
      }
      if (!q) return true;
      const catName = tx.category_id ? categoryMap.get(tx.category_id)?.name ?? "" : "transfer";
      const payerName = memberMap.get(tx.paid_by) ?? "";
      return (
        tx.description.toLowerCase().includes(q) ||
        catName.toLowerCase().includes(q) ||
        payerName.toLowerCase().includes(q)
      );
    });
  }, [monthTransactions, txFilter, searchQuery, categoryMap, memberMap]);

  const expenseBreakdown = useMemo(
    () => computeCategoryBreakdown(selectedMonth, "expense", transactions, categories),
    [selectedMonth, transactions, categories]
  );

  const incomeBreakdown = useMemo(
    () => computeCategoryBreakdown(selectedMonth, "income", transactions, categories),
    [selectedMonth, transactions, categories]
  );

  const payerBreakdown = useMemo(
    () => computePayerBreakdown(selectedMonth, transactions, members),
    [selectedMonth, transactions, members]
  );

  const previousMonthKey = useMemo(
    () => shiftMonthKey(selectedMonth, -1),
    [selectedMonth]
  );

  const hasPreviousMonthBudgets = useMemo(
    () => budgets.some((b) => b.month === previousMonthKey && b.planned_amount > 0),
    [budgets, previousMonthKey]
  );

  const monthBudgetTotals = useMemo(() => {
    let incomeTotal = 0;
    let expenseTotal = 0;
    for (const b of budgets) {
      if (b.month !== selectedMonth) continue;
      const cat = categoryMap.get(b.category_id);
      if (!cat) continue;
      if (cat.type === "income") incomeTotal += b.planned_amount;
      else expenseTotal += b.planned_amount;
    }
    return { incomeTotal, expenseTotal };
  }, [budgets, selectedMonth, categoryMap]);

  const failedCount = useMemo(
    () =>
      activeTransactions(transactions).filter((t) => t.sync_status === "failed").length,
    [transactions]
  );

  if (!authReady) {
    return (
      <div className="auth-wrap">
        <div className="brand-subtitle">Memuat RUMAHKU Finance...</div>
      </div>
    );
  }

  if (!session) {
    return <AuthScreen />;
  }

  if (householdChecked && !household) {
    const uid = session.user.id;
    return (
      <div className="auth-wrap">
        <div className="auth-card">
          <h2 style={{ marginTop: 0, fontSize: 19 }}>Akun Belum Terhubung ke Keluarga</h2>
          {statusBanner && (
            <div className="alert error" style={{ marginTop: 10 }}>
              <strong>Detail error Supabase:</strong> {statusBanner}
            </div>
          )}
          <p style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.5 }}>
            Anda sudah login sebagai <strong>{session.user.email}</strong>, namun UUID
            akun ini belum terbaca di tabel <code>household_members</code> pada
            project Supabase yang terhubung.
          </p>
          <div className="card" style={{ background: "var(--surface-muted)" }}>
            <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
              User UID Anda:
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginTop: 4,
              }}
            >
              <code style={{ fontSize: 12, wordBreak: "break-all" }}>{uid}</code>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => navigator.clipboard.writeText(uid)}
              >
                <Copy size={14} />
              </button>
            </div>
          </div>
          <p style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
            Project Supabase: <code>{supabaseHost}</code> · Versi <code>0.1.3</code>
          </p>
          <p style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
            Jalankan query insert <code>households</code>, <code>profiles</code>, dan{" "}
            <code>household_members</code> pada Supabase SQL Editor, lalu tekan tombol
            di bawah.
          </p>
          <div style={{ display: "flex", gap: 10 }}>
            <button type="button" className="btn-primary" onClick={loadHousehold}>
              Cek Ulang Koneksi
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => supabase.auth.signOut()}
            >
              Keluar
            </button>
          </div>
        </div>
      </div>
    );
  }

  const currentUserId = session.user.id;
  const currentUserName = memberMap.get(currentUserId) ?? session.user.email ?? "User";

  async function handleSaveTransaction(
    draft: TransactionDraft,
    existing: Transaction | null
  ) {
    if (!household) return;
    await saveTransactionLocal(household.id, currentUserId, draft, existing);
    await reloadLocal(household.id);
    if (navigator.onLine) {
      await syncNow(household.id);
    }
  }

  async function handleDeleteTransaction(tx: Transaction) {
    if (!household) return;
    await softDeleteTransactionLocal(tx);
    await reloadLocal(household.id);
    if (navigator.onLine) {
      await syncNow(household.id);
    }
  }

  async function handleSeedDefaults() {
    if (!household) return;
    setSyncing(true);
    try {
      await seedDecember2026Defaults(household.id);
      await reloadLocal(household.id);
      setStatusBanner(
        "Kategori asli Desember 2026 & saldo awal Rp5.300.000 berhasil dimuat."
      );
    } catch (err) {
      setStatusBanner(getErrorMessage(err, "Gagal memuat kategori awal."));
    } finally {
      setSyncing(false);
    }
  }

  async function handleSaveOpeningBalance() {
    if (!household) return;
    const existing = monthlyBalances.find((b) => b.month === selectedMonth);
    await saveMonthlyBalanceLocal(household.id, selectedMonth, balanceAmount, existing);
    setEditingBalance(false);
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  async function handleSaveBudget() {
    if (!household || !editingBudgetCat) return;
    const existing = budgets.find(
      (b) => b.month === selectedMonth && b.category_id === editingBudgetCat.id
    );
    await saveBudgetLocal(
      household.id,
      editingBudgetCat.id,
      selectedMonth,
      budgetAmount,
      existing
    );
    setEditingBudgetCat(null);
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  async function handleAddCategory(name: string, type: CategoryType) {
    if (!household || !name.trim()) return;
    const countOfType = categories.filter((c) => c.type === type).length;
    await createCategoryLocal(household.id, name.trim(), type, countOfType + 1);
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  async function handleCopyPreviousMonthBudgets() {
    if (!household) return;
    const prevBudgets = budgets.filter(
      (b) => b.month === previousMonthKey && b.planned_amount > 0
    );
    for (const prev of prevBudgets) {
      const existing = budgets.find(
        (b) => b.month === selectedMonth && b.category_id === prev.category_id
      );
      await saveBudgetLocal(
        household.id,
        prev.category_id,
        selectedMonth,
        prev.planned_amount,
        existing
      );
    }
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
    setStatusBanner(
      `Anggaran dari ${formatMonthLabel(previousMonthKey)} berhasil disalin ke ${formatMonthLabel(
        selectedMonth
      )}.`
    );
  }

  async function handleSaveAnnualPlan(
    year: number,
    month: number,
    plannedSave: number,
    note: string,
    existing?: AnnualSavingPlan
  ) {
    if (!household) return;
    await saveAnnualSavingPlanLocal(
      household.id,
      year,
      month,
      plannedSave,
      0,
      note,
      existing
    );
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  async function handleSaveAnnualUse(
    title: string,
    targetDate: string,
    amount: number,
    notes: string,
    existing?: AnnualSavingUse | null
  ) {
    if (!household) return;
    await saveAnnualSavingUseLocal(
      household.id,
      title,
      targetDate,
      amount,
      notes,
      existing
    );
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  async function handleDeleteAnnualUse(item: AnnualSavingUse) {
    if (!household) return;
    await softDeleteAnnualSavingUseLocal(item);
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  function renderSyncPill() {
    if (!isOnline) {
      return (
        <button type="button" className="status-pill pending" title="Mode offline">
          <CloudOff size={14} />
          Offline {queueCount > 0 ? `(${queueCount})` : ""}
        </button>
      );
    }
    if (failedCount > 0) {
      return (
        <button
          type="button"
          className="status-pill failed"
          onClick={() => household && syncNow(household.id)}
        >
          <AlertTriangle size={14} />
          {failedCount} Gagal
        </button>
      );
    }
    if (queueCount > 0 || syncing) {
      return (
        <button
          type="button"
          className="status-pill pending"
          onClick={() => household && syncNow(household.id)}
        >
          <RefreshCw size={14} className={syncing ? "spin" : ""} />
          {syncing ? "Menyinkronkan..." : `${queueCount} Menunggu`}
        </button>
      );
    }
    return (
      <button
        type="button"
        className="status-pill synced"
        onClick={() => household && syncNow(household.id)}
      >
        <CheckCircle2 size={14} />
        Tersinkron
      </button>
    );
  }

  function renderTransactionRow(tx: Transaction) {
    const catName =
      tx.type === "transfer"
        ? "Transfer Internal"
        : tx.category_id
        ? categoryMap.get(tx.category_id)?.name ?? "Lainnya"
        : "Lainnya";
    const payerName = memberMap.get(tx.paid_by) ?? "Anggota";
    const creatorName = memberMap.get(tx.created_by) ?? "Anggota";
    const sign = tx.type === "income" ? "+" : tx.type === "expense" ? "-" : "";

    return (
      <div
        key={tx.id}
        className="tx-row"
        onClick={() => {
          setEditingTx(tx);
          setTxModalOpen(true);
        }}
      >
        <div className="tx-main">
          <div className="tx-top">
            <span className="tx-cat">{catName}</span>
            {tx.sync_status === "pending" && (
              <span className="badge sync-pending">Menunggu internet</span>
            )}
            {tx.sync_status === "failed" && (
              <span className="badge sync-failed">Gagal sync</span>
            )}
          </div>
          {tx.description && <div className="tx-desc">{tx.description}</div>}
          <div className="tx-meta">
            <span>{formatShortDate(tx.transaction_date)}</span>
            <span className="badge payer">Bayar: {payerName}</span>
            {tx.receipt_items && tx.receipt_items.length > 0 && (
              <span className="badge receipt">
                <Receipt size={11} />
                {tx.receipt_items.length} item
              </span>
            )}
            {tx.created_by !== tx.paid_by && <span>Catat: {creatorName}</span>}
          </div>
        </div>
        <div className={`tx-amount tabular ${tx.type}`}>
          {sign}
          {formatIDR(tx.amount)}
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand-title">
          <h1>
            <span className="brand-dot" aria-hidden="true" />
            RUMAHKU
          </h1>
          <span className="brand-subtitle">
            {household?.name ?? "Keluarga"} · {currentUserName}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="status-pill"
            style={{ background: "var(--lime)", borderColor: "var(--lime)", color: "var(--ink)" }}
            onClick={() => setScanModalOpen(true)}
            title="Scan Struk Belanja"
          >
            <Camera size={14} />
            Scan
          </button>
          {renderSyncPill()}
        </div>
      </header>

      <div className="month-nav">
        <button
          type="button"
          onClick={() => setSelectedMonth((m) => shiftMonthKey(m, -1))}
          aria-label="Bulan sebelumnya"
        >
          <ChevronLeft size={18} />
        </button>
        <span>{formatMonthLabel(selectedMonth)}</span>
        <button
          type="button"
          onClick={() => setSelectedMonth((m) => shiftMonthKey(m, 1))}
          aria-label="Bulan berikutnya"
        >
          <ChevronRight size={18} />
        </button>
      </div>

      {statusBanner && (
        <div
          className="alert info"
          style={{ display: "flex", justifyContent: "space-between", gap: 8 }}
        >
          <span>{statusBanner}</span>
          <button
            type="button"
            className="link-btn"
            onClick={() => setStatusBanner(null)}
          >
            Tutup
          </button>
        </div>
      )}

      {conflicts.map((c) => (
        <div key={c.id} className="alert warn">
          <strong>Konflik Sinkronisasi Terdeteksi</strong>
          <div style={{ marginTop: 4 }}>
            Transaksi &ldquo;{c.local_version.description || "Tanpa keterangan"}&rdquo;
            diubah dari dua perangkat secara bersamaan. Pilih versi yang dipakai:
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                await resolveConflictUseLocal(c.id);
                if (household) await syncNow(household.id);
              }}
            >
              Versi Saya ({formatIDR(c.local_version.amount)})
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                await resolveConflictUseServer(c.id);
                if (household) await reloadLocal(household.id);
              }}
            >
              Versi Server ({formatIDR(c.server_version.amount)})
            </button>
          </div>
        </div>
      ))}

      {categories.length === 0 && household && (
        <div className="card">
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <Sparkles size={20} color="var(--accent)" style={{ flexShrink: 0 }} />
            <div>
              <strong style={{ fontSize: 14 }}>Siapkan Struktur Desember 2026</strong>
              <p
                style={{
                  fontSize: 12,
                  color: "var(--ink-secondary)",
                  margin: "4px 0 10px",
                }}
              >
                Muat kategori asli spreadsheet Anda (Food, KPR, PKRT, Sedekah,
                Gaji, Tukin, dll.) serta saldo awal Desember 2026 sebesar Rp5.300.000.
              </p>
              <button
                type="button"
                className="btn-primary"
                disabled={syncing || !isOnline}
                onClick={handleSeedDefaults}
              >
                Muat Kategori &amp; Saldo Awal Des 2026
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === "home" && (
        <>
          <section className="card hero-card">
            <div className="hero-label">
              <span>Saldo Akhir Keluarga</span>
              <button
                type="button"
                onClick={() => {
                  setBalanceAmount(monthSummary.openingBalance);
                  setEditingBalance(true);
                }}
                style={{
                  background: "rgba(255,255,255,0.12)",
                  border: "none",
                  borderRadius: 999,
                  padding: "4px 10px",
                  color: "#fff",
                  fontSize: 11,
                  cursor: "pointer",
                }}
              >
                Atur Saldo Awal
              </button>
            </div>
            <div className="hero-balance tabular">
              {formatIDR(monthSummary.endingBalance)}
            </div>
            <div className="hero-grid">
              <div>
                <div className="hero-stat-label">
                  Saldo Awal {openingBalanceMeta.isExplicit ? "" : "(Otomatis)"}
                </div>
                <div className="hero-stat-val tabular">
                  {formatIDR(monthSummary.openingBalance)}
                </div>
              </div>
              <div>
                <div className="hero-stat-label">Pemasukan</div>
                <div className="hero-stat-val tabular" style={{ color: "#8EE5BE" }}>
                  +{formatIDR(monthSummary.totalIncome)}
                </div>
              </div>
              <div>
                <div className="hero-stat-label">Pengeluaran</div>
                <div className="hero-stat-val tabular" style={{ color: "#F7A69E" }}>
                  -{formatIDR(monthSummary.totalExpense)}
                </div>
              </div>
            </div>
            <div className="transfer-note">
              <span>Transfer Internal (Dampak Rp0)</span>
              <strong className="tabular">{formatIDR(monthSummary.totalTransfer)}</strong>
            </div>
            <div className="hero-actions">
              <button
                type="button"
                className="btn-lime"
                onClick={() => setScanModalOpen(true)}
              >
                <Camera size={16} />
                Scan Struk
              </button>
              <button
                type="button"
                className="btn-hero-ghost"
                onClick={() => {
                  setEditingTx(null);
                  setTxModalOpen(true);
                }}
              >
                <Plus size={16} />
                Catat Manual
              </button>
            </div>
          </section>

          <div className="section-header">
            <h2 className="section-title">Pembayar Keluarga</h2>
            <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
              Berdasarkan pembayar (paid_by)
            </span>
          </div>
          <div className="card">
            <div className="payer-grid">
              {payerBreakdown.map((p) => (
                <div key={p.userId} className="payer-box">
                  <div className="payer-name">{p.displayName}</div>
                  <div className="payer-line">
                    <span>Keluar</span>
                    <strong className="tabular" style={{ color: "var(--expense)" }}>
                      {formatIDR(p.expenseTotal)}
                    </strong>
                  </div>
                  <div className="payer-line">
                    <span>Masuk</span>
                    <strong className="tabular" style={{ color: "var(--income)" }}>
                      {formatIDR(p.incomeTotal)}
                    </strong>
                  </div>
                  <div className="payer-line">
                    <span>Transaksi</span>
                    <span>{p.count}x</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="section-header">
            <h2 className="section-title">Pengeluaran Terbesar</h2>
            <button
              type="button"
              className="link-btn"
              onClick={() => setActiveTab("recommendations")}
            >
              Rekomendasi AI
            </button>
          </div>
          <div className="card">
            {expenseBreakdown.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                Belum ada pengeluaran pada bulan ini.
              </div>
            ) : (
              expenseBreakdown.slice(0, 5).map((row) => (
                <div key={row.categoryName} style={{ marginBottom: 12 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 13,
                    }}
                  >
                    <strong>{row.categoryName}</strong>
                    <span className="tabular">
                      {formatIDR(row.total)} ({row.share}%)
                    </span>
                  </div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.min(100, row.share)}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="section-header">
            <h2 className="section-title">Transaksi Terbaru</h2>
            <button
              type="button"
              className="link-btn"
              onClick={() => setActiveTab("transactions")}
            >
              Semua ({monthTransactions.length})
            </button>
          </div>
          <div className="card">
            {monthTransactions.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                Belum ada transaksi di bulan ini. Tekan tombol <strong>+</strong> di
                bawah untuk mencatat.
              </div>
            ) : (
              <div className="tx-list">
                {monthTransactions.slice(0, 5).map(renderTransactionRow)}
              </div>
            )}
          </div>
        </>
      )}

      {activeTab === "transactions" && (
        <>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ position: "relative" }}>
              <Search
                size={16}
                color="var(--ink-tertiary)"
                style={{ position: "absolute", left: 12, top: 13 }}
              />
              <input
                className="input"
                style={{ paddingLeft: 36 }}
                placeholder="Cari keterangan, kategori, atau pembayar..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <div className="pill-row" style={{ marginTop: 10 }}>
              {(
                [
                  ["all", "Semua"],
                  ["expense", "Pengeluaran"],
                  ["income", "Pemasukan"],
                  ["transfer", "Transfer"],
                  ["unsynced", "Belum Sync"],
                ] as [TxFilter, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`chip ${txFilter === key ? "active" : ""}`}
                  onClick={() => setTxFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="card">
            {filteredTransactions.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                Tidak ada transaksi yang cocok.
              </div>
            ) : (
              <div className="tx-list">
                {filteredTransactions.map(renderTransactionRow)}
              </div>
            )}
          </div>
        </>
      )}

      {activeTab === "budgets" && (
        <>
          <div className="segmented two" style={{ marginBottom: 12 }}>
            <button
              type="button"
              className={budgetViewMode === "monthly" ? "active" : ""}
              onClick={() => setBudgetViewMode("monthly")}
            >
              Anggaran Bulanan
            </button>
            <button
              type="button"
              className={budgetViewMode === "annual" ? "active" : ""}
              onClick={() => setBudgetViewMode("annual")}
            >
              Rencana Tahunan
            </button>
          </div>

          {budgetViewMode === "monthly" ? (
            <MonthlyBudgetView
              selectedMonth={selectedMonth}
              categories={categories}
              budgets={budgets}
              incomeBreakdown={incomeBreakdown}
              expenseBreakdown={expenseBreakdown}
              totalActualIncome={monthSummary.totalIncome}
              totalActualExpense={monthSummary.totalExpense}
              hasPreviousMonthBudgets={hasPreviousMonthBudgets}
              onEditBudget={(cat, currentPlanned) => {
                setEditingBudgetCat(cat);
                setBudgetAmount(currentPlanned);
              }}
              onAddCategory={handleAddCategory}
              onCopyPreviousMonth={handleCopyPreviousMonthBudgets}
            />
          ) : (
            <AnnualPlanView
              year={selectedYear}
              plans={annualPlans}
              uses={annualUses}
              transactions={transactions}
              categories={categories}
              onYearChange={setSelectedYear}
              onSaveMonthPlan={handleSaveAnnualPlan}
              onSaveUse={handleSaveAnnualUse}
              onDeleteUse={handleDeleteAnnualUse}
            />
          )}
        </>
      )}

      {activeTab === "recommendations" && (
        <RecommendationsTab
          selectedMonth={selectedMonth}
          transactions={transactions}
          categories={categories}
          budgets={budgets}
          annualPlans={annualPlans}
          annualUses={annualUses}
          totalIncome={monthSummary.totalIncome}
          totalExpense={monthSummary.totalExpense}
          currentUserName={currentUserName}
          currentUserEmail={session.user.email ?? ""}
          onGoToBudgets={() => setActiveTab("budgets")}
          onEditBudgetCategory={(cat, currentPlanned) => {
            setEditingBudgetCat(cat);
            setBudgetAmount(currentPlanned);
          }}
          onSignOut={() => supabase.auth.signOut()}
        />
      )}

      {/* Bottom Tab Bar */}
      <nav className="tab-bar">
        <div className="tab-bar-inner">
          <button
            type="button"
            className={`tab-btn ${activeTab === "home" ? "active" : ""}`}
            onClick={() => setActiveTab("home")}
          >
            <Home size={20} />
            <span>Beranda</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "transactions" ? "active" : ""}`}
            onClick={() => setActiveTab("transactions")}
          >
            <List size={20} />
            <span>Transaksi</span>
          </button>
          <button
            type="button"
            className="tab-add-btn"
            aria-label="Catat transaksi baru"
            onClick={() => {
              setEditingTx(null);
              setTxModalOpen(true);
            }}
          >
            <Plus size={24} />
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "budgets" ? "active" : ""}`}
            onClick={() => setActiveTab("budgets")}
          >
            <PieChart size={20} />
            <span>Anggaran</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "recommendations" ? "active" : ""}`}
            onClick={() => setActiveTab("recommendations")}
          >
            <Sparkles size={20} />
            <span>Rekomendasi</span>
          </button>
        </div>
      </nav>

      {/* Transaction Create / Edit Modal */}
      <TransactionModal
        open={txModalOpen}
        categories={categories}
        members={members}
        currentUserId={currentUserId}
        editing={editingTx}
        onClose={() => setTxModalOpen(false)}
        onSave={handleSaveTransaction}
        onDelete={handleDeleteTransaction}
      />

      {/* Receipt Scanner Modal */}
      <ScanReceiptModal
        open={scanModalOpen}
        householdId={household?.id ?? ""}
        categories={categories}
        members={members}
        currentUserId={currentUserId}
        onClose={() => setScanModalOpen(false)}
        onSave={(draft) => handleSaveTransaction(draft, null)}
      />

      {/* Opening Balance Modal */}
      {editingBalance && (
        <div className="modal-backdrop" onClick={() => setEditingBalance(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>
              Saldo Awal {formatMonthLabel(selectedMonth)}
            </h3>
            <CurrencyInput
              value={balanceAmount}
              onChange={setBalanceAmount}
              allowNegative
              showZero
              placeholder="0"
            />
            <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditingBalance(false)}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={handleSaveOpeningBalance}
              >
                Simpan Saldo Awal
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Budget Edit Modal */}
      {editingBudgetCat &&
        (() => {
          const currentSaved =
            budgets.find(
              (b) => b.month === selectedMonth && b.category_id === editingBudgetCat.id
            )?.planned_amount ?? 0;
          const projectedIncome =
            editingBudgetCat.type === "income"
              ? monthBudgetTotals.incomeTotal - currentSaved + budgetAmount
              : monthBudgetTotals.incomeTotal;
          const projectedExpense =
            editingBudgetCat.type === "expense"
              ? monthBudgetTotals.expenseTotal - currentSaved + budgetAmount
              : monthBudgetTotals.expenseTotal;
          const projectedDiff = projectedIncome - projectedExpense;
          const balancingTarget =
            editingBudgetCat.type === "expense"
              ? monthBudgetTotals.incomeTotal -
                (monthBudgetTotals.expenseTotal - currentSaved)
              : monthBudgetTotals.expenseTotal -
                (monthBudgetTotals.incomeTotal - currentSaved);

          return (
            <div className="modal-backdrop" onClick={() => setEditingBudgetCat(null)}>
              <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    marginBottom: 10,
                  }}
                >
                  <h3 style={{ margin: 0 }}>
                    {editingBudgetCat.type === "income"
                      ? "Anggaran Masuk"
                      : "Anggaran Keluar"}{" "}
                    · {editingBudgetCat.name}
                  </h3>
                </div>

                <CurrencyInput
                  value={budgetAmount}
                  onChange={setBudgetAmount}
                  showZero
                  placeholder="0"
                />

                {balancingTarget >= 0 && balancingTarget !== budgetAmount && (
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="chip"
                      onClick={() => setBudgetAmount(balancingTarget)}
                    >
                      Sesuaikan agar Balance ({formatIDR(balancingTarget)})
                    </button>
                  </div>
                )}

                <div
                  className="inspector-box"
                  style={{ marginTop: 12, padding: 11, fontSize: 12 }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 4,
                    }}
                  >
                    <span>Total Masuk:</span>
                    <strong className="tabular" style={{ color: "var(--income)" }}>
                      +{formatIDR(projectedIncome)}
                    </strong>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 4,
                    }}
                  >
                    <span>Total Keluar:</span>
                    <strong className="tabular" style={{ color: "var(--expense)" }}>
                      -{formatIDR(projectedExpense)}
                    </strong>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      paddingTop: 6,
                      borderTop: "1px solid var(--border)",
                    }}
                  >
                    <span>Selisih Balance:</span>
                    <strong
                      className="tabular"
                      style={{
                        color:
                          projectedDiff === 0
                            ? "var(--income)"
                            : projectedDiff < 0
                            ? "var(--expense)"
                            : "var(--warn)",
                      }}
                    >
                      {projectedDiff === 0
                        ? "Balance (Rp0)"
                        : projectedDiff > 0
                        ? `Sisa +${formatIDR(projectedDiff)}`
                        : `Defisit -${formatIDR(Math.abs(projectedDiff))}`}
                    </strong>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setEditingBudgetCat(null)}
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={handleSaveBudget}
                  >
                    Simpan Anggaran
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
}
