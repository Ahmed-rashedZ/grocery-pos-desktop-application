import { useReader } from "./scanner";
import { useEffect, useMemo, useState } from "react";
import { TouchKeyboardButton } from "./TouchKeyboard";
import {
  Search,
  Sparkles,
  TrendingUp,
  ShoppingBag,
  BarChart3,
  Package,
  CalendarRange,
} from "lucide-react";
import { api, desktop, Product, Store, getCategoryName, money } from "./data";
import { splitStock } from "./utils/inventory";
import { formatQty, isWeighted } from "./utils/weight";
import {
  AnalyticsPeriod,
  AnalyticsSnapshot,
  AnalyticsSort,
  buildPurchaseRecommendation,
  calcSalesAverages,
  getAnalyticsDateRange,
  getTopSellingItems,
} from "./utils/analytics";

type Props = {
  db: Store;
};

const URGENCY_LABELS = {
  out: "نافد — اطلب فوراً",
  urgent: "أولوية عالية",
  soon: "يُنصح بالشراء",
  ok: "الرصيد كافٍ",
  no_sales: "بلا مبيعات بالفترة",
} as const;

export default function AnalyticsPanel({ db }: Props) {
  const [itemQuery, setItemQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const active = db.products.filter((p) => !p.hidden);
    return active[0]?.id ?? null;
  });
  const [coverageDays, setCoverageDays] = useState(14);
  const [safetyPercent, setSafetyPercent] = useState(20);
  const [period, setPeriod] = useState<AnalyticsPeriod>("30d");
  const [sortBy, setSortBy] = useState<AnalyticsSort>("qty");

  const activeProducts = useMemo(
    () => db.products.filter((p) => !p.hidden),
    [db.products],
  );
  const expenses = db.expenses ?? [];

  const [snapshot, setSnapshot] = useState<AnalyticsSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    setSnapshot(null);
    setFailed(false);
    async function refresh() {
      try {
        const result = await api().get_analytics_totals();
        if (!result?.ok) throw new Error(result?.error);
        if (!cancelled) setSnapshot(result);
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    refresh();
    return () => { cancelled = true; };
  }, [db]);
  const averages = useMemo(
    () => desktop && !snapshot ? null : calcSalesAverages(db.sales, expenses, {
      windowDays: 30, waste: db.waste, snapshot: snapshot ?? undefined,
    }),
    [db.sales, db.waste, expenses, snapshot],
  );

  const topItems = useMemo(
    () =>
      getTopSellingItems(db.sales, db.products, {
        period,
        sortBy,
        limit: 12,
      }),
    [db.sales, db.products, period, sortBy],
  );

  const topPeriodInfo = useMemo(
    () => getAnalyticsDateRange(period),
    [period],
  );

  const filteredProducts = useMemo(() => {
    const term = itemQuery.trim();
    if (!term) return activeProducts.slice(0, 8);
    return activeProducts
      .filter(
        (p) =>
          p.name.includes(term) ||
          (p.code && p.code.includes(term)),
      )
      .slice(0, 10);
  }, [activeProducts, itemQuery]);

  const selectedProduct: Product | null = useMemo(() => {
    if (selectedId === null) return activeProducts[0] ?? null;
    return (
      activeProducts.find((p) => p.id === selectedId) ??
      activeProducts[0] ??
      null
    );
  }, [activeProducts, selectedId]);

  const recommendation = useMemo(() => {
    if (!selectedProduct) return null;
    return buildPurchaseRecommendation(selectedProduct, db.sales, {
      lookbackDays: 30,
      coverageDays,
      safetyPercent,
    });
  }, [selectedProduct, db.sales, coverageDays, safetyPercent]);

  const maxSortValue = useMemo(() => {
    if (!topItems.length) return 1;
    return Math.max(
      1,
      ...topItems.map((it) =>
        sortBy === "profit" ? Math.max(0, it.profit) : it.soldMilli,
      ),
    );
  }, [topItems, sortBy]);

  useReader("page", true, code => {
    const p = activeProducts.find(item => item.code === code);
    if (p) selectItem(p);
    else { setSelectedId(null); setItemQuery(code); }
    return !!p;
  });

  function selectItem(p: Product) {
    setSelectedId(p.id);
    setItemQuery("");
  }

  return (
    <div className="analytics-stack">
      {!averages ? <p role="status">{failed ? "تعذّر تحميل السجل الكامل. أعد فتح التحليلات." : "جاري حساب المتوسطات…"}</p> : (
      <div className="analytics-section">
        <div className="analytics-head">
          <div className="analytics-title">
            <CalendarRange size={19} />
            <h2>متوسط المبيعات اليومي والشهري</h2>
          </div>
          <span className="status-pill is-none">
            الفترة المعتمدة: {averages.periodLabel} • {averages.activeDays} يوم بيع نشط
          </span>
        </div>

        <div className="metrics analytics-metrics">
          <div className="metric-card">
            <span>متوسط الإيرادات اليومي</span>
            <h2>{money(averages.dailyAvgRevenue)}</h2>
            <small>متوسط {averages.dailyAvgOrders.toFixed(1)} فاتورة / يوم</small>
          </div>
          <div className="metric-card">
            <span>متوسط الإيرادات الشهري (30 يوم)</span>
            <h2>{money(averages.monthlyAvgRevenue)}</h2>
            <small>إجمالي الفترة: {money(averages.totalRevenue)}</small>
          </div>
          <div className="metric-card">
            <span>متوسط الربح الإجمالي اليومي</span>
            <h2 className={averages.dailyAvgProfit < 0 ? "red" : "green"}>
              {money(averages.dailyAvgProfit)}
            </h2>
            <small>صافي بعد المصروفات والهالك {money(averages.dailyAvgNetProfit)}</small>
          </div>
          <div className="metric-card">
            <span>متوسط الربح الإجمالي الشهري (30 يوم)</span>
            <h2 className={averages.monthlyAvgProfit < 0 ? "red" : "green"}>
              {money(averages.monthlyAvgProfit)}
            </h2>
            <small>صافي بعد المصروفات والهالك {money(averages.monthlyAvgNetProfit)}</small>
          </div>
        </div>

        {averages.hasOlderHistory && (
          <div className="analytics-footnote">
            ملاحظة السجل الكامل ({averages.spanFrom} إلى {averages.spanTo} •{" "}
            {averages.spanDays} يوماً): متوسط الإيرادات اليومي{" "}
            <b>{money(averages.spanDailyAvgRevenue)}</b> والشهري{" "}
            <b>{money(averages.spanMonthlyAvgRevenue)}</b>، ومتوسط الربح الإجمالي اليومي{" "}
            <b>{money(averages.spanDailyAvgProfit)}</b>.
          </div>
        )}
      </div>)}

      {/* 2. Offline Smart Purchase Recommendation */}
      <div className="analytics-section">
        <div className="analytics-head">
          <div className="analytics-title">
            <Sparkles size={19} />
            <h2>مساعد توصية الشراء (Offline)</h2>
          </div>
          <div className="coverage-controls">
            <label>
              <span>أيام التغطية</span>
              <input
                type="number"
                min="1"
                max="365"
                value={coverageDays}
                onChange={(e) =>
                  setCoverageDays(
                    Math.max(1, Math.min(365, Number(e.target.value) || 1)),
                  )
                }
              />
            </label>
            <div className="quick-days">
              {[7, 14, 30].map((d) => (
                <button
                  key={d}
                  type="button"
                  className={coverageDays === d ? "mini-btn is-active" : "mini-btn"}
                  onClick={() => setCoverageDays(d)}
                >
                  {d} يوم
                </button>
              ))}
            </div>
            <label>
              <span>هامش الأمان %</span>
              <input
                type="number"
                min="0"
                max="100"
                value={safetyPercent}
                onChange={(e) =>
                  setSafetyPercent(
                    Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                  )
                }
              />
            </label>
          </div>
        </div>

        <div className="analytics-search-row">
          <label className="search analytics-search">
            <Search />
            <input
              placeholder="ابحث عن صنف بالاسم أو امسح الباركود لعرض توصية الشراء..."
              value={itemQuery}
              onChange={(e) => setItemQuery(e.target.value)}
            />
            <TouchKeyboardButton label="لوحة المفاتيح للبحث" />
          </label>
          <div className="analytics-chips">
            {filteredProducts.map((p) => (
              <button
                key={p.id}
                type="button"
                className={
                  "analytics-chip" +
                  (selectedProduct?.id === p.id ? " is-selected" : "")
                }
                onClick={() => selectItem(p)}
              >
                <Package size={14} />
                <span>{p.name}</span>
              </button>
            ))}
          </div>
        </div>

        {recommendation && (
          <div className="rec-panel">
            <div className="rec-header">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3>{recommendation.product.name}</h3>
                  <span className="status-pill is-none">
                    {getCategoryName(db, recommendation.product.cat)}
                  </span>
                  <span className={"status-pill rec-badge-" + recommendation.urgency}>
                    {URGENCY_LABELS[recommendation.urgency]}
                  </span>
                </div>
                <small>
                  الاعتماد على مبيعات آخر 30 يوماً بعد خصم المرتجعات •{" "}
                  {recommendation.ordersCount} فاتورة
                  {recommendation.returnedQty > 0
                    ? ` • مرتجعات مخصومة: ${formatQty(recommendation.returnedQty, recommendation.product.unit)}`
                    : ""}
                </small>
              </div>
              {recommendation.product.code && (
                <small dir="ltr">باركود: {recommendation.product.code}</small>
              )}
            </div>

            <div className="rec-grid">
              <div className="rec-stat">
                <span>المباع آخر 30 يوماً</span>
                <b>
                  {formatQty(
                    recommendation.soldQty,
                    recommendation.product.unit,
                  )}
                </b>
                <small>
                  {!isWeighted(recommendation.product) &&
                  recommendation.product.boxSize &&
                  recommendation.product.boxSize > 1
                    ? (() => {
                        const s = splitStock(
                          recommendation.soldQty,
                          recommendation.product.boxSize,
                        );
                        return `${s.boxes} صندوق${s.loose ? ` + ${s.loose} ق` : ""} • ${recommendation.avgDailySales.toFixed(1)} ق/يوم`;
                      })()
                    : `متوسط يومي: ${isWeighted(recommendation.product) ? recommendation.avgDailySales.toFixed(3) + " كجم" : recommendation.avgDailySales.toFixed(1) + " ق"}`}
                </small>
              </div>

              <div className="rec-stat">
                <span>الربح المحقق (30 يوم)</span>
                <b className={recommendation.profit < 0 ? "red" : "green"}>
                  {money(recommendation.profit)}
                </b>
                <small>الإيرادات: {money(recommendation.revenue)}</small>
              </div>

              <div className="rec-stat">
                <span>الرصيد الحالي بالمخزون</span>
                <b
                  className={
                    recommendation.currentStock <= 0 ? "red" : undefined
                  }
                >
                  {formatQty(
                    recommendation.currentStock,
                    recommendation.product.unit,
                  )}
                </b>
                <small>
                  {!isWeighted(recommendation.product) &&
                  recommendation.product.boxSize &&
                  recommendation.product.boxSize > 1
                    ? (() => {
                        const s = splitStock(
                          recommendation.currentStock,
                          recommendation.product.boxSize,
                        );
                        return `${s.boxes} صندوق${s.loose ? ` + ${s.loose} ق` : ""}`;
                      })()
                    : recommendation.daysOfCover !== null
                      ? `يكفي قرابة ${recommendation.daysOfCover} يوم`
                      : "لا يوجد معدل بيع"}
                </small>
              </div>

              <div className="rec-stat rec-stat-highlight">
                <span>كمية الشراء المقترحة</span>
                <b>
                  {formatQty(
                    recommendation.suggestedQty,
                    recommendation.product.unit,
                  )}
                </b>
                <small>
                  {recommendation.suggestedBoxes !== null &&
                  recommendation.suggestedQty > 0
                    ? `أو ${recommendation.suggestedBoxes} صندوق (×${recommendation.product.boxSize}) • ≈ ${money(recommendation.estimatedOrderCost)}`
                    : recommendation.suggestedQty > 0
                      ? `التكلفة التقديرية: ≈ ${money(recommendation.estimatedOrderCost)}`
                      : "لا حاجة للطلب حالياً"}
                </small>
              </div>
            </div>

            <div className={"rec-summary is-" + recommendation.urgency}>
              <ShoppingBag size={20} />
              <div>
                <strong>ملخص التوصية الذكية</strong>
                <p>{recommendation.summary}</p>
                <small className="rec-formula">
                  المعادلة: ({recommendation.avgDailySales} ×{" "}
                  {recommendation.coverageDays} يوم + أمان{" "}
                  {recommendation.safetyStock}) − الرصيد الحالي{" "}
                  {recommendation.currentStock} ={" "}
                  {recommendation.suggestedQty > 0
                    ? formatQty(
                        recommendation.suggestedQty,
                        recommendation.product.unit,
                      )
                    : "0"}
                </small>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 3. Top Selling Items */}
      <div className="analytics-section">
        <div className="analytics-head">
          <div className="analytics-title">
            <TrendingUp size={19} />
            <h2>الأكثر مبيعاً</h2>
            <small>
              ({topPeriodInfo.label}: {topPeriodInfo.from}
              {topPeriodInfo.from !== topPeriodInfo.to
                ? ` إلى ${topPeriodInfo.to}`
                : ""}
              )
            </small>
          </div>
          <div className="analytics-filters">
            <div className="seg-group">
              {(
                [
                  ["today", "اليوم"],
                  ["7d", "آخر 7 أيام"],
                  ["30d", "آخر 30 يوماً"],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={period === val ? "is-active" : ""}
                  onClick={() => setPeriod(val)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="seg-group">
              <button
                type="button"
                className={sortBy === "qty" ? "is-active" : ""}
                onClick={() => setSortBy("qty")}
              >
                <BarChart3 size={15} />
                حسب الكمية
              </button>
              <button
                type="button"
                className={sortBy === "profit" ? "is-active" : ""}
                onClick={() => setSortBy("profit")}
              >
                <TrendingUp size={15} />
                حسب الربح
              </button>
            </div>
          </div>
        </div>

        <div className="tablebox analytics-table">
          {topItems.length === 0 ? (
            <div className="empty-analytics">
              لا توجد مبيعات فعلية خلال {topPeriodInfo.label} (بعد استبعاد
              الفواتير الملغاة والمرتجعات الكاملة).
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>المنتج</th>
                  <th>الكمية المباعة (الصافية)</th>
                  <th>الإيرادات</th>
                  <th>الربح المحقق</th>
                  <th>الرصيد الحالي</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {topItems.map((it, idx) => {
                  const pct = Math.min(
                    100,
                    Math.round(
                      ((sortBy === "profit"
                        ? Math.max(0, it.profit)
                        : it.soldMilli) /
                        maxSortValue) *
                        100,
                    ),
                  );
                  const split =
                    it.unit !== "weight" && it.boxSize > 1
                      ? splitStock(it.soldQty, it.boxSize)
                      : null;
                  return (
                    <tr
                      key={it.productId}
                      className={
                        selectedProduct?.id === it.productId
                          ? "row-selected-analytics"
                          : ""
                      }
                    >
                      <td>
                        <span className={"rank-pill" + (idx < 3 ? " is-top" : "")}>
                          {idx + 1}
                        </span>
                      </td>
                      <td>
                        <div className="top-item-cell">
                          <strong>{it.name}</strong>
                          <div className="top-bar-track">
                            <div
                              className="top-bar-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td>
                        <b>{formatQty(it.soldQty, it.unit)}</b>
                        {split && split.boxes > 0 && (
                          <small className="block-note">
                            {split.boxes} صندوق
                            {split.loose ? ` + ${split.loose} ق` : ""}
                          </small>
                        )}
                        {it.returnedQty > 0 && (
                          <small className="block-note red">
                            مخصوم مرتجع: {formatQty(it.returnedQty, it.unit)}
                          </small>
                        )}
                      </td>
                      <td>{money(it.revenue)}</td>
                      <td>
                        <strong className={it.profit < 0 ? "red" : "green"}>
                          {money(it.profit)}
                        </strong>
                      </td>
                      <td>
                        <span className={it.currentStock <= 0 ? "red" : ""}>
                          {it.hidden
                            ? "مؤرشف"
                            : formatQty(it.currentStock, it.unit)}
                        </span>
                      </td>
                      <td>
                        {!it.hidden && it.product && (
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => selectItem(it.product!)}
                          >
                            تحليل الشراء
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
      </div>
    </div>
  );
}
