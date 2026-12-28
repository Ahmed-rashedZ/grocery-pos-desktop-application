"""Windows WebView2 label regression. Requires pypdfium2, Pillow, zxing-cpp.
Uses an isolated store. Only PrintToPdfAsync can run, never a physical printer.
"""
import json
import os
import re
import sqlite3
import time
import tempfile
import traceback
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import webview
import pypdfium2 as pdf
import zxingcpp
import desktop


def check(window, app, root):
    assert window.events.loaded.wait(60)
    view = window.native.webview
    js = window.evaluate_js
    files = []
    receipts = []

    class PrintProxy:
        @property
        def Environment(self):
            return view.CoreWebView2.Environment

        def PrintAsync(self, settings):
            if settings.PrinterName == "Receipts":
                receipts.append(str(settings.MediaSize))
                return SimpleNamespace(Wait=lambda ms: True, Result="Succeeded")
            assert settings.PrinterName == 'Test labels'
            assert settings.Copies == 1 and settings.ScaleFactor == 1
            path = root / f'labels-{len(files)}.pdf'
            files.append(path)
            settings.PrinterName = ""
            task = view.CoreWebView2.PrintToPdfAsync(str(path), settings)
            job = SimpleNamespace(Result="Failed")
            def wait_pdf(ms):
                if not task.Wait(ms):
                    return False
                if task.Result:
                    job.Result = "Succeeded"
                return True
            job.Wait = wait_pdf
            return job

    proxy = SimpleNamespace(CoreWebView2=PrintProxy(), Invoke=view.Invoke)
    app.set_window(SimpleNamespace(native=SimpleNamespace(webview=proxy)))

    def wait(expr, limit=18):
        until = time.monotonic()+limit
        while time.monotonic()<until:
            if js(expr):
                return
            time.sleep(.12)
        raise RuntimeError((expr, js("document.body.innerText.slice(-460)")))

    def click(word=None, selector="button"):
        target = ("[...document.querySelectorAll("+json.dumps(selector)+")].find(x=>x.offsetWidth&&!x.disabled"
                  + ("&&x.innerText.includes("+json.dumps(word)+")" if word else "") + ")")
        wait("!!"+target)
        js(target+".click();true")
        time.sleep(.24)

    def change(selector, value):
        js("(()=>{let el=document.querySelector("+json.dumps(selector)+");"
           "Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,"+json.dumps(str(value))+");"
           "el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));})();true")
        time.sleep(.2)

    def verify_pdf(width,height,expected):
        click(selector=".nl-print")
        wait("!!document.querySelector('.nl-success,.nl-error')",40)
        if js("!!document.querySelector('.nl-error')"):
            raise AssertionError(js("document.querySelector('.nl-error').innerText"))
        wait("!document.querySelector('.nl-sheets')&&!document.body.classList.contains('nl-printing')")
        doc = pdf.PdfDocument(files[-1])
        assert len(doc)==len(expected), (files[-1],len(doc),len(expected))
        for page, wanted in zip(doc,expected):
            size = [round(v*25.4/72,2) for v in page.get_size()]
            assert abs(size[0]-width)<.6 and abs(size[1]-height)<.6, size
            image=page.render(scale=203/72).to_pil()
            if os.environ.get('NIVO_QA_CAPTURE'):
                image.save(Path(os.environ['NIVO_QA_CAPTURE'])/f'page-{len(files)}.png')
            results=zxingcpp.read_barcodes(image,formats=zxingcpp.BarcodeFormat.Code128)
            actual=[r.text for r in results]
            assert sorted(actual)==sorted(wanted), (size,actual,wanted)
            page.close()
        doc.close()
        print("Decoded at 203 dpi",width,height,len(expected),"pages")

    wait("!!document.querySelector('input[name=pin]')")
    js("document.querySelector('input[name=pin]').value='test5678';document.querySelector('input[name=pin]').form.requestSubmit();true")
    click("المنتجات","nav button")
    click("إضافة منتج")
    click(selector=".nl-generate")
    code=js("document.querySelector('.barcode-input-wrap input').value")
    assert re.fullmatch("[0-9]{10}",code) and not code.startswith(("20","21","9"))
    js("document.querySelector('.dialog-wizard .heading button').click();true")
    wait("!document.querySelector('.dialog-wizard')")
    click(selector='button[title="تعديل"]')
    wait("!!document.querySelector('.dialog-wizard .nl-generate')")
    js("document.querySelector('.dialog-wizard .heading button').click();true")
    wait("!document.querySelector('.dialog-wizard')")
    click("ملصقات")
    wait("!!document.querySelector('.nl-make')")
    click(selector=".nl-make")
    click("رجوع",".nl-confirm button")
    click(selector=".nl-make")
    click("توليد وحفظ")
    wait("!!document.querySelector('.nl-success')")
    with closing(sqlite3.connect(app._path)) as db:
        _, state = app._read(db)
    codes={p['id']:p['code'] for p in state['products']}
    assert codes[3]=='6281234567890' and codes[4]=='' and codes[1]!=codes[2]
    assert all(re.fullmatch("[0-9]{10}",codes[i]) and not codes[i].startswith(("20","21","9")) for i in [1,2])
    assert state['printer']=='Receipts' and len(state['purchases'])==1
    assert {p['id']:p['stock'] for p in state['products']}=={1:34,2:10.75,3:10,4:10}
    click(selector=".nl-checks label:last-child input")
    change(".nl-options > label select","Test labels")
    print("layout", js("['.nl-dialog','.nl-list','.nl-options','.nl-preview','.nl-print'].map(s=>{let e=document.querySelector(s);return [s,e.clientWidth,e.scrollWidth,e.clientHeight,e.scrollHeight]})"))
    for i,(width,height) in enumerate([(40,30),(50,30),(60,40)]):
        change(".nl-fields label:nth-child(2) select",i)
        verify_pdf(width,height,[[codes[1]],[codes[2]]])
    change(".nl-fields label:first-child select","a4")
    change(".nl-options > label select","Test labels")
    change(".nl-fields:nth-of-type(3) label:last-child select",20)
    verify_pdf(210,297,[[codes[1]],[codes[2]]])
    change(".nl-fields:nth-of-type(3) label:last-child select",0)
    verify_pdf(210,297,[[codes[1],codes[2]]])
    click(selector=".nl-filter button:first-child")
    click("حليب",".nl-pick")
    change(".nl-fields label:first-child select","roll")
    change(".nl-fields label:nth-child(2) select",0)
    change(".nl-count input", "1.5")
    assert js("document.querySelector('.nl-print').disabled")
    change(".nl-count input", "501")
    wait("!!document.querySelector('.nl-batch')")
    click("التالي",".nl-batch button")
    verify_pdf(40,30,[[codes[1]],[codes[2]],[codes[3]]])
    change(".nl-count input", "1")
    js("(()=>{const el=document.querySelector('.nl-count input');el.dispatchEvent(new PointerEvent('pointerdown',{pointerType:'touch', bubbles:true}));el.focus();el.click()})();true")
    click("2",".number-dock button")
    click(selector=".number-dock .primary")
    wait("document.querySelector('.nl-count input').value==='2'")
    click(selector=".nl-checks label:first-child input")
    click(selector=".nl-checks label:last-child input")
    verify_pdf(40,30,[[codes[1]],[codes[1]],[codes[2]],[codes[3]]])
    change(".nl-options > label select","")
    js("window.print=()=>{window.dialogTest=!!document.querySelector('.nl-sheet')};true")
    click(selector=".nl-print")
    wait("window.dialogTest===true")
    js("window.dispatchEvent(new Event('afterprint'));true")
    wait("!document.querySelector('.nl-sheets')")
    change(".nl-options > label select","Test labels")
    verify_pdf(40,30,[[codes[1]],[codes[1]],[codes[2]],[codes[3]]])
    click(selector="[aria-label='إغلاق الملصقات']")
    click("المشتريات","nav button")
    click(selector=".nl-purchase")
    wait("document.querySelector('.nl-options > label select')?.value==='Test labels'")
    assert js("Array.from(document.querySelectorAll('.nl-count input'),e=>e.value)")==['24','1']
    click(selector="[aria-label='إغلاق الملصقات']")
    assert not js("!!document.querySelector('.nl-sheet,.nl-dialog')")
    assert not app.print_labels("Missing",40,30)["ok"]
    assert app.print_receipt("Receipts")["ok"]
    assert len(receipts)==1 and receipts[0]!="Custom", receipts
    click("نقطة البيع","nav button")
    js("for (let key of [...'"+codes[1]+"','Enter'])document.body.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));true")
    wait("document.querySelector('.qty-val')?.innerText==='1'")
    sid=app.create_stocktake_session(dict(title="Labels",blind=True))["session"]["id"]
    with patch("stock_link.lan_addresses",return_value=["127.0.0.1"]):
        assert app.stock_phones("issue",dict(host="127.0.0.1",session=sid,name="QA"))["ok"]
    link=app._phone_link
    info=link.request("/pair",link.invite[0],dict(installation="1"*32))
    assert next(i for i in info["items"] if i["id"]==1)["code"]==codes[1]
    app.stock_phones("stop")
    print("Saved codes, touch, quantities, batches, printer separation, scanner, cart and stocktake sync OK")


