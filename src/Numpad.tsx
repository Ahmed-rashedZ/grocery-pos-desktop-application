import { Delete, Trash2 } from "lucide-react";
import { Line, unitName } from "./data";
type Props = {
  p?: Line; // السطر المحدد في الفاتورة
  size: number; // وحدة الإدخال: 1 للقطاعي أو عدد القطع في الصندوق
  typed: string; // ما كُتب منذ تحديد السطر، والفارغ يعني أن أول رقم يستبدل الكمية
  enter: (text: string) => void;
  unit: (box: boolean) => void;
  remove: () => void;
};
export default function Numpad({ p, size, typed, enter, unit, remove }: Props) {
  // عند وجود باقي بعد القسمة تُعرض الكمية قطعًا حتى لا يظهر كسر صندوق
  const whole = !p || p.qty % size === 0,
    n = p ? (whole ? p.qty / size : p.qty) : 0,
    text = typed || String(n),
    shown = typed ? +text || 0 : n,
    asBox = size > 1 && (typed ? true : whole),
    pieces = p ? (typed ? shown * size : p.qty) : 0,
    digit = (d: string) => (
      <button
        key={d}
        disabled={!p}
        onClick={() => {
          if (typed || d !== "0") enter(typed + d);
        }}
      >
        {d}
      </button>
    );
  return (
    // منع التركيز على الأزرار حتى لا يضغطها Enter القادم من قارئ الباركود
    <div className="pad" onMouseDown={(e) => e.preventDefault()}>
      <div className="readout">
        {p ? (
          <>
            <strong>{p.name}</strong>
            <button className="red" aria-label="حذف الصنف" onClick={remove}>
              <Trash2 />
            </button>
            <div>
              <output className={typed ? "" : "fresh"}>{text}</output>
              {unitName(shown, asBox)}
              {size > 1 && (
                <small>
                  = {pieces} {unitName(pieces)}
                </small>
              )}
            </div>
          </>
        ) : (
          <p>اختر صنفًا من الفاتورة لتعديل كميته</p>
        )}
      </div>
      <div className="units">
        <button
          disabled={!p}
          className={p && size === 1 ? "active" : ""}
          onClick={() => unit(false)}
        >
          قطاعي (قطع)
        </button>
        <button
          disabled={!p}
          className={size > 1 ? "active" : p?.box ? "" : "unset"}
          onClick={() => unit(true)}
        >
          صندوق
          {p && (
            <small>
              {p.box ? `${p.box} ${unitName(p.box)}` : "غير محدد"}
            </small>
          )}
        </button>
      </div>
      <div className="keys" dir="ltr">
        {[..."789456123"].map(digit)}
        <button
          disabled={!p}
          aria-label="إلغاء الإدخال"
          onClick={() => enter("")}
        >
          C
        </button>
        {digit("0")}
        <button
          disabled={!p}
          aria-label="حذف آخر رقم"
          onClick={() => enter(typed.slice(0, -1))}
        >
          <Delete />
        </button>
      </div>
    </div>
  );
}
