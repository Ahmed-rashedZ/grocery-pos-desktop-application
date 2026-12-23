import { useMemo, useState } from "react";
import {
  Truck,
  Plus,
  Trash2,
  X,
  Banknote,
  CreditCard,
  CheckCircle2,
} from "lucide-react";
import {
  PurchaseInvoice,
  PurchaseItem,
  Store,
  STORE_STORAGE_KEY,
  api,
  demo,
  desktop,
  money,
  round,
} from "./data";
import { migrateStore } from "./utils/inventory";
import { todayISO } from "./utils/expenses";
import { formatQty, isWeighted, roundQty } from "./utils/weight";
import {
  calcPurchaseTotals,
  createPurchaseInStore,
  getPurchaseRemaining,
  payPurchaseSupplierInStore,
  summarizePurchasesInRange,
} from "./utils/purchases";

type Props = {
  db: Store;
  user: string;
  onUpdateStore: (next: Store) => void;
  notify: (t: string) => void;
};

export default function PurchasesPanel({
  db,
  user,
  onUpdateStore,
  notify,
}: Props) {
  const [newOpen, setNewOpen] = useState(false);
  const [supplierName, setSupplierName] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invDate, setInvDate] = useState(() => todayISO());
  const [note, setNote] = useState("");
  const [items, setItems] = useState<PurchaseItem[]>([]);
  const [pickProductId, setPickProductId] = useState<number>(0);
  const [pickMode, setPickMode] = useState<"piece" | "box" | "weight">("piece");
  const [pickQty, setPickQty] = useState("1");
  const [pickCost, setPickCost] = useState("");
  const [payStatus, setPayStatus] = useState<"cash" | "credit" | "partial">("cash");
  const [paidNow, setPaidNow] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "card">("cash");
  const [recordExpense, setRecordExpense] = useState(true);
  const [payingInv, setPayingInv] = useState<PurchaseInvoice | null>(null);
  const [supPayAmount, setSupPayAmount] = useState("");
  const [supPayMethod, setSupPayMethod] = useState<"cash" | "card">("cash");
  const [supPayNote, setSupPayNote] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  const products = useMemo(
    () => db.products.filter((p) => !p.hidden),
    [db.products],
  );
  const purchases = db.purchases ?? [];
  const allSummary = useMemo(
    () => summarizePurchasesInRange(purchases, {}),
    [purchases],
  );
  const supplierNames = useMemo(() => {
    const s = new Set<string>();
    purchases.forEach((p) => s.add(p.supplierName));
    return Array.from(s);
  }, [purchases]);

  const draftTotals = useMemo(() => calcPurchaseTotals(items), [items]);
  const selectedProd = products.find((p) => p.id === pickProductId) ?? null;

  function selectProduct(id: number) {
    setPickProductId(id);
    const p = products.find((x) => x.id === id);
    if (!p) return;
    if (isWeighted(p)) {
      setPickMode("weight");
      setPickCost(String(p.cost || ""));
    } else if (p.boxSize && p.boxSize > 1) {
      setPickMode("box");
      setPickCost(String(p.boxCost || round(p.cost * p.boxSize) || ""));
    } else {
      setPickMode("piece");
      setPickCost(String(p.cost || ""));
    }
  }

  function addLine() {
    setError("");
    if (!selectedProd) return setError("اختر صنفاً أولاً");
    const qty = Number(pickQty);
    const enteredCost = Number(pickCost);
    if (!Number.isFinite(qty) || qty <= 0) {
      return setError("أدخل كمية صحيحة أكبر من صفر");
    }
    if (!Number.isFinite(enteredCost) || enteredCost < 0) {
      return setError("أدخل سعر جملة صحيحاً");
    }
    const weighted = isWeighted(selectedProd);
    const boxSize =
      !weighted && pickMode === "box" && selectedProd.boxSize && selectedProd.boxSize > 1
        ? selectedProd.boxSize
        : 0;
    const totalUnits = weighted
      ? roundQty(qty)
      : boxSize > 1
        ? Math.round(qty) * boxSize
        : Math.round(qty);
    const lineTotal = round(qty * enteredCost);
    const unitCost = totalUnits > 0 ? round(lineTotal / totalUnits) : 0;

    setItems((prev) => [
      ...prev,
      {
        productId: selectedProd.id,
        name: selectedProd.name,
        unit: weighted ? "weight" : "piece",
        mode: weighted ? "weight" : boxSize > 1 ? "box" : "piece",
        ...(boxSize > 1 ? { boxSize } : {}),
        qtyEntered: qty,
        totalUnits,
        unitCost,
        lineTotal,
      },
    ]);
    setPickQty("1");
  }

  async function submitPurchase() {
    setError("");
    if (!supplierName.trim()) return setError("أدخل اسم المورد أو محل الجملة");
    if (!items.length) return setError("أضف صنفاً واحداً على الأقل للفاتورة");
    const total = draftTotals.total;
    const actualPaid =
      payStatus === "cash"
        ? total
        : payStatus === "credit"
          ? 0
          : Number(paidNow || 0);
    if (!Number.isFinite(actualPaid) || actualPaid < 0 || actualPaid > total) {
      return setError(`المبلغ المدفوع يجب أن يكون بين 0 و ${money(total)}`);
    }
    setWorking(true);
    try {
      const payload = {
        invoiceNo: invoiceNo.trim(),
        supplierName: supplierName.trim(),
        supplierPhone: supplierPhone.trim(),
        date: invDate,
        items,
        paidNow: actualPaid,
        paymentMethod: payMethod,
        recordAsExpense: recordExpense,
        note: note.trim(),
      };
      if (desktop) {
        const res = await api().create_purchase_invoice(payload);
        if (!res?.ok) return setError(res?.error || "تعذّر حفظ فاتورة المشتريات");
        onUpdateStore(migrateStore(res.state, demo));
      } else {
        const res = createPurchaseInStore(db, { ...payload, user });
        if (!res.ok) return setError(res.error);
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
      }
      setNewOpen(false);
      setSupplierName("");
      setSupplierPhone("");
      setInvoiceNo("");
      setNote("");
      setItems([]);
      setPaidNow("");
      notify("تم حفظ فاتورة المشتريات وتحديث المخزون وتكلفة الشراء تلقائياً");
    } catch (err) {
      console.error("create_purchase_invoice failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      setError(`حدث خطأ أثناء الحفظ: ${detail}`);
    } finally {
      setWorking(false);
    }
  }

  async function submitSupplierPay() {
    if (!payingInv) return;
    setError("");
    const amt = Number(supPayAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return setError("أدخل مبلغ سداد صحيحاً أكبر من صفر");
    }
    setWorking(true);
    try {
      const payload = {
        purchaseId: payingInv.id,
        amount: amt,
        method: supPayMethod,
        recordAsExpense: true,
        note: supPayNote.trim(),
      };
      if (desktop) {
        const res = await api().pay_supplier_invoice(payload);
        if (!res?.ok) return setError(res?.error || "تعذّر تسجيل السداد");
        onUpdateStore(migrateStore(res.state, demo));
      } else {
        const res = payPurchaseSupplierInStore(db, { ...payload, user });
        if (!res.ok) return setError(res.error);
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
      }
      setPayingInv(null);
      setSupPayAmount("");
      setSupPayNote("");
      notify("تم تسجيل سداد المورد بنجاح");
    } catch (err) {
      console.error("pay_supplier_invoice failed:", err);
      setError("حدث خطأ أثناء تسجيل السداد");
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="manager">
      <div className="heading">
        <h1>فواتير المشتريات (الجملة والتوريد)</h1>
        <button
          className="primary"
          onClick={() => {
            setError("");
            setNewOpen(true);
            if (!pickProductId && products.length) selectProduct(products[0].id);
          }}
        >
          <Plus />
          فاتورة شراء جديدة
        </button>
      </div>

      <div className="metrics alert-metrics">
        <div className="metric-card">
          <span>عدد فواتير المشتريات</span>
          <h2>{allSummary.count}</h2>
        </div>
        <div className="metric-card">
          <span>إجمالي المشتريات</span>
          <h2>{money(allSummary.totalSpend)}</h2>
        </div>
        <div className="metric-card">
          <span>المدفوع للموردين</span>
          <h2 className="green">{money(allSummary.totalPaid)}</h2>
        </div>
        <div className={"metric-card " + (allSummary.totalPayable > 0 ? "is-danger" : "")}>
          <span>ذمم للموردين (آجل متبقي)</span>
          <h2 className={allSummary.totalPayable > 0 ? "red" : ""}>
            {money(allSummary.totalPayable)}
          </h2>
        </div>
      </div>

      <div className="tablebox">
        {purchases.length === 0 ? (
          <div className="empty-analytics">
            لا توجد فواتير مشتريات مسجلة بعد. اضغط «فاتورة شراء جديدة» لتوريد
            البضاعة وتحديث المخزون وتكلفة الشراء تلقائياً.
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>رقم الفاتورة</th>
                <th>المورد</th>
                <th>التاريخ</th>
                <th>عدد البنود</th>
                <th>الإجمالي</th>
                <th>المدفوع / المتبقي</th>
                <th>الحالة</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {purchases.map((inv) => {
                const rem = getPurchaseRemaining(inv);
                return (
                  <tr key={inv.id}>
                    <td>
                      <strong dir="ltr">{inv.invoiceNo}</strong>
                    </td>
                    <td>
                      <strong>{inv.supplierName}</strong>
                      {inv.supplierPhone && (
                        <small dir="ltr" className="block-note">
                          {inv.supplierPhone}
                        </small>
                      )}
                    </td>
                    <td dir="ltr">{inv.date}</td>
                    <td>{inv.items.length} صنف</td>
                    <td>
                      <b>{money(inv.total)}</b>
                    </td>
                    <td>
                      <span className="green">{money(inv.paid)}</span>
                      {rem > 0 && (
                        <small className="block-note red">
                          متبقي: {money(rem)}
                        </small>
                      )}
                    </td>
                    <td>
                      <span
                        className={
                          "status-pill " +
                          (inv.paymentStatus === "paid"
                            ? "is-ok"
                            : inv.paymentStatus === "partial"
                              ? "is-soon"
                              : "is-expired")
                        }
                      >
                        {inv.paymentStatus === "paid"
                          ? "مدفوعة"
                          : inv.paymentStatus === "partial"
                            ? "جزئية"
                            : "آجلة"}
                      </span>
                    </td>
                    <td>
                      {rem > 0.004 && (
                        <button
                          type="button"
                          className="mini-btn is-pay-trigger"
                          onClick={() => {
                            setPayingInv(inv);
                            setSupPayAmount(rem.toFixed(2));
                            setError("");
                          }}
                        >
                          سداد للمورد
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {newOpen && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) setNewOpen(false);
          }}
        >
          <div className="dialog dialog-wizard dialog-debts">
            <div className="heading">
              <h2>
                <Truck size={20} /> فاتورة مشتريات / توريد جديدة
              </h2>
              <button type="button" onClick={() => setNewOpen(false)}>
                <X />
              </button>
            </div>
            <div className="debt-tab-pane">
              <div className="grid-2">
                <label>
                  اسم المورد / محل الجملة
                  <input
                    list="suppliers-list"
                    placeholder="مثال: شركة النور للجملة"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                  />
                  <datalist id="suppliers-list">
                    {supplierNames.map((n) => (
                      <option key={n} value={n} />
                    ))}
                  </datalist>
                </label>
                <label>
                  رقم هاتف المورد (اختياري)
                  <input
                    dir="ltr"
                    placeholder="09xxxxxxxx"
                    value={supplierPhone}
                    onChange={(e) => setSupplierPhone(e.target.value)}
                  />
                </label>
              </div>
              <div className="grid-2">
                <label>
                  رقم فاتورة المورد (اختياري)
                  <input
                    dir="ltr"
                    placeholder="تلقائي إن تُرك فارغاً"
                    value={invoiceNo}
                    onChange={(e) => setInvoiceNo(e.target.value)}
                  />
                </label>
                <label>
                  تاريخ الفاتورة
                  <input
                    type="date"
                    value={invDate}
                    onChange={(e) => setInvDate(e.target.value)}
                  />
                </label>
              </div>

              <div className="purchase-adder">
                <strong>إضافة صنف للفاتورة</strong>
                <div className="grid-2">
                  <select
                    value={pickProductId}
                    onChange={(e) => selectProduct(Number(e.target.value))}
                  >
                    <option value={0}>— اختر الصنف —</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {isWeighted(p)
                          ? " (كجم)"
                          : p.boxSize && p.boxSize > 1
                            ? ` (صندوق ×${p.boxSize})`
                            : ""}
                      </option>
                    ))}
                  </select>
                  {selectedProd && !isWeighted(selectedProd) && selectedProd.boxSize && selectedProd.boxSize > 1 ? (
                    <div className="seg-group">
                      <button
                        type="button"
                        className={pickMode === "piece" ? "is-active" : ""}
                        onClick={() => {
                          setPickMode("piece");
                          setPickCost(String(selectedProd.cost || ""));
                        }}
                      >
                        قطعة
                      </button>
                      <button
                        type="button"
                        className={pickMode === "box" ? "is-active" : ""}
                        onClick={() => {
                          setPickMode("box");
                          setPickCost(
                            String(
                              selectedProd.boxCost ||
                                round(selectedProd.cost * (selectedProd.boxSize || 1)) ||
                                "",
                            ),
                          );
                        }}
                      >
                        صندوق (×{selectedProd.boxSize})
                      </button>
                    </div>
                  ) : (
                    <span className="status-pill is-none">
                      {selectedProd && isWeighted(selectedProd) ? "بالوزن (كجم)" : "بالقطعة"}
                    </span>
                  )}
                </div>
                <div className="grid-3">
                  <label>
                    {pickMode === "weight"
                      ? "الوزن (كجم)"
                      : pickMode === "box"
                        ? "عدد الصناديق"
                        : "الكمية (قطعة)"}
                    <input
                      type="number"
                      min="0.001"
                      step={pickMode === "weight" ? "0.001" : "1"}
                      value={pickQty}
                      onChange={(e) => setPickQty(e.target.value)}
                    />
                  </label>
                  <label>
                    {pickMode === "box"
                      ? "سعر شراء الصندوق"
                      : pickMode === "weight"
                        ? "سعر شراء الكيلو"
                        : "سعر شراء القطعة"}
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={pickCost}
                      onChange={(e) => setPickCost(e.target.value)}
                    />
                  </label>
                  <button type="button" className="secondary" onClick={addLine}>
                    <Plus size={16} /> إضافة
                  </button>
                </div>
              </div>

              {items.length > 0 && (
                <table className="debt-pay-table">
                  <thead>
                    <tr>
                      <th>الصنف</th>
                      <th>الكمية المضافة</th>
                      <th>تكلفة الوحدة الجديدة</th>
                      <th>الإجمالي</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((it, idx) => (
                      <tr key={idx}>
                        <td>{it.name}</td>
                        <td>
                          {formatQty(it.totalUnits, it.unit)}
                          {it.mode === "box" && (
                            <small className="block-note">
                              ({it.qtyEntered} صندوق × {it.boxSize})
                            </small>
                          )}
                        </td>
                        <td>{money(it.unitCost)}</td>
                        <td>
                          <b>{money(it.lineTotal)}</b>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="mini-btn is-danger-btn"
                            onClick={() =>
                              setItems(items.filter((_, i) => i !== idx))
                            }
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <div className="debt-pay-box">
                <div className="flex items-center justify-between">
                  <strong>إجمالي الفاتورة: {money(draftTotals.total)}</strong>
                  <div className="seg-group">
                    {(
                      [
                        ["cash", "نقدي (مدفوعة)"],
                        ["partial", "دفع جزئي"],
                        ["credit", "آجل (ذمة مورد)"],
                      ] as const
                    ).map(([v, lbl]) => (
                      <button
                        key={v}
                        type="button"
                        className={payStatus === v ? "is-active" : ""}
                        onClick={() => setPayStatus(v)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
                {payStatus === "partial" && (
                  <label>
                    المبلغ المدفوع الآن للمورد (د.ل)
                    <input
                      type="number"
                      min="0"
                      max={draftTotals.total}
                      step="0.01"
                      value={paidNow}
                      onChange={(e) => setPaidNow(e.target.value)}
                    />
                  </label>
                )}
                {payStatus !== "credit" && (
                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="seg-group">
                      <button
                        type="button"
                        className={payMethod === "cash" ? "is-active" : ""}
                        onClick={() => setPayMethod("cash")}
                      >
                        <Banknote size={14} /> كاش
                      </button>
                      <button
                        type="button"
                        className={payMethod === "card" ? "is-active" : ""}
                        onClick={() => setPayMethod("card")}
                      >
                        <CreditCard size={14} /> بطاقة
                      </button>
                    </div>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={recordExpense}
                        onChange={(e) => setRecordExpense(e.target.checked)}
                      />
                      تسجيل المبلغ المدفوع في سجل المصروفات (مشتريات جملة)
                    </label>
                  </div>
                )}
                <input
                  placeholder="ملاحظات على فاتورة الشراء (اختياري)"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>

              {error && <div className="status-banner is-error">{error}</div>}
              <button
                type="button"
                className="primary"
                disabled={working}
                onClick={submitPurchase}
              >
                <CheckCircle2 size={18} />
                {working
                  ? "جاري الحفظ..."
                  : "حفظ الفاتورة وتحديث المخزون والتكلفة"}
              </button>
            </div>
          </div>
        </div>
      )}

      {payingInv && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) setPayingInv(null);
          }}
        >
          <div className="dialog dialog-medium">
            <div className="heading">
              <h2>سداد للمورد: {payingInv.supplierName}</h2>
              <button type="button" onClick={() => setPayingInv(null)}>
                <X />
              </button>
            </div>
            <small>
              فاتورة {payingInv.invoiceNo} • المتبقي:{" "}
              <b className="red">{money(getPurchaseRemaining(payingInv))}</b>
            </small>
            <div className="grid-2">
              <label>
                المبلغ المدفوع (د.ل)
                <input
                  autoFocus
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={supPayAmount}
                  onChange={(e) => setSupPayAmount(e.target.value)}
                />
              </label>
              <label>
                الوسيلة
                <select
                  value={supPayMethod}
                  onChange={(e) =>
                    setSupPayMethod(e.target.value as "cash" | "card")
                  }
                >
                  <option value="cash">كاش</option>
                  <option value="card">بطاقة</option>
                </select>
              </label>
            </div>
            <input
              placeholder="ملاحظة (اختياري)"
              value={supPayNote}
              onChange={(e) => setSupPayNote(e.target.value)}
            />
            {error && <div className="status-banner is-error">{error}</div>}
            <button
              type="button"
              className="primary"
              disabled={working}
              onClick={submitSupplierPay}
            >
              تأكيد السداد
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
