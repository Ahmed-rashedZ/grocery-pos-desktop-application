import {useEffect, useRef, useState} from "react";
import {QrCode, Smartphone, Unplug, X} from "lucide-react";
import {api, type Category} from "./data";
import "./phoneStock.css";

type Device = {id:string; name:string; category:number|null; counts:number; pending:number; conflicts:number; online:boolean};
type Status = {active:boolean; host?:string; port?:number; hosts?:string[]; devices:Device[]; changes?:number; invitation?:boolean};
type Props = {session:number; categories:Category[]; open:boolean; toggle:(open:boolean)=>void; refresh:()=>void};

export default function PhoneStock({session,categories,open,toggle,refresh}:Props) {
  const [status,setStatus]=useState<Status>({active:false,devices:[]});
  const [name,setName]=useState(""), [host,setHost]=useState(""), [category,setCategory]=useState("");
  const [qr,setQr]=useState(""), [error,setError]=useState(""), [busy,setBusy]=useState(false);
  const latest=useRef(refresh), serial=useRef(0), changes=useRef(0);
  latest.current=refresh;
  async function update(action="status",payload:object={}) {
    const id=++serial.current;
    try {
      const res=await api().stock_phones(action,payload);
      if(id!==serial.current)return;
      if(res.error) {setError(res.error);return}
      if(action==="issue"){
        setQr(res.qr);
        await update();
        return;
      }
      setStatus(res);
      if(!res.invitation)setQr("");
      if((res.changes||0)!==changes.current || action==="stop"){
        changes.current=res.changes||0;
        latest.current();
      }
    }catch {setError("تعذّر الاتصال بخدمة الجرد على الكمبيوتر")}
  }
  useEffect(()=>{
    if(!open&&!status.active)return;
    if(busy)return;
    void update();
    const timer=window.setInterval(()=>void update(),3000);
    return ()=>window.clearInterval(timer);
  },[open,status.active,busy]);
  useEffect(()=>{void update()},[]);
  async function act(action:string,payload:object={}){
    if(busy)return;
    setBusy(true);setError("");
    await update(action,payload);
    setBusy(false);
  }
  const address=status.active?status.host:status.hosts?.includes(host)?host:status.hosts?.[0];
  const title=(id:number|null)=>id===null?"كل أصناف الجلسة":categories.find(c=>c.id===id)?.name||"دون تصنيف";
  return <>
    <button type="button" className={"stk-btn "+(status.active?"stk-btn-primary":"stk-btn-outline")} onClick={()=>toggle(true)}>
      <Smartphone size={18}/>{status.active?"الهواتف • "+status.devices.length:"ربط الهواتف"}
    </button>
    {open&&<div className="overlay">
      <section className="dialog phone-stock" role="dialog" aria-modal="true" aria-label="الجرد بالهاتف">
        <div className="heading">
          <h2>الجرد بالهاتف • جلسة #{session}</h2>
          <button type="button" disabled={busy} aria-label="إغلاق" onClick={()=>{
            if(qr)void act("cancelInvite");
            setQr("");toggle(false);
          }}><X/></button>
        </div>
        <div className="phone-info">
          <strong>{status.active?"الربط يعمل":"اربط هاتف الموظف"}</strong>
          <span>وصّل الهاتف والكمبيوتر بنفس شبكة المحل الخاصة وافتح NIVO Stock.</span>
          {status.active&&<bdi dir="ltr">{address}:{status.port}</bdi>}
        </div>
        {error&&<p role="alert" className="red">{error}</p>}
        <div className="phone-grid">
          <div>
            {qr?<div className="phone-qr">
              <img src={qr} alt="رمز ربط هاتف واحد"/>
              <strong>{name} • {title(category?Number(category):null)}</strong>
              <small>يُستخدم مرة واحدة خلال 3 دقائق. لا تشاركه خارج المحل.</small>
              <button className="secondary" disabled={busy} type="button" onClick={()=>void act("cancelInvite")}>إلغاء الرمز</button>
            </div>:<>
              {!status.active&&<label>عنوان الكمبيوتر على شبكة المحل
                <select value={address||""} onChange={e=>setHost(e.target.value)}>
                  {!address&&<option value="">وصّل الكمبيوتر بالشبكة المحلية</option>}
                  {status.hosts?.map(ip=><option key={ip}>{ip}</option>)}
                </select>
              </label>}
              <label>اسم الموظف
                <input maxLength={50} value={name} onChange={e=>setName(e.target.value)} placeholder="مثلاً سالم"/>
              </label>
              <label>القسم المخصص
                <select value={category} onChange={e=>setCategory(e.target.value)}>
                  <option value="">كل أصناف الجلسة</option>
                  {categories.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}
                </select>
              </label>
              <button className="primary" type="button" disabled={!address||busy||!name.trim()}
                onClick={()=>void act("issue",{session,host:address,name:name.trim(),category:category?Number(category):null})}>
                <QrCode size={20}/>{status.devices.length>=10?"رمز لإعادة ربط هاتف مسجّل":"إنشاء رمز ربط"}
              </button>
            </>}
          </div>
          <div>
            <h3>الهواتف المرتبطة ({status.devices.length} / 10)</h3>
            {!status.devices.length&&<p>اضغط «مسح رمز الربط» من الهاتف، ووجّه الكاميرا للرمز. أنشئ رمزاً جديداً لكل موظف.</p>}
            {status.devices.map(d=><article key={d.id}>
              <div><strong>{d.name} • {title(d.category)}</strong>
                <small>{d.online?"متصل":"غير متصل"} · مستلم {d.counts} · بانتظار الإرسال {d.pending} · تعارضات {d.conflicts}</small>
              </div>
              <button className="secondary red" type="button" disabled={busy}
                onClick={()=>{if(confirm("تأكد من انتهاء المزامنة قبل فصل "+d.name+". فصل الهاتف؟"))void act("revoke",{id:d.id})}}>فصل</button>
            </article>)}
            <small>يعرض آخر حالة وصلت من الهاتف. راجع العدّات المعلقة على كل هاتف قبل الإيقاف. يتطلب أي تعارض مراجعة الصنف وإعادة عدّه عند الحاجة.</small>
            {status.active&&<button type="button" disabled={busy} className="secondary red" onClick={()=>{
              if(confirm("هل أرسلت كل الهواتف عدّاتها؟ سيُفصل الجميع وتُلغى رموز الربط الحالية."))void act("stop");
            }}><Unplug size={18}/>إيقاف الربط للجميع</button>}
          </div>
        </div>
        <small>إغلاق النافذة يُبقي الهواتف متصلة ويُلغي الرمز غير المستخدم. أوقف الربط قبل اعتماد الجلسة.</small>
      </section>
    </div>}
  </>;
}
