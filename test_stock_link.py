import concurrent.futures
import hashlib
import http.client
import json
import secrets
import sqlite3
import ssl
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
import desktop


class LinkTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = self.root / "test.sqlite"
        self.api = desktop._open_versioned_store(self.path)
        self.addCleanup(self.api.logout)
        self.assertTrue(self.api.setup('stock314'))
        state = self.api.login(desktop.ADMIN, 'stock314')
        item = dict(id=1, code="001", name="ماء", stock=10, price=3, cost=1, boxSize=12, cat=1)
        state["products"] = [item, dict(item,id=2,code="002",name="تفاح",unit="weight",cat=2)]
        self.assertTrue(self.api.save(state))
        self.sid = self.api.create_stocktake_session(dict(title="QA",blind=True))["session"]["id"]

    def invite(self, name, cat=None):
        with patch("stock_link.lan_addresses",return_value=["127.0.0.1"]):
            res = self.api.stock_phones("issue", dict(session=self.sid,host="127.0.0.1",name=name,category=cat))
        self.assertTrue(res.get('qr','').startswith("data:image/png;base64,"),res.get('error'))
        self.link = self.api._phone_link
        return self.link.invite[0]

    def post(self, route, token, **body):
        # Trust only the temporary test certificate, never a global test CA.
        cert = ssl.get_server_certificate(("127.0.0.1",self.link.port),timeout=5)
        self.assertEqual(hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert)).hexdigest(),self.link.pin)
        context = ssl.create_default_context(cadata=cert)
        with closing(http.client.HTTPSConnection("127.0.0.1",self.link.port,timeout=8,context=context)) as client:
            client.request("POST","/"+route,json.dumps(body),{"Authorization":"Bearer "+token})
            return json.loads(client.getresponse().read())

    def connect(self, name="علي", cat=None, installation=None):
        code = self.invite(name,cat)
        token = self.post("pair",code,installation=installation or secrets.token_hex(16))["auth"]
        self.assertTrue(self.post("pair",code)["expired"])
        return token

    def test_network(self):
        token = self.connect(cat=1)
        items = self.post('sync',token)['items']
        self.assertEqual(len(items),1)
        self.assertNotIn("stock",items[0])
        self.assertNotIn("cost",items[0])
        self.assertEqual(items[0]['box'],12)
        row = dict(productId=1,stamp=items[0]['stamp'],requestId=secrets.token_hex(16),qty=8)
        self.assertFalse(self.post('count',token,**dict(row,productId=2)).get('ok'))
        self.assertFalse(self.post('count',token,**dict(row,qty=1.5)).get('ok'))
        self.assertTrue(self.post("count",token,**row)["ok"])
        self.assertTrue(self.post("count",token,**row)["duplicate"])
        self.assertTrue(self.post("count",token,**dict(row,requestId=secrets.token_hex(16)))["conflict"])
        self.assertEqual(self.api.stock_phones()["devices"][0]["counts"],1)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT stock FROM pos_products WHERE id=1").fetchone()[0],10)
            self.assertEqual(db.execute("SELECT counted_by,counted_qty_milli FROM count_lines WHERE product_id=1").fetchone(),("علي",8000))
            db.execute("UPDATE pos_products SET stock=9 WHERE id=1")
            db.commit()
        payload = dict(sessionId=self.sid, productIds=[1])
        self.assertFalse(self.api.apply_stocktake_session(payload)['ok'])
        self.api.stock_phones("stop")
        with patch.object(Path,'home',return_value=self.root):
            res = self.api.apply_stocktake_session(payload)
        self.assertTrue(res["ok"],res.get("error"))
        self.assertEqual(res["state"]["products"][0]["stock"],7)

    def test_concurrency_and_permissions(self):
        first,second = self.connect(),self.connect("نور")
        data = self.post("sync",first)['items']
        p = next(i for i in data if i['id']==2)
        def send(token):
            return self.post("count",token,productId=2,qty=0.725,requestId=secrets.token_hex(16),stamp=p['stamp'])
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            result=list(pool.map(send,[first,second]))
        self.assertEqual(sum(bool(r.get('ok')) for r in result),1)
        self.assertEqual(sum(bool(r.get('conflict')) for r in result),1)
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("UPDATE pos_products SET stock=8 WHERE id=1")
            db.commit()
        q=next(i for i in data if i['id']==1)
        self.assertTrue(self.post('count',first,productId=1,qty=7,requestId=secrets.token_hex(16),stamp=q['stamp'])['conflict'])
        device=self.api.stock_phones()['devices'][0]
        self.api.stock_phones("revoke",dict(id=device["id"]))
        self.assertTrue(self.post("ping",first)["expired"])
        self.api.logout()
        self.assertIn("error",self.api.stock_phones())
        self.assertTrue(self.link.request('/ping',second,{})['expired'])

    def test_limit_and_visible_balance(self):
        self.api.set_stocktake_blind(dict(sessionId=self.sid,blind=False))
        for n in range(10):
            token=self.connect(str(n))
        self.assertEqual(len(self.api.stock_phones()['devices']),10)
        code=self.invite("extra")
        self.assertIn("error",self.post("pair",code,installation=secrets.token_hex(16)))
        self.assertIn("stock",self.post("sync",token)['items'][0])
        self.assertFalse(self.api.cancel_stocktake_session(dict(sessionId=self.sid))["ok"])

    def test_repair_rotates_only_same_installation_at_capacity(self):
        phone=secrets.token_hex(16)
        before=self.connect("ليلى",1,phone)
        item=self.post("sync",before)["items"][0]
        self.assertTrue(self.post("count",before,productId=1,stamp=item["stamp"],
                                  requestId=secrets.token_hex(16),qty=6)["ok"])
        device=self.api.stock_phones()["devices"][0]
        other=self.connect("ليلى",1)
        for i in range(8):
            self.connect(str(i))
        code=self.invite("ليلى",1)
        self.assertIn("error",self.post("pair",code,installation=secrets.token_hex(16)))
        self.assertIn("error",self.post("pair",code,installation=phone,resume=["wrong","ليلى",1]))
        self.assertTrue(self.post("ping",before)["ok"])
        new=self.post("pair",code,installation=phone)
        self.assertTrue(new["items"][0]["done"])
        self.assertTrue(self.post("ping",before)["expired"])
        self.assertTrue(self.post("ping",other)["ok"])
        self.assertTrue(self.post("ping",new["auth"])["ok"])
        devices=self.api.stock_phones()["devices"]
        self.assertEqual(len(devices),10)
        self.assertEqual(next(d for d in devices if d["id"]==device["id"])["counts"],1)
        moved=self.connect("عمر",2,phone)
        self.assertTrue(self.post("ping",new["auth"])["expired"])
        self.assertEqual([i["id"] for i in self.post("sync",moved)["items"]],[2])
        self.assertEqual(len(self.api.stock_phones()["devices"]),10)

    def test_pending_recount_cannot_be_selected_or_applied(self):
        a=self.api
        target=dict(sessionId=self.sid,productId=1)
        self.assertTrue(a.save_stocktake_count(dict(target,qty=8))["ok"])
        self.assertTrue(a.save_stocktake_count(dict(target,productId=2,qty=1.25))["ok"])
        self.assertTrue(a.request_stocktake_recount(target)["ok"])
        row=next(r for r in a.get_stocktake_review(self.sid)["lines"] if r["productId"]==1)
        self.assertFalse(row["canApply"] or row["selected"])
        selection=dict(sessionId=self.sid,productIds=[2,1])
        self.assertFalse(a.toggle_stocktake_selection(dict(selection,selected=True))["ok"])
        with patch.object(Path,"home",return_value=self.root):
            self.assertTrue(a.apply_stocktake_session(selection)["conflict"])
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT sum(stock) FROM pos_products").fetchone()[0],20)
            self.assertEqual(db.execute("SELECT status FROM count_sessions").fetchone()[0],"open")
            self.assertEqual(db.execute("SELECT selected_for_apply FROM count_lines WHERE product_id=1").fetchone()[0],0)

    def test_desktop_recount_cannot_overwrite_phone(self):
        a=self.api
        target=dict(sessionId=self.sid,productId=1)
        saved=a.save_stocktake_count(dict(target,qty=9))["line"]
        self.assertTrue(a.request_stocktake_recount(dict(target,countRevision=saved["countRevision"]))["ok"])
        def revision():
            return next(r for r in a.get_stocktake_overview()["lines"] if r["productId"]==1)["countRevision"]
        stale=revision()
        token=self.connect("محمود",1)
        item=self.post("sync",token)["items"][0]
        self.assertTrue(self.post("count",token,productId=1,qty=6,
                                  stamp=item["stamp"],requestId=secrets.token_hex(16))["ok"])
        for mode in ("replace","add","set"):
            self.assertTrue(a.save_stocktake_count(dict(target,qty=5,mode=mode,countRevision=stale))["conflict"])
        self.assertTrue(a.save_stocktake_count(dict(target,qty=5,mode="replace"))["conflict"])
        self.assertTrue(a.request_stocktake_recount(dict(target,countRevision=stale))["conflict"])
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT counted_qty_milli,counted_by FROM count_lines WHERE product_id=1").fetchone(),(6000,"محمود"))
        a.stock_phones("stop")
        payload=dict(sessionId=self.sid,productIds=[1])
        with patch.object(Path,"home",return_value=self.root):
            self.assertTrue(a.apply_stocktake_session(dict(payload,countRevisions={"1":stale}))["conflict"])
            fresh=revision()
            self.assertNotEqual(stale,fresh)
            res=a.apply_stocktake_session(dict(payload,countRevisions={"1":fresh}))
            self.assertTrue(res["ok"],res.get("error"))
            self.assertEqual(res["state"]["products"][0]["stock"],6)
