import Labels, { GenerateCode } from "./Labels";
import type { LabelSource } from "./utils/labels";
import { Barcode } from "lucide-react";
import { LayoutSettings } from "./Touch";
import { useReader } from "./scanner";
import DeviceSettings from "./DeviceSettings";
import { useEffect, useRef, useState } from "react";
import {
  Store,
  STORE_STORAGE_KEY,
  Product,
  Sale,
  Shift,
  Expense,
  Category,
  money,
  getStoreCategories,
  getCategoryName,
  nextCategoryId,
  dateText,
  invoice,
  desktop,
  api,
  round,
} from "./data";
import { Photo, getDemoPins, setDemoPins } from "./App";
import {
  Plus,
  X,
  Pencil,
  Trash2,
  Search,
  Star,
  AlertTriangle,
  CalendarClock,
  SlidersHorizontal,
  Box,
  PackageX,
  Download,
  Upload,
  ShieldCheck,
  Wallet,
  Eye,
  Tag,
  Check,
  ScanBarcode,
  Scale,
  Users,
  ChevronDown,
  FileSpreadsheet,
  RotateCcw,
  ClipboardList,
} from "lucide-react";
import {
  applyBoxPricingChange,
  formatPriceInput,
  inferManualPiecePriceFlag,
} from "./utils/boxPricing";
import ReportsPanel from "./ReportsPanel";
import { TouchKeyboardButton } from "./TouchKeyboard";
import CashiersSettings from "./CashiersSettings";
import ImportWizard from "./ImportWizard";
import StocktakePanel from "./StocktakePanel";
import PaginationBar from "./PaginationBar";
import ExportMenu from "./ExportMenu";
import {
  buildExportFileName,
  exportRowsFile,
  exportSalesFile,
  formatExpensesExport,
  formatInventoryExport,
  formatMovesExport,
  formatProductsExport,
  type ExportFormat,
} from "./utils/exportData";
import {
  calcMargin,
  cleanNonNegativeInt,
  cleanNonNegativeMoney,
  cleanNonNegativeQty,
  cleanPositiveInt,
  combineStock,
  countStoreAlerts,
  getEffectiveBoxCost,
  getEffectiveBoxPrice,
  getEffectiveExpiryAlertDays,
  getEffectiveMinStock,
  getExpiryAlert,
  getProductMargins,
  getStockAlert,
  getStoreThresholds,
  round2,
  splitStock,
  type MarginInfo,
} from "./utils/inventory";
import {
  formatQty,
  getScaleConfig,
  isWeighted,
  milliToQty,
  parseScaleBarcode,
  qtyToMilli,
  roundQty,
} from "./utils/weight";
import { formatPaymentLabel, postRefund, refundTender } from "./utils/sales";
import {
  EXPENSE_CATEGORIES,
  calcNetProfitSummary,
  filterExpenses,
  getPeriodRange,
  sumExpenses,
  todayISO,
} from "./utils/expenses";

type Props = {
  recordWaste: (p: Product, qty: number, reason: string) => Promise<boolean>;
  db: Store;
  page: number;
  title: string;
  admin: boolean;
  user: string;
  save: (s: Store) => Promise<boolean>;
  onRestore: (s: Store) => void;
  onUpdateStore?: (s: Store) => void;
  onAdminNameChange?: (name: string) => void;
  notify: (s: string) => void;
  openReceipt: (s: Sale) => void;
  onRequestCloseShift?: (sh: Shift) => void;
};

type BackupPreview = {
  fileName: string;
  path?: string;
  name: string;
  productsCount: number;
  salesCount: number;
  expensesCount: number;
  demoStore?: Store;
};

type ExpenseDraft = {
  id: number;
  title: string;
  amount: string;
  category: string;
  date: string;
  note: string;
};

type Draft = {
  name: string;
  code: string;
  cat: number;
  pic: string;
  quick: boolean;
  unit: "piece" | "weight";
  useBox: boolean;
  boxSize: string;
  boxes: string;
  loose: string;
  stock: string;
  cost: string;
  price: string;
  boxCost: string;
  boxPrice: string;
  isPieceSalePriceManuallyEdited: boolean;
  expiryDate: string;
  minStock: string;
  expiryAlertDays: string;
  reason: string;
};

const day = (s: string) => new Date(s).toLocaleDateString("sv-SE");
const empty: Product = {
  id: 0,
  code: "",
  name: "",
  price: 0,
  cost: 0,
  cat: 1,
  pic: "",
  stock: 0,
  unit: "piece",
};
const emptyWeight: Product = {
  ...empty,
  unit: "weight",
};

function makeDraft(p: Product): Draft {
  const weighted = isWeighted(p);
  const b = splitStock(p.stock, weighted ? undefined : p.boxSize);
  const hasBox = !weighted && Boolean(p.boxSize && p.boxSize >= 1);
  return {
    name: p.name,
    code: String(p.code ?? ""),
    cat: p.cat,
    pic: p.pic,
    quick: Boolean(p.quick),
    unit: weighted ? "weight" : "piece",
    useBox: hasBox,
    boxSize: hasBox && p.boxSize ? String(p.boxSize) : "",
    boxes: hasBox && b.boxSize > 1 ? String(b.boxes) : "0",
    loose: weighted ? String(roundQty(p.stock)) : String(hasBox && b.boxSize > 1 ? b.loose : b.total),
    stock: weighted ? String(roundQty(p.stock)) : String(b.total),
    cost: p.id || p.cost ? String(p.cost) : "",
    price: p.id || p.price ? String(p.price) : "",
    boxCost: hasBox && p.boxCost !== undefined ? String(p.boxCost) : "",
    boxPrice: hasBox && p.boxPrice !== undefined ? String(p.boxPrice) : "",
    isPieceSalePriceManuallyEdited:
      hasBox && p.boxSize && p.boxPrice
        ? inferManualPiecePriceFlag(p.boxPrice, p.boxSize, p.price)
        : false,
    expiryDate: p.expiryDate ?? "",
    minStock: p.minStock !== undefined ? String(p.minStock) : "",
    expiryAlertDays:
      p.expiryAlertDays !== undefined ? String(p.expiryAlertDays) : "",
    reason: "توريد",
  };
}

function MarginBadge({ margin }: { margin: MarginInfo }) {
  return (
    <span
      className={
        "margin-chip " +
        (margin.isLoss ? "is-loss" : margin.profit > 0 ? "is-gain" : "is-flat")
      }
      title="هامش الربح = (البيع − الشراء) ÷ البيع × 100"
    >
      {margin.isLoss ? "خسارة " : ""}
      {margin.percent.toFixed(1)}%
    </span>
  );
}

function MarginCard({
  label,
  margin,
  derivedNote,
}: {
  label: string;
  margin: MarginInfo;
  derivedNote?: string;
}) {
  return (
    <div
      className={
        "margin-box " +
        (margin.isLoss ? "is-loss" : margin.profit > 0 ? "is-gain" : "is-flat")
      }
    >
      <div className="margin-box-head">
        <strong>{label}</strong>
        {derivedNote && <small>{derivedNote}</small>}
      </div>
      <div className="margin-box-stats">
        <div>
          <span>الربح</span>
          <b>
            {margin.profit > 0 ? "+" : ""}
            {money(margin.profit)}
          </b>
        </div>
        <div>
          <span>هامش الربح</span>
          <b>{margin.percent.toFixed(1)}%</b>
        </div>
        <div>
          <span>الزيادة ع/ التكلفة</span>
          <b>
            {margin.markupPercent !== null
              ? `${margin.markupPercent.toFixed(1)}%`
              : "—"}
          </b>
        </div>
      </div>
    </div>
  );
}

