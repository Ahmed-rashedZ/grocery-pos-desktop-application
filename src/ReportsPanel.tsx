import { useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  TrendingUp,
  Wallet,
  Clock3,
  BookUser,
  Truck,
  Sparkles,
  ReceiptText,
  ArrowLeftRight,
} from "lucide-react";
import { Sale, Shift, Store, dateText, invoice, money, round } from "./data";
import {
  calcNetProfitSummary,
  filterExpenses,
  getPeriodRange,
  localDayISO,
  type ProfitSummary,
} from "./utils/expenses";
import { getCustomerDebtSummaries, getTotalDebtTotals } from "./utils/debts";
import {
  getPurchaseReconciliation,
  summarizePurchasesInRange,
} from "./utils/purchases";
import { formatPaymentLabel } from "./utils/sales";
import {
  calcShiftMetrics,
  getShiftCashierLabel,
  SHIFT_TYPE_LABELS,
} from "./utils/shifts";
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
  onRequestCloseShift?: (sh: Shift) => void;
};

type ServerReportAgg = {
  salesCount: number;
  revenue: number;
  cost: number;
  grossProfit: number;
  cashTotal: number;
  cardTotal: number;
  directCollectedTotal: number;
  creditSalesTotal: number;
  creditOutstandingTotal: number;
  returnedTotal: number;
};

function mergeServerSummary(
  local: ProfitSummary,
  server: ServerReportAgg | undefined,
): ProfitSummary {
  if (!server) return local;
  const netProfit = round(server.grossProfit - local.expensesTotal);
  const totalCollected = round(
    server.directCollectedTotal + local.debtCollectedTotal,
  );
  return {
    ...local,
    salesCount: server.salesCount,
    revenue: server.revenue,
    cost: server.cost,
    grossProfit: server.grossProfit,
    netProfit,
    cashTotal: server.cashTotal,
    cardTotal: server.cardTotal,
    directCollectedTotal: server.directCollectedTotal,
    creditSalesTotal: server.creditSalesTotal,
    creditOutstandingTotal: server.creditOutstandingTotal,
    totalCollected,
    returnedTotal: server.returnedTotal,
  };
}

