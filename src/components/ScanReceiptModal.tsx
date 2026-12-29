import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  FileText,
  ImagePlus,
  Plus,
  Receipt,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  Category,
  HouseholdMember,
  ReceiptItem,
  TransactionDraft,
} from "../domain";
import { formatIDR } from "../money";
import { todayISO } from "../lib/finance";
import { parseReceiptText } from "../lib/receiptParser";
import {
  callScanReceiptApi,
  saveReceiptCorrectionTestCase,
} from "../lib/receipt/client";
import {
  preprocessReceiptImage,
  ReceiptImageError,
} from "../lib/receipt/imagePreprocess";
import {
  maskSensitiveText,
  validateReceiptArithmetic,
  type ExtractedReceipt,
  type ReceiptScanResponse,
  type ReceiptStageTimings,
} from "../lib/receipt/schema";
import { CurrencyInput } from "./CurrencyInput";

interface ScanReceiptModalProps {
  open: boolean;
  householdId: string;
  categories: Category[];
  members: HouseholdMember[];
  currentUserId: string;
  onClose: () => void;
  onSave: (draft: TransactionDraft) => Promise<void>;
}

interface EditableReceiptRow {
  id: string;
  name: string;
  qty: number | null;
  unitPrice: number | null;
  price: number; // 0 represents missing/null until edited
  uncertain: boolean;
  reason: string | null;
}

