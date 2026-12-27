import { useCreditHistory } from "./useCreditHistory";
import { useMemo, useRef, useState } from "react";
import { TouchKeyboardButton } from "./TouchKeyboard";
import {
  BookUser,
  Plus,
  Search,
  Banknote,
  CreditCard,
  X,
  Phone,
  CheckCircle2,
  Pencil,
  Trash2,
  History,
  FileText,
  Wallet,
  ShieldAlert,
} from "lucide-react";
import {
  DebtPayment,
  Sale,
  Shift,
  Store,
  STORE_STORAGE_KEY,
  api,
  dateText,
  demo,
  desktop,
  invoice,
  money,
} from "./data";
import { migrateStore } from "./utils/inventory";
import {
  addCustomerInStore,
  deleteDebtPaymentInStore,
  editDebtPaymentInStore,
  getCustomerDebtSummaries,
  getTotalDebtTotals,
  recordDebtPaymentInStore,
} from "./utils/debts";

type Props = {
  db: Store;
  user: string;
  admin: boolean;
  activeShift: Shift | null;
  onUpdateStore: (next: Store) => void;
  notify: (t: string) => void;
  openReceipt: (s: Sale) => void;
};

type DetailTab = "summary" | "payments" | "history";

export default function DebtsPanel({
  db,
  user,
  admin,
  activeShift,
  onUpdateStore,
  notify,
  openReceipt,
}: Props) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "owing" | "settled">("all");
  const [selectedCustId, setSelectedCustId] = useState<number | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("summary");
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newNote, setNewNote] = useState("");
  const [paySaleId, setPaySaleId] = useState<number | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "card">("cash");
  const [payNote, setPayNote] = useState("");
  const [payError, setPayError] = useState("");
  const [paySuccess, setPaySuccess] = useState("");
  const [editingPayment, setEditingPayment] = useState<DebtPayment | null>(null);
  const [editPayAmount, setEditPayAmount] = useState("");
  const [editPayMethod, setEditPayMethod] = useState<"cash" | "card">("cash");
  const [editPayNote, setEditPayNote] = useState("");
  const [editPayReason, setEditPayReason] = useState("");
  const [editPayError, setEditPayError] = useState("");
  const [deletingPayment, setDeletingPayment] = useState<DebtPayment | null>(null);
  const [delPayReason, setDelPayReason] = useState("");
  const [delPayError, setDelPayError] = useState("");
  const [addError, setAddError] = useState("");
  const [working, setWorking] = useState(false);
  const payAmountInputRef = useRef<HTMLInputElement>(null);

  const history = useCreditHistory(db);
  const summaries = useMemo(
    () => getCustomerDebtSummaries(db.customers, history.rows, db.debtPayments),
    [db.customers, history.rows, db.debtPayments],
  );
  const totals = useMemo(() => getTotalDebtTotals(summaries), [summaries]);

  const visible = useMemo(() => {
    const term = query.trim();
    return summaries.filter((r) => {
      if (filterMode === "owing" && r.balance <= 0.004) return false;
      if (filterMode === "settled" && r.balance > 0.004) return false;
      if (
        term &&
        !r.customer.name.includes(term) &&
        !(r.customer.phone && r.customer.phone.includes(term))
      ) {
        return false;
      }
      return true;
    });
  }, [summaries, query, filterMode]);

  const activeSummary = useMemo(
    () =>
      selectedCustId !== null
        ? summaries.find((r) => r.customer.id === selectedCustId) ?? null
        : null,
    [summaries, selectedCustId],
  );

  const customerAuditEntries = useMemo(() => {
    if (!activeSummary) return [];
    return (db.debtAuditLog ?? []).filter(
      (e) => e.customerId === activeSummary.customer.id,
    );
  }, [db.debtAuditLog, activeSummary]);

  function openCustomer(custId: number, initialTab: DetailTab = "summary", prefillBalance = 0) {
    setSelectedCustId(custId);
    setDetailTab(initialTab);
    setPaySaleId(null);
    setPayAmount(prefillBalance > 0 ? prefillBalance.toFixed(2) : "");
    setPayNote("");
    setPayError("");
    setPaySuccess("");
  }

  function jumpToPayInvoice(saleId: number, remaining: number) {
    setPaySaleId(saleId);
    setPayAmount(remaining.toFixed(2));
    setPayError("");
    setPaySuccess("");
    setDetailTab("payments");
    window.setTimeout(() => {
      payAmountInputRef.current?.focus();
      payAmountInputRef.current?.select();
    }, 60);
  }

  async function submitNewCustomer() {
    setAddError("");
    if (!newName.trim()) {
      const msg = "أدخل اسم الزبون";
      setAddError(msg);
      return notify(msg);
    }
    setWorking(true);
    try {
      if (desktop) {
        const res = await api().add_customer({
          name: newName.trim(),
          phone: newPhone.trim(),
          note: newNote.trim(),
        });
        if (!res?.ok) {
          const err = res?.error || "تعذّر إضافة الزبون";
          setAddError(err);
          return notify(err);
        }
        onUpdateStore(migrateStore(res.state, demo));
        openCustomer(res.customer.id, "summary");
      } else {
        const res = addCustomerInStore(db, {
          name: newName.trim(),
          phone: newPhone.trim(),
          note: newNote.trim(),
        });
        if (!res.ok) {
          setAddError(res.error);
          return notify(res.error);
        }
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
        openCustomer(res.customer.id, "summary");
      }
      setNewName("");
      setNewPhone("");
      setNewNote("");
      setAddOpen(false);
      notify("تمت إضافة ملف الزبون بنجاح");
    } catch (err) {
      console.error("add_customer failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      const msg = `حدث خطأ أثناء إضافة الزبون: ${detail}`;
      setAddError(msg);
      notify(msg);
    } finally {
      setWorking(false);
    }
  }

  const maxPayable = activeSummary
    ? paySaleId
      ? activeSummary.invoices.find((x) => x.sale.id === paySaleId)?.remaining ?? 0
      : activeSummary.balance
    : 0;

  async function submitPayment() {
    setPayError("");
    setPaySuccess("");
    if (!activeSummary) {
      const msg = "لم يتم تحديد حساب الزبون";
      setPayError(msg);
      return notify(msg);
    }
    if (!activeShift) return notify("افتح وردية باسم حسابك قبل تسجيل الدفعة");
    const trimmed = payAmount.trim();
    const amt = trimmed === "" ? NaN : Number(trimmed);
    if (!Number.isFinite(amt) || amt <= 0) {
      const msg = "أدخل مبلغ دفعة صحيحاً أكبر من صفر";
      setPayError(msg);
      payAmountInputRef.current?.focus();
      return notify(msg);
    }
    if (Math.round(amt * 100) > Math.round(maxPayable * 100)) {
      const msg = `المبلغ (${money(amt)}) يتجاوز الرصيد المستحق (${money(maxPayable)})`;
      setPayError(msg);
      payAmountInputRef.current?.focus();
      return notify(msg);
    }
    setWorking(true);
    try {
      if (desktop) {
        const res = await api().record_debt_payment({
          customerId: activeSummary.customer.id,
          amount: amt,
          method: payMethod,
          ...(paySaleId !== null ? { saleId: paySaleId } : {}),
          ...(activeShift?.id ? { shiftId: activeShift.id } : {}),
          note: payNote.trim(),
        });
        if (!res?.ok) {
          const err = res?.error || "تعذّر تسجيل الدفعة في قاعدة البيانات";
          setPayError(err);
          return notify(err);
        }
        onUpdateStore(migrateStore(res.state, demo));
      } else {
        const res = recordDebtPaymentInStore(db, {
          customerId: activeSummary.customer.id,
          amount: amt,
          method: payMethod,
          user,
          saleId: paySaleId,
          shiftId: activeShift?.id,
          note: payNote.trim(),
        });
        if (!res.ok) {
          setPayError(res.error);
          return notify(res.error);
        }
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
      }
      const okMsg =
        payMethod === "cash" && activeShift
          ? `تم تسجيل دفعة كاش ${money(amt)} وإضافتها تلقائياً للوردية #${activeShift.id}`
          : `تم تسجيل دفعة ${payMethod === "cash" ? "كاش" : "بطاقة"} بقيمة ${money(amt)}`;
      setPayAmount("");
      setPayNote("");
      setPaySaleId(null);
      setPaySuccess(okMsg);
      notify(okMsg);
    } catch (err) {
      console.error("record_debt_payment failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      const msg = `تعذّر حفظ الدفعة: ${detail}`;
      setPayError(msg);
      notify(msg);
    } finally {
      setWorking(false);
    }
  }

  function startEditPayment(p: DebtPayment) {
    setEditingPayment(p);
    setEditPayAmount(p.amount.toFixed(2));
    setEditPayMethod(p.method);
    setEditPayNote(p.note ?? "");
    setEditPayReason("");
    setEditPayError("");
  }

  async function submitEditPayment() {
    setEditPayError("");
    if (!editingPayment) return;
    if (!admin) {
      setEditPayError("تعديل الدفعات السابقة متاح لحساب الأدمن فقط");
      return notify("تعديل الدفعات السابقة متاح لحساب الأدمن فقط");
    }
    const amt = Number(editPayAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      const msg = "أدخل مبلغاً صحيحاً أكبر من صفر";
      setEditPayError(msg);
      return notify(msg);
    }
    if (editPayReason.trim().length < 3) {
      const msg = "اكتب سبب التعديل بوضوح (3 أحرف على الأقل)";
      setEditPayError(msg);
      return notify(msg);
    }
    setWorking(true);
    try {
      if (desktop) {
        const res = await api().edit_debt_payment({
          paymentId: editingPayment.id,
          amount: amt,
          method: editPayMethod,
          note: editPayNote.trim(),
          reason: editPayReason.trim(),
        });
        if (!res?.ok) {
          const err = res?.error || "تعذّر تعديل الدفعة";
          setEditPayError(err);
          return notify(err);
        }
        onUpdateStore(migrateStore(res.state, demo));
      } else {
        const res = editDebtPaymentInStore(db, {
          paymentId: editingPayment.id,
          amount: amt,
          method: editPayMethod,
          note: editPayNote.trim(),
          reason: editPayReason.trim(),
          user,
          isAdmin: admin,
        });
        if (!res.ok) {
          setEditPayError(res.error);
          return notify(res.error);
        }
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
      }
      setEditingPayment(null);
      setPaySuccess("تم تعديل الدفعة وإعادة حساب أرصدة الفواتير والوردية");
      notify("تم تعديل الدفعة بنجاح");
    } catch (err) {
      console.error("edit_debt_payment failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      const msg = `فشل تعديل الدفعة: ${detail}`;
      setEditPayError(msg);
      notify(msg);
    } finally {
      setWorking(false);
    }
  }

  function startDeletePayment(p: DebtPayment) {
    setDeletingPayment(p);
    setDelPayReason("");
    setDelPayError("");
  }

  async function submitDeletePayment() {
    setDelPayError("");
    if (!deletingPayment) return;
    if (!admin) {
      setDelPayError("حذف الدفعات السابقة متاح لحساب الأدمن فقط");
      return notify("حذف الدفعات السابقة متاح لحساب الأدمن فقط");
    }
    if (delPayReason.trim().length < 3) {
      const msg = "اكتب سبب الحذف بوضوح (3 أحرف على الأقل)";
      setDelPayError(msg);
      return notify(msg);
    }
    setWorking(true);
    try {
      if (desktop) {
        const res = await api().delete_debt_payment({
          paymentId: deletingPayment.id,
          reason: delPayReason.trim(),
        });
        if (!res?.ok) {
          const err = res?.error || "تعذّر حذف الدفعة";
          setDelPayError(err);
          return notify(err);
        }
        onUpdateStore(migrateStore(res.state, demo));
      } else {
        const res = deleteDebtPaymentInStore(db, {
          paymentId: deletingPayment.id,
          reason: delPayReason.trim(),
          user,
          isAdmin: admin,
        });
        if (!res.ok) {
          setDelPayError(res.error);
          return notify(res.error);
        }
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
      }
      setDeletingPayment(null);
      setPaySuccess("تم حذف الدفعة وإرجاع قيمتها إلى رصيد الفواتير والزبون");
      notify("تم حذف الدفعة بنجاح");
    } catch (err) {
      console.error("delete_debt_payment failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      const msg = `فشل حذف الدفعة: ${detail}`;
      setDelPayError(msg);
      notify(msg);
    } finally {
      setWorking(false);
    }
  }

  function getShiftTag(shiftId?: number) {
    if (!shiftId) return null;
    const sh = (db.shifts ?? []).find((s) => s.id === shiftId);
    if (!sh) return `وردية #${shiftId}`;
    return sh.status === "closed"
      ? `وردية مغلقة #${shiftId} (سيُعاد حسابها وتوثيق التعديل)`
      : `وردية مفتوحة #${shiftId} (تُحدّث تلقائياً)`;
  }

  async function showInvoice(sale: Sale) {
    if (!desktop || sale.items.length) return openReceipt(sale);
    try {
      const result = await api().query_sales({query:String(sale.id), limit:1});
      if (result?.items?.[0]?.id === sale.id) return openReceipt(result.items[0]);
    } catch {
      // Leave the debt screen open if the archive cannot be read.
    }
    notify("تعذّر تحميل تفاصيل الفاتورة");
  }

  if (history.status) return <p role="status">{history.status}</p>;
  return (
    <section className="manager">
      <div className="heading">
        <h1>الديون والذمم</h1>
        <button
          className="primary"
          onClick={() => {
            setAddError("");
            setAddOpen(true);
          }}
        >
          <Plus />
          إضافة زبون
        </button>
      </div>

      <div className="metrics alert-metrics">
        <div className={"metric-card " + (totals.totalBalance > 0 ? "is-danger" : "")}>
          <span>إجمالي الديون المتبقية</span>
          <h2 className={totals.totalBalance > 0 ? "red" : "green"}>
            {money(totals.totalBalance)}
          </h2>
          <small>{totals.debtorsCount} زبون عليه رصيد</small>
        </div>
        <div className="metric-card">
          <span>إجمالي الفواتير الآجلة</span>
          <h2>{money(totals.totalCredit)}</h2>
          <small>{summaries.length} ملف زبون</small>
        </div>
        <div className="metric-card">
          <span>إجمالي المدفوع (المحصّل)</span>
          <h2 className="green">{money(totals.totalPaid)}</h2>
          <small>شامل الدفعات الجزئية والكاملة</small>
        </div>
        <div className="metric-card">
          <span>الوردية الحالية لتحصيل الكاش</span>
          <h2>{activeShift ? `#${activeShift.id}` : "غير مفتوحة"}</h2>
          <small>
            {activeShift
              ? "دفعات الكاش تُضاف تلقائياً للصندوق"
              : "افتح وردية لتسجيل الكاش في الدرج"}
          </small>
        </div>
      </div>

      <div className="filters">
        <label className="search">
          <Search />
          <input
            placeholder="ابحث باسم الزبون أو رقم الهاتف..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <TouchKeyboardButton label="لوحة المفاتيح للبحث" />
        </label>
        {(
          [
            ["all", "الكل"],
            ["owing", "عليهم رصيد"],
            ["settled", "مسددة"],
          ] as const
        ).map(([val, label]) => (
          <button
            key={val}
            className={filterMode === val ? "primary" : "secondary"}
            onClick={() => setFilterMode(val)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="tablebox">
        {visible.length === 0 ? (
          <div className="empty-analytics">
            {summaries.length === 0
              ? "لا يوجد زبائن مسجلون بعد. يمكنك إضافة زبون هنا أو عند اختيار الدفع (آجل) من نقطة البيع."
              : "لا توجد نتائج مطابقة للبحث الحالي."}
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>الزبون</th>
                <th>رقم الهاتف</th>
                <th>إجمالي الفواتير الآجلة</th>
                <th>إجمالي المدفوع</th>
                <th>الرصيد المتبقي</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.customer.id}>
                  <td>
                    <button
                      type="button"
                      className="product-row-btn"
                      onClick={() => openCustomer(r.customer.id, "summary", r.balance)}
                    >
                      <BookUser size={18} className="green" />
                      <div>
                        <strong>{r.customer.name}</strong>
                        <small className="block-note">
                          {r.invoicesCount} فاتورة آجلة
                        </small>
                      </div>
                    </button>
                  </td>
                  <td dir="ltr">{r.customer.phone || "—"}</td>
                  <td>{money(r.totalCredit)}</td>
                  <td className="green">{money(r.totalPaid)}</td>
                  <td>
                    <b className={r.balance > 0 ? "red" : "green"}>
                      {money(r.balance)}
                    </b>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="row-action-btn"
                      onClick={() => openCustomer(r.customer.id, "summary", r.balance)}
                    >
                      التفاصيل / تسجيل دفعة
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {addOpen && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) setAddOpen(false);
          }}
        >
          <form
            className="dialog"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitNewCustomer();
            }}
          >
            <div className="heading">
              <h2>إضافة زبون جديد</h2>
              <button type="button" onClick={() => setAddOpen(false)}>
                <X />
              </button>
            </div>
            <label>
              اسم الزبون
              <input
                autoFocus
                placeholder="مثال: سالم محمد"
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  setAddError("");
                }}
              />
            </label>
            <label>
              رقم الهاتف
              <input
                dir="ltr"
                placeholder="09xxxxxxxx"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
              />
            </label>
            <label>
              ملاحظات (اختياري)
              <input
                placeholder="عنوان أو ملاحظة عن الزبون"
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
              />
            </label>
            {addError && <div className="status-banner is-error">{addError}</div>}
            <button type="submit" className="primary" disabled={working}>
              حفظ ملف الزبون
            </button>
          </form>
        </div>
      )}

      {activeSummary && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) setSelectedCustId(null);
          }}
        >
          <div className="dialog dialog-wizard dialog-debts">
            <div className="heading">
              <div>
                <h2>{activeSummary.customer.name}</h2>
                <small className="flex items-center gap-2">
                  <Phone size={13} />
                  <span dir="ltr">{activeSummary.customer.phone || "بدون رقم"}</span>
                  {activeSummary.customer.note ? ` • ${activeSummary.customer.note}` : ""}
                </small>
              </div>
              <button type="button" onClick={() => setSelectedCustId(null)}>
                <X />
              </button>
            </div>

            <div className="debt-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === "summary"}
                className={detailTab === "summary" ? "is-active" : ""}
                onClick={() => setDetailTab("summary")}
              >
                <FileText size={16} />
                ملخص الديون والفواتير
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === "payments"}
                className={detailTab === "payments" ? "is-active" : ""}
                onClick={() => {
                  setDetailTab("payments");
                  setPayError("");
                }}
              >
                <Wallet size={16} />
                الدفعات وتسجيل دفعة
                {activeSummary.payments.length > 0 && (
                  <em className="tab-count">{activeSummary.payments.length}</em>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === "history"}
                className={detailTab === "history" ? "is-active" : ""}
                onClick={() => setDetailTab("history")}
              >
                <History size={16} />
                سجل الحركات
              </button>
            </div>

            {detailTab === "summary" && (
              <div className="debt-tab-pane">
                <div className="debt-summary-strip">
                  <div>
                    <small>إجمالي الدين</small>
                    <b>{money(activeSummary.totalCredit)}</b>
                  </div>
                  <div>
                    <small>المدفوع</small>
                    <b className="green">{money(activeSummary.totalPaid)}</b>
                  </div>
                  <div className="is-balance">
                    <small>المتبقي</small>
                    <b className={activeSummary.balance > 0 ? "red" : "green"}>
                      {money(activeSummary.balance)}
                    </b>
                  </div>
                </div>

                {activeSummary.balance > 0.004 && (
                  <div className="debt-quick-cta">
                    <span>
                      الرصيد المستحق على الزبون:{" "}
                      <b className="red">{money(activeSummary.balance)}</b>
                    </span>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        setPaySaleId(null);
                        setPayAmount(activeSummary.balance.toFixed(2));
                        setPayError("");
                        setPaySuccess("");
                        setDetailTab("payments");
                        window.setTimeout(() => payAmountInputRef.current?.focus(), 60);
                      }}
                    >
                      <Wallet size={17} />
                      تسجيل دفعة جديدة
                    </button>
                  </div>
                )}

                <div className="debt-invoices-list">
                  <strong>فواتير الزبون ({activeSummary.invoices.length})</strong>
                  {activeSummary.invoices.length === 0 ? (
                    <div className="empty-inline">
                      لا توجد فواتير آجلة مسجلة لهذا الزبون بعد.
                    </div>
                  ) : (
                    activeSummary.invoices.map(({ sale, paid, remaining, status }) => (
                      <div className="debt-inv-row" key={sale.id}>
                        <div>
                          <button
                            type="button"
                            className="inline-link-btn"
                            onClick={() => showInvoice(sale)}
                          >
                            <bdi>{invoice(sale.id)}</bdi>
                          </button>
                          <small dir="ltr" className="block-note">
                            {dateText(sale.date)}
                          </small>
                        </div>
                        <div className="debt-inv-nums">
                          <small>
                            الإجمالي: <b>{money(sale.total)}</b>
                          </small>
                          <small>
                            مدفوع: <b className="green">{money(paid)}</b>
                          </small>
                          <small>
                            متبقي:{" "}
                            <b className={remaining > 0 ? "red" : "green"}>
                              {money(remaining)}
                            </b>
                          </small>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={
                              "status-pill " +
                              (status === "paid"
                                ? "is-ok"
                                : status === "partial"
                                  ? "is-soon"
                                  : "is-expired")
                            }
                          >
                            {status === "paid"
                              ? "مسددة"
                              : status === "partial"
                                ? "جزئية"
                                : "غير مسددة"}
                          </span>
                          {remaining > 0.004 && (
                            <button
                              type="button"
                              className="mini-btn is-pay-trigger"
                              onClick={() => jumpToPayInvoice(sale.id, remaining)}
                            >
                              تسجيل دفعة
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {detailTab === "payments" && (
              <div className="debt-tab-pane">
                {paySuccess && (
                  <div className="status-banner is-ok">{paySuccess}</div>
                )}
                {payError && (
                  <div className="status-banner is-error">{payError}</div>
                )}

                {activeSummary.balance > 0.004 ? (
                  <form
                    className="debt-pay-box"
                    noValidate
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitPayment();
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <strong>
                        {paySaleId
                          ? `تسجيل دفعة للفاتورة ${invoice(paySaleId)}`
                          : "تسجيل دفعة جديدة"}
                      </strong>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => {
                          setPayAmount(maxPayable.toFixed(2));
                          setPayError("");
                        }}
                      >
                        كامل المتبقي ({money(maxPayable)})
                      </button>
                    </div>
                    <div className="grid-2">
                      <label>
                        تخصيص الدفعة
                        <select
                          value={paySaleId ?? ""}
                          onChange={(e) => {
                            const v = e.target.value ? Number(e.target.value) : null;
                            setPaySaleId(v);
                            const rem = v
                              ? activeSummary.invoices.find((x) => x.sale.id === v)
                                  ?.remaining ?? 0
                              : activeSummary.balance;
                            setPayAmount(rem > 0 ? rem.toFixed(2) : "");
                            setPayError("");
                          }}
                        >
                          <option value="">توزيع تلقائي (الأقدم أولاً)</option>
                          {activeSummary.invoices
                            .filter((x) => x.remaining > 0.004)
                            .map((x) => (
                              <option key={x.sale.id} value={x.sale.id}>
                                فاتورة {invoice(x.sale.id)} (متبقي{" "}
                                {money(x.remaining)})
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        المبلغ المدفوع (د.ل)
                        <input
                          ref={payAmountInputRef}
                          type="number"
                          min="0.01"
                          step="0.01"
                          placeholder={maxPayable.toFixed(2)}
                          value={payAmount}
                          onChange={(e) => {
                            setPayAmount(e.target.value);
                            setPayError("");
                          }}
                        />
                      </label>
                    </div>
                    <div className="grid-2">
                      <div className="seg-group">
                        <button
                          type="button"
                          className={payMethod === "cash" ? "is-active" : ""}
                          onClick={() => setPayMethod("cash")}
                        >
                          <Banknote size={15} />
                          كاش
                        </button>
                        <button
                          type="button"
                          className={payMethod === "card" ? "is-active" : ""}
                          onClick={() => setPayMethod("card")}
                        >
                          <CreditCard size={15} />
                          بطاقة
                        </button>
                      </div>
                      <input
                        placeholder="ملاحظة الدفعة (اختياري)"
                        value={payNote}
                        onChange={(e) => setPayNote(e.target.value)}
                      />
                    </div>
                    {!activeShift && <p className="red">افتح وردية باسم حسابك قبل تسجيل الدفعة</p>}
                    <button type="submit" className="primary" disabled={working || !activeShift}>
                      <CheckCircle2 size={18} />
                      {working
                        ? "جاري الحفظ..."
                        : `تأكيد تسجيل الدفعة (${payMethod === "cash" ? "كاش" : "بطاقة"})`}
                    </button>
                  </form>
                ) : (
                  <div className="status-banner is-ok">
                    تم تسديد كامل رصيد هذا الزبون (0.00 د.ل متبقي).
                  </div>
                )}

                <div className="debt-pay-table-wrap">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <strong>الدفعات السابقة ({activeSummary.payments.length})</strong>
                    {!admin && activeSummary.payments.length > 0 && (
                      <small>تعديل أو حذف الدفعات السابقة متاح للأدمن فقط</small>
                    )}
                  </div>
                  {activeSummary.payments.length === 0 ? (
                    <div className="empty-inline">لا توجد دفعات مسجلة لهذا الزبون بعد.</div>
                  ) : (
                    <table className="debt-pay-table">
                      <thead>
                        <tr>
                          <th>التاريخ</th>
                          <th>المبلغ</th>
                          <th>الوسيلة</th>
                          <th>ملاحظة</th>
                          {admin && <th></th>}
                        </tr>
                      </thead>
                      <tbody>
                        {activeSummary.payments.map((p) => (
                          <tr key={p.id}>
                            <td dir="ltr">{dateText(p.date)}</td>
                            <td>
                              <b className="green">{money(p.amount)}</b>
                              {p.editLog && p.editLog.length > 0 && (
                                <small className="block-note shift-edited-flag">
                                  عُدّلت ({p.editLog.length})
                                </small>
                              )}
                            </td>
                            <td>
                              <span
                                className={
                                  "status-pill " +
                                  (p.method === "cash" ? "is-ok" : "is-none")
                                }
                              >
                                {p.method === "cash" ? "كاش" : "بطاقة"}
                              </span>
                            </td>
                            <td>
                              <small>{p.note || "—"}</small>
                            </td>
                            {admin && (p.refunds?.length ? <td>مردود جزئياً أو كلياً</td> :
                              <td>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    className="mini-btn"
                                    onClick={() => startEditPayment(p)}
                                  >
                                    <Pencil size={13} />
                                    تعديل
                                  </button>
                                  <button
                                    type="button"
                                    className="mini-btn is-danger-btn"
                                    onClick={() => startDeletePayment(p)}
                                  >
                                    <Trash2 size={13} />
                                    حذف
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}

            {detailTab === "history" && (
              <div className="debt-tab-pane">
                <div className="debt-audit-card">
                  <strong>التفاصيل الفنية وتوزيع الدفعات على الفواتير</strong>
                  {activeSummary.payments.length === 0 ? (
                    <small>لا توجد حركات مسجلة بعد.</small>
                  ) : (
                    activeSummary.payments.map((p) => (
                      <details className="debt-tech-item" key={p.id}>
                        <summary>
                          <span dir="ltr">{dateText(p.date)}</span> •{" "}
                          <b>{money(p.amount)}</b> (
                          {p.method === "cash" ? "كاش" : "بطاقة"}) •{" "}
                          {p.shiftId ? `وردية #${p.shiftId}` : "بدون وردية"} •{" "}
                          {p.user}
                        </summary>
                        <div className="debt-tech-body">
                          <small>
                            التوزيع:{" "}
                            {p.allocations
                              .map((a) => `${invoice(a.saleId)} ← ${money(a.amount)}`)
                              .join(" ، ")}
                          </small>
                          {p.refunds?.map((r,i) => <small key={i}>
                            ردّ {money(r.amount)} للفاتورة {invoice(r.saleId)} • {dateText(r.date)} • {r.user} • وردية #{r.shiftId}
                          </small>)}
                          {p.note && <small>ملاحظة: {p.note}</small>}
                          {p.editLog && p.editLog.length > 0 && (
                            <div className="shift-audit-log">
                              <strong>تعديلات هذه الدفعة:</strong>
                              {p.editLog.map((lg, idx) => (
                                <small key={idx}>
                                  {dateText(lg.date)} ({lg.user}):{" "}
                                  {money(lg.previousAmount)} (
                                  {lg.previousMethod === "cash" ? "كاش" : "بطاقة"}) ←{" "}
                                  {money(lg.newAmount)} (
                                  {lg.newMethod === "cash" ? "كاش" : "بطاقة"}) •
                                  السبب: {lg.reason}
                                </small>
                              ))}
                            </div>
                          )}
                        </div>
                      </details>
                    ))
                  )}
                </div>

                {customerAuditEntries.length > 0 && (
                  <div className="debt-audit-card">
                    <strong>
                      <ShieldAlert size={15} /> سجل التدقيق (التعديل / الحذف / الدفعات الأولية)
                    </strong>
                    {customerAuditEntries.map((ev, i) => (
                      <div className="debt-audit-row" key={`${ev.paymentId}-${i}`}>
                        <small>
                          <b>
                            {ev.action === "delete"
                              ? "حذف دفعة"
                              : ev.action === "edit"
                                ? "تعديل دفعة"
                                : "دفعة أولية"}
                          </b>{" "}
                          • {dateText(ev.date)} • {ev.user}
                          {ev.shiftId ? ` • وردية #${ev.shiftId}` : ""}
                        </small>
                        <small>
                          {ev.previousAmount !== undefined
                            ? `السابق: ${money(ev.previousAmount)} (${ev.previousMethod === "cash" ? "كاش" : "بطاقة"})`
                            : ""}
                          {ev.newAmount !== undefined
                            ? ` • الجديد: ${money(ev.newAmount)} (${ev.newMethod === "cash" ? "كاش" : "بطاقة"})`
                            : ""}
                        </small>
                        <small>
                          الفواتير: {ev.affectedSales.map((id) => invoice(id)).join("، ")} •
                          السبب: {ev.reason}
                        </small>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {editingPayment && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) setEditingPayment(null);
          }}
        >
          <form
            className="dialog dialog-medium"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitEditPayment();
            }}
          >
            <div className="heading">
              <h2>تعديل دفعة مسجلة</h2>
              <button type="button" onClick={() => setEditingPayment(null)}>
                <X />
              </button>
            </div>
            <div className="status-banner is-error">
              سيتم إعادة حساب المدفوع والمتبقي على الفواتير تلقائياً وتوثيق السبب في
              سجل التدقيق.{" "}
              {getShiftTag(editingPayment.shiftId) || ""}
            </div>
            <div className="grid-2">
              <label>
                المبلغ الجديد (د.ل)
                <input
                  autoFocus
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={editPayAmount}
                  onChange={(e) => {
                    setEditPayAmount(e.target.value);
                    setEditPayError("");
                  }}
                />
              </label>
              <label>
                وسيلة الدفع
                <select
                  value={editPayMethod}
                  onChange={(e) =>
                    setEditPayMethod(e.target.value as "cash" | "card")
                  }
                >
                  <option value="cash">كاش</option>
                  <option value="card">بطاقة</option>
                </select>
              </label>
            </div>
            <label>
              سبب التعديل (إلزامي)
              <input
                placeholder="مثال: تصحيح خطأ إدخال أو تغيير وسيلة الدفع..."
                value={editPayReason}
                onChange={(e) => {
                  setEditPayReason(e.target.value);
                  setEditPayError("");
                }}
              />
            </label>
            <label>
              ملاحظة الدفعة (اختياري)
              <input
                value={editPayNote}
                onChange={(e) => setEditPayNote(e.target.value)}
              />
            </label>
            {editPayError && (
              <div className="status-banner is-error">{editPayError}</div>
            )}
            <div className="dialog-footer">
              <button type="submit" className="primary" disabled={working}>
                حفظ التعديل
              </button>
              <button
                type="button"
                className="secondary"
                disabled={working}
                onClick={() => setEditingPayment(null)}
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {deletingPayment && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) setDeletingPayment(null);
          }}
        >
          <form
            className="dialog dialog-medium"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitDeletePayment();
            }}
          >
            <div className="heading">
              <h2>حذف دفعة مسجلة بالخطأ</h2>
              <button type="button" onClick={() => setDeletingPayment(null)}>
                <X />
              </button>
            </div>
            <div className="status-banner is-error">
              هل أنت متأكد من حذف الدفعة بقيمة{" "}
              <b>{money(deletingPayment.amount)}</b> (
              {deletingPayment.method === "cash" ? "كاش" : "بطاقة"})؟ سيتم إرجاع
              المبلغ إلى رصيد الفواتير والزبون تلقائياً.{" "}
              {getShiftTag(deletingPayment.shiftId) || ""}
            </div>
            <label>
              سبب الحذف (إلزامي)
              <input
                autoFocus
                placeholder="مثال: سُجلت الدفعة مرتين بالخطأ..."
                value={delPayReason}
                onChange={(e) => {
                  setDelPayReason(e.target.value);
                  setDelPayError("");
                }}
              />
            </label>
            {delPayError && (
              <div className="status-banner is-error">{delPayError}</div>
            )}
            <div className="dialog-footer">
              <button type="submit" className="primary danger" disabled={working}>
                تأكيد الحذف
              </button>
              <button
                type="button"
                className="secondary"
                disabled={working}
                onClick={() => setDeletingPayment(null)}
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
