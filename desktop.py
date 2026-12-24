import csv
import hashlib
import hmac
import io
import json
import math
import os
import re
import secrets
import sqlite3
import threading
import time
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from contextlib import closing

ADMIN = 'أدمن'
CASHIER = 'كاشير'
DEFAULT_CASHIER_PERMS = {
    'canReturn': True,
    'canDiscount': True,
    'canDebts': True,
    'canPurchases': False,
    'canReports': False,
    'canInventory': False,
}


def _gen_recovery_key():
    raw = secrets.token_hex(6).upper()
    return f'NIVO-{raw[0:4]}-{raw[4:8]}-{raw[8:12]}'


def _normalize_recovery_key(key):
    return re.sub(r'[^A-Z0-9]', '', str(key or '').upper())


def _parse_xlsx_rows(file_path):
    ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    with zipfile.ZipFile(str(file_path), 'r') as zf:
        shared = []
        if 'xl/sharedStrings.xml' in zf.namelist():
            root = ET.fromstring(zf.read('xl/sharedStrings.xml'))
            for si in root.findall('s:si', ns):
                parts = [t.text or '' for t in si.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t')]
                shared.append(''.join(parts))
        sheet_names = sorted(
            n for n in zf.namelist()
            if n.startswith('xl/worksheets/sheet') and n.endswith('.xml')
        )
        if not sheet_names:
            return [], []
        sheet_root = ET.fromstring(zf.read(sheet_names[0]))
        def col_index(cell_ref):
            letters = ''.join(ch for ch in cell_ref if ch.isalpha()).upper()
            idx = 0
            for ch in letters:
                idx = idx * 26 + (ord(ch) - ord('A') + 1)
            return max(0, idx - 1)
        matrix = []
        for row_el in sheet_root.findall('.//s:sheetData/s:row', ns):
            vals = {}
            max_col = -1
            for c_el in row_el.findall('s:c', ns):
                ref = c_el.attrib.get('r', 'A1')
                ci = col_index(ref)
                max_col = max(max_col, ci)
                t = c_el.attrib.get('t', '')
                v_el = c_el.find('s:v', ns)
                is_el = c_el.find('s:is', ns)
                val = ''
                if t == 's' and v_el is not None and v_el.text is not None:
                    si_idx = int(v_el.text)
                    val = shared[si_idx] if 0 <= si_idx < len(shared) else ''
                elif t == 'inlineStr' and is_el is not None:
                    val = ''.join(x.text or '' for x in is_el.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t'))
                elif v_el is not None and v_el.text is not None:
                    val = v_el.text
                vals[ci] = str(val).strip()
            if max_col >= 0:
                arr = [vals.get(i, '') for i in range(max_col + 1)]
                if any(arr):
                    matrix.append(arr)
        if not matrix:
            return [], []
        width = max(len(r) for r in matrix)
        headers = [(matrix[0][i] if i < len(matrix[0]) and matrix[0][i] else f'col_{i+1}') for i in range(width)]
        rows = []
        for r in matrix[1:]:
            rows.append({headers[i]: (r[i] if i < len(r) else '') for i in range(width)})
        return headers, rows


def digest(pin, salt):
    return hashlib.pbkdf2_hmac('sha256', pin.encode(), salt, 600000)


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))


def _round_qty(v):
    r = round(float(v), 3)
    return int(r) if r == int(r) else r


def _qty_milli(v):
    return round(float(v) * 1000)


def _line_cents(price, qty):
    price_cents = round(float(price) * 100)
    qty_milli = _qty_milli(qty)
    return (price_cents * qty_milli + 500) // 1000


