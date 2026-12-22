import { useState } from "react";
import {
  Store,
  Product,
  Sale,
  money,
  round,
  categories,
  unitName,
  dateText,
  invoice,
  desktop,
  api,
} from "./data";
import { Photo } from "./App";
import { Plus, X, Pencil, Trash2, Search, Star } from "lucide-react";
type Props = {
  db: Store;
  page: number;
  title: string;
  admin: boolean;
  save: (s: Store) => Promise<boolean>;
  notify: (s: string) => void;
  openReceipt: (s: Sale) => void;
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
  quick: false,
};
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
    [q, search] = useState(""),
    [mode, choose] = useState("الكل"),
    [from, start] = useState(""),
    [to, end] = useState(""),
    [confirm, ask] = useState<Sale | Product | null>(null);
  const inventory = page === 3,
    report = page === 4,
    products = db.products.filter(
      (p) =>
        !p.hidden &&
        (p.name.includes(q) || p.code.includes(q)) &&
        (mode !== "مخزون منخفض" || p.stock <= 5),
    ),
    sales = db.sales.filter(
      (s) =>
        (!from || day(s.date) >= from) &&
        (!to || day(s.date) <= to) &&
        (!report || !s.voided) &&
        invoice(s.id).includes(q),
    ),
    income = sales.reduce((a, b) => a + b.total, 0),
    cost = sales
      .flatMap((s) => s.items)
      .reduce((a, b) => a + b.cost * b.qty, 0);
  async function submit(form: HTMLFormElement) {
    const f = new FormData(form);
    if (!edit) return;
    const p = {
      ...edit,
      id: edit.id || Date.now(),
      stock: Number(f.get("stock")),
    };
    if (!inventory) {
      Object.assign(p, {
        name: String(f.get("name")).trim(),
        code: String(f.get("code")).trim(),
        price: +String(f.get("price")),
        cost: +String(f.get("cost")),
        cat: +String(f.get("cat")),
        quick: f.get("quick") === "on",
        box: Math.floor(+String(f.get("box"))) || undefined,
      });
      // الباركود اختياري للأصناف اليومية التي تُباع من القائمة السريعة
      if (!p.name) return notify("أدخل اسم المنتج");
      if (
        p.code &&
        db.products.some((a) => a.code === p.code && a.id !== p.id && !a.hidden)
      )
        return notify("الباركود مسجل لصنف آخر");
    }
    const moves =
      p.stock !== edit.stock
        ? [
            {
              name: p.name,
              from: edit.stock,
              to: p.stock,
              date: new Date().toISOString(),
              reason: String(
                f.get("reason") || (edit.id ? "تعديل" : "رصيد افتتاحي"),
              ),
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
  async function toggleQuick(p: Product) {
    if (
      await save({
        ...db,
        products: db.products.map((a) =>
          a.id === p.id ? { ...a, quick: !a.quick } : a,
        ),
      })
    )
      notify(p.quick ? "أُخفي من القائمة السريعة" : "أُظهر في القائمة السريعة");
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
  return (
    <section className="manager">
      <div className="heading">
        <h1>{title}</h1>
        {page === 2 && (
          <button className="primary" onClick={() => set(empty)}>
            <Plus />
            إضافة منتج
          </button>
        )}
      </div>
      {page === 5 ? (
        <form
          className="panel"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (
              await save({
                ...db,
                name: String(f.get("name")),
                width: Number(f.get("width")),
                auto: f.has("auto"),
              })
            )
              notify("تم حفظ الإعدادات");
          }}
        >
          <label>
            اسم المحل
            <input required name="name" defaultValue={db.name} />
          </label>
          <label>
            عرض ورق الطابعة الحرارية
            <select name="width" defaultValue={db.width}>
              <option value={80}>80 مم</option>
              <option value={58}>58 مم</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="auto" defaultChecked={db.auto} />
            فتح نافذة الطباعة بعد البيع
          </label>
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
              ["الكل", "مخزون منخفض", "سجل الجرد"].map((a) => (
                <button
                  key={a}
                  className={mode === a ? "primary" : "secondary"}
                  onClick={() => choose(a)}
                >
                  {a}
                </button>
              ))}
          </div>
          {report && (
            <div className="metrics">
              {[
                "عدد الفواتير",
                "إجمالي المبيعات",
                "إجمالي الربح",
                "مبيعات نقدية",
                "مبيعات البطاقة",
              ].map((s, i) => (
                <div key={s}>
                  {s}
                  <h2>
                    {
                      [
                        sales.length,
                        money(income),
                        money(round(income - cost)),
                        ...["نقدي", "بطاقة"].map((m) =>
                          money(
                            sales.reduce(
                              (a, s) => a + (s.method === m ? s.total : 0),
                              0,
                            ),
                          ),
                        ),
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
                      <td>{s.method}</td>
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
            ) : (
              <table>
                <thead>
                  <tr>
                    {[
                      "المنتج",
                      "الباركود",
                      "التصنيف",
                      "التكلفة",
                      "سعر البيع",
                      "الرصيد",
                      "الصندوق",
                      "السريعة",
                      "",
                    ].map((s) => (
                      <th key={s}>{s}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <div className="flex items-center gap-3">
                          <Photo p={p} />
                          {p.name}
                        </div>
                      </td>
                      <td>{p.code}</td>
                      <td>{categories[p.cat]}</td>
                      <td>{money(p.cost)}</td>
                      <td>{money(p.price)}</td>
                      <td className={p.stock <= 5 ? "red" : ""}>{p.stock}</td>
                      <td>{p.box ? `${p.box} ${unitName(p.box, true)}` : "—"}</td>
                      <td>
                        <button
                          className={"star" + (p.quick ? " on" : "")}
                          title={
                            p.quick
                              ? "إخفاء من القائمة السريعة"
                              : "إظهار في القائمة السريعة"
                          }
                          aria-pressed={!!p.quick}
                          onClick={() => toggleQuick(p)}
                        >
                          <Star fill={p.quick ? "currentColor" : "none"} />
                        </button>
                      </td>
                      <td>
                        <div className="flex gap-5">
                          <button className="green" onClick={() => set(p)}>
                            <Pencil />
                            {inventory ? "جرد / توريد" : "تعديل"}
                          </button>
                          {!inventory && (
                            <button
                              className="red"
                              title="حذف"
                              onClick={() => ask(p)}
                            >
                              <Trash2 />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
      {edit && (
        <div className="overlay">
          <form
            className="dialog"
            onSubmit={(e) => {
              e.preventDefault();
              submit(e.currentTarget);
            }}
          >
            <div className="heading">
              <h2>
                {inventory
                  ? edit.name
                  : edit.id
                    ? "تعديل المنتج"
                    : "إضافة منتج"}
              </h2>
              <button type="button" onClick={() => set(null)}>
                <X />
              </button>
            </div>
            {inventory ? (
              <>
                <p>الرصيد الحالي: {edit.stock}</p>
                <label>
                  نوع الحركة
                  <select name="reason">
                    <option>جرد</option>
                    <option>توريد</option>
                    <option>تالف</option>
                  </select>
                </label>
              </>
            ) : (
              <>
                <label>
                  اسم المنتج
                  <input required name="name" defaultValue={edit.name} />
                </label>
                <label>
                  الباركود
                  <input
                    name="code"
                    required
                    defaultValue={edit.code}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.preventDefault();
                    }}
                  />
                </label>
                <label>
                  التصنيف
                  <select name="cat" defaultValue={edit.cat}>
                    {categories.slice(1).map((c, i) => (
                      <option key={c} value={i + 1}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex gap-4">
                  <label>
                    سعر الشراء
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      name="cost"
                      defaultValue={edit.cost}
                    />
                  </label>
                  <label>
                    سعر البيع
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      name="price"
                      defaultValue={edit.price}
                    />
                  </label>
                </div>
                <div className="flex gap-4">
                  <label>
                    القطع في الصندوق
                    <input
                      type="number"
                      min="0"
                      name="box"
                      placeholder="اتركه فارغًا للقطاعي"
                      defaultValue={edit.box ?? ""}
                    />
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      name="quick"
                      defaultChecked={edit.quick}
                    />
                    <b>القائمة السريعة</b>
                    <span>إظهاره في تبويب «سريع» للأصناف اليومية</span>
                  </label>
                </div>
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
                        set({
                          ...edit,
                          pic: canvas.toDataURL("image/webp", 0.85),
                        });
                        URL.revokeObjectURL(im.src);
                      };
                      im.src = URL.createObjectURL(f);
                    }}
                  />
                </label>
              </>
            )}
            <label>
              {inventory ? "الرصيد النهائي بعد الحركة" : "الكمية المتوفرة"}
              <input
                name="stock"
                type="number"
                min="0"
                required
                defaultValue={edit.stock}
              />
            </label>
            <button className="primary">حفظ</button>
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
