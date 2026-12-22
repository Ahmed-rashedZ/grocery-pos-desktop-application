import { useState } from "react";
import {
  Store,
  Product,
  Sale,
  money,
  categories,
  dateText,
  invoice,
  desktop,
  api,
  round,
} from "./data";
import { Photo } from "./App";
import {
  Plus,
  X,
  Pencil,
  Trash2,
  Search,
  Star,
  AlertTriangle,
  CalendarClock,
  SlidersHorizontal,
  Box,
  Calculator,
  PackageX,
} from "lucide-react";
import {
  calcMargin,
  cleanNonNegativeInt,
  cleanNonNegativeMoney,
  cleanPositiveInt,
  combineStock,
  countStoreAlerts,
  getEffectiveBoxCost,
  getEffectiveBoxPrice,
  getEffectiveExpiryAlertDays,
  getEffectiveMinStock,
  getExpiryAlert,
  getProductMargins,
  getStockAlert,
  getStoreThresholds,
  round2,
  splitStock,
  type MarginInfo,
} from "./utils/inventory";
import { formatPaymentLabel, getSalePaymentSplit } from "./utils/sales";

type Props = {
  db: Store;
  page: number;
  title: string;
  admin: boolean;
  save: (s: Store) => Promise<boolean>;
  notify: (s: string) => void;
  openReceipt: (s: Sale) => void;
};

type Draft = {
  name: string;
  code: string;
  cat: number;
  pic: string;
  quick: boolean;
  boxSize: string;
  boxes: string;
  loose: string;
  stock: string;
  cost: string;
  price: string;
  boxCost: string;
  boxPrice: string;
  expiryDate: string;
  minStock: string;
  expiryAlertDays: string;
  reason: string;
};

const day = (s: string) => new Date(s).toLocaleDateString("sv-SE");
const empty: Product = {
  id: 0,
  code: "",
  name: "",
  price: 0,
  cost: 0,
  cat: 1,
  pic: "",
  stock: 0,
};

function makeDraft(p: Product): Draft {
  const b = splitStock(p.stock, p.boxSize);
  return {
    name: p.name,
    code: p.code,
    cat: p.cat,
    pic: p.pic,
    quick: Boolean(p.quick),
    boxSize: p.boxSize ? String(p.boxSize) : "",
    boxes: b.boxSize > 1 ? String(b.boxes) : "0",
    loose: String(b.boxSize > 1 ? b.loose : b.total),
    stock: String(b.total),
    cost: p.id || p.cost ? String(p.cost) : "",
    price: p.id || p.price ? String(p.price) : "",
    boxCost: p.boxCost !== undefined ? String(p.boxCost) : "",
    boxPrice: p.boxPrice !== undefined ? String(p.boxPrice) : "",
    expiryDate: p.expiryDate ?? "",
    minStock: p.minStock !== undefined ? String(p.minStock) : "",
    expiryAlertDays:
      p.expiryAlertDays !== undefined ? String(p.expiryAlertDays) : "",
    reason: "جرد",
  };
}

function MarginBadge({ margin }: { margin: MarginInfo }) {
  return (
    <span
      className={
        "margin-chip " +
        (margin.isLoss ? "is-loss" : margin.profit > 0 ? "is-gain" : "is-flat")
      }
      title="هامش الربح = (البيع − الشراء) ÷ البيع × 100"
    >
      {margin.isLoss ? "خسارة " : ""}
      {margin.percent.toFixed(1)}%
    </span>
  );
}

function MarginCard({
  label,
  margin,
  derivedNote,
}: {
  label: string;
  margin: MarginInfo;
  derivedNote?: string;
}) {
  return (
    <div
      className={
        "margin-box " +
        (margin.isLoss ? "is-loss" : margin.profit > 0 ? "is-gain" : "is-flat")
      }
    >
      <div className="margin-box-head">
        <strong>{label}</strong>
        {derivedNote && <small>{derivedNote}</small>}
      </div>
      <div className="margin-box-stats">
        <div>
          <span>الربح</span>
          <b>
            {margin.profit > 0 ? "+" : ""}
            {money(margin.profit)}
          </b>
        </div>
        <div>
          <span>هامش الربح</span>
          <b>{margin.percent.toFixed(1)}%</b>
        </div>
        <div>
          <span>الزيادة ع/ التكلفة</span>
          <b>
            {margin.markupPercent !== null
              ? `${margin.markupPercent.toFixed(1)}%`
              : "—"}
          </b>
        </div>
      </div>
    </div>
  );
}

