import { useMemo, useState } from "react";
import {
  BookUser,
  Plus,
  Search,
  Banknote,
  CreditCard,
  X,
  Phone,
  CheckCircle2,
} from "lucide-react";
import {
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
  getCustomerDebtSummaries,
  getTotalDebtTotals,
  recordDebtPaymentInStore,
} from "./utils/debts";

type Props = {
  db: Store;
  user: string;
  activeShift: Shift | null;
  onUpdateStore: (next: Store) => void;
  notify: (t: string) => void;
  openReceipt: (s: Sale) => void;
};

export default function DebtsPanel({
  db,
  user,
  activeShift,
  onUpdateStore,
  notify,
  openReceipt,
}: Props) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "owing" | "settled">("all");
  const [selectedCustId, setSelectedCustId] = useState<number | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newNote, setNewNote] = useState("");
  const [paySaleId, setPaySaleId] = useState<number | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "card">("cash");
  const [payNote, setPayNote] = useState("");
  const [working, setWorking] = useState(false);

  const summaries = useMemo(
    () => getCustomerDebtSummaries(db.customers, db.sales, db.debtPayments),
    [db.customers, db.sales, db.debtPayments],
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

  async function submitNewCustomer() {
    if (!newName.trim()) return notify("أدخل اسم الزبون");
    setWorking(true);
    try {
      if (desktop) {
        const res = await api().add_customer({
          name: newName.trim(),
          phone: newPhone.trim(),
          note: newNote.trim(),
        });
        if (!res?.ok) return notify(res?.error || "تعذّر إضافة الزبون");
        onUpdateStore(migrateStore(res.state, demo));
        setSelectedCustId(res.customer.id);
      } else {
        const res = addCustomerInStore(db, {
          name: newName.trim(),
          phone: newPhone.trim(),
          note: newNote.trim(),
        });
        if (!res.ok) return notify(res.error);
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
        setSelectedCustId(res.customer.id);
      }
      setNewName("");
      setNewPhone("");
      setNewNote("");
      setAddOpen(false);
      notify("تمت إضافة ملف الزبون بنجاح");
    } catch {
      notify("حدث خطأ أثناء إضافة الزبون");
    } finally {
      setWorking(false);
    }
  }

  async function submitPayment() {
    if (!activeSummary) return;
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return notify("أدخل مبلغ دفعة صحيحاً أكبر من صفر");
    }
    setWorking(true);
    try {
      if (desktop) {
        const res = await api().record_debt_payment({
          customerId: activeSummary.customer.id,
          amount: amt,
          method: payMethod,
          saleId: paySaleId ?? undefined,
          shiftId: activeShift?.id,
          note: payNote.trim(),
        });
        if (!res?.ok) return notify(res?.error || "تعذّر تسجيل الدفعة");
        onUpdateStore(migrateStore(res.state, demo));
      } else {
        const res = recordDebtPaymentInStore(db, {
          customerId: activeSummary.customer.id,
          amount: amt,
          method: payMethod,
          user,
          saleId: paySaleId ?? undefined,
          shiftId: activeShift?.id,
          note: payNote.trim(),
        });
        if (!res.ok) return notify(res.error);
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
      }
      setPayAmount("");
      setPayNote("");
      setPaySaleId(null);
      notify(
        payMethod === "cash" && activeShift
          ? `تم تسجيل دفعة كاش ${money(amt)} وإضافتها للوردية #${activeShift.id}`
          : `تم تسجيل دفعة ${payMethod === "cash" ? "كاش" : "بطاقة"} بقيمة ${money(amt)}`,
      );
    } catch {
      notify("حدث خطأ أثناء تسجيل الدفعة");
    } finally {
      setWorking(false);
    }
  }

  const maxPayable = activeSummary
    ? paySaleId
      ? activeSummary.invoices.find((x) => x.sale.id === paySaleId)?.remaining ?? 0
      : activeSummary.balance
    : 0;

  return (
    <section className="manager">
      <div className="heading">
        <h1>الديون والذمم</h1>
        <button className="primary" onClick={() => setAddOpen(true)}>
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
                      onClick={() => {
                        setSelectedCustId(r.customer.id);
                        setPaySaleId(null);
                        setPayAmount("");
                      }}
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
                      onClick={() => {
                        setSelectedCustId(r.customer.id);
                        setPaySaleId(null);
                        setPayAmount(r.balance > 0 ? r.balance.toFixed(2) : "");
                      }}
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
                required
                placeholder="مثال: سالم محمد"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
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
          <div className="dialog dialog-wizard">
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

            <div className="debt-summary-strip">
              <div>
                <small>إجمالي الآجل</small>
                <b>{money(activeSummary.totalCredit)}</b>
              </div>
              <div>
                <small>إجمالي المدفوع</small>
                <b className="green">{money(activeSummary.totalPaid)}</b>
              </div>
              <div className="is-balance">
                <small>الرصيد المتبقي</small>
                <b className={activeSummary.balance > 0 ? "red" : "green"}>
                  {money(activeSummary.balance)}
                </b>
              </div>
            </div>

            {activeSummary.balance > 0.004 && (
              <form
                className="debt-pay-box"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitPayment();
                }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <strong>تسجيل دفعة جديدة</strong>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => setPayAmount(maxPayable.toFixed(2))}
                    >
                      كامل المتبقي ({money(maxPayable)})
                    </button>
                  </div>
                </div>
                <div className="grid-2">
                  <label>
                    التخصيص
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
                      }}
                    >
                      <option value="">توزيع تلقائي (الأقدم أولاً)</option>
                      {activeSummary.invoices
                        .filter((x) => x.remaining > 0.004)
                        .map((x) => (
                          <option key={x.sale.id} value={x.sale.id}>
                            فاتورة {invoice(x.sale.id)} (متبقي {money(x.remaining)})
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    المبلغ المدفوع (د.ل)
                    <input
                      type="number"
                      min="0.01"
                      max={maxPayable}
                      step="0.01"
                      required
                      placeholder="0.00"
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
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
                <button type="submit" className="primary" disabled={working}>
                  <CheckCircle2 size={18} />
                  تأكيد تسجيل الدفعة ({payMethod === "cash" ? "كاش" : "بطاقة"})
                </button>
                {payMethod === "cash" && activeShift && (
                  <small>
                    ستُسجّل هذه الدفعة النقدية تلقائياً في صندوق الوردية الحالية #{activeShift.id}.
                  </small>
                )}
              </form>
            )}

            <div className="debt-invoices-list">
              <strong>الفواتير الآجلة ({activeSummary.invoices.length})</strong>
              {activeSummary.invoices.length === 0 ? (
                <small>لا توجد فواتير آجلة مسجلة لهذا الزبون بعد.</small>
              ) : (
                activeSummary.invoices.map(({ sale, paid, remaining, status }) => (
                  <div className="debt-inv-row" key={sale.id}>
                    <div>
                      <button
                        type="button"
                        className="inline-link-btn"
                        onClick={() => openReceipt(sale)}
                      >
                        <bdi>{invoice(sale.id)}</bdi>
                      </button>
                      <small dir="ltr" className="block-note">
                        {dateText(sale.date)}
                      </small>
                    </div>
                    <div className="debt-inv-nums">
                      <small>الإجمالي: <b>{money(sale.total)}</b></small>
                      <small>مدفوع: <b className="green">{money(paid)}</b></small>
                      <small>متبقي: <b className={remaining > 0 ? "red" : "green"}>{money(remaining)}</b></small>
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
                          className="mini-btn"
                          onClick={() => {
                            setPaySaleId(sale.id);
                            setPayAmount(remaining.toFixed(2));
                          }}
                        >
                          تسجيل دفعة
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {activeSummary.payments.length > 0 && (
              <div className="debt-payments-log">
                <strong>سجل الدفعات ({activeSummary.payments.length})</strong>
                {activeSummary.payments.map((p) => (
                  <small key={p.id} className="block-note">
                    {dateText(p.date)} • <b className="green">{money(p.amount)}</b> (
                    {p.method === "cash" ? "كاش" : "بطاقة"}
                    {p.shiftId ? ` • وردية #${p.shiftId}` : ""})
                    {p.note ? ` — ${p.note}` : ""}
                  </small>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
