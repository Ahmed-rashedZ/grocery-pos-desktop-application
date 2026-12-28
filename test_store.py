import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from desktop import ADMIN, StoreAPI, _open_versioned_store


class StoreTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "store.sqlite"
        api = self.api = StoreAPI(self.path)
        self.assertTrue(api.setup("123456"))
        state = api.login(ADMIN, "123456")
        item = dict(id=1, name="milk", cost=3, price=5, stock=6)
        state["products"] = [item, dict(item, id=2, unit="weight", stock=2.5)]
        self.assertTrue(api.save(state))
        state["sales"] = [dict(id=1, items=[dict(item, qty=2)], user=ADMIN,
                               date=datetime.now(timezone.utc).isoformat(),
                               method="نقدي", total=10, paid=10, discount=0)]
        item["stock"] = 4
        self.assertTrue(api.save(state), api.last_save_error())

    def test_layout_is_device_local(self):
        other = StoreAPI(self.path)
        self.assertEqual(other.device_layout(), "touch")
        self.assertFalse(other.set_device_layout("fast"))
        self.assertTrue(self.api.set_device_layout("fast"))
        self.assertFalse(self.api.set_device_layout("unknown"))
        self.assertEqual(StoreAPI(self.path).device_layout(), "fast")
        self.path.with_name("device-layout.txt").write_bytes(b"\xff")
        self.assertEqual(self.api.device_layout(), "touch")

    def test_label_preferences_and_permissions(self):
        prefs = dict(price=True, store=False, size=1, a4=False, gap=0,
                     rollPrinter="Labels", sheetPrinter="Office")
        self.assertEqual(self.api.label_settings(), {})
        self.assertFalse(self.api.save_label_settings(dict(prefs, size=99)))
        self.assertTrue(self.api.save_label_settings(prefs))
        self.assertEqual(self.api.label_settings(), prefs)
        self.assertFalse(self.api.print_labels("", 40, 30)["ok"])
        self.assertFalse(self.api.print_labels("Labels", 80, 100)["ok"])
        self.api.logout()
        self.assertFalse(self.api.save_label_settings(prefs))
        self.assertFalse(self.api.print_labels("Labels", 40, 30)["ok"])
        self.assertEqual(self.api.label_settings(), {})
        state = self.api.login(ADMIN, "123456")
        self.assertNotIn("rollPrinter", state)
        self.assertEqual(self.api.label_settings(), prefs)

    def test_return(self):
        data = dict(saleId=1, productId=1, qty=1)
        result = self.api.return_item(dict(data, reason="تالف"))
        self.assertTrue(result["ok"], result)
        self.assertEqual((result["refund"], result["newStock"]), (5, 4))
        self.assertEqual(result["state"]["waste"][0]["loss"], 3)
        result = self.api.return_item(dict(data, reason="ترجيع زبون"))
        self.assertEqual(result["newStock"], 5)
        self.assertTrue(result["updatedSale"]["voided"])
        self.assertEqual(len(result["state"]["waste"]), 1)
        self.assertFalse(self.api.return_item(data)["ok"])

    def test_waste(self):
        for pid, qty in [(1, 0), (1, -1), (1, 5), (1, 0.5), (2, 0.1251)]:
            self.assertFalse(self.api.record_waste(pid, qty, "تالف")["ok"])
        result = self.api.record_waste(2, 0.125, "تالف")
        state = result["state"]
        self.assertEqual(state["products"][1]["stock"], 2.375)
        self.assertEqual(state["waste"][0]["loss"], 0.38)
        state["waste"].clear()
        self.assertFalse(self.api.save(state))
        self.api.logout()
        self.assertFalse(self.api.record_waste(1, 1, "تالف")["ok"])

    def test_shift_waste(self):
        before = self.api.record_waste(1, 1, "كسر")["state"]["waste"][0]
        self.assertIsNone(before["shiftId"])
        shift = self.api.open_shift(dict(openingCash=75, cashierName="Ali"))["shift"]
        entry = self.api.record_waste(2, 0.5, "هالك")["state"]["waste"][0]
        self.assertEqual((entry["shiftId"], entry["user"]), (shift["id"], ADMIN))
        closed = self.api.close_shift(dict(shiftId=shift["id"], actualCash=75))["shift"]
        self.assertEqual((closed["expectedCash"], closed["variance"]), (75, 0))
        after = self.api.record_waste(1, 1, "تالف")["state"]["waste"][0]
        self.assertIsNone(after["shiftId"])
        second = self.api.open_shift(dict(openingCash=10))["shift"]
        self.api.return_item(dict(saleId=1, productId=1, qty=1, reason="تالف"))
        entries = self.api.login(ADMIN, "123456")["waste"]
        self.assertEqual([w["shiftId"] for w in entries], [second["id"], None, shift["id"], None])
        self.assertEqual(entries[0]["saleId"], 1)

    @unittest.skipUnless(__import__("sys").platform == "win32", "Windows device bridge")
    @patch("desktop._installed_printers", return_value=(["Desk", "Thermal"], "Desk"))
    @patch("desktop._printer_problem", return_value="")
    def test_print_dispatch(self, problem, printers):
        import clr  # Initialize the same .NET runtime as the Windows application.
        sent = []
        settings = SimpleNamespace()
        task = SimpleNamespace(Result="Succeeded", Wait=lambda ms: True)
        def submit(job):
            sent.append(job.PrinterName)
            return task
        core = SimpleNamespace(
            Environment=SimpleNamespace(CreatePrintSettings=lambda: settings),
            PrintAsync=submit,
        )
        view = SimpleNamespace(CoreWebView2=core, Invoke=lambda action: action())
        self.api.set_window(SimpleNamespace(native=SimpleNamespace(webview=view)))
        self.assertFalse(self.api.print_receipt("Missing")["ok"])
        problem.return_value = "لا يوجد ورق"
        self.assertEqual(self.api.print_receipt("Thermal")["error"], problem.return_value)
        self.assertFalse(sent)
        problem.return_value = ""
        self.assertTrue(self.api.print_receipt("Thermal")["ok"])
        task.Result = "PrinterUnavailable"
        self.assertFalse(self.api.print_receipt()["ok"])
        task.Wait = lambda ms: False
        self.assertFalse(self.api.print_receipt("Thermal")["ok"])
        self.assertEqual(sent, ["Thermal", "Desk", "Thermal"])
        self.api.logout()
        self.assertFalse(self.api.print_receipt("Thermal")["ok"])
        self.assertEqual(len(sent), 3)

    def test_update(self):
        before = self.api.login(ADMIN, "123456")
        app = _open_versioned_store(self.path)
        self.assertEqual(app.login(ADMIN, "123456"), before)
        backup = Path(app.update_info()["backup"])
        self.assertTrue(backup.exists())
        self.assertEqual(StoreAPI(backup).login(ADMIN, "123456"), before)
        self.assertTrue(app.record_waste(1, 1, "كسر")["ok"])
        again = _open_versioned_store(self.path)
        self.assertEqual(again.update_info(), app.update_info())
        self.assertEqual(again.login(ADMIN, "123456")["products"][0]["stock"], 3)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE meta SET value='999.0.0' WHERE key='app_version'")
        with self.assertRaises(RuntimeError):
            _open_versioned_store(self.path)
