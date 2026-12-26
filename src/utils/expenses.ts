import type { DebtPayment, Expense, Sale, Waste } from "../data";
import { round2 } from "./inventory";
import { getSalePaymentSplit } from "./sales";

export const EXPENSE_CATEGORIES = [
  "إيجار",
  "كهرباء وماء",
  "رواتب",
  "صيانة",
  "نقل وتوصيل",
  "مشتريات تشغيلية",
  "أخرى",
] as const;

export type DateRange = {
  from?: string;
  to?: string;
};

export type ProfitSummary = {
  salesCount: number;
  revenue: number;
  cost: number;
  grossProfit: number;
  expensesTotal: number;
  expensesCount: number;
  wasteTotal: number;
  netProfit: number;
  cashTotal: number;
  cardTotal: number;
  directCollectedTotal: number;
  creditSalesTotal: number;
  creditOutstandingTotal: number;
  debtCollectedTotal: number;
  totalCollected: number;
  returnedTotal: number;
};

export function todayISO(base = new Date()): string {
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, "0");
  const d = String(base.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function monthStartISO(base = new Date()): string {
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}-01`;
}

export function localDayISO(dateStr: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return "";
  return todayISO(parsed);
}

export function getPeriodRange(
  preset: "all" | "today" | "month",
  now = new Date(),
): { from: string; to: string } {
  if (preset === "today") {
    const t = todayISO(now);
    return { from: t, to: t };
  }
  if (preset === "month") {
    return { from: monthStartISO(now), to: todayISO(now) };
  }
  return { from: "", to: "" };
}

/**
 * Legacy wholesale purchase rows stored inside expenses must NOT be treated
 * as operating expenses (cost of goods sold is already deducted on each sale).
 */
export function isWholesalePurchaseExpense(e: Pick<Expense, "category" | "purchaseId">): boolean {
  return e.purchaseId != null || e.category === "مشتريات جملة";
}

export function filterExpenses(
  expenses: Expense[],
  opts: DateRange & { category?: string; query?: string; includePurchases?: boolean },
): Expense[] {
  const term = (opts.query ?? "").trim();
  const cat = (opts.category ?? "").trim();
  return expenses.filter((e) => {
    if (!opts.includePurchases && isWholesalePurchaseExpense(e)) return false;
    const d = localDayISO(e.date);
    if (opts.from && d < opts.from) return false;
    if (opts.to && d > opts.to) return false;
    if (cat && cat !== "الكل" && e.category !== cat) return false;
    if (
      term &&
      !e.title.includes(term) &&
      !e.category.includes(term) &&
      !(e.note && e.note.includes(term))
    ) {
      return false;
    }
    return true;
  });
}

export function sumExpenses(expenses: Expense[]): number {
  return round2(
    expenses.reduce(
      (sum, e) => sum + (Number.isFinite(e.amount) && e.amount > 0 ? e.amount : 0),
      0,
    ),
  );
}

export function calcNetProfitSummary(
  sales: Sale[],
  expenses: Expense[],
  range: DateRange = {},
  debtPayments: DebtPayment[] = [],
  waste: Waste[] = [],
): ProfitSummary {
  const filteredSales = sales.filter((s) => {
    if (s.voided) return false;
    const d = localDayISO(s.date);
    if (range.from && d < range.from) return false;
    if (range.to && d > range.to) return false;
    return true;
  });
  const filteredExpenses = filterExpenses(expenses, range);
  const filteredDebtPayments = debtPayments.filter((p) => {
    const d = localDayISO(p.date);
    if (range.from && d < range.from) return false;
    if (range.to && d > range.to) return false;
    return true;
  });

  const revenue = round2(filteredSales.reduce((a, s) => a + s.total, 0));
  const cost = round2(
    filteredSales
      .flatMap((s) => s.items)
      .reduce((a, it) => a + it.cost * it.qty, 0),
  );
  const grossProfit = round2(revenue - cost);
  const expensesTotal = sumExpenses(filteredExpenses);
  const wasteTotal = round2(waste.reduce((sum, entry) => {
    const day = localDayISO(entry.date);
    if ((range.from && day < range.from) || (range.to && day > range.to)) return sum;
    return sum + entry.loss;
  }, 0));
  const netProfit = round2(grossProfit - expensesTotal - wasteTotal);
  const cashTotal = round2(
    filteredSales.reduce((a, s) => a + getSalePaymentSplit(s).cash, 0),
  );
  const cardTotal = round2(
    filteredSales.reduce((a, s) => a + getSalePaymentSplit(s).card, 0),
  );
  const directCollectedTotal = round2(cashTotal + cardTotal);
  const creditSales = filteredSales.filter((s) => s.method === "آجل");
  const creditSalesTotal = round2(
    creditSales.reduce((a, s) => a + s.total, 0),
  );
  const creditOutstandingTotal = round2(
    creditSales.reduce(
      (a, s) => a + Math.max(0, round2(s.total - (s.creditPaid ?? 0))),
      0,
    ),
  );
  const debtCollectedTotal = round2(
    filteredDebtPayments.reduce(
      (a, p) => a + (Number.isFinite(p.amount) && p.amount > 0 ? p.amount : 0),
      0,
    ),
  );
  const totalCollected = round2(directCollectedTotal + debtCollectedTotal);
  const returnedTotal = round2(
    filteredSales.reduce((a, s) => a + (s.returnedTotal || 0), 0),
  );

  return {
    salesCount: filteredSales.length,
    revenue,
    cost,
    grossProfit,
    expensesTotal,
    expensesCount: filteredExpenses.length,
    wasteTotal,
    netProfit,
    cashTotal,
    cardTotal,
    directCollectedTotal,
    creditSalesTotal,
    creditOutstandingTotal,
    debtCollectedTotal,
    totalCollected,
    returnedTotal,
  };
}
