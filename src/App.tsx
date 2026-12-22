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
} from "lucide-react";
import {
  demo,
  initial,
  api,
  desktop,
  Store,
  Sale,
  Product,
  Line,
  QUICK,
  unitName,
  categories,
  icons,
  money,
  round,
  invoice,
  dateText,
  pics,
} from "./data";
import Manager from "./Manager";
import Numpad from "./Numpad";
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
// qty بالقطع دائمًا، و box تعني أن السطر يُعرض ويُعدّل بالصناديق
type Cart = Record<number, { qty: number; box?: boolean }>;
export default function App() {
  const [db, setDb] = useState(start),
    [user, setUser] = useState(desktop ? "" : "أدمن"),
    [page, go] = useState(0),
    [modal, show] = useState(desktop ? "تحميل" : ""),
    [msg, say] = useState(""),
    [clock, tick] = useState(new Date()),
    [receipt, view] = useState<Sale | null>(null);
  const [cart, setCart] = useState<Cart>(
      !desktop && start === demo
        ? { 1: { qty: 1 }, 2: { qty: 2 }, 3: { qty: 1 } }
        : {},
    ),
    [held, hold] = useState<Cart>({}),
    [cat, filter] = useState(0),
    [q, search] = useState(""),
    [list, toggle] = useState(false),
    [discount, off] = useState(0),
    [method, pay] = useState("نقدي"),
    [amount, cash] = useState(""),
    [pick, choose] = useState(0),
    [typed, type] = useState(""),
    [busy, wait] = useState(false);
  const timer = useRef(0),
    input = useRef<HTMLInputElement>(null),
    lines = useRef<HTMLDivElement>(null),
    scanned = useRef({ text: "", time: 0 }),
    lock = useRef(false);
  const admin = user === "أدمن",
    products = db.products.filter((p) => !p.hidden),
    items = products
      .filter((p) => cart[p.id]?.qty)
      .map((p) => ({ ...p, qty: cart[p.id].qty })),
    line = items.find((p) => p.id === pick),
    sum = round(items.reduce((s, p) => s + p.price * p.qty, 0)),
    total = round(sum - Math.min(sum, discount)),
    tab = q ? 0 : cat,
    visible = products.filter(
      (p) =>
        (tab === QUICK ? p.quick : !tab || p.cat === tab) &&
        (p.name.includes(q.trim()) || p.code.includes(q.trim())),
    );
  function notify(t: string) {
    say(t);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => say(""), 2800);
  }
  useEffect(() => {
    let id = setInterval(() => tick(new Date()), 1000);
    if (desktop) {
      const init = async () => {
        show((await api().configured()) ? "تسجيل الدخول" : "إعداد الحسابات");
        const name = await api().shop();
        setDb((d) => ({ ...d, name }));
      };
      if ((window as any).pywebview?.api) init();
      else window.addEventListener("pywebviewready", init, { once: true });
      return () => {
        clearInterval(id);
        window.removeEventListener("pywebviewready", init);
      };
    }
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    document.title = db.name + " | منظومة المبيعات والمخزون";
  }, [db.name]);
  useEffect(() => {
    const box = lines.current,
      row = box?.querySelector<HTMLElement>(".picked");
    if (box && row)
      box.scrollTop = Math.min(
        row.offsetTop,
        Math.max(
          box.scrollTop,
          row.offsetTop + row.offsetHeight - box.clientHeight,
        ),
      );
  }, [pick, cart]);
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
  function select(id: number) {
    choose(id);
    type("");
  }
  function put(p: Product, qty: number, box = false) {
    if (qty > p.stock) {
      const full = box && p.box ? Math.floor(p.stock / p.box) : 0;
      notify(
        `الكمية المتوفرة: ${p.stock} ${unitName(p.stock)}` +
          (full ? ` (${full} ${unitName(full, true)})` : ""),
      );
      return false;
    }
    setCart((c) => {
      const n = { ...c };
      if (qty > 0) n[p.id] = { qty, box };
      else delete n[p.id];
      return n;
    });
    return true;
  }
  function add(p: Product) {
    select(p.id);
    put(p, (cart[p.id]?.qty || 0) + 1, cart[p.id]?.box);
  }
  const size = (p: Line) => (cart[p.id].box && p.box ? p.box : 1);
  const step = (p: Line, d: number) =>
    put(p, p.qty + d * size(p), cart[p.id].box);
  function enter(text: string) {
    if (!line) return;
    // الإدخال الفارغ يلغي الكتابة فقط ويبقي الكمية كما هي
    const ok = !text || put(line, (+text || 1) * size(line), cart[line.id].box);
    type(ok ? text : "");
  }
  // الزر يغيّر وحدة الإدخال والعرض فقط، أما الكمية بالقطع فتبقى كما هي
  function unit(box: boolean) {
    if (!line) return;
    if (box && !line.box)
      return notify("حدد عدد القطع في الصندوق لهذا الصنف من صفحة المنتجات");
    put(line, line.qty, box);
    type("");
  }
  // البحث والمسح يعودان إلى «الكل»، لكن لا يُخرجان الكاشير من القائمة السريعة
  const leave = () => filter((c) => (c === QUICK ? c : 0));
  function scan(code: string) {
    const p = products.find((p) => p.code && p.code === code.trim());
    if (p) {
      add(p);
      leave();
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
    // خارج الأثر لأن الساعة تعيد الرسم كل ثانية، وكان ذلك يقطع المسح في منتصفه
    const buffer = scanned.current;
    function key(e: KeyboardEvent) {
      if (e.key === "F2") {
        e.preventDefault();
        input.current?.select();
      } else if (e.key === "F9") {
        e.preventDefault();
        checkout();
      } else if (e.target !== input.current) {
        if (Date.now() - buffer.time > 150) buffer.text = "";
        buffer.time = Date.now();
        if (e.key.length === 1) buffer.text += e.key;
        else if (e.key === "Enter" && buffer.text) {
          e.preventDefault();
          scan(buffer.text);
          buffer.text = "";
        }
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function clear() {
    setCart({});
    select(0);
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
          stock: p.stock - (cart[p.id]?.qty || 0),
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
        setDb(data);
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
        <div className={"brand" + (db.name.length > 10 ? " long" : "")}>
          <span>
            <ShoppingBag size={28} strokeWidth={2.3} />
          </span>
          <b dir="auto" title={db.name}>
            {db.name}
          </b>
        </div>
      </header>
      {user &&
        (!page ? (
          <main>
            <section className="catalog">
              <div className="searchrow">
                <label className="search">
                  <Search />
                  <input
                    ref={input}
                    value={q}
                    onChange={(e) => {
                      search(e.target.value);
                      leave();
                    }}
                    placeholder="ابحث عن منتج أو امسح الباركود..."
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (visible.length === 1 && !/^\d+$/.test(q)) {
                          add(visible[0]);
                          search("");
                        } else scan(q);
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
                {[Star, ...icons].map((Icon, n) => {
                  const i = n - 1; // «سريع» هو QUICK ثم «الكل» 0
                  return (
                    <button
                      key={i}
                      className={tab === i ? "active" : ""}
                      onClick={() => {
                        filter(i);
                        search("");
                      }}
                    >
                      <Icon />
                      {i === QUICK ? "سريع" : categories[i]}
                    </button>
                  );
                })}
              </div>
              <div className={"products " + (list ? "rows" : "")} key={tab + q}>
                {visible.map((p) => (
                  <button
                    key={p.id}
                    className="card"
                    disabled={!p.stock}
                    onClick={() => add(p)}
                  >
                    <div className="photo">
                      <Photo p={p} />
                    </div>
                    <strong>{p.name}</strong>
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
                ))}
                {!visible.length && (
                  <p className="empty">
                    {!products.length
                      ? "أضف أصناف المحل من صفحة المنتجات"
                      : tab === QUICK
                        ? "القائمة السريعة فارغة. فعّل النجمة بجانب الصنف في صفحة المنتجات"
                        : "لا توجد نتائج مطابقة"}
                  </p>
                )}
              </div>
            </section>
            <aside>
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
                    setCart(held);
                    hold(items.length ? cart : {});
                    select(0);
                    off(0);
                    notify(
                      Object.keys(held).length
                        ? "تم استرجاع الفاتورة"
                        : "تم تعليق الفاتورة",
                    );
                  }}
                >
                  {Object.keys(held).length ? (
                    <>
                      <Play color="green" />
                      استرجاع
                    </>
                  ) : (
                    <>
                      <Pause />
                      تعليق
                    </>
                  )}
                </button>
                <button
                  title="تفريغ الفاتورة"
                  className="red"
                  disabled={!items.length}
                  onClick={() => show("تفريغ الفاتورة")}
                >
                  <Trash2 />
                  تفريغ
                </button>
              </div>
              <Numpad
                p={line}
                size={line ? size(line) : 1}
                {...{ typed, enter, unit }}
                remove={() => line && put(line, 0)}
              />
              <div className="lines" ref={lines}>
                {items.map((p) => (
                  // النقر على أي جزء من السطر، بما فيه + و −، يحدده للوحة الأرقام
                  <div
                    className={"line" + (p.id === pick ? " picked" : "")}
                    key={p.id}
                    onClick={() => select(p.id)}
                  >
                    <div className="thumb">
                      <Photo p={p} />
                    </div>
                    <button className="name" aria-pressed={p.id === pick}>
                      <strong>{p.name}</strong>
                    </button>
                    <b>{money(p.price * p.qty)}</b>
                    <small>
                      {money(p.price)}
                      {size(p) > 1 && ` × ${p.qty} ${unitName(p.qty)}`}
                    </small>
                    <div className="quantity">
                      <button aria-label="زيادة" onClick={() => step(p, 1)}>
                        <Plus />
                      </button>
                      <span>
                        {p.qty % size(p) === 0 ? p.qty / size(p) : p.qty}
                        {size(p) > 1 && (
                          <small>
                            {unitName(
                              p.qty % size(p) === 0 ? p.qty / size(p) : p.qty,
                              p.qty % size(p) === 0,
                            )}
                          </small>
                        )}
                      </span>
                      <button aria-label="إنقاص" onClick={() => step(p, -1)}>
                        {p.qty === size(p) ? <Trash2 /> : <Minus />}
                      </button>
                    </div>
                  </div>
                ))}
                {!items.length && (
                  <div className="empty">
                    <ShoppingCart size={38} />
                    أضف منتجات للفاتورة
                  </div>
                )}
              </div>
              <div className="summary">
                <div>
                  المجموع الفرعي<b>{money(sum)}</b>
                </div>
                <div>
                  <button
                    className="green"
                    onClick={() => show("خصم على الفاتورة")}
                    disabled={!items.length}
                  >
                    <Tag size={17} />
                    {discount ? "تعديل الخصم" : "إضافة خصم"}
                  </button>
                  <b>{money(sum - total)}</b>
                </div>
                <div className="total">
                  الإجمالي
                  <b>
                    {total.toFixed(2)} <small>د.ل</small>
                  </b>
                </div>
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
            </aside>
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
                  {db.name} • {user}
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
                  <h2>{db.name}</h2>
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