export default function ReportsPanel({
  db,
  admin,
  user,
  onUpdateStore,
  notify,
  openReceipt,
  onRequestCloseShift,
}: Props) {
  const [tab, setTab] = useState<ReportTab>("today");
  const [salesView, setSalesView] = useState<"table" | "analytics">("table");
  const [purchaseView, setPurchaseView] = useState<"invoices" | "moves">("invoices");
  const [from, setFrom] = useState(() => getPeriodRange("month").from);
  const [to, setTo] = useState(() => getPeriodRange("month").to);
  const [serverReport, setServerReport] = useState<{
    period: ServerReportAgg;
    today: ServerReportAgg;
    month: ServerReportAgg;
    periodSales: Sale[];
    periodSalesTotal: number;
  } | null>(null);

  const isDesktop = Boolean(
    (window as unknown as { __NIVO_DESKTOP__?: boolean }).__NIVO_DESKTOP__ &&
      (window as unknown as { pywebview?: { api?: { get_report_sales_summary?: unknown } } })
        .pywebview?.api?.get_report_sales_summary,
  );

  useEffect(() => {
    if (!isDesktop) return;
    let alive = true;
    const bridge = (
      window as unknown as {
        pywebview: {
          api: {
            get_report_sales_summary: (p: {
              from: string;
              to: string;
            }) => Promise<{
              ok: boolean;
              period?: ServerReportAgg;
              today?: ServerReportAgg;
              month?: ServerReportAgg;
              periodSales?: Sale[];
              periodSalesTotal?: number;
            }>;
          };
        };
      }
    ).pywebview.api;
    bridge
      .get_report_sales_summary({ from, to })
      .then((res) => {
        if (
          alive &&
          res?.ok &&
          res.period &&
          res.today &&
          res.month &&
          Array.isArray(res.periodSales)
        ) {
          setServerReport({
            period: res.period,
            today: res.today,
            month: res.month,
            periodSales: res.periodSales,
            periodSalesTotal: Number(res.periodSalesTotal) || res.periodSales.length,
          });
        }
      })
      .catch((err) => {
        console.error("get_report_sales_summary failed:", err);
      });
    return () => {
      alive = false;
    };
  }, [isDesktop, from, to, db.totalSalesCount, db.sales.length, db.debtPayments?.length]);

  const expenses = db.expenses ?? [];
  const debtPayments = db.debtPayments ?? [];
  const todayRange = getPeriodRange("today");
  const monthRange = getPeriodRange("month");

  const todaySummary = useMemo(
    () =>
      mergeServerSummary(
        calcNetProfitSummary(db.sales, expenses, todayRange, debtPayments),
        serverReport?.today,
      ),
    [db.sales, expenses, todayRange.from, todayRange.to, debtPayments, serverReport?.today],
  );
  const monthSummary = useMemo(
    () =>
      mergeServerSummary(
        calcNetProfitSummary(db.sales, expenses, monthRange, debtPayments),
        serverReport?.month,
      ),
    [db.sales, expenses, monthRange.from, monthRange.to, debtPayments, serverReport?.month],
  );
  const periodSummary = useMemo(
    () =>
      mergeServerSummary(
        calcNetProfitSummary(db.sales, expenses, { from, to }, debtPayments),
        serverReport?.period,
      ),
    [db.sales, expenses, from, to, debtPayments, serverReport?.period],
  );
  const localPeriodSales = useMemo(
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
  const periodSales = serverReport ? serverReport.periodSales : localPeriodSales;
  const periodSalesTotal = serverReport
    ? serverReport.periodSalesTotal
    : localPeriodSales.length;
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
  const todayPurchaseSummary = useMemo(
    () => summarizePurchasesInRange(db.purchases, todayRange),
    [db.purchases, todayRange.from, todayRange.to],
  );
  const monthPurchaseSummary = useMemo(
    () => summarizePurchasesInRange(db.purchases, monthRange),
    [db.purchases, monthRange.from, monthRange.to],
  );
  const allPurchaseSummary = useMemo(
    () => summarizePurchasesInRange(db.purchases, {}),
    [db.purchases],
  );
  const periodCashFlow = round(
    periodSummary.totalCollected -
      purchaseSummary.totalPaid -
      periodSummary.expensesTotal,
  );
  const openShift = useMemo(
    () => (db.shifts ?? []).find((s) => s.status === "open") ?? null,
    [db.shifts],
  );
  const openShiftMetrics = useMemo(
    () =>
      openShift
        ? calcShiftMetrics(
            openShift,
            db.sales,
            expenses,
            debtPayments,
            db.purchases ?? [],
          )
        : null,
    [openShift, db.sales, expenses, debtPayments, db.purchases],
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

  const todayCreditPaid = Math.max(
    0,
    round(todaySummary.creditSalesTotal - todaySummary.creditOutstandingTotal),
  );
  const periodCreditPaid = Math.max(
    0,
    round(periodSummary.creditSalesTotal - periodSummary.creditOutstandingTotal),
  );

  const isTodayPreset = from === todayRange.from && to === todayRange.to;
  const isMonthPreset = from === monthRange.from && to === monthRange.to;
  const isAllPreset = !from && !to;

  const tabs: { id: ReportTab; label: string; Icon: typeof CalendarClock }[] = [
    { id: "today", label: "ملخص اليوم", Icon: CalendarClock },
    { id: "sales", label: "المبيعات والأرباح", Icon: TrendingUp },
    { id: "expenses", label: "المصروفات", Icon: Wallet },
    { id: "shifts", label: "الورديات", Icon: Clock3 },
    { id: "debts", label: "الديون", Icon: BookUser },
    { id: "purchases", label: "المشتريات والجرد", Icon: Truck },
  ];

  return (
    <div className="reports-shell">
      {/* Unified Navigation + Date Filter Header Card */}
      <div className="reports-toolbar">
        <div className="reports-tabs">
          {tabs.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className={tab === id ? "is-active" : ""}
              onClick={() => setTab(id)}
            >
              <Icon size={16} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {tab !== "today" && (
          <div className="reports-filter-row">
            <div className="reports-date-inputs">
              <label>
                <span>من</span>
                <input
                  type="date"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </label>
              <label>
                <span>إلى</span>
                <input
                  type="date"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </label>
            </div>
            <div className="reports-presets">
              <button
                type="button"
                className={isTodayPreset ? "is-active" : ""}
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
                className={isMonthPreset ? "is-active" : ""}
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
                className={isAllPreset ? "is-active" : ""}
                onClick={() => {
                  setFrom("");
                  setTo("");
                }}
              >
                كل الفترات
              </button>
            </div>
          </div>
        )}
      </div>

      {/* TAB 1: Today Summary */}
      {tab === "today" && (
        <div className="reports-body">
          <div className="reports-section-head">
            <h2>ملخص اليوم</h2>
            <span className="status-pill is-none" dir="ltr">
              {todayRange.from}
            </span>
          </div>

          <div className="reports-kpi-grid">
            <div className="report-kpi">
              <span className="report-kpi-label">إجمالي مبيعات اليوم</span>
              <strong className="report-kpi-value">{money(todaySummary.revenue)}</strong>
              <small className="report-kpi-sub">
                {todaySummary.salesCount === 1
                  ? "فاتورة واحدة"
                  : todaySummary.salesCount === 2
                    ? "فاتورتان"
                    : `${todaySummary.salesCount} ${todaySummary.salesCount >= 3 && todaySummary.salesCount <= 10 ? "فواتير" : "فاتورة"}`}
              </small>
            </div>

            <div className="report-kpi is-green">
              <span className="report-kpi-label">المحصّل فعلياً اليوم</span>
              <strong className="report-kpi-value green">
                {money(todaySummary.totalCollected)}
              </strong>
              <small className="report-kpi-sub">
                مباشر: {money(todaySummary.directCollectedTotal)} • تحصيل ديون:{" "}
                {money(todaySummary.debtCollectedTotal)}
              </small>
            </div>

            <div
              className={
                "report-kpi" +
                (todaySummary.creditOutstandingTotal > 0 ? " is-danger" : "")
              }
            >
              <span className="report-kpi-label">المبيعات الآجلة اليوم</span>
              <strong
                className={
                  "report-kpi-value" +
                  (todaySummary.creditOutstandingTotal > 0 ? " red" : "")
                }
              >
                {money(todaySummary.creditSalesTotal)}
              </strong>
              <small className="report-kpi-sub">
                {todaySummary.creditSalesTotal > 0 ? (
                  <>
                    المتبقي دين:{" "}
                    <b className={todaySummary.creditOutstandingTotal > 0 ? "red" : "green"}>
                      {money(todaySummary.creditOutstandingTotal)}
                    </b>
                    {todayCreditPaid > 0 && ` • مسدّد: ${money(todayCreditPaid)}`}
                  </>
                ) : (
                  "لا توجد مبيعات آجلة اليوم"
                )}
              </small>
            </div>

            <div
              className={
                "report-kpi" + (todaySummary.netProfit < 0 ? " is-danger" : "")
              }
            >
              <span className="report-kpi-label">صافي ربح اليوم</span>
              <strong
                className={
                  "report-kpi-value " + (todaySummary.netProfit < 0 ? "red" : "green")
                }
              >
                {money(todaySummary.netProfit)}
              </strong>
              <small className="report-kpi-sub">
                الربح {money(todaySummary.grossProfit)} − المصروفات{" "}
                {money(todaySummary.expensesTotal)}
              </small>
            </div>
          </div>

          <div className="reports-split-grid">
            <div className="report-panel-card">
              <div className="report-panel-head">
                <strong>الوردية الحالية</strong>
                {openShift ? (
                  <span className="status-pill is-ok">
                    #{openShift.id}{" "}
                    {openShift.shiftType
                      ? `• ${SHIFT_TYPE_LABELS[openShift.shiftType]}`
                      : ""}
                  </span>
                ) : (
                  <span className="status-pill is-none">لا توجد وردية مفتوحة</span>
                )}
              </div>
              {openShift && openShiftMetrics ? (
                <div className="report-kv-list">
                  <div className="report-kv">
                    <span>الكاشير</span>
                    <b>{getShiftCashierLabel(openShift)}</b>
                  </div>
                  <div className="report-kv">
                    <span>الرصيد الافتتاحي (الفكة)</span>
                    <b>{money(openShift.openingCash)}</b>
                  </div>
                  <div className="report-kv">
                    <span>مبيعات الكاش (صافي)</span>
                    <b>{money(openShiftMetrics.cashSales)}</b>
                  </div>
                  <div className="report-kv">
                    <span>تحصيل ديون كاش</span>
                    <b className="green">
                      {money(openShiftMetrics.debtCashCollected)}
                    </b>
                  </div>
                  <div className="report-kv">
                    <span>مصروفات نقدية بالوردية</span>
                    <b className={openShiftMetrics.cashExpenses > 0 ? "red" : ""}>
                      {money(openShiftMetrics.cashExpenses)}
                    </b>
                  </div>
                  {openShiftMetrics.cashPurchases > 0 && (
                    <div className="report-kv">
                      <span>مشتريات جملة من الدرج</span>
                      <b className="red">
                        {money(openShiftMetrics.cashPurchases)}
                      </b>
                    </div>
                  )}
                  <div className="report-kv is-highlight">
                    <span>النقد المتوقع في الدرج</span>
                    <b className="green">{money(openShiftMetrics.expectedCash)}</b>
                  </div>
                  {admin && onRequestCloseShift && (
                    <button
                      type="button"
                      className="secondary report-inline-action"
                      onClick={() => onRequestCloseShift(openShift)}
                    >
                      تصكير الوردية #{openShift.id}
                    </button>
                  )}
                </div>
              ) : (
                <div className="report-empty-inline">
                  يمكنك فتح وردية جديدة من الشريط العلوي للبدء بتتبع الصندوق.
                </div>
              )}
            </div>

            <div className="report-panel-card">
              <div className="report-panel-head">
                <strong>الوضع المالي العام</strong>
                <span className="status-pill is-none">ملخص سريع</span>
              </div>
              <div className="report-kv-list">
                <div className="report-kv">
                  <span>ديون الزبائن المتبقية</span>
                  <b className={debtTotals.totalBalance > 0 ? "red" : "green"}>
                    {money(debtTotals.totalBalance)}
                  </b>
                </div>
                <div className="report-kv">
                  <span>مستحقات الموردين (آجل)</span>
                  <b className={allPurchaseSummary.totalPayable > 0 ? "red" : "green"}>
                    {money(allPurchaseSummary.totalPayable)}
                  </b>
                </div>
                <div className="report-kv">
                  <span>مشتريات اليوم (توريد بضاعة)</span>
                  <b>{money(todayPurchaseSummary.totalSpend)}</b>
                </div>
                <div className="report-kv">
                  <span>مبيعات هذا الشهر</span>
                  <b>{money(monthSummary.revenue)}</b>
                </div>
                <div className="report-kv">
                  <span>مشتريات هذا الشهر (بضاعة)</span>
                  <b>{money(monthPurchaseSummary.totalSpend)}</b>
                </div>
                <div className="report-kv">
                  <span>مصروفات تشغيلية هذا الشهر</span>
                  <b className={monthSummary.expensesTotal > 0 ? "red" : ""}>
                    {money(monthSummary.expensesTotal)}
                  </b>
                </div>
                <div className="report-kv is-highlight">
                  <span>صافي ربح هذا الشهر</span>
                  <b className={monthSummary.netProfit < 0 ? "red" : "green"}>
                    {money(monthSummary.netProfit)}
                  </b>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Sales & Profit */}
      {tab === "sales" && (
        <div className="reports-body">
          <div className="reports-kpi-grid">
            <div className="report-kpi">
              <span className="report-kpi-label">إجمالي المبيعات</span>
              <strong className="report-kpi-value">{money(periodSummary.revenue)}</strong>
              <small className="report-kpi-sub">{periodSummary.salesCount} فاتورة</small>
            </div>
            <div className="report-kpi is-green">
              <span className="report-kpi-label">إجمالي الربح</span>
              <strong className="report-kpi-value green">
                {money(periodSummary.grossProfit)}
              </strong>
              <small className="report-kpi-sub">
                مرتجعات: {money(periodSummary.returnedTotal)}
              </small>
            </div>
            <div className="report-kpi">
              <span className="report-kpi-label">محصّل مباشر</span>
              <strong className="report-kpi-value green">
                {money(periodSummary.directCollectedTotal)}
              </strong>
              <small className="report-kpi-sub">
                كاش {money(periodSummary.cashTotal)} • بطاقة{" "}
                {money(periodSummary.cardTotal)}
              </small>
            </div>
            <div
              className={
                "report-kpi" +
                (periodSummary.creditOutstandingTotal > 0 ? " is-danger" : "")
              }
            >
              <span className="report-kpi-label">مبيعات آجلة</span>
              <strong
                className={
                  "report-kpi-value" +
                  (periodSummary.creditOutstandingTotal > 0 ? " red" : "")
                }
              >
                {money(periodSummary.creditSalesTotal)}
              </strong>
              <small className="report-kpi-sub">
                المتبقي دين:{" "}
                <b className={periodSummary.creditOutstandingTotal > 0 ? "red" : "green"}>
                  {money(periodSummary.creditOutstandingTotal)}
                </b>
                {periodCreditPaid > 0 && ` • مسدّد: ${money(periodCreditPaid)}`}
              </small>
            </div>
          </div>

          <div className="report-view-switch">
            <button
              type="button"
              className={salesView === "table" ? "is-active" : ""}
              onClick={() => setSalesView("table")}
            >
              <ReceiptText size={16} />
              جدول الفواتير ({periodSalesTotal.toLocaleString("en-US")})
            </button>
            <button
              type="button"
              className={salesView === "analytics" ? "is-active" : ""}
              onClick={() => setSalesView("analytics")}
            >
              <Sparkles size={16} />
              ذكاء المبيعات وتوصيات الشراء
            </button>
          </div>

          {salesView === "analytics" ? (
            <AnalyticsPanel db={db} />
          ) : (
            <div className="tablebox">
              {periodSales.length === 0 ? (
                <div className="empty-analytics">
                  لا توجد فواتير مبيعات ضمن الفترة المحددة.
                </div>
              ) : (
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
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Expenses & Net Profit */}
      {tab === "expenses" && (
        <div className="reports-body">
          <div className="reports-kpi-grid">
            <div className="report-kpi">
              <span className="report-kpi-label">إجمالي الربح (قبل المصروفات)</span>
              <strong className="report-kpi-value">
                {money(periodSummary.grossProfit)}
              </strong>
              <small className="report-kpi-sub">المبيعات − تكلفة البضاعة المباعة</small>
            </div>
            <div className="report-kpi is-danger">
              <span className="report-kpi-label">المصروفات التشغيلية</span>
              <strong className="report-kpi-value red">
                {money(periodSummary.expensesTotal)}
              </strong>
              <small className="report-kpi-sub">{periodSummary.expensesCount} قيد (بدون الجملة)</small>
            </div>
            <div
              className={
                "report-kpi " +
                (periodSummary.netProfit < 0 ? "is-danger" : "is-green")
              }
            >
              <span className="report-kpi-label">صافي الربح النهائي</span>
              <strong
                className={
                  "report-kpi-value " +
                  (periodSummary.netProfit < 0 ? "red" : "green")
                }
              >
                {money(periodSummary.netProfit)}
              </strong>
              <small className="report-kpi-sub">إجمالي الربح − المصروفات التشغيلية</small>
            </div>
            <div className="report-kpi">
              <span className="report-kpi-label">إجمالي المشتريات وحركة السيولة</span>
              <strong className="report-kpi-value">
                {money(purchaseSummary.totalSpend)}
              </strong>
              <small className="report-kpi-sub">
                مدفوع: {money(purchaseSummary.totalPaid)} • صافي السيولة:{" "}
                <b className={periodCashFlow < 0 ? "red" : "green"}>
                  {money(periodCashFlow)}
                </b>
              </small>
            </div>
          </div>
          <div className="analytics-footnote">
            فواتير المشتريات (الجملة) لا تُخصم من صافي الربح لأنها بضاعة مخزّنة؛ تُخصم تكلفة كل قطعة فقط عند بيعها. السيولة = المحصّل − المشتريات المدفوعة − المصروفات التشغيلية.
          </div>

          {expByCat.length > 0 && (
            <div className="report-panel-card">
              <div className="report-panel-head">
                <strong>توزيع المصروفات حسب التصنيف</strong>
              </div>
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
            {periodExpenses.length === 0 ? (
              <div className="empty-analytics">
                لا توجد مصروفات مسجلة ضمن الفترة المحددة.
              </div>
            ) : (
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
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Shifts */}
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
          onRequestCloseShift={onRequestCloseShift}
        />
      )}

      {/* TAB 5: Debts */}
      {tab === "debts" && (
        <div className="reports-body">
          <div className="reports-kpi-grid reports-kpi-3">
            <div className="report-kpi">
              <span className="report-kpi-label">إجمالي الفواتير الآجلة</span>
              <strong className="report-kpi-value">
                {money(debtTotals.totalCredit)}
              </strong>
              <small className="report-kpi-sub">تراكمي لكل الزبائن</small>
            </div>
            <div className="report-kpi is-green">
              <span className="report-kpi-label">تحصيل الديون بالفترة</span>
              <strong className="report-kpi-value green">
                {money(periodSummary.debtCollectedTotal)}
              </strong>
              <small className="report-kpi-sub">الدفعات المسجلة ضمن التاريخ المختار</small>
            </div>
            <div
              className={
                "report-kpi" + (debtTotals.totalBalance > 0 ? " is-danger" : "")
              }
            >
              <span className="report-kpi-label">المتبقي على الزبائن</span>
              <strong
                className={
                  "report-kpi-value " +
                  (debtTotals.totalBalance > 0 ? "red" : "green")
                }
              >
                {money(debtTotals.totalBalance)}
              </strong>
              <small className="report-kpi-sub">
                {debtTotals.debtorsCount} زبون مدين
              </small>
            </div>
          </div>

          <div className="tablebox">
            {debtSummaries.length === 0 ? (
              <div className="empty-analytics">
                لا توجد حسابات ديون للزبائن حالياً.
              </div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>الزبون</th>
                    <th>الهاتف</th>
                    <th>إجمالي الآجل</th>
                    <th>المدفوع</th>
                    <th>المتبقي</th>
                    <th>الحالة</th>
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
                      <td>
                        <span
                          className={
                            "status-pill " +
                            (r.balance > 0 ? "is-expired" : "is-ok")
                          }
                        >
                          {r.balance > 0 ? "مدين" : "مسدد"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: Purchases & Stock Moves */}
      {tab === "purchases" && (
        <div className="reports-body">
          <div className="reports-kpi-grid">
            <div className="report-kpi">
              <span className="report-kpi-label">فواتير المشتريات</span>
              <strong className="report-kpi-value">{purchaseSummary.count}</strong>
              <small className="report-kpi-sub">ضمن الفترة المختارة</small>
            </div>
            <div className="report-kpi">
              <span className="report-kpi-label">إجمالي المشتريات</span>
              <strong className="report-kpi-value">
                {money(purchaseSummary.totalSpend)}
              </strong>
            </div>
            <div className="report-kpi is-green">
              <span className="report-kpi-label">المدفوع للموردين</span>
              <strong className="report-kpi-value green">
                {money(purchaseSummary.totalPaid)}
              </strong>
            </div>
            <div
              className={
                "report-kpi" +
                (purchaseSummary.totalPayable > 0 ? " is-danger" : "")
              }
            >
              <span className="report-kpi-label">المتبقي للموردين</span>
              <strong
                className={
                  "report-kpi-value" +
                  (purchaseSummary.totalPayable > 0 ? " red" : "")
                }
              >
                {money(purchaseSummary.totalPayable)}
              </strong>
            </div>
          </div>

          <div className="report-view-switch">
            <button
              type="button"
              className={purchaseView === "invoices" ? "is-active" : ""}
              onClick={() => setPurchaseView("invoices")}
            >
              <Truck size={16} />
              فواتير المشتريات ({purchaseSummary.items.length})
            </button>
            <button
              type="button"
              className={purchaseView === "moves" ? "is-active" : ""}
              onClick={() => setPurchaseView("moves")}
            >
              <ArrowLeftRight size={16} />
              حركات الجرد والتوريد ({recentMoves.length})
            </button>
          </div>

          {purchaseView === "invoices" ? (
            <div className="tablebox">
              {purchaseSummary.items.length === 0 ? (
                <div className="empty-analytics">
                  لا توجد فواتير مشتريات ضمن الفترة المحددة.
                </div>
              ) : (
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
                    {purchaseSummary.items.map((inv) => {
                      const rec = getPurchaseReconciliation(inv);
                      return (
                        <tr
                          key={inv.id}
                          className={rec.status === "short" ? "purchase-row-short" : undefined}
                        >
                          <td>
                            <span dir="ltr">{inv.invoiceNo}</span>
                            {rec.status === "short" && (
                              <small className="pv2-short-pill">
                                ناقصة (<bdi dir="ltr">-{Math.abs(rec.diff).toFixed(2)}</bdi> د.ل)
                              </small>
                            )}
                            {rec.status === "over" && (
                              <small className="pv2-over-pill">
                                زيادة (<bdi dir="ltr">+{rec.diff.toFixed(2)}</bdi> د.ل)
                              </small>
                            )}
                          </td>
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
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <div className="tablebox">
              {recentMoves.length === 0 ? (
                <div className="empty-analytics">
                  لا توجد حركات مخزون ضمن الفترة المحددة.
                </div>
              ) : (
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
                    {recentMoves.slice(0, 60).map((m, i) => (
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
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
