"""Private LAN transport for one NIVO inventory session. No store or sale RPCs."""
import base64
import hashlib
import hmac
import io
import ipaddress
import json
import re
import secrets
import socket
import sqlite3
import ssl
import tempfile
import threading
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import qrcode
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID


def lan_addresses():
    networks = [ipaddress.ip_network(n) for n in ('192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12')]
    try:
        addresses = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
    except OSError:
        return []
    return sorted({row[4][0] for row in addresses
                   if any(ipaddress.ip_address(row[4][0]) in n for n in networks)})


def _certificate(address):
    # Each link has a new key. Android pins this exact certificate from the QR.
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'NIVO Stock')])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=10)).not_valid_after(now + timedelta(days=2))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(address))]), False)
            .sign(key, hashes.SHA256()))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    with tempfile.TemporaryDirectory() as tmp:
        pem = Path(tmp) / 'link.pem'
        pem.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                          serialization.NoEncryption()) + cert.public_bytes(serialization.Encoding.PEM))
        context.load_cert_chain(str(pem))
    return context, cert.fingerprint(hashes.SHA256()).hex()


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Never log codes or bearer tokens.

    def do_POST(self):
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if (self.path not in ('/pair', '/sync', '/count', '/ping') or not 1 <= size <= 4096
                    or self.headers.get('Transfer-Encoding') or self.headers.get('Origin')):
                self.send_error(400)
                return
            body = json.loads(self.rfile.read(size))
            auth = self.headers.get('Authorization', '')
            if not isinstance(body, dict) or not re.fullmatch(r'Bearer [0-9a-f]{64}', auth):
                self.send_error(400)
                return
            result = self.server.link.request(self.path, auth[7:], body)
        except (ValueError, TypeError, RecursionError):
            self.send_error(400)
            return
        except Exception:
            result = {'retry': True, 'error': 'تعذّر إتمام المزامنة. حاول مجدداً'}
        raw = json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class _Server(ThreadingHTTPServer):
    allow_reuse_address = False
    request_queue_size = 15

    def process_request(self, request, client_address):
        if not self.slots.acquire(False):
            self.shutdown_request(request)
            return
        request.settimeout(10)
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            with self.context.wrap_socket(request, server_side=True) as secured:
                self.finish_request(secured, client_address)
        except OSError:
            pass
        finally:
            request.close()
            self.slots.release()


