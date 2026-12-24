import type { Expense, Product, Sale } from "../data";
import { round2, splitStock } from "./inventory";
import { isWholesalePurchaseExpense, localDayISO, sumExpenses, todayISO } from "./expenses";
import { calcLineTotal, formatQty, isWeighted, milliToQty, qtyToMilli, roundQty } from "./weight";

export type AnalyticsPeriod = "today" | "7d" | "30d";
export type AnalyticsSort = "qty" | "profit";

export type ItemSalesStat = {
  productId: number;
  name: string;
  code: string;
  unit: "piece" | "weight";
  boxSize: number;
  currentStock: number;
  soldQty: number;
  soldMilli: number;
  returnedQty: number;
  returnedMilli: number;
  revenue: number;
  cost: number;
  profit: number;
  ordersCount: number;
  hidden: boolean;
  product?: Product;
};

export type SalesAverages = {
  windowDays: number;
  from: string;
  to: string;
  activeDays: number;
  totalSalesCount: number;
  totalRevenue: number;
  totalCost: number;
  totalGrossProfit: number;
  totalExpenses: number;
  totalNetProfit: number;
  dailyAvgRevenue: number;
  dailyAvgProfit: number;
  dailyAvgNetProfit: number;
  dailyAvgOrders: number;
  monthlyAvgRevenue: number;
  monthlyAvgProfit: number;
  monthlyAvgNetProfit: number;
  spanDays: number;
  spanFrom: string;
  spanTo: string;
  spanDailyAvgRevenue: number;
  spanMonthlyAvgRevenue: number;
  spanDailyAvgProfit: number;
  spanMonthlyAvgProfit: number;
  hasOlderHistory: boolean;
  periodLabel: string;
};

export type PurchaseUrgency = "out" | "urgent" | "soon" | "ok" | "no_sales";

export type PurchaseRecommendation = {
  product: Product;
  lookbackDays: number;
  coverageDays: number;
  safetyPercent: number;
  soldQty: number;
  returnedQty: number;
  revenue: number;
  profit: number;
  ordersCount: number;
  currentStock: number;
  avgDailySales: number;
  targetNeed: number;
  safetyStock: number;
  grossNeed: number;
  suggestedQty: number;
  suggestedBoxes: number | null;
  suggestedSplit: { boxes: number; loose: number; boxSize: number } | null;
  daysOfCover: number | null;
  urgency: PurchaseUrgency;
  estimatedOrderCost: number;
  summary: string;
};

function shiftDaysISO(base: Date, deltaDays: number): string {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays);
  return todayISO(d);
}

function diffDaysInclusive(fromISO: string, toISO: string): number {
  const [fy, fm, fd] = fromISO.split("-").map(Number);
  const [ty, tm, td] = toISO.split("-").map(Number);
  const a = Date.UTC(fy, fm - 1, fd);
  const b = Date.UTC(ty, tm - 1, td);
  return Math.max(1, Math.round((b - a) / 86400000) + 1);
}

/** Returns local calendar day range (inclusive) for analytics filters. */
export function getAnalyticsDateRange(
  period: AnalyticsPeriod,
  now = new Date(),
): { from: string; to: string; days: number; label: string } {
  const to = todayISO(now);
  if (period === "today") {
    return { from: to, to, days: 1, label: "اليوم" };
  }
  if (period === "7d") {
    return { from: shiftDaysISO(now, -6), to, days: 7, label: "آخر 7 أيام" };
  }
  return { from: shiftDaysISO(now, -29), to, days: 30, label: "آخر 30 يوماً" };
}

export function getLastNDaysRange(
  days: number,
  now = new Date(),
): { from: string; to: string; days: number } {
  const safeDays = Math.max(1, Math.floor(days));
  return {
    from: shiftDaysISO(now, -(safeDays - 1)),
    to: todayISO(now),
    days: safeDays,
  };
}

/** Filters non-voided sales inside the inclusive local date range. */
export function filterSalesInRange(
  sales: Sale[],
  from: string,
  to: string,
): Sale[] {
  return sales.filter((s) => {
    if (s.voided) return false;
    const d = localDayISO(s.date);
    if (!d) return false;
    return d >= from && d <= to;
  });
}

