import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Banknote, ChevronLeft, ChevronRight, CreditCard, Delete, Hand, Monitor, Zap } from "lucide-react";
import { api, desktop, money, round, type Category } from "./data";
import type { validateSplitPayment } from "./utils/sales";

const modes = [
  ["normal", "عادي", Monitor, "عرض تقليدي للماوس ولوحة المفاتيح"],
  ["touch", "لمس", Hand, "أزرار كبيرة ولوحة كتابة عند لمس الحقول"],
  ["fast", "كاشير سريع", Zap, "عرض قائمة وفتح تأكيد البيع بلمسة على طريقة الدفع"],
] as const;
type Mode = typeof modes[number][0];
const modeKey = "nivo-device-layout";
let current: Mode = "touch";
try {
  const saved = desktop ? null : localStorage.getItem(modeKey);
  current = modes.find(([id]) => id === saved)?.[0] ?? "touch";
} catch { /* Device storage is optional. */ }

const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function useDeviceLayout() {
  return useSyncExternalStore(subscribe, () => current);
}

export async function loadDeviceLayout() {
  if (!desktop || typeof api().device_layout !== "function") return;
  try {
    const saved = await api().device_layout();
    current = modes.find(([id]) => id === saved)?.[0] ?? "touch";
    listeners.forEach(fn => fn());
  } catch { /* Use the touch layout if the setting is unavailable. */ }
}

export function LayoutSettings() {
  const layout = useDeviceLayout();
  const [temporary, setTemporary] = useState(false);
  const [saving, setSaving] = useState(false);
  async function choose(id: Mode) {
    if (saving) return;
    setSaving(true);
    current = id;
    listeners.forEach(fn => fn());
    try {
      if (desktop) setTemporary(!await api().set_device_layout(id));
      else {
        localStorage.setItem(modeKey, id);
        setTemporary(false);
      }
    } catch { setTemporary(true); }
    finally { setSaving(false); }
  }
  return <section className="device-layout">
    <h3>طريقة استخدام هذا الجهاز</h3>
    <div>
      {modes.map(([id, title, Icon]) => (
        <button key={id} type="button" disabled={saving} aria-pressed={layout === id} onClick={() => choose(id)}>
          <Icon size={20}/>{title}
        </button>
      ))}
    </div>
    <small>{modes.find(([id]) => id === layout)?.[3]}</small>
    <small>{temporary ? "تعذّر حفظ الاختيار، سيستمر لهذه الجلسة فقط." : "يتطبّق فوراً ويُحفظ على هذا الجهاز."}</small>
  </section>;
}

