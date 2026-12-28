import {useEffect,useMemo,useRef,useState} from "react";
import {createPortal,flushSync} from "react-dom";
import {Barcode,Check,Minus,Plus,Printer,Search,X} from "lucide-react";
import {api,desktop,money,type Product,type Store} from "./data";
import {useReader} from "./scanner";
import {TouchKeyboardButton} from "./TouchKeyboard";
import {codeAllocator,codeCounts,encode,fillMissing,invoiceLabels,labelSizes,pageLayout,
  type Bars,type LabelSource} from "./utils/labels";
import "./labels.css";

const prefixError="تعذّر تخصيص باركود فريد. راجع بادئات الميزان.";
const defaults={size:1,a4:false,store:false,price:true,gap:0,rollPrinter:"",sheetPrinter:""};
type Settings=typeof defaults;
type Counts=Record<number,string>;
type Layout=ReturnType<typeof pageLayout>;
type Sticker={p:Product; bars:Bars};
type Props={db:Store;source:LabelSource;save:(next:Store)=>Promise<boolean>;close:()=>void};

export function GenerateCode({db,change,notify}:{db:Store;change:(code:string)=>void;notify:(s:string)=>void}){
  return <button type="button" className="nl-generate" onClick={()=>{
    const code=codeAllocator(db)();
    if(code)change(code);else notify(prefixError);
  }}><Barcode size={17}/>توليد</button>;
}

function validSettings(value:Partial<Settings>):Settings {
  const v=value||{};
  return {
    size:[0,1,2].includes(v.size!)?v.size!:1, a4:v.a4===true, store:v.store===true,price:v.price!==false,
    gap:[0,1,2,3,4,5].includes(v.gap!)?v.gap!:0,
    rollPrinter:typeof v.rollPrinter==="string"?v.rollPrinter:"",
    sheetPrinter:typeof v.sheetPrinter==="string"?v.sheetPrinter:"",
  };
}

// Preview and print use the same vector artwork. Text and bars are never raster screenshots.
function Artwork({item,layout,options,shop}:{item:Sticker;layout:Layout;options:Settings;shop:string}){
  const {p,bars}=item;
  const w=layout.width*10,h=layout.height*10;
  const top=options.store?92:62;
  const end=h-(options.price?106:65);
  const text=(value:string,y:number,size:number,bold=false)=>{
    const length=Array.from(value).length;
    return <text x={w/2} y={y} textAnchor="middle" fontSize={size} fontWeight={bold?770:560}
      textLength={length*size*.61>w-40?w-40:undefined} lengthAdjust="spacingAndGlyphs">{value}</text>;
  };
  return <svg className="nl-art" viewBox={"0 0 "+w+" "+h} xmlns="http://www.w3.org/2000/svg" role="img"
    aria-label={p.name+" "+p.code} fill="black" direction="rtl">
    <rect width={w} height={h} fill="white"/>
    {options.store&&text(shop,34,23)}
    {text(p.name,options.store?73:44,30,true)}
    <svg x={12} y={top} width={w-24} height={end-top} viewBox={"0 0 "+bars.modules+" 1"} preserveAspectRatio="none">
      <path d={bars.path} fill="#000" stroke="none" shapeRendering="crispEdges"/>
    </svg>
    <text x={w/2} y={end+33} textAnchor="middle" fontFamily="Consolas, monospace" direction="ltr"
      fontSize={Math.min(27,(w-40)/(p.code.length*.64))}>{p.code}</text>
    {options.price&&text(money(p.price)+(p.unit==="weight"?" / كجم":""),h-24,33,true)}
  </svg>;
}

function PrintSheets({items,layout,shop,options,offset}:{items:Sticker[];layout:Layout;shop:string;options:Settings;offset:number}){
  const {pageW,pageH,cols,perPage,left,top,width,height,gap}=layout;
  const pages=Math.ceil((items.length+offset)/perPage);
  return createPortal(<div className="nl-sheets">
    <style>{"@page{size:"+pageW+"mm "+pageH+"mm;margin:0}"}</style>
    {Array.from({length:pages},(_,page)=><div key={page} className="nl-sheet"
      style={{height:(pageH-.5)+"mm",width:pageW+"mm"}}>
      {Array.from({length:perPage},(_,i)=>{
        const item=items[page*perPage+i-offset];
        if(!item)return null;
        return <div key={i} style={{position:"absolute",width:width+"mm",height:height+"mm",
          left:(left+(i%cols)*(width+gap))+"mm",top:(top+Math.floor(i/cols)*(height+gap))+"mm"}}>
          <Artwork {...{item,layout,shop,options}}/>
        </div>;
      })}
    </div>)}
  </div>,document.body);
}