class StockLink:
    def __init__(self, store, session, address):
        self.store = store
        self.session = session
        self.devices = {}
        self.invite = None
        self.changes = 0
        self.key = secrets.token_bytes(32)
        self.deadline = time.monotonic() + 43200
        context, self.pin = _certificate(address)
        self.server = _Server((address, 0), _Handler)
        self.server.link = self
        self.server.context = context
        self.server.slots = threading.BoundedSemaphore(16)
        self.host, self.port = self.server.server_address
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        self.server.timeout = 0.5
        try:
            while self.deadline > time.monotonic():
                self.server.handle_request()
        finally:
            self.server.server_close()

    def close(self):
        self.deadline = 0
        self.devices.clear()
        self.invite = None

    def issue(self, name, category):
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 50:
            return {'error': 'اكتب اسم الموظف'}
        if category is not None and type(category) is not int:
            return {'error': 'تصنيف غير صالح'}
        token = secrets.token_hex(32)
        qr = json.dumps(dict(v=1, host=self.host, port=self.port, pin=self.pin, token=token), separators=(',', ':'))
        stream = io.BytesIO()
        qrcode.make(qr, box_size=6).save(stream, format='PNG')
        self.invite = (token, time.monotonic() + 180, name.strip(), category)
        return {'ok': True, 'qr': 'data:image/png;base64,' + base64.b64encode(stream.getvalue()).decode()}

    def status(self):
        now = time.monotonic()
        return dict(active=True, host=self.host, port=self.port, changes=self.changes,
                    invitation=bool(self.invite and self.invite[1] > now),
                    devices=[dict(id=d['id'], name=d['name'], category=d['category'], counts=d['counts'],
                                  pending=d['pending'], conflicts=d['conflicts'], online=now-d['seen'] < 32)
                             for d in self.devices.values()])

    def stamp(self, row):
        # Opaque even for a blind count. A changed balance or recount invalidates stale offline entries.
        return hmac.digest(self.key, json.dumps(row, ensure_ascii=False).encode(), 'sha256').hex()[:32]

    def stamp_for(self, line, product):
        return self.stamp([line[2], line[20], line[15], product.get('stock'), product.get('unit'),
                           product.get('boxSize'), product.get('cat'), product.get('code')])

    def catalog(self, db, device, blind):
        products = []
        for line in db.execute('''SELECT l.product_id,l.counted_at,l.recount_at,l.recount_requested,
                p.data,p.stock FROM count_lines l JOIN pos_products p ON p.id=l.product_id
                WHERE l.session_id=? ORDER BY l.product_name''', (self.session,)):
            pid, counted, recount, requested, raw, stock = line
            p = json.loads(raw)
            if p.get('hidden') or (device['category'] is not None and p.get('cat') != device['category']):
                continue
            item = dict(id=pid, name=p['name'], code=p.get('code') or '', weight=p.get('unit') == 'weight',
                        box=p.get('boxSize') or 0, done=bool(counted and not requested),
                        stamp=self.stamp([pid, counted, recount, stock, p.get('unit'), p.get('boxSize'),
                                          p.get('cat'), p.get('code')]))
            if not blind:
                item['stock'] = stock
            products.append(item)
        return products

    def request(self, route, token, body):
        api = self.store
        expired = {'expired': True, 'error': 'انتهى الربط. اطلب رمزاً جديداً من الأدمن'}
        with api._lock:
            if (api._phone_link is not self or not api._phone_admin() or time.monotonic() >= self.deadline):
                return expired
            if route == '/pair':
                if not self.invite or not secrets.compare_digest(token, self.invite[0]) or self.invite[1] <= time.monotonic():
                    return expired
                _, _, name, category = self.invite
                # An installation ID matches a slot only after a fresh one-use QR.
                # It is never a credential and never appears in the desktop device list.
                installation = body.get('installation')
                if not isinstance(installation, str) or not re.fullmatch('[a-f0-9]{32}', installation):
                    return {'error': 'حدّث تطبيق NIVO Stock إلى الإصدار 1.0.1 أو أحدث'}
                old = next((k for k, d in self.devices.items() if d['installation'] == installation), None)
                if old is None and len(self.devices) >= 10:
                    return {'error': 'وصلت إلى 10 هواتف. افصل هاتفاً قبل إضافة هاتف جديد'}
                previous = self.devices.get(old)
                device = dict(installation=installation, id=secrets.token_hex(8), name=name,
                              category=category, counts=0, pending=0, conflicts=0)
                if previous and (previous['name'], previous['category']) == (name, category):
                    device = previous.copy()
                with closing(sqlite3.connect(api._path)) as db:
                    row = db.execute("SELECT title,blind,created_at FROM count_sessions WHERE id=? AND status='open'",
                                     (self.session,)).fetchone()
                    if not row:
                        return expired
                    session = str(self.session)+'/'+row[2]
                    if 'resume' in body and body['resume'] != [session, name, category]:
                        return {'error': 'عندك عدّات معلقة. استخدم نفس الجلسة والاسم والقسم'}
                    items = self.catalog(db, device, row[1])
                # Replace the previous authorization in the same critical section.
                auth = secrets.token_hex(32)
                self.invite = None
                if old is not None:
                    del self.devices[old]
                device['seen'] = time.monotonic()
                self.devices[auth] = device
                return dict(ok=True, auth=auth, name=name, category=category, session=session,
                            title=row[0] or 'جلسة الجرد', blind=bool(row[1]), items=items)
            device = self.devices.get(token)
            if not device:
                return expired
            device['seen'] = time.monotonic()
            pending = body.get('pending')
            if type(pending) is int and 0 <= pending <= 1000000:
                device['pending'] = pending
            if route == '/count':
                pid, request_id = body.get('productId'), body.get('requestId')
                if (type(pid) is not int or not 0 < pid <= 2**53 or not isinstance(request_id, str)
                    or not re.fullmatch('[a-f0-9]{32}', request_id)
                    or not isinstance(body.get('stamp'), str) or not body['stamp'].isascii()
                    or type(body.get('qty')) not in (float, int)):
                    return {'error': 'بيانات العد غير صحيحة'}
                result = api._save_stocktake_count(dict(sessionId=self.session, productId=pid, qty=body['qty']),
                                                  (self, device, request_id, body['stamp']))
                if result.get('ok') and not result.get('duplicate'):
                    self.changes += 1
                    device['counts'] += 1
                elif result.get('conflict'):
                    device['conflicts'] += 1
                return result
            with closing(sqlite3.connect(api._path)) as db:
                row = db.execute("SELECT title,blind,created_at FROM count_sessions WHERE id=? AND status='open'",
                                 (self.session,)).fetchone()
                if not row:
                    self.close()
                    return expired
                info = dict(ok=True, title=row[0] or 'جلسة الجرد', session=str(self.session)+'/'+row[2],
                            blind=bool(row[1]), changes=self.changes)
                if route == '/sync':
                    info['items'] = self.catalog(db, device, row[1])
                return info
