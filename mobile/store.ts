import {registerPlugin} from "@capacitor/core";

export type Item = {id:number; name:string; code:string; box:number; weight:boolean; stamp:string; done:boolean; stock?:number};
type Link = {host:string; port:number; pin:string; token:string; name:string; category?:number|null};
export type Session = {link:Link; session:string; title:string; blind:boolean; items:Item[]};
export type Entry = {productId:number; requestId:string; stamp:string; qty:number; name:string; error?:string};
export type State = {session?:Session; queue:Entry[]; sent:number};
type Result = Session & {ok?:boolean; auth?:string; name:string; category?:number|null; expired?:boolean; error?:string; retry?:boolean};
const plugin = registerPlugin<{
  scan(options:{pair:boolean}):Promise<{code:string}>;
  send(options:Link & {route:string;body:object}):Promise<Result>;
}>("Stock");

export async function capture(pair=false) {
  return (await plugin.scan({pair})).code?.trim() || "";
}
export function request(link:Link,route:string,body:object={}) {
  return plugin.send({...link,route,body});
}
export async function pairDevice(raw:string, pending?:Session) {
  let qr;
  try { qr=JSON.parse(raw); } catch { throw Error("امسح رمز الجرد من شاشة NIVO"); }
  if (qr?.v!==1 || typeof qr.host!=="string" || !Number.isInteger(qr.port)
      || typeof qr.pin!=="string" || typeof qr.token!=="string") throw Error("رمز غير صالح");
  const link:Link={host:qr.host,port:qr.port,pin:qr.pin,token:qr.token,name:""};
  // Keep a random ID across restarts and local session clears, without a hardware ID.
  const key="nivo.stock.installation";
  let installation=localStorage.getItem(key);
  if(!installation){
    installation=randomId();
    localStorage.setItem(key,installation);
  }
  const resume=pending?[pending.session,pending.link.name,pending.link.category??null]:undefined;
  const reply=await request(link,"pair",{installation,resume});
  if (!reply.ok || !reply.auth) throw Error(reply.error || "تعذّر الربط");
  const paired={...link,token:reply.auth,name:reply.name,category:reply.category};
  // Older desktops return only the authorization, then require a separate catalog request.
  const info=Array.isArray(reply.items)?reply:await request(paired,"sync");
  if(!info.ok||!Array.isArray(info.items))throw Error(info.error||"تعذّر تحميل الجلسة");
  return {link:paired,info};
}

const db=new Promise<IDBDatabase>((resolve,reject)=>{
  const open=indexedDB.open("nivo-stock",1);
  open.onupgradeneeded=()=>open.result.createObjectStore("count");
  open.onsuccess=()=>resolve(open.result);
  open.onerror=()=>reject(open.error);
});
// Keep the catalog separate so adding a count does not rewrite thousands of products.
// Metadata, acknowledgements and pending rows are committed atomically.
export async function read():Promise<State>{
  const database=await db;
  return new Promise((resolve,reject)=>{
    const tx=database.transaction("count");
    const store=tx.objectStore("count");
    const req=store.get("state");
    const catalog=store.get("catalog");
    const pending=store.getAll(IDBKeyRange.bound("row:","row;"));
    const done=store.getAllKeys(IDBKeyRange.bound("done:","done;"));
    tx.oncomplete=()=>{
      const state:State=req.result||{queue:[],sent:0};
      if(state.session && catalog.result){
        const ids=new Set(done.result.map(key=>Number(String(key).slice(5))));
        state.session.items=catalog.result.map((i:Item)=>ids.has(i.id)?{...i,done:true}:i);
      }
      if(pending.result.length)state.queue=pending.result;
      resolve(state);
    };
    tx.onabort=()=>reject(Error("تعذّرت قراءة بيانات الجرد"));
  });
}
export async function write(state:State,prev:State){
  const database=await db;
  await new Promise<void>((resolve,reject)=>{
    const tx=database.transaction("count","readwrite");
    const store=tx.objectStore("count");
    const {items,...meta}=state.session||{};
    if(!state.session)store.clear();
    else {
      store.put({session:meta,sent:state.sent,queue:[]},"state");
      if(state.sent>prev.sent && state.session.link===prev.session?.link){
        for(const row of prev.queue)
          if(!state.queue.includes(row))store.put(true,"done:"+row.productId);
      }else if(items!==prev.session?.items){
        store.put(items,"catalog");
        store.delete(IDBKeyRange.bound("done:","done;"));
      }
      if(state.queue!==prev.queue){
        const after=new Set(state.queue.map(e=>e.requestId));
        const before=new Set(prev.queue);
        for(const row of prev.queue)if(!after.has(row.requestId))store.delete("row:"+row.requestId);
        for(const row of state.queue)if(!before.has(row))store.put(row,"row:"+row.requestId);
      }
    }
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(Error("تعذّر الحفظ على الهاتف. راجع المساحة المتاحة"));
  });
}
export function randomId(){
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,"0")).join("");
}
