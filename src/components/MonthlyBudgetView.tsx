import { useMemo, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Copy, Scale } from "lucide-react";
import type { CategoryType, Budget, Category } from "../domain";
import { formatIDR } from "../money";
import { formatMonthLabel, type CategorySummaryRow } from "../lib/finance";

interface MonthlyBudgetViewProps {
  selectedMonth: string;
  categories: Category[];
  budgets: Budget[];
  incomeBreakdown: CategorySummaryRow[];
  expenseBreakdown: CategorySummaryRow[];
  totalActualIncome: number;
  totalActualExpense: number;
  hasPreviousMonthBudgets: boolean;
  onEditBudget: (category: Category, currentPlanned: number) => void;
  onAddCategory: (name: string, type: CategoryType) => Promise<void>;
  onCopyPreviousMonth: () => Promise<void>;
}

type BudgetSectionFilter = "all" | "income" | "expense";

export function MonthlyBudgetView({
  selectedMonth,
  categories,
  budgets,
  incomeBreakdown,
  expenseBreakdown,
  totalActualIncome,
  totalActualExpense,
  hasPreviousMonthBudgets,
  onEditBudget,
  onAddCategory,
  onCopyPreviousMonth,
}: MonthlyBudgetViewProps) {
  const [sectionFilter, setSectionFilter] = useState<BudgetSectionFilter>("all");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryType, setNewCategoryType] = useState<CategoryType>("expense");
  const [copying, setCopying] = useState(false);

  const monthBudgetMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of budgets) {
      if (b.month === selectedMonth) {
        map.set(b.category_id, b.planned_amount);
      }
    }
    return map;
  }, [budgets, selectedMonth]);

  const incomeCategories = useMemo(
    () => categories.filter((c) => c.type === "income" && c.is_active),
    [categories]
  );
  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === "expense" && c.is_active),
    [categories]
  );

  const plannedIncomeTotal = useMemo(
    () =>
      incomeCategories.reduce(
        (sum, c) => sum + (monthBudgetMap.get(c.id) ?? 0),
        0
      ),
    [incomeCategories, monthBudgetMap]
  );

  const plannedExpenseTotal = useMemo(
    () =>
      expenseCategories.reduce(
        (sum, c) => sum + (monthBudgetMap.get(c.id) ?? 0),
        0
      ),
    [expenseCategories, monthBudgetMap]
  );

  const balanceDiff = plannedIncomeTotal - plannedExpenseTotal;
  const allocationPct =
    plannedIncomeTotal > 0
      ? Math.round((plannedExpenseTotal / plannedIncomeTotal) * 100)
      : plannedExpenseTotal > 0
      ? 100
      : 0;

  const isBalanced =
    (plannedIncomeTotal > 0 || plannedExpenseTotal > 0) && balanceDiff === 0;
  const isDeficit = balanceDiff < 0;

  async function handleCopyPrev() {
    setCopying(true);
    try {
      await onCopyPreviousMonth();
    } finally {
      setCopying(false);
    }
  }

  async function handleCreateCategory() {
    if (!newCategoryName.trim()) return;
    await onAddCategory(newCategoryName.trim(), newCategoryType);
    setNewCategoryName("");
  }

  function renderCategoryList(
    title: string,
    cats: Category[],
    breakdown: CategorySummaryRow[],
    kind: CategoryType
  ) {
    const subtotal = kind === "income" ? plannedIncomeTotal : plannedExpenseTotal;
    return (
      <div className="card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 10,
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {kind === "income" ? (
              <ArrowDownLeft size={16} color="var(--income)" />
            ) : (
              <ArrowUpRight size={16} color="var(--expense)" />
            )}
            <h2 className="section-title">{title}</h2>
          </div>
          <strong
            className="tabular"
            style={{
              fontSize: 13,
              color: kind === "income" ? "var(--income)" : "var(--expense)",
            }}
          >
            {formatIDR(subtotal)}
          </strong>
        </div>

        {cats.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
            Belum ada kategori {kind === "income" ? "pemasukan" : "pengeluaran"}.
          </div>
        ) : (
          cats.map((cat) => {
            const planned = monthBudgetMap.get(cat.id) ?? 0;
            const actual = breakdown.find((r) => r.categoryId === cat.id)?.total ?? 0;
            const pct = planned > 0 ? Math.round((actual / planned) * 100) : 0;
            const barClass =
              kind === "income"
                ? ""
                : pct > 100
                ? "over"
                : pct >= 80
                ? "warn"
                : "";

            return (
              <div
                key={cat.id}
                style={{
                  padding: "10px 0",
                  borderBottom: "1px solid var(--border)",
                  cursor: "pointer",
                }}
                onClick={() => onEditBudget(cat, planned)}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 13,
                    gap: 8,
                  }}
                >
                  <strong>{cat.name}</strong>
                  <span className="tabular">
                    {formatIDR(actual)} /{" "}
                    {planned > 0 ? formatIDR(planned) : "Belum diatur"}
                  </span>
                </div>
                {planned > 0 && (
                  <div className="progress-track">
                    <div
                      className={`progress-fill ${barClass}`}
                      style={{
                        width: `${Math.min(100, pct)}%`,
                        background: kind === "income" ? "var(--income)" : undefined,
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    );
  }

  return (
    <>
      {/* Live Balance Comparison Card */}
      <div className="card budget-balance-card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <Scale size={16} color="var(--accent)" />
            <div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>
                Perbandingan Anggaran Terkini
              </div>
              <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                {formatMonthLabel(selectedMonth)}
              </div>
            </div>
          </div>
          {plannedIncomeTotal === 0 && plannedExpenseTotal === 0 ? (
            <span className="badge payer">Belum Disusun</span>
          ) : isBalanced ? (
            <span className="badge sync-ok">Balance (Rp0)</span>
          ) : isDeficit ? (
            <span className="badge sync-failed">
              Defisit {formatIDR(Math.abs(balanceDiff))}
            </span>
          ) : (
            <span className="badge sync-pending">
              Sisa {formatIDR(balanceDiff)}
            </span>
          )}
        </div>

        <div className="payer-grid">
          <div className="payer-box">
            <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
              Anggaran Masuk
            </div>
            <div
              className="tabular"
              style={{ fontSize: 15, fontWeight: 700, color: "var(--income)", marginTop: 2 }}
            >
              +{formatIDR(plannedIncomeTotal)}
            </div>
            <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 3 }} className="tabular">
              Aktual: {formatIDR(totalActualIncome)}
            </div>
          </div>

          <div className="payer-box">
            <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
              Anggaran Keluar
            </div>
            <div
              className="tabular"
              style={{ fontSize: 15, fontWeight: 700, color: "var(--expense)", marginTop: 2 }}
            >
              -{formatIDR(plannedExpenseTotal)}
            </div>
            <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 3 }} className="tabular">
              Aktual: {formatIDR(totalActualExpense)}
            </div>
          </div>
        </div>

        <div style={{ marginTop: 12 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: 12,
              color: "var(--ink-secondary)",
            }}
          >
            <span>Porsi Terencana (Keluar / Masuk)</span>
            <strong className="tabular">{allocationPct}%</strong>
          </div>
          <div className="progress-track">
            <div
              className={`progress-fill ${
                isDeficit ? "over" : balanceDiff > 0 ? "warn" : ""
              }`}
              style={{ width: `${Math.min(100, allocationPct)}%` }}
            />
          </div>
          <div style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 6 }}>
            {isBalanced
              ? "Anggaran masuk dan keluar sudah seimbang (Rp0)."
              : isDeficit
              ? `Pengeluaran rencana melebihi pemasukan rencana sebesar ${formatIDR(
                  Math.abs(balanceDiff)
                )}. Kurangi pos keluar atau tambah rencana masuk.`
              : balanceDiff > 0
              ? `Masih ada ${formatIDR(
                  balanceDiff
                )} yang belum dialokasikan (bisa ditambah ke pos Savings atau pos lain agar balance).`
              : "Atur target pemasukan dan pengeluaran di bawah untuk menyusun anggaran seimbang."}
          </div>
        </div>

        {hasPreviousMonthBudgets && (
          <div style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn-secondary"
              disabled={copying}
              onClick={handleCopyPrev}
              style={{
                width: "100%",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              <Copy size={14} />
              {copying ? "Menyalin..." : "Salin Anggaran dari Bulan Lalu"}
            </button>
          </div>
        )}
      </div>

      {/* Section Filter */}
      <div className="pill-row" style={{ marginBottom: 12 }}>
        {(
          [
            ["all", "Semua (Masuk & Keluar)"],
            ["income", "Anggaran Masuk"],
            ["expense", "Anggaran Keluar"],
          ] as [BudgetSectionFilter, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`chip ${sectionFilter === key ? "active" : ""}`}
            onClick={() => setSectionFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {(sectionFilter === "all" || sectionFilter === "income") &&
        renderCategoryList(
          "Anggaran Masuk (Pemasukan)",
          incomeCategories,
          incomeBreakdown,
          "income"
        )}

      {(sectionFilter === "all" || sectionFilter === "expense") &&
        renderCategoryList(
          "Anggaran Keluar (Pengeluaran & Savings)",
          expenseCategories,
          expenseBreakdown,
          "expense"
        )}

      {/* Add Category */}
      <div className="card">
        <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginBottom: 8 }}>
          Tambah Kategori Anggaran Baru
        </div>
        <div className="segmented two" style={{ marginBottom: 8 }}>
          <button
            type="button"
            className={newCategoryType === "expense" ? "active" : ""}
            onClick={() => setNewCategoryType("expense")}
          >
            Pengeluaran
          </button>
          <button
            type="button"
            className={newCategoryType === "income" ? "active" : ""}
            onClick={() => setNewCategoryType("income")}
          >
            Pemasukan
          </button>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            className="input"
            placeholder="Nama kategori..."
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
          />
          <button
            type="button"
            className="btn-secondary"
            onClick={handleCreateCategory}
          >
            Tambah
          </button>
        </div>
      </div>
    </>
  );
}
