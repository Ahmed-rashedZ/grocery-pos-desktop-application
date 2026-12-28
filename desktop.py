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
import tempfile
import threading
import time
import xml.etree.ElementTree as ET
import zipfile
from xml.sax.saxutils import escape as xml_escape
from datetime import datetime, timezone
from pathlib import Path
from contextlib import closing

ADMIN = 'أدمن'
CASHIER = 'كاشير'
APP_VERSION = '1.7.0'
DEFAULT_CASHIER_PERMS = {
    'canReturn': True,
    'canDiscount': True,
    'canDebts': True,
    'canCreditSale': True,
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
        if len({h.strip().casefold() for h in headers}) != len(headers):
            raise ValueError('عناوين الأعمدة مكررة. عدّل الأسماء قبل الاستيراد')
        rows = []
        for r in matrix[1:]:
            rows.append({headers[i]: (r[i] if i < len(r) else '') for i in range(width)})
        return headers, rows


def _excel_col_letter(idx):
    out = ''
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


_XML_BAD_RE = re.compile(r'[\x00-\x08\x0B\x0C\x0E-\x1F]')


def _xml_safe_text(val):
    return xml_escape(_XML_BAD_RE.sub('', str(val if val is not None else '')))


def _write_export(dest, sheet, headers, rows):
    if dest.suffix.lower() != '.csv':
        return _write_xlsx_file(dest, sheet, headers, rows)
    def cell(value):
        if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@')):
            return "'" + value
        return value
    with dest.open('w', encoding='utf-8-sig', newline='') as output:
        writer = csv.writer(output)
        writer.writerow(map(cell, headers))
        count = 0
        for row in rows:
            writer.writerow(map(cell, row))
            count += 1
        return count


def _write_xlsx_file(dest_path, sheet_name, headers, rows_iter):
    """Minimal pure-Python RTL OpenXML (.xlsx) writer — zero external dependencies."""
    clean_sheet = _XML_BAD_RE.sub('', str(sheet_name or 'Sheet1')).strip()
    for ch in r'[]:*?/\\':
        clean_sheet = clean_sheet.replace(ch, ' ')
    clean_sheet = (clean_sheet or 'Sheet1')[:31]

    def cell_xml(col_idx, row_num, val, style_idx=0):
        ref = f'{_excel_col_letter(col_idx)}{row_num}'
        s_attr = f' s="{style_idx}"' if style_idx else ''
        if isinstance(val, bool):
            txt = 'نعم' if val else 'لا'
            return f'<c r="{ref}" t="inlineStr"{s_attr}><is><t xml:space="preserve">{txt}</t></is></c>'
        if isinstance(val, (int, float)) and math.isfinite(float(val)):
            return f'<c r="{ref}"{s_attr}><v>{val}</v></c>'
        txt = _xml_safe_text(val)
        return f'<c r="{ref}" t="inlineStr"{s_attr}><is><t xml:space="preserve">{txt}</t></is></c>'

    # Write worksheet XML to a temp file so even large exports keep memory tiny.
    count = 0
    with tempfile.NamedTemporaryFile('w', encoding='utf-8', delete=False, suffix='.xml') as tmp_ws:
        ws_path = tmp_ws.name
        tmp_ws.write(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>'
            '<sheetFormatPr defaultRowHeight="20"/>'
            '<sheetData>'
        )
        hdr_cells = ''.join(cell_xml(ci, 1, h, style_idx=1) for ci, h in enumerate(headers))
        tmp_ws.write(f'<row r="1" ht="24" customHeight="1">{hdr_cells}</row>')
        row_num = 2
        for row in rows_iter:
            cells = ''.join(cell_xml(ci, row_num, v) for ci, v in enumerate(row))
            tmp_ws.write(f'<row r="{row_num}">{cells}</row>')
            row_num += 1
            count += 1
        tmp_ws.write('</sheetData></worksheet>')

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        '</Types>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>'
    )
    wb_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f'<sheets><sheet name="{_xml_safe_text(clean_sheet)}" sheetId="1" r:id="rId1"/></sheets>'
        '</workbook>'
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        '</Relationships>'
    )
    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2">'
        '<font><sz val="11"/><name val="Arial"/></font>'
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>'
        '</fonts>'
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF008961"/></patternFill></fill>'
        '</fills>'
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="2">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">'
        '<alignment horizontal="right" vertical="center"/></xf>'
        '</cellXfs>'
        '</styleSheet>'
    )

    try:
        with zipfile.ZipFile(str(dest_path), 'w', compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr('[Content_Types].xml', content_types)
            zf.writestr('_rels/.rels', rels)
            zf.writestr('xl/workbook.xml', wb_xml)
            zf.writestr('xl/_rels/workbook.xml.rels', wb_rels)
            zf.writestr('xl/styles.xml', styles_xml)
            zf.write(ws_path, 'xl/worksheets/sheet1.xml')
    finally:
        try:
            os.unlink(ws_path)
        except Exception:
            pass
    return count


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


def _local_stamp(value):
    raw = str(value or '')
    try:
        return datetime.fromisoformat(raw.replace('Z', '+00:00')).astimezone().strftime('%Y-%m-%d %H:%M')
    except (ValueError, OverflowError, OSError):
        return raw.replace('T', ' ')[:16]


def _cost_cents(micros):
    return (1 if micros >= 0 else -1) * ((abs(micros) + 5000) // 10000)


def _cost_micros(items):
    return (sum(round(float(i.get('cost') or 0) * 1_000_000) * _qty_milli(i['qty'])
                for i in items) + 500) // 1000


def _item_cents(item, qty=None):
    qty = item['qty'] if qty is None else qty
    if item.get('boxQty'):
        # Distribute box cents across pieces, retaining the remainder on the line.
        size = item['boxSize']
        boxed = item['boxQty'] * size
        units = min(int(qty), boxed)
        return (round(item['boxPrice'] * 100) * units + size // 2) // size + _line_cents(item['price'], qty - units)
    return _line_cents(item['price'], qty)


def _record_loss(state, product, qty, reason, actor, date, sale_id=None):
    # Attribute at disposal time, even when the original sale was in a different shift.
    shift_id = next((s['id'] for s in state.get('shifts', []) if s.get('status') == 'open'), None)
    loss = dict(productId=product['id'], name=product['name'], qty=qty, shiftId=shift_id,
                unit=product.get('unit', 'piece'), date=date, user=actor,
                reason=reason, loss=(_cost_micros([dict(product, qty=qty)]) + 5000) // 10000 / 100)
    if sale_id is not None:
        loss['saleId'] = sale_id
    state.setdefault('waste', []).insert(0, loss)


def _installed_printers():
    import clr
    clr.AddReference('System.Drawing')
    from System.Drawing.Printing import PrinterSettings
    names = [str(name) for name in PrinterSettings.InstalledPrinters]
    return names, str(PrinterSettings().PrinterName or '')


def _printer_problem(name):
    """Read the Windows spooler's last known state without sending a print job."""
    import ctypes as c
    from ctypes import wintypes as w

    class PrinterInfo(c.Structure):
        # PRINTER_INFO_2W: 13 pointers including pDevMode and pSecurityDescriptor.
        _fields_ = [('server', c.c_void_p), ('name', c.c_void_p), ('share', c.c_void_p),
                    ('port', w.LPWSTR), ('rest', c.c_void_p * 9),
                    ('attributes', w.DWORD), ('priority', w.DWORD), ('defaultPriority', w.DWORD),
                    ('start', w.DWORD), ('end', w.DWORD), ('status', w.DWORD),
                    ('jobs', w.DWORD), ('ppm', w.DWORD)]

    spool = c.WinDLL('winspool.drv', use_last_error=True)
    spool.OpenPrinterW.argtypes = [w.LPWSTR, c.POINTER(w.HANDLE), c.c_void_p]
    spool.GetPrinterW.argtypes = [w.HANDLE, w.DWORD, c.c_void_p, w.DWORD, c.POINTER(w.DWORD)]
    spool.ClosePrinter.argtypes = [w.HANDLE]
    handle = w.HANDLE()
    if not spool.OpenPrinterW(name, c.byref(handle), None):
        return 'تعذّر فتح الطابعة المختارة. تحقق من توصيلها وتعريفها.'
    try:
        size = w.DWORD()
        spool.GetPrinterW(handle, 2, None, 0, c.byref(size))
        if size.value < c.sizeof(PrinterInfo):
            return 'تعذّرت قراءة حالة الطابعة.'
        buf = c.create_string_buffer(size.value)
        if not spool.GetPrinterW(handle, 2, buf, len(buf), c.byref(size)):
            return 'تعذّرت قراءة حالة الطابعة.'
        info = PrinterInfo.from_buffer(buf)
        if (info.port or '').upper() in ('FILE:', 'PORTPROMPT:', 'SHRFAX:', 'NUL:') or name.lower().startswith(
                ('microsoft print to pdf', 'microsoft xps', 'onenote', 'fax')):
            return 'الطابعة افتراضية. اختر طابعة إيصالات أو استخدم نافذة الطباعة.'
        if info.attributes & 0x400 or info.status & (0x80 | 0x1000):
            return 'الطابعة غير متصلة.'
        if info.status & (0x10 | 0x40):
            return 'لا يوجد ورق أو توجد مشكلة في الورق.'
        if info.status & 0x8:
            return 'الورق عالق في الطابعة.'
        if info.status & 0x400000:
            return 'غطاء الطابعة مفتوح.'
        if info.status & (1 | 2 | 4 | 0x100000 | 0x80000 | 0x40000 | 0x200000):
            return 'الطابعة متوقفة أو تحتاج تدخلاً.'
        return ''
    finally:
        spool.ClosePrinter(handle)


# The order of the lists is part of the desktop API. New transactions are
# prepended, so reverse positions stay stable when another payment is added.
_COLLECTIONS = {
    'products': 'pos_products',
    'purchases': 'pos_purchases',
    'debtPayments': 'pos_payments',
    'shifts': 'pos_shifts',
    'expenses': 'pos_expenses',
    'moves': 'pos_moves',
    'waste': 'pos_waste',
}


class StoreAPI:
    def __init__(self, path):
        self._path = path
        self._role = None
        self._actor_name = ''
        self._actor_id = None
        self._permissions = dict(DEFAULT_CASHIER_PERMS)
        self._lock = threading.RLock()
        self._phone_link = None
        self._rev = -1
        self._retry = 0
        self._window = None
        self._print_lock = threading.Lock()
        self._pending_restore = None
        self._backup_step = ""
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
            self._ensure_stocktake_schema(db)
            empty = dict(
                products=[],
                moves=[],
                expenses=[],
                name='NIVO',
                width=80,
                auto=False,
                lowStockThreshold=5,
                expiryAlertDays=30,
            )
            if not db.execute('SELECT 1 FROM store WHERE id=1').fetchone():
                db.execute('INSERT INTO store VALUES(1,0,?)', (json.dumps(empty),))

            self._ensure_collections(db)

    def _ensure_collections(self, db):
        # All DDL and the split of the legacy JSON commit together.
        if db.execute("SELECT 1 FROM meta WHERE key='collections_v1'").fetchone():
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not set(_COLLECTIONS.values()).issubset(tables):
                raise ValueError('جداول المتجر غير مكتملة. راجع النسخة الاحتياطية')
            return
        if not db.in_transaction:
            db.execute('BEGIN IMMEDIATE')
        db.execute("""CREATE TABLE pos_products(
            id INTEGER PRIMARY KEY, position INTEGER NOT NULL, stock NUMERIC NOT NULL, data TEXT NOT NULL)""")
        for table in list(_COLLECTIONS.values())[1:]:
            db.execute(f"CREATE TABLE {table}(position INTEGER PRIMARY KEY, data TEXT NOT NULL)")
        db.execute("""CREATE INDEX pos_open_shift ON pos_shifts(json_extract(data,'$.status'))""")
        data = json.loads(db.execute("SELECT data FROM store WHERE id=1").fetchone()[0])
        self._write_state(db, data, migrating=True)
        db.execute("INSERT INTO meta VALUES('collections_v1','1')")
        # Never leave a migrated store marked as readable by an old binary.
        db.execute("UPDATE meta SET value=? WHERE key='app_version'", (APP_VERSION,))

    def _write_state(self, db, state, migrating=False, changed=None):
        data = self._strip_meta(state)
        for key, table in _COLLECTIONS.items():
            rows = data.get(key, [])
            if not isinstance(rows, list):
                raise ValueError(f'قائمة غير صالحة في بيانات المتجر: {key}')
            if key in data:
                data[key] = []
            if changed is not None and key not in changed:
                continue
            if key == 'products':
                ids = {p['id'] for p in rows}
                if len(ids) != len(rows) or any(type(i) is not int for i in ids):
                    raise ValueError('معرفات الأصناف مكررة أو غير صالحة')
                removed = [row for row in db.execute('SELECT id FROM pos_products') if row[0] not in ids]
                db.executemany('DELETE FROM pos_products WHERE id=?', removed)
                db.executemany("""INSERT INTO pos_products VALUES(?,?,?,?)
                    ON CONFLICT(id) DO UPDATE SET position=excluded.position,
                        stock=excluded.stock,data=excluded.data
                    WHERE position<>excluded.position OR stock<>excluded.stock OR data<>excluded.data""",
                    ((p['id'], i, p['stock'], json.dumps({k:v for k,v in p.items() if k != 'stock'},
                        ensure_ascii=False)) for i,p in enumerate(rows)))
            else:
                db.execute(f'DELETE FROM {table} WHERE position>=?', (len(rows),))
                db.executemany(f"""INSERT INTO {table} VALUES(?,?)
                    ON CONFLICT(position) DO UPDATE SET data=excluded.data WHERE data<>excluded.data""",
                    ((i, json.dumps(record, ensure_ascii=False)) for i,record in enumerate(reversed(rows))))
        db.execute('UPDATE store SET revision=revision+?,data=? WHERE id=1',
                   (0 if migrating else 1, json.dumps(data, ensure_ascii=False)))

    def _store_state(self, db, keys=None):
        rev, raw = db.execute('SELECT revision,data FROM store WHERE id=1').fetchone()
        state = json.loads(raw)
        for key in (_COLLECTIONS if keys is None else keys):
            if key not in state:
                continue
            if key == 'products':
                state[key] = [dict(json.loads(raw), stock=qty) for raw,qty in db.execute(
                    'SELECT data,stock FROM pos_products ORDER BY position')]
            else:
                table = _COLLECTIONS[key]
                state[key] = [json.loads(row[0]) for row in db.execute(
                    f'SELECT data FROM {table} ORDER BY position DESC')]
        return rev, state

    def set_window(self, window):
        self._window = window

    def list_printers(self):
        if self._role != ADMIN:
            return {'ok': False, 'error': 'الإعدادات للأدمن فقط'}
        try:
            names, default = _installed_printers()
            return {'ok': True, 'printers': names, 'default': default}
        except Exception:
            return {'ok': False, 'error': 'تعذّر تحميل الطابعات. تحقق من خدمة الطباعة في ويندوز.'}

    def label_settings(self):
        if self._role != ADMIN:
            return {}
        try:
            data = json.loads(Path(self._path).with_name("label-settings.json").read_text(encoding="utf8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def save_label_settings(self, options):
        # Device-local and separate from the store database and receipt printer.
        if self._role != ADMIN or not isinstance(options, dict):
            return False
        clean = {}
        for key in ("price", "store", "a4"):
            if type(options.get(key)) is not bool:
                return False
            clean[key] = options[key]
        for key, limit in (("size", 2), ("gap", 5)):
            if type(options.get(key)) is not int or not 0 <= options[key] <= limit:
                return False
            clean[key] = options[key]
        for key in ("rollPrinter", "sheetPrinter"):
            if not isinstance(options.get(key), str) or len(options[key]) > 512:
                return False
            clean[key] = options[key]
        with self._lock:
            try:
                path = Path(self._path).with_name("label-settings.json")
                temp = path.with_suffix(".tmp")
                temp.write_text(json.dumps(clean, ensure_ascii=False), encoding="utf8")
                temp.replace(path)
                return True
            except OSError:
                return False

    def print_labels(self, printer, width, height):
        if self._role != ADMIN:
            return {'ok': False, 'error': 'طباعة الملصقات للأدمن فقط'}
        if not isinstance(printer, str) or not printer.strip():
            return {'ok': False, 'error': 'اختر طابعة الملصقات'}
        if (width, height) not in ((40, 30), (50, 30), (60, 40), (210, 297)):
            return {'ok': False, 'error': 'مقاس الورق غير مدعوم'}
        return self._print_webview(printer, (width, height))

    def print_receipt(self, printer=''):
        return self._print_webview(printer)

    def _print_webview(self, printer, label_size=None):
        if not self._role or self._window is None:
            return {'ok': False, 'error': 'سجّل الدخول أولاً'}
        if not self._print_lock.acquire(blocking=False):
            return {'ok': False, 'error': 'هناك أمر طباعة قيد التنفيذ.'}
        try:
            from System import Action
            names, default = _installed_printers()
            name = printer or default
            if name not in names:
                return {'ok': False, 'error': 'الطابعة المختارة غير موجودة. راجع الإعدادات.'}
            problem = _printer_problem(name)
            if problem:
                return {'ok': False, 'error': problem}
            view = self._window.native.webview
            jobs = []

            def submit():
                core = view.CoreWebView2
                settings = core.Environment.CreatePrintSettings()
                settings.PrinterName = name
                settings.ShouldPrintHeaderAndFooter = False
                settings.MarginTop = settings.MarginBottom = 0.0
                settings.MarginLeft = settings.MarginRight = 0.0
                if label_size:
                    from Microsoft.Web.WebView2.Core import CoreWebView2PrintMediaSize
                    settings.MediaSize = CoreWebView2PrintMediaSize.Custom
                    settings.PageWidth = label_size[0] / 25.4
                    settings.PageHeight = label_size[1] / 25.4
                    settings.ScaleFactor = 1.0
                    settings.Copies = 1
                jobs.append(core.PrintAsync(settings))

            view.Invoke(Action(submit))
            if not jobs[0].Wait(30000):
                return {'ok': False, 'error': 'انتهت مهلة الطباعة. راجع طابور الطابعة قبل إعادة المحاولة.'}
            if str(jobs[0].Result) != 'Succeeded':
                return {'ok': False, 'error': 'لم تؤكد الطابعة قبول أمر الطباعة. راجع الاتصال والورق والطابور.'}
            return {'ok': True, 'printer': name}
        except Exception:
            return {'ok': False, 'error': 'تعذّر تأكيد الطباعة. راجع الطابور وتعريف الطابعة وWebView2.'}
        finally:
            self._print_lock.release()

    def device_layout(self):
        try:
            value = Path(self._path).with_name("device-layout.txt").read_text(encoding="ascii").strip()
        except (OSError, UnicodeError):
            return "touch"
        return value if value in ("normal", "touch", "fast") else "touch"

    def set_device_layout(self, mode):
        if self._role != ADMIN or mode not in ("normal", "touch", "fast"):
            return False
        path = Path(self._path).with_name("device-layout.txt")
        staged = path.with_suffix(".tmp")
        try:
            staged.write_text(mode, encoding="ascii")
            staged.replace(path)
            return True
        except OSError:
            return False

    def update_info(self):
        with closing(sqlite3.connect(self._path)) as db:
            row = db.execute("SELECT value FROM meta WHERE key='update_backup'").fetchone()
            return {'version': APP_VERSION, 'backup': row[0] if row else ''}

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
        rev, state = self._store_state(db, ())
        entry = {
            'date': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
            'user': user_label or self._actor_name or self._role or 'نظام',
            'action': action,
            'details': details,
        }
        state['authAuditLog'] = [entry] + list(state.get('authAuditLog', []))[:199]
        self._write_state(db, state, changed=())
        if self._rev == rev:
            self._rev += 1

    def _get_admin_display_name(self, db):
        row = db.execute("SELECT value FROM meta WHERE key='admin_display_name'").fetchone()
        name = str(row[0] or '').strip() if row else ''
        return name or ADMIN

    def _set_admin_display_name(self, db, name):
        clean = str(name or '').strip() or ADMIN
        db.execute(
            'INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)',
            ('admin_display_name', clean),
        )
        return clean

    def get_admin_account(self):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه البيانات متاحة للأدمن فقط'}
            return {'ok': True, 'name': self._get_admin_display_name(db)}

    def save_admin_account(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db, db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه العملية للأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات حساب الأدمن غير صالحة'}
            raw_name = str(payload.get('name') or '').strip()
            pin = str(payload.get('pin') or '')
            if not raw_name:
                return {'ok': False, 'error': 'أدخل اسم الأدمن'}
            if len(raw_name) > 64:
                return {'ok': False, 'error': 'اسم الأدمن طويل جداً (الحد الأقصى 64 حرفاً)'}
            if pin and (not pin.strip() or len(pin) < 4 or len(pin) > 128):
                return {'ok': False, 'error': 'كلمة مرور الأدمن يجب أن تكون 4 خانات على الأقل'}
            dup = db.execute(
                'SELECT 1 FROM cashiers WHERE lower(trim(name)) = lower(?) LIMIT 1',
                (raw_name,),
            ).fetchone()
            if dup:
                return {'ok': False, 'error': 'هذا الاسم مستخدم لحساب كاشير — اختر اسماً آخر'}
            old_name = self._get_admin_display_name(db)
            name_changed = raw_name != old_name
            pin_changed = bool(pin)
            if not name_changed and not pin_changed:
                return {'ok': False, 'error': 'لم يتم تغيير الاسم أو كلمة المرور'}
            if name_changed:
                self._set_admin_display_name(db, raw_name)
                self._actor_name = raw_name
            if pin_changed:
                salt = os.urandom(16)
                db.execute('INSERT OR REPLACE INTO users VALUES(?,?,?)', (ADMIN, salt, digest(pin, salt)))
            details_parts = []
            if name_changed:
                details_parts.append(f'تعديل اسم الأدمن من "{old_name}" إلى "{raw_name}"')
            if pin_changed:
                details_parts.append('تحديث كلمة مرور الأدمن')
            self._append_auth_audit(db, 'admin_updated', ' • '.join(details_parts), raw_name)
            _, st = self._read(db)
            return {'ok': True, 'adminName': raw_name, 'state': st}

    def setup(self, admin_pin, cashier_pin=None):
        res = self.setup_with_recovery(admin_pin, cashier_pin)
        return bool(res.get('ok'))

    def setup_with_recovery(self, admin_pin, cashier_pin=None, admin_name=''):
        with self._lock:
            admin_pin = str(admin_pin or '')
            clean_name = str(admin_name or '').strip() or ADMIN
            if len(clean_name) > 64:
                return {'ok': False, 'error': 'اسم الأدمن طويل جداً (الحد الأقصى 64 حرفاً)'}
            if (
                self.configured()
                or not admin_pin.strip()
                or len(admin_pin) < 4
                or len(admin_pin) > 128
            ):
                return {'ok': False, 'error': 'اختر كلمة مرور للأدمن (4 خانات على الأقل)'}
            recovery_key = _gen_recovery_key()
            with closing(sqlite3.connect(self._path)) as db, db:
                salt = os.urandom(16)
                db.execute('INSERT INTO users VALUES(?,?,?)', (ADMIN, salt, digest(admin_pin, salt)))
                self._set_admin_display_name(db, clean_name)
                self._save_recovery_key(db, recovery_key)
                self._append_auth_audit(
                    db,
                    'recovery_key_regenerated',
                    f'إنشاء حساب الأدمن ({clean_name}) وتوليد مفتاح الاستعادة عند الإعداد الأول',
                    'نظام',
                )
            return {'ok': True, 'recoveryKey': recovery_key, 'adminName': clean_name}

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
            admin_name = self._get_admin_display_name(db)
            rows = db.execute(
                'SELECT id, name FROM cashiers WHERE enabled=1 ORDER BY id ASC'
            ).fetchall()
            named = [
                {'type': 'cashier', 'id': r[0], 'name': r[1]}
                for r in rows
            ]
            return [
                {'type': 'admin', 'id': 'admin', 'name': admin_name},
                *named,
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
            admin_display = self._get_admin_display_name(db)
            if not name or name.lower() in (ADMIN.lower(), admin_display.lower()):
                return {'ok': False, 'error': 'أدخل اسماً صالحاً للكاشير (مختلفاً عن اسم الأدمن)'}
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
        d = _local_stamp(sale.get('date'))[:10]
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
            ('cashier', 'TEXT'),
            ('date_day', 'TEXT'),
            ('shift_id', 'INTEGER'),
            ('customer_id', 'INTEGER'),
            ('method', 'TEXT'),
            ('voided', 'INTEGER DEFAULT 0'),
        ):
            if name not in cols:
                db.execute(f'ALTER TABLE sales ADD COLUMN {name} {ctype}')
        db.executescript('''
            CREATE TABLE IF NOT EXISTS cashier_daily(
                cashier TEXT, date_day TEXT, sales_count INTEGER, revenue_c INTEGER,
                cost_micro INTEGER, cash_c INTEGER, card_c INTEGER, credit_c INTEGER,
                outstanding_c INTEGER, returned_c INTEGER, PRIMARY KEY(cashier,date_day)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS credit_ledger(
                id INTEGER PRIMARY KEY, cashier TEXT, date_day TEXT, remaining_c INTEGER, data TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_credit_due ON credit_ledger(cashier,id DESC) WHERE remaining_c>0;
            CREATE TABLE IF NOT EXISTS sale_search(id INTEGER PRIMARY KEY, terms TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS idx_sales_cashier_day ON sales(cashier, date_day, id DESC);
            CREATE TABLE IF NOT EXISTS sale_refunds(
                id INTEGER PRIMARY KEY, sale_id INTEGER, date_day TEXT, cashier TEXT, data TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_refunds_sale ON sale_refunds(sale_id);
            CREATE INDEX IF NOT EXISTS idx_refunds_day ON sale_refunds(date_day);
            CREATE INDEX IF NOT EXISTS idx_refunds_cashier ON sale_refunds(cashier,date_day);
            CREATE INDEX IF NOT EXISTS idx_sales_day ON sales(date_day);
            CREATE INDEX IF NOT EXISTS idx_sales_day_voided ON sales(date_day, voided, id DESC);
            CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id);
            CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customer_id);
            CREATE INDEX IF NOT EXISTS idx_sales_method_voided ON sales(method, voided);
            CREATE TABLE IF NOT EXISTS sales_daily_local(
                date_day TEXT PRIMARY KEY,
                sales_count INTEGER NOT NULL DEFAULT 0,
                revenue_c INTEGER NOT NULL DEFAULT 0,
                cost_micro INTEGER NOT NULL DEFAULT 0,
                cash_c INTEGER NOT NULL DEFAULT 0,
                card_c INTEGER NOT NULL DEFAULT 0,
                credit_sales_c INTEGER NOT NULL DEFAULT 0,
                credit_outstanding_c INTEGER NOT NULL DEFAULT 0,
                returned_c INTEGER NOT NULL DEFAULT 0
            );
        ''')
        if (db.execute("SELECT 1 FROM meta WHERE key='collections_v1'").fetchone()
                and db.execute("SELECT 1 FROM meta WHERE key='sale_indexes_v2'").fetchone()
                and db.execute("SELECT 1 FROM meta WHERE key='local_sales_v1'").fetchone()):
            return
        # Rebuild derived data once on upgrade. Original invoice JSON remains intact.
        if not db.execute("SELECT 1 FROM meta WHERE key='local_sales_v1'").fetchone():
            db.execute('DELETE FROM sales_daily_local')
            db.execute('UPDATE sales SET date_day=NULL')
            db.execute("INSERT INTO meta VALUES('local_sales_v1','1')")
        cur = db.execute('SELECT id, data FROM sales WHERE date_day IS NULL OR cashier IS NULL')
        while batch := cur.fetchmany(1000):
            updates = []
            for row_id, raw in batch:
                sale = json.loads(raw)
                updates.append((*self._sale_index_tuple(sale), self._sale_cashier_label(sale), row_id))
            db.executemany(
                'UPDATE sales SET date_day=?, shift_id=?, customer_id=?, method=?, voided=?, cashier=? WHERE id=?',
                updates,
            )
        # Backfill daily stats for any date_day missing from sales_daily_local
        missing_days = [
            r[0] for r in db.execute(
                'SELECT DISTINCT date_day FROM sales WHERE date_day IS NOT NULL AND date_day NOT IN (SELECT date_day FROM sales_daily_local)'
            ).fetchall()
        ]
        if missing_days:
            self._rebuild_all_missing_daily_agg(db, set(missing_days))

        # One transactional backfill on upgrade, without changing invoice history.
        for table in ('cashier_daily', 'credit_ledger', 'sale_search'):
            db.execute(f'DELETE FROM {table}')
        for day, raw in db.execute("SELECT date_day,data FROM sales"):
            sale = json.loads(raw)
            acc = [0] * 8
            self._agg_sale_into(acc, sale, posted=True)
            self._index_invoice(db, day, sale, acc)
        db.execute("INSERT OR REPLACE INTO meta VALUES('sale_indexes_v2','1')")

    def _index_invoice(self, db, day, sale, delta):
        label = self._sale_cashier_label(sale)
        db.execute("""INSERT INTO cashier_daily VALUES(?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(cashier,date_day) DO UPDATE SET
            sales_count=sales_count+excluded.sales_count, revenue_c=revenue_c+excluded.revenue_c,
            cost_micro=cost_micro+excluded.cost_micro, cash_c=cash_c+excluded.cash_c,
            card_c=card_c+excluded.card_c, credit_c=credit_c+excluded.credit_c,
            outstanding_c=outstanding_c+excluded.outstanding_c, returned_c=returned_c+excluded.returned_c""",
            (label, day, *delta))
        if sale.get('method') == 'آجل' or (sale.get('posted') or {}).get('method') == 'آجل':
            if sale.get('voided') or sale['method'] != 'آجل':
                db.execute('DELETE FROM credit_ledger WHERE id=?', (sale['id'],))
            else:
                entry = {k:sale.get(k) for k in ('id','date','customerId','customerName','total','creditPaid')}
                due = max(0, round(sale['total']*100) - round((sale.get('creditPaid') or 0)*100))
                db.execute('INSERT OR REPLACE INTO credit_ledger VALUES(?,?,?,?,?)',
                           (sale['id'],label,day,due,json.dumps(entry, ensure_ascii=False)))
        terms = [sale.get(k) for k in ('date','user','cashierName','customerName','method','note')]
        for line in sale.get('items', []):
            terms.extend((line.get('name'), line.get('code')))
        db.execute('INSERT OR REPLACE INTO sale_search VALUES(?,?)',
                   (sale['id'], '\n'.join(str(t) for t in terms if t)))

    def _agg_sale_into(self, acc, s, posted=False):
        remaining_total = s.get('total', 0) if not s.get('voided') else 0
        origin = s.get('posted') if posted else None
        if origin:
            s = {**s, **origin, 'voided': False}
        acc[7] += round(float(s.get('returnedTotal') or 0) * 100)
        if s.get('voided'):
            return
        acc[0] += 1  # sales_count
        tot_c = round(float(s.get('total', 0) or 0) * 100)
        acc[1] += tot_c  # revenue_c
        acc[2] += s['costMicros'] if origin else _cost_micros(s.get('items') or [])
        method = s.get('method')
        if s.get('method') == 'آجل':
            sc = sk = 0
        elif 'cashPaid' in s or 'cardPaid' in s:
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
            # Receivables belong to the issuer. Use the current invoice balance so
            # a return by another cashier cannot be mistaken for a debt payment.
            acc[5] += round(remaining_total * 100)
            paid_c = round(float(s.get('creditPaid', 0) or 0) * 100)
            acc[6] += max(0, round(remaining_total * 100) - paid_c)  # credit_outstanding_c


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
                self._agg_sale_into(acc, json.loads(raw), posted=True)
            except Exception:
                continue
        if buckets:
            db.executemany(
                '''INSERT OR REPLACE INTO sales_daily_local(
                    date_day, sales_count, revenue_c, cost_micro, cash_c, card_c,
                    credit_sales_c, credit_outstanding_c, returned_c
                ) VALUES (?,?,?,?,?,?,?,?,?)''',
                [(d, *acc) for d, acc in buckets.items()],
            )

    def _insert_sale_row(self, db, sale):
        d, sh_id, c_id, mth, v = self._sale_index_tuple(sale)
        # Historical prices and quantities belong on the ticket. Image data lives in the catalog.
        sale = dict(sale, items=[dict(it, pic='') if it.get('pic') else it for it in sale['items']])
        db.execute(
            'INSERT INTO sales(id, data, date_day, shift_id, customer_id, method, voided, cashier) VALUES (?,?,?,?,?,?,?,?)',
            (sale['id'], json.dumps(sale, ensure_ascii=False), d, sh_id, c_id, mth, v, self._sale_cashier_label(sale)),
        )
        acc = [0] * 8
        self._agg_sale_into(acc, sale, posted=True)
        self._add_daily_delta(db, d, acc)
        self._index_invoice(db, d, sale, acc)

    def _add_daily_delta(self, db, d, acc):
        db.execute("""INSERT INTO sales_daily_local VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(date_day) DO UPDATE SET
            sales_count=sales_count+excluded.sales_count, revenue_c=revenue_c+excluded.revenue_c,
            cost_micro=cost_micro+excluded.cost_micro, cash_c=cash_c+excluded.cash_c, card_c=card_c+excluded.card_c,
            credit_sales_c=credit_sales_c+excluded.credit_sales_c,
            credit_outstanding_c=credit_outstanding_c+excluded.credit_outstanding_c,
            returned_c=returned_c+excluded.returned_c""", (d, *acc))

    def _update_sale_row(self, db, sale):
        d, sh_id, c_id, mth, v = self._sale_index_tuple(sale)
        old = [0] * 8
        prior = db.execute('SELECT data FROM sales WHERE id=?', (sale['id'],)).fetchone()
        self._agg_sale_into(old, json.loads(prior[0]), posted=True)
        db.execute(
            'UPDATE sales SET data=?, date_day=?, shift_id=?, customer_id=?, method=?, voided=? WHERE id=?',
            (json.dumps(sale, ensure_ascii=False), d, sh_id, c_id, mth, v, sale['id']),
        )
        # Posted revenue and tender are immutable. Only the live receivable changes.
        new = [0] * 8
        self._agg_sale_into(new, sale, posted=True)
        delta = [a - b for a, b in zip(new, old)]
        self._add_daily_delta(db, d, delta)
        self._index_invoice(db, d, sale, delta)

    def _apply_refunds(self, db, acc, date_from, date_to, cashier=''):
        sql = 'SELECT data FROM sale_refunds WHERE date_day BETWEEN ? AND ?'
        args = [date_from or '', date_to or '9999-12-31']
        if cashier:
            sql += ' AND cashier=?'
            args.append(cashier)
        for (raw,) in db.execute(sql, args):
            entry = json.loads(raw)
            amount = round(entry['refund'] * 100)
            acc[1] -= amount
            acc[2] -= entry['costMicros']
            acc[3] -= round(entry['refundCash'] * 100)
            acc[4] -= round(entry['refundCard'] * 100)
            if entry['kind'] == 'return':
                acc[7] += amount
        acc[2] = _cost_cents(acc[2])
        return acc

    def _sum_daily_stats(self, db, date_from='', date_to='', invoices=False):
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
                COALESCE(SUM(cost_micro), 0),
                COALESCE(SUM(cash_c), 0),
                COALESCE(SUM(card_c), 0),
                COALESCE(SUM(credit_sales_c), 0),
                COALESCE(SUM(credit_outstanding_c), 0),
                COALESCE(SUM(returned_c), 0)
            FROM sales_daily_local{where_sql}''',
            tuple(args),
        ).fetchone()
        acc = list(row)
        if invoices:
            # For the archive, group by issue date and show the remaining invoice balance.
            cur = db.execute('''SELECT data FROM sales WHERE id IN (SELECT sale_id FROM sale_refunds)
                                AND date_day BETWEEN ? AND ?''', (date_from or '', date_to or '9999-12-31'))
            for (raw,) in cur:
                sale = json.loads(raw)
                original = [0] * 8
                self._agg_sale_into(original, sale, posted=True)
                self._agg_sale_into(acc, sale)
                acc = [a - b for a, b in zip(acc, original)]
            acc[2] = (acc[2] + 5000) // 10000
        else:
            self._apply_refunds(db, acc, date_from, date_to)
        sc, rev_c, cost_c, cash_c, card_c, cr_c, cr_out_c, ret_c = acc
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

    def _sale_cashier_label(self, s):
        return str(s.get('cashierName') or s.get('user') or '').strip()

    def _debt_payment_cashier_label(self, dp, shifts_by_id):
        sid = dp.get('shiftId')
        if sid is not None and sid in shifts_by_id:
            sh = shifts_by_id[sid]
            sh_label = str(sh.get('cashierName') or sh.get('user') or '').strip()
            if sh_label:
                return sh_label
        return str(dp.get('cashierName') or dp.get('user') or '').strip()

    def _list_report_cashiers(self, db, state):
        names = []
        seen = set()

        def _add(val):
            clean = str(val or '').strip()
            if clean and clean not in seen:
                seen.add(clean)
                names.append(clean)

        _add(self._get_admin_display_name(db))
        for (cname,) in db.execute('SELECT name FROM cashiers ORDER BY id ASC').fetchall():
            _add(cname)
        for sh in state.get('shifts', []) or []:
            _add(sh.get('cashierName') or sh.get('user'))
        shift_lookup = {sh['id']: sh for sh in state.get('shifts', [])}
        for dp in state.get('debtPayments', []) or []:
            _add(self._debt_payment_cashier_label(dp, shift_lookup))
        for (name,) in db.execute('SELECT DISTINCT cashier FROM cashier_daily'):
            _add(name)
        return names

    def _summarize_cashier_settlement(self, db, state, cashier_filter, date_from='', date_to=''):
        params = (cashier_filter, date_from or '', date_to or '9999-12-31')
        acc = [x or 0 for x in db.execute("""SELECT SUM(sales_count),SUM(revenue_c),SUM(cost_micro),
            SUM(cash_c),SUM(card_c),SUM(credit_c),SUM(outstanding_c),SUM(returned_c)
            FROM cashier_daily WHERE cashier=? AND date_day BETWEEN ? AND ?""", params).fetchone()]
        credit_invoices = [dict(json.loads(raw), remaining=due/100) for raw,due in db.execute(
            """SELECT data,remaining_c FROM credit_ledger WHERE cashier=? AND date_day BETWEEN ? AND ?
               AND remaining_c>0 ORDER BY id DESC LIMIT 300""", params)]
        sc, rev_c, cost_c, cash_c, card_c, cr_c, cr_out_c, ret_c = self._apply_refunds(
            db, acc, date_from, date_to, cashier_filter)

        shifts = state.get('shifts', []) or []
        shifts_by_id = {sh.get('id'): sh for sh in shifts if sh.get('id') is not None}

        debt_cash_c = 0
        debt_card_c = 0
        debt_count = 0
        for dp in state.get('debtPayments', []) or []:
            dp_day = _local_stamp(dp.get('date'))[:10]
            if date_from and dp_day < date_from:
                continue
            if date_to and dp_day > date_to:
                continue
            if self._debt_payment_cashier_label(dp, shifts_by_id) != cashier_filter:
                continue
            amt_c = round(float(dp.get('amount', 0) or 0) * 100)
            if amt_c <= 0:
                continue
            debt_count += 1
            if dp.get('method') == 'cash':
                debt_cash_c += amt_c
            else:
                debt_card_c += amt_c

        # Match shifts belonging to this cashier in date range for cash expenses / drawer purchases
        shift_count = 0
        open_shift_id = None
        for sh in shifts:
            sh_label = str(sh.get('cashierName') or sh.get('user') or '').strip()
            if sh_label != cashier_filter:
                continue
            sh_day = _local_stamp(sh.get('openedAt'))[:10]
            if date_from and sh_day < date_from:
                continue
            if date_to and sh_day > date_to:
                continue
            if sh.get('id') is not None:
                shift_count += 1
                if sh.get('status') == 'open':
                    open_shift_id = sh['id']

        def belongs_to_cashier(record, date):
            sh = shifts_by_id.get(record.get('shiftId'))
            if not sh or self._sale_cashier_label(sh) != cashier_filter:
                return False
            day = _local_stamp(date)[:10]
            return (not date_from or day >= date_from) and (not date_to or day <= date_to)

        shift_exp_c = 0
        for e in state.get('expenses', []) or []:
            if e.get('purchaseId') is not None or e.get('category') == 'مشتريات جملة':
                continue
            if (e.get('paymentMethod') or 'cash') != 'cash':
                continue
            if not belongs_to_cashier(e, e.get('createdAt') or e.get('date')):
                continue
            amt_c = round(float(e.get('amount', 0) or 0) * 100)
            if amt_c > 0:
                shift_exp_c += amt_c

        shift_pur_c = 0
        for inv in state.get('purchases', []) or []:
            for pp in inv.get('payments') or []:
                if not pp.get('fromDrawer') or pp.get('method') != 'cash':
                    continue
                if not belongs_to_cashier(pp, pp.get('date')):
                    continue
                amt_c = round(float(pp.get('amount', 0) or 0) * 100)
                if amt_c > 0:
                    shift_pur_c += amt_c

        period_agg = {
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
        settlement = {
            'cashier': cashier_filter,
            'salesCount': sc,
            'revenue': rev_c / 100,
            'grossProfit': (rev_c - cost_c) / 100,
            'cashSales': cash_c / 100,
            'cardSales': card_c / 100,
            'returnedTotal': ret_c / 100,
            'creditSalesTotal': cr_c / 100,
            'creditPaidTotal': max(0, cr_c - cr_out_c) / 100,
            'creditOutstandingTotal': cr_out_c / 100,
            'creditInvoices': credit_invoices,
            'debtPaymentsCount': debt_count,
            'debtCashCollected': debt_cash_c / 100,
            'debtCardCollected': debt_card_c / 100,
            'debtCollectedTotal': (debt_cash_c + debt_card_c) / 100,
            'shiftCount': shift_count,
            'openShiftId': open_shift_id,
            'shiftCashExpenses': shift_exp_c / 100,
            'shiftCashPurchases': shift_pur_c / 100,
            'cashToHandOver': (cash_c + debt_cash_c) / 100,
            'netDrawerCash': (cash_c + debt_cash_c - shift_exp_c - shift_pur_c) / 100,
        }
        return period_agg, settlement

    def get_analytics_totals(self):
        """Read both time spans from one snapshot, independent of the hot sales cache."""
        from datetime import timedelta
        if not self._role or (self._role != ADMIN and not self._permissions.get('canReports')):
            return {'ok': False, 'error': 'لا تملك صلاحية التقارير'}
        today = datetime.now().date()
        start = (today - timedelta(days=29)).isoformat()
        end = today.isoformat()
        with closing(sqlite3.connect(self._path)) as db:
            db.execute('BEGIN')
            first, active = db.execute("""
                SELECT MIN(date_day), COUNT(CASE WHEN date_day >= ? THEN 1 END)
                FROM sales_daily_local WHERE date_day <= ? AND sales_count > 0
            """, (start, end)).fetchone()
            current = self._sum_daily_stats(db, start, end)
            history = self._sum_daily_stats(db, first, end) if first and first < start else current
            return dict(ok=True, firstDay=first, activeDays=active, window=current,
                        history=history, start=start, end=end)

    def get_report_sales_summary(self, params=None):
        """Combine sales posted on their issue day with refunds on their execution day."""
        if not self._role:
            return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
        p = params if isinstance(params, dict) else {}
        date_from = str(p.get('from') or '').strip()
        date_to = str(p.get('to') or '').strip()
        cashier = str(p.get('cashier') or '').strip()
        if cashier == 'الكل':
            cashier = ''
        today_str = datetime.now().strftime('%Y-%m-%d')
        month_start = today_str[:7] + '-01'
        with closing(sqlite3.connect(self._path)) as db:
            db.execute('BEGIN')
            keys = ('shifts', 'debtPayments', 'expenses', 'purchases') if cashier else ('shifts',)
            _, state = self._store_state(db, keys)
            cashiers = self._list_report_cashiers(db, state)
            today_agg = self._sum_daily_stats(db, today_str, today_str)
            month_agg = self._sum_daily_stats(db, month_start, today_str)
            settlement = None
            if cashier:
                period_agg, settlement = self._summarize_cashier_settlement(
                    db, state, cashier, date_from, date_to
                )
            else:
                period_agg = self._sum_daily_stats(db, date_from, date_to)
            statement, filters = self._financial_query(p)
            period_total = db.execute(f'SELECT COUNT(*) FROM ({statement})', filters).fetchone()[0]
            period_sales = list(self._financial_rows(db, p, (150, 0)))
        return {
            'ok': True,
            'period': period_agg,
            'today': today_agg,
            'month': month_agg,
            'periodSales': period_sales,
            'periodSalesTotal': period_total,
            'cashiers': cashiers,
            'cashierSettlement': settlement,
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
            "SELECT id,data FROM sales WHERE id IN (SELECT id FROM credit_ledger WHERE remaining_c>0)"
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
        sales = [json.loads(seen.pop(k)) for k in sorted(seen, reverse=True)]
        total_cnt, next_id = self._sales_stats(db)
        state['totalSalesCount'] = total_cnt
        state['nextSaleId'] = next_id
        return sales

    def credit_history(self):
        if not self._role:
            return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
        if self._role != ADMIN and not (self._permissions.get('canDebts') or self._permissions.get('canReports')):
            return {'ok': False, 'error': 'لا تملك صلاحية عرض الديون'}
        with closing(sqlite3.connect(self._path)) as db:
            return dict(ok=True, items=[json.loads(row[0]) for row in
                db.execute("SELECT data FROM credit_ledger ORDER BY id DESC")])

    def _payment_sales(self, db, state, payment):
        # A settled historical invoice may have fallen out of the POS working set.
        sales = {s['id']: s for s in state['sales']}
        for alloc in payment.get('allocations', []):
            sid = alloc['saleId']
            if sid not in sales:
                row = db.execute('SELECT data FROM sales WHERE id=?', (sid,)).fetchone()
                if not row:
                    raise ValueError('تعذّر العثور على فاتورة مرتبطة بالدفعة')
                sales[sid] = json.loads(row[0])
                state['sales'].append(sales[sid])
        return sales

    def _strip_meta(self, state):
        return {k: v for k, v in state.items() if k not in ('sales', 'totalSalesCount', 'nextSaleId')}

    def _read(self, db, all_sales=False):
        revision, state = self._store_state(db)
        if all_sales:
            state['sales'] = [json.loads(row[0]) for row in db.execute('SELECT data FROM sales ORDER BY id DESC')]
            total_cnt, next_id = self._sales_stats(db)
            state['totalSalesCount'] = total_cnt
            state['nextSaleId'] = next_id
        else:
            state['sales'] = self._load_hot_sales(db, state)
        return revision, state

    def _build_sales_where(self, params):
        p = params if isinstance(params, dict) else {}
        date_from = str(p.get('from') or '').strip()
        date_to = str(p.get('to') or '').strip()
        query_txt = str(p.get('query') or '').strip().lstrip('#')
        cashier = str(p.get('cashier') or '').strip()
        if cashier == 'الكل':
            cashier = ''
        shift_id = p.get('shiftId')
        customer_id = p.get('customerId')
        exclude_voided = bool(p.get('excludeVoided'))
        clauses = []
        args = []
        if exclude_voided:
            clauses.append('voided = 0')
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
        if cashier:
            clauses.append('cashier = ?')
            args.append(cashier)
        if query_txt:
            if query_txt.isdigit():
                clauses.append('id = ?')
                args.append(int(query_txt))
            else:
                clauses.append('id IN (SELECT id FROM sale_search WHERE terms LIKE ?)')
                args.append(f'%{query_txt}%')
        where_sql = (' WHERE ' + ' AND '.join(clauses)) if clauses else ''
        return where_sql, args, {
            'exclude_voided': exclude_voided,
            'date_from': date_from,
            'date_to': date_to,
            'query_txt': query_txt,
            'cashier': cashier,
            'shift_id': shift_id,
            'customer_id': customer_id,
        }

    def _compute_sales_summary_for_where(self, db, where_sql, args, meta):
        has_extra = bool(
            meta['query_txt']
            or meta['cashier']
            or (isinstance(meta['shift_id'], int) and not isinstance(meta['shift_id'], bool))
            or (isinstance(meta['customer_id'], int) and not isinstance(meta['customer_id'], bool))
        )
        if not has_extra and not meta['exclude_voided']:
            return self._sum_daily_stats(db, meta['date_from'], meta['date_to'], invoices=True)
        cashier_filter = meta['cashier']
        acc = [0, 0, 0, 0, 0, 0, 0, 0]
        cur = db.execute(f'SELECT data FROM sales{where_sql}', tuple(args))
        while True:
            chunk = cur.fetchmany(1000)
            if not chunk:
                break
            for (raw,) in chunk:
                try:
                    s = json.loads(raw)
                    if cashier_filter and self._sale_cashier_label(s) != cashier_filter:
                        continue
                    self._agg_sale_into(acc, s)
                except Exception:
                    continue
        sc, rev_c, cost_c, cash_c, card_c, cr_c, cr_out_c, ret_c = acc
        cost_c = (cost_c + 5000) // 10000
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

    def _pick_export_path(self, default_name, target_path=None):
        ext = '.csv' if str(default_name).lower().endswith('.csv') else '.xlsx'
        clean_name = re.sub(r'[<>:"/\\|?*]', '-', str(default_name or f'NIVO-export{ext}')).strip()
        if not clean_name.lower().endswith(ext):
            clean_name = re.sub(r'\.(csv|xlsx)$', '', clean_name, flags=re.IGNORECASE) + ext
        if target_path:
            dest = Path(str(target_path))
            dest.parent.mkdir(parents=True, exist_ok=True)
            return dest, None
        folder = Path.home() / 'Documents'
        folder.mkdir(exist_ok=True)
        if self._window is not None:
            import webview
            chosen = self._window.create_file_dialog(
                webview.FileDialog.SAVE,
                directory=str(folder),
                save_filename=clean_name,
                file_types=('CSV (*.csv)' if ext == '.csv' else 'Excel Workbook (*.xlsx)', 'All files (*.*)'),
            )
            if not chosen:
                return None, {'ok': False, 'cancelled': True}
            picked = chosen[0] if isinstance(chosen, (list, tuple)) else chosen
            dest = Path(str(picked))
            if dest.suffix.lower() != ext:
                dest = dest.with_suffix(ext)
            dest.parent.mkdir(parents=True, exist_ok=True)
            return dest, None
        return folder / clean_name, None

    def _financial_query(self, params):
        sql = "date_day BETWEEN ? AND ?"
        args = [params.get('from') or '', params.get('to') or '9999-12-31']
        label = str(params.get('cashier') or '').strip()
        if label and label != 'الكل':
            sql += ' AND cashier=?'
            args.append(label)
        statement = f"""
            SELECT id, date_day, 0 AS movement FROM sales WHERE {sql}
            AND (voided=0 OR EXISTS (SELECT 1 FROM sale_refunds WHERE sale_id=sales.id))
            UNION ALL
            SELECT sale_id, date_day, id FROM sale_refunds WHERE {sql}"""
        return statement, args + args

    def _financial_rows(self, db, params, page=None):
        sql, args = self._financial_query(params)
        sql += ' ORDER BY date_day DESC, movement DESC, id DESC'
        if page:
            sql += ' LIMIT ? OFFSET ?'
            args.extend(page)
        for sid, _, movement in db.execute(sql, args):
            if movement:
                raw, cashier = db.execute('SELECT data,cashier FROM sale_refunds WHERE id=?', (movement,)).fetchone()
                r = json.loads(raw)
                is_return = r['kind'] == 'return'
                yield dict(id=sid, movementId=movement, date=r['date'], user=r['user'], cashierName=cashier,
                           method='ترجيع' if is_return else 'إلغاء', total=-r['refund'], items=[], discount=0,
                           returnedTotal=r['refund'] if is_return else 0, cashPaid=-r['refundCash'],
                           cardPaid=-r['refundCard'], paid=0, shiftId=r['shiftId'])
            else:
                sale = json.loads(db.execute('SELECT data FROM sales WHERE id=?', (sid,)).fetchone()[0])
                if sale.get('posted'):
                    sale.update(sale['posted'], voided=False, fullyReturned=False)
                yield sale

    def query_sales(self, params=None):
        """Indexed SQLite pagination/search across all historical invoices (supports 400k+ rows)."""
        if not self._role:
            return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
        p = params if isinstance(params, dict) else {}
        try:
            limit = max(1, min(500, int(p.get('limit') or 50)))
            offset = max(0, int(p.get('offset') or 0))
        except Exception:
            limit, offset = 50, 0
        where_sql, args, meta = self._build_sales_where(p)
        include_summary = bool(p.get('includeSummary'))
        cashier_filter = meta['cashier']
        with closing(sqlite3.connect(self._path)) as db:
            if p.get('financial'):
                statement, filters = self._financial_query(p)
                total = db.execute(f'SELECT COUNT(*) FROM ({statement})', filters).fetchone()[0]
                return {'ok': True, 'items': list(self._financial_rows(db, p, (limit, offset))), 'total': total}
            total = db.execute(f'SELECT COUNT(*) FROM sales{where_sql}', args).fetchone()[0]
            rows = db.execute(f'SELECT data FROM sales{where_sql} ORDER BY id DESC LIMIT ? OFFSET ?',
                              (*args, limit, offset))
            out = {'ok': True, 'items': [json.loads(r[0]) for r in rows], 'total': total}
            if include_summary:
                out['summary'] = self._compute_sales_summary_for_where(db, where_sql, args, meta)
        return out

    def export_sales(self, payload=None):
        """Exports ALL sales matching current filters/search to RTL Excel (.xlsx) with NO LIMIT/OFFSET."""
        if not self._role:
            return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
        p = payload if isinstance(payload, dict) else {}
        default_name = p.get('fileName') or f'NIVO-sales-{datetime.now().strftime("%Y-%m-%d")}.xlsx'
        if p.get('format') == 'csv':
            default_name = str(Path(default_name).with_suffix('.csv'))
        dest, err = self._pick_export_path(default_name, p.get('targetPath'))
        if err:
            return err
        where_sql, args, meta = self._build_sales_where(p)
        cashier_filter = meta['cashier']
        headers = [
            'رقم الفاتورة',
            'التاريخ',
            'المستخدم',
            'طريقة الدفع',
            'الزبون',
            'الخصم',
            'المرتجعات',
            'الإجمالي',
            'مدفوع كاش',
            'مدفوع بطاقة',
            'المسدد من الدين',
            'الحالة',
        ]
        try:
            with closing(sqlite3.connect(self._path)) as db:
                if p.get('financial'):
                    records = self._financial_rows(db, p)
                else:
                    cur = db.execute(f'SELECT data FROM sales{where_sql} ORDER BY id DESC', args)
                    records = (json.loads(raw) for (raw,) in cur)

                def row_iter():
                    for s in records:
                        sid = s['id']
                        method = str(s.get('method') or '')
                        tot = float(s.get('total', 0) or 0)
                        if 'cashPaid' in s or 'cardPaid' in s:
                            cash_p = float(s.get('cashPaid', 0) or 0)
                            card_p = float(s.get('cardPaid', 0) or 0)
                        elif method == 'بطاقة':
                            cash_p, card_p = 0.0, tot
                        elif method == 'آجل':
                            cash_p, card_p = 0.0, 0.0
                        else:
                            cash_p, card_p = tot, 0.0
                        if s.get('voided'):
                            tot = cash_p = card_p = 0
                        dt_str = _local_stamp(s.get('date'))
                        yield [
                            f'#{str(sid).zfill(5)}',
                            dt_str,
                            str(s.get('cashierName') or s.get('user') or ''),
                            method,
                            str(s.get('customerName') or ''),
                            round(float(s.get('discount', 0) or 0), 2),
                            round(float(s.get('returnedTotal', 0) or 0), 2),
                            round(tot, 2),
                            round(cash_p, 2),
                            round(card_p, 2),
                            round(float(s.get('creditPaid', 0) or 0), 2),
                            method if s.get('movementId') else 'بيع' if p.get('financial') else 'مرتجعة بالكامل' if s.get('fullyReturned') else 'ملغاة' if s.get('voided') else 'مرتجعة جزئياً' if s.get('returns') else 'مكتملة',
                        ]
                count = _write_export(dest, 'المبيعات', headers, row_iter())
            return {'ok': True, 'path': str(dest), 'fileName': dest.name, 'count': count}
        except Exception as exc:
            return {'ok': False, 'error': 'تعذّر تصدير المبيعات: ' + str(exc)}

    def export_table_rows(self, payload=None):
        """Exports any full filtered dataset as RTL Excel (.xlsx)."""
        if not self._role:
            return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
        p = payload if isinstance(payload, dict) else {}
        headers = p.get('headers')
        rows = p.get('rows')
        if not isinstance(headers, list) or not isinstance(rows, list):
            return {'ok': False, 'error': 'بيانات التصدير غير صالحة'}
        sheet_name = str(p.get('sheetName') or 'البيانات')
        default_name = p.get('fileName') or f'NIVO-export-{datetime.now().strftime("%Y-%m-%d")}.xlsx'
        if p.get('format') == 'csv':
            default_name = str(Path(default_name).with_suffix('.csv'))
        dest, err = self._pick_export_path(default_name, p.get('targetPath'))
        if err:
            return err
        try:
            count = _write_export(dest, sheet_name, headers, rows)
            return {'ok': True, 'path': str(dest), 'fileName': dest.name, 'count': count}
        except Exception as exc:
            return {'ok': False, 'error': 'تعذّر تصدير الملف: ' + str(exc)}

    def _post_refund(self, db, state, sale, when, kind, amount_c, remaining, cash_c, card_c, reason):
        """Book against the current drawer without rewriting the original shift."""
        shift = next((sh for sh in state.get('shifts', []) if sh.get('status') == 'open'), None)
        if not shift and (sale.get('shiftId') is not None or self._role != ADMIN):
            raise ValueError('افتح وردية قبل تسجيل الترجيع أو الإلغاء')
        if shift and not self._owns_shift(shift):
            raise ValueError('الوردية المفتوحة تخص مستخدماً آخر')
        credit = sale['method'] == 'آجل'
        cost = _cost_micros(sale['items'])
        sale.setdefault('posted', dict(total=sale['total'], method=sale['method'],
            cashPaid=sale.get('cashPaid', sale['total'] if sale['method'] == 'نقدي' else 0),
            cardPaid=sale.get('cardPaid', sale['total'] if sale['method'] == 'بطاقة' else 0),
            returnedTotal=sale.get('returnedTotal', 0), discount=sale.get('discount',0), costMicros=cost))
        if credit:
            paid = round(sale.get('creditPaid', 0) * 100)
            due = max(0, paid - (round(sale['total'] * 100) - amount_c))
            # Return excess to the original tender, newest allocation first.
            for payment in sorted(state.get('debtPayments', []), key=lambda p: p['id'], reverse=True):
                if not due:
                    break
                for allocation in payment['allocations']:
                    if allocation['saleId'] != sale['id']:
                        continue
                    available = round(allocation['amount'] * 100)
                    take = min(available, due)
                    if not take:
                        continue
                    allocation['amount'] = (available - take) / 100
                    payment.setdefault('refunds', []).append(dict(date=when, saleId=sale['id'],
                        amount=take / 100, user=self._actor_name or self._role, kind=kind,
                        shiftId=shift['id'] if shift else None))
                    if payment['method'] == 'cash':
                        cash_c += take
                    else:
                        card_c += take
                    due -= take
            if due:
                raise ValueError('الدفعات المسجلة لا تطابق المسدد على الفاتورة. راجع سجل الدين')
            sale['paid'] = sale['creditPaid'] = (paid - cash_c - card_c) / 100
        entry = dict(saleId=sale['id'], date=when, kind=kind, reason=reason,
                     user=self._actor_name or self._role, shiftId=shift['id'] if shift else None,
                     credit=credit, refund=amount_c / 100, refundCash=cash_c / 100,
                     refundCard=card_c / 100, costMicros=cost - _cost_micros(remaining))
        if shift:
            shift.setdefault('refunds', []).append(entry)
        cashier = (shift and shift.get('cashierName')) or entry['user']
        db.execute('INSERT INTO sale_refunds(sale_id,date_day,cashier,data) VALUES(?,?,?,?)',
                   (sale['id'], _local_stamp(when)[:10], cashier, json.dumps(entry, ensure_ascii=False)))
        return entry

    def void_sale(self, sale_id):
        """Admin-only atomic void for any sale (hot OR archived historical row)."""
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'إلغاء الفاتورة متاح للأدمن فقط'}
            try:
                sid = int(sale_id)
            except Exception:
                return {'ok': False, 'error': 'رقم الفاتورة غير صالح'}
            try:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute('SELECT data FROM sales WHERE id=?', (sid,)).fetchone()
                if not row:
                    db.rollback()
                    return {'ok': False, 'error': 'الفاتورة غير موجودة'}
                sale = json.loads(row[0])
                if sale.get('voided'):
                    db.rollback()
                    return {'ok': False, 'error': 'الفاتورة ملغاة بالفعل'}
                rev, state = self._read(db)
                if self._rev != rev:
                    db.rollback()
                    return {'ok': False, 'error': 'تغيرت البيانات — أعد تحديث الشاشة'}
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                prod_by_id = {p['id']: p for p in state.get('products', []) if isinstance(p, dict) and 'id' in p}
                inv_tag = '#' + str(sid).zfill(5)
                for line in sale.get('items') or []:
                    pid = line.get('id')
                    p = prod_by_id.get(pid)
                    if not p:
                        continue
                    old_stock = p['stock']
                    new_m = _qty_milli(old_stock) + _qty_milli(line.get('qty', 0))
                    if p.get('unit') == 'weight':
                        new_stock = _round_qty(new_m / 1000)
                    elif new_m % 1000 == 0:
                        new_stock = int(new_m // 1000)
                    else:
                        new_stock = _round_qty(new_m / 1000)
                    p['stock'] = new_stock
                    state['moves'].insert(0, {
                        'date': now_iso,
                        'name': p.get('name', line.get('name', '')),
                        'from': old_stock,
                        'to': new_stock,
                        'reason': f'إلغاء فاتورة {inv_tag}',
                    })
                total = round(sale['total'] * 100)
                cash = round(sale.get('cashPaid', sale['total'] if sale['method'] == 'نقدي' else 0) * 100)
                card = round(sale.get('cardPaid', sale['total'] if sale['method'] == 'بطاقة' else 0) * 100)
                sale['cancellation'] = self._post_refund(db, state, sale, now_iso, 'void',
                    total, [], cash, card, 'إلغاء الفاتورة')
                sale['voided'] = True
                self._update_sale_row(db, sale)
                self._write_state(db, state)
                db.commit()
                self._rev += 1
                state['sales'] = self._load_hot_sales(db, state)
                return {'ok': True, 'state': state, 'sale': sale}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر إلغاء الفاتورة: ' + str(exc)}

    def login(self, role, pin):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if time.monotonic() < self._retry:
                return None
            row = db.execute('SELECT salt,token FROM users WHERE role=?', (role,)).fetchone()
            if not row or not hmac.compare_digest(row[1], digest(pin, row[0])):
                self._retry = time.monotonic() + 1
                return None
            self._role = role
            self._actor_name = self._get_admin_display_name(db) if role == ADMIN else role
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
                return {'ok': True, 'role': CASHIER, 'actorId': row[0], 'actorName': row[1], 'permissions': perms, 'state': state}
            if account_type != 'admin':
                return {'ok': False, 'error': 'الحساب الافتراضي "كاشير" تم إيقافه — اطلب من الأدمن إنشاء حساب كاشير خاص بك'}
            st = self.login(ADMIN, pin)
            if st is None:
                return {'ok': False, 'error': 'كلمة المرور غير صحيحة'}
            return {'ok': True, 'role': ADMIN, 'actorName': self._actor_name, 'permissions': self._permissions, 'state': st}

    def logout(self):
        with self._lock:
            self._stop_phones()
            self._role = None
            self._actor_name = ''
            self._actor_id = None
            self._permissions = dict(DEFAULT_CASHIER_PERMS)
            self._rev = -1

    def last_save_error(self):
        return self._last_error

    def _sale(self, old, sale):
        if sale.get('method') == 'آجل' and self._role != ADMIN and not self._permissions.get('canCreditSale'):
            self._last_error = 'لا تملك صلاحية البيع الآجل'
            return False
        expected_id = old.get('nextSaleId', len(old['sales']) + 1)
        if sale['id'] != expected_id:
            self._last_error = 'رقم الفاتورة غير متطابق مع السجل — أعد تحميل البيانات'
            return False
        if self._role != ADMIN and sale.get('discount', 0) and not self._permissions.get('canDiscount'):
            self._last_error = 'لا تملك صلاحية الخصم'
            return False
        if sale['user'] != self._role:
            self._last_error = 'صلاحية المستخدم غير مطابقة للحساب المفتوح'
            return False
        if not sale['items'] or any(sale.get(k) for k in ('voided','posted','returns','returnedTotal','cancellation')):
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
            box_qty = line.get('boxQty', 0)
            if box_qty and (type(box_qty) is not int or box_qty < 1 or p.get('unit') == 'weight'
                    or (p.get('boxSize') or 0) < 2 or not p.get('boxPrice')
                    or box_qty * p['boxSize'] > qty):
                self._last_error = 'بيانات سعر الصندوق غير صالحة'
                return False
            expected_line = dict(p, qty=qty, **({'boxQty': box_qty} if box_qty else {}))
            if line.get('pic') == '' and 'pic' in expected_line:
                expected_line['pic'] = ''
            if line != expected_line:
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
            subtotal += _item_cents(line)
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
        if sale['method'] in ('نقدي', 'بطاقة'):
            expected_cash = total_cents if sale['method'] == 'نقدي' else 0
            if (round(sale.get('cashPaid', expected_cash / 100) * 100) != expected_cash or
                    round(sale.get('cardPaid', (total_cents - expected_cash) / 100) * 100) != total_cents - expected_cash):
                self._last_error = 'توزيع الدفع لا يطابق الفاتورة'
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
        if shift_id is None and self._role != ADMIN:
            self._last_error = 'افتح وردية قبل البيع'
            return False
        sh = self._owned_drawer(old, shift_id)
        if sh:
            sale['shiftId'] = sh['id']
            sale['cashierName'] = sh.get('cashierName') or self._actor_name
        elif shift_id is not None or any(s.get('status') == 'open' for s in old.get('shifts', [])):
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
            if s.get('posted'):
                s = {**s, **s['posted'], 'voided': False}
            for r in s.get('returns', []) or []:
                if r.get('kind'):
                    continue
                rc = float(r.get('refundCash', 0) or 0)
                if rc > 0:
                    refund_cash_c += _cents(rc)
            if s.get('voided'):
                continue
            sales_count += 1
            if s.get('method') == 'آجل':
                sc = sk = 0
            elif 'cashPaid' in s or 'cardPaid' in s:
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

        for entry in shift.get('refunds', []):
            rc = _cents(entry['refundCash'])
            refund_cash_c += rc
            cash_c -= rc
            card_c -= _cents(entry['refundCard'])

        exp_c = 0
        for e in expenses or []:
            if e.get('purchaseId') is not None or e.get('category') == 'مشتريات جملة':
                continue
            if 'shiftId' in e:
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

    def _owns_shift(self, shift):
        if not shift or shift.get('user') != self._role:
            return False
        if self._role == ADMIN:
            return True
        if shift.get('cashierId') is not None:
            return self._actor_id == shift['cashierId']
        # Older shifts predate account IDs. Ambiguous names need admin closure.
        return bool(self._actor_name and self._actor_name == shift.get('cashierName'))

    def _owned_drawer(self, state, shift_id=None):
        return next((sh for sh in state.get('shifts', []) if sh.get('status') == 'open'
                     and (shift_id is None or shift_id == sh['id']) and self._owns_shift(sh)), None)

    def _foreign_open_shift(self, state, shift_id):
        return any(sh.get('id') == shift_id and sh.get('status') == 'open'
                   and not self._owns_shift(sh) for sh in state.get('shifts', []))

    def open_shift(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الوردية غير صالحة'}
            opening = payload.get('openingCash', 0)
            cashier_name = str(payload.get('cashierName') or self._role).strip() or self._role
            if self._role == CASHIER:
                cashier_name = self._actor_name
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
                    'cashierId': self._actor_id,
                    'shiftType': shift_type,
                    'openedAt': now_iso,
                    'openingCash': round(float(opening) * 100) / 100,
                    'status': 'open',
                }
                state['shifts'] = [shift] + shifts
                self._write_state(db, state, changed=('shifts',))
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
                if shift_id is None or not self._owned_drawer(state, shift_id):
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
                self._write_state(db, state, changed=('expenses',))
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
                is_other_owner = not self._owns_shift(target)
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
                self._write_state(db, state, changed=('shifts',))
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
                self._write_state(db, state, changed=('shifts',))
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
                self._write_state(db, state, changed=())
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
            if self._role != ADMIN and not self._permissions.get('canDebts'):
                return {'ok': False, 'error': 'لا تملك صلاحية تحصيل الديون'}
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
                sh = self._owned_drawer(state, shift_id)
                if not sh:
                    return {'ok': False, 'error': 'افتح وردية باسم حسابك قبل تسجيل الدفعة'}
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
                    'cashierName': sh.get('cashierName') or self._actor_name,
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
                self._write_state(db, state, changed=('debtPayments',))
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

    def _sync_closed_shift_after_debt_change(self, db, state, shift_id, reason, now_iso):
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
            (json.loads(row[0]) for row in db.execute(
                'SELECT data FROM sales WHERE shift_id=? OR shift_id IS NULL', (shift_id,))),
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
                    payment = {
                        'id': int(time.time() * 1000),
                        'date': now_iso,
                        'user': self._role,
                        'cashierName': saved_sale.get('cashierName') or self._actor_name,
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
                self._write_state(db, old, changed=('products', 'debtPayments'))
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
                if self._foreign_open_shift(state, target.get('shiftId')):
                    return {'ok': False, 'error': 'انتظر تصكير وردية الكاشير قبل تعديل دفعاتها'}
                if target.get('refunds'):
                    return {'ok': False, 'error': 'هذه الدفعة مرتبطة بمبالغ رُدّت للزبون ولا يمكن تغييرها'}
                prev_allocs = list(target.get('allocations', []))
                prev_sale_ids = [a['saleId'] for a in prev_allocs]
                sales_by_id = self._payment_sales(db, state, target)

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

                self._sync_closed_shift_after_debt_change(db, state, target.get('shiftId'), reason, now_iso)

                self._write_state(db, state, changed=('debtPayments', 'shifts'))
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
                if self._foreign_open_shift(state, target.get('shiftId')):
                    return {'ok': False, 'error': 'انتظر تصكير وردية الكاشير قبل تعديل دفعاتها'}
                if target.get('refunds'):
                    return {'ok': False, 'error': 'هذه الدفعة مرتبطة بمبالغ رُدّت للزبون ولا يمكن تغييرها'}
                sales_by_id = self._payment_sales(db, state, target)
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

                self._sync_closed_shift_after_debt_change(db, state, target.get('shiftId'), reason, now_iso)

                self._write_state(db, state, changed=('debtPayments', 'shifts'))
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

    def record_waste(self, product_id, qty, reason):
        if type(product_id) is not int or not _is_num(qty) or qty <= 0 or reason not in ('تالف', 'انتهاء صلاحية', 'كسر', 'هالك'):
            return {'ok': False, 'error': 'بيانات الهالك غير صالحة'}
        with self._lock, closing(sqlite3.connect(self._path)) as db, db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'التسجيل للأدمن فقط'}
            db.execute('BEGIN IMMEDIATE')
            rev, state = self._read(db)
            if self._rev != rev:
                return {'ok': False, 'error': 'تغيّرت البيانات، سجّل الدخول مجدداً'}
            product = next((p for p in state['products'] if p['id'] == product_id and not p.get('hidden')), None)
            amount = _qty_milli(qty)
            if (not product or amount <= 0 or amount > _qty_milli(product['stock'])
                    or abs(qty * 1000 - amount) > 1e-5
                    or (product.get('unit') != 'weight' and amount % 1000)):
                return {'ok': False, 'error': 'تحقق من الكمية والوحدة والرصيد المتاح'}
            before = product['stock']
            product['stock'] = _round_qty((_qty_milli(before) - amount) / 1000)
            date = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
            _record_loss(state, product, qty, reason, self._actor_name or self._role, date)
            state['moves'].insert(0, dict(date=date, name=product['name'], reason=reason,
                                          to=product['stock'], **{'from': before}))
            self._write_state(db, state, changed=('products', 'moves', 'waste'))
            db.commit()
            self._rev += 1
            return {'ok': True, 'state': state}

    def return_item(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._role:
                return {'ok': False, 'error': 'يرجى تسجيل الدخول'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الترجيع غير صالحة'}
            if self._role != ADMIN and not self._permissions.get('canReturn'):
                return {'ok': False, 'error': 'لا تملك صلاحية الترجيع'}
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
                old_sub = sum(_item_cents(it) for it in items)
                new_sub = sum(
                    _item_cents(it, rem_m / 1000) if it.get('id') == product_id else _item_cents(it)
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
                refund = self._post_refund(db, state, sale, now_iso, 'return', refund_cents,
                    new_items, refund_cash_cents, refund_card_cents, reason)
                refund_cash_cents = round(refund['refundCash'] * 100)
                refund_card_cents = round(refund['refundCard'] * 100)
                return_entry = {
                    **refund,
                    'date': now_iso,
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
                    sale['fullyReturned'] = True

                prod = next((p for p in state['products'] if p.get('id') == product_id), None)
                if reason == 'تالف':
                    old_stock = new_stock = prod['stock'] if prod else 0
                    prod_name = line['name']
                    _record_loss(state, line, qty_val, reason, self._actor_name or self._role, now_iso, sale_id)
                elif prod is not None:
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
                self._write_state(db, state)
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

    def save_sale(self, sale):
        """POS fast path. Only the new invoice crosses the desktop bridge."""
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            self._last_error = ''
            try:
                db.execute('BEGIN IMMEDIATE')
                revision = db.execute('SELECT revision FROM store WHERE id=1').fetchone()[0]
                if not self._role or revision != self._rev:
                    self._last_error = 'تغيّرت البيانات. أعد تسجيل الدخول'
                    return False
                if sale.get('method') == 'آجل':
                    self._last_error = 'استخدم شاشة تأكيد الفاتورة الآجلة'
                    return False
                # Read and decrement only the products on this receipt. SQLite
                # rolls back both inventory and posting on every failed check.
                products = []
                for line in sale['items']:
                    row = db.execute('SELECT data, stock FROM pos_products WHERE id=?',
                                     (line['id'],)).fetchone()
                    if row:
                        products.append(dict(json.loads(row[0]), stock=row[1]))
                shifts = [json.loads(row[0]) for row in db.execute(
                    "SELECT data FROM pos_shifts WHERE json_extract(data,'$.status')='open'")]
                state = dict(sales=[], products=products, shifts=shifts,
                             nextSaleId=db.execute('SELECT COALESCE(MAX(id),0)+1 FROM sales').fetchone()[0])
                if not self._sale(state, sale):
                    return False
                db.executemany("UPDATE pos_products SET stock=? WHERE id=?",
                               ((p['stock'], p['id']) for p in products))
                self._insert_sale_row(db, sale)
                db.execute('UPDATE store SET revision=revision+1 WHERE id=1')
                db.commit()
                self._rev += 1
                return True
            except Exception as exc:
                self._last_error = f'تعذر تسجيل الفاتورة: {exc}'
                return False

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
                if state.get('waste', []) != old.get('waste', []):
                    self._last_error = 'لا يمكن تغيير سجل الهالك مباشرة'
                    return False
                existing_expenses = {e['id']:e for e in old.get('expenses', [])}
                edited_expenses = {e['id']:e for e in state.get('expenses', [])}
                for key, expense in edited_expenses.items():
                    sid = expense.get('shiftId')
                    if sid is not None and key not in existing_expenses and not self._owned_drawer(old, sid):
                        self._last_error = 'لا يمكنك تسجيل مصروف على وردية مغلقة أو تخص حساباً آخر'
                        return False
                for key, expense in existing_expenses.items():
                    edited = edited_expenses.get(key)
                    if edited == expense:
                        continue
                    if self._foreign_open_shift(old, expense.get('shiftId')):
                        self._last_error = 'لا يمكن تغيير مصروف في وردية مفتوحة لحساب آخر'
                        return False
                    if expense.get('shiftId') in old_closed and (not edited or any(
                            expense.get(k) != edited.get(k) for k in ('amount','date','category'))):
                        self._last_error = 'الوردية مغلقة. يمكن فقط تعديل بيان المصروف وملاحظاته'
                        return False
                    if edited:
                        for field in ('createdAt','user','shiftId','paymentMethod','purchaseId'):
                            if expense.get(field) != edited.get(field):
                                self._last_error = 'لا يمكن تغيير مصدر المصروف أو ورديته'
                                return False
                persist_state = state
                if sales and sales[0].get('id') == old['nextSaleId']:
                    if not self._sale(old, sales[0]):
                        return False
                    # Ignore client-injected default keys missing from SQLite (e.g. migrateStore
                    # adding categories/scaleConfig) and server-managed authAuditLog so valid
                    # sales never fail state != old while any real field tamper stays blocked.
                    client_default_keys = {'categories', 'scaleConfig', 'totalSalesCount', 'nextSaleId'}
                    all_keys = set(old.keys()) | set(state.keys())
                    bad_keys = []
                    for k in all_keys:
                        if k in ('authAuditLog', 'totalSalesCount', 'nextSaleId','sales'):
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
                elif self._role == ADMIN or self._permissions.get('canInventory'):
                    recent = {row['id']:row for row in old['sales']}
                    def archive_copy(row):
                        return dict(row, items=[dict(it,pic='') if it.get('pic') else it for it in row['items']])
                    if (any(row['id'] in recent and row != recent[row['id']]
                            and archive_copy(row) != recent[row['id']] for row in sales)
                            or state.get('shifts', []) != old.get('shifts', [])):
                        self._last_error = 'لا يمكن تعديل فاتورة أو وردية مباشرة'
                        return False
                    if state.get('debtPayments', []) != old.get('debtPayments', []):
                        self._last_error = 'استخدم شاشة الديون لتعديل الدفعات'
                        return False
                    if self._role != ADMIN:
                        # The inventory screen permits a balance correction only.
                        products = state['products']
                        if len(products) != len(old['products']):
                            return False
                        changes = []
                        for prev, cur in zip(old['products'], products):
                            if prev == cur:
                                continue
                            qty = cur.get('stock')
                            if (not _is_num(qty) or qty < 0 or
                                    (prev.get('unit') != 'weight' and not float(qty).is_integer()) or
                                    _round_qty(qty) != qty or cur != dict(prev, stock=qty)):
                                self._last_error = 'يسمح بتعديل الرصيد فقط'
                                return False
                            changes.append((prev,cur))
                        moves = state.get('moves', [])
                        if len(changes) != 1 or not moves or moves[1:] != old['moves']:
                            return False
                        prev, cur = changes[0]
                        if moves[0].get('from') != prev['stock'] or moves[0].get('to') != cur['stock'] or moves[0].get('name') != prev['name']:
                            return False
                        for key in set(old) | set(state):
                            if key in ('products','moves','sales','totalSalesCount','nextSaleId','authAuditLog'):
                                continue
                            if key in ('categories','scaleConfig') and key not in old:
                                continue
                            if state.get(key) != old.get(key):
                                self._last_error = 'يسمح بتعديل الرصيد فقط'
                                return False
                        persist_state = dict(old, products=products, moves=moves)
                else:
                    self._last_error = 'ليس لديك صلاحية تنفيذ هذا التعديل'
                    return False
                for key in ('authAuditLog', 'debtAuditLog'):
                    if key in old:
                        persist_state[key] = old[key]
                self._write_state(db, persist_state)
                db.commit()
                self._rev += 1
                return True
            except Exception as exc:
                self._last_error = f'تعذّر الحفظ في قاعدة البيانات: {exc}'
                return False

    def backup_progress(self):
        return self._backup_step if self._role == ADMIN else ''

    def _copy_database(self, src, dest, stage):
        def progress(status, remaining, total):
            self._backup_step = f'{stage} {100 * (total-remaining) // max(total, 1)}%'
        self._backup_step = stage
        src.backup(dest, pages=2048, progress=progress)

    def _validate_backup_file(self, file_path):
        p = Path(file_path)
        if not p.exists() or not p.is_file():
            return {'ok': False, 'error': 'الملف المحدد غير موجود'}
        try:
            with closing(sqlite3.connect(str(p))) as src:
                self._backup_step = 'التحقق من سلامة النسخة'
                check = src.execute('PRAGMA integrity_check').fetchone()
                if not check or check[0] != 'ok':
                    return {'ok': False, 'error': 'ملف قاعدة البيانات تالف أو غير سليم'}
                tables = {
                    row[0]
                    for row in src.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'"
                    ).fetchall()
                }
                if 'meta' in tables:
                    version = src.execute("SELECT value FROM meta WHERE key='app_version'").fetchone()
                    if version and tuple(map(int, version[0].split('.'))) > tuple(map(int, APP_VERSION.split('.'))):
                        return {'ok': False, 'error': 'النسخة تخص إصداراً أحدث. حدّث البرنامج قبل الاستعادة'}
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
                if 'meta' in tables and src.execute("SELECT 1 FROM meta WHERE key='collections_v1'").fetchone():
                    if not set(_COLLECTIONS.values()).issubset(tables):
                        raise ValueError('جداول المحل غير مكتملة')
                    _, state = self._store_state(src)
                self._backup_step = 'فحص سجلات الفواتير'
                if src.execute("""SELECT 1 FROM sales WHERE NOT json_valid(data)
                               OR json_type(data)!='object' OR json_extract(data,'$.id') IS NOT id LIMIT 1""").fetchone():
                    raise ValueError('فاتورة غير صالحة')
                sales_count = src.execute('SELECT COUNT(*) FROM sales').fetchone()[0]
                expenses = state.get('expenses', [])
                return {
                    'ok': True,
                    'path': str(p.resolve()),
                    'fileName': p.name,
                    'name': str(state.get('name') or 'NIVO'),
                    'productsCount': len([x for x in state['products'] if not x.get('hidden')]),
                    'salesCount': sales_count,
                    'expensesCount': len(expenses) if isinstance(expenses, list) else 0,
                }
        except (sqlite3.DatabaseError, json.JSONDecodeError, OSError, ValueError, TypeError, AttributeError):
            return {'ok': False, 'error': 'الملف المختار ليس نسخة احتياطية صالحة لقاعدة البيانات'}

    def _create_auto_backup(self, prefix='NIVO'):
        stamp = time.strftime('%Y%m%d-%H%M%S')
        candidates = [
            Path.home() / 'Documents',
            Path(self._path).resolve().parent / 'backups',
        ]
        last_exc = None
        for folder in candidates:
            try:
                folder.mkdir(parents=True, exist_ok=True)
                target = folder / f'{prefix}-{stamp}-{time.time_ns()}.sqlite'
                with closing(sqlite3.connect(self._path)) as db, closing(sqlite3.connect(str(target))) as dest:
                    self._copy_database(db, dest, 'إنشاء نسخة أمان')
                return target
            except (OSError, sqlite3.Error) as exc:
                last_exc = exc
                continue
        raise last_exc or OSError('تعذّر إنشاء النسخة الاحتياطية التلقائية')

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
                if dest_path.resolve() == Path(self._path).resolve():
                    return {'ok': False, 'error': 'اختر مساراً مختلفاً عن قاعدة المحل'}
                if any(Path(str(dest_path)+ext).exists() for ext in ('-wal','-shm','-journal')):
                    raise ValueError('اختر اسماً جديداً للنسخة ولا تستبدل قاعدة قيد الاستخدام')
                # Publish only a closed and verified database, on the same volume.
                with tempfile.TemporaryDirectory(dir=dest_path.parent) as folder:
                    temp = Path(folder) / 'copy.sqlite'
                    with closing(sqlite3.connect(self._path)) as db, closing(sqlite3.connect(temp)) as dest:
                        self._copy_database(db, dest, 'نسخ بيانات المحل')
                        self._backup_step = 'التحقق من النسخة'
                        if dest.execute('PRAGMA quick_check').fetchone() != ('ok',):
                            raise ValueError('فشل التحقق من النسخة')
                    os.replace(temp, dest_path)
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
            if self._phones_active():
                return {'ok': False, 'error': 'أوقف ربط هواتف الجرد قبل الاستعادة'}
            source_str = str(file_path) if file_path else self._pending_restore
            if not source_str:
                return {'ok': False, 'error': 'لم يتم تحديد ملف للاستعادة'}
            source_path = Path(source_str)
            if not source_path.is_file() or source_path.resolve() == Path(self._path).resolve():
                return {'ok': False, 'error': 'اختر نسخة موجودة ومختلفة عن قاعدة المحل'}
            safety = None
            try:
                # Rehearse schema migration and opening on a private copy before replacing live data.
                with tempfile.TemporaryDirectory() as folder:
                    staged = Path(folder) / 'restore.sqlite'
                    with closing(sqlite3.connect(source_path)) as src, closing(sqlite3.connect(staged)) as dest:
                        self._copy_database(src, dest, 'تجهيز نسخة مؤقتة')
                    check = self._validate_backup_file(staged)
                    if not check['ok']:
                        return check
                    self._backup_step = "تجهيز الجداول والفهارس"
                    StoreAPI(staged)
                    with closing(sqlite3.connect(staged)) as src, src:
                        self._read(src)
                        src.execute("INSERT OR REPLACE INTO meta VALUES('app_version',?)", (APP_VERSION,))
                        src.execute("DELETE FROM meta WHERE key='update_backup'")
                    safety = self._create_auto_backup(prefix='NIVO-pre-restore')
                    with closing(sqlite3.connect(staged)) as src, closing(sqlite3.connect(self._path)) as dest:
                        self._copy_database(src, dest, 'استعادة البيانات')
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
                if safety is None:
                    return {'ok': False, 'error': 'فشل تجهيز الاستعادة قبل تغيير بيانات المحل: ' + str(exc)}
                try:
                    with closing(sqlite3.connect(str(safety))) as src, closing(sqlite3.connect(str(self._path))) as dest:
                        src.backup(dest)
                except Exception as rollback_error:
                    return {'ok': False, 'error': f'تعذّر الرجوع للنسخة السابقة. نسخة الأمان {safety} — {rollback_error}'}
                return {'ok': False, 'error': 'فشلت الاستعادة وتم الإبقاء على بياناتك: ' + str(exc)}

    # --- Wholesale Purchases (الجملة / التوريد) ---
    def _apply_purchase_price_sync(self, p, it):
        unit_cost = it.get('unitCost', 0)
        line_total = it.get('lineTotal', 0)
        qty_entered = float(it.get('qtyEntered') or 0)
        mode = str(it.get('mode') or ('weight' if p.get('unit') == 'weight' else 'piece'))
        bs = int(p.get('boxSize') or 0)
        if _is_num(unit_cost) and float(unit_cost) > 0:
            p['cost'] = round(float(unit_cost), 6)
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
            elif not p.get('boxPrice') and _is_num(unit_sale) and float(unit_sale) > 0:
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
            'unitCost': round(float(unit_cost), 6),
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
                self._write_state(db, state)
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
                drawer = self._owned_drawer(state, payload.get('shiftId'))
                open_shift_id = drawer['id'] if drawer else None
                cash_from_drawer = bool(from_drawer and cash_c > 0)
                if cash_from_drawer and open_shift_id is None:
                    return {'ok': False, 'error': 'افتح وردية أولاً أو اختر الدفع من خارج الدرج'}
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
                self._write_state(db, state)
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
                newer = {line['productId'] for inv in purchases[:idx] for line in inv['items']}
                previous = {(it['productId'], it.get('mode')): it for it in old_inv['items']}
                for clean in clean_items:
                    pid = clean['productId']
                    old_line = previous.get((pid, clean['mode']), {})
                    if pid in newer:
                        continue
                    changed = dict(clean)
                    for key in ('unitCost', 'unitSalePrice', 'boxSalePrice'):
                        if old_line.get(key) == clean.get(key):
                            changed.pop(key, None)
                    self._apply_purchase_price_sync(prod_map[pid], changed)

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
                self._write_state(db, state)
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
                drawer = self._owned_drawer(state, payload.get('shiftId'))
                open_shift_id = drawer['id'] if drawer else None
                cash_from_drawer = bool(from_drawer and method == 'cash')
                if cash_from_drawer and open_shift_id is None:
                    return {'ok': False, 'error': 'افتح وردية أولاً أو اختر الدفع من خارج الدرج'}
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
                self._write_state(db, state, changed=('purchases',))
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
                    return {'ok': True, 'filePath': str(p), 'fileName': p.name, 'fileType': 'xlsx', 'headers': headers, 'rows': rows, 'totalRows': len(rows)}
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
                    header_line = text.splitlines()[0] if text else ''
                    delim = ';' if header_line.count(';') > header_line.count(',') else ','
                    reader = csv.reader(io.StringIO(text), delimiter=delim, strict=True)
                    headers = [h.strip() or f'col_{i+1}' for i,h in enumerate(next(reader, []))]
                    if len(set(h.casefold() for h in headers)) != len(headers):
                        raise ValueError('عناوين الأعمدة مكررة. عدّل الأسماء قبل الاستيراد')
                    rows = []
                    for row in reader:
                        if not any(v.strip() for v in row):
                            continue
                        if len(row) != len(headers):
                            raise ValueError(f'عدد الأعمدة مختلف في السطر {reader.line_num}. ضع الأرقام التي تحتوي على فاصلة بين علامتي اقتباس')
                        rows.append(dict(zip(headers, (v.strip() for v in row))))
                    return {'ok': True, 'filePath': str(p), 'fileName': p.name, 'fileType': 'csv', 'headers': headers, 'rows': rows, 'totalRows': len(rows)}
                if ext in ('.sqlite', '.db'):
                    with closing(sqlite3.connect(str(p))) as src:
                        tables = [r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()]
                        if not tables:
                            return {'ok': False, 'error': 'قاعدة البيانات لا تحتوي على جداول'}
                        chosen_tbl = table_name if table_name in tables else tables[0]
                        cur = src.execute(f'SELECT * FROM "{chosen_tbl.replace(chr(34), chr(34)*2)}"')
                        headers = [d[0] for d in cur.description or []]
                        rows = [{headers[i]: ('' if r[i] is None else str(r[i])) for i in range(len(headers))} for r in cur]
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
                        code_index = {p['code']: i for i,p in enumerate(prods) if p.get('code') and not p.get('hidden')}
                        for it in items:
                            name = str(it.get('name') or '').strip()
                            if not name:
                                skipped += 1
                                continue
                            code = str(it.get('code') or '').strip()
                            price = float(it.get('price', 0) or 0)
                            cost = float(it.get('cost', 0) or 0)
                            stock = float(it.get('stock', 0) or 0)
                            if not all(map(math.isfinite, (price, cost, stock))) or round(price * 100) <= 0 or cost < 0 or stock < 0:
                                skipped += 1
                                continue
                            if it.get('unit') not in (None, '', 'piece', 'weight'):
                                skipped += 1
                                continue
                            is_w = it.get('unit') == 'weight'
                            bs = int(it.get('boxSize') or 0)
                            exp_d = str(it.get('expiryDate') or '').strip()
                            match_idx = code_index.get(code)
                            if match_idx is not None:
                                existing_weight = prods[match_idx].get('unit') == 'weight'
                                if it.get('unit') and existing_weight != is_w:
                                    skipped += 1
                                    continue
                                is_w = existing_weight
                            if (not is_w and not stock.is_integer()) or stock != _round_qty(stock):
                                skipped += 1
                                continue
                            if match_idx is not None:
                                if dup_mode == 'update':
                                    cur_p = dict(prods[match_idx])
                                    cur_p['name'] = name
                                    cur_p['price'] = round(price * 100) / 100
                                    if it.get('cost') not in (None, ''):
                                        cur_p['cost'] = round(cost, 6)
                                    if it.get('stock') not in (None, ''):
                                        cur_p['stock'] = _round_qty(stock) if is_w else int(stock)
                                    if bs > 1 and not is_w:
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
                                    'cost': round(cost, 6),
                                    'stock': _round_qty(stock) if is_w else int(stock),
                                    'pic': '',
                                }
                                if is_w:
                                    new_p['unit'] = 'weight'
                                if bs > 1 and not is_w:
                                    new_p['boxSize'] = bs
                                if exp_d:
                                    new_p['expiryDate'] = exp_d
                                if code:
                                    code_index[code] = len(prods)
                                prods.append(new_p)
                                next_id += 1
                                added += 1
                        state['products'] = prods
                    else:
                        custs = list(state.get('customers', []))
                        next_id = max((int(c.get('id', 0)) for c in custs), default=0) + 1
                        by_name = {c['name'].strip().lower(): i for i,c in enumerate(custs)}
                        for it in items:
                            name = str(it.get('name') or '').strip()
                            if not name:
                                skipped += 1
                                continue
                            phone = str(it.get('phone') or '').strip()
                            note = str(it.get('note') or '').strip()
                            match_idx = by_name.get(name.lower())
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
                                by_name[name.lower()] = len(custs)
                                custs.append(new_c)
                                next_id += 1
                                added += 1
                        state['customers'] = custs
                    self._write_state(db, state)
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


    # --- Stocktake / جلسة الجرد ---
    def _ensure_stocktake_schema(self, db):
        db.executescript('''
            CREATE TABLE IF NOT EXISTS count_sessions(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                status TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                scope TEXT NOT NULL DEFAULT 'all',
                category_ids TEXT NOT NULL DEFAULT '[]',
                blind INTEGER NOT NULL DEFAULT 1,
                created_by TEXT NOT NULL,
                created_at TEXT NOT NULL,
                applied_by TEXT,
                applied_at TEXT,
                cancelled_by TEXT,
                cancelled_at TEXT,
                note TEXT NOT NULL DEFAULT '',
                unknown_barcodes TEXT NOT NULL DEFAULT '[]',
                apply_summary TEXT
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_count_one_open
                ON count_sessions(status) WHERE status='open';
            CREATE TABLE IF NOT EXISTS count_lines(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL,
                product_id INTEGER NOT NULL,
                product_name TEXT NOT NULL,
                product_code TEXT NOT NULL DEFAULT '',
                category_id INTEGER NOT NULL DEFAULT 0,
                unit TEXT NOT NULL DEFAULT 'piece',
                box_size INTEGER NOT NULL DEFAULT 0,
                cost_snapshot REAL NOT NULL DEFAULT 0,
                counted_qty_milli INTEGER,
                system_qty_milli INTEGER,
                diff_milli INTEGER,
                recount_requested INTEGER NOT NULL DEFAULT 0,
                recount_note TEXT NOT NULL DEFAULT '',
                recount_by TEXT NOT NULL DEFAULT '',
                recount_at TEXT NOT NULL DEFAULT '',
                selected_for_apply INTEGER NOT NULL DEFAULT 1,
                counted_by TEXT,
                counted_by_id INTEGER,
                counted_by_role TEXT,
                counted_at TEXT,
                applied INTEGER NOT NULL DEFAULT 0,
                applied_from_milli INTEGER,
                applied_to_milli INTEGER,
                apply_status TEXT,
                history TEXT NOT NULL DEFAULT '[]',
                UNIQUE(session_id, product_id),
                FOREIGN KEY(session_id) REFERENCES count_sessions(id)
            );
            CREATE INDEX IF NOT EXISTS idx_count_lines_session
                ON count_lines(session_id);
        ''')

    def _can_count_stocktake(self):
        return bool(self._role) and (
            self._role == ADMIN or bool(self._permissions.get('canInventory'))
        )

    def _stocktake_actor(self):
        return str(self._actor_name or self._role or '').strip() or 'نظام'

    def _parse_iso_utc(self, ts_str):
        try:
            dt = datetime.fromisoformat(str(ts_str).replace('Z', '+00:00'))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc)
        except Exception:
            return None

    def _milli_to_num(self, m, unit='piece'):
        if m is None:
            return None
        if unit == 'weight':
            return _round_qty(m / 1000)
        if m % 1000 == 0:
            return int(m // 1000)
        return _round_qty(m / 1000)

    def _diff_value_dinar(self, diff_milli, cost):
        if diff_milli is None:
            return 0.0
        value = diff_milli * round(float(cost or 0) * 1_000_000)
        return (1 if value >= 0 else -1) * ((abs(value) + 5_000_000) // 10_000_000) / 100

    def _sum_sold_between_milli(self, db, product_id, start_iso, end_iso):
        start_dt = self._parse_iso_utc(start_iso)
        end_dt = self._parse_iso_utc(end_iso)
        if start_dt is None or end_dt is None or end_dt < start_dt:
            return 0, 0, 0, 0
        from datetime import timedelta
        start_day = (start_dt.astimezone().date() - timedelta(days=2)).isoformat()
        sold_m = 0
        sales_count = 0
        ret_m = 0
        ret_older_m = 0
        for (raw,) in db.execute('SELECT data FROM sales WHERE date_day >= ?', (start_day,)):
            try:
                s = json.loads(raw)
            except Exception:
                continue
            sale_dt = self._parse_iso_utc(s.get('date', ''))
            for r in s.get('returns') or []:
                if r.get('productId') != product_id:
                    continue
                rdt = self._parse_iso_utc(r.get('date', ''))
                if rdt is not None and start_dt < rdt <= end_dt:
                    rq = _qty_milli(r.get('qty', 0))
                    ret_m += rq
                    if sale_dt is None or sale_dt <= start_dt:
                        ret_older_m += rq
            if s.get('voided'):
                continue
            if sale_dt is None or not (start_dt < sale_dt <= end_dt):
                continue
            matched = False
            for it in s.get('items') or []:
                if it.get('id') == product_id:
                    sold_m += _qty_milli(it.get('qty', 0))
                    matched = True
            if matched:
                sales_count += 1
        return sold_m, sales_count, ret_m, ret_older_m

    def _stocktake_session_dict(self, row, include_unknown=True):
        try:
            cat_ids = json.loads(row[4] or '[]')
        except Exception:
            cat_ids = []
        try:
            unknowns = json.loads(row[13] or '[]')
        except Exception:
            unknowns = []
        try:
            apply_summary = json.loads(row[14]) if row[14] else None
        except Exception:
            apply_summary = None
        out = {
            'id': row[0],
            'status': row[1],
            'title': row[2] or '',
            'scope': row[3] or 'all',
            'categoryIds': cat_ids if isinstance(cat_ids, list) else [],
            'blind': bool(row[5]),
            'createdBy': row[6] or '',
            'createdAt': row[7] or '',
            'appliedBy': row[8],
            'appliedAt': row[9],
            'cancelledBy': row[10],
            'cancelledAt': row[11],
            'note': row[12] or '',
            'unknownCount': sum(int(u.get('count', 1)) for u in unknowns if isinstance(u, dict)),
            'applySummary': apply_summary,
        }
        if include_unknown:
            out['unknownBarcodes'] = unknowns if isinstance(unknowns, list) else []
        return out

    def _stocktake_select_session_sql(self):
        return (
            'SELECT id, status, title, scope, category_ids, blind, created_by, created_at, '
            'applied_by, applied_at, cancelled_by, cancelled_at, note, unknown_barcodes, apply_summary '
            'FROM count_sessions'
        )

    def _stocktake_select_lines_sql(self):
        return (
            'SELECT id, session_id, product_id, product_name, product_code, category_id, unit, '
            'box_size, cost_snapshot, counted_qty_milli, system_qty_milli, diff_milli, '
            'recount_requested, recount_note, recount_by, recount_at, selected_for_apply, '
            'counted_by, counted_by_id, counted_by_role, counted_at, '
            'applied, applied_from_milli, applied_to_milli, apply_status, history '
            'FROM count_lines'
        )

    def _sanitize_history_for_count(self, raw_history, blind):
        try:
            events = json.loads(raw_history or '[]')
        except Exception:
            events = []
        if not isinstance(events, list):
            return []
        safe = []
        for ev in events:
            if not isinstance(ev, dict):
                continue
            item = {
                'action': ev.get('action', ''),
                'qty': ev.get('qty'),
                'prevQty': ev.get('prevQty'),
                'newQty': ev.get('newQty'),
                'by': ev.get('by', ''),
                'role': ev.get('role', ''),
                'at': ev.get('at', ''),
            }
            if ev.get('action') == 'add':
                item['soldBetween'] = ev.get('soldBetween', 0)
                item['salesBetweenCount'] = ev.get('salesBetweenCount', 0)
                item['returnedBetween'] = ev.get('returnedBetween', 0)
                if not blind:
                    item['stockDeltaBetween'] = ev.get('stockDeltaBetween', 0)
            if ev.get('note'):
                item['note'] = ev.get('note')
            safe.append(item)
        return safe

    @staticmethod
    def _count_revision(row):
        # Both count saves and recount requests change this snapshot. It contains no stock values.
        return f"{row[20] or ''}|{row[15] or ''}|{int(bool(row[12]))}"

    def _format_count_line(self, row, blind, live_prod=None):
        unit = row[6] or 'piece'
        counted_m = row[9]
        sys_m = row[10]
        diff_m = row[11]
        is_counted = counted_m is not None
        live_box_size = int(live_prod.get('boxSize') or 0) if (live_prod and unit != 'weight') else int(row[7] or 0)
        out = {
            'id': row[0],
            'sessionId': row[1],
            'productId': row[2],
            'name': (live_prod.get('name') if live_prod else None) or row[3],
            'code': (live_prod.get('code') if live_prod else None) if live_prod is not None else (row[4] or ''),
            'categoryId': int(live_prod.get('cat', row[5]) if live_prod else row[5]) if (live_prod or row[5] is not None) else 0,
            'unit': unit,
            'boxSize': live_box_size if unit != 'weight' else 0,
            'counted': is_counted,
            'countedQty': self._milli_to_num(counted_m, unit),
            'recountRequested': bool(row[12]),
            'recountNote': row[13] or '',
            'recountBy': row[14] or '',
            'recountAt': row[15] or '',
            'countedBy': row[17],
            'countedById': row[18],
            'countedByRole': row[19],
            'countedAt': row[20],
            'countRevision': self._count_revision(row),
            'history': self._sanitize_history_for_count(row[25], blind),
            'unavailable': (live_prod is None) or bool(live_prod.get('hidden')),
            'pic': (live_prod.get('pic') or '') if live_prod else '',
        }
        # Strict blind-mode guarantee: never send systemQty or diff when blind is enabled.
        if not blind:
            out['systemQty'] = self._milli_to_num(sys_m, unit) if is_counted else (
                _round_qty(live_prod.get('stock', 0)) if live_prod else None
            )
            out['diff'] = self._milli_to_num(diff_m, unit) if is_counted else None
        return out

    def _stocktake_progress(self, rows):
        total = len(rows)
        recount = sum(1 for r in rows if r[12])
        counted = sum(1 for r in rows if r[9] is not None and not r[12])
        return {
            'total': total,
            'counted': counted,
            'remaining': total - counted,
            'recount': recount,
        }

    def get_stocktake_overview(self):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._can_count_stocktake():
                return {'ok': False, 'error': 'ليس لديك صلاحية الجرد'}
            is_admin = self._role == ADMIN
            s_row = db.execute(
                self._stocktake_select_session_sql() + " WHERE status='open' ORDER BY id DESC LIMIT 1"
            ).fetchone()
            if not s_row:
                return {
                    'ok': True,
                    'session': None,
                    'lines': [],
                    'progress': {'total': 0, 'counted': 0, 'remaining': 0, 'recount': 0},
                    'isAdmin': is_admin,
                    'canCount': True,
                }
            session = self._stocktake_session_dict(s_row, include_unknown=is_admin)
            blind = bool(session['blind'])
            _, state = self._store_state(db, ('products',))
            live_by_id = {p['id']: p for p in state.get('products', []) if isinstance(p, dict) and 'id' in p}
            rows = db.execute(
                self._stocktake_select_lines_sql() + ' WHERE session_id=? ORDER BY product_name COLLATE NOCASE ASC',
                (session['id'],),
            ).fetchall()
            lines = [self._format_count_line(r, blind, live_by_id.get(r[2])) for r in rows]
            return {
                'ok': True,
                'session': session,
                'lines': lines,
                'progress': self._stocktake_progress(rows),
                'isAdmin': is_admin,
                'canCount': True,
            }

    def create_stocktake_session(self, payload=None):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'بدء جلسة الجرد متاح للأدمن فقط'}
            p = payload if isinstance(payload, dict) else {}
            title = str(p.get('title') or '').strip()
            scope = 'categories' if p.get('scope') == 'categories' else 'all'
            raw_cats = p.get('categoryIds') or []
            cat_ids = []
            if scope == 'categories':
                if not isinstance(raw_cats, list):
                    return {'ok': False, 'error': 'قائمة الأقسام غير صالحة'}
                for c in raw_cats:
                    if type(c) is int or (isinstance(c, str) and c.strip().isdigit()):
                        val = int(c)
                        if val not in cat_ids:
                            cat_ids.append(val)
                if not cat_ids:
                    return {'ok': False, 'error': 'اختر قسماً واحداً على الأقل أو اختر كل المحل'}
            blind = 0 if p.get('blind') is False else 1
            note = str(p.get('note') or '').strip()
            try:
                db.execute('BEGIN IMMEDIATE')
                existing = db.execute("SELECT id FROM count_sessions WHERE status='open' LIMIT 1").fetchone()
                if existing:
                    db.rollback()
                    return {
                        'ok': False,
                        'error': f'توجد جلسة جرد مفتوحة بالفعل (#{existing[0]}). اعتمدها أو ألغها أولاً.',
                    }
                _, state = self._store_state(db, ('products',))
                active_prods = [x for x in state.get('products', []) if isinstance(x, dict) and not x.get('hidden')]
                if scope == 'categories':
                    cat_set = set(cat_ids)
                    selected = [x for x in active_prods if int(x.get('cat') or 0) in cat_set]
                else:
                    selected = active_prods
                if not selected:
                    db.rollback()
                    return {'ok': False, 'error': 'لا توجد أصناف نشطة ضمن النطاق المختار'}
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                actor = self._stocktake_actor()
                cur = db.execute(
                    '''INSERT INTO count_sessions(
                        status, title, scope, category_ids, blind, created_by, created_at, note, unknown_barcodes
                    ) VALUES ('open', ?, ?, ?, ?, ?, ?, ?, '[]')''',
                    (title, scope, json.dumps(cat_ids), blind, actor, now_iso, note),
                )
                session_id = cur.lastrowid
                line_rows = []
                for prod in selected:
                    unit = 'weight' if prod.get('unit') == 'weight' else 'piece'
                    bs = int(prod.get('boxSize') or 0) if unit != 'weight' else 0
                    line_rows.append((
                        session_id,
                        int(prod['id']),
                        str(prod.get('name') or ''),
                        str(prod.get('code') or ''),
                        int(prod.get('cat') or 0),
                        unit,
                        bs,
                        float(prod.get('cost') or 0),
                    ))
                db.executemany(
                    '''INSERT INTO count_lines(
                        session_id, product_id, product_name, product_code, category_id,
                        unit, box_size, cost_snapshot
                    ) VALUES (?,?,?,?,?,?,?,?)''',
                    line_rows,
                )
                db.commit()
                s_row = db.execute(
                    self._stocktake_select_session_sql() + ' WHERE id=?', (session_id,)
                ).fetchone()
                session = self._stocktake_session_dict(s_row, include_unknown=True)
                live_by_id = {x['id']: x for x in active_prods}
                rows = db.execute(
                    self._stocktake_select_lines_sql() + ' WHERE session_id=? ORDER BY product_name COLLATE NOCASE ASC',
                    (session_id,),
                ).fetchall()
                return {
                    'ok': True,
                    'session': session,
                    'lines': [self._format_count_line(r, bool(blind), live_by_id.get(r[2])) for r in rows],
                    'progress': self._stocktake_progress(rows),
                }
            except sqlite3.IntegrityError:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'توجد جلسة جرد مفتوحة بالفعل'}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر بدء جلسة الجرد: ' + str(exc)}

    def set_stocktake_blind(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'تغيير وضع الجرد الأعمى متاح للأدمن فقط'}
            if self._phones_active():
                return {'ok': False, 'error': 'تأكد من إرسال كل العدّات ثم أوقف ربط الهواتف أولاً'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات غير صالحة'}
            session_id = payload.get('sessionId')
            blind = 1 if payload.get('blind', True) else 0
            if type(session_id) is not int:
                return {'ok': False, 'error': 'معرّف الجلسة غير صالح'}
            try:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute('SELECT status FROM count_sessions WHERE id=?', (session_id,)).fetchone()
                if not row or row[0] != 'open':
                    db.rollback()
                    return {'ok': False, 'error': 'الجلسة غير مفتوحة'}
                db.execute('UPDATE count_sessions SET blind=? WHERE id=?', (blind, session_id))
                db.commit()
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': str(exc)}
        return self.get_stocktake_overview()

    def _phone_admin(self):
        return self._role == ADMIN

    def _stop_phones(self):
        if self._phone_link:
            self._phone_link.close()
            self._phone_link = None

    def _phones_active(self):
        return self._phone_link is not None and self._phone_link.deadline > time.monotonic()

    def stock_phones(self, action="status", payload=None):
        from stock_link import StockLink, lan_addresses
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._phone_admin():
                return {'error': 'ربط الهواتف للأدمن فقط'}
            p = payload if isinstance(payload, dict) else {}
            row = db.execute("SELECT id FROM count_sessions WHERE status='open'").fetchone()
            if not row or not self._phones_active() or self._phone_link.session != row[0]:
                self._stop_phones()
            if action == "stop":
                self._stop_phones()
            if action == "issue":
                if not row or row[0] != p.get('session'):
                    return {'error': 'افتح جلسة جرد أولاً'}
                if not self._phone_link:
                    address = p.get('host')
                    if address not in lan_addresses():
                        return {'error': 'اختر عنوان الكمبيوتر على شبكة المحل'}
                    try:
                        self._phone_link = StockLink(self, row[0], address)
                    except OSError:
                        return {'error': 'تعذّر فتح الربط على هذا العنوان'}
                return self._phone_link.issue(p.get('name'), p.get('category'))
            link = self._phone_link
            if not link:
                return {'active': False, 'hosts': lan_addresses(), 'devices': []}
            if action == "revoke":
                for key, device in list(link.devices.items()):
                    if device['id'] == p.get('id'):
                        del link.devices[key]
            if action == "cancelInvite":
                link.invite = None
            return link.status()

    def save_stocktake_count(self, payload):
        # The desktop bridge must never accept a caller-supplied employee identity.
        return self._save_stocktake_count(payload)

    def _save_stocktake_count(self, payload, phone=None):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._can_count_stocktake():
                return {'ok': False, 'error': 'ليس لديك صلاحية تنفيذ الجرد'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات العدّ غير صالحة'}
            session_id = payload.get('sessionId')
            product_id = payload.get('productId')
            mode = str(payload.get('mode') or 'set')
            note = str(payload.get('note') or '').strip()
            if type(session_id) is not int or type(product_id) is not int:
                return {'ok': False, 'error': 'معرّف الجلسة أو الصنف غير صالح'}
            if mode not in ('set', 'replace', 'add'):
                return {'ok': False, 'error': 'وضع حفظ العدّة غير صالح'}
            try:
                db.execute('BEGIN IMMEDIATE')
                s_row = db.execute(
                    self._stocktake_select_session_sql() + ' WHERE id=?', (session_id,)
                ).fetchone()
                if not s_row:
                    db.rollback()
                    return {'ok': False, 'error': 'جلسة الجرد غير موجودة'}
                if s_row[1] != 'open':
                    db.rollback()
                    return {'ok': False, 'error': 'جلسة الجرد مغلقة ولا يمكن تعديلها'}
                blind = bool(s_row[5])
                line_row = db.execute(
                    self._stocktake_select_lines_sql() + ' WHERE session_id=? AND product_id=?',
                    (session_id, product_id),
                ).fetchone()
                if not line_row:
                    db.rollback()
                    return {'ok': False, 'error': 'هذا الصنف غير مدرج في جلسة الجرد الحالية'}

                # The dialog may have been open while a phone saved a different count.
                # Compare inside BEGIN IMMEDIATE, including for explicit replace/add.
                if not phone:
                    expected = payload.get('countRevision')
                    if ((expected is not None or mode != 'set' or line_row[12])
                            and expected != self._count_revision(line_row)):
                        db.rollback()
                        return {'ok': False, 'conflict': True,
                                'error': 'تغيّرت العدّة أثناء فتح النافذة. لم تُحفظ الكمية. راجع آخر عدّة وافتح الصنف مجدداً'}

                item = db.execute("SELECT data,stock FROM pos_products WHERE id=?", (product_id,)).fetchone()
                prod = dict(json.loads(item[0]), stock=item[1]) if item else None
                if not prod or prod.get('hidden'):
                    db.rollback()
                    return {'ok': False, 'error': 'هذا الصنف محذوف أو مخفي حالياً — راجع الأدمن'}

                unit = 'weight' if prod.get('unit') == 'weight' else (line_row[6] or 'piece')
                box_size = int(prod.get('boxSize') or 0) if unit != 'weight' else 0
                raw_boxes = payload.get('boxes')
                raw_loose = payload.get('loose')
                has_box_split = unit != 'weight' and (raw_boxes is not None or raw_loose is not None)
                if has_box_split:
                    try:
                        b_num = 0 if (raw_boxes is None or raw_boxes == '') else float(raw_boxes)
                        l_num = 0 if (raw_loose is None or raw_loose == '') else float(raw_loose)
                    except (TypeError, ValueError):
                        db.rollback()
                        return {'ok': False, 'error': 'أدخل أعداداً صحيحة للصناديق والفرط'}
                    if not (math.isfinite(b_num) and math.isfinite(l_num)) or b_num < 0 or l_num < 0:
                        db.rollback()
                        return {'ok': False, 'error': 'الكمية لا يمكن أن تكون سالبة'}
                    if b_num != int(b_num) or l_num != int(l_num):
                        db.rollback()
                        return {'ok': False, 'error': 'الصناديق والفرط يجب أن تكون أرقاماً صحيحة'}
                    boxes = int(b_num)
                    loose = int(l_num)
                    if boxes > 0 and box_size < 2:
                        db.rollback()
                        return {'ok': False, 'error': 'هذا الصنف ليس له حجم صندوق محدد'}
                    entry_milli = (boxes * box_size + loose) * 1000
                else:
                    raw_qty = payload.get('qty')
                    if raw_qty is None or raw_qty == '' or isinstance(raw_qty, bool):
                        db.rollback()
                        return {'ok': False, 'error': 'أدخل الكمية المعدودة'}
                    try:
                        qty_val = float(raw_qty)
                    except (TypeError, ValueError):
                        db.rollback()
                        return {'ok': False, 'error': 'الكمية غير صالحة'}
                    if not math.isfinite(qty_val) or qty_val < 0:
                        db.rollback()
                        return {'ok': False, 'error': 'الكمية يجب أن تكون 0 أو أكثر'}
                    if unit == 'weight':
                        entry_milli = _qty_milli(qty_val)
                        if abs(qty_val * 1000 - entry_milli) > 1e-5:
                            db.rollback()
                            return {'ok': False, 'error': 'الوزن يقبل حتى 3 خانات عشرية فقط'}
                    else:
                        if abs(qty_val - round(qty_val)) > 1e-9:
                            db.rollback()
                            return {'ok': False, 'error': 'الكمية لهذا الصنف يجب أن تكون رقماً صحيحاً'}
                        entry_milli = int(round(qty_val)) * 1000

                if entry_milli > 1_000_000_000:
                    db.rollback()
                    return {'ok': False, 'error': 'الكمية المدخلة كبيرة جداً — تأكد من عدم مسح الباركود داخل حقل الكمية'}

                prev_counted_m = line_row[9]
                prev_sys_m = line_row[10]
                recount_req = bool(line_row[12])
                prev_counted_at = line_row[20]
                live_sys_m = _qty_milli(prod.get('stock', 0))
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                actor = self._stocktake_actor()
                actor_id, role = self._actor_id, self._role
                try:
                    history = json.loads(line_row[25] or '[]')
                    if not isinstance(history, list):
                        history = []
                except Exception:
                    history = []

                if phone:
                    link, device, request_id, stamp = phone
                    if device['category'] is not None and prod.get('cat') != device['category']:
                        return {'error': 'الصنف خارج القسم المخصص لك'}
                    if any(e.get('mobileId') == request_id for e in history):
                        return {'ok': True, 'duplicate': True}
                    if prev_counted_m is not None and not recount_req:
                        return {'conflict': True, 'error': 'تم عد الصنف مسبقاً. راجع المشرف لإعادة العد'}
                    if not hmac.compare_digest(stamp, link.stamp_for(line_row, prod)):
                        return {'conflict': True, 'error': 'تغيّر الرصيد أو بيانات الصنف. حدّث القائمة وأعد العد'}
                    actor, actor_id, role = device['name'], None, 'هاتف'

                if prev_counted_m is not None and not recount_req and mode == 'set':
                    db.rollback()
                    return {
                        'ok': False,
                        'needsChoice': True,
                        'productId': product_id,
                        'previousCounted': self._milli_to_num(prev_counted_m, unit),
                        'previousBy': line_row[17] or '',
                        'previousAt': prev_counted_at or '',
                        'message': 'تم عدّ هذا الصنف سابقاً — تجمع أو تصحح؟',
                    }

                sold_between_m = 0
                sales_between_cnt = 0
                ret_between_m = 0
                stock_delta_between_m = 0
                if mode == 'add' and prev_counted_m is not None and not recount_req:
                    if entry_milli <= 0:
                        db.rollback()
                        return {'ok': False, 'error': 'أدخل كمية أكبر من صفر للإضافة على العدّة السابقة'}
                    sold_between_m, sales_between_cnt, ret_between_m, _ = self._sum_sold_between_milli(
                        db, product_id, prev_counted_at, now_iso
                    )
                    # Anchor system_qty_milli at the first count snapshot (S1):
                    # Because S2 = S1 - sold + returns + purchases - voids, keeping S1 as baseline
                    # yields diff = (C1 + delta) - S1 == ((C1 - sold) + delta) - S2 when only sales occur,
                    # AND stays accurate even if purchases/returns/voids happened between the two counts.
                    base_sys_m = prev_sys_m if prev_sys_m is not None else live_sys_m
                    stock_delta_between_m = live_sys_m - base_sys_m
                    new_counted_m = prev_counted_m + entry_milli
                    new_sys_m = base_sys_m
                    new_diff_m = new_counted_m - new_sys_m
                    action = 'add'
                    ev = {
                        'action': action,
                        'qty': self._milli_to_num(entry_milli, unit),
                        'prevQty': self._milli_to_num(prev_counted_m, unit),
                        'newQty': self._milli_to_num(new_counted_m, unit),
                        'by': actor,
                        'byId': actor_id,
                        'role': role,
                        'at': now_iso,
                        'soldBetween': self._milli_to_num(sold_between_m, unit),
                        'salesBetweenCount': sales_between_cnt,
                        'returnedBetween': self._milli_to_num(ret_between_m, unit),
                        'stockDeltaBetween': self._milli_to_num(stock_delta_between_m, unit),
                    }
                else:
                    new_counted_m = entry_milli
                    new_sys_m = live_sys_m
                    new_diff_m = new_counted_m - new_sys_m
                    action = 'recount' if recount_req else ('replace' if prev_counted_m is not None else 'first')
                    ev = {
                        'action': action,
                        'qty': self._milli_to_num(entry_milli, unit),
                        'prevQty': self._milli_to_num(prev_counted_m, unit),
                        'newQty': self._milli_to_num(new_counted_m, unit),
                        'by': actor,
                        'byId': actor_id,
                        'role': role,
                        'at': now_iso,
                    }
                if note:
                    ev['note'] = note
                if phone:
                    ev.update(mobileId=request_id, device=device['id'])
                history.append(ev)
                selected_flag = 1 if new_diff_m != 0 else 0
                db.execute(
                    '''UPDATE count_lines SET
                        product_name=?, product_code=?, category_id=?, unit=?, box_size=?,
                        cost_snapshot=?, counted_qty_milli=?, system_qty_milli=?, diff_milli=?,
                        recount_requested=0, selected_for_apply=?,
                        counted_by=?, counted_by_id=?, counted_by_role=?, counted_at=?,
                        history=?
                    WHERE id=?''',
                    (
                        str(prod.get('name') or line_row[3]),
                        str(prod.get('code') or ''),
                        int(prod.get('cat') or 0),
                        unit,
                        box_size,
                        float(prod.get('cost') or 0),
                        new_counted_m,
                        new_sys_m,
                        new_diff_m,
                        selected_flag,
                        actor,
                        actor_id,
                        role,
                        now_iso,
                        json.dumps(history, ensure_ascii=False),
                        line_row[0],
                    ),
                )
                db.commit()
                if phone:
                    return {'ok': True}
                updated_row = db.execute(
                    self._stocktake_select_lines_sql() + ' WHERE id=?', (line_row[0],)
                ).fetchone()
                all_rows = db.execute(
                    self._stocktake_select_lines_sql() + ' WHERE session_id=?', (session_id,)
                ).fetchall()
                resp = {
                    'ok': True,
                    'action': action,
                    'line': self._format_count_line(updated_row, blind, prod),
                    'progress': self._stocktake_progress(all_rows),
                }
                if action == 'add':
                    resp['soldBetween'] = self._milli_to_num(sold_between_m, unit)
                    resp['salesBetweenCount'] = sales_between_cnt
                return resp
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                if phone:
                    return {'retry': True, 'error': 'تعذّر الحفظ حالياً'}
                return {'ok': False, 'error': 'تعذّر حفظ العدّة: ' + str(exc)}

    def record_unknown_barcode(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if not self._can_count_stocktake():
                return {'ok': False, 'error': 'ليس لديك صلاحية الجرد'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات غير صالحة'}
            session_id = payload.get('sessionId')
            code = str(payload.get('barcode') or '').strip()
            if type(session_id) is not int or not code:
                return {'ok': False, 'error': 'الباركود فارغ'}
            try:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute(
                    'SELECT status, unknown_barcodes FROM count_sessions WHERE id=?',
                    (session_id,),
                ).fetchone()
                if not row or row[0] != 'open':
                    db.rollback()
                    return {'ok': False, 'error': 'جلسة الجرد غير مفتوحة'}
                try:
                    items = json.loads(row[1] or '[]')
                    if not isinstance(items, list):
                        items = []
                except Exception:
                    items = []
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                actor = self._stocktake_actor()
                found = next((x for x in items if isinstance(x, dict) and x.get('code') == code), None)
                if found:
                    found['count'] = int(found.get('count', 1)) + 1
                    found['lastBy'] = actor
                    found['lastAt'] = now_iso
                else:
                    if len(items) >= 200:
                        items = items[:199]
                    items.insert(0, {
                        'code': code,
                        'count': 1,
                        'lastBy': actor,
                        'lastAt': now_iso,
                    })
                db.execute(
                    'UPDATE count_sessions SET unknown_barcodes=? WHERE id=?',
                    (json.dumps(items, ensure_ascii=False), session_id),
                )
                db.commit()
                out = {
                    'ok': True,
                    'unknownCount': sum(int(u.get('count', 1)) for u in items if isinstance(u, dict)),
                }
                if self._role == ADMIN:
                    out['unknownBarcodes'] = items
                return out
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': str(exc)}

    def clear_unknown_barcode(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه العملية للأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات غير صالحة'}
            session_id = payload.get('sessionId')
            code = payload.get('code')
            if type(session_id) is not int:
                return {'ok': False, 'error': 'معرّف الجلسة غير صالح'}
            try:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute(
                    'SELECT unknown_barcodes FROM count_sessions WHERE id=?',
                    (session_id,),
                ).fetchone()
                if not row:
                    db.rollback()
                    return {'ok': False, 'error': 'الجلسة غير موجودة'}
                try:
                    items = json.loads(row[0] or '[]')
                except Exception:
                    items = []
                if code:
                    items = [x for x in items if isinstance(x, dict) and x.get('code') != str(code)]
                else:
                    items = []
                db.execute(
                    'UPDATE count_sessions SET unknown_barcodes=? WHERE id=?',
                    (json.dumps(items, ensure_ascii=False), session_id),
                )
                db.commit()
                return {'ok': True, 'unknownBarcodes': items}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': str(exc)}

    def request_stocktake_recount(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'طلب إعادة العدّ متاح للأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات غير صالحة'}
            session_id = payload.get('sessionId')
            product_id = payload.get('productId')
            note = str(payload.get('note') or '').strip()
            if type(session_id) is not int or type(product_id) is not int:
                return {'ok': False, 'error': 'معرّف الجلسة أو الصنف غير صالح'}
            try:
                db.execute('BEGIN IMMEDIATE')
                s_row = db.execute('SELECT status FROM count_sessions WHERE id=?', (session_id,)).fetchone()
                if not s_row or s_row[0] != 'open':
                    db.rollback()
                    return {'ok': False, 'error': 'الجلسة غير مفتوحة'}
                line_row = db.execute(
                    self._stocktake_select_lines_sql() + ' WHERE session_id=? AND product_id=?',
                    (session_id, product_id),
                ).fetchone()
                if not line_row:
                    db.rollback()
                    return {'ok': False, 'error': 'الصنف غير موجود في الجلسة'}
                if ('countRevision' in payload
                        and payload['countRevision'] != self._count_revision(line_row)):
                    db.rollback()
                    return {'ok': False, 'conflict': True, 'error': 'تغيّرت العدّة. راجعها قبل طلب إعادة العدّ'}
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                actor = self._stocktake_actor()
                try:
                    history = json.loads(line_row[25] or '[]')
                    if not isinstance(history, list):
                        history = []
                except Exception:
                    history = []
                history.append({
                    'action': 'recount_request',
                    'by': actor,
                    'byId': self._actor_id,
                    'role': self._role,
                    'at': now_iso,
                    'note': note or 'طلب إعادة عدّ من الأدمن',
                })
                db.execute(
                    '''UPDATE count_lines SET
                        recount_requested=1, recount_note=?, recount_by=?, recount_at=?,
                        selected_for_apply=0, history=?
                    WHERE id=?''',
                    (note, actor, now_iso, json.dumps(history, ensure_ascii=False), line_row[0]),
                )
                db.commit()
                return {'ok': True}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': str(exc)}

    def toggle_stocktake_selection(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'هذه العملية للأدمن فقط'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات غير صالحة'}
            session_id = payload.get('sessionId')
            product_ids = payload.get('productIds')
            selected = 1 if payload.get('selected') else 0
            if type(session_id) is not int or not isinstance(product_ids, list):
                return {'ok': False, 'error': 'بيانات التحديد غير صالحة'}
            clean_ids = [int(x) for x in product_ids if type(x) is int]
            if not clean_ids:
                return {'ok': True}
            try:
                db.execute('BEGIN IMMEDIATE')
                s_row = db.execute('SELECT status FROM count_sessions WHERE id=?', (session_id,)).fetchone()
                if not s_row or s_row[0] != 'open':
                    db.rollback()
                    return {'ok': False, 'error': 'الجلسة غير مفتوحة'}
                placeholders = ','.join('?' for _ in clean_ids)
                if selected and db.execute(
                        f'SELECT 1 FROM count_lines WHERE session_id=? AND product_id IN ({placeholders}) '
                        'AND recount_requested=1 LIMIT 1', (session_id, *clean_ids)).fetchone():
                    db.rollback()
                    return {'ok': False, 'error': 'لا يمكن تحديد صنف ينتظر إعادة العدّ'}
                db.execute(
                    f'UPDATE count_lines SET selected_for_apply=? WHERE session_id=? AND product_id IN ({placeholders})',
                    (selected, session_id, *clean_ids),
                )
                db.commit()
                return {'ok': True}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': str(exc)}

    def get_stocktake_review(self, session_id=None):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'صفحة المراجعة متاحة للأدمن فقط'}
            if session_id is None:
                s_row = db.execute(
                    self._stocktake_select_session_sql() + " WHERE status='open' ORDER BY id DESC LIMIT 1"
                ).fetchone()
                if not s_row:
                    s_row = db.execute(
                        self._stocktake_select_session_sql() + ' ORDER BY id DESC LIMIT 1'
                    ).fetchone()
            else:
                if type(session_id) is not int:
                    return {'ok': False, 'error': 'معرّف الجلسة غير صالح'}
                s_row = db.execute(
                    self._stocktake_select_session_sql() + ' WHERE id=?', (session_id,)
                ).fetchone()
            if not s_row:
                return {'ok': True, 'session': None, 'lines': [], 'summary': None}
            session = self._stocktake_session_dict(s_row, include_unknown=True)
            is_open = session['status'] == 'open'
            _, state = self._store_state(db, ('products',))
            live_by_id = {p['id']: p for p in state.get('products', []) if isinstance(p, dict) and 'id' in p}
            rows = db.execute(
                self._stocktake_select_lines_sql() + ' WHERE session_id=? ORDER BY product_name COLLATE NOCASE ASC',
                (session['id'],),
            ).fetchall()
            now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
            lines = []
            short_cnt = 0
            short_val_c = 0
            over_cnt = 0
            over_val_c = 0
            match_cnt = 0
            uncounted_cnt = 0
            blocked_cnt = 0
            recount_cnt = 0
            # Visit each invoice once for the whole stocktake, grouping lines by product.
            sales_by_product = {}
            now_dt = self._parse_iso_utc(now_iso)
            if is_open and rows:
                start = _local_stamp(session.get('startedAt') or session.get('createdAt'))[:10]
                for (raw,) in db.execute('SELECT data FROM sales WHERE date_day>=? AND voided=0', (start,)):
                    sold = json.loads(raw)
                    when = self._parse_iso_utc(sold['date'])
                    if when and when <= now_dt:
                        for it in sold['items']:
                            sales_by_product.setdefault(it['id'], []).append((when, _qty_milli(it['qty'])))
            for r in rows:
                pid = r[2]
                unit = r[6] or 'piece'
                live_prod = live_by_id.get(pid)
                counted_m = r[9]
                sys_m = r[10]
                diff_m = r[11]
                recount_req = bool(r[12])
                if recount_req:
                    recount_cnt += 1
                is_counted = counted_m is not None
                cost = float(live_prod.get('cost', r[8]) if live_prod else (r[8] or 0))
                diff_val = self._diff_value_dinar(diff_m, cost) if is_counted else 0.0
                diff_val_c = round(diff_val * 100)
                live_m = _qty_milli(live_prod.get('stock', 0)) if live_prod is not None else None
                projected_m = (live_m + diff_m) if (is_counted and live_m is not None and diff_m is not None) else None
                issues = []
                if is_open:
                    if live_prod is None:
                        issues.append('deleted')
                    elif live_prod.get('hidden'):
                        issues.append('hidden')
                    if is_counted and projected_m is not None and projected_m < 0:
                        issues.append('negative')
                    if recount_req:
                        issues.append('recount')
                else:
                    if r[24] == 'blocked_deleted':
                        issues.append('deleted')
                    elif r[24] == 'blocked_hidden':
                        issues.append('hidden')
                    elif r[24] == 'blocked_negative':
                        issues.append('negative')
                if not is_counted:
                    category = 'uncounted'
                    uncounted_cnt += 1
                elif diff_m < 0:
                    category = 'short'
                    short_cnt += 1
                    short_val_c += diff_val_c
                elif diff_m > 0:
                    category = 'over'
                    over_cnt += 1
                    over_val_c += diff_val_c
                else:
                    category = 'match'
                    match_cnt += 1
                try:
                    history = json.loads(r[25] or '[]')
                    if not isinstance(history, list):
                        history = []
                except Exception:
                    history = []
                had_add_sales = any(
                    isinstance(ev, dict)
                    and ev.get('action') == 'add'
                    and (float(ev.get('soldBetween') or 0) > 0 or float(ev.get('stockDeltaBetween') or 0) != 0)
                    for ev in history
                )
                first_count_at = next(
                    (ev.get('at') for ev in reversed(history) if isinstance(ev, dict) and ev.get('action') in ('first', 'replace', 'recount')),
                    r[20],
                )
                sold_after_m = 0
                if is_open and is_counted and first_count_at:
                    counted_at = self._parse_iso_utc(first_count_at)
                    if counted_at:
                        sold_after_m = sum(q for dt, q in sales_by_product.get(pid, []) if dt > counted_at)
                blocking_issues = [x for x in issues if x in ('deleted', 'hidden', 'negative')]
                can_apply = bool(is_open and is_counted and not recount_req and diff_m != 0 and not blocking_issues)
                if is_open and is_counted and blocking_issues:
                    blocked_cnt += 1
                elif not is_open and r[24] in ('blocked_deleted', 'blocked_hidden', 'blocked_negative'):
                    blocked_cnt += 1
                lines.append({
                    'id': r[0],
                    'sessionId': r[1],
                    'productId': pid,
                    'name': (live_prod.get('name') if live_prod else None) or r[3],
                    'code': (live_prod.get('code') if live_prod else None) if live_prod is not None else (r[4] or ''),
                    'categoryId': int(live_prod.get('cat', r[5]) if live_prod else (r[5] or 0)),
                    'unit': unit,
                    'boxSize': int(live_prod.get('boxSize') or 0) if (live_prod and unit != 'weight') else int(r[7] or 0),
                    'cost': round(cost * 100) / 100,
                    'counted': is_counted,
                    'countedQty': self._milli_to_num(counted_m, unit),
                    'systemQty': self._milli_to_num(sys_m, unit),
                    'diff': self._milli_to_num(diff_m, unit),
                    'diffValue': diff_val,
                    'liveStock': self._milli_to_num(live_m, unit),
                    'projectedStock': self._milli_to_num(projected_m, unit),
                    'category': category,
                    'recountRequested': recount_req,
                    'recountNote': r[13] or '',
                    'recountBy': r[14] or '',
                    'recountAt': r[15] or '',
                    'selected': bool(r[16]) if can_apply and not recount_req else False,
                    'canApply': can_apply,
                    'issues': issues,
                    'countedBy': r[17],
                    'countedAt': r[20],
                    'countRevision': self._count_revision(r),
                    'firstCountedAt': first_count_at,
                    'soldAfterCount': self._milli_to_num(sold_after_m, unit),
                    'hadAddBetweenSales': had_add_sales,
                    'applied': bool(r[21]),
                    'appliedFrom': self._milli_to_num(r[22], unit),
                    'appliedTo': self._milli_to_num(r[23], unit),
                    'applyStatus': r[24],
                    'history': history,
                })
            summary = {
                'total': len(rows),
                'counted': len(rows) - uncounted_cnt,
                'shortCount': short_cnt,
                'shortValue': short_val_c / 100,
                'overCount': over_cnt,
                'overValue': over_val_c / 100,
                'netDiffValue': (short_val_c + over_val_c) / 100,
                'matchCount': match_cnt,
                'uncountedCount': uncounted_cnt,
                'blockedCount': blocked_cnt,
                'recountCount': recount_cnt,
            }
            return {'ok': True, 'session': session, 'lines': lines, 'summary': summary}

    def list_stocktake_sessions(self):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'سجل جلسات الجرد متاح للأدمن فقط'}
            s_rows = db.execute(
                self._stocktake_select_session_sql() + ' ORDER BY id DESC'
            ).fetchall()
            out = []
            for s_row in s_rows:
                sess = self._stocktake_session_dict(s_row, include_unknown=False)
                agg = db.execute(
                    '''SELECT
                        COUNT(*),
                        SUM(CASE WHEN counted_qty_milli IS NOT NULL THEN 1 ELSE 0 END),
                        SUM(CASE WHEN recount_requested = 1 THEN 1 ELSE 0 END)
                    FROM count_lines WHERE session_id=?''',
                    (sess['id'],),
                ).fetchone()
                sess['totalItems'] = int(agg[0] or 0)
                sess['countedItems'] = int(agg[1] or 0)
                sess['recountItems'] = int(agg[2] or 0)
                out.append(sess)
            return {'ok': True, 'sessions': out}

    def cancel_stocktake_session(self, payload):
        with self._lock, closing(sqlite3.connect(self._path)) as db:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'إلغاء جلسة الجرد متاح للأدمن فقط'}
            if self._phones_active():
                return {'ok': False, 'error': 'تأكد من إرسال كل العدّات ثم أوقف ربط الهواتف أولاً'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات غير صالحة'}
            session_id = payload.get('sessionId')
            note = str(payload.get('note') or '').strip()
            if type(session_id) is not int:
                return {'ok': False, 'error': 'معرّف الجلسة غير صالح'}
            try:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute('SELECT status FROM count_sessions WHERE id=?', (session_id,)).fetchone()
                if not row:
                    db.rollback()
                    return {'ok': False, 'error': 'الجلسة غير موجودة'}
                if row[0] != 'open':
                    db.rollback()
                    return {'ok': False, 'error': 'لا يمكن إلغاء جلسة مغلقة أو معتمدة'}
                now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                db.execute(
                    '''UPDATE count_sessions SET
                        status='cancelled', cancelled_by=?, cancelled_at=?, note=?
                    WHERE id=?''',
                    (self._stocktake_actor(), now_iso, note, session_id),
                )
                db.commit()
                return {'ok': True}
            except Exception as exc:
                try:
                    db.rollback()
                except Exception:
                    pass
                return {'ok': False, 'error': 'تعذّر إلغاء الجلسة: ' + str(exc)}

    def apply_stocktake_session(self, payload):
        with self._lock:
            if self._role != ADMIN:
                return {'ok': False, 'error': 'اعتماد جلسة الجرد متاح للأدمن فقط'}
            if self._phones_active():
                return {'ok': False, 'error': 'تأكد من إرسال كل العدّات ثم أوقف ربط الهواتف أولاً'}
            if not isinstance(payload, dict):
                return {'ok': False, 'error': 'بيانات الاعتماد غير صالحة'}
            session_id = payload.get('sessionId')
            raw_ids = payload.get('productIds')
            note = str(payload.get('note') or '').strip()
            if type(session_id) is not int:
                return {'ok': False, 'error': 'معرّف الجلسة غير صالح'}
            if not isinstance(raw_ids, list):
                return {'ok': False, 'error': 'قائمة الأصناف المحددة غير صالحة'}
            selected_ids = []
            for x in raw_ids:
                if type(x) is int and x not in selected_ids:
                    selected_ids.append(x)
            if not selected_ids:
                return {'ok': False, 'error': 'اختر صنفاً واحداً على الأقل للاعتماد، أو استخدم إلغاء الجلسة'}
            selected_set = set(selected_ids)

            # Quick pre-check before taking safety backup
            with closing(sqlite3.connect(self._path)) as check_db:
                pre_row = check_db.execute(
                    'SELECT status FROM count_sessions WHERE id=?', (session_id,)
                ).fetchone()
                if not pre_row:
                    return {'ok': False, 'error': 'جلسة الجرد غير موجودة'}
                if pre_row[0] != 'open':
                    return {'ok': False, 'error': 'لا يمكن اعتماد هذه الجلسة لأنها ليست مفتوحة (ربما تم اعتمادها مسبقاً)'}

            # Mandatory auto-backup BEFORE applying — abort if backup fails.
            try:
                safety = self._create_auto_backup(prefix='NIVO-pre-stocktake')
            except Exception as exc:
                return {
                    'ok': False,
                    'error': 'فشل أخذ النسخة الاحتياطية التلقائية قبل الاعتماد — لم يتم تغيير أي رصيد: ' + str(exc),
                }

            with closing(sqlite3.connect(self._path)) as db:
                try:
                    db.execute('BEGIN IMMEDIATE')
                    s_row = db.execute(
                        self._stocktake_select_session_sql() + ' WHERE id=?', (session_id,)
                    ).fetchone()
                    if not s_row or s_row[1] != 'open':
                        db.rollback()
                        return {'ok': False, 'error': 'الجلسة لم تعد مفتوحة — لا يمكن اعتمادها مرتين'}
                    rev, state = self._read(db)
                    if self._rev != rev:
                        db.rollback()
                        return {'ok': False, 'error': 'تغيرت البيانات في قاعدة البيانات — أعد تسجيل الدخول أو حدّث الشاشة'}

                    prod_by_id = {
                        p['id']: p
                        for p in state.get('products', [])
                        if isinstance(p, dict) and 'id' in p
                    }
                    line_rows = db.execute(
                        self._stocktake_select_lines_sql() + ' WHERE session_id=?', (session_id,)
                    ).fetchall()
                    now_iso = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
                    # Reject the entire stale selection before changing a single balance.
                    chosen = [line for line in line_rows if line[2] in selected_set]
                    versions = payload.get('countRevisions')
                    if any(line[12] for line in chosen):
                        db.rollback()
                        return {'ok': False, 'conflict': True,
                                'error': 'يوجد صنف محدد بانتظار إعادة العدّ. لم يتم اعتماد الجلسة'}
                    if (len(chosen) != len(selected_set) or any(line[9] is None for line in chosen)
                            or (versions is not None and (not isinstance(versions, dict) or any(
                                versions.get(str(line[2])) != self._count_revision(line) for line in chosen)))):
                        db.rollback()
                        return {'ok': False, 'conflict': True,
                                'error': 'تغيّرت العدّات المحددة. راجع الفروقات قبل الاعتماد مجدداً'}
                    actor = self._stocktake_actor()
                    applied_count = 0
                    unchanged_count = 0
                    skipped_count = 0
                    uncounted_count = 0
                    blocked = []
                    applied_value_c = 0
                    short_applied_c = 0
                    over_applied_c = 0

                    for r in line_rows:
                        line_id = r[0]
                        pid = r[2]
                        line_name = r[3]
                        unit = r[6] or 'piece'
                        cost_snap = float(r[8] or 0)
                        counted_m = r[9]
                        diff_m = r[11]
                        if counted_m is None or diff_m is None:
                            uncounted_count += 1
                            db.execute(
                                "UPDATE count_lines SET apply_status='uncounted' WHERE id=?",
                                (line_id,),
                            )
                            continue
                        if pid not in selected_set:
                            skipped_count += 1
                            db.execute(
                                "UPDATE count_lines SET apply_status='skipped' WHERE id=?",
                                (line_id,),
                            )
                            continue
                        prod = prod_by_id.get(pid)
                        if prod is None:
                            blocked.append({'productId': pid, 'name': line_name, 'reason': 'deleted'})
                            db.execute(
                                "UPDATE count_lines SET apply_status='blocked_deleted' WHERE id=?",
                                (line_id,),
                            )
                            continue
                        if prod.get('hidden'):
                            blocked.append({'productId': pid, 'name': prod.get('name', line_name), 'reason': 'hidden'})
                            db.execute(
                                "UPDATE count_lines SET apply_status='blocked_hidden' WHERE id=?",
                                (line_id,),
                            )
                            continue
                        if diff_m == 0:
                            unchanged_count += 1
                            db.execute(
                                "UPDATE count_lines SET apply_status='unchanged' WHERE id=?",
                                (line_id,),
                            )
                            continue
                        live_m = _qty_milli(prod.get('stock', 0))
                        new_m = live_m + diff_m
                        if new_m < 0:
                            blocked.append({
                                'productId': pid,
                                'name': prod.get('name', line_name),
                                'reason': 'negative',
                                'liveStock': self._milli_to_num(live_m, unit),
                                'diff': self._milli_to_num(diff_m, unit),
                                'projectedStock': self._milli_to_num(new_m, unit),
                            })
                            db.execute(
                                "UPDATE count_lines SET apply_status='blocked_negative' WHERE id=?",
                                (line_id,),
                            )
                            continue

                        old_stock = prod['stock']
                        if prod.get('unit') == 'weight':
                            new_stock = _round_qty(new_m / 1000)
                        elif new_m % 1000 == 0:
                            new_stock = int(new_m // 1000)
                        else:
                            new_stock = _round_qty(new_m / 1000)

                        # Update ONLY the stock value — never add new keys to product dict!
                        prod['stock'] = new_stock
                        state['moves'].insert(0, {
                            'date': now_iso,
                            'name': prod.get('name', line_name),
                            'from': old_stock,
                            'to': new_stock,
                            'reason': f'جرد — جلسة #{session_id}',
                        })
                        val_c = round(self._diff_value_dinar(diff_m, float(prod.get('cost', cost_snap) or 0)) * 100)
                        applied_value_c += val_c
                        if diff_m < 0:
                            short_applied_c += val_c
                        else:
                            over_applied_c += val_c
                        applied_count += 1
                        db.execute(
                            '''UPDATE count_lines SET
                                applied=1, applied_from_milli=?, applied_to_milli=?, apply_status='applied',
                                recount_requested=0
                            WHERE id=?''',
                            (live_m, new_m, line_id),
                        )

                    if applied_count == 0 and blocked:
                        db.rollback()
                        return {
                            'ok': False,
                            'error': 'تعذّر اعتماد الأصناف المحددة لأنها سالبة أو محذوفة أو مخفية — راجع قائمة المشاكل',
                            'blocked': blocked,
                        }

                    summary = {
                        'appliedCount': applied_count,
                        'unchangedCount': unchanged_count,
                        'skippedCount': skipped_count,
                        'uncountedCount': uncounted_count,
                        'blockedCount': len(blocked),
                        'blocked': blocked,
                        'shortValue': short_applied_c / 100,
                        'overValue': over_applied_c / 100,
                        'netDiffValue': applied_value_c / 100,
                        'backupFileName': safety.name,
                    }
                    db.execute(
                        '''UPDATE count_sessions SET
                            status='applied', applied_by=?, applied_at=?, note=CASE WHEN ?!='' THEN ? ELSE note END,
                            apply_summary=?
                        WHERE id=?''',
                        (actor, now_iso, note, note, json.dumps(summary, ensure_ascii=False), session_id),
                    )
                    self._write_state(db, state)
                    db.commit()
                    self._rev += 1
                    state['sales'] = self._load_hot_sales(db, state)
                    new_s_row = db.execute(
                        self._stocktake_select_session_sql() + ' WHERE id=?', (session_id,)
                    ).fetchone()
                    return {
                        'ok': True,
                        'state': state,
                        'session': self._stocktake_session_dict(new_s_row, include_unknown=True),
                        'summary': summary,
                        'backupFileName': safety.name,
                    }
                except Exception as exc:
                    try:
                        db.rollback()
                    except Exception:
                        pass
                    return {'ok': False, 'error': 'تعذّر اعتماد جلسة الجرد: ' + str(exc)}


def _open_versioned_store(path):
    """Back up committed SQLite data (including WAL) before any schema changes."""
    backup = None
    if path.exists() and path.stat().st_size:
        with closing(sqlite3.connect(path)) as source:
            has_meta = source.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'").fetchone()
            version = has_meta and source.execute("SELECT value FROM meta WHERE key='app_version'").fetchone()
            if version and tuple(map(int, version[0].split('.'))) > tuple(map(int, APP_VERSION.split('.'))):
                raise RuntimeError('قاعدة البيانات تخص إصداراً أحدث. شغّل الإصدار الأحدث من NIVO.')
            if not version or version[0] != APP_VERSION:
                folder = path.parent / 'Updates'
                folder.mkdir(exist_ok=True)
                backup = folder / f'NIVO-before-{APP_VERSION}-{time.time_ns()}.sqlite'
                with closing(sqlite3.connect(backup)) as dest:
                    source.backup(dest)
                    if dest.execute('PRAGMA integrity_check').fetchone() != ('ok',):
                        raise RuntimeError('تعذر التحقق من نسخة الأمان')
                    if not dest.execute('SELECT 1 FROM store WHERE id=1').fetchone():
                        raise RuntimeError('لم يتم العثور على بيانات المحل')
    app = StoreAPI(path)
    with closing(sqlite3.connect(path)) as db, db:
        if backup:
            app._read(db)
        if db.execute("SELECT value FROM meta WHERE key='app_version'").fetchone() != (APP_VERSION,):
            db.execute("INSERT OR REPLACE INTO meta VALUES('app_version', ?)", (APP_VERSION,))
        if backup:
            db.execute("INSERT OR REPLACE INTO meta VALUES('update_backup', ?)", (str(backup),))
    return app


if __name__ == '__main__':
    import ctypes
    import msvcrt
    import webview
    base_dir = Path(os.environ.get('LOCALAPPDATA', Path.home()))
    folder = base_dir / 'NIVO'
    legacy_folder = base_dir / 'ZadPOS'
    folder.mkdir(parents=True, exist_ok=True)
    db_path = folder / 'store.sqlite'
    legacy_db = legacy_folder / 'store.sqlite'
    try:
        instance = (folder / 'running.lock').open('a+b')
        msvcrt.locking(instance.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        ctypes.windll.user32.MessageBoxW(None, 'أغلق النسخة المفتوحة وتحقق من صلاحية مجلد المحل.', 'NIVO', 16)
        raise SystemExit(1)
    try:
        if not db_path.exists() and legacy_db.exists():
            staged = folder / f'legacy-{time.time_ns()}.sqlite'
            with closing(sqlite3.connect(legacy_db)) as src, closing(sqlite3.connect(staged)) as dest:
                src.backup(dest)
            staged.rename(db_path)
        app = _open_versioned_store(db_path)
    except Exception as exc:
        ctypes.windll.user32.MessageBoxW(None, 'تعذر فتح بيانات المحل أو تحديثها. ' + str(exc), 'NIVO', 16)
        raise SystemExit(1)
    markup = (Path(__file__).parent / 'dist' / 'index.html').read_text(encoding='utf8')
    markup = markup.replace('<head>', '<head><script>window.__NIVO_DESKTOP__=true</script>', 1)
    win = webview.create_window('NIVO | منظومة المبيعات والمخزون', html=markup, js_api=app, width=1440, height=900, min_size=(1000, 700), maximized=True)
    app.set_window(win)
    # Keep the WAL open between receipts. This connection never holds a transaction.
    # Each sale still commits on its own connection with normal SQLite durability.
    with closing(sqlite3.connect(db_path)) as session:
        session.execute('SELECT revision FROM store WHERE id=1').fetchall()
        webview.start(gui='edgechromium', private_mode=False, storage_path=str(folder / 'WebView'))
