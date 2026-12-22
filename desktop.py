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
        if not (0 <= sale['discount'] <= subtotal/100 and sale['method'] in ('نقدي', 'بطاقة', 'مقسم', 'آجل')):
            return False
        total_cents = round(sale['total'] * 100)
        if subtotal - round(sale['discount'] * 100) != total_cents:
            return False
        if sale['method'] == 'آجل':
            cid = sale.get('customerId')
            customers = old.get('customers', [])
            cust = next((c for c in customers if c.get('id') == cid), None)
            if not cust:
                return False
            if (
                round(float(sale.get('cashPaid', 0) or 0) * 100) != 0
                or round(float(sale.get('cardPaid', 0) or 0) * 100) != 0
                or round(float(sale.get('creditPaid', 0) or 0) * 100) != 0
                or round(float(sale.get('paid', 0) or 0) * 100) != 0
            ):
                return False
        else:
            if sale['paid'] < sale['total']:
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
        shift_id = sale.get('shiftId')
        if shift_id is not None:
            shifts = old.get('shifts', [])
            sh = next((x for x in shifts if x.get('id') == shift_id), None)
            if not sh or sh.get('status') != 'open' or sh.get('user') != self._role:
                return False
        old['sales'].insert(0, sale)
        return True

    def _calc_shift_metrics(self, shift, sales, expenses, debt_payments=None):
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
        expected_c = open_c + cash_c + debt_cash_c - exp_c
        return {
            'salesCount': sales_count,
            'cashSales': cash_c / 100,
            'cardSales': card_c / 100,
            'splitCashSales': split_cash_c / 100,
            'splitCardSales': split_card_c / 100,
            'cashRefunds': refund_cash_c / 100,
            'cashExpenses': exp_c / 100,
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
                if any(s.get('status') == 'open' and s.get('user') == self._role for s in shifts):
                    db.rollback()
                    return {'ok': False, 'error': 'توجد وردية مفتوحة بالفعل لهذا الحساب'}
                new_id = max((int(s.get('id', 0)) for s in shifts), default=0) + 1
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                shift = {
                    'id': new_id,
                    'user': self._role,
                    'cashierName': cashier_name,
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
                if self._role != ADMIN and target.get('user') != self._role:
                    db.rollback()
                    return {'ok': False, 'error': 'لا يمكنك إغلاق وردية مستخدم آخر'}
                closed_at = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                target['closedAt'] = closed_at
                m = self._calc_shift_metrics(
                    target,
                    state['sales'],
                    state.get('expenses', []),
                    state.get('debtPayments', []),
                )
                actual_val = round(float(actual) * 100) / 100
                variance_val = round((actual_val - m['expectedCash']) * 100) / 100
                target.update(m)
                target['status'] = 'closed'
                target['actualCash'] = actual_val
                target['variance'] = variance_val
                if note:
                    target['note'] = note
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
                    db.execute('UPDATE sales SET data=? WHERE id=?', (json.dumps(s, ensure_ascii=False), s['id']))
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
                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                state['sales'] = [json.loads(r[0]) for r in db.execute('SELECT data FROM sales ORDER BY id DESC')]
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

                db.execute('INSERT INTO sales VALUES (?,?)', (saved_sale['id'], json.dumps(saved_sale, ensure_ascii=False)))
                data = {k: v for k, v in old.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                old['sales'] = [json.loads(r[0]) for r in db.execute('SELECT data FROM sales ORDER BY id DESC')]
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
                    db.execute('UPDATE sales SET data=? WHERE id=?', (json.dumps(s, ensure_ascii=False), sid))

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

                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                state['sales'] = [json.loads(r[0]) for r in db.execute('SELECT data FROM sales ORDER BY id DESC')]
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
                    db.execute('UPDATE sales SET data=? WHERE id=?', (json.dumps(s, ensure_ascii=False), s['id']))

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

                data = {k: v for k, v in state.items() if k != 'sales'}
                db.execute('UPDATE store SET revision=revision+1,data=? WHERE id=1', (json.dumps(data, ensure_ascii=False),))
                db.commit()
                self._rev += 1
                state['sales'] = [json.loads(r[0]) for r in db.execute('SELECT data FROM sales ORDER BY id DESC')]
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
            # Protect closed shifts from being altered or deleted via generic save()
            old_closed = {s['id']: s for s in old.get('shifts', []) if s.get('status') == 'closed'}
            new_shifts_map = {s['id']: s for s in state.get('shifts', []) if isinstance(s, dict) and 'id' in s}
            for sid, closed_shift in old_closed.items():
                if new_shifts_map.get(sid) != closed_shift:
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
