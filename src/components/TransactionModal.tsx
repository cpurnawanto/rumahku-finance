import { useEffect, useState, type FormEvent } from "react";
import { Plus, Receipt, Trash2, X } from "lucide-react";
import type {
  Category,
  HouseholdMember,
  ReceiptItem,
  Transaction,
  TransactionDraft,
  TransactionType,
} from "../domain";
import { formatIDR } from "../money";
import { todayISO } from "../lib/finance";
import { CurrencyInput } from "./CurrencyInput";

interface TransactionModalProps {
  open: boolean;
  categories: Category[];
  members: HouseholdMember[];
  currentUserId: string;
  editing: Transaction | null;
  onClose: () => void;
  onSave: (draft: TransactionDraft, existing: Transaction | null) => Promise<void>;
  onDelete: (tx: Transaction) => Promise<void>;
}

export function TransactionModal({
  open,
  categories,
  members,
  currentUserId,
  editing,
  onClose,
  onSave,
  onDelete,
}: TransactionModalProps) {
  const [type, setType] = useState<TransactionType>("expense");
  const [numericAmount, setNumericAmount] = useState(0);
  const [transactionDate, setTransactionDate] = useState(todayISO());
  const [categoryId, setCategoryId] = useState<string>("");
  const [description, setDescription] = useState("");
  const [paidBy, setPaidBy] = useState(currentUserId);
  const [receiptItems, setReceiptItems] = useState<ReceiptItem[]>([]);
  const [saving, setSaving] = useState(false);

  const filteredCategories = categories.filter(
    (c) => c.is_active && c.type === (type === "income" ? "income" : "expense")
  );

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setType(editing.type);
      setNumericAmount(editing.amount);
      setTransactionDate(editing.transaction_date);
      setCategoryId(editing.category_id ?? "");
      setDescription(editing.description);
      setPaidBy(editing.paid_by);
      setReceiptItems(editing.receipt_items ?? []);
    } else {
      setType("expense");
      setNumericAmount(0);
      setTransactionDate(todayISO());
      const firstExpense = categories.find((c) => c.is_active && c.type === "expense");
      setCategoryId(firstExpense?.id ?? "");
      setDescription("");
      setPaidBy(currentUserId);
      setReceiptItems([]);
    }
  }, [open, editing, categories, currentUserId]);

  if (!open) return null;

  const currentUserName =
    members.find((m) => m.user_id === currentUserId)?.display_name ?? "Anda";

  function handleTypeChange(nextType: TransactionType) {
    setType(nextType);
    if (nextType === "transfer") {
      setCategoryId("");
      return;
    }
    const matching = categories.filter((c) => c.is_active && c.type === nextType);
    if (!matching.some((c) => c.id === categoryId)) {
      setCategoryId(matching[0]?.id ?? "");
    }
  }

  function addQuickAmount(delta: number) {
    setNumericAmount((prev) => prev + delta);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (numericAmount <= 0) return;
    setSaving(true);
    try {
      const cleanItems = receiptItems
        .filter((it) => it.name.trim() && it.price > 0)
        .map((it) => ({ ...it, name: it.name.trim(), qty: Math.max(1, it.qty) }));
      await onSave(
        {
          type,
          amount: numericAmount,
          transaction_date: transactionDate,
          category_id: type === "transfer" ? null : categoryId || null,
          description: description.trim() || (type === "transfer" ? "Transfer internal" : ""),
          paid_by: paidBy,
          receipt_items: cleanItems,
        },
        editing
      );
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteClick() {
    if (!editing) return;
    setSaving(true);
    try {
      await onDelete(editing);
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
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
            {editing ? "Edit Transaksi" : "Catat Transaksi"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            style={{
              width: 34,
              height: 34,
              borderRadius: "50%",
              border: "none",
              background: "var(--surface-muted)",
              display: "grid",
              placeItems: "center",
              cursor: "pointer",
            }}
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="segmented">
            <button
              type="button"
              className={type === "expense" ? "active" : ""}
              onClick={() => handleTypeChange("expense")}
            >
              Pengeluaran
            </button>
            <button
              type="button"
              className={type === "income" ? "active" : ""}
              onClick={() => handleTypeChange("income")}
            >
              Pemasukan
            </button>
            <button
              type="button"
              className={type === "transfer" ? "active" : ""}
              onClick={() => handleTypeChange("transfer")}
            >
              Transfer
            </button>
          </div>

          {type === "transfer" && (
            <div className="alert info" style={{ marginTop: 12, marginBottom: 0 }}>
              Transfer internal (seperti <strong>saving</strong>, <strong>tf bila</strong>,{" "}
              <strong>tf candra</strong>) tidak menambah atau mengurangi Saldo Akhir
              keluarga.
            </div>
          )}

          <div className="field">
            <label>Nominal (Rupiah)</label>
            <CurrencyInput
              value={numericAmount}
              onChange={setNumericAmount}
              required
              placeholder="Contoh: 150.000"
              style={{ fontSize: 22, fontWeight: 700 }}
            />
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginTop: 6,
                gap: 6,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                {numericAmount > 0 ? formatIDR(numericAmount) : "Rp0"}
              </span>
              <div style={{ display: "flex", gap: 6 }}>
                {[50_000, 100_000, 500_000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    className="chip"
                    onClick={() => addQuickAmount(v)}
                  >
                    +{v / 1000}rb
                  </button>
                ))}
              </div>
            </div>
          </div>

          {type !== "transfer" && (
            <div className="field">
              <label>Kategori</label>
              <div className="pill-row">
                {filteredCategories.map((cat) => (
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
          )}

          <div className="field">
            <label>
              {type === "income" ? "Diterima oleh (Pembayar/Pemilik)" : "Dibayar oleh"}
            </label>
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
            <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 5 }}>
              Dicatat oleh: <strong>{editing ? members.find((m) => m.user_id === editing.created_by)?.display_name ?? currentUserName : currentUserName}</strong>{" "}
              (tetap terpisah dari identitas pembayar)
            </div>
          </div>

          <div className="field">
            <label>Tanggal Transaksi</label>
            <input
              className="input"
              type="date"
              required
              value={transactionDate}
              onChange={(e) => setTransactionDate(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Keterangan</label>
            <input
              className="input"
              type="text"
              placeholder={
                type === "transfer"
                  ? "Contoh: Transfer tabungan / tf Bila"
                  : "Contoh: Belanja sayur mingguan"
              }
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {type === "expense" && (
            <div className="field">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 6,
                }}
              >
                <label style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <Receipt size={13} />
                  Rincian Struk ({receiptItems.length})
                </label>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() =>
                    setReceiptItems((prev) => [
                      ...prev,
                      { id: crypto.randomUUID(), name: "", qty: 1, price: 0 },
                    ])
                  }
                >
                  <Plus size={12} style={{ verticalAlign: "middle" }} /> Tambah Barang
                </button>
              </div>
              {receiptItems.length > 0 && (
                <div className="receipt-cream-card" style={{ padding: 12 }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    {receiptItems.map((item) => (
                      <div key={item.id} className="receipt-item-edit-row">
                        <input
                          className="input"
                          style={{ flex: 1.4, padding: "7px 9px", fontSize: 12 }}
                          placeholder="Nama barang"
                          value={item.name}
                          onChange={(e) =>
                            setReceiptItems((prev) =>
                              prev.map((x) =>
                                x.id === item.id ? { ...x, name: e.target.value } : x
                              )
                            )
                          }
                        />
                        <input
                          className="input tabular"
                          inputMode="numeric"
                          style={{ width: 42, padding: "7px 4px", fontSize: 12, textAlign: "center" }}
                          value={item.qty}
                          onChange={(e) =>
                            setReceiptItems((prev) =>
                              prev.map((x) =>
                                x.id === item.id
                                  ? {
                                      ...x,
                                      qty: Math.max(
                                        1,
                                        Number(e.target.value.replace(/[^\d]/g, "")) || 1
                                      ),
                                    }
                                  : x
                              )
                            )
                          }
                        />
                        <div style={{ flex: 1.15 }}>
                          <CurrencyInput
                            value={item.price}
                            onChange={(price) =>
                              setReceiptItems((prev) =>
                                prev.map((x) => (x.id === item.id ? { ...x, price } : x))
                              )
                            }
                            style={{ padding: "7px 8px 7px 32px", fontSize: 12 }}
                          />
                        </div>
                        <button
                          type="button"
                          className="icon-trash-btn"
                          onClick={() =>
                            setReceiptItems((prev) => prev.filter((x) => x.id !== item.id))
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
            {editing && (
              <button
                type="button"
                className="btn-danger"
                onClick={handleDeleteClick}
                disabled={saving}
                title="Hapus transaksi (soft delete)"
              >
                <Trash2 size={16} />
              </button>
            )}
            <button
              type="submit"
              className="btn-primary"
              disabled={saving || numericAmount <= 0}
            >
              {saving ? "Menyimpan..." : editing ? "Simpan Perubahan" : "Simpan Transaksi"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