class StoreAPI:
    def __init__(self, path):
        self._path = path
        self._role = None
        self._actor_name = ''
        self._actor_id = None
        self._permissions = dict(DEFAULT_CASHIER_PERMS)
        self._lock = threading.RLock()
        self._rev = -1
        self._retry = 0
        self._window = None
        self._pending_restore = None
        self._last_error = ''
        with closing(sqlite3.connect(path)) as db, db:
            try:
                db.execute('PRAGMA journal_mode=WAL')
                db.execute('PRAGMA synchronous=NORMAL')
            except Exception:
                pass
            db.executescript('''
                CREATE TABLE IF NOT EXISTS users(role TEXT PRIMARY KEY, salt BLOB, token BLOB);
                CREATE TABLE IF NOT EXISTS store(id INTEGER PRIMARY KEY, revision INTEGER, data TEXT);
                CREATE TABLE IF NOT EXISTS sales(
                    id INTEGER PRIMARY KEY,
                    data TEXT,
                    date_day TEXT,
                    shift_id INTEGER,
                    customer_id INTEGER,
                    method TEXT,
                    voided INTEGER DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS cashiers(
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT UNIQUE NOT NULL,
                    salt BLOB NOT NULL,
                    token BLOB NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    permissions TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
            ''')
            self._ensure_sales_schema(db)
            empty = dict(
                products=[],
                moves=[],
                expenses=[],
                name='codex',
                width=80,
                auto=False,
                lowStockThreshold=5,
                expiryAlertDays=30,
            )
            db.execute('INSERT OR IGNORE INTO store VALUES(1,0,?)', (json.dumps(empty),))

    def set_window(self, window):
        self._window = window

    def copy_text(self, text):
        """Copies text directly to the Windows clipboard via Win32 API (fallback: clip.exe)."""
        value = str(text or '')
        if not value:
            return {'ok': False, 'error': 'لا يوجد نص للنسخ'}
        try:
            import ctypes
            CF_UNICODETEXT = 13
            GMEM_MOVEABLE = 0x0002
            kernel32 = ctypes.windll.kernel32
            user32 = ctypes.windll.user32
            kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
            kernel32.GlobalAlloc.restype = ctypes.c_void_p
            kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
            kernel32.GlobalLock.restype = ctypes.c_void_p
            kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
            kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
            kernel32.GlobalFree.restype = ctypes.c_void_p
            user32.OpenClipboard.argtypes = [ctypes.c_void_p]
            user32.OpenClipboard.restype = ctypes.c_int
            user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
            user32.SetClipboardData.restype = ctypes.c_void_p
            data = (value + '\0').encode('utf-16-le')
            if not user32.OpenClipboard(None):
                raise RuntimeError('OpenClipboard failed')
            try:
                user32.EmptyClipboard()
                hmem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
                if not hmem:
                    raise RuntimeError('GlobalAlloc failed')
                ptr = kernel32.GlobalLock(hmem)
                if not ptr:
                    kernel32.GlobalFree(hmem)
                    raise RuntimeError('GlobalLock failed')
                try:
                    ctypes.memmove(ptr, data, len(data))
                finally:
                    kernel32.GlobalUnlock(hmem)
                if not user32.SetClipboardData(CF_UNICODETEXT, hmem):
                    kernel32.GlobalFree(hmem)
                    raise RuntimeError('SetClipboardData failed')
            finally:
                user32.CloseClipboard()
            return {'ok': True}
        except Exception:
            try:
                import subprocess
                subprocess.run(
                    ['clip'],
                    input=('\ufeff' + value).encode('utf-16-le'),
                    check=True,
                    creationflags=0x08000000,
                )
                return {'ok': True}
            except Exception as exc:
                return {'ok': False, 'error': str(exc)}

    def configured(self):
        with closing(sqlite3.connect(self._path)) as db:
            return bool(db.execute('SELECT 1 FROM users').fetchone())

    def _save_recovery_key(self, db, recovery_key):
        norm = _normalize_recovery_key(recovery_key)
        salt = os.urandom(16)
        tok = digest(norm, salt)
        db.execute(
            'INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)',
            ('admin_recovery', json.dumps({'salt': salt.hex(), 'token': tok.hex()})),
        )

    def _append_auth_audit(self, db, action, details, user_label=None):
        rev, state = self._read(db)
        entry = {
            'date': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
            'user': user_label or self._actor_name or self._role or 'نظام',
            'action': action,
            'details': details,
        }
        state['authAuditLog'] = [entry] + list(state.get('authAuditLog', []))[:199]
        data = {k: v for k, v in state.items() if k != 'sales'}
        db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
        if self._rev == rev:
            self._rev += 1

    def setup(self, admin_pin, cashier_pin):
        res = self.setup_with_recovery(admin_pin, cashier_pin)
        return bool(res.get('ok'))

    def setup_with_recovery(self, admin_pin, cashier_pin):
        with self._lock:
            admin_pin = str(admin_pin or '')
            cashier_pin = str(cashier_pin or '')
            if (
                self.configured()
                or not admin_pin.strip()
                or not cashier_pin.strip()
                or admin_pin == cashier_pin
                or min(len(admin_pin), len(cashier_pin)) < 4
                or max(len(admin_pin), len(cashier_pin)) > 128
            ):
                return {'ok': False, 'error': 'اختر كلمتي مرور مختلفتين (4 خانات على الأقل)'}
            recovery_key = _gen_recovery_key()
            with closing(sqlite3.connect(self._path)) as db, db:
                for role, pin in [(ADMIN, admin_pin), (CASHIER, cashier_pin)]:
                    salt = os.urandom(16)
                    db.execute('INSERT INTO users VALUES(?,?,?)', (role, salt, digest(pin, salt)))
                self._save_recovery_key(db, recovery_key)
                self._append_auth_audit(db, 'recovery_key_regenerated', 'توليد مفتاح استعادة الأدمن عند الإعداد الأول', 'نظام')
            return {'ok': True, 'recoveryKey': recovery_key}

    def has_recovery_key(self):
        with closing(sqlite3.connect(self._path)) as db:
            row = db.execute("SELECT 1 FROM meta WHERE key='admin_recovery'").fetchone()
            return bool(row)

    def regenerate_recovery_key(self):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه العملية للأدمن فقط'}
            recovery_key = _gen_recovery_key()
            with closing(sqlite3.connect(self._path)) as db, db:
                self._save_recovery_key(db, recovery_key)
                self._append_auth_audit(db, 'recovery_key_regenerated', 'توليد مفتاح استعادة جديد للأدمن')
                _, st = self._read(db)
            return {'ok': True, 'recoveryKey': recovery_key, 'state': st}

    def reset_admin_with_recovery(self, recovery_key, new_admin_pin):
        with self._lock:
            if time.monotonic() < self._retry:
                return {'ok': False, 'error': 'انتظر ثانية ثم أعد المحاولة'}
            norm = _normalize_recovery_key(recovery_key)
            new_pin = str(new_admin_pin or '')
            if not norm or len(norm) < 8:
                return {'ok': False, 'error': 'مفتاح الاستعادة غير صالح'}
            if not new_pin.strip() or len(new_pin) < 4 or len(new_pin) > 128:
                return {'ok': False, 'error': 'كلمة مرور الأدمن الجديدة يجب أن تكون 4 خانات على الأقل'}
            with closing(sqlite3.connect(self._path)) as db, db:
                row = db.execute("SELECT value FROM meta WHERE key='admin_recovery'").fetchone()
                if not row:
                    return {'ok': False, 'error': 'لا يوجد مفتاح استعادة مفعّل في قاعدة البيانات'}
                saved = json.loads(row[0])
                salt = bytes.fromhex(saved['salt'])
                token = bytes.fromhex(saved['token'])
                if not hmac.compare_digest(token, digest(norm, salt)):
                    self._retry = time.monotonic() + 1.5
                    return {'ok': False, 'error': 'مفتاح الاستعادة غير صحيح'}
                new_salt = os.urandom(16)
                db.execute('INSERT OR REPLACE INTO users VALUES(?,?,?)', (ADMIN, new_salt, digest(new_pin, new_salt)))
                self._append_auth_audit(db, 'admin_pin_reset', 'إعادة تعيين كلمة مرور الأدمن محلياً باستخدام مفتاح الاستعادة', 'استعادة الأدمن')
            return {'ok': True}

    def list_login_accounts(self):
        with closing(sqlite3.connect(self._path)) as db:
            rows = db.execute(
                'SELECT id, name FROM cashiers WHERE enabled=1 ORDER BY id ASC'
            ).fetchall()
            named = [
                {'type': 'cashier', 'id': r[0], 'name': r[1]}
                for r in rows
            ]
            if named:
                return [
                    {'type': 'admin', 'id': 'admin', 'name': ADMIN},
                    *named,
                ]
            return [
                {'type': 'admin', 'id': 'admin', 'name': ADMIN},
                {'type': 'legacy_cashier', 'id': 'cashier', 'name': CASHIER},
            ]

    def _read_cashiers(self, db):
        rows = db.execute(
            'SELECT id, name, enabled, permissions, created_at FROM cashiers ORDER BY id ASC'
        ).fetchall()
        items = []
        for r in rows:
            try:
                perms = dict(DEFAULT_CASHIER_PERMS, **json.loads(r[3] or '{}'))
            except Exception:
                perms = dict(DEFAULT_CASHIER_PERMS)
            items.append({
                'id': r[0],
                'name': r[1],
                'enabled': bool(r[2]),
                'permissions': perms,
                'createdAt': r[4],
            })
        return items

    def get_cashiers(self):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه القائمة متاحة للأدمن فقط'}
            return {'ok': True, 'cashiers': self._read_cashiers(db)}

    def save_cashier(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db, db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه العملية للأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الكاشير غير صالحة'}
            cid = payload.get('id')
            name = str(payload.get('name') or '').strip()
            pin = str(payload.get('pin') or '')
            enabled = 1 if payload.get('enabled', True) else 0
            raw_perms = payload.get('permissions') or {}
            perms = {k: bool(raw_perms.get(k, DEFAULT_CASHIER_PERMS[k])) for k in DEFAULT_CASHIER_PERMS}
            if not name or name == ADMIN:
                return {'ok': False, 'error': 'أدخل اسماً صالحاً للكاشير'}
            try:
                if cid:
                    row = db.execute('SELECT id FROM cashiers WHERE id=?', (int(cid),)).fetchone()
                    if not row:
                        return {'ok': False, 'error': 'حساب الكاشير غير موجود'}
                    if pin:
                        if not pin.strip() or len(pin) < 4 or len(pin) > 128:
                            return {'ok': False, 'error': 'كلمة المرور يجب أن تكون 4 خانات على الأقل'}
                        salt = os.urandom(16)
                        db.execute(
                            'UPDATE cashiers SET name=?, salt=?, token=?, enabled=?, permissions=? WHERE id=?',
                            (name, salt, digest(pin, salt), enabled, json.dumps(perms), int(cid)),
                        )
                    else:
                        db.execute(
                            'UPDATE cashiers SET name=?, enabled=?, permissions=? WHERE id=?',
                            (name, enabled, json.dumps(perms), int(cid)),
                        )
                    self._append_auth_audit(db, 'cashier_updated', f'تحديث حساب الكاشير: {name}')
                else:
                    if not pin.strip() or len(pin) < 4 or len(pin) > 128:
                        return {'ok': False, 'error': 'كلمة مرور الكاشير يجب أن تكون 4 خانات على الأقل'}
                    salt = os.urandom(16)
                    now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                    db.execute(
                        'INSERT INTO cashiers(name, salt, token, enabled, permissions, created_at) VALUES(?,?,?,?,?,?)',
                        (name, salt, digest(pin, salt), enabled, json.dumps(perms), now_iso),
                    )
                    self._append_auth_audit(db, 'cashier_created', f'إنشاء حساب كاشير جديد: {name}')
                items = self._read_cashiers(db)
                _, st = self._read(db)
                return {'ok': True, 'cashiers': items, 'state': st}
            except sqlite3.IntegrityError:
                return {'ok': False, 'error': 'يوجد كاشير آخر بنفس الاسم'}

    def toggle_cashier(self, cashier_id, enabled):
        with self._lock, closing(sqlite3.connect(self._path)) as db, db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه العملية للأدمن فقط'}
            row = db.execute('SELECT name FROM cashiers WHERE id=?', (int(cashier_id),)).fetchone()
            if not row:
                return {'ok': False, 'error': 'الحساب غير موجود'}
            db.execute('UPDATE cashiers SET enabled=? WHERE id=?', (1 if enabled else 0, int(cashier_id)))
            state_lbl = 'تفعيل' if enabled else 'تعطيل'
            self._append_auth_audit(db, 'cashier_toggled', f'{state_lbl} حساب الكاشير: {row[0]}')
            items = self._read_cashiers(db)
            _, st = self._read(db)
            return {'ok': True, 'cashiers': items, 'state': st}

    def delete_cashier(self, cashier_id):
        with self._lock, closing(sqlite3.connect(self._path)) as db, db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه العملية للأدمن فقط'}
            row = db.execute('SELECT name FROM cashiers WHERE id=?', (int(cashier_id),)).fetchone()
            if not row:
                return {'ok': False, 'error': 'الحساب غير موجود'}
            db.execute('DELETE FROM cashiers WHERE id=?', (int(cashier_id),))
            self._append_auth_audit(db, 'cashier_deleted', f'حذف حساب الكاشير: {row[0]}')
            items = self._read_cashiers(db)
            _, st = self._read(db)
            return {'ok': True, 'cashiers': items, 'state': st}

    def change_pins(self, admin_pin='', cashier_pin=''):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه العملية للأدمن فقط'}
            a = str(admin_pin or '')
            c = str(cashier_pin or '')
            if not a and not c:
                return {'ok': False, 'error': 'أدخل كلمة مرور جديدة واحدة على الأقل'}
            if a and (not a.strip() or len(a) < 4 or len(a) > 128):
                return {'ok': False, 'error': 'كلمة مرور الأدمن يجب أن تكون 4 خانات على الأقل'}
            if c and (not c.strip() or len(c) < 4 or len(c) > 128):
                return {'ok': False, 'error': 'كلمة مرور الكاشير يجب أن تكون 4 خانات على الأقل'}
            with closing(sqlite3.connect(self._path)) as db, db:
                rows = {
                    r[0]: (r[1], r[2])
                    for r in db.execute('SELECT role, salt, token FROM users').fetchall()
                }
                if a and c and a == c:
                    return {'ok': False, 'error': 'يجب أن تختلف كلمة مرور الأدمن عن الكاشير'}
                if a and not c and CASHIER in rows:
                    cs, ct = rows[CASHIER]
                    if hmac.compare_digest(ct, digest(a, cs)):
                        return {'ok': False, 'error': 'يجب أن تختلف كلمة مرور الأدمن عن الكاشير'}
                if c and not a and ADMIN in rows:
                    as_, at = rows[ADMIN]
                    if hmac.compare_digest(at, digest(c, as_)):
                        return {'ok': False, 'error': 'يجب أن تختلف كلمة مرور الكاشير عن الأدمن'}
                if a:
                    salt = os.urandom(16)
                    db.execute('INSERT OR REPLACE INTO users VALUES(?,?,?)', (ADMIN, salt, digest(a, salt)))
                if c:
                    salt = os.urandom(16)
                    db.execute('INSERT OR REPLACE INTO users VALUES(?,?,?)', (CASHIER, salt, digest(c, salt)))
            return {'ok': True}

    def _sale_index_tuple(self, sale):
        d = str(sale.get('date') or '')[:10]
        if len(d) != 10 or d[4:5] != '-' or d[7:8] != '-':
            d = ''
        sid = sale.get('shiftId')
        shift_id = int(sid) if isinstance(sid, int) and not isinstance(sid, bool) else None
        cid = sale.get('customerId')
        customer_id = int(cid) if isinstance(cid, int) and not isinstance(cid, bool) else None
        method = str(sale.get('method') or '')
        voided = 1 if sale.get('voided') else 0
        return d, shift_id, customer_id, method, voided

    def _ensure_sales_schema(self, db):
        cols = {r[1] for r in db.execute('PRAGMA table_info(sales)').fetchall()}
        for name, ctype in (
            ('date_day', 'TEXT'),
            ('shift_id', 'INTEGER'),
            ('customer_id', 'INTEGER'),
            ('method', 'TEXT'),
            ('voided', 'INTEGER DEFAULT 0'),
        ):
            if name not in cols:
                db.execute(f'ALTER TABLE sales ADD COLUMN {name} {ctype}')
        db.executescript('''
            CREATE INDEX IF NOT EXISTS idx_sales_day ON sales(date_day);
            CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id);
            CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customer_id);
            CREATE INDEX IF NOT EXISTS idx_sales_method_voided ON sales(method, voided);
            CREATE TABLE IF NOT EXISTS sales_daily_stats(
                date_day TEXT PRIMARY KEY,
                sales_count INTEGER NOT NULL DEFAULT 0,
                revenue_c INTEGER NOT NULL DEFAULT 0,
                cost_c INTEGER NOT NULL DEFAULT 0,
                cash_c INTEGER NOT NULL DEFAULT 0,
                card_c INTEGER NOT NULL DEFAULT 0,
                credit_sales_c INTEGER NOT NULL DEFAULT 0,
                credit_outstanding_c INTEGER NOT NULL DEFAULT 0,
                returned_c INTEGER NOT NULL DEFAULT 0
            );
        ''')
        # Backfill only legacy rows that lack indexed date_day
        pending = db.execute('SELECT id, data FROM sales WHERE date_day IS NULL').fetchall()
        if pending:
            updates = []
            for row_id, raw in pending:
                try:
                    s = json.loads(raw)
                    d, sh_id, c_id, mth, v = self._sale_index_tuple(s)
                except Exception:
                    d, sh_id, c_id, mth, v = '', None, None, '', 0
                updates.append((d, sh_id, c_id, mth, v, row_id))
            db.executemany(
                'UPDATE sales SET date_day=?, shift_id=?, customer_id=?, method=?, voided=? WHERE id=?',
                updates,
            )
        # Backfill daily stats for any date_day missing from sales_daily_stats
        missing_days = [
            r[0] for r in db.execute(
                'SELECT DISTINCT date_day FROM sales WHERE date_day IS NOT NULL AND date_day NOT IN (SELECT date_day FROM sales_daily_stats)'
            ).fetchall()
        ]
        if missing_days:
            self._rebuild_all_missing_daily_agg(db, set(missing_days))

    def _agg_sale_into(self, acc, s):
        if s.get('voided'):
            return
        acc[0] += 1  # sales_count
        tot_c = round(float(s.get('total', 0) or 0) * 100)
        acc[1] += tot_c  # revenue_c
        cost_sum = 0.0
        for it in s.get('items') or []:
            cost_sum += float(it.get('cost', 0) or 0) * float(it.get('qty', 0) or 0)
        acc[2] += round(cost_sum * 100)  # cost_c
        method = s.get('method')
        if 'cashPaid' in s or 'cardPaid' in s:
            sc = max(0, round(float(s.get('cashPaid', 0) or 0) * 100))
            sk = max(0, round(float(s.get('cardPaid', 0) or 0) * 100))
        elif method == 'بطاقة':
            sc = 0
            sk = max(0, tot_c)
        else:
            sc = max(0, tot_c)
            sk = 0
        acc[3] += sc  # cash_c
        acc[4] += sk  # card_c
        if method == 'آجل':
            acc[5] += tot_c  # credit_sales_c
            paid_c = round(float(s.get('creditPaid', 0) or 0) * 100)
            acc[6] += max(0, tot_c - paid_c)  # credit_outstanding_c
        acc[7] += round(float(s.get('returnedTotal', 0) or 0) * 100)  # returned_c

    def _rebuild_daily_agg(self, db, date_day):
        if date_day is None:
            return
        acc = [0, 0, 0, 0, 0, 0, 0, 0]
        for (raw,) in db.execute('SELECT data FROM sales WHERE date_day=?', (date_day,)):
            try:
                self._agg_sale_into(acc, json.loads(raw))
            except Exception:
                continue
        if acc[0] == 0:
            db.execute('DELETE FROM sales_daily_stats WHERE date_day=?', (date_day,))
        else:
            db.execute(
                '''INSERT OR REPLACE INTO sales_daily_stats(
                    date_day, sales_count, revenue_c, cost_c, cash_c, card_c,
                    credit_sales_c, credit_outstanding_c, returned_c
                ) VALUES (?,?,?,?,?,?,?,?,?)''',
                (date_day, *acc),
            )

    def _rebuild_all_missing_daily_agg(self, db, missing_days):
        buckets = {}
        for day_val, raw in db.execute('SELECT date_day, data FROM sales'):
            if day_val not in missing_days:
                continue
            acc = buckets.get(day_val)
            if acc is None:
                acc = [0, 0, 0, 0, 0, 0, 0, 0]
                buckets[day_val] = acc
            try:
                self._agg_sale_into(acc, json.loads(raw))
            except Exception:
                continue
        if buckets:
            db.executemany(
                '''INSERT OR REPLACE INTO sales_daily_stats(
                    date_day, sales_count, revenue_c, cost_c, cash_c, card_c,
                    credit_sales_c, credit_outstanding_c, returned_c
                ) VALUES (?,?,?,?,?,?,?,?,?)''',
                [(d, *acc) for d, acc in buckets.items() if acc[0] > 0],
            )

    def _insert_sale_row(self, db, sale):
        d, sh_id, c_id, mth, v = self._sale_index_tuple(sale)
        db.execute(
            'INSERT INTO sales(id, data, date_day, shift_id, customer_id, method, voided) VALUES (?,?,?,?,?,?,?)',
            (sale['id'], json.dumps(sale, ensure_ascii=False), d, sh_id, c_id, mth, v),
        )
        self._rebuild_daily_agg(db, d)

    def _update_sale_row(self, db, sale):
        d, sh_id, c_id, mth, v = self._sale_index_tuple(sale)
        db.execute(
            'UPDATE sales SET data=?, date_day=?, shift_id=?, customer_id=?, method=?, voided=? WHERE id=?',
            (json.dumps(sale, ensure_ascii=False), d, sh_id, c_id, mth, v, sale['id']),
        )
        self._rebuild_daily_agg(db, d)

    def _sum_daily_stats(self, db, date_from='', date_to=''):
        clauses = []
        args = []
        if date_from:
            clauses.append('date_day >= ?')
            args.append(date_from)
        if date_to:
            clauses.append('date_day <= ?')
            args.append(date_to)
        where_sql = (' WHERE ' + ' AND '.join(clauses)) if clauses else ''
        row = db.execute(
            f'''SELECT
                COALESCE(SUM(sales_count), 0),
                COALESCE(SUM(revenue_c), 0),
                COALESCE(SUM(cost_c), 0),
                COALESCE(SUM(cash_c), 0),
                COALESCE(SUM(card_c), 0),
                COALESCE(SUM(credit_sales_c), 0),
                COALESCE(SUM(credit_outstanding_c), 0),
                COALESCE(SUM(returned_c), 0)
            FROM sales_daily_stats{where_sql}''',
            tuple(args),
        ).fetchone()
        sc, rev_c, cost_c, cash_c, card_c, cr_c, cr_out_c, ret_c = [int(x or 0) for x in row]
        return {
            'salesCount': sc,
            'revenue': rev_c / 100,
            'cost': cost_c / 100,
            'grossProfit': (rev_c - cost_c) / 100,
            'cashTotal': cash_c / 100,
            'cardTotal': card_c / 100,
            'directCollectedTotal': (cash_c + card_c) / 100,
            'creditSalesTotal': cr_c / 100,
            'creditOutstandingTotal': cr_out_c / 100,
            'returnedTotal': ret_c / 100,
        }

    def get_report_sales_summary(self, params=None):
        """Returns exact full-history multi-year report totals from sales_daily_stats (<5ms)."""
        if not self._role:
            return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
        p = params if isinstance(params, dict) else {}
        date_from = str(p.get('from') or '').strip()
        date_to = str(p.get('to') or '').strip()
        today_str = datetime.now().strftime('%Y-%m-%d')
        month_start = today_str[:7] + '-01'
        with closing(sqlite3.connect(self._path)) as db:
            period_agg = self._sum_daily_stats(db, date_from, date_to)
            today_agg = self._sum_daily_stats(db, today_str, today_str)
            month_agg = self._sum_daily_stats(db, month_start, today_str)
            clauses = ['voided = 0']
            args = []
            if date_from:
                clauses.append('date_day >= ?')
                args.append(date_from)
            if date_to:
                clauses.append('date_day <= ?')
                args.append(date_to)
            where_sql = ' WHERE ' + ' AND '.join(clauses)
            period_total = int(db.execute(f'SELECT COUNT(*) FROM sales{where_sql}', tuple(args)).fetchone()[0] or 0)
            rows = db.execute(
                f'SELECT data FROM sales{where_sql} ORDER BY id DESC LIMIT 150',
                tuple(args),
            ).fetchall()
            period_sales = [json.loads(r[0]) for r in rows]
        return {
            'ok': True,
            'period': period_agg,
            'today': today_agg,
            'month': month_agg,
            'periodSales': period_sales,
            'periodSalesTotal': period_total,
        }

    def _sales_stats(self, db):
        row = db.execute('SELECT COUNT(*), COALESCE(MAX(id), 0) FROM sales').fetchone()
        return int(row[0] or 0), int(row[1] or 0) + 1

    def _load_hot_sales(self, db, state):
        from datetime import timedelta
        cutoff_day = (datetime.now() - timedelta(days=35)).strftime('%Y-%m-%d')
        open_shift_ids = [
            int(sh['id'])
            for sh in state.get('shifts', [])
            if isinstance(sh, dict) and sh.get('status') == 'open' and isinstance(sh.get('id'), int)
        ]
        # Hot working set: recent 35 days + latest 300 invoices + open shifts + active credit sales.
        # Keeps memory & IPC tiny even with 400,000+ historical invoices in SQLite.
        seen = {}
        for row_id, raw in db.execute(
            'SELECT id, data FROM sales WHERE date_day >= ?', (cutoff_day,)
        ):
            seen[row_id] = raw
        for row_id, raw in db.execute(
            'SELECT id, data FROM sales ORDER BY id DESC LIMIT 300'
        ):
            if row_id not in seen:
                seen[row_id] = raw
        for row_id, raw in db.execute(
            "SELECT id, data FROM sales WHERE method = 'آجل' AND voided = 0"
        ):
            if row_id not in seen:
                seen[row_id] = raw
        if open_shift_ids:
            placeholders = ','.join('?' for _ in open_shift_ids)
            for row_id, raw in db.execute(
                f'SELECT id, data FROM sales WHERE shift_id IN ({placeholders})',
                tuple(open_shift_ids),
            ):
                if row_id not in seen:
                    seen[row_id] = raw
        sales = [json.loads(seen[k]) for k in sorted(seen.keys(), reverse=True)]
        total_cnt, next_id = self._sales_stats(db)
        state['totalSalesCount'] = total_cnt
        state['nextSaleId'] = next_id
        return sales

    def _strip_meta(self, state):
        return {k: v for k, v in state.items() if k not in ('sales', 'totalSalesCount', 'nextSaleId')}

    def _read(self, db, all_sales=False):
        revision, data = db.execute('SELECT revision,data FROM store WHERE id=1').fetchone()
        state = json.loads(data)
        if all_sales:
            state['sales'] = [json.loads(row[0]) for row in db.execute('SELECT data FROM sales ORDER BY id DESC')]
            total_cnt, next_id = self._sales_stats(db)
            state['totalSalesCount'] = total_cnt
            state['nextSaleId'] = next_id
        else:
            state['sales'] = self._load_hot_sales(db, state)
        return revision, state

    def query_sales(self, params=None):
        """Indexed SQLite pagination/search across all historical invoices (supports 400k+ rows)."""
        if not self._role:
            return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
        p = params if isinstance(params, dict) else {}
        date_from = str(p.get('from') or '').strip()
        date_to = str(p.get('to') or '').strip()
        query_txt = str(p.get('query') or '').strip().lstrip('#')
        shift_id = p.get('shiftId')
        customer_id = p.get('customerId')
        try:
            limit = max(1, min(500, int(p.get('limit') or 100)))
            offset = max(0, int(p.get('offset') or 0))
        except Exception:
            limit, offset = 100, 0
        clauses = []
        args = []
        if date_from:
            clauses.append('date_day >= ?')
            args.append(date_from)
        if date_to:
            clauses.append('date_day <= ?')
            args.append(date_to)
        if isinstance(shift_id, int) and not isinstance(shift_id, bool):
            clauses.append('shift_id = ?')
            args.append(shift_id)
        if isinstance(customer_id, int) and not isinstance(customer_id, bool):
            clauses.append('customer_id = ?')
            args.append(customer_id)
        if query_txt:
            if query_txt.isdigit():
                clauses.append('id = ?')
                args.append(int(query_txt))
            else:
                clauses.append('data LIKE ?')
                args.append(f'%{query_txt}%')
        where_sql = (' WHERE ' + ' AND '.join(clauses)) if clauses else ''
        with closing(sqlite3.connect(self._path)) as db:
            total = int(db.execute(f'SELECT COUNT(*) FROM sales{where_sql}', tuple(args)).fetchone()[0] or 0)
            rows = db.execute(
                f'SELECT data FROM sales{where_sql} ORDER BY id DESC LIMIT ? OFFSET ?',
                tuple(args) + (limit, offset),
            ).fetchall()
            items = [json.loads(r[0]) for r in rows]
        return {'ok': True, 'items': items, 'total': total}

    def login(self, role, pin):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if time.monotonic() < self._retry:
                return None
            row = db.execute('SELECT salt,token FROM users WHERE role=?', (role,)).fetchone()
            if not row or not hmac.compare_digest(row[1], digest(pin, row[0])):
                self._retry = time.monotonic() + 1
                return None
            self._role = role
            self._actor_name = role
            self._actor_id = None
            self._permissions = (
                {k: True for k in DEFAULT_CASHIER_PERMS}
                if role == ADMIN
                else dict(DEFAULT_CASHIER_PERMS)
            )
            self._rev, state = self._read(db)
            return state

    def login_account(self, account_type, identifier, pin):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if time.monotonic() < self._retry:
                return {'ok': False, 'error': 'انتظر ثانية ثم أعد المحاولة'}
            pin = str(pin or '')
            if account_type == 'cashier':
                row = db.execute(
                    'SELECT id, name, salt, token, enabled, permissions FROM cashiers WHERE id=?',
                    (int(identifier),),
                ).fetchone()
                if not row:
                    return {'ok': False, 'error': 'الحساب غير موجود'}
                if not row[4]:
                    return {'ok': False, 'error': 'هذا الحساب معطّل حالياً من قبل الأدمن'}
                if not hmac.compare_digest(row[3], digest(pin, row[2])):
                    self._retry = time.monotonic() + 1
                    return {'ok': False, 'error': 'كلمة المرور غير صحيحة'}
                try:
                    perms = dict(DEFAULT_CASHIER_PERMS, **json.loads(row[5] or '{}'))
                except Exception:
                    perms = dict(DEFAULT_CASHIER_PERMS)
                self._role = CASHIER
                self._actor_id = row[0]
                self._actor_name = row[1]
                self._permissions = perms
                self._rev, state = self._read(db)
                return {'ok': True, 'role': CASHIER, 'actorName': row[1], 'permissions': perms, 'state': state}
            role = ADMIN if account_type == 'admin' else CASHIER
            st = self.login(role, pin)
            if st is None:
                return {'ok': False, 'error': 'كلمة المرور غير صحيحة'}
            return {'ok': True, 'role': role, 'actorName': role, 'permissions': self._permissions, 'state': st}

    def logout(self):
        with self._lock:
            self._role = None
            self._actor_name = ''
            self._actor_id = None
            self._permissions = dict(DEFAULT_CASHIER_PERMS)
            self._rev = -1

    def last_save_error(self):
        return self._last_error

    def _sale(self, old, sale):
        expected_id = old.get('nextSaleId', len(old['sales']) + 1)
        if sale['id'] != expected_id:
            self._last_error = 'رقم الفاتورة غير متطابق مع السجل — أعد تحميل البيانات'
            return False
        if sale['user'] != self._role:
            self._last_error = 'صلاحية المستخدم غير مطابقة للحساب المفتوح'
            return False
        if not sale['items'] or sale.get('voided'):
            self._last_error = 'لا توجد أصناف صالحة في الفاتورة'
            return False
        products = {p['id']: p for p in old['products'] if not p.get('hidden')}
        subtotal = 0
        for line in sale['items']:
            p = products.pop(line['id'], None)
            qty = line['qty']
            if p is None:
                self._last_error = f'الصنف "{line.get("name", line.get("id"))}" غير موجود أو مخفي'
                return False
            if line != dict(p, qty=qty):
                self._last_error = f'بيانات الصنف "{p.get("name", p.get("id"))}" تغيّرت — أعد فتح الشاشة'
                return False
            if p.get('unit') == 'weight':
                if not _is_num(qty) or qty <= 0 or qty != qty:
                    self._last_error = f'الوزن غير صالح للصنف "{p.get("name")}"'
                    return False
                qty_m = _qty_milli(qty)
                if abs(float(qty) * 1000 - qty_m) > 1e-5:
                    self._last_error = f'الوزن للصنف "{p.get("name")}" يتجاوز 3 خانات عشرية'
                    return False
                stock_m = _qty_milli(p['stock'])
                if qty_m <= 0 or qty_m > stock_m:
                    self._last_error = f'الكمية المطلوبة من "{p.get("name")}" أكبر من المتوفر ({p["stock"]})'
                    return False
                p['stock'] = _round_qty((stock_m - qty_m) / 1000)
            else:
                if type(qty) is not int or not 0 < qty <= p['stock']:
                    self._last_error = f'الكمية المطلوبة من "{p.get("name")}" أكبر من المتوفر ({p["stock"]})'
                    return False
                p['stock'] -= qty
            subtotal += _line_cents(p['price'], qty)
        if not (0 <= sale['discount'] <= subtotal/100 and sale['method'] in ('نقدي', 'بطاقة', 'مقسم', 'آجل')):
            self._last_error = 'قيمة الخصم أو طريقة الدفع غير صالحة'
            return False
        total_cents = round(sale['total'] * 100)
        if subtotal - round(sale['discount'] * 100) != total_cents:
            self._last_error = 'إجمالي الفاتورة غير مطابق لمجموع الأصناف والخصم'
            return False
        if sale['method'] == 'آجل':
            cid = sale.get('customerId')
            customers = old.get('customers', [])
            cust = next((c for c in customers if c.get('id') == cid), None)
            if not cust:
                self._last_error = 'الزبون المحدد للفاتورة الآجلة غير موجود'
                return False
            if (
                round(float(sale.get('cashPaid', 0) or 0) * 100) != 0
                or round(float(sale.get('cardPaid', 0) or 0) * 100) != 0
                or round(float(sale.get('creditPaid', 0) or 0) * 100) != 0
                or round(float(sale.get('paid', 0) or 0) * 100) != 0
            ):
                self._last_error = 'بيانات الدفع للفاتورة الآجلة غير صالحة'
                return False
        else:
            if sale['paid'] < sale['total']:
                self._last_error = 'المبلغ المدفوع أقل من إجمالي الفاتورة'
                return False
        if sale['method'] == 'مقسم':
            cash_paid = sale.get('cashPaid')
            card_paid = sale.get('cardPaid')
            if not isinstance(cash_paid, (int, float)) or not isinstance(card_paid, (int, float)):
                self._last_error = 'تفاصيل الدفع المقسم غير صالحة'
                return False
            if cash_paid < 0 or card_paid < 0 or round(cash_paid * 100) + round(card_paid * 100) != total_cents:
                self._last_error = 'مجموع الكاش والبطاقة لا يساوي إجمالي الفاتورة'
                return False
            cash_received = sale.get('cashReceived', cash_paid)
            if not isinstance(cash_received, (int, float)) or round(cash_received * 100) + round(card_paid * 100) != round(sale['paid'] * 100):
                self._last_error = 'المبلغ المستلم لا يطابق تفاصيل الدفع المقسم'
                return False
        shift_id = sale.get('shiftId')
        if shift_id is not None:
            shifts = old.get('shifts', [])
            sh = next((x for x in shifts if x.get('id') == shift_id), None)
            if not sh or sh.get('status') != 'open' or sh.get('user') != self._role:
                self._last_error = 'الوردية المرتبطة بالفاتورة غير مفتوحة أو لا تخص حسابك'
                return False
        old['sales'].insert(0, sale)
        return True

    def _calc_shift_metrics(self, shift, sales, expenses, debt_payments=None, purchases=None):
        def _cents(v):
            return round(float(v) * 100)

        opened_dt = datetime.fromisoformat(str(shift['openedAt']).replace('Z', '+00:00'))
        if opened_dt.tzinfo is None:
            opened_dt = opened_dt.replace(tzinfo=timezone.utc)
        closed_raw = shift.get('closedAt')
        if closed_raw:
            closed_dt = datetime.fromisoformat(str(closed_raw).replace('Z', '+00:00'))
            if closed_dt.tzinfo is None:
                closed_dt = closed_dt.replace(tzinfo=timezone.utc)
        else:
            closed_dt = datetime.now(timezone.utc)

        def _in_window(ts_str):
            try:
                dt = datetime.fromisoformat(str(ts_str).replace('Z', '+00:00'))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                return opened_dt <= dt <= closed_dt
            except Exception:
                return False

        sales_count = 0
        cash_c = 0
        card_c = 0
        split_cash_c = 0
        split_card_c = 0
        refund_cash_c = 0
        for s in sales:
            if 'shiftId' in s and s['shiftId'] is not None:
                match = s['shiftId'] == shift['id']
            else:
                match = s.get('user') == shift.get('user') and _in_window(s.get('date', ''))
            if not match:
                continue
            for r in s.get('returns', []) or []:
                rc = float(r.get('refundCash', 0) or 0)
                if rc > 0:
                    refund_cash_c += _cents(rc)
            if s.get('voided'):
                continue
            sales_count += 1
            if 'cashPaid' in s or 'cardPaid' in s:
                sc = max(0, _cents(s.get('cashPaid', 0) or 0))
                sk = max(0, _cents(s.get('cardPaid', 0) or 0))
            elif s.get('method') == 'بطاقة':
                sc = 0
                sk = max(0, _cents(s.get('total', 0) or 0))
            else:
                sc = max(0, _cents(s.get('total', 0) or 0))
                sk = 0
            cash_c += sc
            card_c += sk
            if s.get('method') == 'مقسم':
                split_cash_c += sc
                split_card_c += sk

        exp_c = 0
        for e in expenses or []:
            if e.get('purchaseId') is not None or e.get('category') == 'مشتريات جملة':
                continue
            if 'shiftId' in e and e['shiftId'] is not None:
                match = e['shiftId'] == shift['id']
            else:
                match = bool(e.get('createdAt')) and _in_window(e.get('createdAt'))
            if not match:
                continue
            if (e.get('paymentMethod') or 'cash') != 'cash':
                continue
            amt = float(e.get('amount', 0) or 0)
            if amt > 0:
                exp_c += _cents(amt)

        pur_cash_c = 0
        for inv in purchases or []:
            for pp in inv.get('payments') or []:
                if not pp.get('fromDrawer') or pp.get('method') != 'cash':
                    continue
                if 'shiftId' in pp and pp['shiftId'] is not None:
                    match = pp['shiftId'] == shift['id']
                else:
                    match = bool(pp.get('date')) and _in_window(pp.get('date'))
                if not match:
                    continue
                amt = float(pp.get('amount', 0) or 0)
                if amt > 0:
                    pur_cash_c += _cents(amt)

        debt_cash_c = 0
        debt_card_c = 0
        for dp in debt_payments or []:
            if 'shiftId' in dp and dp['shiftId'] is not None:
                match = dp['shiftId'] == shift['id']
            else:
                match = dp.get('user') == shift.get('user') and _in_window(dp.get('date', ''))
            if not match:
                continue
            amt = float(dp.get('amount', 0) or 0)
            if amt <= 0:
                continue
            if dp.get('method') == 'cash':
                debt_cash_c += _cents(amt)
            else:
                debt_card_c += _cents(amt)

        open_c = _cents(shift.get('openingCash', 0) or 0)
        expected_c = open_c + cash_c + debt_cash_c - exp_c - pur_cash_c
        return {
            'salesCount': sales_count,
            'cashSales': cash_c / 100,
            'cardSales': card_c / 100,
            'splitCashSales': split_cash_c / 100,
            'splitCardSales': split_card_c / 100,
            'cashRefunds': refund_cash_c / 100,
            'cashExpenses': exp_c / 100,
            'cashPurchases': pur_cash_c / 100,
            'debtCashCollected': debt_cash_c / 100,
            'debtCardCollected': debt_card_c / 100,
            'expectedCash': expected_c / 100,
        }

    def open_shift(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الوردية غير صالحة'}
            opening = payload.get('openingCash', 0)
            cashier_name = str(payload.get('cashierName') or self._role).strip() or self._role
            if not _is_num(opening) or opening < 0 or opening != opening:
                return {'ok': False, 'error': 'أدخل رصيداً افتتاحياً صحيحاً (0 أو أكثر)'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                shifts = list(state.get('shifts', []))
                existing_open = next((s for s in shifts if s.get('status') == 'open'), None)
                if existing_open:
                    owner = str(existing_open.get('cashierName') or existing_open.get('user') or 'كاشير').strip()
                    sh_type_map = {'morning': 'صباحية', 'evening': 'مسائية', 'daily': 'يومية'}
                    t_lbl = sh_type_map.get(existing_open.get('shiftType'), '')
                    t_part = f' ({t_lbl})' if t_lbl else ''
                    db.rollback()
                    return {
                        'ok': False,
                        'error': f'لا يمكن فتح وردية جديدة حالياً: توجد وردية مفتوحة رقم #{existing_open.get("id")}{t_part} باسم "{owner}". يرجى إغلاقها أولاً أو التواصل مع الأدمن.',
                        'openShift': existing_open,
                    }
                new_id = max((int(s.get('id', 0)) for s in shifts), default=0) + 1
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                shift_type = str(payload.get('shiftType') or 'daily')
                if shift_type not in ('morning', 'evening', 'daily'):
                    shift_type = 'daily'
                shift = {
                    'id': new_id,
                    'user': self._role,
                    'cashierName': cashier_name,
                    'shiftType': shift_type,
                    'openedAt': now_iso,
                    'openingCash': round(float(opening) * 100) / 100,
                    'status': 'open',
                }
                state['shifts'] = [shift] + shifts
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'shift': shift}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر فتح الوردية: ' + str(exc)}

    def add_shift_expense(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات المصروف غير صالحة'}
            shift_id = payload.get('shiftId')
            title = str(payload.get('title') or '').strip()
            amount = payload.get('amount')
            category = str(payload.get('category') or 'مشتريات تشغيلية').strip() or 'مشتريات تشغيلية'
            note = str(payload.get('note') or '').strip()
            if type(shift_id) is not int or not title or not _is_num(amount) or amount <= 0 or amount != amount:
                return {'ok': False, 'error': 'تحقق من بيان ومبلغ المصروف'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                shifts = state.get('shifts', [])
                sh = next((s for s in shifts if s.get('id') == shift_id), None)
                if not sh or sh.get('status') != 'open' or (self._role != ADMIN and sh.get('user') != self._role):
                    db.rollback()
                    return {'ok': False, 'error': 'الوردية غير مفتوحة'}
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                expense = {
                    'id': int(time.time() * 1000),
                    'title': title,
                    'amount': round(float(amount) * 100) / 100,
                    'category': category,
                    'date': datetime.now().strftime('%Y-%m-%d'),
                    'user': self._role,
                    'createdAt': now_iso,
                    'shiftId': shift_id,
                    'paymentMethod': 'cash',
                }
                if note:
                    expense['note'] = note
                state['expenses'] = [expense] + list(state.get('expenses', []))
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'expense': expense}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر حفظ المصروف: ' + str(exc)}

    def close_shift(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات التصكير غير صالحة'}
            shift_id = payload.get('shiftId')
            actual = payload.get('actualCash')
            note = str(payload.get('note') or '').strip()
            if type(shift_id) is not int or not _is_num(actual) or actual < 0 or actual != actual:
                return {'ok': False, 'error': 'أدخل النقد الفعلي المعدود (0 أو أكثر)'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                shifts = list(state.get('shifts', []))
                idx = next((i for i, s in enumerate(shifts) if s.get('id') == shift_id), None)
                if idx is None:
                    db.rollback()
                    return {'ok': False, 'error': 'الوردية غير موجودة'}
                target = dict(shifts[idx])
                if target.get('status') == 'closed':
                    db.rollback()
                    return {'ok': False, 'error': 'الوردية مغلقة بالفعل'}
                actor_label = str(self._actor_name or self._role or '').strip()
                target_label = str(target.get('cashierName') or target.get('user') or '').strip()
                is_other_owner = (
                    target.get('user') != self._role
                    or (target.get('user') != ADMIN and bool(actor_label) and target_label != actor_label)
                )
                if is_other_owner and self._role != ADMIN:
                    db.rollback()
                    return {'ok': False, 'error': f'لا يمكنك إغلاق وردية الكاشير "{target_label}" (#{target.get("id")}). يرجى التواصل مع الأدمن.'}
                closed_at = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                target['closedAt'] = closed_at
                m = self._calc_shift_metrics(
                    target,
                    state['sales'],
                    state.get('expenses', []),
                    state.get('debtPayments', []),
                    state.get('purchases', []),
                )
                actual_val = round(float(actual) * 100) / 100
                variance_val = round((actual_val - m['expectedCash']) * 100) / 100
                force_closed = bool(self._role == ADMIN and is_other_owner)
                target.update(m)
                target['status'] = 'closed'
                target['actualCash'] = actual_val
                target['variance'] = variance_val
                if actor_label:
                    target['closedBy'] = actor_label
                if note:
                    target['note'] = note
                if force_closed:
                    force_reason = note or 'تصكير إجباري بواسطة الأدمن'
                    target['forceClosed'] = True
                    target['forceCloseReason'] = force_reason
                    audit_entry = {
                        'date': closed_at,
                        'user': actor_label or ADMIN,
                        'action': 'shift_force_closed',
                        'details': f'تصكير إجباري للوردية #{target.get("id")} (الكاشير: {target_label}) • المتوقع: {m["expectedCash"]:.2f} • الفعلي: {actual_val:.2f} • السبب: {force_reason}',
                    }
                    state['authAuditLog'] = [audit_entry] + list(state.get('authAuditLog', []))[:199]
                shifts[idx] = target
                state['shifts'] = shifts
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'shift': target}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر إغلاق الوردية: ' + str(exc)}

    def edit_closed_shift(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'تعديل وردية مغلقة متاح للأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات التعديل غير صالحة'}
            shift_id = payload.get('shiftId')
            actual = payload.get('actualCash')
            reason = str(payload.get('reason') or '').strip()
            note = str(payload.get('note') or '').strip()
            if len(reason) < 3:
                return {'ok': False, 'error': 'يجب إدخال سبب واضح للتعديل (3 أحرف على الأقل)'}
            if type(shift_id) is not int or not _is_num(actual) or actual < 0 or actual != actual:
                return {'ok': False, 'error': 'أدخل النقد الفعلي المعدود (0 أو أكثر)'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                shifts = list(state.get('shifts', []))
                idx = next((i for i, s in enumerate(shifts) if s.get('id') == shift_id), None)
                if idx is None:
                    db.rollback()
                    return {'ok': False, 'error': 'الوردية غير موجودة'}
                target = dict(shifts[idx])
                if target.get('status') != 'closed':
                    db.rollback()
                    return {'ok': False, 'error': 'هذه الوردية لا تزال مفتوحة'}
                expected = float(target.get('expectedCash', 0) or 0)
                prev_actual = float(target.get('actualCash', 0) or 0)
                prev_var = float(target.get('variance', prev_actual - expected) or 0)
                new_actual = round(float(actual) * 100) / 100
                new_var = round((new_actual - expected) * 100) / 100
                log_entry = {
                    'date': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
                    'user': self._role,
                    'reason': reason,
                    'previousActualCash': prev_actual,
                    'newActualCash': new_actual,
                    'previousVariance': prev_var,
                    'newVariance': new_var,
                }
                target['actualCash'] = new_actual
                target['variance'] = new_var
                if note:
                    target['note'] = note
                target['editLog'] = list(target.get('editLog', [])) + [log_entry]
                shifts[idx] = target
                state['shifts'] = shifts
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'shift': target}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر تعديل الوردية: ' + str(exc)}

    def add_customer(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الزبون غير صالحة'}
            name = str(payload.get('name') or '').strip()
            phone = str(payload.get('phone') or '').strip()
            note = str(payload.get('note') or '').strip()
            if not name:
                return {'ok': False, 'error': 'أدخل اسم الزبون'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                customers = list(state.get('customers', []))
                new_id = max((int(c.get('id', 0)) for c in customers), default=0) + 1
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                customer = {
                    'id': new_id,
                    'name': name,
                    'phone': phone,
                    'createdAt': now_iso,
                }
                if note:
                    customer['note'] = note
                state['customers'] = [customer] + customers
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'customer': customer}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر إضافة الزبون: ' + str(exc)}

    def record_debt_payment(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الدفعة غير صالحة'}
            customer_id = payload.get('customerId')
            amount = payload.get('amount')
            method = str(payload.get('method') or 'cash')
            sale_id = payload.get('saleId')
            shift_id = payload.get('shiftId')
            note = str(payload.get('note') or '').strip()
            if type(customer_id) is not int or method not in ('cash', 'card'):
                return {'ok': False, 'error': 'تحقق من الزبون وطريقة الدفع'}
            if not _is_num(amount) or amount <= 0 or amount != amount:
                return {'ok': False, 'error': 'أدخل مبلغاً صحيحاً أكبر من صفر'}
            amount_c = round(float(amount) * 100)
            if amount_c <= 0:
                return {'ok': False, 'error': 'أدخل مبلغاً صحيحاً أكبر من صفر'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                customer = next((c for c in state.get('customers', []) if c.get('id') == customer_id), None)
                if not customer:
                    db.rollback()
                    return {'ok': False, 'error': 'الزبون غير موجود'}
                active_shift_id = None
                if shift_id is not None:
                    sh = next((x for x in state.get('shifts', []) if x.get('id') == shift_id), None)
                    if sh and sh.get('status') == 'open':
                        active_shift_id = sh['id']
                else:
                    sh = next((x for x in state.get('shifts', []) if x.get('status') == 'open' and x.get('user') == self._role), None)
                    if sh:
                        active_shift_id = sh['id']

                candidates = []
                for s in state['sales']:
                    if s.get('voided') or s.get('method') != 'آجل' or s.get('customerId') != customer_id:
                        continue
                    if sale_id is not None and s.get('id') != sale_id:
                        continue
                    tot_c = max(0, round(float(s.get('total', 0) or 0) * 100))
                    paid_c = min(tot_c, max(0, round(float(s.get('creditPaid', 0) or 0) * 100)))
                    rem_c = tot_c - paid_c
                    if rem_c > 0:
                        candidates.append((s, paid_c, rem_c))
                candidates.sort(key=lambda item: int(item[0]['id']))
                total_rem_c = sum(x[2] for x in candidates)
                if total_rem_c <= 0:
                    db.rollback()
                    return {'ok': False, 'error': 'لا توجد ذمم متبقية مستحقة للسداد'}
                if amount_c > total_rem_c:
                    db.rollback()
                    return {'ok': False, 'error': f'المبلغ يتجاوز الرصيد المتبقي ({total_rem_c / 100:.2f} د.ل)'}

                left_c = amount_c
                allocations = []
                for s, paid_c, rem_c in candidates:
                    if left_c <= 0:
                        break
                    take_c = min(left_c, rem_c)
                    new_paid = (paid_c + take_c) / 100
                    s['creditPaid'] = new_paid
                    s['paid'] = new_paid
                    self._update_sale_row(db, s)
                    allocations.append({'saleId': s['id'], 'amount': take_c / 100})
                    left_c -= take_c

                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                payment = {
                    'id': int(time.time() * 1000),
                    'date': now_iso,
                    'user': self._role,
                    'customerId': customer_id,
                    'customerName': customer['name'],
                    'amount': amount_c / 100,
                    'method': method,
                    'allocations': allocations,
                }
                if active_shift_id is not None:
                    payment['shiftId'] = active_shift_id
                if note:
                    payment['note'] = note
                state['debtPayments'] = [payment] + list(state.get('debtPayments', []))
                data = self._strip_meta(state)
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                state['sales'] = self._load_hot_sales(db, state)
                return {'ok': True, 'state': state, 'payment': payment}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر تسجيل الدفعة: ' + str(exc)}

    def _sync_closed_shift_after_debt_change(self, state, shift_id, reason, now_iso):
        if shift_id is None:
            return
        shifts = list(state.get('shifts', []))
        idx = next((i for i, x in enumerate(shifts) if x.get('id') == shift_id), None)
        if idx is None or shifts[idx].get('status') != 'closed':
            return
        sh = dict(shifts[idx])
        prev_actual = float(sh.get('actualCash', 0) or 0)
        prev_var = float(sh.get('variance', prev_actual - float(sh.get('expectedCash', 0) or 0)) or 0)
        m = self._calc_shift_metrics(
            sh,
            state['sales'],
            state.get('expenses', []),
            state.get('debtPayments', []),
            state.get('purchases', []),
        )
        sh.update(m)
        new_var = round((prev_actual - m['expectedCash']) * 100) / 100
        sh['variance'] = new_var
        sh['editLog'] = list(sh.get('editLog', [])) + [{
            'date': now_iso,
            'user': self._role,
            'reason': f'تعديل/حذف دفعة دين: {reason}',
            'previousActualCash': prev_actual,
            'newActualCash': prev_actual,
            'previousVariance': prev_var,
            'newVariance': new_var,
        }]
        shifts[idx] = sh
        state['shifts'] = shifts

    def create_credit_sale(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الفاتورة الآجلة غير صالحة'}
            sale = payload.get('sale')
            initial_paid = payload.get('initialPaid', 0)
            initial_method = str(payload.get('initialMethod') or 'cash')
            if not isinstance(sale, dict) or sale.get('method') != 'آجل':
                return {'ok': False, 'error': 'نوع الفاتورة يجب أن يكون آجلاً'}
            if initial_method not in ('cash', 'card'):
                return {'ok': False, 'error': 'وسيلة الدفع الأولية غير صالحة'}
            if not _is_num(initial_paid) or initial_paid != initial_paid or initial_paid < 0:
                return {'ok': False, 'error': 'المبلغ المدفوع الآن لا يمكن أن يكون سالباً'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, old = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                # Validate base sale with zero initial cash/card/creditPaid first using _sale
                base_sale = dict(sale)
                base_sale['cashPaid'] = 0
                base_sale['cardPaid'] = 0
                base_sale['cashReceived'] = 0
                base_sale['creditPaid'] = 0
                base_sale['paid'] = 0
                if not self._sale(old, base_sale):
                    db.rollback()
                    return {'ok': False, 'error': 'تعذّر التحقق من بنود الفاتورة أو الرصيد أو الزبون أو الوردية'}

                saved_sale = old['sales'][0]
                total_c = round(float(saved_sale['total']) * 100)
                init_c = round(float(initial_paid) * 100)
                if init_c > total_c:
                    db.rollback()
                    return {'ok': False, 'error': f'المبلغ المدفوع الآن ({init_c / 100:.2f} د.ل) يتجاوز إجمالي الفاتورة ({total_c / 100:.2f} د.ل)'}

                customer = next((c for c in old.get('customers', []) if c.get('id') == saved_sale.get('customerId')), None)
                if not customer:
                    db.rollback()
                    return {'ok': False, 'error': 'الزبون غير موجود'}
                saved_sale['customerName'] = customer['name']
                init_val = init_c / 100
                saved_sale['creditPaid'] = init_val
                saved_sale['paid'] = init_val

                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                payment = None
                if init_c > 0:
                    shift_id = saved_sale.get('shiftId')
                    if shift_id is None:
                        sh = next((x for x in old.get('shifts', []) if x.get('status') == 'open' and x.get('user') == self._role), None)
                        shift_id = sh['id'] if sh else None
                    payment = {
                        'id': int(time.time() * 1000),
                        'date': now_iso,
                        'user': self._role,
                        'customerId': customer['id'],
                        'customerName': customer['name'],
                        'amount': init_val,
                        'method': initial_method,
                        'note': f"دفعة أولية مع الفاتورة #{str(saved_sale['id']).zfill(5)}",
                        'allocations': [{'saleId': saved_sale['id'], 'amount': init_val}],
                    }
                    if shift_id is not None:
                        payment['shiftId'] = shift_id
                    old['debtPayments'] = [payment] + list(old.get('debtPayments', []))
                    audit_entry = {
                        'date': now_iso,
                        'user': self._role,
                        'action': 'initial',
                        'customerId': customer['id'],
                        'customerName': customer['name'],
                        'paymentId': payment['id'],
                        'reason': f"دفعة أولية عند تسجيل الفاتورة الآجلة #{str(saved_sale['id']).zfill(5)}",
                        'newAmount': init_val,
                        'newMethod': initial_method,
                        'affectedSales': [saved_sale['id']],
                    }
                    if shift_id is not None:
                        audit_entry['shiftId'] = shift_id
                    old['debtAuditLog'] = [audit_entry] + list(old.get('debtAuditLog', []))

                self._insert_sale_row(db, saved_sale)
                data = self._strip_meta(old)
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                old['sales'] = self._load_hot_sales(db, old)
                return {'ok': True, 'state': old, 'sale': saved_sale, 'payment': payment}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر حفظ الفاتورة الآجلة: ' + str(exc)}

    def edit_debt_payment(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'تعديل الدفعات السابقة متاح لحساب الأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات التعديل غير صالحة'}
            payment_id = payload.get('paymentId')
            new_amount = payload.get('amount')
            new_method = str(payload.get('method') or 'cash')
            note = str(payload.get('note') or '').strip()
            reason = str(payload.get('reason') or '').strip()
            if len(reason) < 3:
                return {'ok': False, 'error': 'يجب إدخال سبب التعديل (3 أحرف على الأقل)'}
            if type(payment_id) is not int or new_method not in ('cash', 'card'):
                return {'ok': False, 'error': 'تحقق من معرّف الدفعة ووسيلة الدفع'}
            if not _is_num(new_amount) or new_amount <= 0 or new_amount != new_amount:
                return {'ok': False, 'error': 'أدخل مبلغاً صحيحاً أكبر من صفر'}
            new_amount_c = round(float(new_amount) * 100)
            if new_amount_c <= 0:
                return {'ok': False, 'error': 'أدخل مبلغاً صحيحاً أكبر من صفر'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                payments = list(state.get('debtPayments', []))
                idx = next((i for i, p in enumerate(payments) if p.get('id') == payment_id), None)
                if idx is None:
                    db.rollback()
                    return {'ok': False, 'error': 'الدفعة غير موجودة'}
                target = dict(payments[idx])
                prev_allocs = list(target.get('allocations', []))
                prev_sale_ids = [a['saleId'] for a in prev_allocs]
                sales_by_id = {s['id']: s for s in state['sales']}

                # Roll back old allocations
                touched_ids = set()
                for a in prev_allocs:
                    s = sales_by_id.get(a['saleId'])
                    if not s:
                        continue
                    prev_c = round(float(s.get('creditPaid', 0) or 0) * 100)
                    back_c = round(float(a.get('amount', 0) or 0) * 100)
                    nv = max(0, prev_c - back_c) / 100
                    s['creditPaid'] = nv
                    s['paid'] = nv
                    touched_ids.add(s['id'])

                # Re-allocate across previously allocated invoices first, then other unpaid invoices
                candidates = []
                for s in state['sales']:
                    if s.get('voided') or s.get('method') != 'آجل' or s.get('customerId') != target.get('customerId'):
                        continue
                    tot_c = max(0, round(float(s.get('total', 0) or 0) * 100))
                    paid_c = min(tot_c, max(0, round(float(s.get('creditPaid', 0) or 0) * 100)))
                    rem_c = tot_c - paid_c
                    if rem_c > 0:
                        candidates.append((s, paid_c, rem_c))
                candidates.sort(key=lambda item: (0 if item[0]['id'] in prev_sale_ids else 1, int(item[0]['id'])))
                max_rem_c = sum(x[2] for x in candidates)
                if new_amount_c > max_rem_c:
                    db.rollback()
                    return {'ok': False, 'error': f'المبلغ الجديد يتجاوز إجمالي المستحق على الفواتير ({max_rem_c / 100:.2f} د.ل)'}

                left_c = new_amount_c
                new_allocs = []
                for s, paid_c, rem_c in candidates:
                    if left_c <= 0:
                        break
                    take_c = min(left_c, rem_c)
                    nv = (paid_c + take_c) / 100
                    s['creditPaid'] = nv
                    s['paid'] = nv
                    touched_ids.add(s['id'])
                    new_allocs.append({'saleId': s['id'], 'amount': take_c / 100})
                    left_c -= take_c

                for sid in touched_ids:
                    s = sales_by_id[sid]
                    self._update_sale_row(db, s)

                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                prev_amount = float(target.get('amount', 0) or 0)
                prev_method = str(target.get('method', 'cash'))
                target['editLog'] = list(target.get('editLog', [])) + [{
                    'date': now_iso,
                    'user': self._role,
                    'reason': reason,
                    'previousAmount': prev_amount,
                    'newAmount': new_amount_c / 100,
                    'previousMethod': prev_method,
                    'newMethod': new_method,
                }]
                target['amount'] = new_amount_c / 100
                target['method'] = new_method
                target['allocations'] = new_allocs
                if note:
                    target['note'] = note
                payments[idx] = target
                state['debtPayments'] = payments

                audit_entry = {
                    'date': now_iso,
                    'user': self._role,
                    'action': 'edit',
                    'customerId': target['customerId'],
                    'customerName': target.get('customerName', ''),
                    'paymentId': payment_id,
                    'reason': reason,
                    'previousAmount': prev_amount,
                    'newAmount': new_amount_c / 100,
                    'previousMethod': prev_method,
                    'newMethod': new_method,
                    'affectedSales': sorted(touched_ids),
                }
                if target.get('shiftId') is not None:
                    audit_entry['shiftId'] = target['shiftId']
                state['debtAuditLog'] = [audit_entry] + list(state.get('debtAuditLog', []))

                self._sync_closed_shift_after_debt_change(state, target.get('shiftId'), reason, now_iso)

                data = self._strip_meta(state)
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                state['sales'] = self._load_hot_sales(db, state)
                return {'ok': True, 'state': state, 'payment': target}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر تعديل الدفعة: ' + str(exc)}

    def delete_debt_payment(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'حذف الدفعات السابقة متاح لحساب الأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الحذف غير صالحة'}
            payment_id = payload.get('paymentId')
            reason = str(payload.get('reason') or '').strip()
            if type(payment_id) is not int:
                return {'ok': False, 'error': 'معرّف الدفعة غير صالح'}
            if len(reason) < 3:
                return {'ok': False, 'error': 'يجب إدخال سبب الحذف (3 أحرف على الأقل)'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                payments = list(state.get('debtPayments', []))
                target = next((p for p in payments if p.get('id') == payment_id), None)
                if not target:
                    db.rollback()
                    return {'ok': False, 'error': 'الدفعة غير موجودة'}
                sales_by_id = {s['id']: s for s in state['sales']}
                touched_ids = set()
                for a in target.get('allocations', []):
                    s = sales_by_id.get(a['saleId'])
                    if not s:
                        continue
                    prev_c = round(float(s.get('creditPaid', 0) or 0) * 100)
                    back_c = round(float(a.get('amount', 0) or 0) * 100)
                    nv = max(0, prev_c - back_c) / 100
                    s['creditPaid'] = nv
                    s['paid'] = nv
                    touched_ids.add(s['id'])
                    self._update_sale_row(db, s)

                state['debtPayments'] = [p for p in payments if p.get('id') != payment_id]
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                audit_entry = {
                    'date': now_iso,
                    'user': self._role,
                    'action': 'delete',
                    'customerId': target['customerId'],
                    'customerName': target.get('customerName', ''),
                    'paymentId': payment_id,
                    'reason': reason,
                    'previousAmount': float(target.get('amount', 0) or 0),
                    'previousMethod': str(target.get('method', 'cash')),
                    'affectedSales': sorted(touched_ids),
                }
                if target.get('shiftId') is not None:
                    audit_entry['shiftId'] = target['shiftId']
                state['debtAuditLog'] = [audit_entry] + list(state.get('debtAuditLog', []))

                self._sync_closed_shift_after_debt_change(state, target.get('shiftId'), reason, now_iso)

                data = self._strip_meta(state)
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                state['sales'] = self._load_hot_sales(db, state)
                return {'ok': True, 'state': state}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر حذف الدفعة: ' + str(exc)}

    def return_item(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الترجيع غير صالحة'}
            sale_id = payload.get('saleId')
            product_id = payload.get('productId')
            qty = payload.get('qty')
            reason = str(payload.get('reason') or 'ترجيع زبون').strip() or 'ترجيع زبون'
            if type(sale_id) is not int or type(product_id) is not int or not _is_num(qty) or qty <= 0 or qty != qty:
                return {'ok': False, 'error': 'كمية أو معرّف الصنف غير صالح'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                row = db.execute('SELECT data FROM sales WHERE id=?', (sale_id,)).fetchone()
                if not row:
                    db.rollback()
                    return {'ok': False, 'error': 'الفاتورة غير موجودة'}
                sale = json.loads(row[0])
                if sale.get('voided'):
                    db.rollback()
                    return {'ok': False, 'error': 'الفاتورة ملغاة بالفعل'}
                now_utc = datetime.now(timezone.utc)
                sale_dt = datetime.fromisoformat(str(sale['date']).replace('Z', '+00:00'))
                if sale_dt.tzinfo is None:
                    sale_dt = sale_dt.replace(tzinfo=timezone.utc)
                age_sec = (now_utc - sale_dt).total_seconds()
                if age_sec < -300 or age_sec > 86400:
                    db.rollback()
                    return {'ok': False, 'error': 'انتهت مدة الترجيع (24 ساعة)'}
                items = sale.get('items', [])
                line = next((it for it in items if it.get('id') == product_id), None)
                if not line:
                    db.rollback()
                    return {'ok': False, 'error': 'الصنف غير موجود في الفاتورة'}
                is_weight = line.get('unit') == 'weight'
                if is_weight:
                    qty_m = _qty_milli(qty)
                    if abs(float(qty) * 1000 - qty_m) > 1e-5 or qty_m <= 0:
                        db.rollback()
                        return {'ok': False, 'error': 'أدخل وزناً صحيحاً (حتى 3 خانات عشرية)'}
                    qty_val = _round_qty(qty_m / 1000)
                else:
                    if type(qty) is not int or qty <= 0:
                        db.rollback()
                        return {'ok': False, 'error': 'كمية الصنف يجب أن تكون رقماً صحيحاً'}
                    qty_m = qty * 1000
                    qty_val = qty
                line_m = _qty_milli(line.get('qty', 0))
                if qty_m > line_m:
                    db.rollback()
                    return {'ok': False, 'error': 'الكمية المطلوبة غير متوفرة في الفاتورة'}

                def cents(v):
                    return round(float(v) * 100)

                rem_m = max(0, line_m - qty_m)
                old_sub = sum(_line_cents(it['price'], it['qty']) for it in items)
                new_sub = sum(
                    _line_cents(it['price'], rem_m / 1000) if it.get('id') == product_id else _line_cents(it['price'], it['qty'])
                    for it in items
                )
                old_disc = cents(sale.get('discount', 0))
                new_disc = min(old_disc, new_sub)
                old_total = cents(sale['total'])
                new_total = new_sub - new_disc
                refund_cents = max(0, old_total - new_total)

                is_credit = sale.get('method') == 'آجل'
                if is_credit:
                    old_cash = 0
                    old_card = 0
                    refund_cash_cents = 0
                    refund_card_cents = 0
                    new_cash = 0
                    new_card = 0
                else:
                    if 'cashPaid' in sale or 'cardPaid' in sale:
                        old_cash = max(0, cents(sale.get('cashPaid', 0)))
                        old_card = max(0, cents(sale.get('cardPaid', 0)))
                    elif sale.get('method') == 'بطاقة':
                        old_cash = 0
                        old_card = max(0, old_total)
                    else:
                        old_cash = max(0, old_total)
                        old_card = 0

                    refund_cash_cents = min(old_cash, refund_cents)
                    refund_card_cents = min(old_card, max(0, refund_cents - refund_cash_cents))
                    new_cash = max(0, old_cash - refund_cash_cents)
                    new_card = max(0, old_card - refund_card_cents)

                new_items = []
                for it in items:
                    if it.get('id') == product_id:
                        if rem_m > 0:
                            new_items.append(dict(it, qty=_round_qty(rem_m / 1000)))
                    else:
                        new_items.append(it)

                is_voided = len(new_items) == 0
                new_method = sale.get('method', 'نقدي')
                if not is_voided and not is_credit:
                    if new_cash > 0 and new_card > 0:
                        new_method = 'مقسم'
                    elif new_card > 0:
                        new_method = 'بطاقة'
                    else:
                        new_method = 'نقدي'

                now_iso = now_utc.isoformat().replace('+00:00', 'Z')
                return_entry = {
                    'date': now_iso,
                    'user': self._role,
                    'productId': product_id,
                    'name': line.get('name', ''),
                    'qty': qty_val,
                    'refund': refund_cents / 100,
                    'refundCash': refund_cash_cents / 100,
                    'refundCard': refund_card_cents / 100,
                    'reason': reason,
                }
                sale['items'] = new_items
                sale['discount'] = new_disc / 100
                sale['total'] = new_total / 100
                if is_credit:
                    next_cp = min(float(sale.get('creditPaid', 0) or 0), new_total / 100)
                    sale['creditPaid'] = round(next_cp * 100) / 100
                    sale['paid'] = sale['creditPaid']
                else:
                    sale['paid'] = new_total / 100
                sale['method'] = new_method
                sale['cashPaid'] = new_cash / 100
                sale['cardPaid'] = new_card / 100
                sale['cashReceived'] = 0 if (is_voided or is_credit) else new_cash / 100
                sale['returnedTotal'] = round((float(sale.get('returnedTotal', 0)) + refund_cents / 100) * 100) / 100
                sale['returns'] = list(sale.get('returns', [])) + [return_entry]
                if is_voided:
                    sale['voided'] = True

                prod = next((p for p in state['products'] if p.get('id') == product_id), None)
                if prod is not None:
                    old_stock = prod['stock']
                    new_stock = _round_qty((_qty_milli(old_stock) + qty_m) / 1000)
                    prod['stock'] = new_stock
                    prod_name = prod.get('name', line.get('name', ''))
                else:
                    old_stock = 0
                    new_stock = qty_val
                    prod_name = line.get('name', '')

                inv_tag = '#' + str(sale_id).zfill(5)
                state['moves'].insert(0, {
                    'date': now_iso,
                    'name': prod_name,
                    'from': old_stock,
                    'to': new_stock,
                    'reason': f'ترجيع فاتورة {inv_tag} ({reason})',
                })

                self._update_sale_row(db, sale)
                data = self._strip_meta(state)
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                state['sales'] = self._load_hot_sales(db, state)
                return {
                    'ok': True,
                    'state': state,
                    'updatedSale': sale,
                    'refund': refund_cents / 100,
                    'refundCash': refund_cash_cents / 100,
                    'refundCard': refund_card_cents / 100,
                    'newStock': new_stock,
                }
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر تنفيذ عملية الترجيع: ' + str(exc)}

    def save(self, state):
        with self._lock, closing(sqlite3.connect(self._path)) as db, db:
            self._last_error = ''
            if not self._role:
                self._last_error = 'انتهت جلسة الدخول — سجّل الدخول مجدداً'
                return False
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, old = self._read(db)
                if self._rev != rev:
                    self._last_error = 'تغيّرت البيانات في قاعدة البيانات — أعد تسجيل الدخول أو حدّث الشاشة'
                    return False
                # Protect closed shifts from being altered or deleted via generic save()
                old_closed = {s['id']: s for s in old.get('shifts', []) if s.get('status') == 'closed'}
                new_shifts_map = {s['id']: s for s in state.get('shifts', []) if isinstance(s, dict) and 'id' in s}
                for sid, closed_shift in old_closed.items():
                    if new_shifts_map.get(sid) != closed_shift:
                        self._last_error = 'لا يمكن تعديل وردية مغلقة إلا بصلاحية الأدمن من شاشة الورديات'
                        return False
                sales = state['sales']
                persist_state = state
                if len(sales) == len(old['sales']) + 1:
                    if not self._sale(old, sales[0]):
                        return False
                    # Ignore client-injected default keys missing from SQLite (e.g. migrateStore
                    # adding categories/scaleConfig) and server-managed authAuditLog so valid
                    # sales never fail state != old while any real field tamper stays blocked.
                    client_default_keys = {'categories', 'scaleConfig', 'totalSalesCount', 'nextSaleId'}
                    all_keys = set(old.keys()) | set(state.keys())
                    bad_keys = []
                    for k in all_keys:
                        if k in ('authAuditLog', 'totalSalesCount', 'nextSaleId'):
                            continue
                        if k in client_default_keys and k not in old:
                            continue
                        if state.get(k) != old.get(k):
                            bad_keys.append(k)
                    if bad_keys:
                        self._last_error = f'تعارض في البيانات أثناء حفظ الفاتورة ({", ".join(sorted(bad_keys))})'
                        return False
                    self._insert_sale_row(db, sales[0])
                    persist_state = old
                elif self._role == ADMIN and len(sales) == len(old['sales']):
                    changed = [(a,b) for a,b in zip(old['sales'], sales) if a != b]
                    if any(a.get('voided') or b != dict(a, voided=True) for a,b in changed):
                        self._last_error = 'لا يمكن تعديل محتوى فاتورة سابقة مباشرة'
                        return False
                    for _, s in changed:
                        self._update_sale_row(db, s)
                else:
                    self._last_error = 'ليس لديك صلاحية تنفيذ هذا التعديل'
                    return False
                data = self._strip_meta(persist_state)
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return True
            except Exception as exc:
                self._last_error = f'تعذّر الحفظ في قاعدة البيانات: {exc}'
                return False

    def _validate_backup_file(self, file_path):
        p = Path(file_path)
        if not p.exists() or not p.is_file():
            return {'ok': False, 'error': 'الملف المحدد غير موجود'}
        try:
            with closing(sqlite3.connect(str(p))) as src:
                check = src.execute('PRAGMA integrity_check').fetchone()
                if not check or check[0] != 'ok':
                    return {'ok': False, 'error': 'ملف قاعدة البيانات تالف أو غير سليم'}
                tables = {
                    row[0]
                    for row in src.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'"
                    ).fetchall()
                }
                required = {'users', 'store', 'sales'}
                if not required.issubset(tables):
                    return {'ok': False, 'error': 'الملف لا يحتوي على جداول البرنامج المطلوبة'}
                has_admin = src.execute(
                    'SELECT 1 FROM users WHERE role=?', (ADMIN,)
                ).fetchone()
                if not has_admin:
                    return {'ok': False, 'error': 'النسخة لا تحتوي على حساب أدمن صالح'}
                store_row = src.execute(
                    'SELECT revision, data FROM store WHERE id=1'
                ).fetchone()
                if not store_row:
                    return {'ok': False, 'error': 'بيانات المتجر مفقودة داخل النسخة'}
                state = json.loads(store_row[1])
                if not isinstance(state, dict) or not isinstance(state.get('products'), list):
                    return {'ok': False, 'error': 'بنية بيانات المنتجات داخل النسخة غير صالحة'}
                sales_rows = src.execute('SELECT data FROM sales').fetchall()
                for row in sales_rows:
                    parsed = json.loads(row[0])
                    if not isinstance(parsed, dict):
                        return {'ok': False, 'error': 'بنية بيانات المبيعات داخل النسخة غير صالحة'}
                expenses = state.get('expenses', [])
                return {
                    'ok': True,
                    'path': str(p.resolve()),
                    'fileName': p.name,
                    'name': str(state.get('name') or 'codex'),
                    'productsCount': len([x for x in state['products'] if not x.get('hidden')]),
                    'salesCount': len(sales_rows),
                    'expensesCount': len(expenses) if isinstance(expenses, list) else 0,
                }
        except (sqlite3.DatabaseError, json.JSONDecodeError, OSError, ValueError):
            return {'ok': False, 'error': 'الملف المختار ليس نسخة احتياطية صالحة لقاعدة البيانات'}

    def _create_auto_backup(self, prefix='NIVO'):
        folder = Path.home() / 'Documents'
        folder.mkdir(exist_ok=True)
        stamp = time.strftime('%Y%m%d-%H%M%S')
        target = folder / f'{prefix}-{stamp}.sqlite'
        with closing(sqlite3.connect(self._path)) as db, closing(sqlite3.connect(target)) as dest:
            db.backup(dest)
        return target

    def backup(self, target_path=None):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'النسخ الاحتياطي متاح للأدمن فقط'}
            try:
                folder = Path.home() / 'Documents'
                folder.mkdir(exist_ok=True)
                default_name = time.strftime('NIVO-%Y%m%d-%H%M%S.sqlite')
                dest_path = None
                if target_path:
                    dest_path = Path(target_path)
                elif self._window is not None:
                    import webview
                    chosen = self._window.create_file_dialog(
                        webview.FileDialog.SAVE,
                        directory=str(folder),
                        save_filename=default_name,
                        file_types=('SQLite Backup (*.sqlite;*.db)', 'All files (*.*)'),
                    )
                    if not chosen:
                        return {'ok': False, 'cancelled': True}
                    picked = chosen[0] if isinstance(chosen, (list, tuple)) else chosen
                    dest_path = Path(str(picked))
                    if dest_path.suffix.lower() not in ('.sqlite', '.db'):
                        dest_path = dest_path.with_suffix('.sqlite')
                else:
                    dest_path = folder / default_name

                dest_path.parent.mkdir(parents=True, exist_ok=True)
                with closing(sqlite3.connect(self._path)) as db, closing(sqlite3.connect(dest_path)) as dest:
                    db.backup(dest)
                return {
                    'ok': True,
                    'path': str(dest_path),
                    'fileName': dest_path.name,
                }
            except Exception as exc:
                return {'ok': False, 'error': 'تعذّر إنشاء النسخة الاحتياطية: ' + str(exc)}

    def pick_restore_backup(self):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'الاستعادة متاحة للأدمن فقط'}
            if self._window is None:
                return {'ok': False, 'error': 'نافذة اختيار الملفات غير متاحة'}
            try:
                import webview
                folder = Path.home() / 'Documents'
                chosen = self._window.create_file_dialog(
                    webview.FileDialog.OPEN,
                    directory=str(folder if folder.exists() else Path.home()),
                    allow_multiple=False,
                    file_types=('SQLite Backup (*.sqlite;*.db)', 'All files (*.*)'),
                )
                if not chosen:
                    return {'ok': False, 'cancelled': True}
                picked = chosen[0] if isinstance(chosen, (list, tuple)) else chosen
                return self.inspect_backup(str(picked))
            except Exception as exc:
                return {'ok': False, 'error': 'تعذّر فتح نافذة الملفات: ' + str(exc)}

    def inspect_backup(self, file_path):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'الاستعادة متاحة للأدمن فقط'}
            info = self._validate_backup_file(file_path)
            if info.get('ok'):
                self._pending_restore = info['path']
            else:
                self._pending_restore = None
            return info

    def restore_backup(self, file_path=None):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'الاستعادة متاحة للأدمن فقط'}
            source_str = str(file_path) if file_path else self._pending_restore
            if not source_str:
                return {'ok': False, 'error': 'لم يتم تحديد ملف للاستعادة'}
            info = self._validate_backup_file(source_str)
            if not info.get('ok'):
                return info
            source_path = Path(info['path'])
            if source_path.resolve() == Path(self._path).resolve():
                return {'ok': False, 'error': 'لا يمكن استعادة نفس ملف قاعدة البيانات النشط'}
            try:
                safety = self._create_auto_backup(prefix='NIVO-pre-restore')
            except Exception as exc:
                return {'ok': False, 'error': 'فشل أخذ النسخة الاحتياطية التلقائية قبل الاستبدال: ' + str(exc)}
            try:
                with closing(sqlite3.connect(str(source_path))) as src, closing(sqlite3.connect(str(self._path))) as dest:
                    src.backup(dest)
                with closing(sqlite3.connect(str(self._path))) as db:
                    self._rev, state = self._read(db)
                self._pending_restore = None
                return {
                    'ok': True,
                    'state': state,
                    'fileName': source_path.name,
                    'safetyBackup': str(safety),
                    'safetyFileName': safety.name,
                }
            except Exception as exc:
                try:
                    with closing(sqlite3.connect(str(safety))) as src, closing(sqlite3.connect(str(self._path))) as dest:
                        src.backup(dest)
                except Exception:
                    pass
                return {'ok': False, 'error': 'فشلت الاستعادة وتم الإبقاء على بياناتك: ' + str(exc)}

    # --- Wholesale Purchases (الجملة / التوريد) ---
    def _apply_purchase_price_sync(self, p, it):
        unit_cost = it.get('unitCost', 0)
        line_total = it.get('lineTotal', 0)
        qty_entered = float(it.get('qtyEntered') or 0)
        mode = str(it.get('mode') or ('weight' if p.get('unit') == 'weight' else 'piece'))
        bs = int(p.get('boxSize') or 0)
        if _is_num(unit_cost) and float(unit_cost) > 0:
            p['cost'] = round(float(unit_cost) * 100) / 100
            if bs > 1:
                if mode == 'box' and qty_entered > 0:
                    p['boxCost'] = round((float(line_total) / qty_entered) * 100) / 100
                else:
                    p['boxCost'] = round(float(unit_cost) * bs * 100) / 100
        unit_sale = it.get('unitSalePrice')
        box_sale = it.get('boxSalePrice')
        if _is_num(unit_sale) and float(unit_sale) > 0:
            p['price'] = round(float(unit_sale) * 100) / 100
        if bs > 1:
            if _is_num(box_sale) and float(box_sale) > 0:
                p['boxPrice'] = round(float(box_sale) * 100) / 100
            elif _is_num(unit_sale) and float(unit_sale) > 0:
                p['boxPrice'] = round(float(unit_sale) * bs * 100) / 100

    def _clean_purchase_line(self, p, it):
        pid = p['id']
        total_units = it.get('totalUnits', 0)
        unit_cost = it.get('unitCost', 0)
        line_total = it.get('lineTotal', 0)
        if not _is_num(total_units) or total_units <= 0 or not _is_num(unit_cost) or unit_cost < 0:
            return None, f'كمية أو تكلفة غير صالحة للصنف {p.get("name")}'
        lt_c = round(float(line_total) * 100)
        mode = str(it.get('mode') or ('weight' if p.get('unit') == 'weight' else 'piece'))
        box_size = int(it.get('boxSize') or 0) or None
        qty_entered = float(it.get('qtyEntered') or total_units)
        sale_entered = it.get('salePriceEntered')
        unit_sale = it.get('unitSalePrice')
        box_sale = it.get('boxSalePrice')
        exp_profit = it.get('expectedProfit')
        if _is_num(sale_entered) and float(sale_entered) < 0:
            return None, f'سعر البيع غير صالح للصنف {p.get("name")}'
        clean = {
            'productId': pid,
            'name': p.get('name', ''),
            'unit': p.get('unit', 'piece'),
            'mode': mode,
            'boxSize': box_size,
            'qtyEntered': qty_entered,
            'totalUnits': _round_qty(total_units) if p.get('unit') == 'weight' else int(round(total_units)),
            'unitCost': round(float(unit_cost) * 100) / 100,
            'lineTotal': lt_c / 100,
        }
        if _is_num(sale_entered) and float(sale_entered) >= 0:
            clean['salePriceEntered'] = round(float(sale_entered) * 100) / 100
        if _is_num(unit_sale) and float(unit_sale) >= 0:
            clean['unitSalePrice'] = round(float(unit_sale) * 100) / 100
        if _is_num(box_sale) and float(box_sale) >= 0:
            clean['boxSalePrice'] = round(float(box_sale) * 100) / 100
        if _is_num(exp_profit):
            clean['expectedProfit'] = round(float(exp_profit) * 100) / 100
        return (clean, lt_c), None

    def create_quick_product(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if self._role != ADMIN and not self._permissions.get('canPurchases') and not self._permissions.get('canInventory'):
                return {'ok': False, 'error': 'ليس لديك صلاحية إنشاء صنف جديد'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الصنف غير صالحة'}
            name = str(payload.get('name') or '').strip()
            code = str(payload.get('code') or '').strip()
            unit = 'weight' if payload.get('unit') == 'weight' else 'piece'
            if not name:
                return {'ok': False, 'error': 'أدخل اسم الصنف الجديد'}
            raw_cat = payload.get('cat', 0)
            cat = int(raw_cat) if _is_num(raw_cat) else 0
            raw_box = payload.get('boxSize')
            box_size = int(round(float(raw_box))) if (unit == 'piece' and _is_num(raw_box) and float(raw_box) >= 2) else 0
            raw_cost = payload.get('cost', 0)
            raw_price = payload.get('price', 0)
            if raw_cost is not None and raw_cost != '' and (not _is_num(raw_cost) or float(raw_cost) < 0):
                return {'ok': False, 'error': 'سعر الشراء يجب أن يكون رقماً صحيحاً (0 أو أكثر)'}
            if raw_price is not None and raw_price != '' and (not _is_num(raw_price) or float(raw_price) < 0):
                return {'ok': False, 'error': 'سعر البيع يجب أن يكون رقماً صحيحاً (0 أو أكثر)'}
            cost = round(float(raw_cost or 0) * 100) / 100
            price = round(float(raw_price or 0) * 100) / 100
            min_stock = payload.get('minStock')
            expiry_date = str(payload.get('expiryDate') or '').strip()
            expiry_days = payload.get('expiryAlertDays')
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                if code:
                    dup = next(
                        (p for p in state['products'] if not p.get('hidden') and str(p.get('code') or '').strip() == code),
                        None,
                    )
                    if dup:
                        db.rollback()
                        return {'ok': False, 'error': f'الباركود "{code}" مستخدم مسبقاً للصنف "{dup.get("name")}"'}
                new_id = max((int(p.get('id', 0)) for p in state['products']), default=0) + 1
                prod = {
                    'id': new_id,
                    'name': name,
                    'code': code,
                    'cat': cat,
                    'price': price,
                    'cost': cost,
                    'stock': 0,
                    'pic': '',
                    'unit': unit,
                }
                if box_size >= 2:
                    prod['boxSize'] = box_size
                    raw_bc = payload.get('boxCost')
                    raw_bp = payload.get('boxPrice')
                    prod['boxCost'] = round(max(0.0, float(raw_bc)) * 100) / 100 if _is_num(raw_bc) else round(cost * box_size * 100) / 100
                    prod['boxPrice'] = round(max(0.0, float(raw_bp)) * 100) / 100 if _is_num(raw_bp) else round(price * box_size * 100) / 100
                if _is_num(min_stock) and float(min_stock) >= 0:
                    prod['minStock'] = _round_qty(min_stock) if unit == 'weight' else int(round(float(min_stock)))
                if expiry_date:
                    prod['expiryDate'] = expiry_date
                if _is_num(expiry_days) and float(expiry_days) >= 0:
                    prod['expiryAlertDays'] = int(round(float(expiry_days)))
                state['products'].insert(0, prod)
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'product': prod}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر إنشاء الصنف الجديد: ' + str(exc)}

    def create_purchase_invoice(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if self._role != ADMIN and not self._permissions.get('canPurchases'):
                return {'ok': False, 'error': 'ليس لديك صلاحية تسجيل فواتير المشتريات'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الفاتورة غير صالحة'}
            supplier_name = str(payload.get('supplierName') or '').strip()
            supplier_phone = str(payload.get('supplierPhone') or '').strip()
            invoice_no = str(payload.get('invoiceNo') or '').strip()
            inv_date = str(payload.get('date') or datetime.now().strftime('%Y-%m-%d'))
            raw_items = payload.get('items') or []
            paid_now = payload.get('paidNow', 0)
            pay_mode_raw = str(payload.get('paymentMode') or '')
            raw_cash = payload.get('cashPaid')
            raw_card = payload.get('cardPaid')
            pay_method = str(payload.get('paymentMethod') or 'cash')
            from_drawer = bool(payload.get('fromDrawer', False))
            note = str(payload.get('note') or '').strip()
            raw_sup_total = payload.get('supplierTotal')
            sup_total = round(float(raw_sup_total) * 100) / 100 if (_is_num(raw_sup_total) and float(raw_sup_total) > 0) else None
            if not supplier_name:
                return {'ok': False, 'error': 'أدخل اسم المورد أو محل الجملة'}
            if not isinstance(raw_items, list) or not raw_items:
                return {'ok': False, 'error': 'أضف صنفاً واحداً على الأقل'}
            if pay_method not in ('cash', 'card'):
                return {'ok': False, 'error': 'وسيلة الدفع غير صالحة'}
            try:
                if raw_cash is not None or raw_card is not None or pay_mode_raw == 'split':
                    if raw_cash is not None and (not _is_num(raw_cash) or float(raw_cash) < 0):
                        return {'ok': False, 'error': 'قيمة الكاش غير صالحة'}
                    if raw_card is not None and (not _is_num(raw_card) or float(raw_card) < 0):
                        return {'ok': False, 'error': 'قيمة البطاقة غير صالحة'}
                    cash_c = round(float(raw_cash or 0) * 100)
                    card_c = round(float(raw_card or 0) * 100)
                else:
                    if not _is_num(paid_now) or float(paid_now) < 0 or float(paid_now) != float(paid_now):
                        return {'ok': False, 'error': 'المبلغ المدفوع غير صالح'}
                    p_c = round(float(paid_now) * 100)
                    cash_c = 0 if pay_method == 'card' else p_c
                    card_c = p_c if pay_method == 'card' else 0
                paid_c = cash_c + card_c
            except Exception:
                return {'ok': False, 'error': 'بيانات الدفع غير صالحة'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                prod_map = {p['id']: p for p in state['products']}
                clean_items = []
                total_c = 0
                exp_profit_c = 0
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                purchases = list(state.get('purchases', []))
                new_id = max((int(x.get('id', 0)) for x in purchases), default=0) + 1
                inv_no_final = invoice_no or f'PUR-{str(new_id).zfill(4)}'

                for it in raw_items:
                    pid = it.get('productId')
                    p = prod_map.get(pid)
                    if not p:
                        db.rollback()
                        return {'ok': False, 'error': f'الصنف غير موجود (ID: {pid})'}
                    pair, err = self._clean_purchase_line(p, it)
                    if err:
                        db.rollback()
                        return {'ok': False, 'error': err}
                    clean, lt_c = pair
                    total_c += lt_c
                    exp_profit_c += round(float(clean.get('expectedProfit', 0)) * 100)
                    old_stock = p['stock']
                    if p.get('unit') == 'weight':
                        new_stock = _round_qty((_qty_milli(old_stock) + _qty_milli(clean['totalUnits'])) / 1000)
                    else:
                        new_stock = int(round(old_stock)) + int(round(clean['totalUnits']))
                    p['stock'] = new_stock
                    self._apply_purchase_price_sync(p, clean)
                    state['moves'].insert(0, {
                        'date': now_iso,
                        'name': p.get('name', ''),
                        'from': old_stock,
                        'to': new_stock,
                        'reason': f'توريد فاتورة شراء {inv_no_final} ({supplier_name})',
                    })
                    clean_items.append(clean)

                if total_c <= 0:
                    db.rollback()
                    return {'ok': False, 'error': 'إجمالي الفاتورة يجب أن يكون أكبر من صفر'}
                if paid_c > total_c:
                    db.rollback()
                    return {'ok': False, 'error': 'مجموع المبلغ المدفوع يتجاوز إجمالي الفاتورة'}
                status = 'paid' if paid_c >= total_c else ('partial' if paid_c > 0 else 'unpaid')
                pay_mode = pay_mode_raw if pay_mode_raw in ('cash', 'credit', 'split') else (
                    'credit' if paid_c == 0 else ('split' if (cash_c > 0 and card_c > 0) else 'cash')
                )
                open_shift_id = next(
                    (s.get('id') for s in state.get('shifts', []) if s.get('status') == 'open'),
                    None,
                )
                cash_from_drawer = bool(from_drawer and cash_c > 0)
                payments = []
                if cash_c > 0:
                    pay_rec = {
                        'date': now_iso,
                        'user': self._actor_name or self._role,
                        'amount': cash_c / 100,
                        'method': 'cash',
                        'note': 'دفعة كاش من درج الكاشير عند تسجيل فاتورة الشراء' if cash_from_drawer else 'دفعة كاش عند تسجيل فاتورة الشراء',
                    }
                    if cash_from_drawer:
                        pay_rec['fromDrawer'] = True
                        if open_shift_id is not None:
                            pay_rec['shiftId'] = open_shift_id
                    payments.append(pay_rec)
                if card_c > 0:
                    payments.append({
                        'date': now_iso,
                        'user': self._actor_name or self._role,
                        'amount': card_c / 100,
                        'method': 'card',
                        'note': 'دفعة بطاقة عند تسجيل فاتورة الشراء',
                    })
                inv = {
                    'id': new_id,
                    'invoiceNo': inv_no_final,
                    'supplierName': supplier_name,
                    'date': inv_date,
                    'items': clean_items,
                    'total': total_c / 100,
                    'paid': paid_c / 100,
                    'cashPaid': cash_c / 100,
                    'cardPaid': card_c / 100,
                    'expectedProfit': exp_profit_c / 100,
                    'paymentStatus': status,
                    'paymentMode': pay_mode,
                    'paymentMethod': 'card' if (card_c > 0 and cash_c == 0) else 'cash',
                    'linkedExpense': False,
                    'user': self._actor_name or self._role,
                    'createdAt': now_iso,
                    'payments': payments,
                }
                if supplier_phone:
                    inv['supplierPhone'] = supplier_phone
                if sup_total is not None:
                    inv['supplierTotal'] = sup_total
                if note:
                    inv['note'] = note
                state['purchases'] = [inv] + purchases
                # Wholesale purchases are inventory acquisitions, NOT operating expenses.
                # Cost of goods sold is already deducted from profit when items are sold.
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'invoice': inv}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر حفظ فاتورة المشتريات: ' + str(exc)}

    def update_purchase_invoice(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if self._role != ADMIN and not self._permissions.get('canPurchases'):
                return {'ok': False, 'error': 'ليس لديك صلاحية تعديل فواتير المشتريات'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات التعديل غير صالحة'}
            purchase_id = payload.get('purchaseId')
            supplier_name = str(payload.get('supplierName') or '').strip()
            supplier_phone = str(payload.get('supplierPhone') or '').strip()
            invoice_no = str(payload.get('invoiceNo') or '').strip()
            inv_date = str(payload.get('date') or '')
            raw_items = payload.get('items') or []
            note = str(payload.get('note') or '').strip()
            raw_sup_total = payload.get('supplierTotal')
            sup_total = round(float(raw_sup_total) * 100) / 100 if (_is_num(raw_sup_total) and float(raw_sup_total) > 0) else None
            if type(purchase_id) is not int:
                return {'ok': False, 'error': 'معرّف الفاتورة غير صالح'}
            if not supplier_name:
                return {'ok': False, 'error': 'أدخل اسم المورد أو محل الجملة'}
            if not isinstance(raw_items, list) or not raw_items:
                return {'ok': False, 'error': 'يجب أن تحتوي الفاتورة على صنف واحد على الأقل'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                purchases = list(state.get('purchases', []))
                idx = next((i for i, x in enumerate(purchases) if x.get('id') == purchase_id), None)
                if idx is None:
                    db.rollback()
                    return {'ok': False, 'error': 'فاتورة المشتريات غير موجودة'}
                old_inv = dict(purchases[idx])
                prod_map = {p['id']: p for p in state['products']}

                clean_items = []
                total_c = 0
                exp_profit_c = 0
                delta_m = {}
                for old_it in old_inv.get('items', []):
                    pid = old_it.get('productId')
                    delta_m[pid] = delta_m.get(pid, 0) - _qty_milli(old_it.get('totalUnits', 0))

                for it in raw_items:
                    pid = it.get('productId')
                    p = prod_map.get(pid)
                    if not p:
                        db.rollback()
                        return {'ok': False, 'error': f'الصنف غير موجود (ID: {pid})'}
                    pair, err = self._clean_purchase_line(p, it)
                    if err:
                        db.rollback()
                        return {'ok': False, 'error': err}
                    clean, lt_c = pair
                    total_c += lt_c
                    exp_profit_c += round(float(clean.get('expectedProfit', 0)) * 100)
                    delta_m[pid] = delta_m.get(pid, 0) + _qty_milli(clean['totalUnits'])
                    clean_items.append(clean)

                if total_c <= 0:
                    db.rollback()
                    return {'ok': False, 'error': 'إجمالي الفاتورة يجب أن يكون أكبر من صفر'}
                paid_c = round(float(old_inv.get('paid', 0) or 0) * 100)
                if total_c < paid_c:
                    db.rollback()
                    return {'ok': False, 'error': f'إجمالي الفاتورة الجديد ({total_c / 100:.2f} د.ل) أقل من المدفوع سابقاً ({paid_c / 100:.2f} د.ل)'}

                for pid, dm in delta_m.items():
                    p = prod_map.get(pid)
                    if not p:
                        db.rollback()
                        return {'ok': False, 'error': f'الصنف غير موجود (ID: {pid})'}
                    if _qty_milli(p['stock']) + dm < 0:
                        db.rollback()
                        return {'ok': False, 'error': f'لا يمكن إنقاص كمية "{p.get("name")}" لأن جزءاً منها بيع بالفعل (المتوفر: {p["stock"]})'}

                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                inv_no_final = invoice_no or old_inv.get('invoiceNo', f'PUR-{str(purchase_id).zfill(4)}')
                for pid, dm in delta_m.items():
                    p = prod_map[pid]
                    if dm != 0:
                        old_stock = p['stock']
                        new_stock = _round_qty((_qty_milli(old_stock) + dm) / 1000) if p.get('unit') == 'weight' else int(round((_qty_milli(old_stock) + dm) / 1000))
                        p['stock'] = new_stock
                        state['moves'].insert(0, {
                            'date': now_iso,
                            'name': p.get('name', ''),
                            'from': old_stock,
                            'to': new_stock,
                            'reason': f'تعديل فاتورة شراء {inv_no_final} ({supplier_name})',
                        })
                for clean in clean_items:
                    self._apply_purchase_price_sync(prod_map[clean['productId']], clean)

                old_inv.update({
                    'invoiceNo': inv_no_final,
                    'supplierName': supplier_name,
                    'date': inv_date or old_inv.get('date'),
                    'items': clean_items,
                    'total': total_c / 100,
                    'expectedProfit': exp_profit_c / 100,
                    'paymentStatus': 'paid' if paid_c >= total_c else ('partial' if paid_c > 0 else 'unpaid'),
                    'updatedAt': now_iso,
                })
                if supplier_phone:
                    old_inv['supplierPhone'] = supplier_phone
                else:
                    old_inv.pop('supplierPhone', None)
                if sup_total is not None:
                    old_inv['supplierTotal'] = sup_total
                else:
                    old_inv.pop('supplierTotal', None)
                if note:
                    old_inv['note'] = note
                else:
                    old_inv.pop('note', None)
                purchases[idx] = old_inv
                state['purchases'] = purchases
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'invoice': old_inv}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر تعديل فاتورة المشتريات: ' + str(exc)}

    def pay_supplier_invoice(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if self._role != ADMIN and not self._permissions.get('canPurchases'):
                return {'ok': False, 'error': 'ليس لديك صلاحية سداد الموردين'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات السداد غير صالحة'}
            purchase_id = payload.get('purchaseId')
            amount = payload.get('amount')
            method = str(payload.get('method') or 'cash')
            from_drawer = bool(payload.get('fromDrawer', False))
            note = str(payload.get('note') or '').strip()
            if type(purchase_id) is not int or method not in ('cash', 'card') or not _is_num(amount) or amount <= 0:
                return {'ok': False, 'error': 'تحقق من المبلغ ووسيلة الدفع'}
            try:
                db.execute('BEGIN IMMEDIATE')
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                purchases = list(state.get('purchases', []))
                idx = next((i for i, x in enumerate(purchases) if x.get('id') == purchase_id), None)
                if idx is None:
                    db.rollback()
                    return {'ok': False, 'error': 'فاتورة المشتريات غير موجودة'}
                inv = dict(purchases[idx])
                tot_c = round(float(inv.get('total', 0) or 0) * 100)
                paid_c = round(float(inv.get('paid', 0) or 0) * 100)
                amt_c = round(float(amount) * 100)
                rem_c = max(0, tot_c - paid_c)
                if amt_c > rem_c:
                    db.rollback()
                    return {'ok': False, 'error': f'المبلغ يتجاوز المتبقي للمورد ({rem_c / 100:.2f} د.ل)'}
                new_paid_c = paid_c + amt_c
                inv['paid'] = new_paid_c / 100
                if method == 'card':
                    inv['cardPaid'] = round(float(inv.get('cardPaid', 0) or 0) * 100 + amt_c) / 100
                else:
                    inv['cashPaid'] = round(float(inv.get('cashPaid', 0) or 0) * 100 + amt_c) / 100
                inv['paymentStatus'] = 'paid' if new_paid_c >= tot_c else 'partial'
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                open_shift_id = next(
                    (s.get('id') for s in state.get('shifts', []) if s.get('status') == 'open'),
                    None,
                )
                cash_from_drawer = bool(from_drawer and method == 'cash')
                pay_rec = {
                    'date': now_iso,
                    'user': self._actor_name or self._role,
                    'amount': amt_c / 100,
                    'method': method,
                    'note': note or ('سداد للمورد من درج الكاشير' if cash_from_drawer else 'سداد للمورد'),
                }
                if cash_from_drawer:
                    pay_rec['fromDrawer'] = True
                    if open_shift_id is not None:
                        pay_rec['shiftId'] = open_shift_id
                inv['payments'] = list(inv.get('payments', [])) + [pay_rec]
                purchases[idx] = inv
                state['purchases'] = purchases
                # Wholesale supplier payments affect cash/liquidity only, never operating profit.
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                return {'ok': True, 'state': state, 'invoice': inv}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر تسجيل سداد المورد: ' + str(exc)}

    # --- Data Import & Migration Wizard ---
    def pick_import_file(self):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'أداة الاستيراد متاحة للأدمن فقط'}
            if self._window is None:
                return {'ok': False, 'error': 'نافذة اختيار الملفات غير متاحة'}
            try:
                import webview
                chosen = self._window.create_file_dialog(
                    webview.FileDialog.OPEN,
                    directory=str(Path.home() / 'Documents'),
                    allow_multiple=False,
                    file_types=('Data files (*.xlsx;*.csv;*.sqlite;*.db)', 'All files (*.*)'),
                )
                if not chosen:
                    return {'ok': False, 'cancelled': True}
                picked = chosen[0] if isinstance(chosen, (list, tuple)) else chosen
                return self.parse_import_file(str(picked))
            except Exception as exc:
                return {'ok': False, 'error': 'تعذّر فتح نافذة الملفات: ' + str(exc)}

    def parse_import_file(self, file_path, table_name=None):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'أداة الاستيراد متاحة للأدمن فقط'}
            p = Path(str(file_path))
            if not p.exists() or not p.is_file():
                return {'ok': False, 'error': 'الملف غير موجود'}
            ext = p.suffix.lower()
            try:
                if ext == '.xlsx':
                    headers, rows = _parse_xlsx_rows(p)
                    return {'ok': True, 'filePath': str(p), 'fileName': p.name, 'fileType': 'xlsx', 'headers': headers, 'rows': rows[:2000], 'totalRows': len(rows)}
                if ext == '.csv':
                    raw_bytes = p.read_bytes()
                    text = None
                    for enc in ('utf-8-sig', 'utf-8', 'cp1256', 'latin-1'):
                        try:
                            text = raw_bytes.decode(enc)
                            break
                        except Exception:
                            continue
                    if text is None:
                        return {'ok': False, 'error': 'تعذّر قراءة ترميز ملف CSV'}
                    sample = text[:2048]
                    delim = ';' if sample.count(';') > sample.count(',') else ','
                    reader = csv.DictReader(io.StringIO(text), delimiter=delim)
                    headers = [str(h).strip() for h in (reader.fieldnames or []) if h]
                    rows = [{k.strip(): str(v or '').strip() for k, v in r.items() if k} for r in reader]
                    return {'ok': True, 'filePath': str(p), 'fileName': p.name, 'fileType': 'csv', 'headers': headers, 'rows': rows[:2000], 'totalRows': len(rows)}
                if ext in ('.sqlite', '.db'):
                    with closing(sqlite3.connect(str(p))) as src:
                        tables = [r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()]
                        if not tables:
                            return {'ok': False, 'error': 'قاعدة البيانات لا تحتوي على جداول'}
                        chosen_tbl = table_name if table_name in tables else tables[0]
                        cur = src.execute(f'SELECT * FROM "{chosen_tbl.replace(chr(34), "")}" LIMIT 2000')
                        headers = [d[0] for d in cur.description or []]
                        rows = [{headers[i]: ('' if r[i] is None else str(r[i])) for i in range(len(headers))} for r in cur.fetchall()]
                        return {'ok': True, 'filePath': str(p), 'fileName': p.name, 'fileType': 'sqlite', 'tables': tables, 'selectedTable': chosen_tbl, 'headers': headers, 'rows': rows, 'totalRows': len(rows)}
                return {'ok': False, 'error': 'صيغة الملف غير مدعومة. استخدم xlsx أو csv أو sqlite/db'}
            except Exception as exc:
                return {'ok': False, 'error': 'تعذّر قراءة الملف: ' + str(exc)}

    def commit_import(self, payload):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'الاستيراد متاح للأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الاستيراد غير صالحة'}
            entity = str(payload.get('entity') or 'products')
            dup_mode = str(payload.get('duplicateMode') or 'skip')
            items = payload.get('items') or []
            if entity not in ('products', 'customers') or not isinstance(items, list) or not items:
                return {'ok': False, 'error': 'لا توجد صفوف صالحة للاستيراد'}
            try:
                safety = self._create_auto_backup(prefix='NIVO-pre-import')
            except Exception as exc:
                return {'ok': False, 'error': 'فشل أخذ النسخة الاحتياطية التلقائية قبل الاستيراد: ' + str(exc)}
            with closing(sqlite3.connect(self._path)) as db:
                try:
                    db.execute('BEGIN IMMEDIATE')
                    rev, state = self._read(db)
                    if self._rev != rev:
                        db.rollback()
                        return {'ok': False, 'error': 'تغيرت البيانات، أعد المحاولة'}
                    added = 0
                    updated = 0
                    skipped = 0
                    now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                    if entity == 'products':
                        prods = list(state.get('products', []))
                        next_id = max((int(p.get('id', 0)) for p in prods), default=0) + 1
                        for it in items:
                            name = str(it.get('name') or '').strip()
                            if not name:
                                skipped += 1
                                continue
                            code = str(it.get('code') or '').strip()
                            price = float(it.get('price', 0) or 0)
                            cost = float(it.get('cost', 0) or 0)
                            stock = float(it.get('stock', 0) or 0)
                            if price <= 0 or cost < 0 or stock < 0:
                                skipped += 1
                                continue
                            is_w = it.get('unit') == 'weight'
                            bs = int(it.get('boxSize') or 0)
                            exp_d = str(it.get('expiryDate') or '').strip()
                            match_idx = next((i for i, x in enumerate(prods) if code and not x.get('hidden') and x.get('code') == code), None)
                            if match_idx is not None:
                                if dup_mode == 'update':
                                    cur_p = dict(prods[match_idx])
                                    cur_p['name'] = name
                                    cur_p['price'] = round(price * 100) / 100
                                    cur_p['cost'] = round(cost * 100) / 100
                                    cur_p['stock'] = _round_qty(stock) if is_w else int(stock)
                                    if bs > 1:
                                        cur_p['boxSize'] = bs
                                    if exp_d:
                                        cur_p['expiryDate'] = exp_d
                                    prods[match_idx] = cur_p
                                    updated += 1
                                else:
                                    skipped += 1
                            else:
                                new_p = {
                                    'id': next_id,
                                    'name': name,
                                    'code': code,
                                    'cat': 0,
                                    'price': round(price * 100) / 100,
                                    'cost': round(cost * 100) / 100,
                                    'stock': _round_qty(stock) if is_w else int(stock),
                                    'pic': '',
                                }
                                if is_w:
                                    new_p['unit'] = 'weight'
                                if bs > 1 and not is_w:
                                    new_p['boxSize'] = bs
                                if exp_d:
                                    new_p['expiryDate'] = exp_d
                                prods.insert(0, new_p)
                                next_id += 1
                                added += 1
                        state['products'] = prods
                    else:
                        custs = list(state.get('customers', []))
                        next_id = max((int(c.get('id', 0)) for c in custs), default=0) + 1
                        for it in items:
                            name = str(it.get('name') or '').strip()
                            if not name:
                                skipped += 1
                                continue
                            phone = str(it.get('phone') or '').strip()
                            note = str(it.get('note') or '').strip()
                            match_idx = next((i for i, x in enumerate(custs) if x.get('name', '').strip().lower() == name.lower()), None)
                            if match_idx is not None:
                                if dup_mode == 'update':
                                    cur_c = dict(custs[match_idx])
                                    if phone:
                                        cur_c['phone'] = phone
                                    if note:
                                        cur_c['note'] = note
                                    custs[match_idx] = cur_c
                                    updated += 1
                                else:
                                    skipped += 1
                            else:
                                new_c = {'id': next_id, 'name': name, 'phone': phone, 'createdAt': now_iso}
                                if note:
                                    new_c['note'] = note
                                custs.insert(0, new_c)
                                next_id += 1
                                added += 1
                        state['customers'] = custs
                    data = {k: v for k, v in state.items() if k != 'sales'}
                    db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                    db.commit()
                    self._rev += 1
                    return {
                        'ok': True,
                        'state': state,
                        'added': added,
                        'updated': updated,
                        'skipped': skipped,
                        'safetyFileName': safety.name,
                    }
                except Exception as exc:
                    try:
                        db.rollback()
                    except Exception:
                        pass
                    return {'ok': False, 'error': 'تعذّر إتمام الاستيراد: ' + str(exc)}


if __name__ == '__main__':
    import shutil
    import webview
    base_dir = Path(os.environ.get('LOCALAPPDATA', Path.home()))
    folder = base_dir / 'NIVO'
    legacy_folder = base_dir / 'ZadPOS'
    folder.mkdir(parents=True, exist_ok=True)
    db_path = folder / 'store.sqlite'
    legacy_db = legacy_folder / 'store.sqlite'
    if not db_path.exists() and legacy_db.exists():
        try:
            with closing(sqlite3.connect(str(legacy_db))) as src, closing(sqlite3.connect(str(db_path))) as dest:
                src.backup(dest)
        except Exception:
            shutil.copy2(legacy_db, db_path)
    app = StoreAPI(db_path)
    markup = (Path(__file__).parent / 'dist' / 'index.html').read_text(encoding='utf8')
    markup = markup.replace('<head>', '<head><script>window.__NIVO_DESKTOP__=true</script>', 1)
    win = webview.create_window('NIVO | منظومة المبيعات والمخزون', html=markup, js_api=app, width=1440, height=900, min_size=(1000, 700), maximized=True)
    app.set_window(win)
    webview.start(gui='edgechromium', private_mode=False, storage_path=str(folder / 'WebView'))
