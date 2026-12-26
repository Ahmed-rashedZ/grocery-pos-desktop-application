import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Printer, ScanBarcode, RefreshCw } from "lucide-react";
import { api, desktop, type Store } from "./data";
import { useReader } from "./scanner";

type Result = {ok: true; printer: string} | {ok: false; error: string};
export async function sendTicket(printer: string): Promise<Result> {
  try {
    await document.fonts.ready;
    if (!document.getElementById("ticket")) return {ok:false, error:"لا يوجد إيصال مفتوح"};
    return await api().print_receipt(printer);
  } catch {
    return {ok:false, error:"تعذّر تأكيد الطباعة. راجع الطابور قبل إعادة المحاولة."};
  }
}

export default function DeviceSettings({db}: {db: Store}) {
  const [names, setNames] = useState<string[]>([]);
  const [defaultName, setDefault] = useState("");
  const [printer, select] = useState(db.printer || "");
  const [loading, wait] = useState(false);
  const [error, setError] = useState("");
  const [test, show] = useState<"scan" | "print" | null>(null);
  const [width, size] = useState(db.width);
  const [status, report] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [last, record] = useState({code:"", count:0});
  const item = db.products.find(p => !p.hidden && p.code === last.code);

  async function refresh() {
    wait(true);
    setError("");
    try {
      const res = await api().list_printers();
      if (!res.ok) setError(res.error);
      else { setNames(res.printers); setDefault(res.default); }
    } catch { setError("تعذّر الاتصال بخدمة الطباعة"); }
    finally { wait(false); }
  }
  useEffect(() => { if (desktop) void refresh(); }, []);
  useReader("test", test === "scan", code => {
    record(prev => ({code, count: prev.count + 1}));
    return true;
  });

  return <div className="device-options">
    {desktop && <>
      <label className="check-row">
        <input type="checkbox" name="directPrint" defaultChecked={db.directPrint} />
        طباعة الفواتير مباشرة بدون نافذة
      </label>
      <label>طابعة الإيصالات
        <select name="printer" value={printer} onChange={e => select(e.target.value)}>
          <option value="">افتراضية ويندوز {defaultName && "• " + defaultName}</option>
          {printer && !names.includes(printer) && <option value={printer}>{printer} • غير متاحة</option>}
          {names.map(n => <option key={n}>{n}</option>)}
        </select>
      </label>
      <small>فعّل الخيارين لإرسال الإيصال بعد البيع مباشرة. لا تُستخدم طابعة بديلة عند غياب الطابعة المختارة.</small>
      {error && <div role="alert" className="red">{error}</div>}
    </>}
    <div className="device-actions">
      {desktop && <>
        <button type="button" className="secondary" disabled={loading} onClick={refresh} title="تحديث قائمة الطابعات"><RefreshCw/> تحديث</button>
        <button type="button" className="secondary" disabled={loading} onClick={e => {
          size(Number(e.currentTarget.form?.querySelector<HTMLSelectElement>("[name=width]")?.value) || db.width);
          report(null); show("print");
        }}><Printer/> اختبار الطابعة</button>
      </>}
      <button type="button" className="secondary" onClick={() => {
        record({code:"",count:0}); show("scan");
      }}><ScanBarcode/> اختبار السكانر</button>
    </div>
    {test && createPortal(<div className="overlay" data-scan={test === "scan" ? "test" : undefined}>
      <section className="dialog device-test" role="dialog" aria-modal="true">
        {test === "scan" ? <>
          <h2>اختبار قارئ الباركود</h2>
          <p>امسح صنفاً الآن. اضبط القارئ على USB Keyboard مع Enter أو Tab. لو القارئ يدعم بادئة F8، فعّلها لعزل المسح عن الكتابة.</p>
          <strong>عدد المسحات {last.count}</strong>
          <output dir="ltr">{last.code || "…"}</output>
          <p>{last.code && (item?.name || "تمت القراءة • الباركود غير مسجل")}</p>
          <small>هذا الاختبار لا يغيّر الفواتير أو المخزون.</small>
        </> : <>
          <h2>اختبار الطابعة</h2>
          <bdi>{printer || defaultName}</bdi>
          <div id="ticket" style={{maxWidth: width - 10 + "mm"}}>
            <h2>NIVO</h2>
            <p>إيصال اختبار • {width} مم</p><hr/>
            <div><span>حليب × ٢</span><b>10.00 د.ل</b></div>
            <div><span>تفاح 0.750 كجم</span><b>3.75 د.ل</b></div>
            <hr/><div>الإجمالي <b>13.75 د.ل</b></div>
            <p>للاختبار فقط • لا يوجد بيع</p>
          </div>
          {status && <div role="status" className={"status-banner " + (status.ok ? "is-ok" : "is-error")}>
            {status.ok ? "قبل ويندوز أمر الطباعة. تحقق من الورق ووضوح النص." : status.error}
          </div>}
          <button type="button" className="primary" disabled={busy} onClick={async () => {
            setBusy(true);
            report(await sendTicket(printer));
            setBusy(false);
          }}>{busy ? "جارٍ الإرسال…" : "طباعة إيصال اختبار"}</button>
        </>}
        <button type="button" className="secondary" disabled={busy} onClick={() => show(null)}>إغلاق</button>
      </section>
    </div>,document.getElementById("root")!)}
  </div>;
}
