import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  BookOpenCheck,
  CheckCircle2,
  Flame,
  Lightbulb,
  LogOut,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import type {
  AnnualSavingPlan,
  AnnualSavingUse,
  Budget,
  Category,
  Transaction,
} from "../domain";
import { formatIDR } from "../money";
import { formatMonthLabel } from "../lib/finance";
import {
  analyzeMonthRecommendations,
  type AgentInsight,
  type BudgetProjectionItem,
} from "../lib/recommendations";

interface RecommendationsTabProps {
  selectedMonth: string;
  transactions: Transaction[];
  categories: Category[];
  budgets: Budget[];
  annualPlans: AnnualSavingPlan[];
  annualUses: AnnualSavingUse[];
  totalIncome: number;
  totalExpense: number;
  currentUserName: string;
  currentUserEmail: string;
  onGoToBudgets: () => void;
  onEditBudgetCategory: (category: Category, currentPlanned: number) => void;
  onSignOut: () => void;
}

type ChartFilter = "all" | "risk" | "underutilized";

const STATUS_META: Record<
  BudgetProjectionItem["status"],
  { label: string; color: string; bg: string }
> = {
  over: { label: "Melebihi", color: "#C64B3E", bg: "#FBEAE8" },
  risk: { label: "Rawan Jebol", color: "#C05621", bg: "#FDECE2" },
  watch: { label: "Waspada", color: "#B7791F", bg: "#FDF4E4" },
  underutilized: { label: "Belum Optimal", color: "#2B6CB0", bg: "#EBF4FF" },
  healthy: { label: "Aman", color: "#1D7A57", bg: "#E5F4ED" },
};

