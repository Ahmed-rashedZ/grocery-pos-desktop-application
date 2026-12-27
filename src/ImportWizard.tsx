import { useMemo, useRef, useState } from "react";
import { Upload, CheckCircle2, AlertTriangle, ArrowLeftRight } from "lucide-react";
import { Store, STORE_STORAGE_KEY, api, demo, desktop } from "./data";
import { migrateStore } from "./utils/inventory";
import {
  ImportEntity,
  applyImportInStore,
  autoDetectMapping,
  duplicateMapping,
  parseCsvText,
  validateImportRows,
} from "./utils/importData";

type Props = {
  db: Store;
  onUpdateStore: (next: Store) => void;
  notify: (t: string) => void;
};

const PRODUCT_FIELDS = [
  { key: "name", label: "اسم الصنف (مطلوب)" },
  { key: "code", label: "الباركود / الكود" },
  { key: "price", label: "سعر البيع (مطلوب)" },
  { key: "cost", label: "سعر الشراء / التكلفة" },
  { key: "stock", label: "الرصيد المتوفر" },
  { key: "boxSize", label: "قطع / صندوق" },
  { key: "unit", label: "وحدة القياس (قطعة/كجم)" },
  { key: "expiryDate", label: "تاريخ الصلاحية (YYYY-MM-DD)" },
];

const CUSTOMER_FIELDS = [
  { key: "name", label: "اسم الزبون (مطلوب)" },
  { key: "phone", label: "رقم الهاتف" },
  { key: "note", label: "ملاحظات / عنوان" },
];

