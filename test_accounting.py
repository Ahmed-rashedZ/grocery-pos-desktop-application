"""Regression scenarios for the Windows desktop store. Never opens live data."""
import csv
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from desktop import ADMIN, StoreAPI, _local_stamp, _open_versioned_store, _write_xlsx_file


class AccountingTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        home = patch.object(Path, "home", return_value=self.root)
        home.start()
        self.addCleanup(home.stop)
        self.path = self.root / "test.sqlite"
        self.api = _open_versioned_store(self.path)
        self.assertTrue(self.api.setup("123456"))
        state = self.api.login(ADMIN, "123456")
        state["products"] = [dict(id=1, name="milk", code="012", cost=3, price=5, stock=100,
                                  boxSize=12, boxPrice=48)]
        state["customers"] = [dict(id=1, name="Ali")]
        self.assertTrue(self.api.save(state))
        self.state = state

    def ok(self, result):
        self.assertTrue(result.get("ok"), result.get("error"))
        if "state" in result:
            self.state = result["state"]
        return result

    def start(self, name="Ali"):
        return self.ok(self.api.open_shift(dict(openingCash=50, cashierName=name)))["shift"]["id"]

    def close(self, sid, expected):
        sh = self.ok(self.api.close_shift(dict(shiftId=sid, actualCash=expected)))["shift"]
        self.assertEqual((sh["expectedCash"], sh["variance"]), (expected, 0))
        return sh

    def sell(self, sid, qty=2, initial=None, boxes=0, split=None, date=None):
        p = self.state["products"][0]
        total = round((qty - boxes * 12) * p["price"] + boxes * 48, 2)
        item = dict(p, qty=qty)
        if boxes:
            item["boxQty"] = boxes
        sale = dict(id=self.state["nextSaleId"], items=[item], user=ADMIN,
                    date=date or datetime.now(timezone.utc).isoformat(),
                    cashierName=self.state["shifts"][0]["cashierName"], shiftId=sid,
                    method="نقدي", total=total, paid=total, discount=0)
        if initial is not None:
            sale.update(method="آجل", customerId=1, paid=0)
            self.ok(self.api.create_credit_sale(dict(sale=sale, initialPaid=initial)))
        else:
            if split is not None:
                sale.update(method="مقسم", cashPaid=split, cardPaid=total-split)
            self.state["sales"].insert(0, sale)
            p["stock"] -= qty
            self.assertTrue(self.api.save(self.state), self.api.last_save_error())
            self.state["nextSaleId"] += 1
        return sale["id"]

    def test_return_between_shifts(self):
        a = self.start()
        sid = self.sell(a)
        self.close(a, 60)
        self.assertFalse(self.api.void_sale(sid)["ok"])
        b = self.start("Sara")
        for _ in range(2):
            self.ok(self.api.return_item(dict(saleId=sid, productId=1, qty=1)))
        self.assertEqual(self.close(b, 40)["cashRefunds"], 10)
        self.assertEqual(self.state["shifts"][1]["expectedCash"], 60)
        self.assertEqual(self.state["products"][0]["stock"], 100)
        self.assertEqual(self.api.get_report_sales_summary()["period"]["returnedTotal"], 10)
        self.assertEqual(self.api.get_report_sales_summary(dict(cashier="Sara"))["cashierSettlement"]["netDrawerCash"], -10)
        self.assertFalse(self.api.void_sale(sid)["ok"])

    def test_split_boxes_and_void(self):
        a = self.start()
        sid = self.sell(a, 13, boxes=1, split=20)
        self.close(a, 70)
        b = self.start("Sara")
        result = self.ok(self.api.return_item(dict(saleId=sid, productId=1, qty=6)))
        self.assertEqual((result["refundCash"],result["refundCard"]), (20,5))
        self.ok(self.api.void_sale(sid))
        self.assertEqual(self.close(b,30)["cardSales"], -33)
        self.assertEqual(self.state["products"][0]["stock"], 100)
        period = self.api.get_report_sales_summary()["period"]
        self.assertEqual((period["revenue"],period["grossProfit"],period["returnedTotal"]), (0,0,25))

    def test_credit_refund(self):
        a = self.start()
        sid = self.sell(a, initial=8)
        self.close(a,58)
        b = self.start("Sara")
        data = self.ok(self.api.return_item(dict(saleId=sid, productId=1, qty=1)))
        self.assertEqual(data["refundCash"],3)
        payment = self.state["debtPayments"][0]
        self.assertEqual(payment["allocations"][0]["amount"],5)
        self.assertFalse(self.api.delete_debt_payment(dict(paymentId=payment["id"], reason="test"))["ok"])
        self.ok(self.api.void_sale(sid))
        payment = self.state["debtPayments"][0]
        self.assertEqual(sum(p["amount"] for p in payment["refunds"]),8)
        self.assertEqual(payment["allocations"][0]["amount"],0)
        self.close(b,42)
        self.assertEqual(self.api.get_report_sales_summary()["period"]["creditOutstandingTotal"],0)

    def test_archived_shift_and_expense(self):
        a = self.start()
        self.ok(self.api.add_shift_expense(dict(shiftId=a,title="rent",amount=20)))
        old = (datetime.now(timezone.utc)-timedelta(days=60)).isoformat()
        self.sell(a, 20, date=old)
        self.sell(a, initial=10, date=old)
        self.close(a,140)
        with closing(sqlite3.connect(self.path)) as db, db:
            for i in range(3, 306):
                self.api._insert_sale_row(db,dict(id=i, user=ADMIN, date=old, items=[], total=1, method="نقدي",shiftId=99))
        b = self.start("Sara")
        self.assertNotIn(1,[s["id"] for s in self.state["sales"]])
        payment = self.state["debtPayments"][0]["id"]
        self.ok(self.api.edit_debt_payment(dict(paymentId=payment,amount=9,reason="adjust")))
        self.assertEqual(self.state["shifts"][1]["expectedCash"],139)
        self.ok(self.api.delete_debt_payment(dict(paymentId=payment, reason="adjust")))
        self.assertEqual(self.state["shifts"][1]["expectedCash"],130)
        self.assertEqual(len(self.state["shifts"][1]["editLog"]),2)
        expense = self.state["expenses"][0]
        expense["title"] = "power"
        self.assertTrue(self.api.save(self.state), self.api.last_save_error())
        expense["amount"] = 40
        self.assertFalse(self.api.save(self.state))
        self.close(b,50)

    def test_supplier_and_cost(self):
        def purchase(cost):
            return dict(supplierName="shop",items=[dict(productId=1,totalUnits=1,unitCost=cost,lineTotal=cost)])
        self.assertFalse(self.api.create_purchase_invoice(dict(purchase(4),paidNow=4,fromDrawer=True))["ok"])
        a = self.start()
        self.sell(a)
        self.close(a,60)
        self.ok(self.api.create_purchase_invoice(purchase(4)))
        self.assertFalse(self.api.pay_supplier_invoice(dict(purchaseId=1,amount=1,fromDrawer=True))["ok"])
        self.ok(self.api.create_purchase_invoice(purchase(6)))
        self.ok(self.api.update_purchase_invoice(dict(purchase(4),purchaseId=1,note="changed")))
        self.assertEqual(self.state["products"][0]["cost"],6)
        self.assertEqual(self.state["sales"][0]["items"][0]["cost"],3)

    def test_import_and_restore(self):
        source = self.root/"products.xlsx"
        rows = [[str(i),str(i),12] for i in range(2005)]
        _write_xlsx_file(source, "Products", ["name","code","price"], rows)
        self.assertEqual(len(self.ok(self.api.parse_import_file(source))["rows"]),2005)
        source = self.root/"products.db"
        with closing(sqlite3.connect(source)) as db, db:
            db.execute("CREATE TABLE products(name,code,price)")
            db.executemany("INSERT INTO products VALUES (?,?,?)",rows)
        self.assertEqual(len(self.ok(self.api.parse_import_file(source))["rows"]),2005)
        self.ok(self.api.commit_import(dict(duplicateMode="update", items=[
            dict(name="Milk",code="012",price=12),dict(name="Bad",code="012",price=1,unit="weight",stock=1.25)])))
        p=self.state["products"][0]
        self.assertEqual((p["stock"],p["cost"],p["price"]),(100,3,12))
        dest = self.root / "backup.sqlite"
        self.ok(self.api.backup(str(dest)))
        self.ok(self.api.record_waste(1,1,"تالف"))
        self.ok(self.api.restore_backup(str(dest)))
        self.assertEqual(self.state["products"][0]["stock"],100)
        with closing(sqlite3.connect(dest)) as db, db:
            db.execute("UPDATE meta SET value='999.0.0' WHERE key='app_version'")
        self.assertFalse(self.api.restore_backup(str(dest))["ok"])
        self.assertTrue(_open_versioned_store(self.path).configured())

    def test_dates_and_rounding(self):
        stamp = "2026-12-25T22:30:00Z"
        day = datetime.fromisoformat(stamp).astimezone().date().isoformat()
        self.assertEqual(_local_stamp(stamp)[:10],day)
        with closing(sqlite3.connect(self.path)) as db, db:
            for i in (1,2):
                self.api._insert_sale_row(db,dict(id=i,user=ADMIN,date=stamp,method="نقدي",total=.63,items=[dict(qty=.125,cost=2.5)]))
        agg=self.api.get_report_sales_summary({"from":day,"to":day})["period"]
        self.assertEqual((agg["cost"],agg["grossProfit"]),(.63,.63))
        self.assertEqual(self.api.query_sales(dict(cashier=ADMIN,includeSummary=True))["summary"],agg)

    def test_financial_export_and_archive(self):
        a = self.start()
        issued = (datetime.now(timezone.utc)-timedelta(days=2)).isoformat()
        sale_id = self.sell(a, date=issued)
        self.close(a,60)
        b = self.start("Sara")
        self.ok(self.api.void_sale(sale_id))
        self.close(b,40)
        first = _local_stamp(issued)[:10]
        last = datetime.now().date().isoformat()
        for day, amount in ((first,10),(last,-10)):
            params = {"from":day,"to":day,"financial":True}
            result = self.ok(self.api.get_report_sales_summary(params))["period"]
            self.assertEqual(result["revenue"],amount)
            self.assertEqual(result["grossProfit"],amount * .4)
            activity = self.ok(self.api.query_sales(params))
            self.assertEqual(activity["items"][0]["total"],amount)
            dest = self.root / "sales.csv"
            self.ok(self.api.export_sales(dict(params,format="csv",targetPath=str(dest))))
            with dest.open(encoding="utf-8-sig",newline="") as f:
                rows=list(csv.reader(f))
            self.assertEqual(float(rows[1][7]),amount)
        archive = self.ok(self.api.query_sales(dict(includeSummary=True)))
        self.assertEqual(archive["summary"]["revenue"],0)
        self.assertEqual(archive["total"],1)
        activity = self.ok(self.api.query_sales(dict(financial=True,limit=1,offset=1)))
        self.assertEqual((activity["total"],activity["items"][0]["total"]), (2,10))

    def test_cashier_and_fast_sale(self):
        self.ok(self.api.save_cashier(dict(name="Sara",pin="246810",
            permissions=dict(canInventory=True,canCreditSale=False,canReturn=False))))
        user = self.api.get_cashiers()["cashiers"][0]
        self.api.logout()
        state = self.ok(self.api.login_account("cashier",user["id"],"246810"))["state"]
        p = state["products"][0]
        state["moves"].append({"name":p["name"],"from":100,"to":99,"reason":"adjust"})
        p["stock"] = 99
        self.assertTrue(self.api.save(state),self.api.last_save_error())
        p["price"] = 2
        self.assertFalse(self.api.save(state))
        a = self.start("Sara")
        p = self.state["products"][0]
        sale = dict(id=1, user="كاشير", cashierName="Sara",shiftId=a,method="نقدي",paid=5,total=5,
                    date=datetime.now(timezone.utc).isoformat(),items=[dict(p,qty=1)],discount=0)
        self.assertFalse(self.api.create_credit_sale(dict(sale=dict(sale,method="آجل",customerId=1,paid=0)))["ok"])
        self.assertTrue(self.api.save_sale(sale), self.api.last_save_error())
        self.assertFalse(self.api.save_sale(sale))
        self.assertFalse(self.api.return_item(dict(saleId=1,productId=1,qty=1))["ok"])
        self.close(a,55)
        self.assertEqual(self.state["products"][0]["stock"],98)

    def test_legacy_reindex(self):
        stamp = "2026-12-25T22:30:00Z"
        with closing(sqlite3.connect(self.path)) as db,db:
            db.execute("DELETE FROM meta WHERE key='local_sales_v1'")
            db.execute("UPDATE meta SET value='1.2.0' WHERE key='app_version'")
            raw = json.dumps(dict(id=1,date=stamp,user=ADMIN,total=10,items=[dict(qty=2,cost=3)],method="نقدي"))
            db.execute("INSERT INTO sales(id,date_day,data) VALUES(1,'2026-12-25',?)",(raw,))
        for _ in range(2):
            upgraded = _open_versioned_store(self.path)
            upgraded.login(ADMIN,"123456")
            day = _local_stamp(stamp)[:10]
            result = self.ok(upgraded.get_report_sales_summary({"from":day,"to":day}))["period"]
            self.assertEqual((result["salesCount"],result["grossProfit"]),(1,4))
            self.assertTrue(Path(upgraded.update_info()["backup"]).exists())

    def test_drawer_owner(self):
        a = self.start("Store Manager")
        sale_id = self.sell(a, initial=8)
        self.assertEqual(self.state["debtPayments"][0]["cashierName"], "Store Manager")
        self.assertEqual(self.api._debt_payment_cashier_label(
            dict(shiftId=a, cashierName=ADMIN), {a:self.state["shifts"][0]}), "Store Manager")
        report = self.ok(self.api.get_report_sales_summary(dict(cashier="Store Manager")))
        self.assertEqual(report["cashierSettlement"]["debtCashCollected"], 8)
        self.close(a,58)
        purchase = dict(supplierName="shop", items=[dict(productId=1,totalUnits=1,unitCost=3,lineTotal=3)])
        self.ok(self.api.create_purchase_invoice(purchase))
        for name in ("Ali", "Sara"):
            self.ok(self.api.save_cashier(dict(name=name,pin="246810",permissions=dict(
                canPurchases=True,canDebts=True,canReturn=True))))
        users = {u["name"]:u["id"] for u in self.api.get_cashiers()["cashiers"]}
        def login(name):
            self.api.logout()
            self.assertEqual(self.ok(self.api.login_account("cashier",users[name],"246810"))["actorId"],users[name])
        login("Ali")
        b = self.start("Ali 1")
        shift = self.state["shifts"][0]
        self.assertEqual((shift["cashierId"], shift["cashierName"]), (users["Ali"], "Ali"))
        self.assertFalse(self.api.record_debt_payment(dict(customerId=1,amount=1,shiftId=a))["ok"])
        login("Sara")
        for params in ({},dict(shiftId=b)):
            self.assertFalse(self.api.record_debt_payment(dict(customerId=1,amount=1,**params))["ok"])
            self.assertFalse(self.api.create_purchase_invoice(dict(purchase,paidNow=3,fromDrawer=True,**params))["ok"])
            self.assertFalse(self.api.pay_supplier_invoice(dict(purchaseId=1,amount=1,fromDrawer=True,**params))["ok"])
        self.assertFalse(self.api.add_shift_expense(dict(shiftId=b,title="rent",amount=5))["ok"])
        self.assertFalse(self.api.close_shift(dict(shiftId=b,actualCash=50))["ok"])
        self.assertFalse(self.api.return_item(dict(saleId=sale_id,productId=1,qty=1))["ok"])
        login("Ali")
        self.assertEqual((len(self.state["purchases"]), len(self.state["debtPayments"])), (1,1))
        self.ok(self.api.record_debt_payment(dict(customerId=1,amount=2)))
        self.ok(self.api.pay_supplier_invoice(dict(purchaseId=1,amount=1,fromDrawer=True,shiftId=b)))
        self.close(b,51)

    def test_history_not_truncated(self):
        day = (datetime.now()-timedelta(days=60)).isoformat()
        with closing(sqlite3.connect(self.path)) as db, db:
            for i in range(1,401):
                self.api._insert_sale_row(db,dict(id=i, date=day, user=ADMIN, method="نقدي", total=10, items=[]))
        stats = self.ok(self.api.get_analytics_totals())
        self.assertEqual(stats["firstDay"],day[:10])
        self.assertEqual((stats["window"]["revenue"], stats["history"]["revenue"]), (0,4000))
        self.assertEqual(stats["activeDays"],0)

    def test_import_columns(self):
        path = self.root/"items.csv"
        path.write_text("name,price,stock\nmilk,5,1,000", encoding="utf8")
        self.assertFalse(self.api.parse_import_file(str(path))["ok"])
        path.write_text("name;price;stock\nmilk;5,50;1,000", encoding="utf8")
        self.assertEqual(self.ok(self.api.parse_import_file(str(path)))["rows"][0]["stock"], "1,000")
        path = self.root/"items.xlsx"
        _write_xlsx_file(path,"products",["name","price","Price"],[["milk",5,3]])
        self.assertFalse(self.api.parse_import_file(str(path))["ok"])

    def test_sale_indexes_images_and_rollback(self):
        p = self.state["products"][0]
        p["pic"] = "data:image/webp;base64," + "ABCD"*2500
        self.assertTrue(self.api.save(self.state))
        sid = self.start("Night")
        sale = dict(id=1, user=ADMIN, shiftId=sid, method="نقدي", total=5, paid=5, discount=0,
                    date=datetime.now(timezone.utc).isoformat(), items=[dict(p, qty=1, pic="")])
        with patch.object(self.api, "_index_invoice", side_effect=sqlite3.OperationalError("interrupted")):
            self.assertFalse(self.api.save_sale(sale))
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT stock FROM pos_products").fetchone()[0],100)
            for table in ("sales", "cashier_daily", "sales_daily_local", "sale_search"):
                self.assertEqual(db.execute("SELECT COUNT(*) FROM "+table).fetchone()[0],0)
        self.assertTrue(self.api.save_sale(sale),self.api.last_save_error())
        row = self.ok(self.api.query_sales(dict(query="milk")))["items"][0]
        self.assertEqual((row["items"][0]["pic"], row["items"][0]["cost"]), ("",3))
        self.close(sid,55)
        self.assertEqual(self.state["products"][0]["pic"], p["pic"])
        night = self.ok(self.api.get_report_sales_summary(dict(cashier="Night")))
        self.assertEqual(night["period"]["grossProfit"],2)
        self.assertFalse(self.api.backup(str(self.path))["ok"])

    def test_legacy_collection_rollback(self):
        # Recreate the old layout with a duplicate product ID. A failed upgrade
        # must leave both its JSON and its ability to retry intact.
        from desktop import _COLLECTIONS
        with closing(sqlite3.connect(self.path)) as db,db:
            db.execute("BEGIN")
            for table in _COLLECTIONS.values():
                db.execute("DROP TABLE "+table)
            db.execute("DELETE FROM meta WHERE key='collections_v1'")
            db.execute("UPDATE meta SET value='1.3.1' WHERE key='app_version'")
            raw = json.dumps(dict(products=self.state["products"]*2, moves=[], expenses=[]))
            db.execute("UPDATE store SET data=?", (raw,))
        with self.assertRaises(ValueError):
            _open_versioned_store(self.path)
        with closing(sqlite3.connect(self.path)) as db,db:
            self.assertEqual(db.execute("SELECT data FROM store").fetchone()[0],raw)
            self.assertFalse(db.execute("SELECT 1 FROM sqlite_master WHERE name='pos_products'").fetchone())
            db.execute("UPDATE store SET data=?",(json.dumps(dict(products=self.state["products"])),))
        self.assertEqual(_open_versioned_store(self.path).login(ADMIN,"123456")["products"],self.state["products"])

    def test_csv(self):
        a=self.start()
        self.sell(a)
        dest=self.root/"sales.csv"
        self.ok(self.api.export_sales(dict(format="csv",targetPath=str(dest),cashier="Ali")))
        with dest.open(encoding="utf-8-sig",newline="") as f:
            rows=list(csv.reader(f))
        self.assertEqual((len(rows),rows[1][0]),(2,"#00001"))