export function RecommendationsTab({
  selectedMonth,
  transactions,
  categories,
  budgets,
  annualPlans,
  annualUses,
  totalIncome,
  totalExpense,
  currentUserName,
  currentUserEmail,
  onGoToBudgets,
  onEditBudgetCategory,
  onSignOut,
}: RecommendationsTabProps) {
  const analysis = useMemo(
    () =>
      analyzeMonthRecommendations(
        selectedMonth,
        transactions,
        categories,
        budgets,
        totalIncome,
        totalExpense,
        annualPlans,
        annualUses
      ),
    [
      selectedMonth,
      transactions,
      categories,
      budgets,
      totalIncome,
      totalExpense,
      annualPlans,
      annualUses,
    ]
  );

  const [chartFilter, setChartFilter] = useState<ChartFilter>("all");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [trimPct, setTrimPct] = useState<number>(20);

  const visibleProjections = useMemo(() => {
    if (chartFilter === "risk") {
      return analysis.projections.filter(
        (p) => p.status === "over" || p.status === "risk" || p.status === "watch"
      );
    }
    if (chartFilter === "underutilized") {
      return analysis.projections.filter((p) => p.status === "underutilized");
    }
    return analysis.projections;
  }, [analysis.projections, chartFilter]);

  useEffect(() => {
    if (
      selectedCategoryId &&
      visibleProjections.some((p) => p.categoryId === selectedCategoryId)
    ) {
      return;
    }
    setSelectedCategoryId(visibleProjections[0]?.categoryId ?? null);
  }, [visibleProjections, selectedCategoryId]);

  const selectedItem =
    visibleProjections.find((p) => p.categoryId === selectedCategoryId) ??
    visibleProjections[0] ??
    null;

  const scaleMaxPct = useMemo(() => {
    const highest = visibleProjections.reduce(
      (max, item) => Math.max(max, item.projectedPct, item.actualPct),
      100
    );
    return Math.min(160, Math.max(120, Math.ceil(highest / 10) * 10));
  }, [visibleProjections]);

  const budgetLineLeftPct = (100 / scaleMaxPct) * 100;
  const paceDayLeftPct = Math.min(
    budgetLineLeftPct,
    ((analysis.monthProgressPct * 100) / scaleMaxPct) * 100
  );

  function renderInsightIcon(tone: AgentInsight["tone"]) {
    if (tone === "danger") return <AlertCircle size={16} color="#C64B3E" />;
    if (tone === "saving") return <Flame size={16} color="#C05621" />;
    if (tone === "optimize") return <Lightbulb size={16} color="#2B6CB0" />;
    return <CheckCircle2 size={16} color="#1D7A57" />;
  }

  const simulatedProjected = selectedItem
    ? Math.max(
        selectedItem.actual,
        Math.round(
          selectedItem.actual +
            Math.max(0, selectedItem.projected - selectedItem.actual) *
              (1 - trimPct / 100)
        )
      )
    : 0;
  const simulatedSaved = selectedItem
    ? Math.max(0, selectedItem.projected - simulatedProjected)
    : 0;
  const simulatedPct =
    selectedItem && selectedItem.planned > 0
      ? Math.round((simulatedProjected / selectedItem.planned) * 100)
      : 0;

  return (
    <>
      {/* AI Agent Insights */}
      <div className="card rec-hero">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div className="ai-badge-icon">
              <Sparkles size={15} />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>
                Rekomendasi Asisten AI · Syariah Keluarga
              </div>
              <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                {formatMonthLabel(selectedMonth)} · Hari ke-{analysis.elapsedDays} dari{" "}
                {analysis.daysInMonth} ({Math.round(analysis.monthProgressPct * 100)}%)
              </div>
            </div>
          </div>
        </div>

        <div className="insight-list">
          {analysis.insights.map((insight) => (
            <button
              key={insight.id}
              type="button"
              className={`insight-item tone-${insight.tone} ${
                insight.categoryId && selectedCategoryId === insight.categoryId
                  ? "selected"
                  : ""
              }`}
              onClick={() => {
                if (!insight.categoryId) return;
                setChartFilter("all");
                setSelectedCategoryId(insight.categoryId);
              }}
            >
              <div style={{ flexShrink: 0, marginTop: 1 }}>
                {renderInsightIcon(insight.tone)}
              </div>
              <div style={{ minWidth: 0, textAlign: "left" }}>
                <div className="insight-tag">{insight.tag}</div>
                <div className="insight-msg">{insight.message}</div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Budget Projection Chart */}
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
            <h2 className="section-title">Proyeksi Budget Akhir Bulan</h2>
            <div style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 2 }}>
              Ketuk batang kategori untuk simulasi penghematan
            </div>
          </div>
          <TrendingUp size={18} color="var(--accent)" />
        </div>

        <div className="pill-row" style={{ marginBottom: 12 }}>
          {(
            [
              ["all", `Semua (${analysis.projections.length})`],
              [
                "risk",
                `Rawan (${
                  analysis.projections.filter(
                    (p) => p.status === "over" || p.status === "risk" || p.status === "watch"
                  ).length
                })`,
              ],
              [
                "underutilized",
                `Belum Optimal (${
                  analysis.projections.filter((p) => p.status === "underutilized").length
                })`,
              ],
            ] as [ChartFilter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`chip ${chartFilter === key ? "active" : ""}`}
              onClick={() => setChartFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {visibleProjections.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--ink-secondary)", padding: "8px 0" }}>
            {analysis.projections.length === 0 ? (
              <>
                Belum ada target budget di bulan ini.{" "}
                <button type="button" className="link-btn" onClick={onGoToBudgets}>
                  Atur di tab Anggaran
                </button>
              </>
            ) : (
              "Tidak ada pos pada filter ini."
            )}
          </div>
        ) : (
          <>
            {/* Legend */}
            <div className="chart-legend">
              <span className="legend-item">
                <span className="legend-swatch solid" /> Terpakai
              </span>
              <span className="legend-item">
                <span className="legend-swatch projected" /> Proyeksi Akhir Bulan
              </span>
              <span className="legend-item">
                <span className="legend-line pace" /> Hari ke-{analysis.elapsedDays}
              </span>
              <span className="legend-item">
                <span className="legend-line limit" /> Batas 100%
              </span>
            </div>

            {/* Interactive SVG Chart Rows */}
            <div className="proj-chart">
              {/* Vertical reference lines */}
              <div
                className="ref-line pace"
                style={{ left: `${paceDayLeftPct}%` }}
                aria-hidden="true"
              />
              <div
                className="ref-line limit"
                style={{ left: `${budgetLineLeftPct}%` }}
                aria-hidden="true"
              />

              {visibleProjections.map((item) => {
                const meta = STATUS_META[item.status];
                const isSelected = selectedItem?.categoryId === item.categoryId;
                const actualWidth = Math.min(100, (item.actualPct / scaleMaxPct) * 100);
                const projectedWidth = Math.min(
                  100,
                  (item.projectedPct / scaleMaxPct) * 100
                );

                return (
                  <button
                    key={item.categoryId}
                    type="button"
                    className={`proj-row ${isSelected ? "selected" : ""}`}
                    onClick={() => setSelectedCategoryId(item.categoryId)}
                  >
                    <div className="proj-row-head">
                      <span className="proj-cat">{item.categoryName}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span
                          className="badge"
                          style={{ color: meta.color, background: meta.bg }}
                        >
                          {meta.label}
                        </span>
                        <span className="tabular" style={{ fontSize: 12, fontWeight: 700 }}>
                          {item.projectedPct}%
                        </span>
                      </div>
                    </div>

                    <svg
                      viewBox="0 0 100 10"
                      preserveAspectRatio="none"
                      className="proj-svg-bar"
                    >
                      <defs>
                        <pattern
                          id={`hatch-${item.categoryId}`}
                          width="2.5"
                          height="10"
                          patternUnits="userSpaceOnUse"
                          patternTransform="rotate(35)"
                        >
                          <rect width="2.5" height="10" fill={meta.color} fillOpacity="0.18" />
                          <line
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="10"
                            stroke={meta.color}
                            strokeWidth="1"
                            strokeOpacity="0.45"
                          />
                        </pattern>
                      </defs>
                      <rect
                        x="0"
                        y="1"
                        width="100"
                        height="8"
                        rx="4"
                        fill="#ECEEE9"
                      />
                      {projectedWidth > actualWidth && (
                        <rect
                          x="0"
                          y="1"
                          width={projectedWidth}
                          height="8"
                          rx="4"
                          fill={`url(#hatch-${item.categoryId})`}
                        />
                      )}
                      <rect
                        x="0"
                        y="1"
                        width={actualWidth}
                        height="8"
                        rx="4"
                        fill={meta.color}
                      />
                    </svg>

                    <div className="proj-row-foot tabular">
                      <span>Terpakai {formatIDR(item.actual)}</span>
                      <span>Target {formatIDR(item.planned)}</span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Interactive Detail & Savings Simulator */}
            {selectedItem && (
              <div className="inspector-box">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    marginBottom: 8,
                  }}
                >
                  <strong style={{ fontSize: 14 }}>{selectedItem.categoryName}</strong>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      const cat = categories.find((c) => c.id === selectedItem.categoryId);
                      if (cat) onEditBudgetCategory(cat, selectedItem.planned);
                    }}
                  >
                    Ubah Budget
                  </button>
                </div>

                <div className="inspector-grid tabular">
                  <div>
                    <div className="inspector-label">Proyeksi Akhir Bulan</div>
                    <div
                      className="inspector-val"
                      style={{
                        color:
                          selectedItem.projected > selectedItem.planned
                            ? "var(--expense)"
                            : "var(--ink)",
                      }}
                    >
                      {formatIDR(selectedItem.projected)}
                    </div>
                  </div>
                  <div>
                    <div className="inspector-label">
                      {selectedItem.projectedDelta > 0 ? "Potensi Over" : "Sisa Proyeksi"}
                    </div>
                    <div className="inspector-val">
                      {formatIDR(Math.abs(selectedItem.projectedDelta))}
                    </div>
                  </div>
                  <div>
                    <div className="inspector-label">Batas Aman / Hari</div>
                    <div className="inspector-val">
                      {formatIDR(selectedItem.safeDailyLimit)}
                    </div>
                  </div>
                </div>

                {(selectedItem.status === "risk" ||
                  selectedItem.status === "watch" ||
                  selectedItem.status === "over") &&
                  !analysis.isPastMonth && (
                    <div className="sim-box">
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          fontSize: 12,
                          marginBottom: 6,
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 600 }}>
                          <SlidersHorizontal size={13} />
                          Simulasi Penghematan Sisa Bulan
                        </span>
                        <strong>-{trimPct}%</strong>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={50}
                        step={5}
                        value={trimPct}
                        onChange={(e) => setTrimPct(Number(e.target.value))}
                        style={{ width: "100%", accentColor: "var(--accent)" }}
                      />
                      <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 4 }}>
                        Proyeksi turun ke{" "}
                        <strong className="tabular" style={{ color: "var(--ink)" }}>
                          {formatIDR(simulatedProjected)} ({simulatedPct}%)
                        </strong>{" "}
                        — hemat{" "}
                        <strong className="tabular" style={{ color: "var(--income)" }}>
                          {formatIDR(simulatedSaved)}
                        </strong>
                        .
                      </div>
                    </div>
                  )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Unbudgeted Expenses Summary */}
      {analysis.unbudgeted.length > 0 && (
        <div className="card">
          <h2 className="section-title" style={{ marginBottom: 8 }}>
            Pengeluaran Belum Punya Anggaran
          </h2>
          {analysis.unbudgeted.slice(0, 5).map((u) => (
            <div
              key={u.categoryName}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "8px 0",
                borderBottom: "1px solid var(--border)",
                fontSize: 13,
              }}
            >
              <div>
                <strong>{u.categoryName}</strong>{" "}
                <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                  ({u.txCount}x)
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="tabular" style={{ fontWeight: 600 }}>
                  {formatIDR(u.actual)}
                </span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    const cat = categories.find((c) => c.id === u.categoryId);
                    if (cat) onEditBudgetCategory(cat, 0);
                  }}
                >
                  Pasang
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 3-Pattern Spending Balance & Emergency Fund Benchmarks (Hal 8, 11-12 Panduan) */}
      <div className="card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <div>
            <h2 className="section-title">Pola Pengeluaran &amp; Dana Darurat</h2>
            <div style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 2 }}>
              Berdasarkan Panduan Keuangan Keluarga Syariah
            </div>
          </div>
          <ShieldCheck size={18} color="var(--income)" />
        </div>

        <div className="pattern-bar" aria-label="Proporsi pola pengeluaran">
          <div
            className="pattern-seg essential"
            style={{ width: `${analysis.shariahProfile.essentialSharePct}%` }}
          />
          <div
            className="pattern-seg goodwill"
            style={{ width: `${analysis.shariahProfile.goodwillAndSavingSharePct}%` }}
          />
          <div
            className="pattern-seg lifestyle"
            style={{ width: `${analysis.shariahProfile.lifestyleSharePct}%` }}
          />
        </div>

        <div className="pattern-legend tabular">
          <span>
            <i className="dot essential" /> Pokok ({analysis.shariahProfile.essentialSharePct}% ·{" "}
            {formatIDR(analysis.shariahProfile.essentialTotal)})
          </span>
          <span>
            <i className="dot goodwill" /> Kebaikan &amp; Savings (
            {analysis.shariahProfile.goodwillAndSavingSharePct}% ·{" "}
            {formatIDR(analysis.shariahProfile.goodwillAndSavingTotal)})
          </span>
          <span>
            <i className="dot lifestyle" /> Gaya Hidup ({analysis.shariahProfile.lifestyleSharePct}% ·{" "}
            {formatIDR(analysis.shariahProfile.lifestyleTotal)})
          </span>
        </div>

        <div className="inspector-box" style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
            Patokan Dana Darurat Bertahap (Dari Pengeluaran Pokok Bulan Ini)
          </div>
          <div className="inspector-grid tabular">
            <div>
              <div className="inspector-label">Tahap Awal (1 Bln)</div>
              <div className="inspector-val">
                {formatIDR(analysis.shariahProfile.emergencyFund1M)}
              </div>
            </div>
            <div>
              <div className="inspector-label">Ideal (3 Bln)</div>
              <div className="inspector-val">
                {formatIDR(analysis.shariahProfile.emergencyFund3M)}
              </div>
            </div>
            <div>
              <div className="inspector-label">Tangguh (6 Bln)</div>
              <div className="inspector-val">
                {formatIDR(analysis.shariahProfile.emergencyFund6M)}
              </div>
            </div>
          </div>
          <div style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 8, lineHeight: 1.45 }}>
            Simpan dana darurat di rekening syariah yang aman &amp; likuid, terpisah dari
            uang belanja serta bukan untuk liburan atau spekulasi.
          </div>
        </div>
      </div>

      {/* 30-Minute Monthly Shura Evaluation Checklist (Hal 6 & 30 Panduan) */}
      <div className="card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <div>
            <h2 className="section-title">Agenda Musyawarah 30 Menit</h2>
            <div style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 2 }}>
              5 pertanyaan evaluasi bulanan Candra &amp; Bila
            </div>
          </div>
          <BookOpenCheck size={18} color="var(--night)" />
        </div>

        <div className="shura-list">
          {analysis.shariahProfile.shuraChecklist.map((item) => (
            <div key={item.id} className={`shura-row status-${item.status}`}>
              <div className="shura-q">{item.question}</div>
              <div className="shura-a">{item.summary}</div>
            </div>
          ))}
        </div>

        <div
          style={{
            fontSize: 11,
            color: "var(--ink-tertiary)",
            marginTop: 10,
            lineHeight: 1.45,
          }}
        >
          Catatan amanah: ringkasan ini alat musyawarah keluarga, bukan fatwa. Untuk
          rincian fikih zakat, akad pembiayaan, atau waris Mazhab Syafi&apos;i,
          konsultasikan kepada guru agama atau amil zakat tepercaya.
        </div>
      </div>

      {/* Account Card */}
      <div className="card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{currentUserName}</div>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
              {currentUserEmail} · v0.5.0
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                if ("serviceWorker" in navigator) {
                  const regs = await navigator.serviceWorker.getRegistrations();
                  await Promise.all(regs.map((r) => r.unregister()));
                }
                if ("caches" in window) {
                  const keys = await caches.keys();
                  await Promise.all(keys.map((k) => caches.delete(k)));
                }
                window.location.reload();
              }}
            >
              Update App
            </button>
            <button
              type="button"
              className="btn-danger"
              onClick={onSignOut}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <LogOut size={15} />
              Keluar
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