export default function Manager({
  db,
  page,
  title,
  save,
  recordWaste,
  onRestore,
  onUpdateStore,
  onAdminNameChange,
  notify,
  admin,
  user,
  openReceipt,
  onRequestCloseShift,
}: Props) {
  const [labels, showLabels] = useState<LabelSource | null>(null);
  const [edit, set] = useState<Product | null>(null),
    [detailProduct, setDetailProduct] = useState<Product | null>(null),
    [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1),
    [draft, setDraft] = useState<Draft>(() => makeDraft(empty)),
    [q, search] = useState(""),
    [mode, choose] = useState("الكل"),
    [from, start] = useState(""),
    [to, end] = useState(""),
    [confirm, ask] = useState<Sale | Product | Expense | null>(null),
    [bulkOpen, setBulkOpen] = useState(false),
    [expenseCat, setExpenseCat] = useState("الكل"),
    [expenseEdit, setExpenseEdit] = useState<ExpenseDraft | null>(null),
    [backupStatus, setBackupStatus] = useState<{
      ok: boolean;
      text: string;
    } | null>(null),
    [restorePreview, setRestorePreview] = useState<BackupPreview | null>(null),
    [catModalOpen, setCatModalOpen] = useState(false),
    [inlineCatOpen, setInlineCatOpen] = useState(false),
    [newCatName, setNewCatName] = useState(""),
    [editingCatId, setEditingCatId] = useState<number | null>(null),
    [editingCatName, setEditingCatName] = useState(""),
    [scanFlash, setScanFlash] = useState(false),
    [scaleDraft, setScaleDraft] = useState(() => getScaleConfig(db)),
    [sampleScaleCode, setSampleScaleCode] = useState("2010018002509"),
    [archiveSales, setArchiveSales] = useState<{ items: Sale[]; total: number; summary?: { salesCount: number; revenue: number; cashTotal: number; cardTotal: number; creditSalesTotal: number; creditOutstandingTotal: number; returnedTotal: number } } | null>(null),
    [archiveLoading, setArchiveLoading] = useState(false),
    [currentPage, setCurrentPage] = useState(1),
    [pageSize, setPageSize] = useState(20),
    [salesRefreshKey, setSalesRefreshKey] = useState(0),
    [working, setWorking] = useState(false);
  const demoRestoreInput = useRef<HTMLInputElement>(null);
  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const scanTimeout = useRef(0);
  useEffect(() => () => clearTimeout(scanTimeout.current), []);

  const [version, setVersion] = useState<{version: string; backup: string}>();
  useEffect(() => {
    if (desktop && page === 5) api().update_info().then(setVersion);
  }, [page]);
  const inventory = page === 3,
    report = page === 4,
    expensesPage = page === 6,
    allExpenses = db.expenses ?? [],
    storeCategories = getStoreCategories(db),
    thresholds = getStoreThresholds(db),
    allActiveProducts = db.products.filter((p) => !p.hidden),
    alerts = countStoreAlerts(allActiveProducts, db);

  useReader("page", page === 2 || (inventory && mode !== "جلسة الجرد"), code => {
    const found = allActiveProducts.some(p => p.code === code);
    search(code);
    choose("الكل");
    setCurrentPage(1);
    if (!found) notify("الباركود غير مسجل");
    return found;
  });
  useReader("page", page === 5, code => {
    if (!document.activeElement?.hasAttribute("data-scale-test")) {
      notify("افتح اختبار السكانر أولاً");
      return false;
    }
    setSampleScaleCode(code);
    return !!parseScaleBarcode(code, scaleDraft);
  });
  useReader("product", !!edit && !inventory && !working, code => {
    const dup = allActiveProducts.find(p => p.code === code && p.id !== edit?.id);
    if (dup) {
      notify("الباركود مسجل مسبقاً للصنف " + dup.name);
      return false;
    }
    setDraft(prev => ({...prev, code}));
    setScanFlash(true);
    clearTimeout(scanTimeout.current);
    scanTimeout.current = window.setTimeout(() => setScanFlash(false), 2300);
    notify("تم التقاط الباركود " + code);
    return true;
  });

  async function addCategory() {
    const clean = newCatName.trim();
    if (!clean) return notify("أدخل اسم التصنيف");
    if (storeCategories.some((c) => c.name === clean)) {
      return notify("هذا التصنيف موجود بالفعل");
    }
    const newCat: Category = { id: nextCategoryId(storeCategories), name: clean };
    const nextCats = [...storeCategories, newCat];
    if (await save({ ...db, categories: nextCats })) {
      setNewCatName("");
      if (edit) updateDraft({ cat: newCat.id });
      notify(`تمت إضافة التصنيف: ${clean}`);
    }
  }

  async function renameCategory(id: number) {
    const clean = editingCatName.trim();
    if (!clean) return notify("أدخل اسم التصنيف");
    if (storeCategories.some((c) => c.name === clean && c.id !== id)) {
      return notify("يوجد تصنيف آخر بنفس الاسم");
    }
    const nextCats = storeCategories.map((c) =>
      c.id === id ? { ...c, name: clean } : c,
    );
    if (await save({ ...db, categories: nextCats })) {
      setEditingCatId(null);
      setEditingCatName("");
      notify("تم تعديل اسم التصنيف");
    }
  }

  async function deleteCategory(catItem: Category) {
    const nextCats = storeCategories.filter((c) => c.id !== catItem.id);
    const affectedCount = db.products.filter(
      (p) => !p.hidden && p.cat === catItem.id,
    ).length;
    const nextProducts =
      affectedCount > 0
        ? db.products.map((p) =>
          p.cat === catItem.id ? { ...p, cat: 0 } : p,
        )
        : db.products;
    if (await save({ ...db, categories: nextCats, products: nextProducts })) {
      if (edit && draft.cat === catItem.id) {
        updateDraft({ cat: nextCats[0]?.id ?? 0 });
      }
      if (editingCatId === catItem.id) {
        setEditingCatId(null);
        setEditingCatName("");
      }
      notify(
        affectedCount > 0
          ? `تم حذف "${catItem.name}" وتحويل ${affectedCount} صنف إلى "بدون تصنيف"`
          : `تم حذف التصنيف "${catItem.name}"`,
      );
    }
  }

  function renderCategoryManager() {
    return (
      <div className="cat-manager-box">
        <div className="cat-add-row">
          <input
            type="text"
            placeholder="اسم التصنيف الجديد..."
            value={newCatName}
            onChange={(e) => setNewCatName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addCategory();
              }
            }}
          />
          <button type="button" className="primary" onClick={addCategory}>
            <Plus size={16} />
            إضافة
          </button>
        </div>
        <div className="cat-list">
          {storeCategories.length === 0 ? (
            <small className="cat-empty">
              لا توجد تصنيفات مخصصة بعد. أضف تصنيفاً أعلاه.
            </small>
          ) : (
            storeCategories.map((c) => {
              const count = db.products.filter(
                (p) => !p.hidden && p.cat === c.id,
              ).length;
              const isEditing = editingCatId === c.id;
              return (
                <div className="cat-item" key={c.id}>
                  {isEditing ? (
                    <>
                      <input
                        autoFocus
                        type="text"
                        value={editingCatName}
                        onChange={(e) => setEditingCatName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            renameCategory(c.id);
                          } else if (e.key === "Escape") {
                            setEditingCatId(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="mini-icon-btn green"
                        title="حفظ"
                        onClick={() => renameCategory(c.id)}
                      >
                        <Check size={16} />
                      </button>
                      <button
                        type="button"
                        className="mini-icon-btn"
                        title="إلغاء"
                        onClick={() => setEditingCatId(null)}
                      >
                        <X size={16} />
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="cat-item-name">
                        <strong>{c.name}</strong>
                        <small>{count} صنف</small>
                      </span>
                      <button
                        type="button"
                        className="mini-icon-btn green"
                        title="تعديل الاسم"
                        onClick={() => {
                          setEditingCatId(c.id);
                          setEditingCatName(c.name);
                        }}
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        className="mini-icon-btn red"
                        title={
                          count > 0
                            ? `حذف (سيتم نقل ${count} صنف إلى بدون تصنيف)`
                            : "حذف التصنيف"
                        }
                        onClick={() => deleteCategory(c)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    );
  }

  const term = q.trim();
  const products = allActiveProducts.filter((p) => {
    const matchesSearch =
      !term || p.name.includes(term) || (p.code && p.code.includes(term));
    if (!matchesSearch) return false;
    if (inventory && mode === "مخزون منخفض") {
      return getStockAlert(p, db).level !== "ok";
    }
    if (inventory && mode === "الصلاحية") {
      const ex = getExpiryAlert(p, db).level;
      return ex === "soon" || ex === "expired";
    }
    if (inventory && mode === "منتهي الصلاحية") {
      return getExpiryAlert(p, db).level === "expired";
    }
    return true;
  });

  // Reset pagination to page 1 whenever search/filters/pageSize change
  useEffect(() => {
    setCurrentPage(1);
  }, [q, from, to, mode, expenseCat, pageSize]);

  useEffect(() => {
    if (page !== 1 || !desktop) {
      setArchiveSales(null);
      return;
    }
    let alive = true;
    setArchiveLoading(true);
    const id = window.setTimeout(async () => {
      try {
        const res = await api().query_sales({
          from,
          to,
          query: q.trim(),
          limit: pageSize,
          offset: (currentPage - 1) * pageSize,
          includeSummary: true,
        });
        if (alive && res?.ok && Array.isArray(res.items)) {
          const totalCount = Number(res.total) || 0;
          const maxPage = Math.max(1, Math.ceil(totalCount / pageSize));
          if (currentPage > maxPage) {
            setCurrentPage(maxPage);
            return;
          }
          setArchiveSales({
            items: res.items,
            total: totalCount,
            summary: res.summary,
          });
        }
      } catch (err) {
        console.error("query_sales failed:", err);
      } finally {
        if (alive) setArchiveLoading(false);
      }
    }, 120);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [page, from, to, q, pageSize, currentPage, db.totalSalesCount, db.sales.length, salesRefreshKey]);

  const localSales = db.sales.filter((s) => {
    if (from && day(s.date) < from) return false;
    if (to && day(s.date) > to) return false;
    if (report && s.voided) return false;
    const rawQ = q.trim();
    if (!rawQ) return true;
    const cleanQ = rawQ.replace(/^#/, "");
    if (/^\d+$/.test(cleanQ)) {
      return s.id === Number(cleanQ) || invoice(s.id).includes(rawQ);
    }
    return invoice(s.id).includes(rawQ) || (s.cashierName || s.user || "").includes(rawQ) || (s.customerName || "").includes(rawQ);
  }),
    localSalesSummary = (() => {
      let count = 0;
      let revenue = 0;
      let cashTotal = 0;
      let cardTotal = 0;
      let creditSalesTotal = 0;
      let creditOutstandingTotal = 0;
      let returnedTotal = 0;
      for (const s of localSales) {
        returnedTotal += Number(s.returnedTotal || 0);
        if (s.voided) continue;
        count++;
        const tot = Number(s.total || 0);
        revenue += tot;
        if (typeof s.cashPaid === "number" || typeof s.cardPaid === "number") {
          cashTotal += Math.max(0, Number(s.cashPaid || 0));
          cardTotal += Math.max(0, Number(s.cardPaid || 0));
        } else if (s.method === "بطاقة") {
          cardTotal += Math.max(0, tot);
        } else if (s.method !== "آجل") {
          cashTotal += Math.max(0, tot);
        }
        if (s.method === "آجل") {
          creditSalesTotal += tot;
          creditOutstandingTotal += Math.max(0, tot - Number(s.creditPaid || 0));
        }
      }
      return {
        salesCount: count,
        revenue: round(revenue),
        cashTotal: round(cashTotal),
        cardTotal: round(cardTotal),
        creditSalesTotal: round(creditSalesTotal),
        creditOutstandingTotal: round(creditOutstandingTotal),
        returnedTotal: round(returnedTotal),
      };
    })(),
    salesTotalCount =
      page === 1 && desktop && archiveSales ? archiveSales.total : localSales.length,
    salesSummaryData =
      page === 1 && desktop && archiveSales?.summary
        ? archiveSales.summary
        : localSalesSummary,
    sales =
      page === 1 && desktop && archiveSales
        ? archiveSales.items
        : localSales.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    filteredMoves = db.moves.filter((m) => {
      const mTerm = q.trim();
      if (!mTerm) return true;
      return m.name.includes(mTerm) || (m.reason || "").includes(mTerm);
    }),
    filteredExpenses = filterExpenses(allExpenses, {
      from,
      to,
      category: expenseCat,
      query: q,
    }),
    filteredExpensesTotal = sumExpenses(filteredExpenses),
    pagedProducts = products.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    pagedMoves = filteredMoves.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    pagedExpenses = filteredExpenses.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    todayRange = getPeriodRange("today"),
    monthRange = getPeriodRange("month"),
    todaySummary = calcNetProfitSummary(db.sales, allExpenses, todayRange, db.debtPayments ?? [], db.waste),
    monthSummary = calcNetProfitSummary(db.sales, allExpenses, monthRange, db.debtPayments ?? [], db.waste),
    reportSummary = calcNetProfitSummary(db.sales, allExpenses, { from, to }, db.debtPayments ?? [], db.waste),
    returnedSum = round(
      localSales.reduce((a, s) => a + (s.returnedTotal || 0), 0),
    );

  // Clamp page index after deletions/updates so user never stays on an empty page
  const activeTableTotal = expensesPage
    ? filteredExpenses.length
    : page === 1
      ? salesTotalCount
      : mode === "سجل الحركات"
        ? filteredMoves.length
        : products.length;

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(activeTableTotal / pageSize));
    if (currentPage > maxPage) setCurrentPage(maxPage);
  }, [activeTableTotal, pageSize, currentPage]);

  async function handleExportCurrentTable(fmt: ExportFormat) {
    if (page === 1) {
      await exportSalesFile({
        format: fmt,
        fileName: buildExportFileName("المبيعات", {
          from,
          to,
          filterLabel: q.trim() ? `بحث-${q.trim()}` : !from && !to ? "كل-الفترات" : undefined,
          ext: fmt,
        }),
        from,
        to,
        query: q.trim(),
        localRows: localSales,
        notify,
      });
      return;
    }
    if (expensesPage) {
      const payload = formatExpensesExport(filteredExpenses);
      await exportRowsFile({
        format: fmt,
        fileName: buildExportFileName("المصروفات", {
          from,
          to,
          filterLabel: expenseCat !== "الكل" ? expenseCat : undefined,
          ext: fmt,
        }),
        ...payload,
        notify,
      });
      return;
    }
    if (inventory && mode === "سجل الحركات") {
      const payload = formatMovesExport(filteredMoves);
      await exportRowsFile({
        format: fmt,
        fileName: buildExportFileName("سجل-الحركات", { ext: fmt }),
        ...payload,
        notify,
      });
      return;
    }
    if (inventory) {
      const payload = formatInventoryExport(products, db);
      await exportRowsFile({
        format: fmt,
        fileName: buildExportFileName("المخزون", {
          filterLabel: mode !== "الكل" ? mode : undefined,
          ext: fmt,
        }),
        ...payload,
        notify,
      });
      return;
    }
    const payload = formatProductsExport(products, db);
    await exportRowsFile({
      format: fmt,
      fileName: buildExportFileName("المنتجات", { ext: fmt }),
      ...payload,
      notify,
    });
  }

  function openNewExpense() {
    setExpenseEdit({
      id: 0,
      title: "",
      amount: "",
      category: EXPENSE_CATEGORIES[0],
      date: todayISO(),
      note: "",
    });
  }

  function openEditExpense(exp: Expense) {
    setExpenseEdit({
      id: exp.id,
      title: exp.title,
      amount: String(exp.amount),
      category: exp.category,
      date: exp.date,
      note: exp.note ?? "",
    });
  }

  async function submitExpense() {
    if (!expenseEdit) return;
    const cleanTitle = expenseEdit.title.trim();
    const amountVal = round2(Number(expenseEdit.amount));
    if (!cleanTitle) return notify("أدخل عنوان / بيان المصروف");
    if (!Number.isFinite(amountVal) || amountVal <= 0)
      return notify("أدخل مبلغ مصروف صحيح أكبر من صفر");
    if (!expenseEdit.date) return notify("حدد تاريخ المصروف");

    const previous = allExpenses.find(e => e.id === expenseEdit.id);
    const shift = db.shifts?.find(sh => sh.status === "open" && admin && sh.user === "أدمن");
    const record: Expense = {
      ...(previous ?? {user, createdAt:new Date().toISOString(), paymentMethod:"cash",
        shiftId: expenseEdit.date === todayISO() ? shift?.id ?? null : null}),
      id: expenseEdit.id || Date.now(),
      title: cleanTitle,
      amount: amountVal,
      category: expenseEdit.category || "أخرى",
      date: expenseEdit.date,
      note: expenseEdit.note.trim() || undefined,
      ...(previous ? {editedAt:new Date().toISOString(), editedBy:user} : {}),
    };
    const nextExpenses = expenseEdit.id
      ? allExpenses.map((e) => (e.id === record.id ? record : e))
      : [record, ...allExpenses];

    if (await save({ ...db, expenses: nextExpenses })) {
      setExpenseEdit(null);
      notify(expenseEdit.id ? "تم تعديل المصروف" : "تمت إضافة المصروف");
    }
  }

  const [backupStep, setBackupStep] = useState("");
  useEffect(() => {
    if (!desktop || page !== 5 || !working) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const stage = await api().backup_progress();
        if (active && stage) setBackupStep(stage);
      } catch { /* The final result comes from the backup operation itself. */ }
    }, 800);
    return () => { active = false; window.clearInterval(timer); setBackupStep(""); };
  }, [page, working]);

  async function handleCreateBackup() {
    setWorking(true);
    try {
      if (desktop) {
        const res = await api().backup();
        if (res?.cancelled) return;
        if (res?.ok) {
          const text = `تم إنشاء النسخة الاحتياطية بنجاح: ${res.fileName}`;
          setBackupStatus({ ok: true, text: `${text} (${res.path})` });
          notify(text);
        } else {
          const text = res?.error || "تعذّر إنشاء النسخة الاحتياطية";
          setBackupStatus({ ok: false, text });
          notify(text);
        }
      } else {
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, "0");
        const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
        const fileName = `NIVO-${stamp}.json`;
        const blob = new Blob([JSON.stringify(db, null, 2)], {
          type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        a.click();
        URL.revokeObjectURL(url);
        const text = `تم تصدير النسخة الاحتياطية: ${fileName}`;
        setBackupStatus({ ok: true, text });
        notify(text);
      }
    } catch {
      const text = "حدث خطأ غير متوقع أثناء النسخ الاحتياطي";
      setBackupStatus({ ok: false, text });
      notify(text);
    } finally {
      setWorking(false);
    }
  }

  async function handlePickRestore() {
    if (desktop) {
      setWorking(true);
      try {
        const res = await api().pick_restore_backup();
        if (res?.cancelled) return;
        if (!res?.ok) {
          const text = res?.error || "الملف المختار غير صالح للاستعادة";
          setBackupStatus({ ok: false, text });
          notify(text);
          return;
        }
        setRestorePreview({
          fileName: res.fileName,
          path: res.path,
          name: res.name,
          productsCount: res.productsCount,
          salesCount: res.salesCount,
          expensesCount: res.expensesCount,
        });
      } catch {
        const text = "تعذّر فحص ملف النسخة الاحتياطية";
        setBackupStatus({ ok: false, text });
        notify(text);
      } finally {
        setWorking(false);
      }
    } else {
      demoRestoreInput.current?.click();
    }
  }

  function handleDemoRestoreFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.products)) {
          throw new Error("invalid");
        }
        const safeSales = Array.isArray(parsed.sales) ? parsed.sales : [];
        const safeExp = Array.isArray(parsed.expenses) ? parsed.expenses : [];
        setRestorePreview({
          fileName: file.name,
          name: String(parsed.name || "NIVO"),
          productsCount: parsed.products.filter((p: Product) => !p?.hidden).length,
          salesCount: safeSales.length,
          expensesCount: safeExp.length,
          demoStore: parsed as Store,
        });
      } catch {
        const text = "الملف المختار ليس نسخة احتياطية صالحة (JSON)";
        setBackupStatus({ ok: false, text });
        notify(text);
      }
    };
    reader.readAsText(file, "utf-8");
  }

  async function confirmRestoreBackup() {
    if (!restorePreview) return;
    setWorking(true);
    try {
      if (desktop) {
        const res = await api().restore_backup(restorePreview.path);
        if (!res?.ok) {
          const text = res?.error || "فشلت استعادة النسخة الاحتياطية";
          setBackupStatus({ ok: false, text });
          notify(text);
          setRestorePreview(null);
          return;
        }
        onRestore(res.state);
        const text = `تمت الاستعادة من ${res.fileName} (أُخذت نسخة أمان تلقائية: ${res.safetyFileName})`;
        setBackupStatus({ ok: true, text });
        notify("تمت استعادة قاعدة البيانات وإعادة تحميل البيانات بنجاح");
        setRestorePreview(null);
      } else if (restorePreview.demoStore) {
        localStorage.setItem("nivo-pre-restore-backup", JSON.stringify(db));
        localStorage.setItem(
          STORE_STORAGE_KEY,
          JSON.stringify(restorePreview.demoStore),
        );
        onRestore(restorePreview.demoStore);
        const text = `تمت الاستعادة من ${restorePreview.fileName} وحُفظت نسخة أمان تلقائية محلياً`;
        setBackupStatus({ ok: true, text });
        notify("تمت الاستعادة وإعادة تحميل البيانات بنجاح");
        setRestorePreview(null);
      }
    } catch {
      const text = "حدث خطأ أثناء استعادة النسخة الاحتياطية";
      setBackupStatus({ ok: false, text });
      notify(text);
      setRestorePreview(null);
    } finally {
      setWorking(false);
    }
  }

  function openEdit(p: Product, startStep: 1 | 2 | 3 = 1) {
    set(p);
    setWizardStep(startStep);
    const d = makeDraft(p);
    if (!p.id && !storeCategories.some((c) => c.id === d.cat)) {
      d.cat = storeCategories[0]?.id ?? 0;
    }
    setDraft(d);
    setInlineCatOpen(false);
    setEditingCatId(null);
    setNewCatName("");
    setScanFlash(false);
  }

  function goToWizardStep(nextStep: 1 | 2 | 3) {
    if (!edit || inventory) return;
    if (nextStep === 2 && wizardStep === 1 && !draft.name.trim()) {
      notify("أدخل اسم المنتج أولاً");
      return;
    }
    setWizardStep(nextStep);
  }

  function updateDraft(patch: Partial<Draft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
  }

  function onBoxSizeChange(val: string) {
    const newSize = cleanPositiveInt(val) ?? 0;
    const currentTotal = cleanNonNegativeInt(draft.stock) ?? 0;
    setDraft((prev) => {
      const next: Draft = { ...prev, boxSize: val };
      if (newSize > 1) {
        const split = splitStock(currentTotal, newSize);
        next.boxes = String(split.boxes);
        next.loose = String(split.loose);
        next.stock = String(split.total);
      } else {
        next.boxes = "0";
        next.loose = String(currentTotal);
      }
      if (prev.useBox && newSize > 0) {
        const priced = applyBoxPricingChange(
          {
            boxSize: cleanPositiveInt(prev.boxSize) ?? 0,
            boxCost: cleanNonNegativeMoney(prev.boxCost) ?? 0,
            boxPrice: cleanNonNegativeMoney(prev.boxPrice) ?? 0,
            pieceCost: cleanNonNegativeMoney(prev.cost) ?? 0,
            piecePrice: cleanNonNegativeMoney(prev.price) ?? 0,
            isPieceSalePriceManuallyEdited: prev.isPieceSalePriceManuallyEdited,
          },
          { field: "boxSize", value: newSize },
        );
        if (priced.boxCost > 0) next.cost = formatPriceInput(priced.pieceCost);
        if (!prev.isPieceSalePriceManuallyEdited && priced.boxPrice > 0) {
          next.price = formatPriceInput(priced.piecePrice);
        }
      }
      return next;
    });
  }

  function onBoxCostInputChange(val: string) {
    setDraft((prev) => {
      const size = prev.useBox ? cleanPositiveInt(prev.boxSize) ?? 0 : 0;
      if (size <= 0) return { ...prev, boxCost: val };
      const parsed = val.trim() === "" ? 0 : cleanNonNegativeMoney(val) ?? 0;
      const priced = applyBoxPricingChange(
        {
          boxSize: size,
          boxCost: cleanNonNegativeMoney(prev.boxCost) ?? 0,
          boxPrice: cleanNonNegativeMoney(prev.boxPrice) ?? 0,
          pieceCost: cleanNonNegativeMoney(prev.cost) ?? 0,
          piecePrice: cleanNonNegativeMoney(prev.price) ?? 0,
          isPieceSalePriceManuallyEdited: prev.isPieceSalePriceManuallyEdited,
        },
        { field: "boxCost", value: parsed },
      );
      return {
        ...prev,
        boxCost: val,
        cost: val.trim() === "" ? prev.cost : formatPriceInput(priced.pieceCost),
      };
    });
  }

  function onBoxPriceInputChange(val: string) {
    setDraft((prev) => {
      const size = prev.useBox ? cleanPositiveInt(prev.boxSize) ?? 0 : 0;
      if (size <= 0) return { ...prev, boxPrice: val };
      const parsed = val.trim() === "" ? 0 : cleanNonNegativeMoney(val) ?? 0;
      const priced = applyBoxPricingChange(
        {
          boxSize: size,
          boxCost: cleanNonNegativeMoney(prev.boxCost) ?? 0,
          boxPrice: cleanNonNegativeMoney(prev.boxPrice) ?? 0,
          pieceCost: cleanNonNegativeMoney(prev.cost) ?? 0,
          piecePrice: cleanNonNegativeMoney(prev.price) ?? 0,
          isPieceSalePriceManuallyEdited: prev.isPieceSalePriceManuallyEdited,
        },
        { field: "boxPrice", value: parsed },
      );
      return {
        ...prev,
        boxPrice: val,
        ...(prev.isPieceSalePriceManuallyEdited || val.trim() === ""
          ? {}
          : { price: formatPriceInput(priced.piecePrice) }),
      };
    });
  }

  function onPieceSaleInputChange(val: string) {
    setDraft((prev) => {
      // Independent manual edit: NEVER modify boxPrice!
      return {
        ...prev,
        price: val,
        isPieceSalePriceManuallyEdited: prev.useBox ? true : prev.isPieceSalePriceManuallyEdited,
      };
    });
  }

  function resetPieceSaleFromBox() {
    setDraft((prev) => {
      const size = prev.useBox ? cleanPositiveInt(prev.boxSize) ?? 0 : 0;
      const bPrice = cleanNonNegativeMoney(prev.boxPrice) ?? 0;
      const priced = applyBoxPricingChange(
        {
          boxSize: size,
          boxCost: cleanNonNegativeMoney(prev.boxCost) ?? 0,
          boxPrice: bPrice,
          pieceCost: cleanNonNegativeMoney(prev.cost) ?? 0,
          piecePrice: cleanNonNegativeMoney(prev.price) ?? 0,
          isPieceSalePriceManuallyEdited: prev.isPieceSalePriceManuallyEdited,
        },
        { field: "resetPieceSaleFromBox" },
      );
      return {
        ...prev,
        isPieceSalePriceManuallyEdited: false,
        ...(size > 0 && bPrice > 0 ? { price: formatPriceInput(priced.piecePrice) } : {}),
      };
    });
  }

  function onBoxesOrLooseChange(nextBoxes: string, nextLoose: string) {
    const size = cleanPositiveInt(draft.boxSize) ?? 0;
    const b = cleanNonNegativeInt(nextBoxes) ?? 0;
    const l = cleanNonNegativeInt(nextLoose) ?? 0;
    const total = combineStock(b, l, size);
    updateDraft({ boxes: nextBoxes, loose: nextLoose, stock: String(total) });
  }

  function onTotalStockChange(val: string) {
    const size = cleanPositiveInt(draft.boxSize) ?? 0;
    const total = cleanNonNegativeInt(val) ?? 0;
    if (size > 1) {
      const split = splitStock(total, size);
      updateDraft({
        stock: val,
        boxes: String(split.boxes),
        loose: String(split.loose),
      });
    } else {
      updateDraft({ stock: val, loose: val });
    }
  }

  function deriveBoxCostFromPiece() {
    const size = cleanPositiveInt(draft.boxSize);
    const uCost = cleanNonNegativeMoney(draft.cost);
    if (!size || uCost === undefined) return;
    updateDraft({ boxCost: String(round2(uCost * size)) });
  }

  function deriveBoxPriceFromPiece() {
    const size = cleanPositiveInt(draft.boxSize);
    const uPrice = cleanNonNegativeMoney(draft.price);
    if (!size || uPrice === undefined) return;
    updateDraft({ boxPrice: String(round2(uPrice * size)) });
  }

  async function submit() {
    if (!edit) return;
    const isWeightDraft = inventory ? isWeighted(edit) : draft.unit === "weight";
    const nextStock = isWeightDraft
      ? cleanNonNegativeQty(draft.stock)
      : cleanNonNegativeInt(draft.stock);
    if (nextStock === undefined)
      return notify(
        isWeightDraft
          ? "أدخل وزناً صحيحاً (0 أو أكثر، حتى 3 خانات عشرية)"
          : "أدخل كمية رصيد صحيحة (0 أو أكثر)",
      );

    if (inventory && draft.reason === "تالف") {
      if (!admin) return notify("تسجيل الهالك متاح للأدمن فقط");
      if (nextStock >= edit.stock) return notify("أدخل الرصيد المتبقي بعد خصم التالف");
      if (await recordWaste(edit, Number((edit.stock - nextStock).toFixed(3)), draft.reason)) set(null);
      return;
    }
    const p: Product = {
      ...edit,
      id: edit.id || Date.now(),
      stock: nextStock,
    };

    if (!inventory || admin) {
      const expClean = draft.expiryDate.trim();
      if (expClean) p.expiryDate = expClean;
      else delete p.expiryDate;

      const minStockClean = isWeightDraft
        ? cleanNonNegativeQty(draft.minStock)
        : cleanNonNegativeInt(draft.minStock);
      if (minStockClean !== undefined) p.minStock = minStockClean;
      else delete p.minStock;

      const expDaysClean = cleanNonNegativeInt(draft.expiryAlertDays);
      if (expDaysClean !== undefined) p.expiryAlertDays = expDaysClean;
      else delete p.expiryAlertDays;
    }

    if (!inventory) {
      const nameClean = draft.name.trim();
      const codeClean = draft.code.trim();
      const costClean = cleanNonNegativeMoney(draft.cost) ?? 0;
      const priceClean = cleanNonNegativeMoney(draft.price) ?? 0;
      const boxSizeClean = draft.useBox
        ? cleanPositiveInt(draft.boxSize)
        : undefined;
      const boxCostClean = draft.useBox
        ? cleanNonNegativeMoney(draft.boxCost)
        : undefined;
      const boxPriceClean = draft.useBox
        ? cleanNonNegativeMoney(draft.boxPrice)
        : undefined;

      if (!nameClean) {
        setWizardStep(1);
        return notify("أدخل اسم المنتج");
      }
      if (priceClean <= 0) {
        setWizardStep(2);
        return notify(
          isWeightDraft
            ? "أدخل سعر بيع الكيلو أكبر من صفر"
            : "أدخل سعر بيع صحيح أكبر من صفر",
        );
      }
      if (
        codeClean &&
        db.products.some(
          (a) => a.code === codeClean && a.id !== p.id && !a.hidden,
        )
      ) {
        setWizardStep(1);
        return notify("الباركود مسجل لصنف آخر");
      }

      p.name = nameClean;
      p.code = codeClean;
      p.cat = Number.isFinite(Number(draft.cat)) ? Number(draft.cat) : 0;
      p.cost = boxSizeClean && boxCostClean && round2(boxCostClean / boxSizeClean) === costClean
        ? Number((boxCostClean / boxSizeClean).toFixed(6))
        : Number(draft.cost) === edit.cost ? edit.cost : costClean;
      p.price = priceClean;
      p.pic = draft.pic;

      if (draft.quick) p.quick = true;
      else delete p.quick;

      if (isWeightDraft) {
        p.unit = "weight";
        delete p.boxSize;
        delete p.boxCost;
        delete p.boxPrice;
      } else {
        delete p.unit;
        if (boxSizeClean) {
          p.boxSize = boxSizeClean;
          if (boxCostClean !== undefined && boxCostClean > 0) {
            p.boxCost = boxCostClean;
          } else {
            delete p.boxCost;
          }
          if (boxPriceClean !== undefined && boxPriceClean > 0) {
            p.boxPrice = boxPriceClean;
          } else {
            delete p.boxPrice;
          }
        } else {
          delete p.boxSize;
          delete p.boxCost;
          delete p.boxPrice;
        }
      }
    }

    const moves =
      p.stock !== edit.stock
        ? [
          {
            name: p.name,
            from: edit.stock,
            to: p.stock,
            date: new Date().toISOString(),
            reason: draft.reason || (edit.id ? "تعديل" : "رصيد افتتاحي"),
          },
          ...db.moves,
        ]
        : db.moves;

    if (
      await save({
        ...db,
        moves,
        products: edit.id
          ? db.products.map((a) => (a.id === p.id ? p : a))
          : [p, ...db.products],
      })
    ) {
      set(null);
      notify("تم الحفظ");
    }
  }

  async function saveGlobalThresholds(
    lowVal: number,
    expiryVal: number,
    applyAll: boolean,
  ) {
    const nextProducts = applyAll
      ? db.products.map((p) => {
        const copy = { ...p };
        delete copy.minStock;
        delete copy.expiryAlertDays;
        return copy;
      })
      : db.products;
    if (
      await save({
        ...db,
        lowStockThreshold: lowVal,
        expiryAlertDays: expiryVal,
        products: nextProducts,
      })
    ) {
      setBulkOpen(false);
      notify(
        applyAll
          ? "تم تحديث وتطبيق التنبيهات على جميع الأصناف"
          : "تم تحديث حدود التنبيه الافتراضية",
      );
    }
  }

  async function toggleQuick(product: Product) {
    const nextProducts = db.products.map((a) => {
      if (a.id !== product.id) return a;
      if (a.quick) {
        const rest = { ...a };
        delete rest.quick;
        return rest;
      }
      return { ...a, quick: true };
    });
    if (await save({ ...db, products: nextProducts })) {
      notify(
        product.quick
          ? "تمت الإزالة من القائمة السريعة"
          : "تمت الإضافة إلى القائمة السريعة",
      );
    }
  }

  async function remove() {
    if (!confirm) return;
    if ("items" in confirm && desktop) {
      setWorking(true);
      try {
        const res = await api().void_sale(confirm.id);
        if (!res?.ok) {
          ask(null);
          return notify(res?.error || "تعذّر إلغاء الفاتورة");
        }
        (onUpdateStore ?? onRestore)(res.state);
        setSalesRefreshKey((k) => k + 1);
        ask(null);
        notify("تم إلغاء الفاتورة وإرجاع الكميات للمخزون");
      } catch (err) {
        console.error("void_sale failed:", err);
        notify("حدث خطأ أثناء إلغاء الفاتورة");
      } finally {
        setWorking(false);
      }
      return;
    }
    const next = { ...db };
    if ("items" in confirm) {
      const movement = postRefund(db, confirm, [], 0, new Date().toISOString(), user, "void");
      next.shifts = movement.shifts;
      next.debtPayments = movement.debtPayments;
      next.sales = db.sales.map((s) =>
        s.id === confirm.id ? { ...s, voided: true, posted:movement.posted, cancellation:movement.entry, creditPaid:0 } : s,
      );
      next.products = db.products.map((p) => {
        const line = confirm.items.find((i) => i.id === p.id);
        if (!line) return p;
        return {
          ...p,
          stock: milliToQty(qtyToMilli(p.stock) + qtyToMilli(line.qty)),
        };
      });
    } else if ("amount" in confirm) {
      next.expenses = allExpenses.filter((e) => e.id !== confirm.id);
    } else
      next.products = db.products.map((p) =>
        p.id === confirm.id ? { ...p, hidden: true } : p,
      );
    if (await save(next)) {
      ask(null);
      setSalesRefreshKey((k) => k + 1);
      notify("تم التنفيذ");
    }
  }

  // Live preview values for the Add/Edit dialog
  const draftIsWeight = edit
    ? inventory
      ? isWeighted(edit)
      : draft.unit === "weight"
    : draft.unit === "weight";
  const draftBoxSize =
    !draftIsWeight && draft.useBox ? cleanPositiveInt(draft.boxSize) ?? 0 : 0;
  const draftCost = cleanNonNegativeMoney(draft.cost) ?? 0;
  const draftPrice = cleanNonNegativeMoney(draft.price) ?? 0;
  const draftBoxCostRaw = cleanNonNegativeMoney(draft.boxCost);
  const draftBoxPriceRaw = cleanNonNegativeMoney(draft.boxPrice);
  const draftStockVal = draftIsWeight
    ? cleanNonNegativeQty(draft.stock) ?? 0
    : cleanNonNegativeInt(draft.stock) ?? 0;
  const draftPieceMargin = calcMargin(draftCost, draftPrice);
  const draftEffBoxCost =
    draftBoxSize >= 1
      ? draftBoxCostRaw !== undefined && draftBoxCostRaw > 0
        ? { value: draftBoxCostRaw, derived: false }
        : { value: round2(draftCost * draftBoxSize), derived: true }
      : null;
  const draftEffBoxPrice =
    draftBoxSize >= 1
      ? draftBoxPriceRaw !== undefined && draftBoxPriceRaw > 0
        ? { value: draftBoxPriceRaw, derived: false }
        : { value: round2(draftPrice * draftBoxSize), derived: true }
      : null;
  const draftBoxMargin =
    draftEffBoxCost && draftEffBoxPrice
      ? calcMargin(draftEffBoxCost.value, draftEffBoxPrice.value)
      : null;
  const draftStockAlert = getStockAlert(
    {
      stock: draftStockVal,
      minStock: draftIsWeight
        ? cleanNonNegativeQty(draft.minStock)
        : cleanNonNegativeInt(draft.minStock),
      unit: draftIsWeight ? "weight" : "piece",
    },
    db,
  );
  const sampleScaleParsed = parseScaleBarcode(sampleScaleCode, scaleDraft);
  const draftExpiryAlert = getExpiryAlert(
    {
      expiryDate: draft.expiryDate.trim() || undefined,
      expiryAlertDays: cleanNonNegativeInt(draft.expiryAlertDays),
    },
    db,
  );

  return (
    <section className="manager">
      {admin && labels && <Labels db={db} source={labels} save={save} close={()=>showLabels(null)}/>}
      <div className="heading">
        <h1>{title}</h1>
        <div className="flex items-center gap-3 flex-wrap">
          {inventory && (
            <button
              type="button"
              className={mode === "جلسة الجرد" ? "stk-btn stk-btn-outline" : "stk-btn stk-btn-primary"}
              onClick={() => choose(mode === "جلسة الجرد" ? "الكل" : "جلسة الجرد")}
            >
              <ClipboardList size={18} />
              {mode === "جلسة الجرد" ? "العودة لقائمة المخزون" : "جلسة الجرد"}
            </button>
          )}
          {inventory && admin && mode !== "جلسة الجرد" && (
            <button
              type="button"
              className="stk-btn stk-btn-outline"
              onClick={() => setBulkOpen(true)}
            >
              <SlidersHorizontal size={17} />
              إعدادات التنبيه العامة
            </button>
          )}
          {page === 2 && (
            <>
              {admin && <button type="button" className="secondary" onClick={()=>showLabels({})}>
                <Barcode size={18}/>ملصقات
              </button>}
              <button
                className="secondary"
                onClick={() => {
                  setEditingCatId(null);
                  setNewCatName("");
                  setCatModalOpen(true);
                }}
              >
                <Tag size={17} />
                إدارة التصنيفات
              </button>
              <button
                className="secondary add-weight-btn"
                onClick={() => openEdit(emptyWeight)}
              >
                <Scale size={18} />
                إضافة صنف بالوزن (كجم)
              </button>
              <button className="primary" onClick={() => openEdit(empty)}>
                <Plus />
                إضافة منتج (قطعة)
              </button>
            </>
          )}
          {expensesPage && (
            <button className="primary" onClick={openNewExpense}>
              <Plus />
              إضافة مصروف
            </button>
          )}
        </div>
      </div>

      {page === 5 ? (
        <form
          className="panel panel-wide"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const lowThreshold =
              cleanNonNegativeInt(f.get("lowStockThreshold")) ??
              thresholds.lowStockThreshold;
            const expDays =
              cleanNonNegativeInt(f.get("expiryAlertDays")) ??
              thresholds.expiryAlertDays;
            const applyAll = f.has("applyAllThresholds");
            const nextProducts = applyAll
              ? db.products.map((p) => {
                const copy = { ...p };
                delete copy.minStock;
                delete copy.expiryAlertDays;
                return copy;
              })
              : db.products;
            if (
              await save({
                ...db,
                name: String(f.get("name")).trim() || "NIVO",
                width: Number(f.get("width")),
                auto: f.has("auto"),
                directPrint: desktop && f.has("directPrint"),
                printer: String(f.get("printer") ?? db.printer ?? ""),
                lowStockThreshold: lowThreshold,
                expiryAlertDays: expDays,
                scaleConfig: {
                  ...scaleDraft,
                  prefix: scaleDraft.prefix.trim() || "20,21",
                },
                products: nextProducts,
              })
            ) {
              notify(
                applyAll
                  ? "تم حفظ الإعدادات وتطبيق حدود التنبيه على جميع الأصناف"
                  : "تم حفظ الإعدادات",
              );
            }
          }}
        >
          <div className="settings-col">
            <LayoutSettings />
            <label>
              اسم الفاتورة (الاسم المطبوع على الفاتورة)
              <input
                required
                name="name"
                defaultValue={db.name || "NIVO"}
                placeholder="مثال: سوبرماركت النور"
              />
              <small>
                يظهر هذا الاسم في الفواتير والتقارير المطبوعة فقط، ويبقى شعار
                المنظومة ثابتاً باسم NIVO.
              </small>
            </label>
            <label>
              عرض ورق الطابعة الحرارية
              <select name="width" defaultValue={db.width}>
                <option value={80}>80 مم</option>
                <option value={58}>58 مم</option>
              </select>
            </label>
            <label className="check-row">
              <input type="checkbox" name="auto" defaultChecked={db.auto} />
              طباعة الفاتورة تلقائياً بعد البيع
            </label>
            <DeviceSettings db={db} />
            {desktop && <>
              <details className="settings-accordion">
                <summary>تحديثات NIVO {version?.version}</summary>
                <p>أغلق البرنامج ثم شغّل ملف NIVO.exe الجديد من مصدر موثوق بنفس حساب ويندوز. تُحفظ نسخة أمان قبل ترقية قاعدة المحل محلياً.</p>
                {version?.backup && <p>آخر نسخة قبل التحديث <bdi style={{overflowWrap:"anywhere"}}>{version.backup}</bdi></p>}
              </details>
            </>}

            <details className="settings-accordion">
              <summary>
                <span>
                  <SlidersHorizontal size={17} />
                  إعدادات تنبيهات المخزون والصلاحية العامة
                </span>
                <small>
                  الحد: {thresholds.lowStockThreshold} قطعة • الصلاحية:{" "}
                  {thresholds.expiryAlertDays} يوم
                </small>
                <ChevronDown size={17} className="acc-chevron" />
              </summary>
              <div className="settings-accordion-body">
                <div className="grid-2">
                  <label>
                    الحد الأدنى الافتراضي للرصيد (قطعة)
                    <input
                      type="number"
                      min="0"
                      step="1"
                      required
                      name="lowStockThreshold"
                      defaultValue={thresholds.lowStockThreshold}
                    />
                  </label>
                  <label>
                    أيام التنبيه قبل انتهاء الصلاحية
                    <input
                      type="number"
                      min="0"
                      step="1"
                      required
                      name="expiryAlertDays"
                      defaultValue={thresholds.expiryAlertDays}
                    />
                  </label>
                </div>
                <label className="check-row">
                  <input type="checkbox" name="applyAllThresholds" />
                  تطبيق جماعي على جميع الأصناف (إزالة الحدود الفردية المخصصة)
                </label>
                <small>
                  تُطبّق هذه القيم افتراضياً على كل صنف لم يُحدد له حد مخصص.
                  ويمكنك تخصيص حد مستقل لكل صنف من نافذة تعديل الصنف أو المخزون.
                </small>
              </div>
            </details>

            <details className="settings-accordion">
              <summary>
                <span>
                  <Scale size={17} />
                  باركود الميزان (اختياري)
                </span>
                <small>{scaleDraft.enabled ? "مفعّل" : "معطّل"}</small>
                <ChevronDown size={17} className="acc-chevron" />
              </summary>
              <div className="settings-accordion-body">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={scaleDraft.enabled}
                    onChange={(e) =>
                      setScaleDraft({ ...scaleDraft, enabled: e.target.checked })
                    }
                  />
                  تفعيل قراءة باركود الميزان في نقطة البيع
                </label>
                <div className="grid-2">
                  <label>
                    البادئة (مثال: 20,21)
                    <input
                      type="text"
                      value={scaleDraft.prefix}
                      onChange={(e) =>
                        setScaleDraft({ ...scaleDraft, prefix: e.target.value })
                      }
                      placeholder="20,21"
                    />
                  </label>
                  <label>
                    طول كود الصنف (أرقام)
                    <input
                      type="number"
                      min="1"
                      max="12"
                      value={scaleDraft.codeLength}
                      onChange={(e) =>
                        setScaleDraft({
                          ...scaleDraft,
                          codeLength: Math.max(1, Number(e.target.value) || 5),
                        })
                      }
                    />
                  </label>
                </div>
                <div className="grid-3">
                  <label>
                    بداية الوزن (من 1)
                    <input
                      type="number"
                      min="1"
                      max="30"
                      value={scaleDraft.weightStart}
                      onChange={(e) =>
                        setScaleDraft({
                          ...scaleDraft,
                          weightStart: Math.max(1, Number(e.target.value) || 8),
                        })
                      }
                    />
                  </label>
                  <label>
                    طول خانة الوزن
                    <input
                      type="number"
                      min="1"
                      max="8"
                      value={scaleDraft.weightLength}
                      onChange={(e) =>
                        setScaleDraft({
                          ...scaleDraft,
                          weightLength: Math.max(1, Number(e.target.value) || 5),
                        })
                      }
                    />
                  </label>
                  <label>
                    وحدة الوزن
                    <select
                      value={scaleDraft.divisor}
                      onChange={(e) =>
                        setScaleDraft({
                          ...scaleDraft,
                          divisor: Number(e.target.value) || 1000,
                        })
                      }
                    >
                      <option value={1000}>جرام (÷ 1000)</option>
                      <option value={100}>10 جم (÷ 100)</option>
                      <option value={10}>100 جم (÷ 10)</option>
                      <option value={1}>كجم (÷ 1)</option>
                    </select>
                  </label>
                </div>
                <label>
                  تجربة باركود ميزان
                  <input
                    type="text"
                    dir="ltr"
                    data-scale-test
                    value={sampleScaleCode}
                    onChange={(e) => setSampleScaleCode(e.target.value)}
                    placeholder="2010018002509"
                  />
                </label>
                <div
                  className={
                    "status-banner " + (sampleScaleParsed ? "is-ok" : "is-error")
                  }
                >
                  {sampleScaleParsed
                    ? `تحليل الباركود: بادئة ${sampleScaleParsed.prefix} • كود الصنف: ${sampleScaleParsed.itemCode} • الوزن: ${formatQty(sampleScaleParsed.weightKg, "weight")}`
                    : "الباركود التجريبي لا يطابق الإعدادات الحالية"}
                </div>
              </div>
            </details>

            <small>
              اضبط الورق في تعريف الطابعة على نفس المقاس، واحفظ الإعدادات بعد الاختبار.
            </small>
            <button className="primary">حفظ الإعدادات</button>
          </div>

          <div className="settings-col">
            <details className="settings-accordion" open>
              <summary>
                <span>
                  <Users size={17} />
                  حسابات المستخدمين ومفتاح الاستعادة
                </span>
                <ChevronDown size={17} className="acc-chevron" />
              </summary>
              <div className="settings-accordion-body">
                <CashiersSettings
                  db={db}
                  onUpdateStore={onUpdateStore ?? onRestore}
                  onAdminNameChange={onAdminNameChange}
                  onChangeDemoAdminPin={(newPin) => {
                    const cur = getDemoPins();
                    setDemoPins({ ...cur, أدمن: newPin });
                  }}
                  notify={notify}
                />
              </div>
            </details>

            <details className="settings-accordion">
              <summary>
                <span>
                  <FileSpreadsheet size={17} />
                  نقل وترحيل البيانات (Excel / CSV / SQLite)
                </span>
                <ChevronDown size={17} className="acc-chevron" />
              </summary>
              <div className="settings-accordion-body">
                <ImportWizard
                  db={db}
                  onUpdateStore={onRestore}
                  notify={notify}
                />
              </div>
            </details>

            <div className="settings-section">
              <h3>
                <ShieldCheck size={18} />
                النسخ الاحتياطي والاستعادة
              </h3>
              <small>
                يُصدَّر ملف النسخة الاحتياطية بطابع زمني في الاسم، وعند الاستعادة
                تُؤخذ نسخة أمان تلقائية من بياناتك الحالية قبل الاستبدال.
              </small>
              <button
                type="button"
                className="secondary backup-btn"
                disabled={working}
                onClick={handleCreateBackup}
              >
                <Download size={18} />
                إنشاء نسخة احتياطية
              </button>
              <button
                type="button"
                className="secondary restore-btn"
                disabled={working}
                onClick={handlePickRestore}
              >
                <Upload size={18} />
                استعادة نسخة احتياطية
              </button>
              {!desktop && (
                <input
                  ref={demoRestoreInput}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleDemoRestoreFile(f);
                    e.target.value = "";
                  }}
                />
              )}
              {working && backupStep && <p role="status">{backupStep}</p>}
              {backupStatus && (
                <div
                  className={
                    "status-banner " + (backupStatus.ok ? "is-ok" : "is-error")
                  }
                >
                  {backupStatus.text}
                </div>
              )}
            </div>

            {!desktop && (
              <a
                className="secondary flex items-center justify-center min-h-12"
                href="./NIVO.zip"
                download
              >
                تنزيل مشروع ويندوز (ZIP)
              </a>
            )}
          </div>
        </form>
      ) : (
        <>
          {(page === 2 || (inventory && mode !== "جلسة الجرد")) && (
            <div className="metrics alert-metrics">
              <button
                type="button"
                className={"metric-card" + (inventory && mode === "الكل" ? " is-active" : "")}
                onClick={() => inventory && choose("الكل")}
              >
                <span>إجمالي الأصناف</span>
                <h2>{allActiveProducts.length}</h2>
              </button>
              <button
                type="button"
                className={
                  "metric-card " +
                  (alerts.lowStock + alerts.outOfStock > 0 ? "is-warn" : "") +
                  (inventory && mode === "مخزون منخفض" ? " is-active" : "")
                }
                onClick={() => inventory && choose("مخزون منخفض")}
              >
                <span>
                  <PackageX size={16} />
                  مخزون منخفض / نافد
                </span>
                <h2>{alerts.lowStock + alerts.outOfStock}</h2>
                <small>
                  نافد: {alerts.outOfStock} • منخفض: {alerts.lowStock}
                </small>
              </button>
              <button
                type="button"
                className={
                  "metric-card " +
                  (alerts.expiringSoon > 0 ? "is-warn" : "") +
                  (inventory && mode === "الصلاحية" ? " is-active" : "")
                }
                onClick={() => inventory && choose("الصلاحية")}
              >
                <span>
                  <CalendarClock size={16} />
                  قريب الانتهاء
                </span>
                <h2>{alerts.expiringSoon}</h2>
                <small>الحد العام: {thresholds.expiryAlertDays} يوم</small>
              </button>
              <button
                type="button"
                className={
                  "metric-card " +
                  (alerts.expired > 0 ? "is-danger" : "") +
                  (inventory && mode === "منتهي الصلاحية" ? " is-active" : "")
                }
                onClick={() => inventory && choose("منتهي الصلاحية")}
              >
                <span>
                  <AlertTriangle size={16} />
                  منتهي الصلاحية
                </span>
                <h2>{alerts.expired}</h2>
                <small>راجعها فوراً</small>
              </button>
            </div>
          )}

          {expensesPage && (
            <div className="metrics alert-metrics">
              <div className="metric-card">
                <span>
                  <Wallet size={16} />
                  إجمالي المصروفات (المعروضة)
                </span>
                <h2 className="red">{money(filteredExpensesTotal)}</h2>
                <small>{filteredExpenses.length} قيد</small>
              </div>
              <div className="metric-card">
                <span>مصروفات اليوم</span>
                <h2>{money(todaySummary.expensesTotal)}</h2>
                <small>{todaySummary.expensesCount} قيد اليوم</small>
              </div>
              <div className="metric-card">
                <span>مصروفات هذا الشهر</span>
                <h2>{money(monthSummary.expensesTotal)}</h2>
                <small>{monthSummary.expensesCount} قيد هذا الشهر</small>
              </div>
              <div
                className={
                  "metric-card " +
                  (monthSummary.netProfit < 0 ? "is-danger" : "")
                }
              >
                <span>صافي ربح الشهر</span>
                <h2 className={monthSummary.netProfit < 0 ? "red" : "green"}>
                  {money(monthSummary.netProfit)}
                </h2>
                <small>الربح {money(monthSummary.grossProfit)} − المصروفات والهالك</small>
              </div>
            </div>
          )}

          {report ? (
            <ReportsPanel
              db={db}
              admin={admin}
              user={user}
              onUpdateStore={onUpdateStore ?? onRestore}
              notify={notify}
              openReceipt={openReceipt}
              onRequestCloseShift={onRequestCloseShift}
            />
          ) : inventory && mode === "جلسة الجرد" ? (
            <StocktakePanel
              db={db}
              admin={admin}
              user={user}
              onUpdateStore={onUpdateStore ?? onRestore}
              notify={notify}
            />
          ) : (
            <>
              <div className="filters">
                {!report && (
                  <label className="search">
                    <Search />
                    <input
                      placeholder={
                        page === 1
                          ? "رقم الفاتورة"
                          : expensesPage
                            ? "بحث في البيان أو التصنيف أو الملاحظات"
                            : "اسم المنتج أو الباركود"
                      }
                      value={q}
                      onChange={(e) => search(e.target.value)}
                    />
                    <TouchKeyboardButton label="لوحة المفاتيح للبحث" />
                  </label>
                )}
                {expensesPage && (
                  <select
                    className="filter-select"
                    value={expenseCat}
                    onChange={(e) => setExpenseCat(e.target.value)}
                  >
                    <option value="الكل">كل التصنيفات</option>
                    {EXPENSE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                )}
                {(report || page === 1 || expensesPage) && (
                  <>
                    من
                    <input
                      type="date"
                      value={from}
                      onChange={(e) => start(e.target.value)}
                    />
                    إلى
                    <input
                      type="date"
                      value={to}
                      onChange={(e) => end(e.target.value)}
                    />
                    <button
                      className="secondary"
                      onClick={() => {
                        const r = getPeriodRange("today");
                        start(r.from);
                        end(r.to);
                      }}
                    >
                      اليوم
                    </button>
                    <button
                      className="secondary"
                      onClick={() => {
                        const r = getPeriodRange("month");
                        start(r.from);
                        end(r.to);
                      }}
                    >
                      هذا الشهر
                    </button>
                    <button
                      className="secondary"
                      onClick={() => {
                        start("");
                        end("");
                      }}
                    >
                      كل الفترات
                    </button>
                    {page === 1 && desktop && archiveLoading && (
                      <small className="archive-count-note">
                        جاري التحديث...
                      </small>
                    )}
                  </>
                )}
                {inventory &&
                  [
                    ["الكل", allActiveProducts.length],
                    ["مخزون منخفض", alerts.lowStock + alerts.outOfStock],
                    ["الصلاحية", alerts.expiringSoon + alerts.expired],
                    ["منتهي الصلاحية", alerts.expired],
                    ["سجل الحركات", db.moves.length],
                  ].map(([a, count]) => (
                    <button
                      key={a as string}
                      className={mode === a ? "primary" : "secondary"}
                      onClick={() => choose(a as string)}
                    >
                      {a}
                      {typeof count === "number" && count > 0 && a !== "الكل" && a !== "سجل الحركات" && (
                        <em className="filter-count">{count}</em>
                      )}
                    </button>
                  ))}
                {!report && (
                  <ExportMenu
                    disabled={activeTableTotal === 0}
                    onExport={handleExportCurrentTable}
                  />
                )}
              </div>

              {page === 1 && (
                <div className="metrics alert-metrics sales-range-kpis">
                  <div className="metric-card">
                    <span>فواتير الفترة (غير ملغاة)</span>
                    <h2>{salesSummaryData.salesCount.toLocaleString("en-US")}</h2>
                    <small>
                      إجمالي المطابق (بالمُلغاة): {salesTotalCount.toLocaleString("en-US")}
                    </small>
                  </div>
                  <div className="metric-card">
                    <span>إجمالي المبيعات</span>
                    <h2>{money(salesSummaryData.revenue)}</h2>
                    <small>كامل نطاق الفلتر</small>
                  </div>
                  <div className="metric-card">
                    <span>كاش / بطاقة</span>
                    <h2 className="green">
                      {money(salesSummaryData.cashTotal + salesSummaryData.cardTotal)}
                    </h2>
                    <small>
                      كاش {money(salesSummaryData.cashTotal)} • بطاقة{" "}
                      {money(salesSummaryData.cardTotal)}
                    </small>
                  </div>
                  <div
                    className={
                      "metric-card " +
                      (salesSummaryData.creditOutstandingTotal > 0 ? "is-danger" : "")
                    }
                  >
                    <span>الآجل (متبقي)</span>
                    <h2
                      className={
                        salesSummaryData.creditOutstandingTotal > 0 ? "red" : ""
                      }
                    >
                      {money(salesSummaryData.creditSalesTotal)}
                    </h2>
                    <small>
                      متبقي: {money(salesSummaryData.creditOutstandingTotal)}
                      {salesSummaryData.returnedTotal > 0
                        ? ` • مرتجع: ${money(salesSummaryData.returnedTotal)}`
                        : ""}
                    </small>
                  </div>
                </div>
              )}

              {report && (
                <>
                  <div className="metrics">
                    <div>
                      عدد الفواتير
                      <h2>{reportSummary.salesCount}</h2>
                    </div>
                    <div>
                      إجمالي المبيعات
                      <h2>{money(reportSummary.revenue)}</h2>
                    </div>
                    <div>
                      إجمالي الربح
                      <h2>{money(reportSummary.grossProfit)}</h2>
                    </div>
                    <div>
                      المصروفات
                      <h2 className="red">{money(reportSummary.expensesTotal)}</h2>
                    </div>
                    <div
                      className={
                        reportSummary.netProfit < 0
                          ? "metric-net-loss"
                          : "metric-net-gain"
                      }
                    >
                      صافي الربح
                      <h2 className={reportSummary.netProfit < 0 ? "red" : "green"}>
                        {money(reportSummary.netProfit)}
                      </h2>
                    </div>
                    <div>
                      مبيعات نقدية (الصندوق)
                      <h2>{money(reportSummary.cashTotal)}</h2>
                    </div>
                    <div>
                      مبيعات البطاقة
                      <h2>{money(reportSummary.cardTotal)}</h2>
                    </div>
                    <div>
                      المبيعات المحصلة فعلياً
                      <h2 className="green">{money(reportSummary.directCollectedTotal)}</h2>
                      {reportSummary.debtCollectedTotal > 0 && (
                        <small>
                          + تحصيل ديون سابقة: {money(reportSummary.debtCollectedTotal)}
                        </small>
                      )}
                    </div>
                    <div>
                      مبيعات آجلة (ديون)
                      <h2 className={reportSummary.creditOutstandingTotal > 0 ? "red" : ""}>
                        {money(reportSummary.creditSalesTotal)}
                      </h2>
                      <small>
                        متبقي غير محصّل: {money(reportSummary.creditOutstandingTotal)}
                      </small>
                    </div>
                    {returnedSum > 0 && (
                      <div>
                        إجمالي المرتجعات
                        <h2 className="red">{money(returnedSum)}</h2>
                      </div>
                    )}
                  </div>

                  <div className="period-compare">
                    <div className="period-card">
                      <strong>ملخص اليوم ({todayRange.from})</strong>
                      <div className="period-stats">
                        <span>
                          المبيعات <b>{money(todaySummary.revenue)}</b>
                        </span>
                        <span>
                          إجمالي الربح <b>{money(todaySummary.grossProfit)}</b>
                        </span>
                        <span>
                          المصروفات{" "}
                          <b className="red">{money(todaySummary.expensesTotal)}</b>
                        </span>
                        <span>
                          صافي الربح{" "}
                          <b
                            className={
                              todaySummary.netProfit < 0 ? "red" : "green"
                            }
                          >
                            {money(todaySummary.netProfit)}
                          </b>
                        </span>
                      </div>
                    </div>
                    <div className="period-card">
                      <strong>
                        ملخص هذا الشهر ({monthRange.from} → {monthRange.to})
                      </strong>
                      <div className="period-stats">
                        <span>
                          المبيعات <b>{money(monthSummary.revenue)}</b>
                        </span>
                        <span>
                          إجمالي الربح <b>{money(monthSummary.grossProfit)}</b>
                        </span>
                        <span>
                          المصروفات{" "}
                          <b className="red">{money(monthSummary.expensesTotal)}</b>
                        </span>
                        <span>
                          صافي الربح{" "}
                          <b
                            className={
                              monthSummary.netProfit < 0 ? "red" : "green"
                            }
                          >
                            {money(monthSummary.netProfit)}
                          </b>
                        </span>
                      </div>
                    </div>
                  </div>
                </>
              )}

              <div className="tablebox">
                {expensesPage ? (
                  <table>
                    <thead>
                      <tr>
                        <th>التاريخ</th>
                        <th>البيان / العنوان</th>
                        <th>التصنيف</th>
                        <th>الملاحظات</th>
                        <th>المبلغ</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedExpenses.map((e) => (
                        <tr key={e.id}>
                          <td dir="ltr">{e.date}</td>
                          <td>
                            <strong>{e.title}</strong>
                          </td>
                          <td>
                            <span className="status-pill is-none">{e.category}</span>
                          </td>
                          <td>
                            <small>{e.note || "—"}</small>
                          </td>
                          <td>
                            <strong className="red">{money(e.amount)}</strong>
                          </td>
                          <td>
                            <div className="flex gap-4">
                              <button
                                className="green"
                                onClick={() => openEditExpense(e)}
                              >
                                <Pencil />
                                تعديل
                              </button>
                              <button
                                className="red"
                                title="حذف"
                                onClick={() => ask(e)}
                              >
                                <Trash2 />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : report || page === 1 ? (
                  <table>
                    <thead>
                      <tr>
                        {[
                          "رقم الفاتورة",
                          "التاريخ",
                          "المستخدم",
                          "طريقة الدفع",
                          "الإجمالي",
                          "",
                        ].map((s) => (
                          <th key={s}>{s}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sales.map((s) => (
                        <tr key={s.id}>
                          <td>
                            <bdi>{invoice(s.id)}</bdi>
                          </td>
                          <td dir="ltr">{dateText(s.date)}</td>
                          <td>{s.cashierName || s.user}</td>
                          <td>
                            <div className="cell-stack">
                              <span className={s.method === "مقسم" ? "split-badge" : ""}>
                                {s.method === "مقسم" ? formatPaymentLabel(s) : s.method}
                              </span>
                              {(s.returnedTotal ?? 0) > 0 && (
                                <small className="red">
                                  مرتجع: {money(s.returnedTotal || 0)}
                                </small>
                              )}
                            </div>
                          </td>
                          <td>{s.fullyReturned ? "مرتجعة بالكامل" : s.voided ? "ملغاة" : money(s.total)}</td>
                          <td>
                            <div className="flex gap-5">
                              <button
                                className="green"
                                onClick={() => openReceipt(s)}
                              >
                                عرض الفاتورة
                              </button>
                              {admin && !s.voided && !report && (
                                <button className="red" onClick={() => ask(s)}>
                                  إلغاء البيع
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : mode === "سجل الحركات" ? (
                  <table>
                    <thead>
                      <tr>
                        <th>الصنف</th>
                        <th>التاريخ</th>
                        <th>قبل</th>
                        <th>بعد</th>
                        <th>السبب</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedMoves.map((m, i) => (
                          <tr key={i}>
                            <td>{m.name}</td>
                            <td dir="ltr">{dateText(m.date)}</td>
                            <td>{m.from}</td>
                            <td>{m.to}</td>
                            <td>{m.reason}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                ) : inventory ? (
                  <table>
                    <thead>
                      <tr>
                        <th>المنتج</th>
                        <th>التصنيف</th>
                        <th>الرصيد (قطع / صناديق)</th>
                        <th>حد تنبيه الرصيد</th>
                        <th>الصلاحية</th>
                        <th>تنبيه الصلاحية</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedProducts.map((p) => {
                        const split = splitStock(p.stock, p.boxSize);
                        const sAlert = getStockAlert(p, db);
                        const eAlert = getExpiryAlert(p, db);
                        return (
                          <tr
                            key={p.id}
                            className={
                              eAlert.level === "expired" || sAlert.level === "out"
                                ? "row-danger"
                                : eAlert.level === "soon" || sAlert.level === "low"
                                  ? "row-warn"
                                  : ""
                            }
                          >
                            <td>
                              <div className="flex items-center gap-3">
                                <Photo p={p} />
                                <div className="cell-stack">
                                  <strong>{p.name}</strong>
                                  <small>{p.code || "بدون باركود"}</small>
                                </div>
                              </div>
                            </td>
                            <td>{getCategoryName(db, p.cat)}</td>
                            <td>
                              <div className="cell-stack">
                                <div className="flex items-center gap-2">
                                  <strong
                                    className={sAlert.level !== "ok" ? "red" : ""}
                                  >
                                    {formatQty(p.stock, p.unit)}
                                  </strong>
                                  {isWeighted(p) && (
                                    <span className="weight-chip">وزن</span>
                                  )}
                                  {sAlert.level !== "ok" && (
                                    <span className={"status-pill is-" + sAlert.level}>
                                      {sAlert.label}
                                    </span>
                                  )}
                                </div>
                                {!isWeighted(p) && split.boxSize > 1 && (
                                  <small>
                                    {split.boxes} صندوق
                                    {split.loose ? ` + ${split.loose} ق` : ""} (×
                                    {split.boxSize})
                                  </small>
                                )}
                              </div>
                            </td>
                            <td>
                              <div className="cell-stack">
                                <strong>
                                  {formatQty(getEffectiveMinStock(p, db), p.unit)}
                                </strong>
                                <small>
                                  {p.minStock !== undefined ? "مخصص" : "عام"}
                                </small>
                              </div>
                            </td>
                            <td>
                              <div className="cell-stack">
                                {p.expiryDate ? (
                                  <span dir="ltr">{p.expiryDate}</span>
                                ) : (
                                  <small>—</small>
                                )}
                                {eAlert.level === "expired" && (
                                  <span className="status-pill is-expired">
                                    {eAlert.label}
                                  </span>
                                )}
                                {eAlert.level === "soon" && (
                                  <span className="status-pill is-soon">
                                    {eAlert.label}
                                  </span>
                                )}
                                {eAlert.level === "ok" && (
                                  <span className="status-pill is-ok">صالح</span>
                                )}
                              </div>
                            </td>
                            <td>
                              <div className="cell-stack">
                                <strong>
                                  {getEffectiveExpiryAlertDays(p, db)} يوم
                                </strong>
                                <small>
                                  {p.expiryAlertDays !== undefined ? "مخصص" : "عام"}
                                </small>
                              </div>
                            </td>
                            <td>
                              <button className="green" onClick={() => openEdit(p)}>
                                <Pencil />
                                تعديل الرصيد
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>المنتج</th>
                        <th>التصنيف</th>
                        <th>سعر البيع</th>
                        <th>المخزون</th>
                        <th>سريع</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedProducts.map((p) => {
                        const weighted = isWeighted(p);
                        const sAlert = getStockAlert(p, db);
                        const eAlert = getExpiryAlert(p, db);
                        const hasIssue =
                          sAlert.level !== "ok" ||
                          eAlert.level === "expired" ||
                          eAlert.level === "soon";
                        return (
                          <tr
                            key={p.id}
                            className={
                              eAlert.level === "expired" || sAlert.level === "out"
                                ? "row-danger"
                                : eAlert.level === "soon" || sAlert.level === "low"
                                  ? "row-warn"
                                  : ""
                            }
                          >
                            <td>
                              <button
                                type="button"
                                className="product-row-btn"
                                onClick={() => setDetailProduct(p)}
                                title="عرض تفاصيل المنتج"
                              >
                                <Photo p={p} />
                                <div className="cell-stack">
                                  <div className="flex items-center gap-2">
                                    <strong>{p.name}</strong>
                                    {weighted && (
                                      <span className="weight-chip">كجم</span>
                                    )}
                                    {!weighted && p.boxSize && p.boxSize > 1 && (
                                      <span className="mini-box-pill">
                                        صندوق ×{p.boxSize}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </button>
                            </td>
                            <td>{getCategoryName(db, p.cat)}</td>
                            <td>
                              <strong className="green">
                                {money(p.price)}
                                {weighted && <small> /كجم</small>}
                              </strong>
                            </td>
                            <td>
                              <div className="cell-stack">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <strong
                                    className={sAlert.level !== "ok" ? "red" : ""}
                                  >
                                    {weighted
                                      ? formatQty(p.stock, "weight")
                                      : `${p.stock} ق`}
                                  </strong>
                                  {sAlert.level !== "ok" && (
                                    <span
                                      className={"status-pill is-" + sAlert.level}
                                    >
                                      {sAlert.level === "out" ? "نافد" : "منخفض"}
                                    </span>
                                  )}
                                  {eAlert.level === "expired" && (
                                    <span className="status-pill is-expired">
                                      منتهي
                                    </span>
                                  )}
                                  {eAlert.level === "soon" && (
                                    <span className="status-pill is-soon">
                                      {eAlert.label}
                                    </span>
                                  )}
                                </div>
                                {!hasIssue && p.expiryDate && (
                                  <small dir="ltr">{p.expiryDate}</small>
                                )}
                              </div>
                            </td>
                            <td>
                              <button
                                type="button"
                                className={
                                  "quick-toggle" + (p.quick ? " starred" : "")
                                }
                                title={
                                  p.quick
                                    ? "إزالة من القائمة السريعة"
                                    : "إضافة إلى القائمة السريعة"
                                }
                                aria-label={
                                  p.quick
                                    ? "إزالة من القائمة السريعة"
                                    : "إضافة إلى القائمة السريعة"
                                }
                                aria-pressed={Boolean(p.quick)}
                                onClick={() => toggleQuick(p)}
                              >
                                <Star
                                  size={19}
                                  fill={p.quick ? "currentColor" : "none"}
                                />
                              </button>
                            </td>
                            <td>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  className="row-action-btn"
                                  onClick={() => setDetailProduct(p)}
                                >
                                  <Eye size={16} />
                                  تفاصيل
                                </button>
                                <button
                                  type="button"
                                  className="row-action-btn is-edit"
                                  title="تعديل"
                                  onClick={() => openEdit(p)}
                                >
                                  <Pencil size={15} />
                                  تعديل
                                </button>
                                <button
                                  type="button"
                                  className="mini-icon-btn red"
                                  title="حذف"
                                  onClick={() => ask(p)}
                                >
                                  <Trash2 size={16} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
              <PaginationBar
                page={currentPage}
                pageSize={pageSize}
                totalItems={activeTableTotal}
                loading={page === 1 && desktop && archiveLoading}
                unitLabel={
                  page === 1
                    ? "فاتورة"
                    : expensesPage
                      ? "مصروف"
                      : mode === "سجل الحركات"
                        ? "حركة"
                        : "صنف"
                }
                onPageChange={setCurrentPage}
                onPageSizeChange={(sz) => {
                  setPageSize(sz);
                  setCurrentPage(1);
                }}
              />
            </>
          )}
        </>
      )}

      {detailProduct && (() => {
        const dp = db.products.find((x) => x.id === detailProduct.id) ?? detailProduct;
        const dpWeighted = isWeighted(dp);
        const dpSplit = splitStock(dp.stock, dp.boxSize);
        const dpMargins = getProductMargins(dp);
        const dpBoxCost = getEffectiveBoxCost(dp);
        const dpBoxPrice = getEffectiveBoxPrice(dp);
        const dpStockAlert = getStockAlert(dp, db);
        const dpExpiryAlert = getExpiryAlert(dp, db);
        return (
          <div
            className="overlay"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setDetailProduct(null);
            }}
          >
            <div className="dialog dialog-wizard">
              <div className="heading">
                <div className="detail-head">
                  <div className="detail-photo">
                    <Photo p={dp} />
                  </div>
                  <div className="detail-title">
                    <h2>{dp.name}</h2>
                    <div className="detail-tags">
                      <span className="status-pill is-none">
                        {getCategoryName(db, dp.cat)}
                      </span>
                      <span className={dpWeighted ? "weight-chip" : "mini-box-pill"}>
                        {dpWeighted ? "بالوزن (كجم)" : "قطعة / صندوق"}
                      </span>
                      {dp.quick && (
                        <span className="badge-star-inline">
                          <Star size={11} fill="currentColor" />
                          سريع
                        </span>
                      )}
                      <small dir="ltr">
                        {dp.code ? `باركود: ${dp.code}` : "بدون باركود"}
                      </small>
                    </div>
                  </div>
                </div>
                <button type="button" onClick={() => setDetailProduct(null)}>
                  <X />
                </button>
              </div>

              <div className="detail-grid">
                <div className="detail-card">
                  <small>المخزون المتوفر</small>
                  <div className="flex items-center gap-2 flex-wrap">
                    <b className={dpStockAlert.level !== "ok" ? "red" : ""}>
                      {formatQty(dp.stock, dp.unit)}
                    </b>
                    <span className={"status-pill is-" + dpStockAlert.level}>
                      {dpStockAlert.label}
                    </span>
                  </div>
                  {!dpWeighted && dpSplit.boxSize > 1 && (
                    <small>
                      {dpSplit.boxes} صندوق
                      {dpSplit.loose ? ` + ${dpSplit.loose} قطعة` : ""} (الصندوق ×
                      {dpSplit.boxSize})
                    </small>
                  )}
                  <small>
                    حد التنبيه: {formatQty(getEffectiveMinStock(dp, db), dp.unit)}{" "}
                    ({dp.minStock !== undefined ? "مخصص" : "عام"})
                  </small>
                </div>

                <div className="detail-card">
                  <small>الصلاحية والتنبيه</small>
                  <div className="flex items-center gap-2 flex-wrap">
                    <b dir="ltr">{dp.expiryDate || "غير محددة"}</b>
                    {dpExpiryAlert.level !== "none" && (
                      <span className={"status-pill is-" + dpExpiryAlert.level}>
                        {dpExpiryAlert.level === "ok"
                          ? "ساري"
                          : dpExpiryAlert.label}
                      </span>
                    )}
                  </div>
                  <small>
                    التنبيه قبل: {getEffectiveExpiryAlertDays(dp, db)} يوم (
                    {dp.expiryAlertDays !== undefined ? "مخصص" : "عام"})
                  </small>
                </div>
              </div>

              <div
                className={
                  !dpWeighted && dp.boxSize && dp.boxSize >= 1 && dpMargins.box
                    ? "pricing-columns"
                    : ""
                }
              >
                <div className="pricing-card">
                  <div className="pricing-card-title">
                    <strong>
                      {dpWeighted ? "تسعير الكيلو (د.ل/كجم)" : "تسعير القطعة"}
                    </strong>
                    <MarginBadge margin={dpMargins.piece} />
                  </div>
                  <div className="detail-price-rows">
                    <span>
                      سعر الشراء: <b>{money(dp.cost)}</b>
                    </span>
                    <span>
                      سعر البيع: <b className="green">{money(dp.price)}</b>
                    </span>
                  </div>
                  <MarginCard
                    label={dpWeighted ? "هامش ربح الكيلو" : "هامش ربح القطعة"}
                    margin={dpMargins.piece}
                  />
                </div>

                {!dpWeighted &&
                  dp.boxSize &&
                  dp.boxSize >= 1 &&
                  dpBoxCost &&
                  dpBoxPrice &&
                  dpMargins.box && (
                    <div className="pricing-card">
                      <div className="pricing-card-title">
                        <strong>تسعير الصندوق (×{dp.boxSize})</strong>
                        <MarginBadge margin={dpMargins.box} />
                      </div>
                      <div className="detail-price-rows">
                        <span>
                          سعر الشراء: <b>{money(dpBoxCost.value)}</b>
                        </span>
                        <span>
                          سعر البيع:{" "}
                          <b className="green">{money(dpBoxPrice.value)}</b>
                        </span>
                      </div>
                      <MarginCard
                        label="هامش ربح الصندوق"
                        margin={dpMargins.box}
                        derivedNote={
                          dpBoxCost.derived || dpBoxPrice.derived
                            ? "يشمل قيمة مشتقة تلقائياً"
                            : undefined
                        }
                      />
                    </div>
                  )}
              </div>

              <div className="dialog-footer">
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    setDetailProduct(null);
                    openEdit(dp, 1);
                  }}
                >
                  <Pencil size={17} />
                  تعديل المنتج
                </button>
                {admin && <button type="button" className="secondary" onClick={()=>{
                  setDetailProduct(null);
                  showLabels({productId:dp.id});
                }}><Barcode size={18}/>طباعة ملصق</button>}
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setDetailProduct(null)}
                >
                  إغلاق
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {edit && (
        <div
          data-scan={inventory ? undefined : "product"}
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) set(null);
          }}
        >
          <form
            className={"dialog " + (inventory ? "dialog-medium" : "dialog-wizard")}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!inventory && wizardStep < 3) {
                goToWizardStep((wizardStep + 1) as 1 | 2 | 3);
                return;
              }
              submit();
            }}
          >
            <div className="heading">
              <div className="flex items-center gap-3 flex-wrap">
                <h2>
                  {inventory
                    ? `تعديل الرصيد: ${edit.name}`
                    : edit.id
                      ? `تعديل: ${edit.name}`
                      : draftIsWeight
                        ? "إضافة صنف بالوزن (كجم)"
                        : "إضافة منتج (قطعة / صندوق)"}
                </h2>
                {!inventory && (
                  <span className={draftIsWeight ? "weight-chip" : "mini-box-pill"}>
                    {draftIsWeight ? (
                      <>
                        <Scale size={12} />
                        بالوزن
                      </>
                    ) : (
                      <>
                        <Box size={12} />
                        قطعة / صندوق
                      </>
                    )}
                  </span>
                )}
              </div>
              <button type="button" onClick={() => set(null)}>
                <X />
              </button>
            </div>

            {inventory ? (
              <>
                <div className="dialog-section">
                  <p className="muted-line">
                    الرصيد الحالي:{" "}
                    <strong>
                      {formatQty(edit.stock, edit.unit)}
                      {!isWeighted(edit) && edit.boxSize && edit.boxSize > 1
                        ? ` (${splitStock(edit.stock, edit.boxSize).boxes} صندوق + ${splitStock(edit.stock, edit.boxSize).loose} ق • الصندوق ×${edit.boxSize})`
                        : ""}
                    </strong>
                  </p>
                  <label>
                    نوع الحركة
                    <select
                      value={draft.reason === "تالف" ? "تالف" : "توريد"}
                      onChange={(e) => updateDraft({ reason: e.target.value })}
                    >
                      <option>توريد</option>
                      {admin && <option>تالف</option>}
                    </select>
                    {draft.reason === "تالف" && <small>أدخل الرصيد المتبقي. يُسجّل الفرق كهالك دون تعديل إعدادات الصنف.</small>}
                  </label>
                  <div className={!draftIsWeight && draftBoxSize > 1 ? "grid-3" : ""}>
                    {!draftIsWeight && draftBoxSize > 1 && (
                      <>
                        <label>
                          عدد الصناديق
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={draft.boxes}
                            onChange={(e) =>
                              onBoxesOrLooseChange(e.target.value, draft.loose)
                            }
                          />
                        </label>
                        <label>
                          قطع إضافية (فرط)
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={draft.loose}
                            onChange={(e) =>
                              onBoxesOrLooseChange(draft.boxes, e.target.value)
                            }
                          />
                        </label>
                      </>
                    )}
                    <label>
                      {draftIsWeight
                        ? "الرصيد النهائي (كجم)"
                        : "الرصيد النهائي (إجمالي القطع)"}
                      <input
                        type="number"
                        min="0"
                        step={draftIsWeight ? "0.001" : "1"}
                        required
                        value={draft.stock}
                        onChange={(e) => onTotalStockChange(e.target.value)}
                      />
                    </label>
                  </div>
                </div>
                {admin && <div className="dialog-section">
                  <h3>
                    <CalendarClock size={16} />
                    الصلاحية وحدود التنبيه
                  </h3>
                  <div className="grid-3">
                    <label>
                      تاريخ الصلاحية
                      <input
                        type="date"
                        value={draft.expiryDate}
                        onChange={(e) =>
                          updateDraft({ expiryDate: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      {draftIsWeight ? "حد الرصيد (كجم)" : "حد الرصيد (قطعة)"}
                      <input
                        type="number"
                        min="0"
                        step={draftIsWeight ? "0.001" : "1"}
                        placeholder={`عام (${thresholds.lowStockThreshold})`}
                        value={draft.minStock}
                        onChange={(e) =>
                          updateDraft({ minStock: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      أيام تنبيه الصلاحية
                      <input
                        type="number"
                        min="0"
                        step="1"
                        placeholder={`عام (${thresholds.expiryAlertDays})`}
                        value={draft.expiryAlertDays}
                        onChange={(e) =>
                          updateDraft({ expiryAlertDays: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  <div className="preview-pills">
                    <span className={"status-pill is-" + draftStockAlert.level}>
                      الرصيد: {draftStockAlert.label}
                    </span>
                    {draftExpiryAlert.level !== "none" && (
                      <span className={"status-pill is-" + draftExpiryAlert.level}>
                        الصلاحية: {draftExpiryAlert.label}
                      </span>
                    )}
                  </div>
                </div>}
                <div className="dialog-footer">
                  <button type="submit" className="primary">
                    حفظ التغييرات
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => set(null)}
                  >
                    إلغاء
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="wizard-steps">
                  {(
                    [
                      [1, "البيانات الأساسية"],
                      [2, "السعر والمخزون"],
                      [3, "الصلاحية والتنبيهات"],
                    ] as const
                  ).map(([stepNum, label]) => (
                    <button
                      key={stepNum}
                      type="button"
                      className={
                        "wizard-step" +
                        (wizardStep === stepNum
                          ? " is-current"
                          : wizardStep > stepNum
                            ? " is-done"
                            : "")
                      }
                      onClick={() => setWizardStep(stepNum)}
                    >
                      <em>{wizardStep > stepNum ? <Check size={14} /> : stepNum}</em>
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                {wizardStep === 1 && (
                  <div className="wizard-panel">
                    <label>
                      اسم المنتج
                      <input
                        autoFocus
                        required
                        placeholder={
                          draftIsWeight
                            ? "مثال: تفاح أخضر، بزار، جبن..."
                            : "مثال: حليب كامل الدسم 1 لتر"
                        }
                        value={draft.name}
                        onChange={(e) => updateDraft({ name: e.target.value })}
                      />
                    </label>
                    <label>
                      <div className="field-label-row">
                        <span>الباركود (اختياري للأصناف السريعة)</span>
                        <span
                          className={
                            "scan-indicator" + (scanFlash ? " is-flash" : "")
                          }
                        >
                          <ScanBarcode size={13} />
                          {scanFlash ? "تم التقاط الكود ✓" : "المسح التلقائي مفعّل"}
                        </span>
                      </div>
                      <div className="barcode-input-wrap">
                        <input
                          ref={barcodeInputRef}
                          placeholder="امسح بالسكانر من أي مكان بالنافذة..."
                          value={draft.code}
                          onChange={(e) =>
                            updateDraft({ code: e.target.value })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.preventDefault();
                          }}
                        />
                        <button
                          type="button"
                          className="scan-focus-btn"
                          title="التركيز على حقل الباركود للمسح"
                          onClick={() => {
                            barcodeInputRef.current?.focus();
                            barcodeInputRef.current?.select();
                          }}
                        >
                          <ScanBarcode size={18} />
                        </button>
                        {!draft.code.trim() && <GenerateCode db={db} change={code=>updateDraft({code})} notify={notify}/>}
                      </div>
                    </label>
                    <div className="grid-2">
                      <label>
                        <div className="field-label-row">
                          <span>التصنيف</span>
                          <button
                            type="button"
                            className="inline-link-btn"
                            onClick={() => {
                              setEditingCatId(null);
                              setNewCatName("");
                              setInlineCatOpen((v) => !v);
                            }}
                          >
                            <Tag size={13} />
                            {inlineCatOpen ? "إخفاء الإدارة" : "إضافة / حذف"}
                          </button>
                        </div>
                        <select
                          value={
                            storeCategories.some((c) => c.id === draft.cat)
                              ? draft.cat
                              : 0
                          }
                          onChange={(e) =>
                            updateDraft({ cat: Number(e.target.value) })
                          }
                        >
                          <option value={0}>بدون تصنيف</option>
                          {storeCategories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        صورة المنتج (اختياري)
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            const im = new Image();
                            im.onload = () => {
                              const canvas = document.createElement("canvas");
                              const r = Math.min(
                                1,
                                320 / Math.max(im.width, im.height),
                              );
                              canvas.width = im.width * r;
                              canvas.height = im.height * r;
                              canvas
                                .getContext("2d")!
                                .drawImage(
                                  im,
                                  0,
                                  0,
                                  canvas.width,
                                  canvas.height,
                                );
                              updateDraft({
                                pic: canvas.toDataURL("image/webp", 0.85),
                              });
                              URL.revokeObjectURL(im.src);
                            };
                            im.src = URL.createObjectURL(f);
                          }}
                        />
                      </label>
                    </div>
                    {inlineCatOpen && renderCategoryManager()}
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={draft.quick}
                        onChange={(e) =>
                          updateDraft({ quick: e.target.checked })
                        }
                      />
                      إظهار في القائمة السريعة ("سريع")
                    </label>
                  </div>
                )}

                {wizardStep === 2 && (
                  <div className="wizard-panel">
                    <div className="grid-2">
                      <label>
                        {draftIsWeight
                          ? "سعر شراء الكيلو (د.ل/كجم)"
                          : "سعر شراء القطعة (التكلفة)"}
                        <input
                          autoFocus
                          type="number"
                          min="0"
                          step="0.000001"
                          required
                          value={draft.cost}
                          onChange={(e) =>
                            updateDraft({ cost: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        <div className="field-label-row">
                          <span>
                            {draftIsWeight
                              ? "سعر بيع الكيلو (د.ل/كجم)"
                              : "سعر بيع القطعة"}
                            {!draftIsWeight &&
                              draft.useBox &&
                              draftBoxSize > 0 &&
                              draft.isPieceSalePriceManuallyEdited && (
                                <>
                                  {" "}
                                  <em className="piece-manual-tag">يدوي</em>
                                </>
                              )}
                          </span>
                          {!draftIsWeight &&
                            draft.useBox &&
                            draftBoxSize > 0 &&
                            draft.isPieceSalePriceManuallyEdited &&
                            (cleanNonNegativeMoney(draft.boxPrice) ?? 0) > 0 && (
                              <button
                                type="button"
                                className="recalc-piece-btn"
                                title="إعادة حساب سعر بيع القطعة = سعر بيع الصندوق ÷ عدد القطع"
                                onClick={resetPieceSaleFromBox}
                              >
                                <RotateCcw size={12} />
                                إعادة حساب من الصندوق
                              </button>
                            )}
                        </div>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          value={draft.price}
                          onChange={(e) =>
                            draftIsWeight
                              ? updateDraft({ price: e.target.value })
                              : onPieceSaleInputChange(e.target.value)
                          }
                        />
                      </label>
                    </div>
                    <MarginCard
                      label={
                        draftIsWeight ? "هامش ربح الكيلو الواحد" : "هامش ربح القطعة"
                      }
                      margin={draftPieceMargin}
                    />

                    {!draftIsWeight && (
                      <label className="check-row box-toggle-row">
                        <input
                          type="checkbox"
                          checked={draft.useBox}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            updateDraft({
                              useBox: checked,
                              ...(checked && !draft.boxSize
                                ? { boxSize: "12" }
                                : {}),
                            });
                          }}
                        />
                        <Box size={17} />
                        <span>هل يُباع / يُخزّن هذا الصنف بالصندوق أيضاً؟</span>
                      </label>
                    )}

                    {!draftIsWeight && draft.useBox ? (
                      <div className="box-step-card">
                        <div className="grid-4">
                          <label>
                            قطع/صندوق
                            <input
                              type="number"
                              min="1"
                              step="1"
                              placeholder="12"
                              value={draft.boxSize}
                              onChange={(e) => onBoxSizeChange(e.target.value)}
                            />
                          </label>
                          <label>
                            عدد الصناديق
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={draft.boxes}
                              onChange={(e) =>
                                onBoxesOrLooseChange(
                                  e.target.value,
                                  draft.loose,
                                )
                              }
                            />
                          </label>
                          <label>
                            قطع فرط
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={draft.loose}
                              onChange={(e) =>
                                onBoxesOrLooseChange(
                                  draft.boxes,
                                  e.target.value,
                                )
                              }
                            />
                          </label>
                          <label>
                            إجمالي القطع
                            <input
                              type="number"
                              min="0"
                              step="1"
                              required
                              value={draft.stock}
                              onChange={(e) =>
                                onTotalStockChange(e.target.value)
                              }
                            />
                          </label>
                        </div>
                        {draftBoxSize > 1 && (
                          <small className="calc-hint">
                            المجموع: {cleanNonNegativeInt(draft.boxes) ?? 0} ×{" "}
                            {draftBoxSize} +{" "}
                            {cleanNonNegativeInt(draft.loose) ?? 0} ={" "}
                            <strong>{draftStockVal} قطعة</strong>
                          </small>
                        )}
                        <div className="grid-2">
                          <label>
                            سعر شراء الصندوق
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              placeholder={
                                draftBoxSize >= 1
                                  ? String(round2(draftCost * draftBoxSize))
                                  : "—"
                              }
                              value={draft.boxCost}
                              onChange={(e) =>
                                onBoxCostInputChange(e.target.value)
                              }
                            />
                            {draftBoxSize > 0 &&
                              (cleanNonNegativeMoney(draft.boxCost) ?? 0) > 0 && (
                                <small className="piece-derived-sub">
                                  تكلفة القطعة تلقائياً: {money(draftCost)}
                                </small>
                              )}
                          </label>
                          <label>
                            سعر بيع الصندوق
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              placeholder={
                                draftBoxSize >= 1
                                  ? String(round2(draftPrice * draftBoxSize))
                                  : "—"
                              }
                              value={draft.boxPrice}
                              onChange={(e) =>
                                onBoxPriceInputChange(e.target.value)
                              }
                            />
                            {draftBoxSize > 0 &&
                              (cleanNonNegativeMoney(draft.boxPrice) ?? 0) > 0 && (
                                <small className="piece-derived-sub">
                                  {draft.isPieceSalePriceManuallyEdited
                                    ? "سعر القطعة مضبوط يدوياً (مستقل)"
                                    : `بيع القطعة المقترح: ${money(draftPrice)}`}
                                </small>
                              )}
                          </label>
                        </div>
                        {draftBoxSize >= 1 && (
                          <div className="derive-row">
                            <button
                              type="button"
                              className="mini-btn"
                              onClick={deriveBoxCostFromPiece}
                            >
                              حساب شراء الصندوق من القطعة
                            </button>
                            <button
                              type="button"
                              className="mini-btn"
                              onClick={deriveBoxPriceFromPiece}
                            >
                              حساب بيع الصندوق من القطعة
                            </button>
                          </div>
                        )}
                        {draftBoxMargin && draftEffBoxCost && draftEffBoxPrice && (
                          <MarginCard
                            label={`هامش ربح الصندوق (×${draftBoxSize})`}
                            margin={draftBoxMargin}
                            derivedNote={
                              draftEffBoxCost.derived || draftEffBoxPrice.derived
                                ? "مشتق تلقائياً من سعر القطعة"
                                : undefined
                            }
                          />
                        )}
                      </div>
                    ) : (
                      <label>
                        {draftIsWeight
                          ? "الوزن المتوفر بالمخزون (كجم)"
                          : "الكمية المتوفرة بالمخزون (قطعة)"}
                        <input
                          type="number"
                          min="0"
                          step={draftIsWeight ? "0.001" : "1"}
                          required
                          value={draft.stock}
                          onChange={(e) => onTotalStockChange(e.target.value)}
                        />
                        {draftIsWeight && (
                          <small>
                            يدعم حتى 3 خانات عشرية (مثال: 0.250 كجم = 250 جم)
                          </small>
                        )}
                      </label>
                    )}
                  </div>
                )}

                {wizardStep === 3 && (
                  <div className="wizard-panel">
                    <small>
                      هذه الخطوة اختيارية — اترك حقول التنبيه فارغة لاستخدام
                      الإعدادات العامة تلقائياً.
                    </small>
                    <label>
                      تاريخ الصلاحية (اختياري)
                      <input
                        type="date"
                        value={draft.expiryDate}
                        onChange={(e) =>
                          updateDraft({ expiryDate: e.target.value })
                        }
                      />
                    </label>
                    <div className="grid-2">
                      <label>
                        {draftIsWeight
                          ? "حد تنبيه الرصيد (كجم)"
                          : "حد تنبيه الرصيد (قطعة)"}
                        <input
                          type="number"
                          min="0"
                          step={draftIsWeight ? "0.001" : "1"}
                          placeholder={`عام (${thresholds.lowStockThreshold})`}
                          value={draft.minStock}
                          onChange={(e) =>
                            updateDraft({ minStock: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        أيام التنبيه قبل انتهاء الصلاحية
                        <input
                          type="number"
                          min="0"
                          step="1"
                          placeholder={`عام (${thresholds.expiryAlertDays})`}
                          value={draft.expiryAlertDays}
                          onChange={(e) =>
                            updateDraft({ expiryAlertDays: e.target.value })
                          }
                        />
                      </label>
                    </div>
                    <div className="preview-pills">
                      <span className={"status-pill is-" + draftStockAlert.level}>
                        الرصيد: {draftStockAlert.label}
                      </span>
                      {draftExpiryAlert.level !== "none" && (
                        <span
                          className={"status-pill is-" + draftExpiryAlert.level}
                        >
                          الصلاحية: {draftExpiryAlert.label}
                        </span>
                      )}
                    </div>
                    {edit.id > 0 && (
                      <button
                        type="button"
                        className="inline-link-btn unit-flip-link"
                        onClick={() =>
                          updateDraft({
                            unit: draftIsWeight ? "piece" : "weight",
                            useBox: false,
                            boxSize: "",
                            boxCost: "",
                            boxPrice: "",
                          })
                        }
                      >
                        تغيير نوع الصنف إلى{" "}
                        {draftIsWeight ? "قطعة / صندوق" : "بالوزن (كجم)"}
                      </button>
                    )}
                  </div>
                )}

                <div className="dialog-footer wizard-footer">
                  {wizardStep > 1 ? (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        setWizardStep((wizardStep - 1) as 1 | 2 | 3)
                      }
                    >
                      السابق
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => set(null)}
                    >
                      إلغاء
                    </button>
                  )}

                  {edit.id > 0 && wizardStep < 3 && (
                    <button
                      type="button"
                      className="secondary green-outline"
                      onClick={submit}
                    >
                      حفظ التعديلات
                    </button>
                  )}

                  {wizardStep < 3 ? (
                    <button
                      key="wizard-next-step"
                      type="button"
                      className="primary"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        goToWizardStep((wizardStep + 1) as 1 | 2 | 3);
                      }}
                    >
                      التالي:{" "}
                      {wizardStep === 1 ? "السعر والمخزون" : "الصلاحية والتنبيهات"}
                    </button>
                  ) : (
                    <button
                      key="wizard-save-submit"
                      type="submit"
                      className="primary"
                    >
                      <Check size={17} />
                      {edit.id ? "حفظ التغييرات" : "حفظ وإضافة المنتج"}
                    </button>
                  )}
                </div>
              </>
            )}
          </form>
        </div>
      )}

      {bulkOpen && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setBulkOpen(false);
          }}
        >
          <form
            className="dialog"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const lowVal =
                cleanNonNegativeInt(f.get("lowStockThreshold")) ??
                thresholds.lowStockThreshold;
              const expVal =
                cleanNonNegativeInt(f.get("expiryAlertDays")) ??
                thresholds.expiryAlertDays;
              saveGlobalThresholds(lowVal, expVal, f.has("applyAll"));
            }}
          >
            <div className="heading">
              <h2>إعدادات التنبيه العامة</h2>
              <button type="button" onClick={() => setBulkOpen(false)}>
                <X />
              </button>
            </div>
            <label>
              الحد الأدنى الافتراضي للرصيد (قطعة)
              <input
                type="number"
                min="0"
                step="1"
                required
                name="lowStockThreshold"
                defaultValue={thresholds.lowStockThreshold}
              />
            </label>
            <label>
              أيام التنبيه الافتراضية قبل انتهاء الصلاحية
              <input
                type="number"
                min="0"
                step="1"
                required
                name="expiryAlertDays"
                defaultValue={thresholds.expiryAlertDays}
              />
            </label>
            <label className="check-row">
              <input type="checkbox" name="applyAll" />
              تطبيق جماعي على جميع الأصناف (استبدال الحدود الفردية المخصصة)
            </label>
            <small>
              بدون تفعيل الخيار أعلاه، تُطبَّق القيم فقط على الأصناف التي ليس
              لها حد مخصص.
            </small>
            <button type="submit" className="primary">
              حفظ وتطبيق
            </button>
          </form>
        </div>
      )}

      {expenseEdit && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setExpenseEdit(null);
          }}
        >
          <form
            className="dialog"
            onSubmit={(e) => {
              e.preventDefault();
              submitExpense();
            }}
          >
            <div className="heading">
              <h2>{expenseEdit.id ? "تعديل مصروف" : "إضافة مصروف جديد"}</h2>
              <button type="button" onClick={() => setExpenseEdit(null)}>
                <X />
              </button>
            </div>
            <label>
              العنوان / البيان
              <input
                autoFocus
                required
                placeholder="مثال: فاتورة كهرباء، إيجار، نقل..."
                value={expenseEdit.title}
                onChange={(e) =>
                  setExpenseEdit({ ...expenseEdit, title: e.target.value })
                }
              />
            </label>
            <div className="grid-2">
              <label>
                المبلغ (د.ل)
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={expenseEdit.amount}
                  onChange={(e) =>
                    setExpenseEdit({ ...expenseEdit, amount: e.target.value })
                  }
                />
              </label>
              <label>
                التاريخ
                <input
                  type="date"
                  required
                  value={expenseEdit.date}
                  onChange={(e) =>
                    setExpenseEdit({ ...expenseEdit, date: e.target.value })
                  }
                />
              </label>
            </div>
            <label>
              التصنيف
              <select
                value={expenseEdit.category}
                onChange={(e) =>
                  setExpenseEdit({ ...expenseEdit, category: e.target.value })
                }
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label>
              ملاحظات (اختياري)
              <input
                placeholder="تفاصيل إضافية إن وجدت"
                value={expenseEdit.note}
                onChange={(e) =>
                  setExpenseEdit({ ...expenseEdit, note: e.target.value })
                }
              />
            </label>
            <button type="submit" className="primary">
              {expenseEdit.id ? "حفظ التعديل" : "إضافة المصروف"}
            </button>
          </form>
        </div>
      )}

      {restorePreview && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) setRestorePreview(null);
          }}
        >
          <div className="dialog">
            <div className="heading">
              <h2>تحذير: تأكيد استعادة نسخة احتياطية</h2>
              <button
                type="button"
                disabled={working}
                onClick={() => setRestorePreview(null)}
              >
                <X />
              </button>
            </div>
            <div className="status-banner is-error">
              سيتم استبدال جميع البيانات الحالية بالنسخة الاحتياطية المختارة.
              سيأخذ البرنامج نسخة أمان تلقائية من بياناتك الحالية قبل الاستبدال.
            </div>
            <div className="restore-meta">
              <div>
                <small>اسم الملف</small>
                <b dir="ltr">{restorePreview.fileName}</b>
              </div>
              <div>
                <small>اسم الفاتورة</small>
                <b>{restorePreview.name}</b>
              </div>
              <div>
                <small>عدد المنتجات</small>
                <b>{restorePreview.productsCount}</b>
              </div>
              <div>
                <small>الفواتير / المصروفات</small>
                <b>
                  {restorePreview.salesCount} / {restorePreview.expensesCount}
                </b>
              </div>
            </div>
            <button
              type="button"
              className="primary danger"
              disabled={working}
              onClick={confirmRestoreBackup}
            >
              {working ? backupStep || "جاري تجهيز الاستعادة…" : "تأكيد الاستعادة واستبدال البيانات"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={working}
              onClick={() => setRestorePreview(null)}
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {catModalOpen && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setCatModalOpen(false);
          }}
        >
          <div className="dialog dialog-medium">
            <div className="heading">
              <h2>إدارة التصنيفات</h2>
              <button type="button" onClick={() => setCatModalOpen(false)}>
                <X />
              </button>
            </div>
            <small>
              أضف تصنيفات جديدة أو عدّل أسماءها أو احذفها. الأصناف التابعة
              لتصنيف محذوف تتحول تلقائياً إلى "بدون تصنيف".
            </small>
            {renderCategoryManager()}
            <button
              type="button"
              className="secondary"
              onClick={() => setCatModalOpen(false)}
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {confirm && (
        <div className="overlay">
          <div className="dialog">
            <h2>
              {"items" in confirm
                ? "إلغاء الفاتورة وإرجاع الكميات للمخزون؟"
                : "amount" in confirm
                  ? `حذف المصروف "${confirm.title}" (${money(confirm.amount)})؟`
                  : "إزالة " + confirm.name + " من قائمة المنتجات؟"}
            </h2>
            {"items" in confirm && (() => {
              const tender = refundTender(confirm, 0, db.debtPayments);
              return <p>يُخصم من الوردية الحالية {money(tender.cash)} نقداً و{money(tender.card)} بالبطاقة. تأكد من رد المبلغ للزبون.</p>;
            })()}
            <button className="primary danger" disabled={working} onClick={remove}>
              تأكيد
            </button>
            <button className="secondary" onClick={() => ask(null)}>
              رجوع
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
