import hashlib
import hmac
import json
import os
import sqlite3
import threading
import time
from pathlib import Path
from contextlib import closing

ADMIN = 'أدمن'
CASHIER = 'كاشير'


def digest(pin, salt):
    return hashlib.pbkdf2_hmac('sha256', pin.encode(), salt, 600000)


class StoreAPI:
    def __init__(self, path):
        self._path = path
        self._role = None
        self._lock = threading.RLock()
        self._rev = -1
        self._retry = 0
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS users(role TEXT PRIMARY KEY, salt BLOB, token BLOB);
                CREATE TABLE IF NOT EXISTS store(id INTEGER PRIMARY KEY, revision INTEGER, data TEXT);
                CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY, data TEXT);
            ''')
            empty = dict(products=[], moves=[], name='codex', width=80, auto=False)
            db.execute('INSERT OR IGNORE INTO store VALUES(1,0,?)', (json.dumps(empty),))
            if db.execute('PRAGMA user_version').fetchone()[0] < 1:
                # الاسم الافتراضي السابق يتحول مرة واحدة فقط إلى codex،
                # أما الاسم الذي كتبه المستخدم فيبقى كما هو
                state = json.loads(db.execute('SELECT data FROM store WHERE id=1').fetchone()[0])
                if state.get('name') == 'متجر زاد':
                    state['name'] = 'codex'
                    db.execute('UPDATE store SET data=? WHERE id=1',
                               (json.dumps(state, ensure_ascii=False),))
                db.execute('PRAGMA user_version = 1')

    def shop(self):
        with closing(sqlite3.connect(self._path)) as db:
            return json.loads(db.execute('SELECT data FROM store WHERE id=1').fetchone()[0])['name']

    def configured(self):
        with closing(sqlite3.connect(self._path)) as db:
            return bool(db.execute('SELECT 1 FROM users').fetchone())

    def setup(self, admin_pin, cashier_pin):
        with self._lock:
            if self.configured() or admin_pin == cashier_pin or min(len(admin_pin), len(cashier_pin)) < 4:
                return False
            with closing(sqlite3.connect(self._path)) as db, db:
                for role, pin in [(ADMIN, admin_pin), (CASHIER, cashier_pin)]:
                    salt = os.urandom(16)
                    db.execute('INSERT INTO users VALUES(?,?,?)', (role, salt, digest(pin, salt)))
            return True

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
            if p is None or type(qty) is not int or not 0 < qty <= p['stock'] or line != dict(p, qty=qty):
                return False
            p['stock'] -= qty
            subtotal += round(p['price'] * 100) * qty
        if not (0 <= sale['discount'] <= subtotal/100 and sale['paid'] >= sale['total'] and sale['method'] in ('نقدي', 'بطاقة')):
            return False
        if subtotal - round(sale['discount'] * 100) != round(sale['total'] * 100):
            return False
        old['sales'].insert(0, sale)
        return True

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

    def backup(self):
        with self._lock:
            if self._role != ADMIN:
                return False
            folder = Path.home() / 'Documents'
            folder.mkdir(exist_ok=True)
            name = folder / time.strftime('Zad-%Y%m%d-%H%M%S.sqlite')
            with closing(sqlite3.connect(self._path)) as db, closing(sqlite3.connect(name)) as dest:
                db.backup(dest)
            return True


if __name__ == '__main__':
    import webview
    folder = Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'ZadPOS'
    folder.mkdir(parents=True, exist_ok=True)
    app = StoreAPI(folder / 'store.sqlite')
    markup = (Path(__file__).parent / 'dist' / 'index.html').read_text(encoding='utf8')
    markup = markup.replace('<head>', '<head><script>window.__ZAD_DESKTOP__=true</script>', 1)
    webview.create_window(f'{app.shop()} | المبيعات والمخزون', html=markup, js_api=app, width=1440, height=900, min_size=(1000, 700), maximized=True)
    webview.start(gui='edgechromium', private_mode=False, storage_path=str(folder / 'WebView'))
