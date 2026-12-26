import { useReader } from "./scanner";
import { useMemo, useState } from "react";
import { HeartPulse, Trash2 } from "lucide-react";
import { dateText, money, type Product, type Store } from "./data";
import { calcShiftMetrics, getAnyOpenShift } from "./utils/shifts";
import { getExpiryAlert, getStockAlert, round2 } from "./utils/inventory";
import { formatQty, qtyToMilli, milliToQty } from "./utils/weight";
import { getPeriodRange, localDayISO } from "./utils/expenses";

function summarize(db: Store) {
  const products = db.products.filter(p => !p.hidden);
  const cost = products.reduce((sum,p) => sum + p.stock * p.cost, 0);
  const value = products.reduce((sum,p) => sum + p.stock * p.price, 0);
  const debt = db.sales.reduce((sum,s) => !s.voided && s.method === "آجل"
    ? sum + Math.max(0, s.total - (s.creditPaid ?? 0)) : sum, 0);
  const due = (db.purchases ?? []).reduce((sum,p) => sum + Math.max(0, p.total - p.paid), 0);
  const shift = getAnyOpenShift(db.shifts);
  const cash = shift && calcShiftMetrics(shift, db.sales, db.expenses ?? [], db.debtPayments, db.purchases).expectedCash;
  const month = getPeriodRange("month");
  const loss = (db.waste ?? []).reduce((sum,w) => {
    const date = localDayISO(w.date);
    return date >= month.from && date <= month.to ? sum + w.loss : sum;
  }, 0);
  const sold = new Set<number>();
  const since = Date.now() - 30 * 86400000;
  for (const sale of db.sales) {
    if (!sale.voided && Date.parse(sale.date) >= since)
      for (const line of sale.items) if (line.qty > 0) sold.add(line.id);
  }
  const stocked = products.filter(p => p.stock > 0);
  const alerts = [
    {title:"منتهي أو ينتهي اليوم", rows: stocked.filter(p => getExpiryAlert(p, db).level === "expired")},
    {title:"قريب الانتهاء", rows: stocked.filter(p => getExpiryAlert(p, db).level === "soon")},
    {title:"يحتاج توريد", rows: products.filter(p => getStockAlert(p, db).level !== "ok")},
    {title:"سعره تحت التكلفة", rows: stocked.filter(p => p.price < p.cost)},
    {title:"بلا مبيعات خلال 30 يوماً", rows: stocked.filter(p => !sold.has(p.id))},
  ];
  return { products, alerts, metrics: [
    ["تكلفة المخزون", money(cost)], ["قيمة البيع", money(value)],
    ["الربح المتوقع", money(value - cost)], ["ديون الزبائن", money(debt)],
    ["مستحقات الموردين", money(due)], ["المتوقع في الدرج", cash == null ? "لا وردية مفتوحة" : money(cash)],
    ["هالك الشهر", money(loss)],
  ] };
}

type Props = {
  db: Store;
  recordWaste: (p: Product, qty: number, reason: string) => Promise<boolean>;
};