export function CategoryStrip({ categories, children }: { categories: Category[]; children: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  useLayoutEffect(() => {
    const el = track.current!;
    function measure() {
      const offset = Math.abs(el.scrollLeft);
      const start = offset < 1, end = offset >= el.scrollWidth - el.clientWidth - 1;
      setEdges(prev => prev.start === start && prev.end === end ? prev : { start, end });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const button of el.children) observer.observe(button);
    el.addEventListener("scroll", measure);
    measure();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [categories]);
  const move = (direction: number) => {
    const el = track.current!;
    el.scrollBy({ left: direction * el.clientWidth * 0.78, behavior: "smooth" });
  };
  return <div className="category-rail">
    <button type="button" disabled={edges.start} aria-label="التصنيفات السابقة" onClick={() => move(1)}><ChevronRight/></button>
    <div className="cats" ref={track} onClick={e => {
      (e.target as Element).closest("button")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }}>{children}</div>
    <button type="button" disabled={edges.end} aria-label="التصنيفات التالية" onClick={() => move(-1)}><ChevronLeft/></button>
  </div>;
}

export function NumberPad({ value, onValue, precision = 2 }: {
  value: string; onValue: (next: string) => void; precision?: number;
}) {
  function press(key: string) {
    if (key === "delete") return onValue(value.slice(0, -1));
    if (key === ".") return onValue((value || "0") + ".");
    const fraction = value.split(".")[1];
    if (fraction !== undefined && fraction.length >= precision) return;
    onValue((value === "0" ? "" : value) + key);
  }
  return <div className="tender-keys" dir="ltr">
    {["7","8","9","4","5","6","1","2","3",".","0","delete"].map(key => (
      <button type="button" key={key} disabled={key === "." && (!precision || value.includes("."))}
        aria-label={key === "delete" ? "حذف آخر رقم" : key} onClick={() => press(key)}>
        {key === "delete" ? <Delete size={23}/> : key}
      </button>
    ))}
  </div>;
}

type TenderProps = {
  total: number;
  cash: string;
  setCash: (v: string) => void;
  card: string;
  setCard: (v: string) => void;
  check: ReturnType<typeof validateSplitPayment> | null;
  keypad: boolean;
};

export function TenderPanel({ total, cash, setCash, card, setCard, check, keypad }: TenderProps) {
  const [active, setActive] = useState(check ? "card" : "cash");
  const cardActive = active === "card";
  const value = cardActive ? card : cash;
  const setValue = cardActive ? setCard : setCash;
  const cardInput = useRef<HTMLInputElement>(null);
  const cashInput = useRef<HTMLInputElement>(null);
  const cashDue = Math.max(0, round(total - Number(card)));
  const cardDue = Math.max(0, round(total - Number(cash)));
  const difference = round((cash === "" ? total : Number(cash)) - total);
  const focus = (field: "card" | "cash") => {
    setActive(field);
    (field === "card" ? cardInput : cashInput).current?.focus({ preventScroll: true });
  };
  function fill(field: "card" | "cash", amount: number) {
    focus(field);
    (field === "card" ? setCard : setCash)(amount.toFixed(2));
  }
  return <div className={"tender" + (keypad ? " with-keys" : "")} data-tender>
    <div className="tender-details">
      <div className="tender-total"><span>إجمالي الفاتورة</span><strong>{money(total)}</strong></div>
      {check && <div className={"tender-field" + (cardActive ? " editing" : "")}>
        <label htmlFor="pay-card"><CreditCard size={19}/>المبلغ بالبطاقة</label>
        <button type="button" className="mini-btn" onClick={() => fill("card", cardDue)}>الباقي ({cardDue.toFixed(2)})</button>
        <input ref={cardInput} id="pay-card" autoFocus type="number" min="0" max={total} step="0.01"
          inputMode={keypad ? "none" : "decimal"} placeholder="0.00" value={card.replace(/\.$/, "")}
          onFocus={() => setActive("card")} onChange={e => setCard(e.target.value)} />
      </div>}
      <div className={"tender-field" + (!cardActive ? " editing" : "")}>
        <label htmlFor="pay-cash"><Banknote size={19}/>المبلغ المستلم (كاش)</label>
        <button type="button" className="mini-btn" onClick={() => fill("cash", cashDue)}>
          {check ? "الباقي (" + cashDue.toFixed(2) + ")" : "المبلغ بالضبط"}
        </button>
        <input ref={cashInput} id="pay-cash" autoFocus={!check} type="number" min={check ? 0 : total} step="0.01"
          inputMode={keypad ? "none" : "decimal"} placeholder={check ? "0.00" : total.toFixed(2)}
          value={cash.replace(/\.$/, "")} onFocus={() => setActive("cash")} onChange={e => setCash(e.target.value)} />
      </div>
      {!check && <div className="cash-notes" dir="ltr">
        {[5,10,20,50,100].map(note => <button key={note} type="button" aria-pressed={Number(cash) === note}
          onClick={() => { focus("cash"); setCash(String(note)); }}>{note}</button>)}
      </div>}
      <div aria-live="polite" className={"tender-change" + ((check ? !check.valid : difference < 0) ? " short" : "")}>
        {check ? check.valid ? <>
          <span>الباقي للزبون<small>كاش {money(check.cashPaid)} • بطاقة {money(check.cardPaid)}</small></span>
          <strong>{money(check.change)}</strong>
        </> : <span>{check.error}</span> : <>
          <span>{difference < 0 ? "المبلغ الناقص" : "الباقي للزبون"}</span>
          <strong>{money(Math.abs(difference))}</strong>
        </>}
      </div>
    </div>
    {keypad && <div className="tender-pad" onMouseDown={e => e.preventDefault()}>
      <div><span>{cardActive ? "بطاقة" : "نقدي"}</span><b dir="ltr">{value || "—"}</b>
        <button type="button" onClick={() => setValue("")}>مسح</button>
      </div>
      <NumberPad value={value} onValue={setValue}/>
    </div>}
  </div>;
}
