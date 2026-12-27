"""Hidden WebView2 checkout on an isolated large store. Build dist before running."""
import json
import sqlite3
import tempfile
import time
import traceback
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import webview
import desktop
from check_capacity import PIN, measure, seed


def checkout(path, folder, total):
    app = desktop._open_versioned_store(path)
    state = app.login(desktop.ADMIN, PIN)
    assert state["totalSalesCount"] == total
    code = state["products"][-1]["code"]
    print("Loaded invoices", len(state["sales"]), "products", len(state["products"]), flush=True)
    del state
    sid = app.open_shift(dict(openingCash=50))["shift"]["id"]
    app.logout()
    html = Path("dist/index.html").read_text(encoding="utf8")
    html = html.replace("<head>", "<head><script>window.__NIVO_DESKTOP__=true</script>", 1)
    win = webview.create_window("NIVO capacity test", html=html, js_api=app,
                                width=1000, height=700, hidden=True)
    app.set_window(win)
    passed = []

    def run():
        js = win.evaluate_js

        def until(expr):
            end = time.monotonic()+90
            while time.monotonic() < end:
                if js(expr):
                    return
                time.sleep(0.04)
            raise RuntimeError(expr+" "+str(js("document.body.innerText.slice(-280)")))

        def timed(label, action, expected):
            start = time.perf_counter()
            js(action+";true")
            until(expected)
            print(label, round(time.perf_counter()-start, 3), flush=True)

        try:
            # WebView2 may still be creating its disposable Windows profile.
            # Do not start timing until the login form is actually interactive.
            if not win.events.loaded.wait(180):
                raise RuntimeError("WebView2 did not load the test page")
            until("!!document.querySelector('input[name=pin]')")
            time.sleep(1)
            timed("Login", "document.querySelector('input[name=pin]').value="+json.dumps(PIN)+
                  ";document.querySelector('input[name=pin]').form.requestSubmit()",
                  "!!document.querySelector('.shift-pill-btn') && !document.querySelector('.overlay')")
            for amount, expected in ((1,1),(1,2),(1,3),(10,13)):
                timed("Scan x"+str(amount), "for(let i=0;i<"+str(amount)+";i++)"
                      "for(const key of [..."+json.dumps(code)+",'Enter'])"
                      "document.body.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))",
                      "document.querySelector('.qty-val')?.innerText==='"+str(expected)+"'")
            timed("F9", "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'F9',bubbles:true,cancelable:true}))",
                  "!!document.querySelector('.overlay form input[type=number]')")
            timed("Receipt", "document.querySelector('.overlay form input[type=number]').form.requestSubmit()",
                  "!!document.querySelector('#ticket')")
            result = app.query_sales(dict(includeSummary=True))
            assert result["summary"]["revenue"] == total*40+130
            assert result["summary"]["grossProfit"] == total*16+52
            sh = app.close_shift(dict(shiftId=sid,actualCash=180))
            assert sh["shift"]["variance"] == 0
            assert sh["state"]["products"][-1]["stock"] == 4987
            print("Verified 13 scans, checkout, stock, revenue, profit and drawer", flush=True)
            passed.append(True)
        except Exception:
            traceback.print_exc()
        finally:
            win.destroy()

    with closing(sqlite3.connect(path)) as session:
        session.execute("SELECT revision FROM store WHERE id=1").fetchall()
        webview.start(run, gui="edgechromium", private_mode=True, storage_path=str(folder/"web"))
    assert passed


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, patch.object(Path,"home",return_value=Path(tmp)):
        root = Path(tmp)
        test_store = root / "capacity.sqlite"
        measure("Generate", seed, test_store, 400000, 6000, 20)
        checkout(test_store, root, 400000)
