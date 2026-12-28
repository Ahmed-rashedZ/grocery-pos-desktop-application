import JsBarcode from "jsbarcode";
import type {Product, PurchaseInvoice, Store} from "../data";
import {getScaleConfig} from "./weight";

export const labelSizes = [[40,30],[50,30],[60,40]] as const;
export type LabelSource = {productId?:number; invoice?:PurchaseInvoice};

// Internal numeric Code 128. Reserve hidden products and scale prefixes even when the scale is off.
export function codeAllocator(db:Store) {
  const used = new Set(db.products.map(p=>String(p.code??"").trim()).filter(Boolean));
  const reserved = ["20","21",...getScaleConfig(db).prefix.split(/[,،;\s]+/).filter(p=>/^\d+$/.test(p))];
  const heads = Array.from({length:90},(_,i)=>String(99-i))
    .filter(head=>!reserved.some(p=>head.startsWith(p)));
  return () => {
    if(!heads.length) return "";
    const seed=crypto.getRandomValues(new Uint32Array(1))[0];
    for(let n=0;n<256;n++){
      const head=heads[(seed+n)%heads.length];
      const code=head+String((seed+n*15485863)%100000000).padStart(8,"0");
      if(used.has(code)||reserved.some(p=>code.startsWith(p)))continue;
      used.add(code);
      return code;
    }
    return "";
  };
}

export function fillMissing(db:Store, targets:Set<number>):Store | null {
  const allocate=codeAllocator(db);
  let count=0;
  const products=db.products.map(p=>{
    if(p.hidden||String(p.code??"").trim()||!targets.has(p.id))return p;
    const code=allocate();
    if(!code)return p;
    count++;
    return {...p,code};
  });
  return count===targets.size && count>0 ? {...db,products} : null;
}

// Invoices store boxes as total units. A kg quantity is not a count of packages.
export function invoiceLabels(invoice:PurchaseInvoice) {
  const counts=new Map<number,number>();
  for(const row of invoice.items){
    const qty=row.unit==="weight"||row.mode==="weight" ? 1 : row.totalUnits;
    counts.set(row.productId,(counts.get(row.productId)??0)+(Number.isSafeInteger(qty)&&qty>0?qty:1));
  }
  return counts;
}

export function codeCounts(products:Product[]) {
  const counts=new Map<string,number>();
  for(const p of products){
    if(!p.hidden && p.code)counts.set(p.code,(counts.get(p.code)||0)+1);
  }
  return counts;
}

export type Bars={path:string; modules:number};
export function encode(code:string): Bars | null {
  if(!/^[\x21-\x7e]{1,48}$/.test(code))return null;
  const target:{encodings?:{data:string}[]}={};
  try { JsBarcode(target,code,{format:"CODE128",displayValue:false}); }
  catch {return null}
  const data=target.encodings?.map(e=>e.data).join("");
  if(!data||!/^[01]+$/.test(data))return null;
  // Black vector bars with a ten-module quiet zone at each end.
  let path="";
  for(const run of data.matchAll(/1+/g)){
    const length=run[0].length;
    path+="M"+(run.index!+10)+" 0h"+length+"v1h-"+length+"z";
  }
  return {path,modules:data.length+20};
}

export function pageLayout(width:number,height:number,a4:boolean,gap:number) {
  const pageW=a4?210:width, pageH=a4?297:height;
  const cols=a4?Math.floor((pageW-10+gap)/(width+gap)):1;
  const rows=a4?Math.floor((pageH-10+gap)/(height+gap)):1;
  const left=(pageW-cols*width-(cols-1)*gap)/2;
  const top=(pageH-rows*height-(rows-1)*gap)/2;
  return {width,height,gap,cols,rows,left,top,pageW,pageH,perPage:cols*rows};
}
