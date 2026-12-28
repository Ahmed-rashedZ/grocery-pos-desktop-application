"""Run after npm run build. Isolated Chromium touch and viewport regression checks."""
import html
import os
import subprocess
import tempfile
from pathlib import Path

checks = r"""
<script>
const sample = {id:1,name:"قهوة",code:"00001234",cat:1,price:37.5,cost:20,stock:500,pic:"",quick:true}
localStorage.setItem("nivo-store", JSON.stringify({
 shifts:[{id:1,openedAt:new Date().toISOString(),user:"أدمن",openingCash:50,status:"open"}],
 products:[sample,{...sample,id:2,name:"ماء",code:"88223344",price:5,cost:3,boxSize:12,boxPrice:48},
   ...Array.from({length:70},(_,i)=>({...sample,id:i+3,name:"منتج تجريبي "+i,code:String(900003+i)}))],
 customers:[{id:1,name:"زبون تجريبي",phone:"12345"}]
}))
const $ = selector => document.querySelector(selector)
const all = selector => Array.from(document.querySelectorAll(selector))
const wait = (ms=70) => new Promise(resolve=>setTimeout(resolve,ms))
const check = (ok,msg) => { if(!ok) throw Error(msg+" at "+innerWidth+"x"+innerHeight) }
const sale = () => JSON.parse(localStorage.getItem("nivo-store")).sales?.[0]
const button = (sel,txt) => all(sel).find(el=>el.innerText.trim()===txt)
const click = async sel => {
 const el = typeof sel==="string" ? $(sel) : sel
 check(el && !el.disabled && el.offsetWidth,"button "+sel)
 el.click()
 await wait()
}
function visible(el){
 const r=el.getBoundingClientRect()
 return r.width>=43.5 && r.height>=43.5 && r.top>=-1 && r.left>=-1 &&
        r.right<=innerWidth+1 && r.bottom<=innerHeight+1 &&
        el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
}
function targets(sel){
 const els=all(sel)
 check(els.length,sel)
 for(const el of els) check(visible(el),sel+" "+el.innerText+" "+JSON.stringify(el.getBoundingClientRect()))
}
async function tap(selector) {
 const el=$(selector)
 el.dispatchEvent(new PointerEvent("pointerdown",{pointerType:"touch",bubbles:true}))
 el.focus()
 el.dispatchEvent(new PointerEvent("pointerup",{pointerType:"touch",bubbles:true}))
 el.click()
 await wait()
}
async function digits(val) {
 for(const key of val) await click(button(".tender-keys button",key))
}
async function resize(w,h) {
 frameElement.width=w
 frameElement.height=h
 await wait(180)
 check(innerWidth===w && innerHeight===h,"viewport")
}
window.addEventListener("load",async()=>{
 const sizes=[]
 try {
  // React may mount after the iframe load event, especially during concurrent builds.
  for(let i=0; i<100 && !$(".products .card")?.offsetWidth; i++) await wait(50)
  check($(".products .card")?.offsetWidth,"catalogue did not mount")
  await click(".products .card")
  for(const [w,h] of [[1000,700],[1024,768],[1280,1024],[1366,768],[1920,1080],[1093,614],[911,512],[820,614],[683,512],[984,605]]) {
    await resize(w,h)
    const search=Math.floor($(".catalog .search input").getBoundingClientRect().width)
    sizes.push([w,h,search])
    check(search>=85,"search width "+search)
    check(document.documentElement.scrollWidth<=w+1,"page wider than screen")
    check(all(".products .card").length===60,"catalogue page")
    const card=$(".products .card")
    check(card.scrollHeight<=card.clientHeight+1 && card.querySelector("strong").offsetHeight>10 &&
          card.querySelector(".price").offsetHeight>=24,"catalogue name or price clipped")
    targets(".line .quantity button,.line-delete,.carthead .red,.payments button,.checkout,.return-trigger,.discount-pair button,.touch-kb-trigger")
    const compact=$(".quantity-launch").offsetWidth
    if(compact) await click(".quantity-launch")
    targets(".pad-grid button,.pad-actions button,.pad-modes button")
    if(compact) await click(".pad-close")
    await click(".checkout")
    targets(".tender-keys button,.cash-notes button,.tender-field button,.tender-dialog form .primary,.overlay .heading button")
    await click(".overlay .heading button")
  }
  await resize(1024,768)
  await click(".catalog-pages button:last-child")
  check(all(".products .card").length===12,"catalogue next")
  await click(".catalog-pages button:first-child")
  await click(".checkout")
  await click(button(".cash-notes button","20"))
  check($(".tender-change.short").innerText.includes("17.50") && $(".tender-dialog form .primary").disabled,"underpayment")
  await click(button(".cash-notes button","50"))
  check($(".tender-change").innerText.includes("12.50"),"change")
  await click(".tender-field .mini-btn")
  check(+$("#pay-cash").value===37.5,"exact")
  await click(".tender-pad > div button")
  await digits("50")
  const submit=$(".tender-dialog form .primary")
  submit.click()
  submit.click()
  await wait()
  check(sale().paid===50 && sale().total===37.5 && JSON.parse(localStorage.getItem("nivo-store")).sales.length===1,"cash or double submit")
  await click(".overlay .heading button")
  await click(all(".products .card")[1])
  await click(".pad-modes button:last-child")
  await click(".pad-plus")
  await click(".line-delete")
  await click(".undo-row button")
  check($(".qty-val").innerText==="13" && $(".line-controls").innerText.includes("53.00"),"undo boxes")
  await click(".line-delete")
  await click(all(".products .card")[1])
  check(!$(".undo-row") && $(".qty-val").innerText==="1","no stale undo")
  await click(".quantity button:last-child")
  check($(".undo-row"),"undo last unit")
  await wait(5100)
  check(!$(".undo-row"),"expiry")
  await tap(".search input")
  await click(button(".touch-kb-key","ق"))
  check($(".search input").value==="ق","Arabic input")
  await click(".touch-kb-chip.is-danger")
  await click(".touch-kb-chip")
  await click(button(".touch-kb-key","f"))
  check($(".search input").value==="f","English input")
  await click(".touch-kb-chip.is-danger")
  await click(".touch-kb-close")
  await click(".products .card")
  await click(all(".products .card")[1])
  await click(".line:last-child .line-delete")
  check($(".undo-row"),"pending undo")
  await click(".carthead .cart-action-btn:not(.quantity-launch)")
  check(!$(".undo-row") && !$(".qty-val"),"undo carried over after parking")
  await click(".held-list-btn")
  await click(".held-card-actions .primary")
  check(!$(".undo-row") && all(".qty-val").length===1,"undo carried over after recall")
  await click(".discount-pair button")
  check(!$(".number-dock"),"auto-focus opened keyboard")
  await tap(".overlay input[name=value]")
  await digits("2.25")
  await click(".number-dock .primary")
  await click(".overlay form > .primary")
  check($(".total").innerText.includes("35.25"),"touch discount")
  await click(button(".payments button","مقسم"))
  await click(".checkout")
  await digits("12.50")
  await tap("#pay-cash")
  check(!$(".number-dock"),"duplicate keyboard")
  await click(".tender-field:has(#pay-cash) button")
  check(+$("#pay-cash").value===22.75 && +$("#pay-card").value===12.5,"split remainder")
  await click(".tender-dialog form .primary")
  check(sale().cashPaid===22.75 && sale().cardPaid===12.5 && sale().total===35.25,"split saved")
  await click(".overlay .heading button")
  await click("button[title=الإعدادات]")
  await click(button(".device-layout button","عادي"))
  check(document.documentElement.dataset.layout==="normal","normal layout")
  await click(button(".device-layout button","كاشير سريع"))
  check(localStorage.getItem("nivo-device-layout")==="fast","preference")
  await click("nav button:first-child")
  await click(".products.rows .card")
  await click(button(".payments button","آجل"))
  check($(".credit-panel") && !$(".credit-mode-grid"),"fast mode must still ask for confirmation")
  await click(".overlay form > .primary")
  await click(".credit-mode-card:last-child")
  await tap(".credit-partial-box input")
  await digits("7.50")
  await click(".number-dock .primary")
  check($(".credit-partial-box").innerText.includes("30.00"),"remaining credit balance")
  await click(".credit-footer-row .primary")
  check(sale().method==="آجل" && sale().total===37.5,"credit sale")
  parent.document.body.innerText="TOUCH_PASS "+JSON.stringify(sizes)
 } catch(e) {
  parent.document.body.innerText="TOUCH_FAIL "+e+" "+JSON.stringify(sizes)+" "+document.body.innerText.slice(-230)
 }
})
</script>
"""
browser = next(p for root in ("ProgramFiles", "ProgramFiles(x86)") for exe in (
    "Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"
) if (p := Path(os.environ.get(root, ".")) / exe).is_file())
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
    app = Path("dist/index.html").read_text(encoding="utf8").replace("</body>", checks + "</body>")
    page = Path(tmp) / "touch.html"
    page.write_text('<!doctype html><body><iframe width="1024" height="768" srcdoc="' + html.escape(app) +
                    '"></iframe></body>', encoding="utf8")
    result = subprocess.run([str(browser), "--headless", "--window-size=2020,1230", "--disable-gpu",
        "--no-first-run", "--mute-audio", "--disable-background-networking", "--user-data-dir="+tmp+"/profile",
        "--virtual-time-budget=34000", "--dump-dom", page.as_uri()], capture_output=True, timeout=130, check=True)
    body = html.unescape(result.stdout.decode("utf8").split("<body>", 1)[-1])
    if not body.startswith("TOUCH_PASS"):
        raise RuntimeError(body[:850])
    print("Viewport width, height, search field width", body.split(" ", 1)[1].split("<")[0])
    print("Touch targets, cash, undo, bilingual input, discounts, split, layouts and credit passed")