function digits(s:string){
  return s.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632));
}

export default function Labels({db,source,save,close}:Props){
  const invoice=source.invoice;
  const defaultsById=useMemo(()=>invoice?invoiceLabels(invoice):new Map<number,number>(),[invoice]);
  const products=useMemo(()=>db.products.filter(p=>!p.hidden&&(!invoice||defaultsById.has(p.id))),[db.products,invoice,defaultsById]);
  const codeFrequency=useMemo(()=>codeCounts(db.products),[db.products]);
  const [counts,setCounts]=useState<Counts>(()=>Object.fromEntries(products
    .filter(p=>invoice||p.id===source.productId).map(p=>[p.id,String(defaultsById.get(p.id)||1)])));
  const [q,search]=useState(""),[filter,tab]=useState<"all"|"empty"|"chosen">("all");
  const [preview,focus]=useState(source.productId??products[0]?.id);
  const [limit,expand]=useState(35);
  const [options,setOptions]=useState(defaults),[printers,setPrinters]=useState<string[]>([]);
  const [skip,setSkip]=useState(0),[part,setPart]=useState(0);
  const [working,setWorking]=useState(false),[ready,setReady]=useState(false);
  const [error,fail]=useState(""),[message,tell]=useState("");
  const [confirming,confirmCodes]=useState<number[]|null>(null);
  const [finishDialog,setFinishDialog]=useState<(()=>void)|null>(null);
  const [job,setJob]=useState<Sticker[]|null>(null);
  const input=useRef<HTMLInputElement>(null),locked=useRef(false);
  const {a4,size,gap}=options;
  const [width,height]=labelSizes[size];
  const layout=pageLayout(width,height,a4,a4?gap:0);
  const printer=a4?options.sheetPrinter:options.rollPrinter;
  const selected=useMemo(()=>products.filter(p=>counts[p.id]!=null),[products,counts]);
  const term=q.trim().toLowerCase();
  const matches=useMemo(()=>products.filter(p=>(filter==="all"||(filter==="empty"?!String(p.code??"").trim():counts[p.id]!=null))
    &&(!term||p.name.toLowerCase().includes(term)||String(p.code??"").toLowerCase().includes(term))),[products,filter,term,counts]);
  const missing=(selected.length?selected:matches).filter(p=>!String(p.code??"").trim());
  const candidates=selected.length?selected:matches;
  const current=candidates.find(p=>p.id===preview)??candidates[0];
  const bars=useMemo(()=>current?.code?encode(current.code):null,[current?.code]);
  const offset=a4?Math.min(skip,layout.perPage-1):0;
  const qtyError=selected.some(p=>!/^[0-9]{1,6}$/.test(counts[p.id])||Number(counts[p.id])<1);
  const total=qtyError?0:selected.reduce((n,p)=>n+Number(counts[p.id]),0);
  const pages=total?Math.ceil((total+offset)/layout.perPage):0;
  const batchPages=Math.floor(500/layout.perPage);
  const parts=Math.ceil(pages/batchPages);
  const batch=Math.min(part,Math.max(0,parts-1));
  const blocked=working||!!job||!!confirming;
  const pageStart=batch*batchPages;
  const begin=Math.max(0,pageStart*layout.perPage-offset);
  const end=Math.min(total,(pageStart+batchPages)*layout.perPage-offset);

  useEffect(()=>{
    let live=true;
    (async()=>{
      try{
        if(desktop){
          const [prefs,devices]=await Promise.all([api().label_settings(),api().list_printers()]);
          if(!live)return;
          setOptions(validSettings(prefs));
          setPrinters(devices.printers||[]);
        }else setOptions(validSettings(JSON.parse(localStorage.getItem("nivo-labels")||"{}")));
      }catch{if(live)fail("تعذّر تحميل إعدادات الطباعة")}
      finally{if(live)setReady(true)}
    })();
    return ()=>{live=false};
  },[]);
  useEffect(()=>()=>{document.body.classList.remove("nl-printing")},[]);
  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==="Escape"&&!locked.current){
        if(confirming)confirmCodes(null);else close();
      }
    };
    window.addEventListener("keydown",onKey);
    return ()=>window.removeEventListener("keydown",onKey);
  },[close,confirming]);

  function reset(){fail("");tell("");setPart(0)}
  function configure(next:Partial<Settings>){reset();setOptions({...options,...next})}
  function quantity(p:Product,value?:string){
    reset();focus(p.id);
    const copy={...counts};
    if(value===undefined)delete copy[p.id];else copy[p.id]=value;
    setCounts(copy);
  }
  function toggle(p:Product){quantity(p,counts[p.id]==null?String(defaultsById.get(p.id)||1):undefined)}
  useReader("labels",!blocked,code=>{
    const p=products.find(item=>item.code===code);
    if(!p){fail("الباركود خارج القائمة");return false}
    if(counts[p.id]==null)toggle(p);
    search(code);tab("all");focus(p.id);return true;
  });

  async function generate(ids:number[]){
    if(locked.current)return;
    locked.current=true;setWorking(true);reset();
    try{
      const next=fillMissing(db,new Set(ids));
      if(!next){fail(prefixError);return}
      if(!await save(next)){fail("تعذّر حفظ الباركود. لم يتم إرسال أي ملصقات.");return}
      if(!selected.length)setCounts(Object.fromEntries(ids.map(id=>[id,String(defaultsById.get(id)||1)])));
      search("");tab("chosen");focus(ids[0]);
      tell("تم حفظ الباركود لعدد "+ids.length+" من الأصناف");
    }catch{fail("تعذّر حفظ الباركود. راجع قائمة المنتجات")}
    finally{confirmCodes(null);setWorking(false);locked.current=false}
  }
  function checkProduct(p:Product,encoded:Bars|null){
    if(!String(p.code??"").trim())return "الصنف بدون باركود";
    if(typeof p.code!=="string")return "راجع الباركود واحفظ المنتج قبل الطباعة";
    if(codeFrequency.get(p.code)!==1)return "الباركود مكرر. راجع المنتج أولاً";
    if(!encoded)return "الكود غير مدعوم. استخدم أرقاماً أو أحرفاً إنجليزية من دون مسافات";
    if((layout.width-2.4)/encoded.modules<.25)return "الباركود طويل لهذا المقاس. اختر ملصقاً أعرض أو كوداً أقصر";
    return "";
  }
  async function print(){
    if(locked.current||blocked||!total||!ready)return;
    fail("");tell("");
    const items:Sticker[]=[];
    let cursor=0;
    for(const p of selected){
      const qty=Number(counts[p.id]);
      if(cursor>=end)break;
      if(cursor+qty>begin){
        const encoded=encode(p.code);
        const reason=checkProduct(p,encoded);
        if(reason||!encoded){focus(p.id);fail(p.name+" • "+reason);return}
        for(let i=Math.max(cursor,begin);i<Math.min(cursor+qty,end);i++)items.push({p,bars:encoded});
      }
      cursor+=qty;
    }
    locked.current=true;setWorking(true);
    try{
      if(desktop){
        if(!await api().save_label_settings(options))throw Error("تعذّر حفظ إعدادات الطابعة");
      }else localStorage.setItem("nivo-labels",JSON.stringify(options));
      flushSync(()=>setJob(items));
      document.body.classList.add("nl-printing");
      await document.fonts.ready;
      // Background WebView2 windows may suspend animation frames indefinitely.
      if(!document.querySelector(".nl-sheet"))throw Error("لم تجهز صفحات الطباعة");
      if(desktop&&printer){
        const res=await api().print_labels(printer,layout.pageW,layout.pageH);
        if(!res?.ok)throw Error(res?.error||"راجع طابور الطابعة قبل إعادة المحاولة");
        tell("تم إرسال "+items.length+" ملصق إلى "+printer);
      }else{
        // Keep the print DOM alive if WebView2 returns before its dialog closes.
        await new Promise<void>((resolve,reject)=>{
          function done(){
            window.removeEventListener("afterprint",done);
            setFinishDialog(null);
            resolve();
          }
          window.addEventListener("afterprint",done);
          setFinishDialog(()=>done);
          try{window.print()}catch(error){reject(error);done()}
        });
      }
    }catch(e){fail(e instanceof Error?e.message:"تعذّرت الطباعة. راجع الطابور")}
    finally{document.body.classList.remove("nl-printing");setJob(null);setWorking(false);locked.current=false}
  }

  const previewIssue=current?checkProduct(current,bars):"";
  const hasAll=matches.length>0&&matches.every(p=>counts[p.id]!=null);
  const unavailable=defaultsById.size-products.length;
  return createPortal(<div className="overlay nl-overlay" data-scan="labels">
    <section className="dialog nl-dialog" role="dialog" aria-modal="true" aria-label="ملصقات الباركود" dir="rtl">
      <div className="heading">
        <h2><Barcode size={22}/>ملصقات الباركود{invoice&&<small>فاتورة {invoice.invoiceNo}</small>}</h2>
        <button aria-label="إغلاق الملصقات" disabled={working} onClick={close}><X/></button>
      </div>
      <div className="nl-main" inert={blocked}>
        <div className="nl-select">
          <div className="nl-search">
            <Search size={18}/><input ref={input} placeholder="اسم الصنف أو الباركود" value={q}
              onChange={e=>{search(e.target.value);expand(35)}}/>
            {q&&<button aria-label="مسح البحث" onClick={()=>search("")}><X size={16}/></button>}
            <TouchKeyboardButton targetRef={input}/>
          </div>
          <div className="nl-filter">
            {(["all","empty","chosen"] as const).map((key,i)=><button key={key} aria-pressed={key===filter}
              onClick={()=>{tab(key);expand(35)}}>{["الكل","بدون باركود","المحدد"][i]}{key==="chosen"?" ("+selected.length+")":""}</button>)}
          </div>
          <div className="nl-toolbar">
            <button disabled={!matches.length} onClick={()=>{
              reset();const next={...counts};
              for(const p of matches)if(hasAll)delete next[p.id];else next[p.id]??=String(defaultsById.get(p.id)||1);
              setCounts(next);
            }}>{hasAll?"إلغاء تحديد النتائج":"تحديد النتائج"} ({matches.length})</button>
            {!!missing.length&&<button className="nl-make" onClick={()=>{fail("");tell("");confirmCodes(missing.map(p=>p.id))}}>
              <Barcode size={17}/>{selected.length?"توليد للناقص":"توليد للناقص بالنتائج"} ({missing.length})</button>}
          </div>
          {unavailable>0&&<small>تم استبعاد {unavailable} صنف محذوف أو مخفي من الفاتورة.</small>}
          <div className="nl-list">
            {matches.slice(0,limit).map(p=>{
              const n=counts[p.id];
              return <div key={p.id} className={"nl-row"+(n!=null?" chosen":"")+(p.id===current?.id?" current":"")}>
                <button className="nl-pick" aria-pressed={n!=null} onClick={()=>toggle(p)}>
                  <i>{n!=null&&<Check size={16}/>}</i>
                  <span>{p.name}<small>{String(p.code??"").trim()?<bdi dir="ltr">{p.code}</bdi>:"بدون باركود"} · {money(p.price)}{p.unit==="weight"?" / كجم":""}</small></span>
                </button>
                {n!=null&&<div className="nl-count">
                  <button aria-label="إنقاص" disabled={Number(n)<=1} onClick={()=>quantity(p,String(Number(n)-1))}><Minus size={15}/></button>
                  <input aria-label={"عدد ملصقات "+p.name} dir="ltr" type="number" min="1" max="999999" step="1" inputMode="numeric" value={n} onFocus={e=>{focus(p.id);e.target.select()}}
                    onChange={e=>quantity(p,digits(e.target.value))}/>
                  <button aria-label="زيادة" disabled={Number(n)>=999999} onClick={()=>quantity(p,String(Number(n)+1))}><Plus size={15}/></button>
                </div>}
              </div>;
            })}
            {!matches.length&&<p>لا توجد أصناف في هذه القائمة</p>}
            {limit<matches.length&&<button className="secondary" onClick={()=>expand(limit+35)}>عرض المزيد</button>}
          </div>
        </div>
        <div className="nl-options">
          <div className="nl-preview">
            {current&&bars&&!previewIssue?<div style={{width:layout.width*4.6}}><Artwork item={{p:current,bars}} shop={db.name} layout={layout} options={options}/></div>:
              <span><Barcode size={28}/>{previewIssue||"اختر صنفاً للمعاينة"}</span>}
          </div>
          <div className="nl-fields">
            <label>الورق<select value={a4?"a4":"roll"} onChange={e=>{configure({a4:e.target.value==="a4"});setSkip(0)}}>
              <option value="roll">رول حراري</option><option value="a4">ورقة A4</option>
            </select></label>
            <label>المقاس بالملم<select dir="ltr" value={size} onChange={e=>{configure({size:Number(e.target.value)});setSkip(0)}}>
              {labelSizes.map(([w,h],i)=><option key={w} value={i}>{w} × {h}</option>)}
            </select></label>
          </div>
          {a4&&<div className="nl-fields">
            <label>الفاصل بالملم<select value={gap} onChange={e=>{configure({gap:Number(e.target.value)});setSkip(0)}}>
              {[0,1,2,3,4,5].map(i=><option key={i}>{i}</option>)}
            </select></label>
            <label>بداية أول ورقة<select value={offset} onChange={e=>{reset();setSkip(Number(e.target.value))}}>
              {Array.from({length:layout.perPage},(_,i)=><option key={i} value={i}>الخانة {i+1}</option>)}
            </select></label>
          </div>}
          <div className="nl-checks">
            <label><input type="checkbox" checked={options.price} onChange={e=>configure({price:e.target.checked})}/>سعر البيع</label>
            <label><input type="checkbox" checked={options.store} onChange={e=>configure({store:e.target.checked})}/>اسم المحل</label>
          </div>
          {desktop&&<label>طابعة الملصقات<select value={printer} onChange={e=>configure(a4?{sheetPrinter:e.target.value}:{rollPrinter:e.target.value})}>
            <option value="">اختيار عبر نافذة الطباعة</option>
            {printer&&!printers.includes(printer)&&<option value={printer} disabled>{printer} • غير متاحة</option>}
            {printers.map(name=><option key={name} value={name}>{name}</option>)}
          </select></label>}
          <small>{a4?layout.cols+" أعمدة × "+layout.rows+" صفوف، من أعلى اليسار. ":""}اضبط الورق بنفس المقاس والطباعة على 100٪ دون هوامش.</small>
        </div>
      </div>
      {confirming?<div className="nl-confirm" role="alertdialog" aria-label="تأكيد توليد الباركود">
        <strong>حفظ باركود داخلي لـ {confirming.length} صنف بدون باركود؟</strong>
        <button className="secondary" disabled={working} onClick={()=>confirmCodes(null)}>رجوع</button>
        <button className="primary" disabled={working} onClick={()=>generate(confirming)}>توليد وحفظ</button>
      </div>:<>
        {(error||message||qtyError)&&<div className={error||qtyError?"nl-error":"nl-success"} role="status">
          {error||(qtyError?"أدخل عدداً صحيحاً من 1 إلى 999999 لكل صنف":message)}
        </div>}
        <div className="nl-footer">
          <div><strong>{total.toLocaleString("en-US")} ملصق</strong><small>{selected.length} صنف{a4?" · "+pages+" ورقة":""}</small></div>
          {parts>1&&<div className="nl-batch"><button disabled={!batch||working} onClick={()=>{setPart(batch-1);tell("")}}>السابق</button>
            دفعة {batch+1} من {parts}<button disabled={batch+1>=parts||working} onClick={()=>{setPart(batch+1);tell("")}}>التالي</button></div>}
          {finishDialog?<button className="secondary" onClick={finishDialog}>انتهيت من نافذة الطباعة</button>:
          <button className="primary nl-print" disabled={!total||!!missing.length||!ready||working} onClick={print}>
            <Printer size={19}/>{working?"جارٍ التجهيز…":parts>1?"طباعة "+(end-begin)+" ملصق":"طباعة الملصقات"}</button>}
        </div>
      </>}
      {job&&<PrintSheets items={job} layout={layout} shop={db.name} options={options} offset={batch?0:offset}/>}
    </section>
  </div>,document.body);
}