export default function Manager({
  db,
  page,
  title,
  save,
  notify,
  admin,
  openReceipt,
}: Props) {
  const [edit, set] = useState<Product | null>(null),
    [draft, setDraft] = useState<Draft>(() => makeDraft(empty)),
    [q, search] = useState(""),
    [mode, choose] = useState("الكل"),
    [from, start] = useState(""),
    [to, end] = useState(""),
    [confirm, ask] = useState<Sale | Product | null>(null),
    [bulkOpen, setBulkOpen] = useState(false);

  const inventory = page === 3,
    report = page === 4,
    thresholds = getStoreThresholds(db),
    allActiveProducts = db.products.filter((p) => !p.hidden),
    alerts = countStoreAlerts(allActiveProducts, db);

  const term = q.trim();
  const products = allActiveProducts.filter((p) => {
    const matchesSearch =
      !term || p.name.includes(term) || (p.code && p.code.includes(term));
    if (!matchesSearch) return false;
    if (inventory && mode === "مخزون منخفض") {
      return getStockAlert(p, db).level !== "ok";
    }
    if (inventory && mode === "الصلاحية") {
      const ex = getExpiryAlert(p, db).level;
      return ex === "soon" || ex === "expired";
    }
    if (inventory && mode === "منتهي الصلاحية") {
      return getExpiryAlert(p, db).level === "expired";
    }
    return true;
  });

  const sales = db.sales.filter(
      (s) =>
        (!from || day(s.date) >= from) &&
        (!to || day(s.date) <= to) &&
        (!report || !s.voided) &&
        invoice(s.id).includes(q),
    ),
    income = sales.reduce((a, b) => a + b.total, 0),
    cost = sales
      .flatMap((s) => s.items)
      .reduce((a, b) => a + b.cost * b.qty, 0),
    cashTotal = round(
      sales.reduce((a, s) => a + getSalePaymentSplit(s).cash, 0),
    ),
    cardTotal = round(
      sales.reduce((a, s) => a + getSalePaymentSplit(s).card, 0),
    ),
    returnedSum = round(
      sales.reduce((a, s) => a + (s.returnedTotal || 0), 0),
    );

  function openEdit(p: Product) {
    set(p);
    setDraft(makeDraft(p));
  }

  function updateDraft(patch: Partial<Draft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
  }

  function onBoxSizeChange(val: string) {
    const newSize = cleanPositiveInt(val) ?? 0;
    const currentTotal = cleanNonNegativeInt(draft.stock) ?? 0;
    if (newSize > 1) {
      const split = splitStock(currentTotal, newSize);
      updateDraft({
        boxSize: val,
        boxes: String(split.boxes),
        loose: String(split.loose),
        stock: String(split.total),
      });
    } else {
      updateDraft({
        boxSize: val,
        boxes: "0",
        loose: String(currentTotal),
      });
    }
  }

  function onBoxesOrLooseChange(nextBoxes: string, nextLoose: string) {
    const size = cleanPositiveInt(draft.boxSize) ?? 0;
    const b = cleanNonNegativeInt(nextBoxes) ?? 0;
    const l = cleanNonNegativeInt(nextLoose) ?? 0;
    const total = combineStock(b, l, size);
    updateDraft({ boxes: nextBoxes, loose: nextLoose, stock: String(total) });
  }

  function onTotalStockChange(val: string) {
    const size = cleanPositiveInt(draft.boxSize) ?? 0;
    const total = cleanNonNegativeInt(val) ?? 0;
    if (size > 1) {
      const split = splitStock(total, size);
      updateDraft({
        stock: val,
        boxes: String(split.boxes),
        loose: String(split.loose),
      });
    } else {
      updateDraft({ stock: val, loose: val });
    }
  }

  function deriveCostFromBox() {
    const size = cleanPositiveInt(draft.boxSize);
    const bCost = cleanNonNegativeMoney(draft.boxCost);
    if (!size || bCost === undefined) return;
    updateDraft({ cost: String(round2(bCost / size)) });
  }

  function deriveBoxCostFromPiece() {
    const size = cleanPositiveInt(draft.boxSize);
    const uCost = cleanNonNegativeMoney(draft.cost);
    if (!size || uCost === undefined) return;
    updateDraft({ boxCost: String(round2(uCost * size)) });
  }

  function derivePriceFromBox() {
    const size = cleanPositiveInt(draft.boxSize);
    const bPrice = cleanNonNegativeMoney(draft.boxPrice);
    if (!size || bPrice === undefined) return;
    updateDraft({ price: String(round2(bPrice / size)) });
  }

  function deriveBoxPriceFromPiece() {
    const size = cleanPositiveInt(draft.boxSize);
    const uPrice = cleanNonNegativeMoney(draft.price);
    if (!size || uPrice === undefined) return;
    updateDraft({ boxPrice: String(round2(uPrice * size)) });
  }

  async function submit() {
    if (!edit) return;
    const nextStock = cleanNonNegativeInt(draft.stock);
    if (nextStock === undefined) return notify("أدخل كمية رصيد صحيحة (0 أو أكثر)");

    const p: Product = {
      ...edit,
      id: edit.id || Date.now(),
      stock: nextStock,
    };

    const expClean = draft.expiryDate.trim();
    if (expClean) p.expiryDate = expClean;
    else delete p.expiryDate;

    const minStockClean = cleanNonNegativeInt(draft.minStock);
    if (minStockClean !== undefined) p.minStock = minStockClean;
    else delete p.minStock;

    const expDaysClean = cleanNonNegativeInt(draft.expiryAlertDays);
    if (expDaysClean !== undefined) p.expiryAlertDays = expDaysClean;
    else delete p.expiryAlertDays;

    if (!inventory) {
      const nameClean = draft.name.trim();
      const codeClean = draft.code.trim();
      const costClean = cleanNonNegativeMoney(draft.cost) ?? 0;
      const priceClean = cleanNonNegativeMoney(draft.price) ?? 0;
      const boxSizeClean = cleanPositiveInt(draft.boxSize);
      const boxCostClean = cleanNonNegativeMoney(draft.boxCost);
      const boxPriceClean = cleanNonNegativeMoney(draft.boxPrice);

      if (!nameClean) return notify("أدخل اسم المنتج");
      if (priceClean <= 0) return notify("أدخل سعر بيع صحيح أكبر من صفر");
      if (
        codeClean &&
        db.products.some(
          (a) => a.code === codeClean && a.id !== p.id && !a.hidden,
        )
      ) {
        return notify("الباركود مسجل لصنف آخر");
      }

      p.name = nameClean;
      p.code = codeClean;
      p.cat = Number(draft.cat) || 1;
      p.cost = costClean;
      p.price = priceClean;
      p.pic = draft.pic;

      if (draft.quick) p.quick = true;
      else delete p.quick;

      if (boxSizeClean) {
        p.boxSize = boxSizeClean;
        if (boxCostClean !== undefined && boxCostClean > 0) {
          p.boxCost = boxCostClean;
        } else {
          delete p.boxCost;
        }
        if (boxPriceClean !== undefined && boxPriceClean > 0) {
          p.boxPrice = boxPriceClean;
        } else {
          delete p.boxPrice;
        }
      } else {
        delete p.boxSize;
        delete p.boxCost;
        delete p.boxPrice;
      }
    }

    const moves =
      p.stock !== edit.stock
        ? [
            {
              name: p.name,
              from: edit.stock,
              to: p.stock,
              date: new Date().toISOString(),
              reason: draft.reason || (edit.id ? "تعديل" : "رصيد افتتاحي"),
            },
            ...db.moves,
          ]
        : db.moves;

    if (
      await save({
        ...db,
        moves,
        products: edit.id
          ? db.products.map((a) => (a.id === p.id ? p : a))
          : [p, ...db.products],
      })
    ) {
      set(null);
      notify("تم الحفظ");
    }
  }

  async function saveGlobalThresholds(
    lowVal: number,
    expiryVal: number,
    applyAll: boolean,
  ) {
    const nextProducts = applyAll
      ? db.products.map((p) => {
          const copy = { ...p };
          delete copy.minStock;
          delete copy.expiryAlertDays;
          return copy;
        })
      : db.products;
    if (
      await save({
        ...db,
        lowStockThreshold: lowVal,
        expiryAlertDays: expiryVal,
        products: nextProducts,
      })
    ) {
      setBulkOpen(false);
      notify(
        applyAll
          ? "تم تحديث وتطبيق التنبيهات على جميع الأصناف"
          : "تم تحديث حدود التنبيه الافتراضية",
      );
    }
  }

  async function toggleQuick(product: Product) {
    const nextProducts = db.products.map((a) => {
      if (a.id !== product.id) return a;
      if (a.quick) {
        const rest = { ...a };
        delete rest.quick;
        return rest;
      }
      return { ...a, quick: true };
    });
    if (await save({ ...db, products: nextProducts })) {
      notify(
        product.quick
          ? "تمت الإزالة من القائمة السريعة"
          : "تمت الإضافة إلى القائمة السريعة",
      );
    }
  }

  async function remove() {
    if (!confirm) return;
    const next = { ...db };
    if ("items" in confirm) {
      next.sales = db.sales.map((s) =>
        s.id === confirm.id ? { ...s, voided: true } : s,
      );
      next.products = db.products.map((p) => ({
        ...p,
        stock: p.stock + (confirm.items.find((i) => i.id === p.id)?.qty || 0),
      }));
    } else
      next.products = db.products.map((p) =>
        p.id === confirm.id ? { ...p, hidden: true } : p,
      );
    if (await save(next)) {
      ask(null);
      notify("تم التنفيذ");
    }
  }

  // Live preview values for the Add/Edit dialog
  const draftBoxSize = cleanPositiveInt(draft.boxSize) ?? 0;
  const draftCost = cleanNonNegativeMoney(draft.cost) ?? 0;
  const draftPrice = cleanNonNegativeMoney(draft.price) ?? 0;
  const draftBoxCostRaw = cleanNonNegativeMoney(draft.boxCost);
  const draftBoxPriceRaw = cleanNonNegativeMoney(draft.boxPrice);
  const draftStockVal = cleanNonNegativeInt(draft.stock) ?? 0;
  const draftPieceMargin = calcMargin(draftCost, draftPrice);
  const draftEffBoxCost =
    draftBoxSize >= 1
      ? draftBoxCostRaw !== undefined && draftBoxCostRaw > 0
        ? { value: draftBoxCostRaw, derived: false }
        : { value: round2(draftCost * draftBoxSize), derived: true }
      : null;
  const draftEffBoxPrice =
    draftBoxSize >= 1
      ? draftBoxPriceRaw !== undefined && draftBoxPriceRaw > 0
        ? { value: draftBoxPriceRaw, derived: false }
        : { value: round2(draftPrice * draftBoxSize), derived: true }
      : null;
  const draftBoxMargin =
    draftEffBoxCost && draftEffBoxPrice
      ? calcMargin(draftEffBoxCost.value, draftEffBoxPrice.value)
      : null;
  const draftStockAlert = getStockAlert(
    { stock: draftStockVal, minStock: cleanNonNegativeInt(draft.minStock) },
    db,
  );
  const draftExpiryAlert = getExpiryAlert(
    {
      expiryDate: draft.expiryDate.trim() || undefined,
      expiryAlertDays: cleanNonNegativeInt(draft.expiryAlertDays),
    },
    db,
  );

  return (
    <section className="manager">
      <div className="heading">
        <h1>{title}</h1>
        <div className="flex items-center gap-3 flex-wrap">
          {inventory && admin && (
            <button
              className="secondary"
              onClick={() => setBulkOpen(true)}
            >
              <SlidersHorizontal size={18} />
              إعدادات التنبيه العامة
            </button>
          )}
          {page === 2 && (
            <button className="primary" onClick={() => openEdit(empty)}>
              <Plus />
              إضافة منتج
            </button>
          )}
        </div>
      </div>

      {page === 5 ? (
        <form
          className="panel panel-wide"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const lowThreshold =
              cleanNonNegativeInt(f.get("lowStockThreshold")) ??
              thresholds.lowStockThreshold;
            const expDays =
              cleanNonNegativeInt(f.get("expiryAlertDays")) ??
              thresholds.expiryAlertDays;
            const applyAll = f.has("applyAllThresholds");
            const nextProducts = applyAll
              ? db.products.map((p) => {
                  const copy = { ...p };
                  delete copy.minStock;
                  delete copy.expiryAlertDays;
                  return copy;
                })
              : db.products;
            if (
              await save({
                ...db,
                name: String(f.get("name")).trim() || "codex",
                width: Number(f.get("width")),
                auto: f.has("auto"),
                lowStockThreshold: lowThreshold,
                expiryAlertDays: expDays,
                products: nextProducts,
              })
            ) {
              notify(
                applyAll
                  ? "تم حفظ الإعدادات وتطبيق حدود التنبيه على جميع الأصناف"
                  : "تم حفظ الإعدادات",
              );
            }
          }}
        >
          <label>
            اسم المحل (يظهر في الشعار والفاتورة)
            <input required name="name" defaultValue={db.name || "codex"} />
          </label>
          <label>
            عرض ورق الطابعة الحرارية
            <select name="width" defaultValue={db.width}>
              <option value={80}>80 مم</option>
              <option value={58}>58 مم</option>
            </select>
          </label>
          <label className="check-row">
            <input type="checkbox" name="auto" defaultChecked={db.auto} />
            فتح نافذة الطباعة بعد البيع
          </label>

          <div className="settings-section">
            <h3>إعدادات تنبيهات المخزون والصلاحية العامة</h3>
            <div className="grid-2">
              <label>
                الحد الأدنى الافتراضي للرصيد (قطعة)
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  name="lowStockThreshold"
                  defaultValue={thresholds.lowStockThreshold}
                />
              </label>
              <label>
                أيام التنبيه قبل انتهاء الصلاحية
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  name="expiryAlertDays"
                  defaultValue={thresholds.expiryAlertDays}
                />
              </label>
            </div>
            <label className="check-row">
              <input type="checkbox" name="applyAllThresholds" />
              تطبيق جماعي على جميع الأصناف (إزالة الحدود الفردية المخصصة)
            </label>
            <small>
              تُطبّق هذه القيم افتراضياً على كل صنف لم يُحدد له حد مخصص. ويمكنك
              تخصيص حد مستقل لكل صنف من نافذة تعديل الصنف أو المخزون.
            </small>
          </div>

          <small>
            اختر الطابعة ومقاس الورق من نافذة الطباعة، وأوقف الرؤوس والتذييلات.
            اضبط قارئ الباركود على وضع لوحة المفاتيح مع Enter.
          </small>
          <button className="primary">حفظ الإعدادات</button>
          {!desktop && (
            <a
              className="secondary flex items-center justify-center min-h-12"
              href="./ZadPOS.zip"
              download
            >
              تنزيل مشروع ويندوز (ZIP)
            </a>
          )}
          {desktop && (
            <button
              type="button"
              className="secondary"
              onClick={async () =>
                notify(
                  (await api().backup())
                    ? "حُفظت نسخة في مجلد مستندات المستخدم"
                    : "تعذّر النسخ",
                )
              }
            >
              نسخة احتياطية لقاعدة البيانات
            </button>
          )}
        </form>
      ) : (
        <>
          {(inventory || page === 2) && (
            <div className="metrics alert-metrics">
              <button
                type="button"
                className={"metric-card" + (inventory && mode === "الكل" ? " is-active" : "")}
                onClick={() => inventory && choose("الكل")}
              >
                <span>إجمالي الأصناف</span>
                <h2>{allActiveProducts.length}</h2>
              </button>
              <button
                type="button"
                className={
                  "metric-card " +
                  (alerts.lowStock + alerts.outOfStock > 0 ? "is-warn" : "") +
                  (inventory && mode === "مخزون منخفض" ? " is-active" : "")
                }
                onClick={() => inventory && choose("مخزون منخفض")}
              >
                <span>
                  <PackageX size={16} />
                  مخزون منخفض / نافد
                </span>
                <h2>{alerts.lowStock + alerts.outOfStock}</h2>
                <small>
                  نافد: {alerts.outOfStock} • منخفض: {alerts.lowStock}
                </small>
              </button>
              <button
                type="button"
                className={
                  "metric-card " +
                  (alerts.expiringSoon > 0 ? "is-warn" : "") +
                  (inventory && mode === "الصلاحية" ? " is-active" : "")
                }
                onClick={() => inventory && choose("الصلاحية")}
              >
                <span>
                  <CalendarClock size={16} />
                  قريب الانتهاء
                </span>
                <h2>{alerts.expiringSoon}</h2>
                <small>الحد العام: {thresholds.expiryAlertDays} يوم</small>
              </button>
              <button
                type="button"
                className={
                  "metric-card " +
                  (alerts.expired > 0 ? "is-danger" : "") +
                  (inventory && mode === "منتهي الصلاحية" ? " is-active" : "")
                }
                onClick={() => inventory && choose("منتهي الصلاحية")}
              >
                <span>
                  <AlertTriangle size={16} />
                  منتهي الصلاحية
                </span>
                <h2>{alerts.expired}</h2>
                <small>راجعها فوراً</small>
              </button>
            </div>
          )}

          <div className="filters">
            {!report && (
              <label className="search">
                <Search />
                <input
                  placeholder={
                    page === 1 ? "رقم الفاتورة" : "اسم المنتج أو الباركود"
                  }
                  value={q}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
            )}
            {(report || page === 1) && (
              <>
                من
                <input
                  type="date"
                  value={from}
                  onChange={(e) => start(e.target.value)}
                />
                إلى
                <input
                  type="date"
                  value={to}
                  onChange={(e) => end(e.target.value)}
                />
                <button
                  className="secondary"
                  onClick={() => {
                    start("");
                    end("");
                  }}
                >
                  كل الفترات
                </button>
              </>
            )}
            {inventory &&
              [
                ["الكل", allActiveProducts.length],
                ["مخزون منخفض", alerts.lowStock + alerts.outOfStock],
                ["الصلاحية", alerts.expiringSoon + alerts.expired],
                ["منتهي الصلاحية", alerts.expired],
                ["سجل الجرد", db.moves.length],
              ].map(([a, count]) => (
                <button
                  key={a as string}
                  className={mode === a ? "primary" : "secondary"}
                  onClick={() => choose(a as string)}
                >
                  {a}
                  {typeof count === "number" && count > 0 && a !== "الكل" && a !== "سجل الجرد" && (
                    <em className="filter-count">{count}</em>
                  )}
                </button>
              ))}
          </div>

          {report && (
            <div className="metrics">
              {[
                "عدد الفواتير",
                "إجمالي المبيعات",
                "إجمالي الربح",
                "مبيعات نقدية (الصندوق)",
                "مبيعات البطاقة",
                ...(returnedSum > 0 ? ["إجمالي المرتجعات"] : []),
              ].map((s, i) => (
                <div key={s}>
                  {s}
                  <h2 className={s === "إجمالي المرتجعات" ? "red" : ""}>
                    {
                      [
                        sales.length,
                        money(income),
                        money(round(income - cost)),
                        money(cashTotal),
                        money(cardTotal),
                        money(returnedSum),
                      ][i]
                    }
                  </h2>
                </div>
              ))}
            </div>
          )}

          <div className="tablebox">
            {report || page === 1 ? (
              <table>
                <thead>
                  <tr>
                    {[
                      "رقم الفاتورة",
                      "التاريخ",
                      "المستخدم",
                      "طريقة الدفع",
                      "الإجمالي",
                      "",
                    ].map((s) => (
                      <th key={s}>{s}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sales.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <bdi>{invoice(s.id)}</bdi>
                      </td>
                      <td dir="ltr">{dateText(s.date)}</td>
                      <td>{s.user}</td>
                      <td>
                        <div className="cell-stack">
                          <span className={s.method === "مقسم" ? "split-badge" : ""}>
                            {s.method === "مقسم" ? formatPaymentLabel(s) : s.method}
                          </span>
                          {(s.returnedTotal ?? 0) > 0 && (
                            <small className="red">
                              مرتجع: {money(s.returnedTotal || 0)}
                            </small>
                          )}
                        </div>
                      </td>
                      <td>{s.voided ? "ملغاة" : money(s.total)}</td>
                      <td>
                        <div className="flex gap-5">
                          <button
                            className="green"
                            onClick={() => openReceipt(s)}
                          >
                            عرض الفاتورة
                          </button>
                          {admin && !s.voided && !report && (
                            <button className="red" onClick={() => ask(s)}>
                              إلغاء البيع
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : mode === "سجل الجرد" ? (
              <table>
                <thead>
                  <tr>
                    <th>الصنف</th>
                    <th>التاريخ</th>
                    <th>قبل</th>
                    <th>بعد</th>
                    <th>السبب</th>
                  </tr>
                </thead>
                <tbody>
                  {db.moves
                    .filter((m) => m.name.includes(q))
                    .map((m, i) => (
                      <tr key={i}>
                        <td>{m.name}</td>
                        <td dir="ltr">{dateText(m.date)}</td>
                        <td>{m.from}</td>
                        <td>{m.to}</td>
                        <td>{m.reason}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            ) : inventory ? (
              <table>
                <thead>
                  <tr>
                    <th>المنتج</th>
                    <th>التصنيف</th>
                    <th>الرصيد (قطع / صناديق)</th>
                    <th>حد تنبيه الرصيد</th>
                    <th>الصلاحية</th>
                    <th>تنبيه الصلاحية</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => {
                    const split = splitStock(p.stock, p.boxSize);
                    const sAlert = getStockAlert(p, db);
                    const eAlert = getExpiryAlert(p, db);
                    return (
                      <tr
                        key={p.id}
                        className={
                          eAlert.level === "expired" || sAlert.level === "out"
                            ? "row-danger"
                            : eAlert.level === "soon" || sAlert.level === "low"
                              ? "row-warn"
                              : ""
                        }
                      >
                        <td>
                          <div className="flex items-center gap-3">
                            <Photo p={p} />
                            <div className="cell-stack">
                              <strong>{p.name}</strong>
                              <small>{p.code || "بدون باركود"}</small>
                            </div>
                          </div>
                        </td>
                        <td>{categories[p.cat]}</td>
                        <td>
                          <div className="cell-stack">
                            <div className="flex items-center gap-2">
                              <strong
                                className={sAlert.level !== "ok" ? "red" : ""}
                              >
                                {p.stock} قطعة
                              </strong>
                              {sAlert.level !== "ok" && (
                                <span className={"status-pill is-" + sAlert.level}>
                                  {sAlert.label}
                                </span>
                              )}
                            </div>
                            {split.boxSize > 1 && (
                              <small>
                                {split.boxes} صندوق
                                {split.loose ? ` + ${split.loose} ق` : ""} (×
                                {split.boxSize})
                              </small>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="cell-stack">
                            <strong>{getEffectiveMinStock(p, db)} قطعة</strong>
                            <small>
                              {p.minStock !== undefined ? "مخصص" : "عام"}
                            </small>
                          </div>
                        </td>
                        <td>
                          <div className="cell-stack">
                            {p.expiryDate ? (
                              <span dir="ltr">{p.expiryDate}</span>
                            ) : (
                              <small>—</small>
                            )}
                            {eAlert.level === "expired" && (
                              <span className="status-pill is-expired">
                                {eAlert.label}
                              </span>
                            )}
                            {eAlert.level === "soon" && (
                              <span className="status-pill is-soon">
                                {eAlert.label}
                              </span>
                            )}
                            {eAlert.level === "ok" && (
                              <span className="status-pill is-ok">صالح</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="cell-stack">
                            <strong>
                              {getEffectiveExpiryAlertDays(p, db)} يوم
                            </strong>
                            <small>
                              {p.expiryAlertDays !== undefined ? "مخصص" : "عام"}
                            </small>
                          </div>
                        </td>
                        <td>
                          <button className="green" onClick={() => openEdit(p)}>
                            <Pencil />
                            جرد / تعديل
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>المنتج</th>
                    <th>التصنيف</th>
                    <th>سريع</th>
                    <th>الرصيد / الصناديق</th>
                    <th>القطعة (شراء / بيع / ربح)</th>
                    <th>الصندوق (شراء / بيع / ربح)</th>
                    <th>الصلاحية</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => {
                    const split = splitStock(p.stock, p.boxSize);
                    const margins = getProductMargins(p);
                    const effBoxCost = getEffectiveBoxCost(p);
                    const effBoxPrice = getEffectiveBoxPrice(p);
                    const sAlert = getStockAlert(p, db);
                    const eAlert = getExpiryAlert(p, db);
                    return (
                      <tr
                        key={p.id}
                        className={
                          eAlert.level === "expired" || sAlert.level === "out"
                            ? "row-danger"
                            : eAlert.level === "soon" || sAlert.level === "low"
                              ? "row-warn"
                              : ""
                        }
                      >
                        <td>
                          <div className="flex items-center gap-3">
                            <Photo p={p} />
                            <div className="cell-stack">
                              <strong>{p.name}</strong>
                              <small>{p.code || "بدون باركود"}</small>
                            </div>
                          </div>
                        </td>
                        <td>{categories[p.cat]}</td>
                        <td>
                          <button
                            type="button"
                            className={
                              "quick-toggle" + (p.quick ? " starred" : "")
                            }
                            title={
                              p.quick
                                ? "إزالة من القائمة السريعة"
                                : "إضافة إلى القائمة السريعة"
                            }
                            aria-label={
                              p.quick
                                ? "إزالة من القائمة السريعة"
                                : "إضافة إلى القائمة السريعة"
                            }
                            aria-pressed={Boolean(p.quick)}
                            onClick={() => toggleQuick(p)}
                          >
                            <Star
                              size={20}
                              fill={p.quick ? "currentColor" : "none"}
                            />
                          </button>
                        </td>
                        <td>
                          <div className="cell-stack">
                            <div className="flex items-center gap-2">
                              <strong
                                className={sAlert.level !== "ok" ? "red" : ""}
                              >
                                {p.stock} ق
                              </strong>
                              {sAlert.level !== "ok" && (
                                <span className={"status-pill is-" + sAlert.level}>
                                  {sAlert.label}
                                </span>
                              )}
                            </div>
                            {split.boxSize > 1 && (
                              <small>
                                {split.boxes} صندوق
                                {split.loose ? ` + ${split.loose}` : ""} (×
                                {split.boxSize})
                              </small>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="cell-stack">
                            <span className="price-pair">
                              <small>شراء {money(p.cost)}</small> •{" "}
                              <b>{money(p.price)}</b>
                            </span>
                            <div className="flex items-center gap-2">
                              <MarginBadge margin={margins.piece} />
                              <small>
                                {margins.piece.profit > 0 ? "+" : ""}
                                {money(margins.piece.profit)}
                              </small>
                            </div>
                          </div>
                        </td>
                        <td>
                          {p.boxSize && p.boxSize >= 1 && effBoxCost && effBoxPrice && margins.box ? (
                            <div className="cell-stack">
                              <span className="price-pair">
                                <small>
                                  ×{p.boxSize} • شراء {money(effBoxCost.value)}
                                </small>{" "}
                                • <b>{money(effBoxPrice.value)}</b>
                              </span>
                              <div className="flex items-center gap-2">
                                <MarginBadge margin={margins.box} />
                                <small>
                                  {margins.box.profit > 0 ? "+" : ""}
                                  {money(margins.box.profit)}
                                  {effBoxCost.derived || effBoxPrice.derived
                                    ? " (مشتق)"
                                    : ""}
                                </small>
                              </div>
                            </div>
                          ) : (
                            <small>—</small>
                          )}
                        </td>
                        <td>
                          <div className="cell-stack">
                            {p.expiryDate ? (
                              <span dir="ltr">{p.expiryDate}</span>
                            ) : (
                              <small>—</small>
                            )}
                            {eAlert.level === "expired" && (
                              <span className="status-pill is-expired">
                                {eAlert.label}
                              </span>
                            )}
                            {eAlert.level === "soon" && (
                              <span className="status-pill is-soon">
                                {eAlert.label}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="flex gap-4">
                            <button
                              className="green"
                              onClick={() => openEdit(p)}
                            >
                              <Pencil />
                              تعديل
                            </button>
                            <button
                              className="red"
                              title="حذف"
                              onClick={() => ask(p)}
                            >
                              <Trash2 />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {edit && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) set(null);
          }}
        >
          <form
            className="dialog dialog-wide"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <div className="heading">
              <h2>
                {inventory
                  ? `جرد وتعديل: ${edit.name}`
                  : edit.id
                    ? "تعديل المنتج"
                    : "إضافة منتج جديد"}
              </h2>
              <button type="button" onClick={() => set(null)}>
                <X />
              </button>
            </div>

            {inventory ? (
              <div className="dialog-section">
                <p className="muted-line">
                  الرصيد الحالي:{" "}
                  <strong>
                    {edit.stock} قطعة
                    {edit.boxSize && edit.boxSize > 1
                      ? ` (${splitStock(edit.stock, edit.boxSize).boxes} صندوق + ${splitStock(edit.stock, edit.boxSize).loose} ق • الصندوق ×${edit.boxSize})`
                      : ""}
                  </strong>
                </p>
                <label>
                  نوع الحركة
                  <select
                    value={draft.reason}
                    onChange={(e) => updateDraft({ reason: e.target.value })}
                  >
                    <option>جرد</option>
                    <option>توريد</option>
                    <option>تالف</option>
                  </select>
                </label>
              </div>
            ) : (
              <div className="dialog-section">
                <h3>البيانات الأساسية</h3>
                <div className="grid-2">
                  <label>
                    اسم المنتج
                    <input
                      required
                      value={draft.name}
                      onChange={(e) => updateDraft({ name: e.target.value })}
                    />
                  </label>
                  <label>
                    الباركود (اختياري للأصناف السريعة)
                    <input
                      placeholder="اتركه فارغاً للأصناف بدون باركود"
                      value={draft.code}
                      onChange={(e) => updateDraft({ code: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.preventDefault();
                      }}
                    />
                  </label>
                </div>
                <div className="grid-2">
                  <label>
                    التصنيف
                    <select
                      value={draft.cat}
                      onChange={(e) =>
                        updateDraft({ cat: Number(e.target.value) })
                      }
                    >
                      {categories.slice(1).map((c, i) => (
                        <option key={c} value={i + 1}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    صورة المنتج
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        const im = new Image();
                        im.onload = () => {
                          const canvas = document.createElement("canvas");
                          const r = Math.min(
                            1,
                            320 / Math.max(im.width, im.height),
                          );
                          canvas.width = im.width * r;
                          canvas.height = im.height * r;
                          canvas
                            .getContext("2d")!
                            .drawImage(im, 0, 0, canvas.width, canvas.height);
                          updateDraft({
                            pic: canvas.toDataURL("image/webp", 0.85),
                          });
                          URL.revokeObjectURL(im.src);
                        };
                        im.src = URL.createObjectURL(f);
                      }}
                    />
                  </label>
                </div>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={draft.quick}
                    onChange={(e) => updateDraft({ quick: e.target.checked })}
                  />
                  إظهار في القائمة السريعة ("سريع")
                </label>
              </div>
            )}

            <div className="dialog-section">
              <h3>
                <Box size={16} />
                الصناديق والمخزون
              </h3>
              <div className={draftBoxSize > 1 ? "grid-4" : "grid-2"}>
                {!inventory && (
                  <label>
                    عدد القطع في الصندوق
                    <input
                      type="number"
                      min="1"
                      step="1"
                      placeholder="مثال: 12"
                      value={draft.boxSize}
                      onChange={(e) => onBoxSizeChange(e.target.value)}
                    />
                  </label>
                )}
                {draftBoxSize > 1 && (
                  <>
                    <label>
                      عدد الصناديق المتوفرة
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={draft.boxes}
                        onChange={(e) =>
                          onBoxesOrLooseChange(e.target.value, draft.loose)
                        }
                      />
                    </label>
                    <label>
                      قطع إضافية (فرط)
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={draft.loose}
                        onChange={(e) =>
                          onBoxesOrLooseChange(draft.boxes, e.target.value)
                        }
                      />
                    </label>
                  </>
                )}
                <label>
                  {inventory ? "الرصيد النهائي (إجمالي القطع)" : "إجمالي القطع المتوفرة"}
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={draft.stock}
                    onChange={(e) => onTotalStockChange(e.target.value)}
                  />
                </label>
              </div>
              {draftBoxSize > 1 && (
                <small className="calc-hint">
                  الحساب التلقائي: {cleanNonNegativeInt(draft.boxes) ?? 0} ×{" "}
                  {draftBoxSize} + {cleanNonNegativeInt(draft.loose) ?? 0} ={" "}
                  <strong>{draftStockVal} قطعة</strong>
                </small>
              )}
            </div>

            {!inventory && (
              <div className="dialog-section">
                <h3>
                  <Calculator size={16} />
                  التسعير وحساب هوامش الربح تلقائياً
                </h3>
                <div className="pricing-columns">
                  <div className="pricing-card">
                    <div className="pricing-card-title">
                      <strong>تسعير القطعة الواحدة</strong>
                    </div>
                    <div className="grid-2">
                      <label>
                        سعر شراء القطعة (التكلفة)
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={draft.cost}
                          onChange={(e) =>
                            updateDraft({ cost: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        سعر بيع القطعة
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          value={draft.price}
                          onChange={(e) =>
                            updateDraft({ price: e.target.value })
                          }
                        />
                      </label>
                    </div>
                    {draftBoxSize >= 1 && (
                      <div className="derive-row">
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={deriveCostFromBox}
                          disabled={!draftBoxCostRaw}
                        >
                          شراء القطعة من الصندوق
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={derivePriceFromBox}
                          disabled={!draftBoxPriceRaw}
                        >
                          بيع القطعة من الصندوق
                        </button>
                      </div>
                    )}
                    <MarginCard
                      label="هامش ربح القطعة"
                      margin={draftPieceMargin}
                    />
                  </div>

                  <div
                    className={
                      "pricing-card" + (draftBoxSize < 1 ? " is-muted" : "")
                    }
                  >
                    <div className="pricing-card-title">
                      <strong>
                        تسعير الصندوق
                        {draftBoxSize >= 1 ? ` (×${draftBoxSize})` : ""}
                      </strong>
                      {draftBoxSize < 1 && (
                        <small>حدد عدد القطع في الصندوق لتفعيلها</small>
                      )}
                    </div>
                    <div className="grid-2">
                      <label>
                        سعر شراء الصندوق
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          disabled={draftBoxSize < 1}
                          placeholder={
                            draftBoxSize >= 1
                              ? String(round2(draftCost * draftBoxSize))
                              : "—"
                          }
                          value={draft.boxCost}
                          onChange={(e) =>
                            updateDraft({ boxCost: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        سعر بيع الصندوق
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          disabled={draftBoxSize < 1}
                          placeholder={
                            draftBoxSize >= 1
                              ? String(round2(draftPrice * draftBoxSize))
                              : "—"
                          }
                          value={draft.boxPrice}
                          onChange={(e) =>
                            updateDraft({ boxPrice: e.target.value })
                          }
                        />
                      </label>
                    </div>
                    {draftBoxSize >= 1 && (
                      <div className="derive-row">
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={deriveBoxCostFromPiece}
                        >
                          شراء الصندوق من القطعة
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={deriveBoxPriceFromPiece}
                        >
                          بيع الصندوق من القطعة
                        </button>
                      </div>
                    )}
                    {draftBoxMargin && draftEffBoxCost && draftEffBoxPrice ? (
                      <MarginCard
                        label="هامش ربح الصندوق"
                        margin={draftBoxMargin}
                        derivedNote={
                          draftEffBoxCost.derived || draftEffBoxPrice.derived
                            ? "يشمل قيمة محسوبة تلقائياً من القطعة"
                            : undefined
                        }
                      />
                    ) : (
                      <div className="margin-box is-flat">
                        <small>أدخل عدد القطع داخل الصندوق لحساب ربحه تلقائياً</small>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="dialog-section">
              <h3>
                <CalendarClock size={16} />
                تاريخ الصلاحية وحدود التنبيه
              </h3>
              <div className="grid-3">
                <label>
                  تاريخ الصلاحية (اختياري)
                  <input
                    type="date"
                    value={draft.expiryDate}
                    onChange={(e) =>
                      updateDraft({ expiryDate: e.target.value })
                    }
                  />
                </label>
                <label>
                  حد تنبيه الرصيد (قطعة)
                  <input
                    type="number"
                    min="0"
                    step="1"
                    placeholder={`عام (${thresholds.lowStockThreshold})`}
                    value={draft.minStock}
                    onChange={(e) => updateDraft({ minStock: e.target.value })}
                  />
                </label>
                <label>
                  أيام تنبيه الصلاحية قبل الانتهاء
                  <input
                    type="number"
                    min="0"
                    step="1"
                    placeholder={`عام (${thresholds.expiryAlertDays})`}
                    value={draft.expiryAlertDays}
                    onChange={(e) =>
                      updateDraft({ expiryAlertDays: e.target.value })
                    }
                  />
                </label>
              </div>
              <div className="preview-pills">
                <span className={"status-pill is-" + draftStockAlert.level}>
                  الرصيد: {draftStockAlert.label}
                </span>
                {draftExpiryAlert.level !== "none" && (
                  <span className={"status-pill is-" + draftExpiryAlert.level}>
                    الصلاحية: {draftExpiryAlert.label}
                  </span>
                )}
                <small>
                  ترك الحدين فارغَين يجعل الصنف يعتمد على الإعداد العام من
                  الإعدادات أو شاشة المخزون.
                </small>
              </div>
            </div>

            <div className="dialog-footer">
              <button type="submit" className="primary">
                حفظ التغييرات
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => set(null)}
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {bulkOpen && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setBulkOpen(false);
          }}
        >
          <form
            className="dialog"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const lowVal =
                cleanNonNegativeInt(f.get("lowStockThreshold")) ??
                thresholds.lowStockThreshold;
              const expVal =
                cleanNonNegativeInt(f.get("expiryAlertDays")) ??
                thresholds.expiryAlertDays;
              saveGlobalThresholds(lowVal, expVal, f.has("applyAll"));
            }}
          >
            <div className="heading">
              <h2>إعدادات التنبيه العامة</h2>
              <button type="button" onClick={() => setBulkOpen(false)}>
                <X />
              </button>
            </div>
            <label>
              الحد الأدنى الافتراضي للرصيد (قطعة)
              <input
                type="number"
                min="0"
                step="1"
                required
                name="lowStockThreshold"
                defaultValue={thresholds.lowStockThreshold}
              />
            </label>
            <label>
              أيام التنبيه الافتراضية قبل انتهاء الصلاحية
              <input
                type="number"
                min="0"
                step="1"
                required
                name="expiryAlertDays"
                defaultValue={thresholds.expiryAlertDays}
              />
            </label>
            <label className="check-row">
              <input type="checkbox" name="applyAll" />
              تطبيق جماعي على جميع الأصناف (استبدال الحدود الفردية المخصصة)
            </label>
            <small>
              بدون تفعيل الخيار أعلاه، تُطبَّق القيم فقط على الأصناف التي ليس
              لها حد مخصص.
            </small>
            <button type="submit" className="primary">
              حفظ وتطبيق
            </button>
          </form>
        </div>
      )}

      {confirm && (
        <div className="overlay">
          <div className="dialog">
            <h2>
              {"items" in confirm
                ? "إلغاء الفاتورة وإرجاع الكميات للمخزون؟"
                : "إزالة " + confirm.name + " من قائمة المنتجات؟"}
            </h2>
            <button className="primary danger" onClick={remove}>
              تأكيد
            </button>
            <button className="secondary" onClick={() => ask(null)}>
              رجوع
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
