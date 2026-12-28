import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Copy,
  Download,
  Home,
  List,
  LogOut,
  PieChart,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import type {
  Budget,
  Category,
  Household,
  HouseholdMember,
  MonthlyBalance,
  SyncConflict,
  Transaction,
  TransactionDraft,
  TransactionType,
} from "./domain";
import { formatIDR } from "./money";
import { AuthScreen } from "./components/AuthScreen";
import { TransactionModal } from "./components/TransactionModal";
import { db } from "./lib/db";
import {
  exportHouseholdWorkbook,
  parseExcelTransactionsPreview,
  type ImportedRowPreview,
} from "./lib/excel";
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
  saveBudgetLocal,
  saveMonthlyBalanceLocal,
  saveTransactionLocal,
  seedDecember2026Defaults,
  softDeleteTransactionLocal,
} from "./lib/sync";

type TabId = "home" | "transactions" | "budgets" | "reports";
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
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [queueCount, setQueueCount] = useState(0);

  const [activeTab, setActiveTab] = useState<TabId>("home");
  const [selectedMonth, setSelectedMonth] = useState(DEFAULT_DEC_2026_MONTH);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [syncing, setSyncing] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [txModalOpen, setTxModalOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);

  const [txFilter, setTxFilter] = useState<TxFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [editingBalance, setEditingBalance] = useState(false);
  const [balanceInput, setBalanceInput] = useState("");

  const [editingBudgetCat, setEditingBudgetCat] = useState<Category | null>(null);
  const [budgetInput, setBudgetInput] = useState("");

  const [newCategoryName, setNewCategoryName] = useState("");
  const [importRows, setImportRows] = useState<ImportedRowPreview[] | null>(null);
  const [importPayerId, setImportPayerId] = useState<string>("");
  const [importing, setImporting] = useState(false);

  const reloadLocal = useCallback(async (householdId: string) => {
    const [cats, buds, bals, txs, confs, pendingQueue] = await Promise.all([
      db.categories.where("household_id").equals(householdId).sortBy("sort_order"),
      db.budgets.where("household_id").equals(householdId).toArray(),
      db.monthlyBalances.where("household_id").equals(householdId).toArray(),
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

  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === "expense" && c.is_active),
    [categories]
  );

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
    const val = Math.round(Number(balanceInput.replace(/[^\d-]/g, "")) || 0);
    const existing = monthlyBalances.find((b) => b.month === selectedMonth);
    await saveMonthlyBalanceLocal(household.id, selectedMonth, val, existing);
    setEditingBalance(false);
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  async function handleSaveBudget() {
    if (!household || !editingBudgetCat) return;
    const val = Math.max(0, Math.round(Number(budgetInput.replace(/[^\d]/g, "")) || 0));
    const existing = budgets.find(
      (b) => b.month === selectedMonth && b.category_id === editingBudgetCat.id
    );
    await saveBudgetLocal(
      household.id,
      editingBudgetCat.id,
      selectedMonth,
      val,
      existing
    );
    setEditingBudgetCat(null);
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  async function handleAddCategory() {
    if (!household || !newCategoryName.trim()) return;
    await createCategoryLocal(
      household.id,
      newCategoryName.trim(),
      "expense",
      expenseCategories.length + 1
    );
    setNewCategoryName("");
    await reloadLocal(household.id);
    if (navigator.onLine) await syncNow(household.id);
  }

  async function handleExcelFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const rows = await parseExcelTransactionsPreview(file);
    setImportPayerId(currentUserId);
    setImportRows(rows);
    e.target.value = "";
  }

  async function handleConfirmImport() {
    if (!household || !importRows || importRows.length === 0) return;
    setImporting(true);
    try {
      const catByName = new Map(
        categories.map((c) => [`${c.type}:${c.name.toLowerCase()}`, c.id])
      );
      for (const row of importRows) {
        const matchedMember = members.find((m) =>
          row.payerHint.toLowerCase().includes(m.display_name.toLowerCase())
        );
        const payerId = matchedMember?.user_id ?? (importPayerId || currentUserId);
        const catId =
          row.type === "transfer"
            ? null
            : catByName.get(`${row.type}:${row.categoryName.toLowerCase()}`) ??
              categories.find((c) => c.type === row.type && c.name === "Lainnya")?.id ??
              categories.find((c) => c.type === row.type)?.id ??
              null;

        await saveTransactionLocal(household.id, currentUserId, {
          type: row.type,
          amount: row.amount,
          transaction_date: row.transaction_date,
          category_id: catId,
          description: row.description,
          paid_by: payerId,
        });
      }
      setImportRows(null);
      await reloadLocal(household.id);
      if (navigator.onLine) await syncNow(household.id);
      setStatusBanner(`${importRows.length} transaksi draft berhasil diimpor.`);
    } finally {
      setImporting(false);
    }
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
          <h1>RUMAHKU</h1>
          <span className="brand-subtitle">
            {household?.name ?? "Keluarga"} · {currentUserName}
          </span>
        </div>
        {renderSyncPill()}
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
                  setBalanceInput(String(monthSummary.openingBalance));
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
              onClick={() => setActiveTab("reports")}
            >
              Lihat Laporan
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
          <div className="card">
            <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
              Tambah Kategori Pengeluaran Baru
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <input
                className="input"
                placeholder="Nama kategori..."
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
              />
              <button
                type="button"
                className="btn-secondary"
                onClick={handleAddCategory}
              >
                Tambah
              </button>
            </div>
          </div>

          <div className="card">
            <h2 className="section-title" style={{ marginBottom: 12 }}>
              Anggaran Bulanan ({formatMonthLabel(selectedMonth)})
            </h2>
            {expenseCategories.map((cat) => {
              const budgetRow = budgets.find(
                (b) => b.month === selectedMonth && b.category_id === cat.id
              );
              const planned = budgetRow?.planned_amount ?? 0;
              const actual =
                expenseBreakdown.find((r) => r.categoryId === cat.id)?.total ?? 0;
              const pct = planned > 0 ? Math.round((actual / planned) * 100) : 0;
              const barClass =
                pct > 100 ? "over" : pct >= 80 ? "warn" : "";

              return (
                <div
                  key={cat.id}
                  style={{
                    padding: "10px 0",
                    borderBottom: "1px solid var(--border)",
                    cursor: "pointer",
                  }}
                  onClick={() => {
                    setEditingBudgetCat(cat);
                    setBudgetInput(String(planned));
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 13,
                    }}
                  >
                    <strong>{cat.name}</strong>
                    <span className="tabular">
                      {formatIDR(actual)} / {planned > 0 ? formatIDR(planned) : "Belum diatur"}
                    </span>
                  </div>
                  {planned > 0 && (
                    <div className="progress-track">
                      <div
                        className={`progress-fill ${barClass}`}
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {activeTab === "reports" && (
        <>
          <div className="card">
            <h2 className="section-title" style={{ marginBottom: 10 }}>
              Ekspor &amp; Impor Excel
            </h2>
            <p style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 0 }}>
              Ekspor data bulan {formatMonthLabel(selectedMonth)} ke file{" "}
              <code>.xlsx</code> atau impor draft transaksi dari Excel.
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn-primary"
                style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
                onClick={() =>
                  exportHouseholdWorkbook(
                    selectedMonth,
                    household?.name ?? "RUMAHKU",
                    transactions,
                    categories,
                    budgets,
                    monthlyBalances,
                    members
                  )
                }
              >
                <Download size={16} />
                Ekspor Excel (.xlsx)
              </button>
              <label
                className="btn-secondary"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  cursor: "pointer",
                }}
              >
                <Upload size={16} />
                Impor Excel
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  hidden
                  onChange={handleExcelFileSelect}
                />
              </label>
            </div>
          </div>

          <div className="card">
            <h2 className="section-title" style={{ marginBottom: 10 }}>
              Ringkasan Pemasukan
            </h2>
            {incomeBreakdown.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                Belum ada pemasukan di bulan ini.
              </div>
            ) : (
              incomeBreakdown.map((row) => (
                <div
                  key={row.categoryName}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    padding: "7px 0",
                    borderBottom: "1px solid var(--border)",
                    fontSize: 13,
                  }}
                >
                  <span>
                    {row.categoryName} ({row.count}x)
                  </span>
                  <strong className="tabular" style={{ color: "var(--income)" }}>
                    +{formatIDR(row.total)}
                  </strong>
                </div>
              ))
            )}
          </div>

          <div className="card">
            <h2 className="section-title" style={{ marginBottom: 10 }}>
              Ringkasan Pengeluaran
            </h2>
            {expenseBreakdown.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                Belum ada pengeluaran di bulan ini.
              </div>
            ) : (
              expenseBreakdown.map((row) => (
                <div
                  key={row.categoryName}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    padding: "7px 0",
                    borderBottom: "1px solid var(--border)",
                    fontSize: 13,
                  }}
                >
                  <span>
                    {row.categoryName} ({row.count}x)
                  </span>
                  <strong className="tabular" style={{ color: "var(--expense)" }}>
                    -{formatIDR(row.total)}
                  </strong>
                </div>
              ))
            )}
          </div>

          <div className="card">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <div>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{currentUserName}</div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                  {session.user.email}
                </div>
              </div>
              <button
                type="button"
                className="btn-danger"
                onClick={() => supabase.auth.signOut()}
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              >
                <LogOut size={15} />
                Keluar
              </button>
            </div>
          </div>
        </>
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
            className={`tab-btn ${activeTab === "reports" ? "active" : ""}`}
            onClick={() => setActiveTab("reports")}
          >
            <BarChart3 size={20} />
            <span>Laporan</span>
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

      {/* Opening Balance Modal */}
      {editingBalance && (
        <div className="modal-backdrop" onClick={() => setEditingBalance(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>
              Saldo Awal {formatMonthLabel(selectedMonth)}
            </h3>
            <input
              className="input tabular"
              inputMode="numeric"
              value={balanceInput}
              onChange={(e) => setBalanceInput(e.target.value.replace(/[^\d-]/g, ""))}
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
      {editingBudgetCat && (
        <div className="modal-backdrop" onClick={() => setEditingBudgetCat(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Anggaran {editingBudgetCat.name}</h3>
            <input
              className="input tabular"
              inputMode="numeric"
              value={budgetInput}
              onChange={(e) => setBudgetInput(e.target.value.replace(/[^\d]/g, ""))}
            />
            <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditingBudgetCat(null)}
              >
                Batal
              </button>
              <button type="button" className="btn-primary" onClick={handleSaveBudget}>
                Simpan Anggaran
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Excel Import Preview Modal */}
      {importRows && (
        <div className="modal-backdrop" onClick={() => setImportRows(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Pratinjau Impor Excel ({importRows.length} baris)</h3>
            <div className="alert warn" style={{ fontSize: 12 }}>
              Baris berisi <code>saving</code>, <code>tf bila</code>, atau{" "}
              <code>tf candra</code> otomatis ditandai sebagai{" "}
              <strong>Transfer Internal</strong> agar tidak menggandakan saldo. Anda
              bisa mengganti jenisnya sebelum impor.
            </div>
            <div className="field">
              <label>Pembayar default (jika kolom pembayar kosong)</label>
              <select
                className="input"
                value={importPayerId}
                onChange={(e) => setImportPayerId(e.target.value)}
              >
                {members.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.display_name}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ maxHeight: 240, overflowY: "auto", marginTop: 12 }}>
              {importRows.slice(0, 40).map((r, i) => (
                <div
                  key={`${r.rowIndex}-${i}`}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 0",
                    borderBottom: "1px solid var(--border)",
                    fontSize: 12,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong>{r.categoryName}</strong> · {r.description}
                    <div style={{ color: "var(--ink-tertiary)" }}>
                      {r.transaction_date} · {formatIDR(r.amount)}
                    </div>
                  </div>
                  <select
                    className="chip"
                    value={r.type}
                    onChange={(e) => {
                      const next = [...importRows];
                      next[i] = { ...r, type: e.target.value as TransactionType };
                      setImportRows(next);
                    }}
                  >
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                    <option value="transfer">Transfer</option>
                  </select>
                </div>
              ))}
              {importRows.length > 40 && (
                <div style={{ fontSize: 11, color: "var(--ink-tertiary)", paddingTop: 6 }}>
                  +{importRows.length - 40} baris lainnya akan ikut diimpor.
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setImportRows(null)}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={importing}
                onClick={handleConfirmImport}
              >
                {importing ? "Mengimpor..." : `Impor ${importRows.length} Transaksi`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
