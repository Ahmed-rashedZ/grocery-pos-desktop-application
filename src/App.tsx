import { useState, useEffect, useRef } from "react";
import {
  Monitor,
  ReceiptText,
  Package,
  Warehouse,
  ChartColumn,
  Settings,
  ChevronDown,
  Search,
  ScanBarcode,
  Plus,
  Minus,
  Trash2,
  ShoppingCart,
  Pause,
  Play,
  Tag,
  Banknote,
  CreditCard,
  CheckCircle2,
  X,
  Printer,
  LogOut,
  Clock3,
  LayoutGrid,
  List,
  ShoppingBag,
  UserRound,
  Star,
  Box,
  Layers,
  Delete,
  Check,
  Pencil,
  AlertTriangle,
} from "lucide-react";
import {
  demo,
  initial,
  api,
  desktop,
  Store,
  Sale,
  Product,
  QUICK_CAT,
  categories,
  icons,
  money,
  round,
  invoice,
  dateText,
  pics,
} from "./data";
import {
  countStoreAlerts,
  getExpiryAlert,
  getStockAlert,
  migrateStore,
} from "./utils/inventory";
import Manager from "./Manager";
const tabs = [
  "نقطة البيع",
  "المبيعات",
  "المنتجات",
  "المخزون",
  "التقارير",
  "الإعدادات",
];
const symbols = [Monitor, ReceiptText, Package, Warehouse, ChartColumn];
export function Photo({ p }: { p: Product }) {
  return p.pic ? (
    <img alt={p.name} src={pics[`./items/${p.pic}.webp`] || p.pic} />
  ) : (
    <Package size={33} />
  );
}
const start = desktop ? demo : initial();
type Cart = Record<number, number>;
const initialCart: Cart =
  !desktop && start === demo ? { 1: 1, 2: 2, 3: 1 } : {};
