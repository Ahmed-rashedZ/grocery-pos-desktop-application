import { useCreditHistory } from "./useCreditHistory";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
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
  UserCheck,
  Printer,
  ChevronDown,
  ChevronUp,
  X,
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
import ShiftWaste from "./ShiftWaste";
import ShiftsPanel from "./ShiftsPanel";
import PaginationBar from "./PaginationBar";
import ExportMenu from "./ExportMenu";
import {
  buildExportFileName,
  exportRowsFile,
  exportSalesFile,
  formatMovesExport,
  formatPurchasesExport,
  type ExportFormat,
} from "./utils/exportData";

type ReportTab =
  | "today"
  | "sales"
  | "cashier"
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

type CashierCreditInvoice = {
  id: number;
  date: string;
  customerId?: number;
  customerName: string;
  total: number;
  creditPaid: number;
  remaining: number;
};

type CashierSettlement = {
  cashier: string;
  salesCount: number;
  revenue: number;
  grossProfit: number;
  cashSales: number;
  cardSales: number;
  returnedTotal: number;
  creditSalesTotal: number;
  creditPaidTotal: number;
  creditOutstandingTotal: number;
  creditInvoices: CashierCreditInvoice[];
  debtPaymentsCount: number;
  debtCashCollected: number;
  debtCardCollected: number;
  debtCollectedTotal: number;
  shiftCount: number;
  openShiftId: number | null;
  shiftCashExpenses: number;
  shiftCashPurchases: number;
  cashToHandOver: number;
  netDrawerCash: number;
};

