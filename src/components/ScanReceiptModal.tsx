import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import {
  Camera,
  Check,
  FileText,
  ImagePlus,
  Plus,
  Receipt,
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
import {
  parseReceiptText,
  preprocessReceiptImage,
} from "../lib/receiptParser";
import { CurrencyInput } from "./CurrencyInput";

interface ScanReceiptModalProps {
  open: boolean;
  categories: Category[];
  members: HouseholdMember[];
  currentUserId: string;
  onClose: () => void;
  onSave: (draft: TransactionDraft) => Promise<void>;
}

export function ScanReceiptModal({
  open,
  categories,
  members,
  currentUserId,
  onClose,
  onSave,
}: ScanReceiptModalProps) {
  const [step, setStep] = useState<"capture" | "scanning" | "review">("capture");
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState("Menyiapkan pembaca struk...");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [pasteMode, setPasteMode] = useState(false);
  const [pastedText, setPastedText] = useState("");

  const [merchant, setMerchant] = useState("");
  const [transactionDate, setTransactionDate] = useState(todayISO());
  const [categoryId, setCategoryId] = useState<string>("");
  const [paidBy, setPaidBy] = useState(currentUserId);
  const [totalAmount, setTotalAmount] = useState(0);
  const [items, setItems] = useState<ReceiptItem[]>([]);
  const [saving, setSaving] = useState(false);

  const expenseCategories = categories.filter(
    (c) => c.is_active && c.type === "expense"
  );

  useEffect(() => {
    if (!open) return;
    setStep("capture");
    setProgress(0);
    setPreviewUrl(null);
    setScanError(null);
    setPasteMode(false);
    setPastedText("");
    setMerchant("");
    setTransactionDate(todayISO());
    setCategoryId(expenseCategories[0]?.id ?? "");
    setPaidBy(currentUserId);
    setTotalAmount(0);
    setItems([]);
  }, [open, currentUserId]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  if (!open) return null;

  const itemsSum = items.reduce((s, item) => s + item.price, 0);

  function applyParsedReceipt(parsed: ReturnType<typeof parseReceiptText>) {
    setMerchant(parsed.merchant);
    setTransactionDate(parsed.transactionDate);
    setItems(parsed.items);
    setTotalAmount(parsed.totalAmount);
    if (parsed.suggestedCategoryId) {
      setCategoryId(parsed.suggestedCategoryId);
    }
    setStep("review");
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setScanError(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setStep("scanning");
    setProgress(8);
    setProgressLabel("Menajamkan foto struk...");

    try {
      const processedUrl = await preprocessReceiptImage(file);
      setProgress(18);
      setProgressLabel("Memuat mesin OCR...");

      const { createWorker } = await import("tesseract.js");
      const worker = await createWorker(["ind", "eng"], 1, {
        logger: (m) => {
          if (m.status === "recognizing text" && typeof m.progress === "number") {
            setProgress(25 + Math.round(m.progress * 70));
            setProgressLabel("Membaca rincian barang & total...");
          }
        },
      });

      const {
        data: { text },
      } = await worker.recognize(processedUrl);
      await worker.terminate();

      setProgress(100);
      const parsed = parseReceiptText(text, categories);
      applyParsedReceipt(parsed);
    } catch (err) {
      setScanError(
        err instanceof Error
          ? `Gagal membaca struk: ${err.message}. Anda tetap bisa isi manual atau tempel teks struk.`
          : "Gagal membaca struk."
      );
      setStep("review");
    }
  }

  function handleParseText() {
    if (!pastedText.trim()) return;
    const parsed = parseReceiptText(pastedText, categories);
    applyParsedReceipt(parsed);
  }

  function handleAddEmptyItem() {
    setItems((prev) => [
      ...prev,
      { id: crypto.randomUUID(), name: "", qty: 1, price: 0 },
    ]);
  }

  function handleUpdateItem(id: string, patch: Partial<ReceiptItem>) {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  }

  function handleRemoveItem(id: string) {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    const validItems = items
      .filter((it) => it.name.trim() && it.price > 0)
      .map((it) => ({ ...it, name: it.name.trim(), qty: Math.max(1, it.qty) }));
    const finalAmount = totalAmount > 0 ? totalAmount : itemsSum;
    if (finalAmount <= 0) return;

    setSaving(true);
    try {
      await onSave({
        type: "expense",
        amount: finalAmount,
        transaction_date: transactionDate,
        category_id: categoryId || null,
        description: merchant.trim() || "Belanja Struk",
        paid_by: paidBy,
        receipt_items: validItems,
      });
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
                Otomatis catat total &amp; rincian barang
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
                Arahkan kamera ke struk minimarket, resto, atau bensin. Rincian harga
                per barang dan totalnya akan terbaca otomatis.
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
            {scanError && <div className="alert warn">{scanError}</div>}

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
                  alt="Struk"
                  style={{
                    width: 52,
                    height: 52,
                    objectFit: "cover",
                    borderRadius: 12,
                    border: "1px solid var(--border)",
                  }}
                />
                <div style={{ flex: 1, fontSize: 12, color: "var(--ink-secondary)" }}>
                  Periksa rincian di struk di bawah sebelum disimpan.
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
                  placeholder="Nama toko / keterangan"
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
                  Belum ada item terbaca. Anda bisa tekan <strong>+ Tambah Item</strong>{" "}
                  atau langsung isi total struk di bawah.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {items.map((item) => (
                    <div key={item.id} className="receipt-item-edit-row">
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
                        style={{ width: 48, padding: "8px 6px", fontSize: 13, textAlign: "center" }}
                        value={item.qty}
                        onChange={(e) =>
                          handleUpdateItem(item.id, {
                            qty: Math.max(1, Number(e.target.value.replace(/[^\d]/g, "")) || 1),
                          })
                        }
                        title="Qty"
                      />
                      <div style={{ flex: 1.15 }}>
                        <CurrencyInput
                          value={item.price}
                          onChange={(price) => handleUpdateItem(item.id, { price })}
                          placeholder="0"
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
                  ))}
                </div>
              )}

              <div className="receipt-dash-divider" />

              <div className="field" style={{ marginTop: 0 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 6,
                  }}
                >
                  <label style={{ margin: 0 }}>Total Struk</label>
                  {itemsSum > 0 && itemsSum !== totalAmount && (
                    <button
                      type="button"
                      className="chip active"
                      onClick={() => setTotalAmount(itemsSum)}
                    >
                      Samakan Rincian ({formatIDR(itemsSum)})
                    </button>
                  )}
                </div>
                <CurrencyInput
                  value={totalAmount}
                  onChange={setTotalAmount}
                  required
                  placeholder="0"
                  style={{ fontSize: 20, fontWeight: 800, background: "#fff" }}
                />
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

            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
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
                disabled={saving || (totalAmount <= 0 && itemsSum <= 0)}
                style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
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
