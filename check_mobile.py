"""Run after building mobile. Browser tests stub only camera/Capacitor transport, using a disposable profile."""
import os
import subprocess
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP = Path("mobile/dist")
BRIDGE = """
window.androidBridge={}
const sample={id:1,name:"ماء",stamp:"id1",code:"00123",box:12,done:false}
const other={id:2,name:"تفاح",stamp:"id2",code:"00888",weight:true,done:false}
let fail=true
window.Capacitor={
 PluginHeaders:[{name:"Stock",methods:[{name:"send",rtype:"promise"},{name:"scan",rtype:"promise"}]}],
 nativePromise: async (_,method,args)=>{
  if(method==="scan")return {code:args.pair?JSON.stringify({v:1,host:"192.168.0.6",port:4567,pin:"test",token:"demo"}):"00123"}
  if(args.route==="pair"){
    const id=args.body.installation
    if(!/^[a-f0-9]{32}$/.test(id))throw Error("missing installation ID")
    if(sessionStorage.phone && id!==sessionStorage.phone)throw Error("phone changed after restart")
    sessionStorage.phone=id
    sessionStorage.paired=String(Number(sessionStorage.paired||0)+1)
    return {ok:true,auth:"phone",name:"سالم",category:null}
  }
  if(args.route==="sync"&&sessionStorage.queued==="sent")throw Error("OFFLINE")
  if(args.route==="sync")return {ok:true,title:"جرد المحل",session:"1/qa",blind:true,items:[sample,other,...Array.from({length:5998},(_,i)=>({...sample,done:false,id:i+3,name:"منتج "+i,code:"B"+i}))]}
  if(args.route==="count"){
    if(fail)throw Error("OFFLINE")
    if(args.body.productId===1){
      if(args.body.qty!==27)throw Error("incorrect box count")
      sample.done=true
      return {ok:true}
    }
    if(args.body.qty!==0.725)throw Error("incorrect weight")
    return {conflict:true,error:"تعارض"}
  }
  return {ok:true,session:"1/qa"}
 }
}
const sleep=(n=200)=>new Promise(r=>setTimeout(r,n))
const $=s=>document.querySelector(s)
const check=(v,msg)=>{if(!v)throw Error(msg)}
async function until(fn,label){
 for(let i=0;i<150;i++){
  if(fn())return;
  await sleep(60);
 }
 throw Error("Timeout "+label)
}
async function click(s){await until(()=>$(s)&&!$(s).disabled,s);$(s).click();await sleep()}
function type(el,v){
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,v)
 el.dispatchEvent(new Event("input",{bubbles:true}))
}
window.addEventListener("load",async()=>{
 try{
  if(sessionStorage.queued)await until(()=>$(".summary")&& !$(".top button").disabled,"load persisted session")
  if(!sessionStorage.queued){
   await click(".welcome button")
   await until(()=>$(".identity"),"initial sync")
   check($(".identity").innerText.includes("سالم"),"pair")
   check($(".heading").innerText.includes("6000"),"large catalog")
   await click("section .primary")
   type($(".fields input"),"٢")
   type($(".fields label:last-child input"),"٣")
   await sleep()
   check($(".total b").innerText.includes("27"),"boxes")
   await click("article .primary")
   await until(()=>$(".alert"),"offline")
   check($(".alert").innerText.includes("OFFLINE"),"queued")
   sessionStorage.queued="yes"
   location.reload()
   return
  }
  if(sessionStorage.queued==="sent"){
   check($(".summary span:first-child b").innerText==="1","persist sent")
   check($(".summary span:nth-child(2) b").innerText==="0","queue drained")
   check($(".heading").innerText.includes("5998"),"persist acknowledged item")
   await fetch("/result",{method:"POST",body:"MOBILE_PASS"})
   return
  }
  check($(".summary span:nth-child(2) b").innerText==="1","persist after reload")
  fail=false
  await click(".top button")
  await until(()=>!$(".top button").disabled,"reconnect")
  check($(".summary span:first-child b").innerText==="1","reconnect")
  await click(".summary")
  await click("section .secondary")
  await until(()=>$(".summary")&&!$(".top button").disabled,"re-pair")
  check(sessionStorage.paired==="2","installation identity")
  check($(".summary span:first-child b").innerText==="1","retained sent count")
  await click(".item")
  type($(".fields input"),"٠٫٧٢٥")
  await sleep()
  await click("article .primary")
  await until(()=>$(".summary")&&!$(".top button").disabled,"conflict")
  check($(".summary span:last-of-type b").innerText==="1","conflict queue")
  await click(".summary")
  check($("article p").innerText==="تعارض","review")
  check(document.body.scrollWidth<=innerWidth,"width")
  sessionStorage.queued="sent"
  location.reload()
 }catch(e){await fetch("/result",{method:"POST",body:"FAILED "+e+" "+document.body.innerText.slice(-260)})}
})
"""

class Fixture(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path=="/result":
            self.server.result=self.rfile.read(int(self.headers["Content-Length"])).decode()
            self.send_response(200)
            self.end_headers()
            self.server.done.set()

    def do_GET(self):
        if self.path in ("/","/test.js"):
            page = (APP/"index.html").read_text(encoding="utf8").replace("<head>",'<head><script src="/test.js"></script>')
            raw = (page if self.path=="/" else BRIDGE).encode()
            self.send_response(200)
            self.send_header("Content-Type",("text/html" if self.path=="/" else "text/javascript")+"; charset=utf-8")
            self.send_header("Content-Length",str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        else:
            super().do_GET()


if __name__=="__main__":
    browser = next(p for root in ("ProgramFiles","ProgramFiles(x86)") for name in (
        "Google/Chrome/Application/chrome.exe","Microsoft/Edge/Application/msedge.exe"
    ) if (p:=Path(os.environ.get(root,"."))/name).is_file())
    with ThreadingHTTPServer(("127.0.0.1",0),partial(Fixture,directory=str(APP))) as server, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        server.done=threading.Event()
        with subprocess.Popen([str(browser),"--headless","--window-size=405,850","--disable-gpu",
           "--user-data-dir="+tmp,"--no-first-run","--disable-background-networking",
           "http://127.0.0.1:"+str(server.server_port)+"/"],stderr=subprocess.DEVNULL) as process:
            try:
                if not server.done.wait(50): raise RuntimeError("Browser did not report a result")
                if server.result!="MOBILE_PASS":raise RuntimeError(server.result)
                print("Pair, scan, Arabic digits, boxes, offline persistence, retry, re-pair and weight conflict passed")
            finally:
                process.terminate()
                server.shutdown()
