import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  PiggyBank,
  Plus,
  Trash2,
} from "lucide-react";
import type {
  AnnualSavingPlan,
  AnnualSavingUse,
  Category,
  Transaction,
} from "../domain";
import { formatIDR } from "../money";
import {
  computeAnnualSavingSummary,
  DEFAULT_MONTHLY_SAVING_TARGET,
  type AnnualMonthRow,
} from "../lib/annualPlan";
import { formatShortDate } from "../lib/finance";
import { CurrencyInput } from "./CurrencyInput";

interface AnnualPlanViewProps {
  year: number;
  plans: AnnualSavingPlan[];
  uses: AnnualSavingUse[];
  transactions: Transaction[];
  categories: Category[];
  onYearChange: (year: number) => void;
  onSaveMonthPlan: (
    year: number,
    month: number,
    plannedSave: number,
    note: string,
    existing?: AnnualSavingPlan
  ) => Promise<void>;
  onSaveUse: (
    title: string,
    targetDate: string,
    amount: number,
    notes: string,
    existing?: AnnualSavingUse | null
  ) => Promise<void>;
  onDeleteUse: (item: AnnualSavingUse) => Promise<void>;
}

export function AnnualPlanView({
  year,
  plans,
  uses,
  transactions,
  categories,
  onYearChange,
  onSaveMonthPlan,
  onSaveUse,
  onDeleteUse,
}: AnnualPlanViewProps) {
  const summary = useMemo(
    () => computeAnnualSavingSummary(year, plans, uses, transactions, categories),
    [year, plans, uses, transactions, categories]
  );

  const [editingOpening, setEditingOpening] = useState(false);
  const [openingAmount, setOpeningAmount] = useState(0);

  const [editingRow, setEditingRow] = useState<AnnualMonthRow | null>(null);
  const [saveAmount, setSaveAmount] = useState(DEFAULT_MONTHLY_SAVING_TARGET);
  const [noteInput, setNoteInput] = useState("");

  const [useModalOpen, setUseModalOpen] = useState(false);
  const [editingUse, setEditingUse] = useState<AnnualSavingUse | null>(null);
  const [useTitle, setUseTitle] = useState("");
  const [useDate, setUseDate] = useState(`${year}-01-15`);
  const [useAmount, setUseAmount] = useState(0);
  const [useNotes, setUseNotes] = useState("");

  const [saving, setSaving] = useState(false);

  const maxChartBalance = useMemo(() => {
    return summary.months.reduce(
      (m, row) =>
        Math.max(
          m,
          Math.abs(row.plannedCumulativeBalance),
          row.plannedSave,
          row.plannedUse
        ),
      Math.max(summary.openingSavingsBalance, DEFAULT_MONTHLY_SAVING_TARGET)
    );
  }, [summary]);

  function openEditMonth(row: AnnualMonthRow) {
    setEditingRow(row);
    setSaveAmount(row.plannedSave);
    setNoteInput(row.note);
  }

  function openAddUse(defaultMonth?: number) {
    const mStr = String(defaultMonth ?? new Date().getMonth() + 1).padStart(2, "0");
    setEditingUse(null);
    setUseTitle("");
    setUseDate(`${year}-${mStr}-15`);
    setUseAmount(0);
    setUseNotes("");
    setUseModalOpen(true);
  }

  function openEditUse(item: AnnualSavingUse) {
    setEditingUse(item);
    setUseTitle(item.title);
    setUseDate(item.target_date);
    setUseAmount(item.amount);
    setUseNotes(item.notes);
    setUseModalOpen(true);
  }

  async function handleSaveOpening() {
    setSaving(true);
    try {
      await onSaveMonthPlan(
        year,
        0,
        openingAmount,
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
      await onSaveMonthPlan(
        year,
        editingRow.month,
        saveAmount,
        noteInput,
        editingRow.planRecord
      );
      setEditingRow(null);
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveUse(e: React.FormEvent) {
    e.preventDefault();
    if (!useTitle.trim() || useAmount <= 0) return;
    setSaving(true);
    try {
      await onSaveUse(useTitle, useDate, useAmount, useNotes, editingUse);
      setUseModalOpen(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteUseClick() {
    if (!editingUse) return;
    setSaving(true);
    try {
      await onDeleteUse(editingUse);
      setUseModalOpen(false);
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
              setOpeningAmount(summary.openingSavingsBalance);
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
            <div className="hero-stat-label">Target Nabung</div>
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
              <strong>Tabungan Kurang di Bulan {summary.shortfalls[0].monthLabel}</strong>
              <div style={{ marginTop: 3 }}>
                Keperluan di bulan <strong>{summary.shortfalls[0].monthLabel}</strong>
                {summary.shortfalls[0].useTitles.length > 0
                  ? ` (${summary.shortfalls[0].useTitles.join(", ")})`
                  : ""}{" "}
                membuat saldo tabungan minus{" "}
                <strong className="tabular">
                  {formatIDR(summary.shortfalls[0].deficit)}
                </strong>
                . Perlu tambah setoran sekitar{" "}
                <strong className="tabular">
                  {formatIDR(summary.shortfalls[0].extraPerMonthNeeded)}/bulan
                </strong>{" "}
                sebelum {summary.shortfalls[0].monthLabel}.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Event-based Rencana Pakai Section */}
      <div className="card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 8,
          }}
        >
          <div>
            <h2 className="section-title">Keperluan Rencana Pakai ({year})</h2>
            <div style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 2 }}>
              Daftar kebutuhan besar (default Rp0 jika belum ada)
            </div>
          </div>
          <button
            type="button"
            className="btn-secondary"
            style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
            onClick={() => openAddUse()}
          >
            <Plus size={14} />
            Tambah
          </button>
        </div>

        {summary.usesForYear.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--ink-secondary)", padding: "6px 0" }}>
            Belum ada rencana pemakaian tabungan di tahun {year}. Contoh: Aqiqah anak,
            Liburan ke Jawa, Pajak tahunan.
          </div>
        ) : (
          <div className="tx-list">
            {summary.usesForYear.map((item) => (
              <div
                key={item.id}
                className="tx-row"
                onClick={() => openEditUse(item)}
              >
                <div className="tx-main">
                  <div className="tx-cat">{item.title}</div>
                  {item.notes && <div className="tx-desc">{item.notes}</div>}
                  <div className="tx-meta">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <CalendarDays size={12} />
                      {formatShortDate(item.target_date)} {year}
                    </span>
                  </div>
                </div>
                <div className="tx-amount tabular expense">
                  -{formatIDR(item.amount)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 12-Month Cumulative Trajectory Chart */}
      <div className="card">
        <div style={{ marginBottom: 10 }}>
          <h2 className="section-title">Peta Kumpul &amp; Pakai {year}</h2>
          <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
            Default nabung Rp5.000.000/bln · Ketuk bulan untuk ubah target atau lihat keperluan
          </div>
        </div>

        <div className="annual-bars">
          {summary.months.map((row) => {
            const heightPct = Math.max(
              6,
              Math.min(
                100,
                Math.round(
                  (Math.abs(row.plannedCumulativeBalance) / maxChartBalance) * 100
                )
              )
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
          Setoran ke <strong>Savings (Pengeluaran)</strong> otomatis jadi{" "}
          <em>Aktual Nabung</em>, dan pencairan <strong>Saving (Pemasukan)</strong> jadi{" "}
          <em>Aktual Pakai</em>.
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
                {row.isDefaultSave && (
                  <span className="badge payer">Default 5 jt</span>
                )}
                {row.plannedCumulativeBalance < 0 && (
                  <span className="badge sync-failed">Kurang</span>
                )}
                {row.plannedUse > 0 && row.plannedCumulativeBalance >= 0 && (
                  <span className="badge sync-pending">
                    {row.uses.length} Keperluan
                  </span>
                )}
              </div>
              {row.uses.length > 0 && (
                <div className="tx-desc">
                  {row.uses.map((u) => `${u.title} (${formatIDR(u.amount)})`).join(" · ")}
                </div>
              )}
              {row.note && !row.uses.length && <div className="tx-desc">{row.note}</div>}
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
              <div style={{ fontSize: 10, color: "var(--ink-tertiary)" }}>
                Proyeksi Saldo
              </div>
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
            <CurrencyInput
              value={openingAmount}
              onChange={setOpeningAmount}
              showZero
              placeholder="0"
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

      {/* Edit Month Target Nabung + Month Keperluan List */}
      {editingRow && (
        <div className="modal-backdrop" onClick={() => setEditingRow(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>
              {editingRow.label} {year}
            </h3>
            <div className="field">
              <label>Target Nabung Bulan Ini (Default Rp5.000.000)</label>
              <CurrencyInput
                value={saveAmount}
                onChange={setSaveAmount}
                showZero
                placeholder="5.000.000"
              />
            </div>

            <div className="field">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 6,
                }}
              >
                <label style={{ margin: 0 }}>
                  Rencana Pakai ({formatIDR(editingRow.plannedUse)})
                </label>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    const m = editingRow.month;
                    setEditingRow(null);
                    openAddUse(m);
                  }}
                >
                  + Tambah Keperluan
                </button>
              </div>
              {editingRow.uses.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                  Tidak ada rencana pakai di bulan ini (Rp0).
                </div>
              ) : (
                editingRow.uses.map((u) => (
                  <div
                    key={u.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      padding: "6px 0",
                      borderBottom: "1px solid var(--border)",
                      fontSize: 12,
                      cursor: "pointer",
                    }}
                    onClick={() => {
                      setEditingRow(null);
                      openEditUse(u);
                    }}
                  >
                    <span>
                      {u.title} ({formatShortDate(u.target_date)})
                    </span>
                    <strong className="tabular">{formatIDR(u.amount)}</strong>
                  </div>
                ))
              )}
            </div>

            <div className="field">
              <label>Catatan Bulan Ini (Opsional)</label>
              <input
                className="input"
                type="text"
                placeholder="Catatan tambahan..."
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
                {saving ? "Menyimpan..." : "Simpan Target"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Keperluan (Rencana Pakai) Modal */}
      {useModalOpen && (
        <div className="modal-backdrop" onClick={() => setUseModalOpen(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>
              {editingUse ? "Edit Keperluan Tabungan" : "Tambah Keperluan Tabungan"}
            </h3>
            <form onSubmit={handleSaveUse}>
              <div className="field">
                <label>Nama Keperluan</label>
                <input
                  className="input"
                  type="text"
                  required
                  placeholder="Contoh: Aqiqah anak / Liburan ke Jawa"
                  value={useTitle}
                  onChange={(e) => setUseTitle(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Tanggal Rencana Dipakai</label>
                <input
                  className="input"
                  type="date"
                  required
                  value={useDate}
                  onChange={(e) => setUseDate(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Dana yang Dibutuhkan</label>
                <CurrencyInput
                  value={useAmount}
                  onChange={setUseAmount}
                  required
                  placeholder="Contoh: 10.000.000"
                />
              </div>
              <div className="field">
                <label>Catatan (Opsional)</label>
                <input
                  className="input"
                  type="text"
                  placeholder="Rincian atau vendor..."
                  value={useNotes}
                  onChange={(e) => setUseNotes(e.target.value)}
                />
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
                {editingUse && (
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={saving}
                    onClick={handleDeleteUseClick}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setUseModalOpen(false)}
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={saving || !useTitle.trim() || useAmount <= 0}
                >
                  {saving ? "Menyimpan..." : "Simpan Keperluan"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
