import hashlib
import hmac
import json
import os
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from contextlib import closing

ADMIN = 'أدمن'
CASHIER = 'كاشير'


def digest(pin, salt):
    return hashlib.pbkdf2_hmac('sha256', pin.encode(), salt, 600000)


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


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
        self._lock = threading.RLock()
        self._rev = -1
        self._retry = 0
        self._window = None
        self._pending_restore = None
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS users(role TEXT PRIMARY KEY, salt BLOB, token BLOB);
                CREATE TABLE IF NOT EXISTS store(id INTEGER PRIMARY KEY, revision INTEGER, data TEXT);
                CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY, data TEXT);
            ''')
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

    def configured(self):
        with closing(sqlite3.connect(self._path)) as db:
            return bool(db.execute('SELECT 1 FROM users').fetchone())

    def setup(self, admin_pin, cashier_pin):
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
                return False
            with closing(sqlite3.connect(self._path)) as db, db:
                for role, pin in [(ADMIN, admin_pin), (CASHIER, cashier_pin)]:
                    salt = os.urandom(16)
                    db.execute('INSERT INTO users VALUES(?,?,?)', (role, salt, digest(pin, salt)))
            return True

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

    def _read(self, db):
        revision, data = db.execute('SELECT revision,data FROM store WHERE id=1').fetchone()
        state = json.loads(data)
        state['sales'] = [json.loads(row[0]) for row in db.execute('SELECT data FROM sales ORDER BY id DESC')]
        return revision, state

    def login(self, role, pin):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if time.monotonic() < self._retry:
                return None
            row = db.execute('SELECT salt,token FROM users WHERE role=?', (role,)).fetchone()
            if not row or not hmac.compare_digest(row[1], digest(pin, row[0])):
                self._retry = time.monotonic() + 1
                return None
            self._role = role
            self._rev, state = self._read(db)
            return state

    def logout(self):
        with self._lock:
            self._role = None
            self._rev = -1

    def _sale(self, old, sale):
        if sale['id'] != len(old['sales']) + 1 or sale['user'] != self._role or not sale['items'] or sale.get('voided'):
            return False
        products = {p['id']: p for p in old['products'] if not p.get('hidden')}
        subtotal = 0
        for line in sale['items']:
            p = products.pop(line['id'], None)
            qty = line['qty']
            if p is None or line != dict(p, qty=qty):
                return False
            if p.get('unit') == 'weight':
                if not _is_num(qty) or qty <= 0 or qty != qty:
                    return False
                qty_m = _qty_milli(qty)
                if abs(float(qty) * 1000 - qty_m) > 1e-5:
                    return False
                stock_m = _qty_milli(p['stock'])
                if qty_m <= 0 or qty_m > stock_m:
                    return False
                p['stock'] = _round_qty((stock_m - qty_m) / 1000)
            else:
                if type(qty) is not int or not 0 < qty <= p['stock']:
                    return False
                p['stock'] -= qty
            subtotal += _line_cents(p['price'], qty)
        if not (0 <= sale['discount'] <= subtotal/100 and sale['paid'] >= sale['total'] and sale['method'] in ('نقدي', 'بطاقة', 'مقسم')):
            return False
        total_cents = round(sale['total'] * 100)
        if subtotal - round(sale['discount'] * 100) != total_cents:
            return False
        if sale['method'] == 'مقسم':
            cash_paid = sale.get('cashPaid')
            card_paid = sale.get('cardPaid')
            if not isinstance(cash_paid, (int, float)) or not isinstance(card_paid, (int, float)):
                return False
            if cash_paid < 0 or card_paid < 0 or round(cash_paid * 100) + round(card_paid * 100) != total_cents:
                return False
            cash_received = sale.get('cashReceived', cash_paid)
            if not isinstance(cash_received, (int, float)) or round(cash_received * 100) + round(card_paid * 100) != round(sale['paid'] * 100):
                return False
        old['sales'].insert(0, sale)
        return True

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
                if not is_voided:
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
                sale['paid'] = new_total / 100
                sale['method'] = new_method
                sale['cashPaid'] = new_cash / 100
                sale['cardPaid'] = new_card / 100
                sale['cashReceived'] = 0 if is_voided else new_cash / 100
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

                db.execute('UPDATE sales SET data=? WHERE id=?', (json.dumps(sale, ensure_ascii=False), sale_id))
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                state['sales'] = [json.loads(r[0]) for r in db.execute('SELECT data FROM sales ORDER BY id DESC')]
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
            if not self._role:
                return False
            db.execute('BEGIN IMMEDIATE')
            rev, old = self._read(db)
            if self._rev != rev:
                return False
            sales = state['sales']
            if len(sales) == len(old['sales']) + 1:
                if not self._sale(old, sales[0]) or state != old:
                    return False
                db.execute('INSERT INTO sales VALUES (?,?)', (sales[0]['id'], json.dumps(sales[0], ensure_ascii=False)))
            elif self._role == ADMIN and len(sales) == len(old['sales']):
                changed = [(a,b) for a,b in zip(old['sales'], sales) if a != b]
                if any(a.get('voided') or b != dict(a, voided=True) for a,b in changed):
                    return False
                for _, s in changed:
                    db.execute('UPDATE sales SET data=? WHERE id=?', (json.dumps(s, ensure_ascii=False), s['id']))
            else:
                return False
            data = {k:v for k,v in state.items() if k != 'sales'}
            db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
            db.commit()
            self._rev += 1
            return True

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
