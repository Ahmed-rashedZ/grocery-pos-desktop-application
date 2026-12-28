import {useEffect,useMemo,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import {AlertCircle, ArrowRight, Check, ChevronLeft, CloudOff, ListChecks, Package, QrCode, RefreshCw, ScanBarcode, Search, Wifi, X} from "lucide-react";
import {capture,pairDevice,randomId,read,request,write,type State,type Item,type Entry} from "./store";
import "@fontsource-variable/noto-sans-arabic";
import "./style.css";

function digits(s:string){
  return s.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[،٫,]/g,".");
}
function message(e:unknown){return e instanceof Error?e.message:"تعذّر إكمال العملية"}
function App(){
  const [state,render]=useState<State>({queue:[],sent:0});
  const current=useRef(state);
  const [ready,setReady]=useState(false), [online,network]=useState(false);
  const [loading,load]=useState(false), [busy,setBusy]=useState(false);
  const [err,error]=useState(""),[notice,tell]=useState("");
  const [q,search]=useState(""), [selected,select]=useState<Item>();
  const [boxes,setBoxes]=useState(""),[qty,setQty]=useState("");
  const [panel,show]=useState(false),[expired,expire]=useState(false);
  const revoked=useRef(false);
  const loop=useRef(false), action=useRef(false);
  const commits=useRef(Promise.resolve());
  const {session,queue,sent}=state;
  const waiting=queue.filter(e=>!e.error);
  const blocked=queue.length-waiting.length;
  const held=useMemo(()=>new Set(queue.map(e=>e.productId)),[queue]);
  const list=useMemo(()=>session?.items.filter(item=>!item.done&&!held.has(item.id))||[],[session,held]);
  const results=useMemo(()=>{
    const term=q.trim().toLowerCase();
    return list.filter(p=>!term||p.name.toLowerCase().includes(term)||String(p.code).includes(term)).slice(0,35);
  },[q,list]);

  function commit(edit:(s:State)=>State){
    const next=commits.current.then(async()=>{
      const result=edit(current.current);
      await write(result,current.current);
      current.current=result;
      render(result);
    });
    commits.current=next.catch(()=>{});
    return next;
  }
  async function perform(task:()=>Promise<void>){
    if(action.current)return;
    action.current=true; setBusy(true); error(""); tell("");
    try{await task()}catch(e){error(message(e))}
    finally{action.current=false;setBusy(false)}
  }
  async function sync(full=false){
    const start=current.current.session;
    if(loop.current||!start||revoked.current)return;
    loop.current=true;load(true);
    try{
      // Send immutable queued counts before refreshing their original inventory stamps.
      for(;;){
        const pending=current.current.queue.filter(e=>!e.error);
        const row=pending[0];
        if(!row)break;
        const {productId,qty,stamp,requestId}=row;
        const res=await request(start.link,"count",{productId,qty,stamp,requestId,pending:pending.length});
        if(res.expired){revoked.current=true;expire(true);throw Error(res.error)}
        if(res.retry)throw Error(res.error);
        await commit(s=>{
          if(!res.ok)return {...s,queue:s.queue.map(e=>e===row?{...e,error:res.error||"راجع المشرف"}:e)};
          return {...s,sent:s.sent+1,queue:s.queue.filter(e=>e!==row),session:{...s.session!,
            items:s.session!.items.map(i=>i.id===row.productId?{...i,done:true}:i)}};
        });
        network(true);
      }
      const res=await request(start.link,full?"sync":"ping",{pending:0});
      if(res.expired){revoked.current=true;expire(true);throw Error(res.error)}
      if(!res.ok||res.session!==start.session)throw Error(res.error||"راجع رقم الجلسة");
      if(full)await commit(s=>({...s,session:{...start,items:res.items,blind:res.blind}}));
      network(true);expire(false);
      if(full || !current.current.queue.length)error("");
    }catch(e){
      network(false);
      if(full || current.current.queue.length)error(message(e));
    }finally{loop.current=false;load(false)}
  }
  useEffect(()=>{
    read().then(s=>{current.current=s;render(s);setReady(true);void sync(true)}).catch(e=>error(message(e)));
    const timer=setInterval(()=>{if(!action.current)void sync()},12000);
    const resume=()=>{if(!document.hidden&&!action.current)void sync(true)};
    document.addEventListener("visibilitychange",resume);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",resume)};
  },[]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>tell(""),3200);
    return ()=>clearTimeout(timer);
  },[notice]);
  function pair(){
    void perform(async()=>{
      if(loop.current)return;
      const code=await capture(true);
      if(!code)return;
      if(loop.current)throw Error("انتظر انتهاء المزامنة ثم أعد المحاولة");
      const {link,info}=await pairDevice(code,queue.length?session:undefined);
      const same=info.session===session?.session && link.name===session?.link.name
        && (link.category??null)===(session?.link.category??null);
      if(queue.length && !same)
        throw Error("عندك عدّات معلقة. اربط بنفس الاسم والجلسة أو راجعها قبل تغيير الربط");
      await commit(s=>({...s,sent:same?s.sent:0,session:{link,session:info.session,title:info.title,items:info.items,blind:info.blind}}));
      revoked.current=false;network(true);expire(false);show(false);search("");select(undefined);
      void sync();
    });
  }
  function choose(item:Item){
    if(item.done || held.has(item.id)){error("هذا الصنف معدود أو بانتظار الإرسال. راجع المشرف");return}
    error("");tell("");select(item);setBoxes("");setQty("");
  }
  function find(code:string){
    if(!code)return;
    search(code);
    const matches=session?.items.filter(i=>String(i.code)===code)||[];
    if(matches.length===1)choose(matches[0]);
    else error(matches.length?"الباركود مكرر. اختر الصنف بالاسم":"الباركود خارج قائمتك. حدّث الأصناف أو راجع المشرف");
  }
  const units=Number(qty)+Number(boxes)*(selected?.box||0);
  const valid=(qty!==""||boxes!=="")&&(!boxes||/^\d+$/.test(boxes))&&
    (selected?.weight?/^\d+(\.\d{1,3})?$/.test(qty):/^\d*$/.test(qty))&&Number.isFinite(units)&&units<=1000000;
  function count(){
    if(!selected||!valid)return;
    if(units===0&&!confirm("تأكيد أن الكمية الفعلية صفر؟"))return;
    const entry:Entry={productId:selected.id,qty:units,name:selected.name,stamp:selected.stamp,requestId:randomId()};
    void perform(async()=>{
      await commit(s=>{
        if(s.queue.some(e=>e.productId===entry.productId))throw Error("الصنف موجود في العدّات");
        return {...s,queue:[...s.queue,entry]};
      });
      tell("حُفظ على الهاتف • "+entry.name+" × "+units);
      select(undefined);search("");
      void sync();
    });
  }

  return <main>
    <header>
      <div className="top"><b dir="ltr"><span>N</span> NIVO <em>Stock</em></b>
        {session&&<button onClick={()=>void sync(true)} disabled={loading||busy}>{online?<Wifi/>:<CloudOff/>}
          {loading?"مزامنة":online?"متصل":"دون اتصال"}</button>}</div>
      {session&&<div className="identity"><strong>{session.link.name}</strong><span>{session.title} · {session.blind?"جرد أعمى":"الرصيد ظاهر"}</span></div>}
    </header>
    {err&&<button className="alert" onClick={()=>error("")}><AlertCircle/>{err}<X/></button>}
    {notice&&<div className="notice" role="status"><Check/>{notice}</div>}
    {!session?<section className="welcome">
      <div className="illustration"><QrCode size={94} strokeWidth={1.6}/></div>
      <h1>اربط هاتفك بجلسة الجرد</h1>
      <p>اتصل بشبكة المحل، وافتح «ربط الهواتف» في شاشة الجرد على الكمبيوتر. امسح الرمز المخصّص لك.</p>
      <button className="primary" disabled={!ready||busy} onClick={pair}><QrCode/>{busy?"جارٍ الربط…":"مسح رمز الربط"}</button>
      <small>امسح الرمز من كمبيوتر المحل الموثوق فقط</small>
    </section>:panel?<section>
      <button className="back" onClick={()=>show(false)}><ArrowRight/>العودة للعدّ</button>
      <h2>المزامنة • {queue.length} للمراجعة والإرسال</h2>
      <p>أُرسل من هذا الهاتف {sent} صنف. تأكد من عدم وجود عدّات معلقة قبل إنهاء الجلسة.</p>
      <button className="primary" disabled={loading||busy} onClick={()=>void sync(true)}><RefreshCw/>مزامنة وتحديث الأصناف</button>
      {queue.map(row=><article key={row.requestId}>
        <strong>{row.name} × {row.qty}</strong>
        <p>{row.error||"بانتظار الإرسال"}</p>
        {(row.error||expired||!online)&&<button className="warn" disabled={loading||busy} onClick={()=>{
          if(confirm("إزالة العدّة المحلية؟ لن يتغير أي عدّ مستلم في الكمبيوتر."))void perform(async()=>{
            await commit(s=>({...s,queue:s.queue.filter(e=>e!==row)}));void sync(true);
          });
        }}>إزالة من الهاتف</button>}
      </article>)}
      <button className="secondary" onClick={pair} disabled={loading||busy}><QrCode/>إعادة الربط</button>
      <button className="warn" disabled={loading||busy||queue.length>0} onClick={()=>{
        if(confirm("مسح بيانات الجلسة من هذا الهاتف؟"))void perform(async()=>{
          await commit(()=>({queue:[],sent:0}));show(false);select(undefined);search("");network(false);expire(false);
        });
      }}>مسح الجلسة المحلية</button>
    </section>:selected?<section>
      <button className="back" onClick={()=>select(undefined)} disabled={busy}><ArrowRight/>الأصناف</button>
      <article>
        <small dir="ltr">{selected.code}</small>
        <h2>{selected.name}</h2>
        <p>{selected.weight?"الوزن بالكيلوجرام":selected.box>1?"الصندوق يحتوي على "+selected.box+" قطعة":"العدّ بالقطعة"}</p>
        {!session.blind&&<p>الرصيد عند التحديث {selected.stock}</p>}
        <div className="fields">
          {!selected.weight&&selected.box>1&&<label>صناديق<input inputMode="numeric" placeholder="0" autoFocus value={boxes} onChange={e=>setBoxes(digits(e.target.value))}/></label>}
          <label>{selected.weight?"وزن (كجم)":selected.box>1?"قطع مفردة":"عدد القطع"}
            <input inputMode={selected.weight?"decimal":"numeric"} placeholder={selected.weight?"0.000":"0"} autoFocus={selected.weight||!(selected.box>1)}
              value={qty} onChange={e=>setQty(digits(e.target.value))}/></label>
        </div>
        <div className="total">الكمية الفعلية <b>{valid?units:"—"} {selected.weight?"كجم":"قطعة"}</b></div>
        {!valid&&(qty||boxes)&&<p>راجع الكمية. الوزن يقبل ثلاث خانات عشرية والقطع أعداد صحيحة.</p>}
        <button className="primary" disabled={busy||!valid} onClick={count}><Check/>حفظ العدّ والتالي</button>
      </article>
    </section>:<section>
      <button className="summary" onClick={()=>show(true)}>
        <span>أُرسل<b>{sent}</b></span><span>بالانتظار<b>{waiting.length}</b></span>
        <span>تعارضات<b className={blocked?"danger":""}>{blocked}</b></span><ChevronLeft/>
      </button>
      {(expired||blocked>0)&&<button className="alert" onClick={()=>show(true)}><ListChecks/>راجع المزامنة وإعادة الربط</button>}
      <button className="primary" disabled={busy} onClick={()=>void perform(async()=>find(await capture()))}><ScanBarcode/>مسح باركود المنتج</button>
      <div className="search"><Search/><input placeholder="اسم الصنف أو الباركود" value={q}
        onChange={e=>{search(digits(e.target.value));error("")}} onKeyDown={e=>{if(e.key==="Enter")find(q.trim())}}/>
        {q&&<button onClick={()=>search("")}><X/></button>}</div>
      <div className="heading"><strong>متبقي في قائمتك · {list.length}</strong><button disabled={loading||busy} onClick={()=>void sync(true)}><RefreshCw size={17}/>تحديث</button></div>
      {results.map(item=><button key={item.id} className="item" onClick={()=>choose(item)}>
        <Package/><span>{item.name}<small dir="ltr">{item.code}</small></span>
        <em>{item.weight?"كجم":item.box>1?"× "+item.box:"قطعة"}</em><ChevronLeft/></button>)}
      {!results.length&&<p>{list.length?"لا توجد نتائج":"لا توجد أصناف متبقية في قائمتك"}</p>}
      {results.length===35&&<small>تظهر أول 35 نتيجة. اكتب الاسم أو الباركود لتضييق البحث.</small>}
      <button className="secondary" onClick={()=>show(true)}><ListChecks/>العدّات وإعدادات الربط</button>
    </section>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<App/>);