function boxSummary(qty: number, price: number, boxSize?: number) {
  if (!boxSize || boxSize < 1) return "";
  const boxPrice = money(round(price * boxSize));
  if (qty < boxSize) return `الصندوق: ${boxSize} ق (${boxPrice})`;
  const boxes = Math.floor(qty / boxSize);
  const rem = qty % boxSize;
  return rem
    ? `${boxes} صندوق + ${rem} ق • الصندوق ${boxSize} ق (${boxPrice})`
    : `${boxes} صندوق • الصندوق ${boxSize} ق (${boxPrice})`;
}
export default function App() {
  const [db, setDb] = useState(start),
    [user, setUser] = useState(desktop ? "" : "أدمن"),
    [page, go] = useState(0),
    [modal, show] = useState(desktop ? "تحميل" : ""),
    [msg, say] = useState(""),
    [clock, tick] = useState(new Date()),
    [receipt, view] = useState<Sale | null>(null);
  const [cart, setCart] = useState<Cart>(initialCart),
    [held, hold] = useState<Cart>({}),
    [cat, filter] = useState(0),
    [q, search] = useState(""),
    [list, toggle] = useState(false),
    [discount, off] = useState(0),
    [method, pay] = useState("نقدي"),
    [amount, cash] = useState(""),
    [busy, wait] = useState(false),
    [selectedId, setSelectedId] = useState<number | null>(
      Object.keys(initialCart).length ? Number(Object.keys(initialCart)[0]) : null,
    ),
    [entryMode, setEntryMode] = useState<"piece" | "box">("piece"),
    [padBuffer, setPadBuffer] = useState(""),
    [boxOverrides, setBoxOverrides] = useState<Record<number, number>>({}),
    [pickingBox, setPickingBox] = useState(false),
    [customBox, setCustomBox] = useState("");
  const timer = useRef(0),
    input = useRef<HTMLInputElement>(null),
    lock = useRef(false);
  const admin = user === "أدمن",
    shopName = db.name || "codex",
    products = db.products.filter((p) => !p.hidden),
    storeAlerts = countStoreAlerts(products, db),
    items = products
      .filter((p) => cart[p.id])
      .map((p) => ({ ...p, qty: cart[p.id] })),
    sum = round(items.reduce((s, p) => s + p.price * p.qty, 0)),
    total = round(sum - Math.min(sum, discount)),
    term = q.trim(),
    visible = products.filter(
      (p) =>
        (cat === QUICK_CAT ? Boolean(p.quick) : !cat || p.cat === cat) &&
        (!term || p.name.includes(term) || (p.code && p.code.includes(term))),
    ),
    activeItem = items.find((p) => p.id === selectedId) ?? items[0] ?? null,
    effectiveBox = activeItem
      ? boxOverrides[activeItem.id] ?? activeItem.boxSize ?? 0
      : 0,
    enteredNum = padBuffer ? parseInt(padBuffer, 10) : 0,
    modeReady = entryMode === "piece" || effectiveBox >= 1,
    computedTarget = activeItem
      ? padBuffer
        ? entryMode === "box"
          ? enteredNum * effectiveBox
          : enteredNum
        : 0
      : 0,
    computedDelta = activeItem
      ? entryMode === "box"
        ? (padBuffer ? enteredNum : 1) * effectiveBox
        : padBuffer
          ? enteredNum
          : 1
      : 0,
    overStock = Boolean(
      activeItem && padBuffer && modeReady && computedTarget > activeItem.stock,
    ),
    canRemoveDelta = Boolean(
      activeItem && modeReady && computedDelta > 0 && activeItem.qty >= computedDelta,
    ),
    deltaUnits = padBuffer ? enteredNum : 1;
  useEffect(() => {
    document.title = `${shopName} | منظومة المبيعات والمخزون`;
  }, [shopName]);
  function notify(t: string) {
    say(t);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => say(""), 2800);
  }
  useEffect(() => {
    let id = setInterval(() => tick(new Date()), 1000);
    if (desktop) {
      const init = async () =>
        show((await api().configured()) ? "تسجيل الدخول" : "إعداد الحسابات");
      if ((window as any).pywebview?.api) init();
      else window.addEventListener("pywebviewready", init, { once: true });
      return () => {
        clearInterval(id);
        window.removeEventListener("pywebviewready", init);
      };
    }
    return () => clearInterval(id);
  }, []);
  async function save(next: Store) {
    if (lock.current) return false;
    lock.current = true;
    wait(true);
    try {
      if (desktop) {
        if (!(await api().save(next))) throw Error();
      } else localStorage.setItem("zad-store", JSON.stringify(next));
      setDb(next);
      return true;
    } catch {
      notify("تعذّر الحفظ. تحقق من مساحة التخزين والصلاحيات");
      return false;
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  function add(p: Product, d = 1) {
    if (d > 0) {
      if (activeItem?.id !== p.id) {
        setEntryMode("piece");
        setPickingBox(false);
      }
      setSelectedId(p.id);
      setPadBuffer("");
    } else if (d < 0 && (cart[p.id] || 0) + d <= 0 && activeItem?.id === p.id) {
      setSelectedId(null);
      setPadBuffer("");
      setEntryMode("piece");
      setPickingBox(false);
    }
    setCart((c) => {
      const n = (c[p.id] || 0) + d;
      if (n > p.stock) {
        queueMicrotask(() => notify("الكمية المتوفرة: " + p.stock));
        return c;
      }
      if (n <= 0) {
        const next = { ...c };
        delete next[p.id];
        return next;
      }
      return { ...c, [p.id]: n };
    });
  }
  function selectLine(id: number) {
    setSelectedId(id);
    setPadBuffer("");
    if (activeItem?.id !== id) {
      setEntryMode("piece");
      setPickingBox(false);
    }
  }
  function setLineQty(p: Product, targetQty: number) {
    if (targetQty <= 0) {
      notify("أدخل كمية 1 أو أكثر");
      return false;
    }
    if (targetQty > p.stock) {
      notify("الكمية المتوفرة: " + p.stock);
      return false;
    }
    setCart((c) => ({ ...c, [p.id]: targetQty }));
    return true;
  }
  function switchMode(mode: "piece" | "box") {
    setEntryMode(mode);
    setPadBuffer("");
    if (mode === "box" && activeItem && !(boxOverrides[activeItem.id] ?? activeItem.boxSize)) {
      setPickingBox(true);
    } else {
      setPickingBox(false);
    }
  }
  function chooseBoxSize(size: number) {
    if (!activeItem || !Number.isFinite(size) || size < 1) return;
    const clean = Math.floor(size);
    setBoxOverrides((o) => ({ ...o, [activeItem.id]: clean }));
    setPickingBox(false);
    setCustomBox("");
    setEntryMode("box");
    setPadBuffer("");
  }
  function pressDigit(digit: string) {
    if (!activeItem) return;
    if (entryMode === "box" && effectiveBox < 1) {
      setPickingBox(true);
      notify("حدد عدد القطع في الصندوق أولاً");
      return;
    }
    setPadBuffer((b) => {
      if (b === "0") return digit;
      if (b.length >= 4) return b;
      return b + digit;
    });
  }
  function applyPad() {
    if (!activeItem) return;
    if (entryMode === "box" && effectiveBox < 1) {
      setPickingBox(true);
      return notify("حدد عدد القطع في الصندوق أولاً");
    }
    if (!padBuffer) return;
    if (setLineQty(activeItem, computedTarget)) {
      if (entryMode === "box") {
        notify(`${enteredNum} صندوق = ${computedTarget} قطعة`);
      }
      setPadBuffer("");
    }
  }
  function removeLine(p: Product) {
    if (activeItem?.id === p.id) {
      setSelectedId(null);
      setPadBuffer("");
      setEntryMode("piece");
      setPickingBox(false);
    }
    setCart((c) => {
      const next = { ...c };
      delete next[p.id];
      return next;
    });
    notify(`تم حذف ${p.name}`);
  }
  function incrementPad() {
    if (!activeItem) return;
    if (entryMode === "box" && effectiveBox < 1) {
      setPickingBox(true);
      return notify("حدد عدد القطع في الصندوق أولاً");
    }
    if (computedDelta <= 0) return notify("أدخل كمية 1 أو أكثر");
    const nextQty = activeItem.qty + computedDelta;
    if (setLineQty(activeItem, nextQty)) {
      if (entryMode === "box") {
        notify(
          `تمت إضافة ${deltaUnits} صندوق (+${computedDelta} قطعة)`,
        );
      }
      setPadBuffer("");
    }
  }
  function decrementPad() {
    if (!activeItem) return;
    if (entryMode === "box" && effectiveBox < 1) {
      setPickingBox(true);
      return notify("حدد عدد القطع في الصندوق أولاً");
    }
    if (computedDelta <= 0) return notify("أدخل كمية 1 أو أكثر");
    if (activeItem.qty < computedDelta) {
      return notify(
        entryMode === "box"
          ? `الموجود (${activeItem.qty}) أقل من ${deltaUnits} صندوق (${computedDelta} قطعة)`
          : `الكمية الموجودة: ${activeItem.qty}`,
      );
    }
    const nextQty = activeItem.qty - computedDelta;
    if (nextQty === 0) {
      removeLine(activeItem);
      return;
    }
    if (setLineQty(activeItem, nextQty)) {
      if (entryMode === "box") {
        notify(
          `تم حذف ${deltaUnits} صندوق (-${computedDelta} قطعة)`,
        );
      }
      setPadBuffer("");
    }
  }
  function scan(code: string) {
    const trimmed = code.trim();
    if (!trimmed) return;
    const p = products.find((p) => p.code && p.code === trimmed);
    if (p) {
      add(p);
      filter(0);
      search("");
    } else notify("الباركود غير مسجل");
  }
  function checkout() {
    if (!items.length) return;
    if (items.some((p) => p.qty > p.stock))
      return notify("راجع الكميات المتاحة");
    cash("");
    show("إتمام البيع");
  }
  useEffect(() => {
    if (page || modal) return;
    let buffer = "",
      time = 0;
    function key(e: KeyboardEvent) {
      if (e.key === "F2") {
        e.preventDefault();
        input.current?.select();
      } else if (e.key === "F9") {
        e.preventDefault();
        checkout();
      } else if (
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLSelectElement) &&
        !(e.target instanceof HTMLTextAreaElement)
      ) {
        if (Date.now() - time > 150) buffer = "";
        time = Date.now();
        if (e.key.length === 1) buffer += e.key;
        else if (e.key === "Enter" && buffer) {
          e.preventDefault();
          scan(buffer);
          buffer = "";
        }
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function clear() {
    setCart({});
    setSelectedId(null);
    setPadBuffer("");
    setEntryMode("piece");
    setPickingBox(false);
    off(0);
    pay("نقدي");
    show("");
  }
  function openReceipt(s: Sale) {
    view(s);
    show("تفاصيل الفاتورة");
  }
  async function finish() {
    const s: Sale = {
      id: db.sales.length + 1,
      user,
      date: new Date().toISOString(),
      items,
      total,
      discount: round(sum - total),
      paid: method === "نقدي" && amount ? round(+amount) : total,
      method,
    };
    if (s.paid < total || !items.length) return;
    if (
      await save({
        ...db,
        sales: [s, ...db.sales],
        products: db.products.map((p) => ({
          ...p,
          stock: p.stock - (cart[p.id] || 0),
        })),
      })
    ) {
      clear();
      openReceipt(s);
      if (db.auto) setTimeout(() => window.print(), 350);
    }
  }
  async function login(form: HTMLFormElement) {
    let f = new FormData(form),
      role = String(f.get("role") || "أدمن"),
      pin = String(f.get("pin"));
    try {
      if (desktop) {
        if (
          modal === "إعداد الحسابات" &&
          !(await api().setup(pin, String(f.get("cashier"))))
        )
          return notify("اختر رمزين مختلفين");
        const data = await api().login(role, pin);
        if (!data) return notify("رمز الدخول غير صحيح");
        setDb(migrateStore(data, demo));
      } else if (pin !== (role === "أدمن" ? "1234" : "0000"))
        return notify("رمز الدخول غير صحيح");
      setUser(role);
      show("");
    } catch {
      notify("تعذّر فتح قاعدة البيانات");
    }
  }
  const changePage = (i: number) => {
    go(i);
    show("");
    search("");
    filter(0);
  };
  return (
    <>
      <header>
        <nav>
          {symbols.map(
            (Icon, i) =>
              (admin || i < 2) && (
                <button
                  key={i}
                  className={page === i ? "selected" : ""}
                  onClick={() => changePage(i)}
                >
                  <Icon />
                  {tabs[i]}
                  {i === 3 && admin && storeAlerts.totalFlagged > 0 && (
                    <em
                      className={
                        "nav-badge" +
                        (storeAlerts.expired + storeAlerts.outOfStock > 0
                          ? " is-danger"
                          : "")
                      }
                      title="تنبيهات المخزون والصلاحية"
                    >
                      {storeAlerts.totalFlagged}
                    </em>
                  )}
                </button>
              ),
          )}
        </nav>
        <div className="tools">
          <span className="time">
            <Clock3 />
            {clock.toLocaleTimeString("ar-LY-u-nu-latn", {
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
            })}
          </span>
          {admin && (
            <button title="الإعدادات" onClick={() => changePage(5)}>
              <Settings />
            </button>
          )}
          <button className="user" onClick={() => show("الحساب")}>
            <i>
              <UserRound />
            </i>
            {user}
            <ChevronDown size={16} />
          </button>
        </div>
        <div className="brand" title={shopName}>
          <span>
            <ShoppingBag size={24} strokeWidth={2.3} />
          </span>
          <strong dir="auto">{shopName}</strong>
        </div>
      </header>
      {user &&
        (!page ? (
          <main className="pos-main">
            <aside className="invoice-card">
              <div className="carthead">
                <ShoppingCart />
                <h2>الفاتورة الحالية</h2>
                <em>{items.length}</em>
                <div className="grow" />
                <button
                  title={
                    Object.keys(held).length
                      ? "استرجاع الفاتورة"
                      : "تعليق الفاتورة"
                  }
                  onClick={() => {
                    if (!items.length && !Object.keys(held).length)
                      return notify("الفاتورة فارغة");
                    const hadHeld = Boolean(Object.keys(held).length);
                    setCart(held);
                    hold(items.length ? cart : {});
                    setSelectedId(null);
                    setPadBuffer("");
                    setEntryMode("piece");
                    setPickingBox(false);
                    off(0);
                    notify(
                      hadHeld
                        ? "تم استرجاع الفاتورة"
                        : "تم تعليق الفاتورة",
                    );
                  }}
                >
                  {Object.keys(held).length ? (
                    <Play color="green" />
                  ) : (
                    <Pause />
                  )}
                </button>
                <button
                  title="تفريغ الفاتورة"
                  className="red"
                  disabled={!items.length}
                  onClick={() => show("تفريغ الفاتورة")}
                >
                  <Trash2 />
                </button>
              </div>
              <div className="cartbody">
                <div
                  className={
                    "numpad-pane" + (!activeItem ? " is-idle" : "")
                  }
                >
                  <div className="pad-status">
                    {activeItem ? (
                      <>
                        <div className="pad-item-row">
                          <div className="pad-item-title">
                            <strong>{activeItem.name}</strong>
                            <small>المتاح: {activeItem.stock}</small>
                          </div>
                          <button
                            type="button"
                            className="pad-item-delete"
                            title="حذف الصنف من الفاتورة"
                            aria-label="حذف الصنف من الفاتورة"
                            onClick={() => removeLine(activeItem)}
                          >
                            <Trash2 size={15} />
                            <span>حذف</span>
                          </button>
                        </div>
                        <div className="pad-readout">
                          <b className={overStock ? "red" : ""}>
                            {padBuffer
                              ? enteredNum
                              : entryMode === "piece"
                                ? activeItem.qty
                                : effectiveBox >= 1
                                  ? Math.floor(activeItem.qty / effectiveBox)
                                  : 0}
                          </b>
                          <span>
                            {entryMode === "box" ? "صندوق" : "قطعة"}
                          </span>
                        </div>
                        <div
                          className={
                            "pad-formula" + (overStock ? " red" : "")
                          }
                        >
                          {entryMode === "box" ? (
                            effectiveBox >= 1 ? (
                              <>
                                <span>
                                  {padBuffer
                                    ? `${enteredNum} × ${effectiveBox} = ${computedTarget} ق (${money(round(computedTarget * activeItem.price))})`
                                    : activeItem.qty % effectiveBox
                                      ? `الحالي: ${activeItem.qty} ق • الصندوق = ${effectiveBox} ق (${money(round(effectiveBox * activeItem.price))})`
                                      : `الصندوق = ${effectiveBox} ق (${money(round(effectiveBox * activeItem.price))})`}
                                  {overStock ? " (تجاوز الرصيد)" : ""}
                                </span>
                                <button
                                  type="button"
                                  className="pad-box-edit"
                                  title="تغيير عدد القطع في الصندوق"
                                  onClick={() => {
                                    setPickingBox((v) => !v);
                                    setCustomBox(String(effectiveBox));
                                  }}
                                >
                                  <Pencil size={13} />
                                </button>
                              </>
                            ) : (
                              <span>اختر عدد القطع في الصندوق</span>
                            )
                          ) : (
                            <span>
                              {padBuffer
                                ? overStock
                                  ? `${computedTarget} قطعة (تجاوز الرصيد)`
                                  : `تعيين الكمية: ${computedTarget} قطعة`
                                : `الحالي: ${activeItem.qty} قطعة`}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="pad-empty">
                        <Box size={22} />
                        <span>أضف صنفاً أو اختره لتعديل الكمية</span>
                      </div>
                    )}
                  </div>
                  <div className="pad-modes">
                    <button
                      type="button"
                      disabled={!activeItem}
                      className={entryMode === "piece" ? "active" : ""}
                      onClick={() => switchMode("piece")}
                    >
                      <Layers size={16} />
                      <span>قطاعي (قطع)</span>
                    </button>
                    <button
                      type="button"
                      disabled={!activeItem}
                      className={entryMode === "box" ? "active" : ""}
                      onClick={() => switchMode("box")}
                    >
                      <Box size={16} />
                      <span>
                        صندوق{effectiveBox >= 1 ? ` ×${effectiveBox}` : ""}
                      </span>
                    </button>
                  </div>
                  {pickingBox && activeItem ? (
                    <div className="box-picker">
                      <small>عدد القطع في الصندوق الواحد:</small>
                      <div className="box-presets">
                        {[6, 12, 20, 24].map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={effectiveBox === n ? "active" : ""}
                            onClick={() => chooseBoxSize(n)}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                      <form
                        className="box-custom"
                        onSubmit={(e) => {
                          e.preventDefault();
                          chooseBoxSize(Number(customBox));
                        }}
                      >
                        <input
                          type="number"
                          min="1"
                          step="1"
                          inputMode="numeric"
                          placeholder="عدد آخر"
                          value={customBox}
                          onChange={(e) => setCustomBox(e.target.value)}
                        />
                        <button type="submit" className="primary">
                          حفظ
                        </button>
                      </form>
                      {effectiveBox >= 1 && (
                        <button
                          type="button"
                          className="secondary box-cancel"
                          onClick={() => setPickingBox(false)}
                        >
                          رجوع للوحة الأرقام
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="pad-grid" dir="ltr">
                      {["7", "8", "9", "4", "5", "6", "1", "2", "3"].map(
                        (digit) => (
                          <button
                            key={digit}
                            type="button"
                            disabled={!activeItem}
                            onClick={() => pressDigit(digit)}
                          >
                            {digit}
                          </button>
                        ),
                      )}
                      <button
                        type="button"
                        className="pad-clear"
                        disabled={!activeItem}
                        onClick={() => setPadBuffer("")}
                      >
                        مسح
                      </button>
                      <button
                        type="button"
                        disabled={!activeItem}
                        onClick={() => pressDigit("0")}
                      >
                        0
                      </button>
                      <button
                        type="button"
                        className="pad-back"
                        aria-label="حذف رقم"
                        disabled={!activeItem}
                        onClick={() => setPadBuffer((b) => b.slice(0, -1))}
                      >
                        <Delete size={20} />
                      </button>
                    </div>
                  )}
                  <div className="pad-actions">
                    <button
                      type="button"
                      className="primary pad-apply"
                      disabled={!activeItem || !padBuffer || !modeReady || overStock}
                      onClick={applyPad}
                    >
                      <Check size={17} />
                      <span>
                        {padBuffer && modeReady
                          ? entryMode === "box"
                            ? `تعيين ${enteredNum} صندوق (${computedTarget} ق)`
                            : `تعيين (${computedTarget} قطعة)`
                          : "تطبيق الكمية"}
                      </span>
                    </button>
                    <div className="pad-step-row">
                      <button
                        type="button"
                        className="secondary pad-plus"
                        disabled={!activeItem || !modeReady}
                        title={
                          entryMode === "box"
                            ? "إضافة صندوق كامل فوق الكمية الحالية"
                            : "إضافة فوق الكمية الحالية"
                        }
                        onClick={incrementPad}
                      >
                        <Plus size={16} />
                        <span>
                          {!modeReady
                            ? "إضافة"
                            : entryMode === "box"
                              ? deltaUnits === 1
                                ? `صندوق (${computedDelta})`
                                : `${deltaUnits} صندوق (${computedDelta})`
                              : `${computedDelta} قطعة`}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="secondary pad-minus"
                        disabled={!canRemoveDelta}
                        title={
                          entryMode === "box"
                            ? "حذف صندوق كامل من الكمية الحالية"
                            : "طرح من الكمية الحالية"
                        }
                        onClick={decrementPad}
                      >
                        <Minus size={16} />
                        <span>
                          {!modeReady
                            ? "حذف"
                            : entryMode === "box"
                              ? deltaUnits === 1
                                ? `صندوق (${computedDelta})`
                                : `${deltaUnits} صندوق (${computedDelta})`
                              : `${computedDelta} قطعة`}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
                <div className="lines">
                  {items.map((p) => {
                    const isSelected = activeItem?.id === p.id;
                    const pBox = boxOverrides[p.id] ?? p.boxSize;
                    const bText = boxSummary(p.qty, p.price, pBox);
                    return (
                      <div
                        className={"line" + (isSelected ? " selected-line" : "")}
                        key={p.id}
                      >
                        <button
                          type="button"
                          className="line-select"
                          onClick={() => selectLine(p.id)}
                        >
                          <div className="thumb">
                            <Photo p={p} />
                          </div>
                          <div className="line-info">
                            <strong>{p.name}</strong>
                            <small>
                              <span>{money(p.price)}</span>
                              {bText && <em className="box-chip">{bText}</em>}
                            </small>
                          </div>
                        </button>
                        <div className="line-controls">
                          <div className="quantity">
                            <button
                              type="button"
                              aria-label="زيادة قطعة"
                              onClick={() => add(p)}
                            >
                              <Plus />
                            </button>
                            <button
                              type="button"
                              className="qty-val"
                              onClick={() => selectLine(p.id)}
                            >
                              {p.qty}
                            </button>
                            <button
                              type="button"
                              aria-label="إنقاص قطعة"
                              onClick={() => add(p, -1)}
                            >
                              <Minus />
                            </button>
                          </div>
                          <b>{money(p.price * p.qty)}</b>
                          <button
                            type="button"
                            className="line-delete"
                            title="حذف الصنف"
                            aria-label={`حذف ${p.name}`}
                            onClick={() => removeLine(p)}
                          >
                            <Trash2 size={17} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {!items.length && (
                    <div className="empty">
                      <ShoppingCart size={38} />
                      أضف منتجات للفاتورة
                    </div>
                  )}
                </div>
              </div>
              <div className="summary">
                <div className="summary-row">
                  <span>
                    المجموع الفرعي <b>{money(sum)}</b>
                  </span>
                  <span className="discount-pair">
                    <button
                      className="green"
                      onClick={() => show("خصم على الفاتورة")}
                      disabled={!items.length}
                    >
                      <Tag size={16} />
                      {discount ? "تعديل الخصم" : "خصم"}
                    </button>
                    <b>{money(sum - total)}</b>
                  </span>
                </div>
                <div className="total">
                  <span>الإجمالي</span>
                  <b>
                    {total.toFixed(2)} <small>د.ل</small>
                  </b>
                </div>
                <div className="checkout-row">
                  <div className="payments">
                    {["نقدي", "بطاقة"].map((s, i) => (
                      <button
                        key={s}
                        className={method === s ? "chosen" : ""}
                        onClick={() => pay(s)}
                      >
                        {i ? <CreditCard /> : <Banknote />}
                        {s}
                      </button>
                    ))}
                  </div>
                  <button
                    className="primary checkout"
                    onClick={checkout}
                    disabled={!items.length}
                  >
                    <CheckCircle2 />
                    إتمام البيع<kbd>F9</kbd>
                  </button>
                </div>
              </div>
            </aside>
            <section className="catalog">
              <div className="searchrow">
                <label className="search">
                  <Search />
                  <input
                    ref={input}
                    value={q}
                    onChange={(e) => {
                      search(e.target.value);
                      filter(0);
                    }}
                    placeholder="ابحث عن منتج أو امسح الباركود..."
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const trimmed = q.trim();
                        if (!trimmed) return;
                        if (visible.length === 1 && !/^\d+$/.test(trimmed)) {
                          add(visible[0]);
                          search("");
                        } else scan(trimmed);
                      }
                    }}
                  />
                  {q ? (
                    <button onClick={() => search("")}>
                      <X />
                    </button>
                  ) : (
                    <kbd>F2</kbd>
                  )}
                  <ScanBarcode size={25} />
                </label>
                <div className="switch">
                  {[LayoutGrid, List].map((I, i) => (
                    <button
                      key={i}
                      aria-label={i ? "عرض قائمة" : "عرض شبكة"}
                      className={+list === i ? "selected" : ""}
                      onClick={() => toggle(!!i)}
                    >
                      <I />
                    </button>
                  ))}
                </div>
              </div>
              <div className="cats">
                <button
                  className={
                    "quick-tab" + (cat === QUICK_CAT ? " active" : "")
                  }
                  onClick={() => {
                    filter(QUICK_CAT);
                    search("");
                  }}
                >
                  <Star
                    size={18}
                    fill={cat === QUICK_CAT ? "currentColor" : "none"}
                  />
                  سريع
                </button>
                {icons.map((Icon, i) => (
                  <button
                    key={i}
                    className={cat === i ? "active" : ""}
                    onClick={() => {
                      filter(i);
                      search("");
                    }}
                  >
                    <Icon />
                    {categories[i]}
                  </button>
                ))}
              </div>
              <div className={"products " + (list ? "rows" : "")} key={cat + q}>
                {visible.map((p) => {
                  const sAlert = getStockAlert(p, db);
                  const eAlert = getExpiryAlert(p, db);
                  const showAlert =
                    eAlert.level === "expired" ||
                    eAlert.level === "soon" ||
                    sAlert.level === "low";
                  return (
                    <button
                      key={p.id}
                      className={
                        "card" +
                        (eAlert.level === "expired"
                          ? " card-expired"
                          : eAlert.level === "soon" || sAlert.level === "low"
                            ? " card-warn"
                            : "")
                      }
                      disabled={!p.stock}
                      onClick={() => add(p)}
                    >
                      {(p.quick || (p.boxSize && p.boxSize > 1)) && (
                        <div className="card-badges">
                          {p.quick && (
                            <span className="badge-star" title="صنف سريع">
                              <Star size={12} fill="currentColor" />
                            </span>
                          )}
                          {p.boxSize && p.boxSize > 1 && (
                            <span className="badge-box">×{p.boxSize}</span>
                          )}
                        </div>
                      )}
                      <div className="photo">
                        <Photo p={p} />
                      </div>
                      <strong>{p.name}</strong>
                      {showAlert && (
                        <div className="card-alerts">
                          {eAlert.level === "expired" && (
                            <span className="status-pill is-expired">
                              <AlertTriangle size={11} />
                              {eAlert.label}
                            </span>
                          )}
                          {eAlert.level === "soon" && (
                            <span className="status-pill is-soon">
                              {eAlert.label}
                            </span>
                          )}
                          {sAlert.level === "low" && (
                            <span className="status-pill is-low">
                              متبقي {p.stock}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="price">
                        <b>
                          {p.stock ? (
                            <>
                              {p.price.toFixed(2)} <small>د.ل</small>
                            </>
                          ) : (
                            "نفد المخزون"
                          )}
                        </b>
                        <i>
                          <Plus size={20} />
                        </i>
                      </div>
                    </button>
                  );
                })}
                {!visible.length && (
                  <p className="empty">
                    {cat === QUICK_CAT
                      ? "لا توجد أصناف في القائمة السريعة بعد. حدّدها من صفحة المنتجات بالنقر على النجمة."
                      : products.length
                        ? "لا توجد نتائج مطابقة"
                        : "أضف أصناف المحل من صفحة المنتجات"}
                  </p>
                )}
              </div>
            </section>
          </main>
        ) : (
          <Manager
            key={page}
            {...{ db, page, admin, save, notify, openReceipt }}
            title={tabs[page]}
          />
        ))}
      {modal && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (user && e.target === e.currentTarget) show("");
          }}
        >
          <section className="dialog">
            <div className="heading">
              <h2>{modal}</h2>
              {user && (
                <button onClick={() => show("")}>
                  <X />
                </button>
              )}
            </div>
            {!user && modal !== "تحميل" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  login(e.currentTarget);
                }}
              >
                {modal === "إعداد الحسابات" ? (
                  <p>أنشئ رمزًا مختلفًا لكل حساب (4 خانات على الأقل)</p>
                ) : (
                  <select name="role">
                    <option>أدمن</option>
                    <option>كاشير</option>
                  </select>
                )}
                <input
                  autoFocus
                  type="password"
                  required
                  minLength={4}
                  placeholder={
                    modal === "إعداد الحسابات" ? "رمز الأدمن" : "رمز الدخول"
                  }
                  name="pin"
                />
                {modal === "إعداد الحسابات" && (
                  <input
                    type="password"
                    name="cashier"
                    minLength={4}
                    required
                    placeholder="رمز الكاشير"
                  />
                )}
                {!desktop && (
                  <small>العرض التجريبي: أدمن 1234 • كاشير 0000</small>
                )}
                <button className="primary">دخول</button>
              </form>
            )}
            {modal === "الحساب" && (
              <>
                <p>
                  {shopName} • {user}
                </p>
                <button
                  className="secondary"
                  onClick={async () => {
                    if (desktop) await api().logout();
                    clear();
                    hold({});
                    setUser("");
                    go(0);
                    show("تسجيل الدخول");
                  }}
                >
                  <LogOut />
                  تسجيل الخروج
                </button>
                <small>سيتم تفريغ الفاتورة الحالية والمعلّقة عند الخروج</small>
              </>
            )}
            {modal === "تفريغ الفاتورة" && (
              <>
                <p>حذف جميع الأصناف من الفاتورة الحالية؟</p>
                <button className="primary danger" onClick={clear}>
                  تفريغ الفاتورة
                </button>
              </>
            )}
            {modal === "خصم على الفاتورة" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  off(Number(new FormData(e.currentTarget).get("value")));
                  show("");
                }}
              >
                <label>
                  قيمة الخصم بالدينار
                  <input
                    autoFocus
                    type="number"
                    name="value"
                    min="0"
                    max={sum}
                    step="0.01"
                    required
                    defaultValue={Math.min(sum, discount)}
                  />
                </label>
                <button className="primary">تطبيق الخصم</button>
              </form>
            )}
            {modal === "إتمام البيع" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  finish();
                }}
              >
                <h2>الإجمالي: {money(total)}</h2>
                {method === "نقدي" ? (
                  <>
                    <label>
                      المبلغ المستلم
                      <input
                        autoFocus
                        type="number"
                        step="0.01"
                        min={total}
                        placeholder={total.toFixed(2)}
                        value={amount}
                        onChange={(e) => cash(e.target.value)}
                      />
                    </label>
                    الباقي: {money(Math.max(0, +amount - total))}
                  </>
                ) : (
                  <p>
                    تأكد من نجاح عملية الدفع على جهاز البطاقة قبل تسجيل البيع.
                  </p>
                )}
                <button disabled={busy} className="primary">
                  تأكيد الدفع • {method}
                </button>
              </form>
            )}
            {modal === "تفاصيل الفاتورة" && receipt && (
              <>
                <div id="ticket" style={{ maxWidth: db.width - 10 + "mm" }}>
                  <h2>{shopName}</h2>
                  <p>
                    {receipt.voided ? "فاتورة ملغاة" : "فاتورة بيع"}{" "}
                    <bdi>{invoice(receipt.id)}</bdi>
                  </p>
                  <bdi>{dateText(receipt.date)}</bdi> • {receipt.user}
                  <hr />
                  {receipt.items.map((p) => (
                    <div key={p.id}>
                      <span>
                        {p.name} × {p.qty}
                      </span>
                      {money(p.price * p.qty)}
                    </div>
                  ))}
                  <hr />
                  <div>
                    الخصم <span>{money(receipt.discount)}</span>
                  </div>
                  <div>
                    الإجمالي ({receipt.method})<b>{money(receipt.total)}</b>
                  </div>
                  <div>
                    المدفوع <span>{money(receipt.paid)}</span>
                  </div>
                  <div>
                    الباقي <span>{money(receipt.paid - receipt.total)}</span>
                  </div>
                  <p>شكرًا لزيارتكم</p>
                </div>
                <button className="primary" onClick={() => window.print()}>
                  <Printer />
                  طباعة الفاتورة
                </button>
                <button className="secondary" onClick={() => show("")}>
                  إغلاق
                </button>
              </>
            )}
          </section>
        </div>
      )}
      {msg && <div className="toast">{msg}</div>}
    </>
  );
}