export function ScanReceiptModal({
  open,
  householdId,
  categories,
  members,
  currentUserId,
  onClose,
  onSave,
}: ScanReceiptModalProps) {
  const [step, setStep] = useState<"capture" | "scanning" | "review">("capture");
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState("Menyiapkan OpenCV...");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [lastProcessedImage, setLastProcessedImage] = useState<{
    blob: Blob;
    mimeType: "image/webp" | "image/jpeg";
    previewUrl: string;
    preprocessMs: number;
    isTallReceipt: boolean;
  } | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [pasteMode, setPasteMode] = useState(false);
  const [pastedText, setPastedText] = useState("");

  const [scanMeta, setScanMeta] = useState<{
    extractor: string;
    model: string;
    fallbackUsed: boolean;
    attempts: number;
    timings: ReceiptStageTimings;
    rawExtracted: ExtractedReceipt;
  } | null>(null);

  const [merchant, setMerchant] = useState("");
  const [transactionDate, setTransactionDate] = useState("");
  const [categoryId, setCategoryId] = useState<string>("");
  const [paidBy, setPaidBy] = useState(currentUserId);
  const [totalAmount, setTotalAmount] = useState(0);
  const [discountTotal, setDiscountTotal] = useState(0);
  const [taxAndService, setTaxAndService] = useState(0);
  const [rounding, setRounding] = useState(0);
  const [items, setItems] = useState<EditableReceiptRow[]>([]);
  const [consentTestCase, setConsentTestCase] = useState(false);
  const [saving, setSaving] = useState(false);

  const expenseCategories = useMemo(
    () => categories.filter((c) => c.is_active && c.type === "expense"),
    [categories]
  );

  useEffect(() => {
    return () => {
      if (lastProcessedImage?.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(lastProcessedImage.previewUrl);
      }
    };
  }, [lastProcessedImage]);

  useEffect(() => {
    if (!open) return;
    setStep("capture");
    setProgress(0);
    setPreviewUrl(null);
    setLastProcessedImage(null);
    setCaptureError(null);
    setScanNotice(null);
    setPasteMode(false);
    setPastedText("");
    setScanMeta(null);
    setMerchant("");
    setTransactionDate(todayISO());
    setCategoryId(expenseCategories[0]?.id ?? "");
    setPaidBy(currentUserId);
    setTotalAmount(0);
    setDiscountTotal(0);
    setTaxAndService(0);
    setRounding(0);
    setItems([]);
    setConsentTestCase(false);
  }, [open, currentUserId, expenseCategories]);

  const liveValidation = useMemo(() => {
    const candidate: ExtractedReceipt = {
      merchant: merchant.trim() || null,
      transaction_date: transactionDate || null,
      currency: "IDR",
      items: items.map((it) => ({
        name: it.name,
        qty: it.qty,
        unit_price: it.unitPrice,
        line_total: it.price > 0 ? it.price : null,
        uncertain: it.uncertain,
        reason: it.reason,
      })),
      subtotal: null,
      discount_total: discountTotal || null,
      tax_and_service: taxAndService || null,
      rounding: rounding || null,
      total: totalAmount > 0 ? totalAmount : null,
      suggested_category: null,
      unreadable_fields: [],
      warnings: [],
    };
    return validateReceiptArithmetic(candidate);
  }, [merchant, transactionDate, items, discountTotal, taxAndService, rounding, totalAmount]);

  if (!open) return null;

  function applyApiResponse(res: ReceiptScanResponse) {
    const r = res.receipt;
    setScanMeta({
      extractor: res.extractor,
      model: res.model,
      fallbackUsed: Boolean(res.fallbackUsed),
      attempts: res.attempts,
      timings: res.timings,
      rawExtracted: r,
    });

    setMerchant(r.merchant ?? "");
    setTransactionDate(r.transaction_date ?? todayISO());
    setTotalAmount(r.total ?? 0);
    setDiscountTotal(r.discount_total ?? 0);
    setTaxAndService(r.tax_and_service ?? 0);
    setRounding(r.rounding ?? 0);
    setItems(
      r.items.map((it) => ({
        id: crypto.randomUUID(),
        name: it.name,
        qty: it.qty,
        unitPrice: it.unit_price,
        price: it.line_total ?? 0,
        uncertain: it.uncertain || it.line_total === null,
        reason: it.reason,
      }))
    );

    if (r.suggested_category) {
      const matched = expenseCategories.find(
        (c) => c.name.toLowerCase() === r.suggested_category?.toLowerCase()
      );
      if (matched) setCategoryId(matched.id);
    }

    if (res.needsReview) {
      setScanNotice(
        `Struk diekstrak (${res.attempts}x percobaan) — ada bagian yang perlu dicek/dilengkapi sebelum disimpan.`
      );
    } else {
      setScanNotice(null);
    }
    setStep("review");
  }

  async function runImageScan(img: {
    blob: Blob;
    mimeType: "image/webp" | "image/jpeg";
    previewUrl: string;
    preprocessMs: number;
    isTallReceipt: boolean;
  }) {
    setCaptureError(null);
    setScanNotice(null);
    setPreviewUrl(img.previewUrl);
    setStep("scanning");
    setProgress(38);
    setProgressLabel("Mengunggah foto struk...");

    try {
      const result = await callScanReceiptApi({
        extractor: "gemini-vision",
        imageBlob: img.blob,
        mimeType: img.mimeType,
        categories: expenseCategories.map((c) => c.name),
        preprocessMs: img.preprocessMs,
        options: img.isTallReceipt
          ? { mediaResolution: "MEDIA_RESOLUTION_HIGH" }
          : undefined,
        onStage: (stage) => {
          if (stage === "uploaded") {
            setProgress(58);
            setProgressLabel("Menunggu token pertama Gemini...");
          } else if (stage === "first_token") {
            setProgress(82);
            setProgressLabel("Menyusun rincian JSON...");
          }
        },
      });

      setProgress(100);
      applyApiResponse(result);
    } catch (err) {
      const msg =
        err instanceof Error && err.message.includes("Sesi login")
          ? err.message
          : "Gagal memindai, coba lagi";
      setCaptureError(msg);
      setStep("capture");
    }
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setCaptureError(null);
    setScanNotice(null);
    setLastProcessedImage(null);
    setStep("scanning");
    setProgress(15);
    setProgressLabel("Mengoptimalkan & mengompresi foto struk...");

    try {
      const processed = await preprocessReceiptImage(file, {
        maxWidth: 1000,
        quality: 0.8,
        enableAutoCrop: true,
        enableClahe: true,
        preferWebP: true,
      });
      const previewUrlLocal = URL.createObjectURL(processed.blob);
      const cached = {
        blob: processed.blob,
        mimeType: processed.mimeType,
        previewUrl: previewUrlLocal,
        preprocessMs: processed.preprocessMs,
        isTallReceipt: processed.height / Math.max(1, processed.width) >= 2.2,
      };
      setLastProcessedImage(cached);
      await runImageScan(cached);
    } catch (err) {
      setLastProcessedImage(null);
      if (err instanceof ReceiptImageError) {
        setCaptureError(err.message);
      } else {
        console.error("[SCAN_PREPROCESS_ERROR]", err);
        setCaptureError("Gagal memindai, coba lagi");
      }
      setStep("capture");
    }
  }

  async function handleParseText() {
    if (!pastedText.trim()) return;
    setCaptureError(null);
    setScanNotice(null);
    setStep("scanning");
    setProgress(40);
    setProgressLabel("Mengekstrak teks struk dengan Gemini...");

    try {
      if (navigator.onLine) {
        const result = await callScanReceiptApi({
          extractor: "paddleocr-gemini-text",
          rawText: pastedText,
          categories: expenseCategories.map((c) => c.name),
        });
        setProgress(100);
        applyApiResponse(result);
        return;
      }
    } catch {
      // Fallback to local regex if offline / server unavailable
    }

    const parsed = parseReceiptText(pastedText, categories);
    setMerchant(parsed.merchant);
    setTransactionDate(parsed.transactionDate);
    setItems(
      parsed.items.map((it) => ({
        id: it.id,
        name: it.name,
        qty: it.qty,
        unitPrice: null,
        price: it.price,
        uncertain: true,
        reason: "Hasil fallback regex offline — mohon cek ulang",
      }))
    );
    setTotalAmount(parsed.totalAmount);
    if (parsed.suggestedCategoryId) setCategoryId(parsed.suggestedCategoryId);
    setScanNotice("Mode offline: teks diproses lokal, harap periksa rincian sebelum simpan.");
    setStep("review");
  }

  function handleAddEmptyItem() {
    setItems((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        name: "",
        qty: 1,
        unitPrice: null,
        price: 0,
        uncertain: false,
        reason: null,
      },
    ]);
  }

  function handleUpdateItem(id: string, patch: Partial<EditableReceiptRow>) {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              ...patch,
              uncertain: patch.price !== undefined && patch.price > 0 ? false : item.uncertain,
            }
          : item
      )
    );
  }

  function handleRemoveItem(id: string) {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    const validItems: ReceiptItem[] = items
      .filter((it) => it.name.trim() && it.price > 0)
      .map((it) => ({
        id: it.id,
        name: maskSensitiveText(it.name.trim()),
        qty: Math.max(1, it.qty ?? 1),
        price: it.price,
      }));

    if (totalAmount <= 0) return;

    setSaving(true);
    try {
      const cleanMerchant = maskSensitiveText(merchant.trim()) || "Belanja Struk";
      await onSave({
        type: "expense",
        amount: totalAmount,
        transaction_date: transactionDate || todayISO(),
        category_id: categoryId || null,
        description: cleanMerchant,
        paid_by: paidBy,
        receipt_items: validItems,
      });

      if (consentTestCase && scanMeta && householdId) {
        const catName =
          expenseCategories.find((c) => c.id === categoryId)?.name ?? null;
        await saveReceiptCorrectionTestCase({
          householdId,
          userId: currentUserId,
          extractorUsed: scanMeta.extractor,
          modelUsed: scanMeta.model,
          rawExtracted: scanMeta.rawExtracted,
          correctedTruth: {
            merchant: cleanMerchant,
            transaction_date: transactionDate || todayISO(),
            items: validItems.map((it) => ({
              name: it.name,
              qty: it.qty,
              price: it.price,
            })),
            total: totalAmount,
            category_name: catName,
          },
          arithmeticValid: liveValidation.valid,
        });
      }
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 14,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div className="scan-badge-icon">
              <Receipt size={18} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                Scan Struk Belanja
              </h2>
              <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                Praproses Cepat + Gemini Vision + Validasi Aritmetika
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-close-btn"
            onClick={onClose}
            aria-label="Tutup"
          >
            <X size={18} />
          </button>
        </div>

        {step === "capture" && (
          <div>
            {captureError && (
              <div className="alert error" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: 1 }} />
                  <div style={{ flex: 1 }}>
                    <strong>{captureError}</strong>
                  </div>
                </div>
                {lastProcessedImage && (
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <img
                      src={lastProcessedImage.previewUrl}
                      alt="Struk tersimpan"
                      style={{
                        width: 48,
                        height: 48,
                        objectFit: "cover",
                        borderRadius: 10,
                        border: "1px solid rgba(220,38,38,0.25)",
                      }}
                    />
                    <button
                      type="button"
                      className="btn-night"
                      style={{ flex: 1 }}
                      onClick={() => runImageScan(lastProcessedImage)}
                    >
                      <RefreshCw size={15} />
                      Coba Lagi
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="receipt-cream-card" style={{ textAlign: "center" }}>
              <div
                style={{
                  width: 56,
                  height: 56,
                  margin: "0 auto 10px",
                  borderRadius: 18,
                  background: "var(--rupi-glow)",
                  color: "var(--night)",
                  display: "grid",
                  placeItems: "center",
                }}
              >
                <Camera size={26} />
              </div>
              <strong style={{ fontSize: 15 }}>Punya struk? Foto aja.</strong>
              <p
                style={{
                  fontSize: 12,
                  color: "var(--night-soft)",
                  margin: "6px 0 14px",
                  lineHeight: 1.5,
                }}
              >
                Pastikan seluruh kertas struk masuk dalam frame dan teks terlihat fokus.
                Nomor kartu &amp; member otomatis disensor.
              </p>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <label className="btn-lime" style={{ cursor: "pointer" }}>
                  <Camera size={16} />
                  Foto Struk
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    hidden
                    onChange={handleFileChange}
                  />
                </label>

                <label className="btn-night" style={{ cursor: "pointer" }}>
                  <ImagePlus size={16} />
                  Dari Galeri
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={handleFileChange}
                  />
                </label>
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn-secondary"
                style={{
                  width: "100%",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                }}
                onClick={() => setPasteMode((v) => !v)}
              >
                <FileText size={15} />
                {pasteMode ? "Tutup Tempel Teks" : "Atau Tempel Teks Struk Digital"}
              </button>

              {pasteMode && (
                <div style={{ marginTop: 10 }}>
                  <textarea
                    className="input"
                    rows={5}
                    placeholder={
                      "Contoh:\nToko Bu Sri\nBeras 5 kg 74.500\nTelur 1 kg 29.000\nTotal 103.500"
                    }
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ marginTop: 8 }}
                    onClick={handleParseText}
                  >
                    <Sparkles size={15} style={{ marginRight: 6, verticalAlign: "middle" }} />
                    Baca Rincian Teks
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {step === "scanning" && (
          <div className="receipt-cream-card" style={{ textAlign: "center", padding: 22 }}>
            {scanMeta && (
              <div
                className="tabular"
                style={{
                  fontSize: 11,
                  color: "var(--ink-tertiary)",
                  marginBottom: 10,
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "4px 10px",
                }}
              >
                {scanMeta.timings.preprocessMs !== null && (
                  <span>Praproses {(scanMeta.timings.preprocessMs / 1000).toFixed(2)}s</span>
                )}
                {scanMeta.timings.uploadMs !== null && (
                  <span>Upload {(scanMeta.timings.uploadMs / 1000).toFixed(2)}s</span>
                )}
                {scanMeta.timings.firstTokenMs !== null && (
                  <span>Token 1 {(scanMeta.timings.firstTokenMs / 1000).toFixed(2)}s</span>
                )}
                <span>Selesai {(scanMeta.timings.responseCompleteMs / 1000).toFixed(2)}s</span>
                <span>Validasi {scanMeta.timings.validationMs}ms</span>
              </div>
            )}

            {previewUrl && (
              <img
                src={previewUrl}
                alt="Pratinjau struk"
                style={{
                  maxHeight: 170,
                  borderRadius: 12,
                  marginBottom: 14,
                  border: "1px solid var(--receipt-dash)",
                }}
              />
            )}
            <div style={{ fontSize: 14, fontWeight: 700 }}>{progressLabel}</div>
            <div className="progress-track" style={{ marginTop: 10, height: 9 }}>
              <div
                className="progress-fill"
                style={{ width: `${progress}%`, background: "var(--night)" }}
              />
            </div>
            <div style={{ fontSize: 12, color: "var(--night-soft)", marginTop: 6 }}>
              {progress}%
            </div>
          </div>
        )}

        {step === "review" && (
          <form onSubmit={handleSave}>
            {scanNotice && (
              <div className="alert warn" style={{ fontSize: 12 }}>
                {scanNotice}
              </div>
            )}

            {/* Arithmetic Validation Status Banner */}
            {liveValidation.valid ? (
              <div
                className="alert info"
                style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}
              >
                <CheckCircle2 size={16} color="var(--income)" />
                <span>
                  Validasi aritmetika cocok ({formatIDR(liveValidation.itemsSum)}
                  {scanMeta
                    ? ` · ${scanMeta.model}${scanMeta.fallbackUsed ? " (fallback)" : ""} · ${(
                        scanMeta.timings.totalMs / 1000
                      ).toFixed(1)}s`
                    : ""}
                  ).
                </span>
              </div>
            ) : (
              <div className="alert error" style={{ fontSize: 12 }}>
                <div style={{ display: "flex", gap: 7, alignItems: "flex-start" }}>
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                  <div>
                    <strong>Perlu Koreksi Sebelum Simpan:</strong>
                    <ul style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                      {liveValidation.issues.map((issue, idx) => (
                        <li key={idx}>{issue}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {scanMeta && (
              <div
                className="tabular"
                style={{
                  fontSize: 11,
                  color: "var(--ink-tertiary)",
                  marginBottom: 10,
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "4px 10px",
                }}
              >
                {scanMeta.timings.preprocessMs !== null && (
                  <span>Praproses {(scanMeta.timings.preprocessMs / 1000).toFixed(2)}s</span>
                )}
                {scanMeta.timings.uploadMs !== null && (
                  <span>Upload {(scanMeta.timings.uploadMs / 1000).toFixed(2)}s</span>
                )}
                {scanMeta.timings.firstTokenMs !== null && (
                  <span>Token 1 {(scanMeta.timings.firstTokenMs / 1000).toFixed(2)}s</span>
                )}
                <span>Selesai {(scanMeta.timings.responseCompleteMs / 1000).toFixed(2)}s</span>
                <span>Validasi {scanMeta.timings.validationMs}ms</span>
              </div>
            )}

            {previewUrl && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  marginBottom: 12,
                }}
              >
                <img
                  src={previewUrl}
                  alt="Struk hasil OpenCV"
                  style={{
                    width: 52,
                    height: 52,
                    objectFit: "cover",
                    borderRadius: 12,
                    border: "1px solid var(--border)",
                  }}
                />
                <div style={{ flex: 1, fontSize: 12, color: "var(--ink-secondary)" }}>
                  Baris yang disorot menandakan angka buram, null, atau selisih hitung.
                </div>
                <label className="chip" style={{ cursor: "pointer" }}>
                  Foto Ulang
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={handleFileChange}
                  />
                </label>
              </div>
            )}

            {/* Rupopi-style Cream Receipt Card */}
            <div className="receipt-cream-card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <input
                  className="receipt-merchant-input"
                  placeholder="Nama toko (wajib diisi)"
                  value={merchant}
                  onChange={(e) => setMerchant(e.target.value)}
                />
                <input
                  className="receipt-date-input"
                  type="date"
                  value={transactionDate}
                  onChange={(e) => setTransactionDate(e.target.value)}
                />
              </div>

              <div className="receipt-dash-divider" />

              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 8,
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--night-soft)" }}>
                  Rincian Barang ({items.length})
                </span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={handleAddEmptyItem}
                >
                  <Plus size={13} style={{ verticalAlign: "middle" }} /> Tambah Item
                </button>
              </div>

              {items.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--night-soft)", padding: "6px 0" }}>
                  Belum ada item terbaca. Tekan <strong>+ Tambah Item</strong> untuk mengisi.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {items.map((item, idx) => {
                    const isFlagged =
                      liveValidation.flaggedItemIndices.includes(idx) ||
                      item.uncertain ||
                      item.price <= 0;
                    return (
                      <div
                        key={item.id}
                        className={`receipt-item-block ${isFlagged ? "flagged" : ""}`}
                      >
                        <div className="receipt-item-edit-row">
                          <input
                            className="input"
                            style={{ flex: 1.5, padding: "8px 10px", fontSize: 13 }}
                            placeholder="Nama barang"
                            value={item.name}
                            onChange={(e) =>
                              handleUpdateItem(item.id, { name: e.target.value })
                            }
                          />
                          <input
                            className="input tabular"
                            inputMode="numeric"
                            style={{
                              width: 48,
                              padding: "8px 6px",
                              fontSize: 13,
                              textAlign: "center",
                            }}
                            value={item.qty ?? ""}
                            placeholder="1"
                            onChange={(e) => {
                              const val = Number(e.target.value.replace(/[^\d.]/g, ""));
                              handleUpdateItem(item.id, {
                                qty: val > 0 ? val : null,
                              });
                            }}
                            title="Qty"
                          />
                          <div style={{ flex: 1.15 }}>
                            <CurrencyInput
                              value={item.price}
                              onChange={(price) => handleUpdateItem(item.id, { price })}
                              placeholder="null"
                              style={{ padding: "8px 8px 8px 34px", fontSize: 13 }}
                            />
                          </div>
                          <button
                            type="button"
                            className="icon-trash-btn"
                            onClick={() => handleRemoveItem(item.id)}
                            aria-label="Hapus item"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                        {isFlagged && (
                          <div className="receipt-row-warn">
                            {item.reason ||
                              (item.price <= 0
                                ? "Harga tidak terbaca (null) — mohon isi manual."
                                : "Baris ini perlu dicek ulang.")}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="receipt-dash-divider" />
              <div style={{ fontSize: 12, color: "var(--night-soft)", display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <span>Diskon / Voucher / Hemat</span>
                  <div style={{ width: 145 }}>
                    <CurrencyInput
                      value={discountTotal}
                      onChange={setDiscountTotal}
                      placeholder="0"
                      style={{ padding: "6px 8px 6px 32px", fontSize: 12 }}
                    />
                  </div>
                </div>
                {taxAndService > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Pajak / Service</span>
                    <span className="tabular">+{formatIDR(taxAndService)}</span>
                  </div>
                )}
                {rounding !== 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Pembulatan</span>
                    <span className="tabular">{formatIDR(rounding)}</span>
                  </div>
                )}
              </div>

              <div className="receipt-dash-divider" />

              <div className="field" style={{ marginTop: 0 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 6,
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <label style={{ margin: 0 }}>
                    Total Struk {liveValidation.totalFlagged ? "(Perlu Dicek)" : ""}
                  </label>
                  {liveValidation.expectedTotal !== null &&
                    liveValidation.expectedTotal > 0 &&
                    liveValidation.expectedTotal !== totalAmount && (
                      <button
                        type="button"
                        className="chip active"
                        onClick={() => setTotalAmount(liveValidation.expectedTotal ?? 0)}
                      >
                        Pakai Hitungan ({formatIDR(liveValidation.expectedTotal)})
                      </button>
                    )}
                </div>
                <div className={liveValidation.totalFlagged ? "total-flagged-wrap" : ""}>
                  <CurrencyInput
                    value={totalAmount}
                    onChange={setTotalAmount}
                    required
                    placeholder="Tidak terbaca — isi manual"
                    style={{ fontSize: 20, fontWeight: 800, background: "#fff" }}
                  />
                </div>
              </div>
            </div>

            <div className="field">
              <label>Kategori</label>
              <div className="pill-row">
                {expenseCategories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    className={`chip ${categoryId === cat.id ? "active" : ""}`}
                    onClick={() => setCategoryId(cat.id)}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>Dibayar oleh</label>
              <div className="segmented two">
                {members.map((m) => (
                  <button
                    key={m.user_id}
                    type="button"
                    className={paidBy === m.user_id ? "active" : ""}
                    onClick={() => setPaidBy(m.user_id)}
                  >
                    {m.display_name}
                  </button>
                ))}
              </div>
            </div>

            {/* Step 6: Opt-in consent to save sanitized correction as evaluation test case */}
            {scanMeta && (
              <label className="consent-row">
                <input
                  type="checkbox"
                  checked={consentTestCase}
                  onChange={(e) => setConsentTestCase(e.target.checked)}
                />
                <span>
                  Izinkan simpan koreksi ini (tanpa nomor kartu/member) sebagai data uji
                  untuk evaluasi akurasi scan struk.
                </span>
              </label>
            )}

            <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={onClose}
              >
                Batal
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={saving || totalAmount <= 0}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                }}
              >
                <Check size={16} />
                {saving ? "Menyimpan..." : "Simpan Struk & Rincian"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
