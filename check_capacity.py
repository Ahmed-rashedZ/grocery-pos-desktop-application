"""Disposable NIVO desktop capacity check. Run with python -B -u check_capacity.py."""
import csv
import gc
import json
import math
import shutil
import sqlite3
import statistics
import tempfile
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import desktop as pos

DAYS = 1461
PIN = "123456"


def measure(label, fn, *args):
    start = time.perf_counter()
    result = fn(*args)
    elapsed = time.perf_counter() - start
    if isinstance(result, dict) and result.get("ok") is False:
        raise RuntimeError((label, result.get("error")))
    print(f"{label}: {elapsed:.3f}s", flush=True)
    return result


def seed(path, count, products, credit_interval):
    app = pos._open_versioned_store(path)
    if not app.setup(PIN):
        raise RuntimeError("Failed to initialize the test store")
    goods = [dict(id=i, code=f"628{i:010}", name=f"منتج تجريبي {i:05}", price=10, cost=6,
                  stock=5000, cat=1, pic="", quick=i <= 8) for i in range(1, products+1)]
    customers = [dict(id=i, name=f"زبون {i}") for i in range(1, 501)]
    payments, shifts, expenses, purchases = [], [], [], []
    days = min(DAYS, max(1, round(count / 274)))
    start = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=days-1)
    with closing(sqlite3.connect(path)) as db, db:
        # Only the disposable fixture loader uses these settings. Measured
        # operations reopen the file through the normal desktop code.
        db.execute("PRAGMA synchronous=OFF")
        db.execute("PRAGMA cache_size=-65536")
        state = json.loads(db.execute("SELECT data FROM store").fetchone()[0])
        for k in range(days*2):
            stamp = start + timedelta(hours=k*12)
            opened = stamp.astimezone(timezone.utc).isoformat()
            closed = (stamp + timedelta(hours=11, minutes=59)).astimezone(timezone.utc).isoformat()
            sid, name = k+1, ("علي", "سارة")[k % 2]
            cash = card = credit = collected = 0
            first = count*k//(days*2)+1
            last = count*(k+1)//(days*2)
            for n in range(first, last+1):
                spacing = min(250, 43140 // (last-first+1))
                timestamp = (stamp + timedelta(seconds=(n-first)*spacing)).astimezone(timezone.utc).isoformat()
                items = [dict(goods[((n-1)*37 + j*17) % products], qty=1) for j in range(4)]
                sale = dict(id=n, date=timestamp, user=pos.CASHIER, cashierName=name, shiftId=sid,
                            items=items, total=40, discount=0, paid=40)
                if credit_interval and n % credit_interval == 0:
                    customer = customers[(n//credit_interval-1) % len(customers)]
                    paid = 0 if (n//credit_interval) % 20 == 0 else 40
                    sale.update(method="آجل", customerId=customer["id"], customerName=customer["name"],
                                creditPaid=paid, paid=paid, cashPaid=0, cardPaid=0)
                    credit += 40
                    if paid:
                        collected += paid
                        payments.append(dict(id=n, date=timestamp, user=pos.CASHIER, shiftId=sid,
                                             cashierName=name, customerId=customer["id"],
                                             customerName=customer["name"], amount=paid, method="cash",
                                             allocations=[dict(saleId=n, amount=paid)]))
                elif n % 4 == 1:
                    sale.update(method="بطاقة", cardPaid=40, cashPaid=0)
                    card += 40
                else:
                    sale.update(method="نقدي", cashPaid=40, cardPaid=0)
                    cash += 40
                app._insert_sale_row(db, sale)
            expected = 100 + cash + collected - 10
            shifts.append(dict(id=sid, user=pos.CASHIER, cashierName=name, status="closed", openedAt=opened,
                               closedAt=closed, openingCash=100, cashSales=cash, cardSales=card,
                               creditSales=credit, cashExpenses=10, debtCashCollected=collected,
                               expectedCash=expected, actualCash=expected, variance=0))
            expenses.append(dict(id=sid, title="نقل", category="أخرى", date=stamp.date().isoformat(),
                                 user=pos.CASHIER, createdAt=opened, shiftId=sid, paymentMethod="cash", amount=10))
            if k % 2 == 0:
                lines = [dict(productId=i+1, name=goods[i]["name"], mode="piece", totalUnits=10,
                              qtyEntered=10, unitCost=6, lineTotal=60) for i in range(10)]
                purchases.append(dict(id=sid, date=stamp.date().isoformat(), supplierName="مورد",
                                      total=600, paid=600, items=lines, paymentStatus="paid",
                                      payments=[dict(amount=600, method="cash", date=opened, fromDrawer=False)]))
            if k % 100 == 99:
                db.commit()
                if k % 500 == 499:
                    print("invoices", last, flush=True)
        state.update(products=goods, customers=customers, shifts=shifts[::-1], expenses=expenses[::-1],
                     purchases=purchases[::-1], debtPayments=payments[::-1])
        blob = json.dumps(state, ensure_ascii=False)
        app._write_state(db, state)
        print("combined metadata bytes", len(blob.encode()), "payments", len(payments), "days", days)
    print("database bytes", path.stat().st_size)


def sale_round(app, count, trials):
    state = measure("login", app.login, pos.ADMIN, PIN)
    assert state["totalSalesCount"] == count
    print("loaded sales", len(state["sales"]), "products", len(state["products"]))
    if count >= 400000:
        wire = measure(
            "serialize UTF8", lambda: json.dumps(state, ensure_ascii=False).encode())
        print("payload bytes", len(wire))
        del wire
    item = state["products"][-1].copy()
    del state
    gc.collect()
    opened = measure("open shift", app.open_shift, dict(cashierName="Test", openingCash=100))
    sid = opened["shift"]["id"]
    del opened
    samples = []
    for i in range(trials):
        sale = dict(id=count+i+1, date=datetime.now(timezone.utc).isoformat(), user=pos.ADMIN,
                    cashierName="Test", shiftId=sid, method="نقدي", total=10, paid=10,
                    discount=0, items=[dict(item, qty=1)])
        started = time.perf_counter()
        if not app.save_sale(sale):
            raise RuntimeError(app.last_save_error())
        samples.append(time.perf_counter()-started)
        item["stock"] -= 1
    samples.sort()
    print("sales", trials, "median/p95/max ms", [round(t*1000, 1) for t in
          (statistics.median(samples), samples[math.ceil(0.95*trials)-1], samples[-1])], flush=True)
    closed = measure("close shift", app.close_shift, dict(shiftId=sid, actualCash=100+trials*10))
    assert closed["shift"]["variance"] == 0
    assert closed["state"]["products"][-1]["stock"] == item["stock"]
    print("variance", closed["shift"]["variance"], "stock", item["stock"])


def exercise(root, path, count):
    app = measure("startup", pos._open_versioned_store, path)
    trials = 20
    sale_round(app, count, trials)
    total = count+trials
    archive = measure("first page", app.query_sales, dict(limit=50, includeSummary=True))
    assert archive["total"] == total and archive["items"][0]["id"] == total
    assert archive["summary"]["revenue"] == 40*count+10*trials
    last = measure("last page", app.query_sales, dict(limit=50, offset=total-50, includeSummary=True))
    assert last["items"][-1]["id"] == 1
    exact = measure("invoice number", app.query_sales, dict(query="#1001", includeSummary=True))
    assert exact["total"] == 1 and exact["summary"]["revenue"] == 40
    match = measure("product text all dates", app.query_sales,
                    dict(query="منتج تجريبي 00001", includeSummary=True))
    print("text matches", match["total"])
    assert match["total"] and match["summary"]["revenue"] == 40*match["total"]
    today = datetime.now().date().isoformat()
    measure("today report", app.get_report_sales_summary, {"from": today, "to": today})
    report = measure("all dates report", app.get_report_sales_summary)
    assert report["period"]["grossProfit"] == count*16+trials*4
    print("report", report["period"])
    measure("full history analytics", app.get_analytics_totals)
    a = measure("cashier all dates", app.get_report_sales_summary, dict(cashier="علي"))
    b = app.get_report_sales_summary(dict(cashier="سارة"))
    for field, expected in (("salesCount", count), ("revenue", count*40),
                            ("grossProfit", count*16), ("creditOutstandingTotal", count//400*40)):
        assert a["period"][field] + b["period"][field] == expected, field
    backup = root / "backup.sqlite"
    measure("backup", app.backup, str(backup))
    print("backup bytes", backup.stat().st_size)
    for fmt in ("csv", "xlsx"):
        dest = root / ("sales."+fmt)
        result = measure(fmt+" export", app.export_sales, dict(targetPath=str(dest), format=fmt))
        assert result["count"] == total
        print(fmt, dest.stat().st_size, "bytes", result["count"], "rows")
        if fmt == "csv":
            with dest.open(encoding="utf-8-sig", newline="") as file:
                rows = csv.reader(file)
                next(rows)
                assert sum(float(row[7]) for row in rows) == count*40+trials*10
        else:
            import zipfile
            with zipfile.ZipFile(dest) as workbook:
                assert workbook.testzip() is None
    measure("waste after backup", app.record_waste, 1, 1, "هالك")
    restored = measure("restore and validate", app.restore_backup, str(backup))
    state = restored["state"]
    assert state["products"][0]["stock"] == 5000
    assert state["products"][-1]["stock"] == 5000-trials and state["totalSalesCount"] == total
    assert app.get_report_sales_summary()["period"] == report["period"]
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("SELECT COUNT(*) FROM sales").fetchone()[0] == total
    print("Verified sale, drawer, pages, revenue, profit, exports, restored stock and integrity.")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--count", type=int, choices=(400000, 1000000), default=400000)
    count = parser.parse_args().count
    if not __debug__:
        raise RuntimeError("Run without -O so all checks are enabled")
    with tempfile.TemporaryDirectory(prefix="nivo-bench-") as tmp, patch.object(Path, "home", return_value=Path(tmp)):
        root = Path(tmp)
        if shutil.disk_usage(root).free < 9*1024**3:
            raise RuntimeError("Use a temporary volume with 9 GiB free for the test and its copies")
        path = root / "stress.sqlite"
        print("Version", pos.APP_VERSION)
        measure("seed", seed, path, count, 6000, 20)
        with closing(sqlite3.connect(path)) as session:
            session.execute("SELECT revision FROM store WHERE id=1").fetchall()
            exercise(root, path, count)
