"""Exercise WebView2 on Windows against a temporary store and a local stock link."""
import json
import secrets
import sqlite3
import tempfile
import time
import traceback
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import webview

import desktop


def exercise(window, app):
    js = window.evaluate_js

    def wait_for(expr):
        limit = time.monotonic() + 18
        while time.monotonic() < limit:
            if js(expr):
                return
            time.sleep(.15)
        raise AssertionError((expr, js("document.body.innerText.slice(-500)")))

    def click(label):
        target = ("[...document.querySelectorAll('button')].find(b=>!b.disabled && "
                  "b.innerText.trim().includes(" + json.dumps(label) + "))")
        wait_for("!!" + target)
        js(target + ".click();true")

    def enter(selector, value):
        target = "document.querySelector(" + json.dumps(selector) + ")"
        wait_for("!!" + target)
        js("(()=>{const el=" + target + ";"
           "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,"
           + json.dumps(str(value)) + ");el.dispatchEvent(new Event('input',{bubbles:true}))})();true")
        time.sleep(.2)

    def submit(qty):
        enter(".overlay form input[type=number]", qty)
        js("document.querySelector('.overlay form').requestSubmit();true")

    def phone_count(qty):
        items = link.request("/sync", token, {})["items"]
        item = next(x for x in items if x["id"] == 1)
        result = link.request("/count", token, dict(
            productId=1, qty=qty, requestId=secrets.token_hex(16), stamp=item["stamp"]))
        assert result.get("ok"), result

    assert window.events.loaded.wait(60)
    wait_for("!!document.querySelector('input[name=pin]')")
    js("document.querySelector('input[name=pin]').value='test5678';"
       "document.querySelector('input[name=pin]').form.requestSubmit();true")
    click("المخزون")
    click("جلسة الجرد")
    click("ربط الهواتف")
    enter(".phone-stock input", "محمود")
    click("إنشاء رمز ربط")
    wait_for("document.querySelector('.phone-qr img')?.naturalWidth>0")
    link = app._phone_link
    token = link.request("/pair", link.invite[0], dict(installation=secrets.token_hex(16)))["auth"]
    phone_count(9)
    wait_for("document.querySelector('.phone-grid article')?.innerText.includes('مستلم 1')")
    wait_for("document.querySelector('.stk-tab-count')?.innerText.includes('1/2')")
    js("document.querySelector('.phone-stock .heading button').click();true")
    wait_for("!document.querySelector('.phone-stock') && !!document.querySelector('.is-scanner input')")
    time.sleep(.4)
    js("(()=>{const e=document.querySelector('.is-scanner input'); e.focus();"
       "for(let key of [...'002222','Enter']) e.dispatchEvent(new KeyboardEvent("
       "'keydown',{key,bubbles:true,cancelable:true}))})();true")
    submit(10)
    wait_for("!document.querySelector('.overlay form')")
    wait_for("document.querySelector('.stk-tab-count')?.innerText.includes('2/2')")
    print("Scanner and phone accepted on different items")

    # Keep the desktop dialog open while the phone completes the requested recount.
    target = dict(sessionId=link.session, productId=1)
    assert app.request_stocktake_recount(target)["ok"]
    click("المراجعة والسجل")
    wait_for("!!document.querySelector('tr.stk-row-warn .stk-checkbox:disabled')")
    js("document.querySelector('.stk-tab').click();true")
    click("إعادة العدّ")
    wait_for("!!document.querySelector('.overlay form input[type=number]')")
    phone_count(6)
    wait_for("document.querySelector('.stk-tab-count')?.innerText.includes('2/2')")
    submit(5)
    wait_for("document.querySelector('.overlay form')?.innerText.includes('لم تُحفظ')")
    assert js("document.querySelector('.overlay form button[type=submit]').disabled")
    with closing(sqlite3.connect(app._path)) as db:
        row = db.execute("SELECT counted_by,counted_qty_milli FROM count_lines WHERE product_id=1").fetchone()
        assert row == ("محمود", 6000), row
    print("Stale desktop submission rejected, phone count of 6 preserved")

    click("الرجوع للقائمة المحدّثة")
    wait_for("!document.querySelector('.overlay form')")
    assert app.request_stocktake_recount(target)["ok"]
    app.stock_phones("stop")
    click("المراجعة والسجل")
    wait_for("!!document.querySelector('tr.stk-row-warn .stk-checkbox:disabled')")
    wait_for("document.body.innerText.includes('ربط الهواتف')")
    js("document.querySelector('tr.stk-row-warn .stk-checkbox').click();true")
    assert js("document.querySelector('.stk-review-actions .stk-btn-primary').disabled")
    print("Pending recount cannot be approved")

    js("document.querySelector('.stk-tab').click();true")
    click("إعادة العدّ")
    submit(7)
    wait_for("!document.querySelector('.overlay form')")
    click("المراجعة والسجل")
    wait_for("!!document.querySelector('.stk-review-actions .stk-btn-primary:enabled')")
    click("اعتماد المحدد")
    click("تأكيد الاعتماد")
    wait_for("!document.querySelector('.overlay form')")
    with closing(sqlite3.connect(app._path)) as db:
        state = db.execute("SELECT status,(SELECT stock FROM pos_products WHERE id=1) FROM count_sessions").fetchone()
        assert state == ("applied", 7), state
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    print("Fresh recount approved, final stock 7, SQLite integrity OK")


def main():
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, \
            patch.object(Path, "home", return_value=Path(tmp)), \
            patch("stock_link.lan_addresses", return_value=["127.0.0.1"]):
        app = desktop._open_versioned_store(Path(tmp) / "store.sqlite")
        assert app.setup("test5678")
        state = app.login(desktop.ADMIN, "test5678")
        state["products"] = [
            dict(id=1, name="ماء", price=3, cost=1, stock=10, cat=1, pic="", code="001123"),
            dict(id=2, name="تمر", price=1, cost=.5, stock=10, cat=1, pic="", code="002222"),
        ]
        assert app.save(state)
        assert app.create_stocktake_session({"blind": True})["ok"]
        app.logout()
        markup = Path("dist/index.html").read_text(encoding="utf8").replace(
            "<head>", "<head><script>window.__NIVO_DESKTOP__=true</script>", 1)
        win = webview.create_window("NIVO inventory QA", html=markup, js_api=app, width=1024, height=768, hidden=True)
        app.set_window(win)
        passed = False

        def run():
            nonlocal passed
            try:
                exercise(win, app)
                passed = True
            except Exception:
                traceback.print_exc()
            finally:
                app.logout()
                win.destroy()

        webview.start(run, gui="edgechromium", private_mode=False, storage_path=str(Path(tmp) / "web"))
        assert passed


if __name__ == "__main__":
    main()
