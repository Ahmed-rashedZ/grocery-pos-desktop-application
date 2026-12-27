"""Run after npm run build. Uses a disposable Chromium profile; no real store or printer."""
from pathlib import Path
import os
import subprocess
import tempfile

html = Path("dist/index.html").read_text(encoding="utf8")
script = """
<script>
const p={id:1,name:"حليب",code:"6281234567890",cat:1,price:5,cost:3,stock:1500,pic:"",quick:true}
localStorage.setItem("nivo-store", JSON.stringify({
 shifts:[{id:1,openedAt:new Date().toISOString(),user:"أدمن",openingCash:50,status:"open"}],
 products:[p,{...p,id:2,name:"تمر",code:"00123456",stock:1},{...p,id:3,name:"تفاح",code:"12345",unit:"weight"},{...p,id:4,name:"ماء",code:"8123456700",boxSize:12,boxPrice:48}],
 scaleConfig:{enabled:true,prefix:"20",codeLength:5,weightStart:8,weightLength:5,divisor:1000}
}))
const pause=(n=100)=>new Promise(r=>setTimeout(r,n))
const key=(k,t=document.body)=>t.dispatchEvent(new KeyboardEvent("keydown",{key:k,bubbles:true,cancelable:true}))
const qty=()=>Array.from(document.querySelectorAll(".qty-val"),x=>x.innerText)
function type(t,v){
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(t,v)
 t.dispatchEvent(new Event("input",{bubbles:true}))
}
async function scan(code,target=document.body,suffix="Enter",ms=8){
 for(const k of code){
  if(key(k,target) && target instanceof HTMLInputElement)type(target,target.value+k)
  if(ms) await pause(ms)
 }
 const consumed=!key(suffix,target)
 await pause(10)
 return consumed
}
function check(ok,why){if(!ok)throw Error(why+" "+JSON.stringify(qty()))}
async function click(word){
 const b=Array.from(document.querySelectorAll("button")).find(b=>b.innerText.includes(word))
 check(b&&!b.disabled,word)
 b.click()
 await pause()
}
window.addEventListener("load",async()=>{
try{
 await pause()
 const input=document.querySelector('input[placeholder^="ابحث عن منتج"]')
 for(let i=1;i<=1000;i++){
   if(i===951) input.focus()
   await scan(p.code,i>950?input:document.body,i%2?"Enter":"Tab")
   check(Number(qty()[0])===i,"scan "+i)
 }
 input.blur()
 await scan("9999999999999")
 check(qty().join()==="1000","unknown")
 await scan("00123456")
 await scan("00123456")
 await scan("2012345007500")
 check(qty().join()==="1000,1,0.750","stock or scale")
 await click("إتمام البيع")
 const cash=document.activeElement
 check(cash.type==="number","cash")
 type(cash,"5100")
 await pause()
 check(await scan(p.code,cash),"cash Enter blocked")
 check(cash.value==="5100","cash restored "+cash.value)
 key("F8",cash)
 check(await scan("00123456",cash,"Tab"),"prefix")
 check(cash.value==="5100","prefix restored")
 type(cash,p.code)
 await pause()
 cash.form.requestSubmit()
 await pause()
 check(!JSON.parse(localStorage.getItem("nivo-store")).sales?.length,"cash guard")
 type(cash,"5100")
 await pause()
 cash.form.requestSubmit()
 await pause()
 const sale=JSON.parse(localStorage.getItem("nivo-store")).sales[0]
 check(sale.paid===5100 && sale.total===5008.75,"payment")
 await click("إغلاق")
 await scan("8123456700")
 const compact = document.querySelector(".quantity-launch")
 if (compact?.offsetWidth) { compact.click(); await pause() }
 await click("صندوق ×12")
 document.querySelector(".pad-plus").click()
 await pause()
 check(qty()[0]==="13" && document.querySelector(".line-controls").innerText.includes("53.00"),"box and loose piece")
 if (compact?.offsetWidth) { document.querySelector(".pad-close").click(); await pause() }
 await click("ترجيع")
 await scan(p.code,document.activeElement)
 check(document.querySelector(".overlay").innerText.includes("تأكيد الترجيع"),"returns")
 document.querySelector(".overlay .heading button").click()
 await pause()
 await click("تصكير الوردية")
 await click("تسجيل مصروف نقدي")
 const saveExpense=document.querySelector(".shift-expense-form button").getBoundingClientRect()
 check(saveExpense.height>=44 && saveExpense.top>=0 && saveExpense.bottom<=innerHeight,"expense button "+saveExpense.bottom+"/"+innerHeight)
 document.querySelector(".overlay .heading button").click()
 await pause()
 await click("المشتريات")
 await click("فاتورة شراء جديدة")
 type(document.querySelector("input[list=suppliers-list]"),"test")
 await pause()
 await click("التالي: بنود")
 await pause()
 await scan(p.code, document.activeElement)
 const cost=document.querySelector(".pv2-col-num input")
 check(cost && cost.value==="3","purchase cost")
 cost.focus()
 await scan(p.code,cost)
 check(cost.value==="3" && document.querySelector(".pv2-stepper-line input").value==="2","purchase re-scan on price")
 const count=document.querySelector(".pv2-stepper-line input")
 count.focus()
 await scan("9876543234567",count)
 check(count.value==="2","unknown on quantity")
 document.querySelector(".purchase-close-x").click()
 await pause()
 await click("صحة المحل")
 await scan(p.code)
 check(document.querySelector(".health form select").value==="1","waste")
 await click("المخزون")
 await scan(p.code)
 check(document.querySelector('input[placeholder="اسم المنتج أو الباركود"]').value===p.code,"inventory")
 await click("المنتجات")
 await click("إضافة منتج (قطعة)")
 await scan("9876543210987")
 check(document.querySelector(".barcode-input-wrap input").value==="9876543210987","product")
 document.body.innerText="SCANNER_PASS"
}catch(e){document.body.innerText="SCANNER_FAIL "+e+" "+document.body.innerText.slice(-240)}
})
</script>
"""
browser = next(p for root in ("ProgramFiles", "ProgramFiles(x86)") for exe in (
    "Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"
) if (p := Path(os.environ.get(root, ".")) / exe).is_file())
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
    page = Path(tmp) / "test.html"
    page.write_text(html.replace("</body>", script+"</body>"), encoding="utf8")
    result = subprocess.run([str(browser), "--headless","--window-size=1000,700", "--disable-gpu", "--mute-audio",
        "--disable-background-networking", "--no-first-run", "--user-data-dir="+tmp+"/profile",
        "--virtual-time-budget=135000", "--dump-dom", page.as_uri()],
        capture_output=True, timeout=150, check=True)
    body = result.stdout.decode("utf8").split("<body>")[-1]
    if not body.startswith("SCANNER_PASS"):
        raise RuntimeError(body[:450])
    print("1000 scans, stock, scale, cash safety, checkout, box pricing, shift expense visibility, returns, purchases, quantity, price, inventory, waste and product entry passed")

    # Simulate WebView2 exposing its API object before attaching StoreAPI methods.
    delayed = """
    <script>
      window.__NIVO_DESKTOP__ = true
      window.pywebview = {api:{}}
      window.addEventListener("load", () => setTimeout(() => {
        window.pywebview.api.configured = async () => true
        window.pywebview.api.list_login_accounts = async () => [{type:"admin",id:"admin",name:"NIVO"}]
        window.dispatchEvent(new CustomEvent("pywebviewready"))
        setTimeout(() => {
          document.body.innerText = document.querySelector("input[name=pin]") ? "BRIDGE_PASS" : "BRIDGE_FAIL"
        }, 500)
      }, 1500))
    </script>
    """
    page.write_text(html.replace("<head>", "<head>" + delayed, 1), encoding="utf8")
    result = subprocess.run([str(browser), "--headless", "--disable-gpu", "--mute-audio",
        "--disable-background-networking", "--no-first-run", "--user-data-dir="+tmp+"/bridge",
        "--virtual-time-budget=3500", "--dump-dom", page.as_uri()],
        capture_output=True, timeout=60, check=True)
    if not result.stdout.decode("utf8").split("<body>")[-1].startswith("BRIDGE_PASS"):
        raise RuntimeError("Login did not initialize after delayed pywebviewready")
    print("Delayed desktop bridge initialization passed")