def main():
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, patch.object(Path, "home", return_value=Path(tmp)), \
            patch("desktop._installed_printers",return_value=(["Receipts","Test labels"],"Receipts")), \
            patch("desktop._printer_problem",return_value=""):
        root=Path(tmp)
        app=desktop._open_versioned_store(root/'store.sqlite')
        assert app.setup("test5678")
        state=app.login(desktop.ADMIN,"test5678")
        p=dict(id=1,name="بزار مطحون 250 جرام",price=7.5,cost=2,cat=1,stock=10,code="",pic="")
        state.update(name="سوق النخيل",printer="Receipts",products=[
            dict(p,boxSize=12,code=None),dict(p,id=2,name="قهوة عربية",unit="weight",price=29),
            dict(p,id=3,name="حليب",code="6281234567890"),dict(p,id=4,hidden=True)],
            scaleConfig=dict(enabled=True,prefix="9,20,21",codeLength=5,weightStart=8,weightLength=5,divisor=1000))
        assert app.save(state)
        inv=app.create_purchase_invoice(dict(supplierName="مخازن المدينة",items=[
             dict(productId=1,mode="box",boxSize=12,qtyEntered=2,totalUnits=24,unitCost=2,lineTotal=48),
             dict(productId=2,mode="weight",qtyEntered=.75,totalUnits=.75,unitCost=2,lineTotal=1.5)]))
        assert inv['ok'],inv.get("error")
        app.logout()
        html=Path("dist/index.html").read_text(encoding="utf8").replace(
            "<head>", "<head><script>window.__NIVO_DESKTOP__=true</script>",1)
        win=webview.create_window("NIVO Labels QA",html=html,js_api=app,width=1024,height=768,hidden=True)
        passed=False
        def run():
            nonlocal passed
            try:
                check(win,app,root)
                passed=True
            except Exception:
                traceback.print_exc()
            finally:
                app.logout()
                win.destroy()
        webview.start(run,gui="edgechromium",private_mode=False,storage_path=str(root/"web"))
        assert passed

if __name__=="__main__":
    main()