function mergeServerSummary(
  local: ProfitSummary,
  server: ServerReportAgg | undefined,
  debtCollectedOverride?: number,
): ProfitSummary {
  if (!server) return local;
  const debtCollectedTotal =
    debtCollectedOverride !== undefined
      ? debtCollectedOverride
      : local.debtCollectedTotal;
  const netProfit = round(server.grossProfit - local.expensesTotal - local.wasteTotal);
  const totalCollected = round(
    server.directCollectedTotal + debtCollectedTotal,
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
    debtCollectedTotal,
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
  const [selectedCashier, setSelectedCashier] = useState("");
  const [showCreditDetails, setShowCreditDetails] = useState(true);
  const [printingCashier, setPrintingCashier] = useState(false);
  const [repPage, setRepPage] = useState(1);
  const [repPageSize, setRepPageSize] = useState(20);
  const [pagedReportSales, setPagedReportSales] = useState<{ items: Sale[]; total: number } | null>(null);
  const [pagedReportSalesLoading, setPagedReportSalesLoading] = useState(false);
  const [serverReport, setServerReport] = useState<{
    period: ServerReportAgg;
    today: ServerReportAgg;
    month: ServerReportAgg;
    periodSales: Sale[];
    periodSalesTotal: number;
    cashiers: string[];
    cashierSettlement: CashierSettlement | null;
  } | null>(null);

  const isDesktop = Boolean(
    (window as unknown as { __NIVO_DESKTOP__?: boolean }).__NIVO_DESKTOP__ &&
    (window as unknown as { pywebview?: { api?: { get_report_sales_summary?: unknown } } })
      .pywebview?.api?.get_report_sales_summary,
  );

  useEffect(() => {
    const onAfterPrint = () => {
      document.body.classList.remove("printing-cashier-report");
      setPrintingCashier(false);
    };
    window.addEventListener("afterprint", onAfterPrint);
    return () => {
      window.removeEventListener("afterprint", onAfterPrint);
      document.body.classList.remove("printing-cashier-report");
    };
  }, []);

  useEffect(() => {
    if (!isDesktop) return;
    let alive = true;
    const activeCashier = tab === "cashier" ? selectedCashier.trim() : "";
    const bridge = (
      window as unknown as {
        pywebview: {
          api: {
            get_report_sales_summary: (p: {
              from: string;
              to: string;
              cashier?: string;
            }) => Promise<{
              ok: boolean;
              period?: ServerReportAgg;
              today?: ServerReportAgg;
              month?: ServerReportAgg;
              periodSales?: Sale[];
              periodSalesTotal?: number;
              cashiers?: string[];
              cashierSettlement?: CashierSettlement | null;
            }>;
          };
        };
      }
    ).pywebview.api;
    bridge
      .get_report_sales_summary({
        from,
        to,
        ...(activeCashier ? { cashier: activeCashier } : {}),
      })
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
            cashiers: Array.isArray(res.cashiers) ? res.cashiers : [],
            cashierSettlement: res.cashierSettlement ?? null,
          });
        }
      })
      .catch((err) => {
        console.error("get_report_sales_summary failed:", err);
      });
    return () => {
      alive = false;
    };
  }, [isDesktop, tab, from, to, selectedCashier, db.totalSalesCount, db.sales.length, db.debtPayments?.length, db.shifts?.length]);

  useEffect(() => {
    setRepPage(1);
  }, [tab, salesView, purchaseView, from, to, selectedCashier, repPageSize]);

  useEffect(() => {
    const needsSalesTable =
      (tab === "sales" && salesView === "table") ||
      (tab === "cashier" && Boolean(selectedCashier.trim()));
    if (!isDesktop || !needsSalesTable) return;
    let alive = true;
    setPagedReportSalesLoading(true);
    const activeCashier = tab === "cashier" ? selectedCashier.trim() : "";
    const bridge = (
      window as unknown as {
        pywebview: {
          api: {
            query_sales: (p: {
              from: string;
              to: string;
              cashier?: string;
              financial: boolean;
              excludeVoided: boolean;
              limit: number;
              offset: number;
            }) => Promise<{ ok: boolean; items?: Sale[]; total?: number }>;
          };
        };
      }
    ).pywebview.api;
    bridge
      .query_sales({
        from,
        to,
        ...(activeCashier ? { cashier: activeCashier } : {}),
        financial: true,
        excludeVoided: true,
        limit: repPageSize,
        offset: (repPage - 1) * repPageSize,
      })
      .then((res) => {
        if (alive && res?.ok && Array.isArray(res.items)) {
          const totalCount = Number(res.total) || 0;
          const maxPage = Math.max(1, Math.ceil(totalCount / repPageSize));
          if (repPage > maxPage) {
            setRepPage(maxPage);
            return;
          }
          setPagedReportSales({ items: res.items, total: totalCount });
        }
      })
      .catch((err) => console.error("report query_sales failed:", err))
      .finally(() => {
        if (alive) setPagedReportSalesLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [isDesktop, tab, salesView, from, to, selectedCashier, repPage, repPageSize, db.totalSalesCount, db.sales.length]);

  const expenses = db.expenses ?? [];
  const debtPayments = db.debtPayments ?? [];
  const todayRange = getPeriodRange("today");
  const monthRange = getPeriodRange("month");

  const todaySummary = useMemo(
    () =>
      mergeServerSummary(
        calcNetProfitSummary(db.sales, expenses, todayRange, debtPayments, db.waste),
        serverReport?.today,
      ),
    [db.sales, expenses, todayRange.from, todayRange.to, debtPayments, db.waste, serverReport?.today],
  );
  const monthSummary = useMemo(
    () =>
      mergeServerSummary(
        calcNetProfitSummary(db.sales, expenses, monthRange, debtPayments, db.waste),
        serverReport?.month,
      ),
    [db.sales, expenses, monthRange.from, monthRange.to, debtPayments, db.waste, serverReport?.month],
  );
  const cashierOptions = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    const add = (val?: string | null) => {
      const c = String(val ?? "").trim();
      if (c && !seen.has(c)) {
        seen.add(c);
        names.push(c);
      }
    };
    if (serverReport?.cashiers) {
      for (const n of serverReport.cashiers) add(n);
    }
    for (const sh of db.shifts ?? []) add(sh.cashierName || sh.user);
    for (const s of db.sales) add(s.cashierName || s.user);
    for (const dp of debtPayments) add(dp.cashierName || dp.user);
    return names;
  }, [serverReport?.cashiers, db.shifts, db.sales, debtPayments]);

  const activeCashier = tab === "cashier" ? selectedCashier.trim() : "";

  const localPeriodSales = useMemo(
    () =>
      db.sales.filter((s) => {
        if (s.voided) return false;
        const d = localDayISO(s.date);
        if (from && d < from) return false;
        if (to && d > to) return false;
        if (activeCashier && (s.cashierName || s.user || "").trim() !== activeCashier) {
          return false;
        }
        return true;
      }),
    [db.sales, from, to, activeCashier],
  );

  const localCashierSettlement = useMemo<CashierSettlement | null>(() => {
    if (!activeCashier) return null;
    const base = calcNetProfitSummary(localPeriodSales, [], {}, []);
    const shifts = db.shifts ?? [];
    const shiftsById = new Map<number, Shift>();
    const cashierShiftIds = new Set<number>();
    let shiftCount = 0;
    let openShiftId: number | null = null;
    for (const sh of shifts) {
      shiftsById.set(sh.id, sh);
      if ((sh.cashierName || sh.user || "").trim() !== activeCashier) continue;
      const shDay = localDayISO(sh.openedAt);
      if (from && shDay < from) continue;
      if (to && shDay > to) continue;
      cashierShiftIds.add(sh.id);
      shiftCount += 1;
      if (sh.status === "open") openShiftId = sh.id;
    }
    let debtCashCollected = 0;
    let debtCardCollected = 0;
    let debtPaymentsCount = 0;
    for (const dp of debtPayments) {
      const d = localDayISO(dp.date);
      if (from && d < from) continue;
      if (to && d > to) continue;
      const sh = dp.shiftId !== undefined ? shiftsById.get(dp.shiftId) : undefined;
      const label = ((sh ? sh.cashierName || sh.user : "") || dp.cashierName || dp.user || "").trim();
      if (label !== activeCashier) continue;
      const amt = Number(dp.amount || 0);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      debtPaymentsCount += 1;
      if (dp.method === "cash") debtCashCollected = round(debtCashCollected + amt);
      else debtCardCollected = round(debtCardCollected + amt);
    }
    let shiftCashExpenses = 0;
    for (const e of expenses) {
      if (e.purchaseId != null || e.category === "مشتريات جملة") continue;
      if ((e.paymentMethod || "cash") !== "cash") continue;
      if (e.shiftId == null || !cashierShiftIds.has(e.shiftId)) continue;
      if (e.amount > 0) shiftCashExpenses = round(shiftCashExpenses + e.amount);
    }
    let shiftCashPurchases = 0;
    for (const inv of db.purchases ?? []) {
      for (const pp of inv.payments ?? []) {
        if (!pp.fromDrawer || pp.method !== "cash") continue;
        if (pp.shiftId == null || !cashierShiftIds.has(pp.shiftId)) continue;
        if (pp.amount > 0) shiftCashPurchases = round(shiftCashPurchases + pp.amount);
      }
    }
    const creditInvoices: CashierCreditInvoice[] = [];
    for (const s of localPeriodSales) {
      if (s.method !== "آجل") continue;
      const paid = Math.min(s.total, Math.max(0, round(s.creditPaid ?? 0)));
      const remaining = Math.max(0, round(s.total - paid));
      if (remaining > 0.004) {
        creditInvoices.push({
          id: s.id,
          date: s.date,
          customerId: s.customerId,
          customerName: s.customerName || "زبون",
          total: s.total,
          creditPaid: paid,
          remaining,
        });
      }
    }
    const debtCollectedTotal = round(debtCashCollected + debtCardCollected);
    const cashToHandOver = round(base.cashTotal + debtCashCollected);
    const netDrawerCash = round(cashToHandOver - shiftCashExpenses - shiftCashPurchases);
    return {
      cashier: activeCashier,
      salesCount: base.salesCount,
      revenue: base.revenue,
      grossProfit: base.grossProfit,
      cashSales: base.cashTotal,
      cardSales: base.cardTotal,
      returnedTotal: base.returnedTotal,
      creditSalesTotal: base.creditSalesTotal,
      creditPaidTotal: Math.max(0, round(base.creditSalesTotal - base.creditOutstandingTotal)),
      creditOutstandingTotal: base.creditOutstandingTotal,
      creditInvoices,
      debtPaymentsCount,
      debtCashCollected,
      debtCardCollected,
      debtCollectedTotal,
      shiftCount,
      openShiftId,
      shiftCashExpenses,
      shiftCashPurchases,
      cashToHandOver,
      netDrawerCash,
    };
  }, [activeCashier, localPeriodSales, db.shifts, debtPayments, expenses, db.purchases, from, to]);

  const activeSettlement = activeCashier
    ? (isDesktop && serverReport?.cashierSettlement?.cashier === activeCashier
      ? serverReport.cashierSettlement
      : localCashierSettlement)
    : null;

  const periodSummary = useMemo(() => {
    const localBase = calcNetProfitSummary(
      localPeriodSales,
      expenses,
      { from, to },
      debtPayments,
      db.waste,
    );
    const serverPeriod =
      !activeCashier || serverReport?.cashierSettlement?.cashier === activeCashier
        ? serverReport?.period
        : undefined;
    const debtOverride = activeSettlement ? activeSettlement.debtCollectedTotal : undefined;
    return mergeServerSummary(localBase, serverPeriod, debtOverride);
  }, [localPeriodSales, expenses, from, to, debtPayments, activeCashier, db.waste, serverReport?.period, serverReport?.cashierSettlement, activeSettlement]);

  const periodSalesTotal = isDesktop && pagedReportSales
    ? pagedReportSales.total
    : serverReport && (!activeCashier || serverReport.cashierSettlement?.cashier === activeCashier)
      ? serverReport.periodSalesTotal
      : localPeriodSales.length;
  const periodSales = isDesktop && pagedReportSales
    ? pagedReportSales.items
    : localPeriodSales.slice((repPage - 1) * repPageSize, repPage * repPageSize);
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

  const history = useCreditHistory(db, tab === "debts");
  const debtSummaries = useMemo(
    () => getCustomerDebtSummaries(db.customers, history.rows, debtPayments),
    [db.customers, history.rows, debtPayments],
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
  const monthCashFlow = round(
    monthSummary.totalCollected -
    monthPurchaseSummary.totalPaid -
    monthSummary.expensesTotal,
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
  const pagedReportPurchases = purchaseSummary.items.slice(
    (repPage - 1) * repPageSize,
    repPage * repPageSize,
  );
  const pagedReportMoves = recentMoves.slice(
    (repPage - 1) * repPageSize,
    repPage * repPageSize,
  );

  async function handleExportReportSales(fmt: ExportFormat) {
    const filterParts: string[] = [];
    if (activeCashier) filterParts.push(activeCashier);
    if (!from && !to) filterParts.push("كل-الفترات");
    await exportSalesFile({
      format: fmt,
      fileName: buildExportFileName("تقرير-المبيعات", {
        from,
        to,
        filterLabel: filterParts.length ? filterParts.join("-") : undefined,
        ext: fmt,
      }),
      from,
      to,
      query: "",
      cashier: activeCashier || undefined,
      financial: true,
      excludeVoided: true,
      localRows: localPeriodSales,
      notify,
    });
  }

  async function openInvoiceById(saleId: number) {
    const localFound = db.sales.find((x) => x.id === saleId);
    if (localFound) return openReceipt(localFound);
    if (isDesktop) {
      try {
        const res = await (
          window as unknown as {
            pywebview: {
              api: {
                query_sales: (p: { query: string; limit: number; offset: number }) => Promise<{
                  ok: boolean;
                  items?: Sale[];
                }>;
              };
            };
          }
        ).pywebview.api.query_sales({
          query: String(saleId),
          limit: 1,
          offset: 0,
        });
        if (res?.ok && res.items?.[0]) {
          openReceipt(res.items[0]);
          return;
        }
      } catch (err) {
        console.error("openInvoiceById failed:", err);
      }
    }
    notify("تعذّر العثور على الفاتورة");
  }

  function printCashierSettlement() {
    if (!activeSettlement) return;
    setPrintingCashier(true);
    document.body.classList.add("printing-cashier-report");
    window.setTimeout(() => {
      window.print();
      window.setTimeout(() => {
        document.body.classList.remove("printing-cashier-report");
        setPrintingCashier(false);
      }, 1500);
    }, 80);
  }

  async function handleExportReportPurchases(fmt: ExportFormat) {
    const payload = formatPurchasesExport(purchaseSummary.items);
    await exportRowsFile({
      format: fmt,
      fileName: buildExportFileName("تقرير-المشتريات", { from, to, ext: fmt }),
      ...payload,
      notify,
    });
  }

  async function handleExportReportMoves(fmt: ExportFormat) {
    const payload = formatMovesExport(recentMoves);
    await exportRowsFile({
      format: fmt,
      fileName: buildExportFileName("تقرير-الحركات", { from, to, ext: fmt }),
      ...payload,
      notify,
    });
  }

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
    { id: "cashier", label: "حساب كاشير", Icon: UserCheck },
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
              <span className="report-kpi-label">صافي فواتير اليوم الآجلة</span>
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
                {money(todaySummary.expensesTotal)} − الهالك {money(todaySummary.wasteTotal)}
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
                  <ShiftWaste rows={db.waste?.filter(w => w.shiftId === openShift.id)} />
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
                <div className="report-kv">
                  <span>صافي السيولة هذا الشهر</span>
                  <b className={monthCashFlow < 0 ? "red" : "green"}>
                    {money(monthCashFlow)}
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

      {/* TAB 2: Sales & Profit (Clean, store-wide) */}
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

          <div className="report-action-bar">
            <div className="report-view-switch">
              <button
                type="button"
                className={salesView === "table" ? "is-active" : ""}
                onClick={() => setSalesView("table")}
              >
                <ReceiptText size={16} />
                حركات البيع والترجيع والإلغاء ({periodSalesTotal.toLocaleString("en-US")})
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
            {salesView === "table" && (
              <ExportMenu
                disabled={periodSalesTotal === 0}
                onExport={handleExportReportSales}
              />
            )}
          </div>

          {salesView === "analytics" ? (
            <AnalyticsPanel db={db} />
          ) : (
            <>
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
                        <tr key={s.id + "-" + (s.movementId || 0)}>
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
                              onClick={() => openInvoiceById(s.id)}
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
              <PaginationBar
                page={repPage}
                pageSize={repPageSize}
                totalItems={periodSalesTotal}
                loading={pagedReportSalesLoading}
                unitLabel="فاتورة"
                onPageChange={setRepPage}
                onPageSizeChange={(sz) => {
                  setRepPageSize(sz);
                  setRepPage(1);
                }}
              />
            </>
          )}
        </div>
      )}

      {/* TAB 3: Dedicated Cashier Settlement Page */}
      {tab === "cashier" && (
        <div className="reports-body">
          <div className="cashier-filter-bar">
            <label className="cashier-filter-label">
              <UserCheck size={17} />
              <span>اختر الكاشير:</span>
              <select
                value={selectedCashier}
                onChange={(e) => setSelectedCashier(e.target.value)}
              >
                <option value="">— اختر كاشيراً لعرض حسابه —</option>
                {cashierOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {activeCashier && (
              <div className="cashier-filter-actions">
                <ExportMenu
                  disabled={periodSalesTotal === 0}
                  onExport={handleExportReportSales}
                />
                <button
                  type="button"
                  className="secondary cashier-print-btn"
                  disabled={!activeSettlement}
                  onClick={printCashierSettlement}
                >
                  <Printer size={15} />
                  طباعة كشف الحساب
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => setSelectedCashier("")}
                >
                  <X size={14} />
                  تغيير
                </button>
              </div>
            )}
          </div>

          {!activeSettlement ? (
            <div className="cashier-picker-empty">
              <UserCheck size={32} />
              <h3>اختر الكاشير لعرض وتصكير حسابه</h3>
              <p>
                ستظهر هنا مبيعات الكاش والبطاقة، تحصيل الديون، النقد المطلوب توريده، وفواتيره الآجلة غير المسددة للفترة المحددة.
              </p>
              {cashierOptions.length > 0 && (
                <div className="cashier-quick-chips">
                  {cashierOptions.map((name) => (
                    <button
                      key={name}
                      type="button"
                      className="secondary cashier-chip-btn"
                      onClick={() => setSelectedCashier(name)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="cashier-settlement-head-bar">
                <div>
                  <h3>
                    تصكير حساب الكاشير: <span>{activeSettlement.cashier}</span>
                  </h3>
                  <small>
                    الفترة:{" "}
                    {from && to
                      ? from === to
                        ? from
                        : `${from} إلى ${to}`
                      : from
                        ? `من ${from}`
                        : to
                          ? `حتى ${to}`
                          : "كل الفترات"}
                    {activeSettlement.shiftCount > 0 &&
                      ` • الورديات: ${activeSettlement.shiftCount}`}
                    {activeSettlement.openShiftId !== null &&
                      ` (وردية #${activeSettlement.openShiftId} مفتوحة)`}
                  </small>
                </div>
                <span className="status-pill is-ok">
                  {activeSettlement.salesCount} فاتورة • إجمالي {money(activeSettlement.revenue)}
                </span>
              </div>

              <div className="reports-kpi-grid">
                <div className="report-kpi is-green">
                  <span className="report-kpi-label">النقد المطلوب توريده (كاش)</span>
                  <strong className="report-kpi-value green">
                    {money(activeSettlement.cashToHandOver)}
                  </strong>
                  <small className="report-kpi-sub">
                    كاش المبيعات + تحصيل ديون كاش
                  </small>
                </div>
                <div className="report-kpi">
                  <span className="report-kpi-label">المبيعات المباشرة (صافي)</span>
                  <strong className="report-kpi-value">
                    {money(round(activeSettlement.cashSales + activeSettlement.cardSales))}
                  </strong>
                  <small className="report-kpi-sub">
                    كاش {money(activeSettlement.cashSales)} • بطاقة{" "}
                    {money(activeSettlement.cardSales)}
                  </small>
                </div>
                <div className="report-kpi">
                  <span className="report-kpi-label">تحصيل ديون سابقة</span>
                  <strong className="report-kpi-value green">
                    {money(activeSettlement.debtCollectedTotal)}
                  </strong>
                  <small className="report-kpi-sub">
                    كاش {money(activeSettlement.debtCashCollected)} • بطاقة{" "}
                    {money(activeSettlement.debtCardCollected)} ({activeSettlement.debtPaymentsCount} دفعة)
                  </small>
                </div>
                <div
                  className={
                    "report-kpi" +
                    (activeSettlement.creditOutstandingTotal > 0 ? " is-danger" : "")
                  }
                >
                  <span className="report-kpi-label">ديون فواتيره الآجلة</span>
                  <strong
                    className={
                      "report-kpi-value" +
                      (activeSettlement.creditOutstandingTotal > 0 ? " red" : " green")
                    }
                  >
                    {money(activeSettlement.creditOutstandingTotal)}
                  </strong>
                  <small className="report-kpi-sub">
                    صافي الآجل {money(activeSettlement.creditSalesTotal)} • مسدّد:{" "}
                    {money(activeSettlement.creditPaidTotal)}
                  </small>
                </div>
              </div>

              {(activeSettlement.shiftCashExpenses > 0 ||
                activeSettlement.shiftCashPurchases > 0 ||
                activeSettlement.returnedTotal > 0) && (
                <div className="cashier-drawer-note">
                  {activeSettlement.returnedTotal > 0 && (
                    <span>
                      مرتجعات: <b>{money(activeSettlement.returnedTotal)}</b>
                    </span>
                  )}
                  {activeSettlement.shiftCashExpenses > 0 && (
                    <span>
                      مصروفات الدرج بالورديات:{" "}
                      <b className="red">{money(activeSettlement.shiftCashExpenses)}</b>
                    </span>
                  )}
                  {activeSettlement.shiftCashPurchases > 0 && (
                    <span>
                      مشتريات نقدية من الدرج:{" "}
                      <b className="red">{money(activeSettlement.shiftCashPurchases)}</b>
                    </span>
                  )}
                  {(activeSettlement.shiftCashExpenses > 0 ||
                    activeSettlement.shiftCashPurchases > 0) && (
                    <span>
                      صافي الدرج بعد المصروفات:{" "}
                      <b className="green">{money(activeSettlement.netDrawerCash)}</b>
                    </span>
                  )}
                </div>
              )}

              {activeSettlement.creditInvoices.length > 0 && (
                <div className="cashier-credit-card">
                  <button
                    type="button"
                    className="cashier-credit-toggle"
                    onClick={() => setShowCreditDetails((v) => !v)}
                  >
                    <span>
                      الفواتير الآجلة غير المسددة ({activeSettlement.creditInvoices.length})
                    </span>
                    {showCreditDetails ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                  </button>
                  {showCreditDetails && (
                    <div className="tablebox">
                      <table>
                        <thead>
                          <tr>
                            <th>رقم الفاتورة</th>
                            <th>الزبون</th>
                            <th>التاريخ</th>
                            <th>الإجمالي</th>
                            <th>المسدّد</th>
                            <th>المتبقي دين</th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeSettlement.creditInvoices.map((inv) => (
                            <tr key={inv.id}>
                              <td>
                                <bdi>{invoice(inv.id)}</bdi>
                              </td>
                              <td>{inv.customerName}</td>
                              <td dir="ltr">{dateText(inv.date)}</td>
                              <td>{money(inv.total)}</td>
                              <td className="green">{money(inv.creditPaid)}</td>
                              <td className="red">
                                <b>{money(inv.remaining)}</b>
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="mini-btn"
                                  onClick={() => openInvoiceById(inv.id)}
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
                </div>
              )}

              <div className="report-action-bar">
                <strong className="cashier-table-title">
                  حركات {activeSettlement.cashier} ({periodSalesTotal.toLocaleString("en-US")})
                </strong>
              </div>

              <div className="tablebox">
                {periodSales.length === 0 ? (
                  <div className="empty-analytics">
                    لا توجد فواتير لهذا الكاشير ضمن الفترة المحددة.
                  </div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>رقم الفاتورة</th>
                        <th>التاريخ</th>
                        <th>طريقة الدفع</th>
                        <th>الزبون</th>
                        <th>الإجمالي</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {periodSales.map((s) => (
                        <tr key={s.id + "-" + (s.movementId || 0)}>
                          <td>
                            <bdi>{invoice(s.id)}</bdi>
                          </td>
                          <td dir="ltr">{dateText(s.date)}</td>
                          <td>{formatPaymentLabel(s)}</td>
                          <td>{s.customerName || "—"}</td>
                          <td>
                            <b>{money(s.total)}</b>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="mini-btn"
                              onClick={() => openInvoiceById(s.id)}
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
              <PaginationBar
                page={repPage}
                pageSize={repPageSize}
                totalItems={periodSalesTotal}
                loading={pagedReportSalesLoading}
                unitLabel="فاتورة"
                onPageChange={setRepPage}
                onPageSizeChange={(sz) => {
                  setRepPageSize(sz);
                  setRepPage(1);
                }}
              />
            </>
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
              <small className="report-kpi-sub">إجمالي الربح − المصروفات − الهالك ({money(periodSummary.wasteTotal)})</small>
            </div>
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
      {tab === "debts" && history.status && <p role="status">{history.status}</p>}
      {tab === "debts" && !history.status && (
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
          <div className="analytics-footnote">
            فواتير المشتريات (الجملة) لا تُخصم من صافي الربح لأنها بضاعة مخزّنة؛ تُخصم تكلفة كل قطعة فقط عند بيعها.
          </div>

          <div className="report-action-bar">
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
            <ExportMenu
              disabled={
                purchaseView === "invoices"
                  ? purchaseSummary.items.length === 0
                  : recentMoves.length === 0
              }
              onExport={
                purchaseView === "invoices"
                  ? handleExportReportPurchases
                  : handleExportReportMoves
              }
            />
          </div>

          {purchaseView === "invoices" ? (
            <>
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
                      {pagedReportPurchases.map((inv) => {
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
              <PaginationBar
                page={repPage}
                pageSize={repPageSize}
                totalItems={purchaseSummary.items.length}
                unitLabel="فاتورة"
                onPageChange={setRepPage}
                onPageSizeChange={(sz) => {
                  setRepPageSize(sz);
                  setRepPage(1);
                }}
              />
            </>
          ) : (
            <>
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
                      {pagedReportMoves.map((m, i) => (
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
              <PaginationBar
                page={repPage}
                pageSize={repPageSize}
                totalItems={recentMoves.length}
                unitLabel="حركة"
                onPageChange={setRepPage}
                onPageSizeChange={(sz) => {
                  setRepPageSize(sz);
                  setRepPage(1);
                }}
              />
            </>
          )}
        </div>
      )}

      {printingCashier &&
        activeSettlement &&
        createPortal(
          <div className="cashier-print-sheet" dir="rtl">
            <div className="cps-head">
              <div>
                <h1>كشف تصكير حساب كاشير</h1>
                <div>{db.name || "NIVO"}</div>
              </div>
              <div className="cps-meta-right">
                <strong>الكاشير: {activeSettlement.cashier}</strong>
                <small>
                  الفترة:{" "}
                  {from && to
                    ? from === to
                      ? from
                      : `${from} إلى ${to}`
                    : from
                      ? `من ${from}`
                      : to
                        ? `حتى ${to}`
                        : "كل الفترات"}
                </small>
                <small dir="ltr">تاريخ الطباعة: {dateText(new Date().toISOString())}</small>
              </div>
            </div>

            <div className="cps-grid">
              <div>
                <span>عدد الفواتير</span>
                <strong>{activeSettlement.salesCount}</strong>
              </div>
              <div>
                <span>إجمالي المبيعات</span>
                <strong>{money(activeSettlement.revenue)}</strong>
              </div>
              <div>
                <span>مبيعات الكاش (صافي)</span>
                <strong>{money(activeSettlement.cashSales)}</strong>
              </div>
              <div>
                <span>مبيعات البطاقة (صافي)</span>
                <strong>{money(activeSettlement.cardSales)}</strong>
              </div>
              <div>
                <span>المرتجعات</span>
                <strong>{money(activeSettlement.returnedTotal)}</strong>
              </div>
              <div>
                <span>تحصيل ديون كاش</span>
                <strong>{money(activeSettlement.debtCashCollected)}</strong>
              </div>
              <div>
                <span>تحصيل ديون بطاقة</span>
                <strong>{money(activeSettlement.debtCardCollected)}</strong>
              </div>
              <div className="cps-total">
                <span>النقد المطلوب توريده (كاش)</span>
                <strong>{money(activeSettlement.cashToHandOver)}</strong>
              </div>
            </div>

            {(activeSettlement.shiftCashExpenses > 0 ||
              activeSettlement.shiftCashPurchases > 0) && (
                <div className="cps-note">
                  مصروفات الدرج بالورديات: {money(activeSettlement.shiftCashExpenses)} • مشتريات الدرج:{" "}
                  {money(activeSettlement.shiftCashPurchases)} • صافي الدرج بعد المصروفات:{" "}
                  <strong>{money(activeSettlement.netDrawerCash)}</strong>
                </div>
              )}

            <div className="cps-credit-summary">
              <strong>ملخص المبيعات الآجلة (الديون):</strong>{" "}
              إجمالي الآجل: {money(activeSettlement.creditSalesTotal)} • المسدّد:{" "}
              {money(activeSettlement.creditPaidTotal)} • المتبقي دين:{" "}
              <strong>{money(activeSettlement.creditOutstandingTotal)}</strong>
            </div>

            {activeSettlement.creditInvoices.length > 0 && (
              <table className="cps-table">
                <thead>
                  <tr>
                    <th>رقم الفاتورة</th>
                    <th>الزبون</th>
                    <th>التاريخ</th>
                    <th>الإجمالي</th>
                    <th>المسدّد</th>
                    <th>المتبقي دين</th>
                  </tr>
                </thead>
                <tbody>
                  {activeSettlement.creditInvoices.map((inv) => (
                    <tr key={inv.id}>
                      <td>{invoice(inv.id)}</td>
                      <td>{inv.customerName}</td>
                      <td dir="ltr">{dateText(inv.date)}</td>
                      <td>{money(inv.total)}</td>
                      <td>{money(inv.creditPaid)}</td>
                      <td>
                        <strong>{money(inv.remaining)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <div className="cps-sign">
              <div>توقيع الكاشير: _____________________</div>
              <div>توقيع المدير / المحاسب: _____________________</div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