/**
 * Aggregates net per-item sales, discount-allocated revenue, profit, and logged returns
 * for a given local date window. Uses integer milli-units for weights to prevent drift.
 */
export function computeItemSalesStatsInRange(
  sales: Sale[],
  products: Product[],
  from: string,
  to: string,
): ItemSalesStat[] {
  const prodMap = new Map<number, Product>();
  for (const p of products) prodMap.set(p.id, p);

  const acc = new Map<
    number,
    ItemSalesStat & { orderSet: Set<number> }
  >();

  const ensureEntry = (
    productId: number,
    fallbackName: string,
    fallbackUnit?: "piece" | "weight",
  ) => {
    const existing = acc.get(productId);
    if (existing) return existing;
    const p = prodMap.get(productId);
    const unit: "piece" | "weight" =
      isWeighted(p) || fallbackUnit === "weight" ? "weight" : "piece";
    const entry = {
      productId,
      name: p?.name || fallbackName,
      code: p?.code || "",
      unit,
      boxSize: !isWeighted(p) && p?.boxSize && p.boxSize > 1 ? p.boxSize : 0,
      currentStock: p?.stock ?? 0,
      soldQty: 0,
      soldMilli: 0,
      returnedQty: 0,
      returnedMilli: 0,
      revenue: 0,
      cost: 0,
      profit: 0,
      ordersCount: 0,
      hidden: Boolean(p?.hidden),
      product: p,
      orderSet: new Set<number>(),
    };
    acc.set(productId, entry);
    return entry;
  };

  for (const sale of sales) {
    const saleDay = localDayISO(sale.date);
    if (!saleDay || saleDay < from || saleDay > to) continue;

    // Track returned quantities even if the sale later became fully voided
    if (Array.isArray(sale.returns)) {
      for (const ret of sale.returns) {
        const e = ensureEntry(ret.productId, ret.name);
        e.returnedMilli += qtyToMilli(ret.qty);
      }
    }

    if (sale.voided) continue;

    const grossSub = sale.items.reduce(
      (s, it) => s + calcLineTotal(it.price, it.qty),
      0,
    );
    const appliedDiscount = Math.min(grossSub, Math.max(0, sale.discount || 0));

    for (const item of sale.items) {
      const m = qtyToMilli(item.qty);
      if (m <= 0) continue;
      const e = ensureEntry(item.id, item.name, item.unit);
      const lineGross = calcLineTotal(item.price, item.qty);
      const discountShare =
        grossSub > 0 ? appliedDiscount * (lineGross / grossSub) : 0;
      const lineNet = lineGross - discountShare;
      const lineCost = (Number.isFinite(item.cost) ? item.cost : 0) * item.qty;

      e.soldMilli += m;
      e.revenue += lineNet;
      e.cost += lineCost;
      e.orderSet.add(sale.id);
    }
  }

  return Array.from(acc.values()).map((e) => {
    const soldQty = milliToQty(e.soldMilli);
    const returnedQty = milliToQty(e.returnedMilli);
    const revenue = round2(e.revenue);
    const cost = round2(e.cost);
    const profit = round2(revenue - cost);
    return {
      productId: e.productId,
      name: e.name,
      code: e.code,
      unit: e.unit,
      boxSize: e.boxSize,
      currentStock: e.currentStock,
      soldQty,
      soldMilli: e.soldMilli,
      returnedQty,
      returnedMilli: e.returnedMilli,
      revenue,
      cost,
      profit,
      ordersCount: e.orderSet.size,
      hidden: e.hidden,
      product: e.product,
    };
  });
}

export function computeItemSalesStats(
  sales: Sale[],
  products: Product[],
  period: AnalyticsPeriod,
  now = new Date(),
): ItemSalesStat[] {
  const { from, to } = getAnalyticsDateRange(period, now);
  return computeItemSalesStatsInRange(sales, products, from, to);
}