export default function HealthPanel({ db, recordWaste }: Props) {
  const day = localDayISO(new Date().toISOString());
  const { metrics, alerts, products } = useMemo(() => summarize(db), [db, day]);
  const [tab, select] = useState(0);
  const [limit, show] = useState(30);
  const [search, filter] = useState("");
  const [id, choose] = useState(0);
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("تالف");
  const [saving, wait] = useState(false);
  const product = products.find(p => p.id === id);
  const matches = useMemo(() => products.filter(p => p.stock > 0 &&
    (p.name.includes(search.trim()) || p.code?.includes(search.trim()))), [products, search]);
  const count = Number(qty);
  const valid = product && count > 0 && count <= product.stock &&
    (product.unit === "weight" ? milliToQty(qtyToMilli(count)) === count : Number.isInteger(count));
  const history = tab === alerts.length;
  const rows = history ? db.waste ?? [] : alerts[tab].rows;
  useReader("page", !saving, code => {
    const p = products.find(item => item.code === code && item.stock > 0);
    if (p) pick(p);
    else { filter(code); choose(0); setQty(""); }
    return !!p;
  });
  function pick(p: Product) {
    filter(p.name);
    choose(p.id);
    setQty("");
    setReason(getExpiryAlert(p, db).level === "expired" ? "انتهاء صلاحية" : "تالف");
  }
  return <section className="health">
    <h1><HeartPulse /> صحة المحل</h1>
    <div className="health-metrics">
      {metrics.map(([label, amount]) => <div key={label}><small>{label}</small><strong>{amount}</strong></div>)}
    </div>
    <small>التقدير يشمل الأصناف الظاهرة بسعر الوحدة، قبل الخصومات والمصروفات. يُحتسب الهالك بالتكلفة وقت التسجيل أو البيع للمرتجعات.</small>
    <div className="health-layout">
      <article>
        <div className="health-tabs">
          {[...alerts, {title:"سجل الهالك", rows:db.waste ?? []}].map((item,i) =>
            <button key={item.title} aria-pressed={tab === i} onClick={() => {select(i); show(30);}}>
              {item.title} <b>{item.rows.length}</b>
            </button>)}
        </div>
        {history ? <table>
          <thead><tr><th>التاريخ</th><th>الصنف</th><th>السبب</th><th>الكمية</th><th>الخسارة</th><th>المستخدم</th><th>الوردية</th></tr></thead>
          <tbody>{db.waste?.slice(0,limit).map((w,i) => <tr key={i}>
            <td>{dateText(w.date)}</td><td>{w.name}</td><td>{w.reason} {w.saleId && "• مرتجع #" + w.saleId}</td>
            <td>{formatQty(w.qty,w.unit)}</td><td>{money(w.loss)}</td><td>{w.user}</td>
            <td>{w.shiftId === undefined ? "سجل سابق دون ربط" : w.shiftId === null ? "خارج الوردية" : "#" + w.shiftId}</td>
          </tr>)}</tbody>
        </table> : <table>
          <thead><tr><th>الصنف</th><th>الرصيد</th><th>الصلاحية</th><th>التكلفة</th><th>البيع</th><th>إجراء</th></tr></thead>
          <tbody>{alerts[tab].rows.slice(0,limit).map(p => <tr key={p.id}>
            <td>{p.name}</td><td>{formatQty(p.stock,p.unit)}</td><td>{getExpiryAlert(p,db).label}</td>
            <td>{money(p.cost)}</td><td>{money(p.price)}</td>
            <td>{p.stock > 0 && <button className="green" onClick={() => pick(p)}>تسجيل هالك</button>}</td>
          </tr>)}</tbody>
        </table>}
        {!rows.length && <p>{history ? "لم يُسجّل هالك بعد" : "لا أصناف ضمن هذا التنبيه"}</p>}
        {limit < rows.length && <button className="secondary" onClick={() => show(limit+30)}>عرض المزيد</button>}
      </article>
      <form onSubmit={async e => {
        e.preventDefault();
        if (!product || !valid || saving) return;
        wait(true);
        try {
          if (await recordWaste(product,count,reason)) {
            setQty(""); filter(""); choose(0); select(alerts.length); show(30);
          }
        } finally { wait(false); }
      }}>
        <h2><Trash2 /> التالف والهالك</h2>
        <small>لسحب بضاعة من الرف. تُسجّل مرتجعات التالف تلقائياً من شاشة البيع.</small>
        <input aria-label="بحث عن صنف" placeholder="اسم الصنف أو الباركود" value={search}
          onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
          onChange={e => {
            const q = e.target.value;
            filter(q); setQty("");
            choose(q.trim() ? products.find(p => p.stock > 0 && p.code === q.trim())?.id ?? 0 : 0);
          }}/>
        <select aria-label="الصنف" value={id} onChange={e => {choose(Number(e.target.value)); setQty("");}}>
          <option value={0}>اختر الصنف</option>
          {matches.map(p => <option key={p.id} value={p.id}>{p.name} • {formatQty(p.stock,p.unit)}</option>)}
        </select>
        <label>السبب<select value={reason} onChange={e => setReason(e.target.value)}>
          {["تالف","انتهاء صلاحية","كسر","هالك"].map(r => <option key={r}>{r}</option>)}
        </select></label>
        <label>الكمية المراد خصمها ({product?.unit === "weight" ? "كجم" : "قطعة"})
          <input type="number" required disabled={!product} step={product?.unit === "weight" ? 0.001 : 1}
            min={product?.unit === "weight" ? 0.001 : 1} max={product?.stock} value={qty} onChange={e => setQty(e.target.value)} />
        </label>
        {product && (valid ? <p>المتبقي {formatQty(product.stock-count,product.unit)} • الخسارة {money(round2(product.cost*count))}</p>
          : <small>المتاح {formatQty(product.stock,product.unit)}</small>)}
        <button className="primary danger" disabled={!valid || saving}>تأكيد الخصم وتسجيل الهالك</button>
      </form>
    </div>
  </section>;
}
