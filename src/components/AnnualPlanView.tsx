import { useMemo, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, PiggyBank } from "lucide-react";
import type { AnnualSavingPlan, Category, Transaction } from "../domain";
import { formatIDR } from "../money";
import {
  computeAnnualSavingSummary,
  type AnnualMonthRow,
} from "../lib/annualPlan";

interface AnnualPlanViewProps {
  year: number;
  plans: AnnualSavingPlan[];
  transactions: Transaction[];
  categories: Category[];
  onYearChange: (year: number) => void;
  onSaveMonthPlan: (
    year: number,
    month: number,
    plannedSave: number,
    plannedUse: number,
    note: string,
    existing?: AnnualSavingPlan
  ) => Promise<void>;
}

export function AnnualPlanView({
  year,
  plans,
  transactions,
  categories,
  onYearChange,
  onSaveMonthPlan,
}: AnnualPlanViewProps) {
  const summary = useMemo(
    () => computeAnnualSavingSummary(year, plans, transactions, categories),
    [year, plans, transactions, categories]
  );

  const [editingOpening, setEditingOpening] = useState(false);
  const [openingInput, setOpeningInput] = useState("");

  const [editingRow, setEditingRow] = useState<AnnualMonthRow | null>(null);
  const [saveInput, setSaveInput] = useState("");
  const [useInput, setUseInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [saving, setSaving] = useState(false);

  const maxChartBalance = useMemo(() => {
    const peak = summary.months.reduce(
      (m, row) => Math.max(m, Math.abs(row.plannedCumulativeBalance), row.plannedSave, row.plannedUse),
      Math.max(summary.openingSavingsBalance, 1_000_000)
    );
    return peak;
  }, [summary]);

  function openEditMonth(row: AnnualMonthRow) {
    setEditingRow(row);
    setSaveInput(String(row.plannedSave));
    setUseInput(String(row.plannedUse));
    setNoteInput(row.note);
  }

  async function handleSaveOpening() {
    setSaving(true);
    try {
      const val = Math.max(0, Math.round(Number(openingInput.replace(/[^\d]/g, "")) || 0));
      await onSaveMonthPlan(
        year,
        0,
        val,
        0,
        "Saldo awal tabungan",
        summary.openingPlanRecord
      );
      setEditingOpening(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveMonth() {
    if (!editingRow) return;
    setSaving(true);
    try {
      const saveVal = Math.max(0, Math.round(Number(saveInput.replace(/[^\d]/g, "")) || 0));
      const useVal = Math.max(0, Math.round(Number(useInput.replace(/[^\d]/g, "")) || 0));
      await onSaveMonthPlan(
        year,
        editingRow.month,
        saveVal,
        useVal,
        noteInput,
        editingRow.planRecord
      );
      setEditingRow(null);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="month-nav" style={{ marginBottom: 12 }}>
        <button type="button" onClick={() => onYearChange(year - 1)} aria-label="Tahun lalu">
          <ChevronLeft size={18} />
        </button>
        <span>Rencana Tabungan {year}</span>
        <button type="button" onClick={() => onYearChange(year + 1)} aria-label="Tahun depan">
          <ChevronRight size={18} />
        </button>
      </div>

      {/* Summary Card */}
      <div className="card hero-card">
        <div className="hero-label">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <PiggyBank size={15} />
            Proyeksi Tabungan Akhir {year}
          </span>
          <button
            type="button"
            onClick={() => {
              setOpeningInput(String(summary.openingSavingsBalance));
              setEditingOpening(true);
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
            Saldo Awal Tabungan
          </button>
        </div>
        <div className="hero-balance tabular">
          {formatIDR(summary.projectedYearEndBalance)}
        </div>
        <div className="hero-grid">
          <div>
            <div className="hero-stat-label">Saldo Awal</div>
            <div className="hero-stat-val tabular">
              {formatIDR(summary.openingSavingsBalance)}
            </div>
          </div>
          <div>
            <div className="hero-stat-label">Rencana Nabung</div>
            <div className="hero-stat-val tabular" style={{ color: "#8EE5BE" }}>
              +{formatIDR(summary.totalPlannedSave)}
            </div>
            <div style={{ fontSize: 10, opacity: 0.72 }} className="tabular">
              Aktual: {formatIDR(summary.totalActualSave)}
            </div>
          </div>
          <div>
            <div className="hero-stat-label">Rencana Pakai</div>
            <div className="hero-stat-val tabular" style={{ color: "#F7A69E" }}>
              -{formatIDR(summary.totalPlannedUse)}
            </div>
            <div style={{ fontSize: 10, opacity: 0.72 }} className="tabular">
              Aktual: {formatIDR(summary.totalActualUse)}
            </div>
          </div>
        </div>
      </div>

      {/* Critical Shortfall Guidance */}
      {summary.shortfalls.length > 0 && (
        <div className="alert error">
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>Tabungan Tidak Cukup di Bulan {summary.shortfalls[0].monthLabel}</strong>
              <div style={{ marginTop: 3 }}>
                Rencana pemakaian di bulan{" "}
                <strong>{summary.shortfalls[0].monthLabel}</strong> membuat saldo tabungan
                minus{" "}
                <strong className="tabular">
                  {formatIDR(summary.shortfalls[0].deficit)}
                </strong>
                . Anda perlu menambah tabungan sekitar{" "}
                <strong className="tabular">
                  {formatIDR(summary.shortfalls[0].extraPerMonthNeeded)}/bulan
                </strong>{" "}
                sebelum {summary.shortfalls[0].monthLabel}.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 12-Month Cumulative Trajectory Chart */}
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
          <div>
            <h2 className="section-title">Peta Kumpul &amp; Pakai {year}</h2>
            <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
              Ketuk bulan pada grafik untuk mengatur target nabung &amp; pakai
            </div>
          </div>
        </div>

        <div className="annual-bars">
          {summary.months.map((row) => {
            const heightPct = Math.max(
              6,
              Math.min(100, Math.round((Math.abs(row.plannedCumulativeBalance) / maxChartBalance) * 100))
            );
            const isDeficit = row.plannedCumulativeBalance < 0;
            const hasUse = row.plannedUse > 0;
            return (
              <button
                key={row.month}
                type="button"
                className="annual-bar-col"
                onClick={() => openEditMonth(row)}
                title={`${row.label}: Saldo ${formatIDR(row.plannedCumulativeBalance)}`}
              >
                <div className="annual-bar-track">
                  <div
                    className={`annual-bar-fill ${
                      isDeficit ? "deficit" : hasUse ? "has-use" : ""
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                </div>
                <span className="annual-bar-label">{row.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 12-Month Editable List */}
      <div className="card">
        <h2 className="section-title" style={{ marginBottom: 8 }}>
          Rincian Per Bulan ({year})
        </h2>
        <div className="alert info" style={{ fontSize: 12 }}>
          Setoran ke kategori <strong>Savings (Pengeluaran)</strong> otomatis dihitung sebagai{" "}
          <em>Aktual Nabung</em>, sedangkan pencairan kategori{" "}
          <strong>Saving (Pemasukan)</strong> otomatis dihitung sebagai <em>Aktual Pakai</em>.
        </div>

        {summary.months.map((row) => (
          <div
            key={row.month}
            className="tx-row"
            onClick={() => openEditMonth(row)}
          >
            <div className="tx-main">
              <div className="tx-top">
                <span className="tx-cat">{row.label}</span>
                {row.plannedCumulativeBalance < 0 && (
                  <span className="badge sync-failed">Kurang</span>
                )}
                {row.plannedUse > 0 && row.plannedCumulativeBalance >= 0 && (
                  <span className="badge sync-pending">Ada Rencana Pakai</span>
                )}
              </div>
              {row.note && <div className="tx-desc">{row.note}</div>}
              <div className="tx-meta tabular">
                <span>
                  Target Nabung: <strong>{formatIDR(row.plannedSave)}</strong>
                </span>
                <span>·</span>
                <span>
                  Rencana Pakai: <strong>{formatIDR(row.plannedUse)}</strong>
                </span>
              </div>
              {(row.actualSave > 0 || row.actualUse > 0) && (
                <div className="tx-meta tabular" style={{ color: "var(--accent)" }}>
                  <span>Aktual Nabung: {formatIDR(row.actualSave)}</span>
                  <span>·</span>
                  <span>Aktual Pakai: {formatIDR(row.actualUse)}</span>
                </div>
              )}
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 10, color: "var(--ink-tertiary)" }}>Proyeksi Saldo</div>
              <div
                className="tabular"
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  color:
                    row.plannedCumulativeBalance < 0 ? "var(--expense)" : "var(--income)",
                }}
              >
                {formatIDR(row.plannedCumulativeBalance)}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Edit Opening Savings Balance */}
      {editingOpening && (
        <div className="modal-backdrop" onClick={() => setEditingOpening(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Saldo Awal Tabungan Tahun {year}</h3>
            <p style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 0 }}>
              Total tabungan yang sudah terkumpul sebelum Januari {year}.
            </p>
            <input
              className="input tabular"
              inputMode="numeric"
              value={openingInput}
              onChange={(e) => setOpeningInput(e.target.value.replace(/[^\d]/g, ""))}
            />
            <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditingOpening(false)}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={saving}
                onClick={handleSaveOpening}
              >
                {saving ? "Menyimpan..." : "Simpan"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Month Plan */}
      {editingRow && (
        <div className="modal-backdrop" onClick={() => setEditingRow(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>
              Rencana {editingRow.label} {year}
            </h3>
            <div className="field">
              <label>Target Nabung (Masuk ke Pos Savings)</label>
              <input
                className="input tabular"
                inputMode="numeric"
                value={saveInput}
                onChange={(e) => setSaveInput(e.target.value.replace(/[^\d]/g, ""))}
              />
            </div>
            <div className="field">
              <label>Rencana Pakai (Pencairan Pos Saving)</label>
              <input
                className="input tabular"
                inputMode="numeric"
                value={useInput}
                onChange={(e) => setUseInput(e.target.value.replace(/[^\d]/g, ""))}
              />
            </div>
            <div className="field">
              <label>Catatan Rencana (Opsional)</label>
              <input
                className="input"
                type="text"
                placeholder="Contoh: Pajak tahunan / Dana liburan / Masuk sekolah"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
              />
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditingRow(null)}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={saving}
                onClick={handleSaveMonth}
              >
                {saving ? "Menyimpan..." : "Simpan Rencana"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