export default function ImportWizard({ db, onUpdateStore, notify }: Props) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [entity, setEntity] = useState<ImportEntity>("products");
  const [fileName, setFileName] = useState("");
  const [filePath, setFilePath] = useState("");
  const [sqliteTables, setSqliteTables] = useState<string[]>([]);
  const [selectedTable, setSelectedTable] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [duplicateMode, setDuplicateMode] = useState<"skip" | "update">("skip");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const fields = entity === "products" ? PRODUCT_FIELDS : CUSTOMER_FIELDS;

  const validated = useMemo(
    () =>
      validateImportRows(
        rows,
        mapping,
        entity,
        db.products,
        db.customers ?? [],
      ),
    [rows, mapping, entity, db.products, db.customers],
  );

  function loadParsed(res: {
    fileName: string;
    filePath?: string;
    headers: string[];
    rows: Record<string, string>[];
    tables?: string[];
    selectedTable?: string;
  }) {
    setFileName(res.fileName);
    setFilePath(res.filePath || "");
    setHeaders(res.headers);
    setRows(res.rows);
    setSqliteTables(res.tables || []);
    setSelectedTable(res.selectedTable || "");
    setMapping(autoDetectMapping(res.headers, entity));
    setStatus(null);
    setStep(2);
  }

  async function pickDesktopFile() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await api().pick_import_file();
      if (res?.cancelled) return;
      if (!res?.ok) {
        return setStatus({ ok: false, text: res?.error || "تعذّر قراءة الملف" });
      }
      loadParsed(res);
    } catch (err) {
      console.error("pick_import_file failed:", err);
      setStatus({ ok: false, text: "حدث خطأ أثناء فتح الملف" });
    } finally {
      setBusy(false);
    }
  }

  async function switchSqliteTable(tbl: string) {
    if (!desktop || !filePath) return;
    setBusy(true);
    try {
      const res = await api().parse_import_file(filePath, tbl);
      if (!res?.ok) {
        return setStatus({ ok: false, text: res?.error || "تعذّر قراءة الجدول" });
      }
      loadParsed(res);
    } finally {
      setBusy(false);
    }
  }

  function handleDemoFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseCsvText(String(reader.result));
        if (!parsed.headers.length || !parsed.rows.length) {
          return setStatus({ ok: false, text: "الملف فارغ أو غير صالح" });
        }
        loadParsed({ fileName: file.name, ...parsed });
      } catch (err) {
        console.error("parseCsvText failed:", err);
        setStatus({ ok: false, text: "تعذّر قراءة ملف CSV" });
      }
    };
    reader.readAsText(file, "utf-8");
  }

  async function runImport() {
    const items =
      entity === "products" ? validated.validProducts : validated.validCustomers;
    if (!items.length) {
      return setStatus({ ok: false, text: "لا توجد صفوف صالحة للاستيراد" });
    }
    setBusy(true);
    setStatus(null);
    try {
      if (desktop) {
        const res = await api().commit_import({
          entity,
          duplicateMode,
          items,
        });
        if (!res?.ok) {
          return setStatus({ ok: false, text: res?.error || "فشل الاستيراد" });
        }
        onUpdateStore(migrateStore(res.state, demo));
        const okTxt = `تم الاستيراد بنجاح: إضافة ${res.added} • تحديث ${res.updated} • تخطي ${res.skipped} (نسخة أمان: ${res.safetyFileName})`;
        setStatus({ ok: true, text: okTxt });
        notify("تم استيراد البيانات وحفظ نسخة أمان تلقائية");
      } else {
        const res = applyImportInStore(db, validated, entity, duplicateMode);
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
        setStatus({
          ok: true,
          text: `تم الاستيراد (وضع تجريبي): إضافة ${res.added} • تحديث ${res.updated} • تخطي ${res.skipped}`,
        });
        notify("تم استيراد البيانات بنجاح");
      }
      setStep(1);
      setRows([]);
      setHeaders([]);
      setFileName("");
    } catch (err) {
      console.error("commit_import failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      setStatus({ ok: false, text: `فشل الاستيراد: ${detail}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="import-wizard">
      <div className="import-steps">
        <span className={step === 1 ? "is-active" : step > 1 ? "is-done" : ""}>
          1. اختيار الملف
        </span>
        <span className={step === 2 ? "is-active" : step > 2 ? "is-done" : ""}>
          2. مطابقة الأعمدة
        </span>
        <span className={step === 3 ? "is-active" : ""}>
          3. التحقق والاستيراد
        </span>
      </div>

      {status && (
        <div className={"status-banner " + (status.ok ? "is-ok" : "is-error")}>
          {status.text}
        </div>
      )}

      {step === 1 && (
        <div className="import-pane">
          <div className="seg-group">
            <button
              type="button"
              className={entity === "products" ? "is-active" : ""}
              onClick={() => setEntity("products")}
            >
              استيراد أصناف ومخزون
            </button>
            <button
              type="button"
              className={entity === "customers" ? "is-active" : ""}
              onClick={() => setEntity("customers")}
            >
              استيراد عملاء / زبائن
            </button>
          </div>
          <small>
            يدعم ملفات Excel (<code>.xlsx</code>)، <code>.csv</code>، وقاعدة
            بيانات SQLite (<code>.sqlite/.db</code>). يؤخذ تلقائياً ملف نسخة
            احتياطية قبل الاستيراد.
          </small>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              desktop ? pickDesktopFile() : fileRef.current?.click()
            }
          >
            <Upload size={17} />
            اختيار ملف للاستيراد
          </button>
          {!desktop && (
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleDemoFile(f);
                e.target.value = "";
              }}
            />
          )}
        </div>
      )}

      {step === 2 && (
        <div className="import-pane">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <strong>
              <ArrowLeftRight size={15} /> {fileName} ({rows.length} صف)
            </strong>
            {sqliteTables.length > 1 && (
              <select
                value={selectedTable}
                onChange={(e) => switchSqliteTable(e.target.value)}
              >
                {sqliteTables.map((t) => (
                  <option key={t} value={t}>
                    الجدول: {t}
                  </option>
                ))}
              </select>
            )}
          </div>
          {duplicateMapping(mapping) && <p className="red">اختر عموداً مختلفاً لكل حقل. لا يمكن استخدام نفس العمود مرتين.</p>}
          <div className="mapping-grid">
            {fields.map((f) => (
              <label key={f.key}>
                <span>{f.label}</span>
                <select
                  value={mapping[f.key] || ""}
                  onChange={(e) =>
                    setMapping({ ...mapping, [f.key]: e.target.value })
                  }
                >
                  <option value="">— تجاهل —</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="import-preview-scroll">
            <table className="debt-pay-table">
              <thead>
                <tr>
                  {headers.slice(0, 6).map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 4).map((r, i) => (
                  <tr key={i}>
                    {headers.slice(0, 6).map((h) => (
                      <td key={h}>{r[h] || "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="secondary" onClick={() => setStep(1)}>
              رجوع
            </button>
            <button type="button" className="primary" disabled={duplicateMapping(mapping) || !mapping.name || (entity === "products" && !mapping.price)} onClick={() => setStep(3)}>
              التالي: التحقق من الأخطاء
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="import-pane">
          <div className="detail-grid">
            <div className="detail-card">
              <small>صفوف صالحة للاستيراد</small>
              <b className="green">
                {entity === "products"
                  ? validated.validProducts.length
                  : validated.validCustomers.length}
              </b>
            </div>
            <div className="detail-card">
              <small>صفوف بها أخطاء (ستُتخطى)</small>
              <b className={validated.errors.length ? "red" : ""}>
                {validated.errors.length}
              </b>
            </div>
          </div>
          {entity === "products" && validated.validProducts.length > 0 && (
            <div className="import-preview-scroll">
              <small>راجع القيم بعد قراءة الأرقام. تظهر هنا أول خمسة أصناف صالحة.</small>
              <table className="debt-pay-table">
                <thead><tr><th>الصنف</th><th>الباركود</th><th>التكلفة</th><th>سعر البيع</th><th>الرصيد</th></tr></thead>
                <tbody>{validated.validProducts.slice(0, 5).map(p => (
                  <tr key={p.id}><td>{p.name}</td><td>{p.code}</td><td>{p.cost}</td><td>{p.price}</td>
                    <td>{p.stock} {p.unit === "weight" ? "كجم" : "قطعة"}</td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {validated.duplicatesCount > 0 && (
            <label>
              وجدنا {validated.duplicatesCount} سجل مكرر — طريقة التعامل:
              <select
                value={duplicateMode}
                onChange={(e) =>
                  setDuplicateMode(e.target.value as "skip" | "update")
                }
              >
                <option value="skip">تخطي السجلات المكررة (الإبقاء على الحالي)</option>
                <option value="update">تحديث بيانات السجلات المكررة</option>
              </select>
            </label>
          )}
          {validated.errors.length > 0 && (
            <div className="status-banner is-error">
              <AlertTriangle size={15} /> أمثلة على الصفوف المرفوضة:{" "}
              {validated.errors
                .slice(0, 4)
                .map((e) => `صف ${e.rowIndex}: ${e.reason}`)
                .join(" • ")}
            </div>
          )}
          <small>
            سيتم أخذ نسخة احتياطية تلقائية قبل الاستيراد وتنفيذ العملية داخل
            معاملة قاعدة بيانات واحدة (Transaction).
          </small>
          <div className="flex items-center gap-2">
            <button type="button" className="secondary" onClick={() => setStep(2)}>
              رجوع للمطابقة
            </button>
            <button
              type="button"
              className="primary"
              disabled={
                busy ||
                (entity === "products"
                  ? validated.validProducts.length === 0
                  : validated.validCustomers.length === 0)
              }
              onClick={runImport}
            >
              <CheckCircle2 size={17} />
              {busy ? "جاري الاستيراد..." : "تأكيد الاستيراد الآمن"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