/** Returns top-selling items ranked by net quantity or net profit. */
export function getTopSellingItems(
  sales: Sale[],
  products: Product[],
  opts: {
    period: AnalyticsPeriod;
    sortBy: AnalyticsSort;
    limit?: number;
    now?: Date;
  },
): ItemSalesStat[] {
  const limit = opts.limit ?? 10;
  const stats = computeItemSalesStats(
    sales,
    products,
    opts.period,
    opts.now,
  ).filter((s) => s.soldMilli > 0);

  stats.sort((a, b) => {
    if (opts.sortBy === "profit") {
      if (b.profit !== a.profit) return b.profit - a.profit;
      return b.revenue - a.revenue;
    }
    if (b.soldMilli !== a.soldMilli) return b.soldMilli - a.soldMilli;
    return b.revenue - a.revenue;
  });

  return stats.slice(0, limit);
}

/**
 * Calculates Daily & Monthly average revenue and profit based on actual post-return sales.
 * Reports both the rolling 30-day run-rate and (when older sales exist) the full history span.
 */
export function calcSalesAverages(
  sales: Sale[],
  expenses: Expense[],
  opts?: { windowDays?: number; now?: Date },
): SalesAverages {
  const now = opts?.now ?? new Date();
  const windowDays = Math.max(1, Math.floor(opts?.windowDays ?? 30));
  const { from, to } = getLastNDaysRange(windowDays, now);

  const windowSales = filterSalesInRange(sales, from, to);
  const windowExpenses = expenses.filter((e) => {
    if (isWholesalePurchaseExpense(e)) return false;
    const d = localDayISO(e.date);
    return Boolean(d && d >= from && d <= to);
  });

  const activeDaySet = new Set<string>();
  let totalRevenue = 0;
  let totalCost = 0;
  for (const s of windowSales) {
    const d = localDayISO(s.date);
    if (d) activeDaySet.add(d);
    totalRevenue += s.total;
    for (const it of s.items) {
      totalCost += (Number.isFinite(it.cost) ? it.cost : 0) * it.qty;
    }
  }
  totalRevenue = round2(totalRevenue);
  totalCost = round2(totalCost);
  const totalGrossProfit = round2(totalRevenue - totalCost);
  const totalExpenses = sumExpenses(windowExpenses);
  const totalNetProfit = round2(totalGrossProfit - totalExpenses);

  const dailyAvgRevenue = round2(totalRevenue / windowDays);
  const dailyAvgProfit = round2(totalGrossProfit / windowDays);
  const dailyAvgNetProfit = round2(totalNetProfit / windowDays);
  const dailyAvgOrders = round2(windowSales.length / windowDays);

  const monthlyAvgRevenue = round2(dailyAvgRevenue * 30);
  const monthlyAvgProfit = round2(dailyAvgProfit * 30);
  const monthlyAvgNetProfit = round2(dailyAvgNetProfit * 30);

  // Full non-voided history span (shown clearly when store has sales older than windowDays)
  const allActiveSales = sales.filter((s) => !s.voided && localDayISO(s.date));
  let spanFrom = from;
  let spanTo = to;
  let spanDays = windowDays;
  let spanRev = totalRevenue;
  let spanCost = totalCost;
  let hasOlderHistory = false;

  if (allActiveSales.length > 0) {
    const sortedDays = allActiveSales
      .map((s) => localDayISO(s.date))
      .sort();
    const earliest = sortedDays[0];
    spanTo = to >= sortedDays[sortedDays.length - 1] ? to : sortedDays[sortedDays.length - 1];
    if (earliest < from) {
      hasOlderHistory = true;
      spanFrom = earliest;
      spanDays = diffDaysInclusive(spanFrom, spanTo);
      spanRev = round2(allActiveSales.reduce((a, s) => a + s.total, 0));
      spanCost = round2(
        allActiveSales
          .flatMap((s) => s.items)
          .reduce((a, it) => a + (Number.isFinite(it.cost) ? it.cost : 0) * it.qty, 0),
      );
    }
  }

  const spanGrossProfit = round2(spanRev - spanCost);
  const spanDailyAvgRevenue = round2(spanRev / spanDays);
  const spanMonthlyAvgRevenue = round2(spanDailyAvgRevenue * 30);
  const spanDailyAvgProfit = round2(spanGrossProfit / spanDays);
  const spanMonthlyAvgProfit = round2(spanDailyAvgProfit * 30);

  return {
    windowDays,
    from,
    to,
    activeDays: activeDaySet.size,
    totalSalesCount: windowSales.length,
    totalRevenue,
    totalCost,
    totalGrossProfit,
    totalExpenses,
    totalNetProfit,
    dailyAvgRevenue,
    dailyAvgProfit,
    dailyAvgNetProfit,
    dailyAvgOrders,
    monthlyAvgRevenue,
    monthlyAvgProfit,
    monthlyAvgNetProfit,
    spanDays,
    spanFrom,
    spanTo,
    spanDailyAvgRevenue,
    spanMonthlyAvgRevenue,
    spanDailyAvgProfit,
    spanMonthlyAvgProfit,
    hasOlderHistory,
    periodLabel: `آخر ${windowDays} يوماً (${from} إلى ${to})`,
  };
}

