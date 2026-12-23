import { useMemo, useState } from "react";
import {
  CalendarClock,
  TrendingUp,
  Wallet,
  Clock3,
  BookUser,
  Truck,
  Sparkles,
} from "lucide-react";
import { Sale, Store, dateText, invoice, money } from "./data";
import {
  calcNetProfitSummary,
  filterExpenses,
  getPeriodRange,
  localDayISO,
} from "./utils/expenses";
import { getCustomerDebtSummaries, getTotalDebtTotals } from "./utils/debts";
import { summarizePurchasesInRange } from "./utils/purchases";
import { formatPaymentLabel } from "./utils/sales";
import { getOpenShift, calcShiftMetrics, SHIFT_TYPE_LABELS } from "./utils/shifts";
import AnalyticsPanel from "./AnalyticsPanel";
import ShiftsPanel from "./ShiftsPanel";

type ReportTab =
  | "today"
  | "sales"
  | "expenses"
  | "shifts"
  | "debts"
  | "purchases";

type Props = {
  db: Store;
  admin: boolean;
  user: string;
  onUpdateStore: (next: Store) => void;
  notify: (t: string) => void;
  openReceipt: (s: Sale) => void;
};

export default function ReportsPanel({
  db,
  admin,
  user,
  onUpdateStore,
  notify,
  openReceipt,
}: Props) {
  const [tab, setTab] = useState<ReportTab>("today");
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [from, setFrom] = useState(() => getPeriodRange("month").from);
  const [to, setTo] = useState(() => getPeriodRange("month").to);

  const expenses = db.expenses ?? [];
  const debtPayments = db.debtPayments ?? [];
  const todayRange = getPeriodRange("today");

  const todaySummary = useMemo(
    () => calcNetProfitSummary(db.sales, expenses, todayRange, debtPayments),
    [db.sales, expenses, todayRange.from, todayRange.to, debtPayments],
  );
  const periodSummary = useMemo(
    () => calcNetProfitSummary(db.sales, expenses, { from, to }, debtPayments),
    [db.sales, expenses, from, to, debtPayments],
  );
  const periodSales = useMemo(
    () =>
      db.sales.filter((s) => {
        if (s.voided) return false;
        const d = localDayISO(s.date);
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      }),
    [db.sales, from, to],
  );
  const periodExpenses = useMemo(
    () => filterExpenses(expenses, { from, to }),
    [expenses, from, to],
  );
  const expByCat = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of periodExpenses) {
      map.set(e.category, (map.get(e.category) ?? 0) + e.amount);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [periodExpenses]);

  const debtSummaries = useMemo(
    () => getCustomerDebtSummaries(db.customers, db.sales, debtPayments),
    [db.customers, db.sales, debtPayments],
  );
  const debtTotals = useMemo(
    () => getTotalDebtTotals(debtSummaries),
    [debtSummaries],
  );
  const purchaseSummary = useMemo(
    () => summarizePurchasesInRange(db.purchases, { from, to }),
    [db.purchases, from, to],
  );
  const openShift = useMemo(
    () => (db.shifts ?? []).find((s) => s.status === "open") ?? null,
    [db.shifts],
  );
  const openShiftMetrics = useMemo(
    () =>
      openShift
        ? calcShiftMetrics(openShift, db.sales, expenses, debtPayments)
        : null,
    [openShift, db.sales, expenses, debtPayments],
  );
  const recentMoves = useMemo(
    () =>
      db.moves.filter((m) => {
        const d = localDayISO(m.date);
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      }),
    [db.moves, from, to],
  );

  const tabs: { id: ReportTab; label: string; Icon: typeof CalendarClock }[] = [
    { id: "today", label: "ملخص اليوم / الوردية", Icon: CalendarClock },
    { id: "sales", label: "المبيعات والأرباح", Icon: TrendingUp },
    { id: "expenses", label: "المصروفات وصافي الربح", Icon: Wallet },
    { id: "shifts", label: "الورديات والعجز", Icon: Clock3 },
    { id: "debts", label: "الديون", Icon: BookUser },
    { id: "purchases", label: "المشتريات والجرد", Icon: Truck },
  ];

  const myOpen = getOpenShift(db.shifts, user);

  return (
    <div className="analytics-stack">
      <div className="report-subtabs report-tabs-6">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            className={tab === id ? "is-active" : ""}
            onClick={() => setTab(id)}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </div>

      {/* Unified Date Filter Bar */}
      {tab !== "today" && (
        <div className="filters">
          <span>من</span>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <span>إلى</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          <button
            type="button"
            className={from === todayRange.from && to === todayRange.to ? "primary" : "secondary"}
            onClick={() => {
              const r = getPeriodRange("today");
              setFrom(r.from);
              setTo(r.to);
            }}
          >
            اليوم
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const r = getPeriodRange("month");
              setFrom(r.from);
              setTo(r.to);
            }}
          >
            هذا الشهر
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setFrom("");
              setTo("");
            }}
          >
            كل الفترات
          </button>
        </div>
      )}

      {tab === "today" && (
        <div className="analytics-section">
          <h2>ملخص اليوم ({todayRange.from})</h2>
          <div className="metrics analytics-metrics">
            <div className="metric-card">
              <span>مبيعات اليوم</span>
              <h2>{money(todaySummary.revenue)}</h2>
              <small>{todaySummary.salesCount} فاتورة</small>
            </div>
            <div className="metric-card">
              <span>المحصل فعلياً اليوم</span>
              <h2 className="green">{money(todaySummary.directCollectedTotal)}</h2>
              <small>تحصيل ديون: {money(todaySummary.debtCollectedTotal)}</small>
            </div>
            <div className="metric-card">
              <span>المبيعات الآجلة اليوم</span>
              <h2 className={todaySummary.creditOutstandingTotal > 0 ? "red" : ""}>
                {money(todaySummary.creditSalesTotal)}
              </h2>
            </div>
            <div className="metric-card">
              <span>صافي ربح اليوم</span>
              <h2 className={todaySummary.netProfit < 0 ? "red" : "green"}>
                {money(todaySummary.netProfit)}
              </h2>
              <small>الربح {money(todaySummary.grossProfit)} − المصروفات {money(todaySummary.expensesTotal)}</small>
            </div>
          </div>

          <div className="period-compare">
            <div className="period-card">
              <strong>
                حالة الوردية الحالية{" "}
                {openShift?.shiftType
                  ? `(${SHIFT_TYPE_LABELS[openShift.shiftType]})`
                  : ""}
              </strong>
              {openShift && openShiftMetrics ? (
                <div className="period-stats">
                  <span>
                    الرصيد الافتتاحي (الفكة): <b>{money(openShift.openingCash)}</b>
                  </span>
                  <span>
                    مبيعات كاش صافية: <b>{money(openShiftMetrics.cashSales)}</b>
                  </span>
                  <span>
                    تحصيل ديون كاش:{" "}
                    <b className="green">{money(openShiftMetrics.debtCashCollected)}</b>
                  </span>
                  <span>
                    المتوقع بالدرج: <b>{money(openShiftMetrics.expectedCash)}</b>
                  </span>
                </div>
              ) : (
                <small>
                  {myOpen ? "وردية نشطة" : "لا توجد وردية مفتوحة حالياً."}
                </small>
              )}
            </div>
            <div className="period-card">
              <strong>الوضع المالي السريع</strong>
              <div className="period-stats">
                <span>
                  ديون الزبائن المتبقية:{" "}
                  <b className={debtTotals.totalBalance > 0 ? "red" : "green"}>
                    {money(debtTotals.totalBalance)}
                  </b>
                </span>
                <span>
                  مستحقات الموردين:{" "}
                  <b className={purchaseSummary.totalPayable > 0 ? "red" : "green"}>
                    {money(purchaseSummary.totalPayable)}
                  </b>
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "sales" && (
        <>
          <div className="metrics analytics-metrics">
            <div className="metric-card">
              <span>إجمالي المبيعات</span>
              <h2>{money(periodSummary.revenue)}</h2>
              <small>{periodSummary.salesCount} فاتورة</small>
            </div>
            <div className="metric-card">
              <span>إجمالي الربح</span>
              <h2 className="green">{money(periodSummary.grossProfit)}</h2>
              <small>مرتجعات: {money(periodSummary.returnedTotal)}</small>
            </div>
            <div className="metric-card">
              <span>محصّل فعلياً (كاش + بطاقة)</span>
              <h2 className="green">{money(periodSummary.directCollectedTotal)}</h2>
              <small>
                كاش {money(periodSummary.cashTotal)} • بطاقة{" "}
                {money(periodSummary.cardTotal)}
              </small>
            </div>
            <div className="metric-card">
              <span>مبيعات آجلة (ديون)</span>
              <h2 className={periodSummary.creditOutstandingTotal > 0 ? "red" : ""}>
                {money(periodSummary.creditSalesTotal)}
              </h2>
              <small>متبقي: {money(periodSummary.creditOutstandingTotal)}</small>
            </div>
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              className={showAnalytics ? "primary" : "secondary"}
              onClick={() => setShowAnalytics((v) => !v)}
            >
              <Sparkles size={16} />
              {showAnalytics
                ? "عرض جدول الفواتير"
                : "ذكاء المبيعات والشراء وتوصيات الأصناف"}
            </button>
          </div>

          {showAnalytics ? (
            <AnalyticsPanel db={db} />
          ) : (
            <div className="tablebox">
              <table>
                <thead>
                  <tr>
                    <th>رقم الفاتورة</th>
                    <th>التاريخ</th>
                    <th>الكاشير</th>
                    <th>طريقة الدفع</th>
                    <th>الإجمالي</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {periodSales.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <bdi>{invoice(s.id)}</bdi>
                      </td>
                      <td dir="ltr">{dateText(s.date)}</td>
                      <td>{s.cashierName || s.user}</td>
                      <td>{formatPaymentLabel(s)}</td>
                      <td>
                        <b>{money(s.total)}</b>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => openReceipt(s)}
                        >
                          عرض
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {tab === "expenses" && (
        <>
          <div className="metrics analytics-metrics">
            <div className="metric-card">
              <span>إجمالي الربح (المبيعات − التكلفة)</span>
              <h2>{money(periodSummary.grossProfit)}</h2>
            </div>
            <div className="metric-card is-danger">
              <span>إجمالي المصروفات</span>
              <h2 className="red">{money(periodSummary.expensesTotal)}</h2>
              <small>{periodSummary.expensesCount} قيد</small>
            </div>
            <div
              className={
                "metric-card " +
                (periodSummary.netProfit < 0 ? "is-danger" : "is-active")
              }
            >
              <span>صافي الربح</span>
              <h2 className={periodSummary.netProfit < 0 ? "red" : "green"}>
                {money(periodSummary.netProfit)}
              </h2>
            </div>
          </div>

          {expByCat.length > 0 && (
            <div className="analytics-section">
              <strong>توزيع المصروفات حسب التصنيف</strong>
              <div className="analytics-chips">
                {expByCat.map(([cat, amt]) => (
                  <span className="status-pill is-none" key={cat}>
                    {cat}: <b>{money(amt)}</b>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="tablebox">
            <table>
              <thead>
                <tr>
                  <th>التاريخ</th>
                  <th>البيان</th>
                  <th>التصنيف</th>
                  <th>المبلغ</th>
                </tr>
              </thead>
              <tbody>
                {periodExpenses.map((e) => (
                  <tr key={e.id}>
                    <td dir="ltr">{e.date}</td>
                    <td>{e.title}</td>
                    <td>
                      <span className="status-pill is-none">{e.category}</span>
                    </td>
                    <td className="red">
                      <b>{money(e.amount)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "shifts" && (
        <ShiftsPanel
          db={db}
          admin={admin}
          user={user}
          onUpdateStore={onUpdateStore}
          notify={notify}
          externalFrom={from}
          externalTo={to}
          hideDateFilters
        />
      )}

      {tab === "debts" && (
        <>
          <div className="metrics analytics-metrics">
            <div className="metric-card">
              <span>إجمالي الفواتير الآجلة</span>
              <h2>{money(debtTotals.totalCredit)}</h2>
            </div>
            <div className="metric-card">
              <span>تحصيل الديون بالفترة</span>
              <h2 className="green">{money(periodSummary.debtCollectedTotal)}</h2>
            </div>
            <div className={"metric-card " + (debtTotals.totalBalance > 0 ? "is-danger" : "")}>
              <span>المتبقي على الزبائن</span>
              <h2 className={debtTotals.totalBalance > 0 ? "red" : "green"}>
                {money(debtTotals.totalBalance)}
              </h2>
              <small>{debtTotals.debtorsCount} زبون مدين</small>
            </div>
          </div>
          <div className="tablebox">
            <table>
              <thead>
                <tr>
                  <th>الزبون</th>
                  <th>الهاتف</th>
                  <th>إجمالي الآجل</th>
                  <th>المدفوع</th>
                  <th>المتبقي</th>
                </tr>
              </thead>
              <tbody>
                {debtSummaries.map((r) => (
                  <tr key={r.customer.id}>
                    <td>
                      <strong>{r.customer.name}</strong>
                    </td>
                    <td dir="ltr">{r.customer.phone || "—"}</td>
                    <td>{money(r.totalCredit)}</td>
                    <td className="green">{money(r.totalPaid)}</td>
                    <td className={r.balance > 0 ? "red" : "green"}>
                      <b>{money(r.balance)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "purchases" && (
        <>
          <div className="metrics analytics-metrics">
            <div className="metric-card">
              <span>فواتير المشتريات بالفترة</span>
              <h2>{purchaseSummary.count}</h2>
            </div>
            <div className="metric-card">
              <span>إجمالي المشتريات</span>
              <h2>{money(purchaseSummary.totalSpend)}</h2>
            </div>
            <div className="metric-card">
              <span>المدفوع للموردين</span>
              <h2 className="green">{money(purchaseSummary.totalPaid)}</h2>
            </div>
            <div className="metric-card">
              <span>المتبقي ذمم للموردين</span>
              <h2 className={purchaseSummary.totalPayable > 0 ? "red" : ""}>
                {money(purchaseSummary.totalPayable)}
              </h2>
            </div>
          </div>

          <div className="tablebox">
            <table>
              <thead>
                <tr>
                  <th>رقم الفاتورة</th>
                  <th>المورد</th>
                  <th>التاريخ</th>
                  <th>الإجمالي</th>
                  <th>المدفوع</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {purchaseSummary.items.map((inv) => (
                  <tr key={inv.id}>
                    <td dir="ltr">{inv.invoiceNo}</td>
                    <td>{inv.supplierName}</td>
                    <td dir="ltr">{inv.date}</td>
                    <td>
                      <b>{money(inv.total)}</b>
                    </td>
                    <td className="green">{money(inv.paid)}</td>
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
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="analytics-section">
            <strong>سجل حركات الجرد والتوريد بالفترة ({recentMoves.length})</strong>
            {recentMoves.length === 0 ? (
              <small>لا توجد حركات مخزون ضمن الفترة المحددة.</small>
            ) : (
              <div className="tablebox analytics-table">
                <table>
                  <thead>
                    <tr>
                      <th>التاريخ</th>
                      <th>الصنف</th>
                      <th>من → إلى</th>
                      <th>السبب</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentMoves.slice(0, 40).map((m, i) => (
                      <tr key={i}>
                        <td dir="ltr">{dateText(m.date)}</td>
                        <td>{m.name}</td>
                        <td dir="ltr">
                          {m.from} → {m.to}
                        </td>
                        <td>{m.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