function formatQtyWithBoxes(qty: number, product: Product): string {
  if (isWeighted(product)) {
    return formatQty(qty, "weight");
  }
  const boxSize = product.boxSize && product.boxSize > 1 ? product.boxSize : 0;
  if (boxSize <= 1 || qty < boxSize) {
    return formatQty(qty, "piece");
  }
  const split = splitStock(qty, boxSize);
  return split.loose
    ? `${qty} قطعة (${split.boxes} صندوق + ${split.loose} ق)`
    : `${qty} قطعة (${split.boxes} صندوق)`;
}

/**
 * Offline smart purchase recommendation for a single product:
 * suggestedQty = max(0, avgDailySales * coverageDays + safetyStock - currentStock).
 */
export function buildPurchaseRecommendation(
  product: Product,
  sales: Sale[],
  opts?: {
    lookbackDays?: number;
    coverageDays?: number;
    safetyPercent?: number;
    now?: Date;
  },
): PurchaseRecommendation {
  const now = opts?.now ?? new Date();
  const lookbackDays = Math.max(1, Math.min(365, Math.floor(opts?.lookbackDays ?? 30)));
  const coverageDays = Math.max(1, Math.min(365, Math.floor(opts?.coverageDays ?? 14)));
  const safetyPercent = Math.max(0, Math.min(100, Math.round(opts?.safetyPercent ?? 20)));

  const { from, to } = getLastNDaysRange(lookbackDays, now);
  const stats = computeItemSalesStatsInRange(sales, [product], from, to).find(
    (s) => s.productId === product.id,
  );

  const weighted = isWeighted(product);
  const boxSize = !weighted && product.boxSize && product.boxSize > 1 ? product.boxSize : 0;
  const soldQty = stats?.soldQty ?? 0;
  const returnedQty = stats?.returnedQty ?? 0;
  const revenue = stats?.revenue ?? 0;
  const profit = stats?.profit ?? 0;
  const ordersCount = stats?.ordersCount ?? 0;
  const currentStock = product.stock;

  const avgDailySales = soldQty / lookbackDays;
  const targetNeed = avgDailySales * coverageDays;
  const safetyStock = targetNeed * (safetyPercent / 100);
  const grossNeed = targetNeed + safetyStock;
  const rawSuggested = Math.max(0, grossNeed - currentStock);

  const suggestedQty = weighted
    ? rawSuggested > 0
      ? roundQty(Math.max(0.001, rawSuggested))
      : 0
    : rawSuggested > 0
      ? Math.ceil(rawSuggested)
      : 0;

  const suggestedBoxes =
    !weighted && boxSize > 1 && suggestedQty > 0
      ? Math.ceil(suggestedQty / boxSize)
      : !weighted && boxSize > 1
        ? 0
        : null;

  const suggestedSplit =
    !weighted && boxSize > 1 && suggestedQty > 0
      ? splitStock(suggestedQty, boxSize)
      : null;

  const daysOfCover =
    avgDailySales > 0 ? round2(currentStock / avgDailySales) : null;

  let urgency: PurchaseUrgency = "ok";
  if (currentStock <= 0 && soldQty > 0) urgency = "out";
  else if (soldQty <= 0) urgency = "no_sales";
  else if (daysOfCover !== null && daysOfCover <= 3) urgency = "urgent";
  else if (suggestedQty > 0 || (daysOfCover !== null && daysOfCover < coverageDays))
    urgency = "soon";
  else urgency = "ok";

  const unitCost =
    !weighted && boxSize > 1 && product.boxCost && product.boxCost > 0 && suggestedQty > 0
      ? product.boxCost / boxSize
      : Number.isFinite(product.cost) && product.cost > 0
        ? product.cost
        : 0;
  const estimatedOrderCost = round2(suggestedQty * unitCost);

  const soldText = formatQtyWithBoxes(soldQty, product);
  const stockText = formatQtyWithBoxes(currentStock, product);
  const avgText = weighted
    ? `${roundQty(avgDailySales).toFixed(3)} كجم/يوم`
    : `${avgDailySales.toFixed(1)} قطعة/يوم`;
  const recText =
    suggestedQty > 0
      ? suggestedBoxes && suggestedBoxes > 0
        ? `${suggestedQty} قطعة (ما يعادل ${suggestedBoxes} صندوق كامل ×${boxSize})`
        : formatQty(suggestedQty, product.unit)
      : "0";

  let summary = "";
  if (soldQty <= 0) {
    summary = `لم تُسجَّل مبيعات صافية لصنف "${product.name}" خلال آخر ${lookbackDays} يوماً${returnedQty > 0 ? ` (بعد خصم مرتجعات بقيمة ${formatQty(returnedQty, product.unit)})` : ""}. الرصيد الحالي ${stockText}؛ يُفضّل مراقبة حركة الصنف قبل شراء كميات جديدة.`;
  } else if (urgency === "out") {
    summary = `تنبيه عاجل: الصنف "${product.name}" نافد من المخزون بينما باع ${soldText} خلال آخر ${lookbackDays} يوماً (بمتوسط ${avgText}). يُنصح بشراء ${recText} فوراً لتغطية ${coverageDays} يوماً مع هامش أمان ${safetyPercent}%.`;
  } else if (urgency === "urgent") {
    summary = `أولوية شراء عالية: الرصيد الحالي (${stockText}) يكفي قرابة ${daysOfCover} يوم فقط بناءً على معدل بيع ${avgText}. نوصي بطلب ${recText} لتفادي نفاد الصنف وتغطية ${coverageDays} يوماً + هامش أمان ${safetyPercent}%.`;
  } else if (suggestedQty > 0) {
    summary = `باع "${product.name}" خلال آخر ${lookbackDays} يوماً كمية ${soldText} بمتوسط ${avgText} وربح صافي ${profit.toFixed(2)} د.ل. الرصيد الحالي (${stockText}) يكفي حوالي ${daysOfCover} يوم؛ نقترح شراء ${recText} للوصول إلى تغطية ${coverageDays} يوماً + هامش أمان ${safetyPercent}%.`;
  } else {
    summary = `الرصيد الحالي جيد: لديك ${stockText} من "${product.name}" وهو يكفي قرابة ${daysOfCover} يوم بمعدل البيع الحالي (${avgText})، متجاوزاً هدف التغطية (${coverageDays} يوماً + أمان ${safetyPercent}%). لا حاجة للشراء حالياً.`;
  }

  return {
    product,
    lookbackDays,
    coverageDays,
    safetyPercent,
    soldQty,
    returnedQty,
    revenue,
    profit,
    ordersCount,
    currentStock,
    avgDailySales: roundQty(avgDailySales),
    targetNeed: weighted ? roundQty(targetNeed) : round2(targetNeed),
    safetyStock: weighted ? roundQty(safetyStock) : round2(safetyStock),
    grossNeed: weighted ? roundQty(grossNeed) : round2(grossNeed),
    suggestedQty,
    suggestedBoxes,
    suggestedSplit,
    daysOfCover,
    urgency,
    estimatedOrderCost,
    summary,
  };
}
