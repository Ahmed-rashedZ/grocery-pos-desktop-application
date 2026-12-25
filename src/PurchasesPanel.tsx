import { useEffect, useMemo, useRef, useState } from "react";
import {
  Truck,
  Plus,
  Minus,
  Trash2,
  X,
  Banknote,
  CreditCard,
  CheckCircle2,
  Search,
  ScanBarcode,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Pencil,
  PackagePlus,
  Layers,
  AlertCircle,
  RotateCcw,
  Printer,
} from "lucide-react";
import {
  applyBoxPricingChange,
  calcPieceFromBox,
  formatPriceInput,
  inferManualPiecePriceFlag,
} from "./utils/boxPricing";
import {
  Product,
  PurchaseInvoice,
  PurchaseItem,
  Store,
  STORE_STORAGE_KEY,
  api,
  dateText,
  demo,
  desktop,
  getStoreCategories,
  money,
  round,
} from "./data";
import { calcMargin, getStoreThresholds, migrateStore } from "./utils/inventory";
import { todayISO } from "./utils/expenses";
import { TouchKeyboardButton } from "./TouchKeyboard";
import PaginationBar from "./PaginationBar";
import ExportMenu from "./ExportMenu";
import {
  buildExportFileName,
  exportRowsFile,
  formatPurchasesExport,
  type ExportFormat,
} from "./utils/exportData";
import {
  formatQty,
  isWeighted,
  milliToQty,
  qtyToMilli,
  roundQty,
} from "./utils/weight";
import {
  buildPurchaseItem,
  calcPurchaseTotals,
  createPurchaseInStore,
  createQuickProductInStore,
  defaultSalePriceFor,
  getPurchaseReconciliation,
  getPurchaseRemaining,
  payPurchaseSupplierInStore,
  summarizePurchasesInRange,
  updatePurchaseInStore,
} from "./utils/purchases";

type Props = {
  db: Store;
  user: string;
  onUpdateStore: (next: Store) => void;
  notify: (t: string) => void;
};

type DraftLine = PurchaseItem & {
  costEntered: number;
  saleEntered: number;
  unitSaleEntered: number;
  isPieceSalePriceManuallyEdited: boolean;
};

type PayMode = "cash" | "credit" | "split";

function defaultModeFor(p: Product): "piece" | "box" | "weight" {
  if (isWeighted(p)) return "weight";
  if (p.boxSize && p.boxSize > 1) return "box";
  return "piece";
}

function defaultCostFor(p: Product, mode: "piece" | "box" | "weight"): number {
  if (mode === "box" && p.boxSize && p.boxSize > 1) {
    return round(p.boxCost || p.cost * p.boxSize || 0);
  }
  return round(p.cost || 0);
}

function modeLabel(mode: "piece" | "box" | "weight", boxSize?: number): string {
  if (mode === "weight") return "كجم";
  if (mode === "box" && boxSize && boxSize > 1) return `صندوق ×${boxSize}`;
  return "قطعة";
}

function toDraftLine(
  p: Product,
  mode: "piece" | "box" | "weight",
  qty: number,
  costEntered: number,
  saleEntered: number,
  unitSaleOverride?: number,
  manualPieceFlag?: boolean,
): DraftLine {
  const effectiveBoxSize =
    !isWeighted(p) && mode === "box" && p.boxSize && p.boxSize > 1 ? p.boxSize : 0;
  const resolvedUnitSale =
    effectiveBoxSize > 1
      ? unitSaleOverride !== undefined
        ? round(Math.max(0, unitSaleOverride))
        : manualPieceFlag
          ? round(Math.max(0, p.price || 0))
          : calcPieceFromBox(saleEntered, effectiveBoxSize) ?? 0
      : round(Math.max(0, saleEntered));
  const isManual =
    effectiveBoxSize > 1
      ? manualPieceFlag !== undefined
        ? manualPieceFlag
        : inferManualPiecePriceFlag(saleEntered, effectiveBoxSize, resolvedUnitSale)
      : false;
  const built = buildPurchaseItem(
    p,
    mode,
    qty,
    costEntered,
    saleEntered,
    effectiveBoxSize > 1 ? resolvedUnitSale : undefined,
  );
  return {
    ...built,
    costEntered: round(Math.max(0, costEntered)),
    saleEntered: built.salePriceEntered ?? round(Math.max(0, saleEntered)),
    unitSaleEntered: resolvedUnitSale,
    isPieceSalePriceManuallyEdited: isManual,
  };
}

export default function PurchasesPanel({
  db,
  user,
  onUpdateStore,
  notify,
}: Props) {
  // Modal open & mode state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingInv, setEditingInv] = useState<PurchaseInvoice | null>(null);
  const [step, setStep] = useState<1 | 2>(1);

  // Step 1: Supplier, Invoice, Expected Total & Payment info
  const [supplierName, setSupplierName] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invDate, setInvDate] = useState(() => todayISO());
  const [supplierTotal, setSupplierTotal] = useState("");
  const [payMode, setPayMode] = useState<PayMode>("cash");
  const [payMethod, setPayMethod] = useState<"cash" | "card">("cash");
  const [splitCash, setSplitCash] = useState("");
  const [splitCard, setSplitCard] = useState("");
  const [fromDrawer, setFromDrawer] = useState(false);
  const [note, setNote] = useState("");
  const [extraOpen, setExtraOpen] = useState(false);

  // Step 2: Invoice items & search/scanner
  const [items, setItems] = useState<DraftLine[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [showCatalog, setShowCatalog] = useState(false);
  const [lastAddedHint, setLastAddedHint] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Quick New Product Modal state + hardware barcode auto-capture refs
  const [qpOpen, setQpOpen] = useState(false);
  const [qpName, setQpName] = useState("");
  const [qpCode, setQpCode] = useState("");
  const [qpCat, setQpCat] = useState<number>(0);
  const [qpUnitKind, setQpUnitKind] = useState<"piece" | "box" | "weight">("piece");
  const [qpBoxSize, setQpBoxSize] = useState("12");
  const [qpCost, setQpCost] = useState("");
  const [qpPrice, setQpPrice] = useState("");
  const [qpPieceCost, setQpPieceCost] = useState("");
  const [qpPiecePrice, setQpPiecePrice] = useState("");
  const [qpIsPieceSaleManual, setQpIsPieceSaleManual] = useState(false);
  const [qpMinStock, setQpMinStock] = useState("");
  const [qpExpiryDate, setQpExpiryDate] = useState("");
  const [qpExpiryDays, setQpExpiryDays] = useState("");
  const [qpError, setQpError] = useState("");
  const [qpSaving, setQpSaving] = useState(false);
  const [qpScanFlash, setQpScanFlash] = useState(false);
  const qpBarcodeRef = useRef<HTMLInputElement | null>(null);
  const qpNameRef = useRef<HTMLInputElement | null>(null);
  const qpNameSnapRef = useRef("");

  // Supplier payment modal
  const [payingInv, setPayingInv] = useState<PurchaseInvoice | null>(null);
  const [supPayAmount, setSupPayAmount] = useState("");
  const [supPayMethod, setSupPayMethod] = useState<"cash" | "card">("cash");
  const [supPayFromDrawer, setSupPayFromDrawer] = useState(false);
  const [supPayNote, setSupPayNote] = useState("");

  // Shared error / busy state + incomplete invoice save confirmation
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [confirmMismatchOpen, setConfirmMismatchOpen] = useState(false);

  // List filter, search, pagination & printing
  const [listFilter, setListFilter] = useState<"all" | "credit" | "paid">("all");
  const [listQuery, setListQuery] = useState("");
  const [purPage, setPurPage] = useState(1);
  const [purPageSize, setPurPageSize] = useState(20);
  const [printingInv, setPrintingInv] = useState<PurchaseInvoice | null>(null);
  const listSearchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onAfterPrint = () => {
      document.body.classList.remove("printing-purchase");
      setPrintingInv(null);
    };
    window.addEventListener("afterprint", onAfterPrint);
    return () => {
      window.removeEventListener("afterprint", onAfterPrint);
      document.body.classList.remove("printing-purchase");
    };
  }, []);

  function printPurchaseInvoice(inv: PurchaseInvoice) {
    setPrintingInv(inv);
    document.body.classList.add("printing-purchase");
    window.setTimeout(() => {
      window.print();
      window.setTimeout(() => {
        document.body.classList.remove("printing-purchase");
        setPrintingInv(null);
      }, 1500);
    }, 80);
  }

  useEffect(() => {
    qpNameSnapRef.current = qpName;
  }, [qpName]);

  // Global USB HID barcode scanner auto-capture inside Quick New Product modal
  useEffect(() => {
    if (!qpOpen) return;
    let buf = "";
    let firstTime = 0;
    let lastTime = 0;
    let maxGap = 0;
    let nameSnapshot: string | null = null;
    let flashTimer = 0;

    function resetBurst() {
      buf = "";
      firstTime = 0;
      lastTime = 0;
      maxGap = 0;
      nameSnapshot = null;
    }

    function reportCode(code: string) {
      const dup = db.products.find(
        (a) => !a.hidden && (a.code || "").trim() === code,
      );
      setQpScanFlash(true);
      clearTimeout(flashTimer);
      flashTimer = window.setTimeout(() => setQpScanFlash(false), 2400);
      notify(
        dup
          ? `تنبيه: الباركود (${code}) مسجّل مسبقاً للصنف "${dup.name}"`
          : `تم التقاط الباركود تلقائياً: ${code}`,
      );
      if (dup) {
        setQpError(`الباركود "${code}" مسجّل مسبقاً للصنف "${dup.name}"`);
      } else {
        setQpError("");
      }
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const now = Date.now();
      const target = e.target;
      const isBarcodeInput = target === qpBarcodeRef.current;

      if (e.key === "Enter" || (e.key === "Tab" && buf.length >= 4)) {
        if (isBarcodeInput && e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          const code = (qpBarcodeRef.current?.value ?? "").trim();
          if (code) reportCode(code);
          resetBurst();
          return;
        }

        const gapFromLast = now - lastTime;
        const avgGap =
          buf.length > 1 ? (lastTime - firstTime) / (buf.length - 1) : 999;
        const isScannerBurst =
          buf.length >= 4 &&
          gapFromLast <= 140 &&
          avgGap <= 65 &&
          maxGap <= 120 &&
          /^[!-~]{4,}$/.test(buf);

        if (isScannerBurst) {
          e.preventDefault();
          e.stopPropagation();
          const scanned = buf.trim();
          // Restore name field if the burst leaked into it
          if (target === qpNameRef.current && nameSnapshot !== null) {
            setQpName(nameSnapshot);
          }
          setQpCode(scanned);
          reportCode(scanned);
          qpBarcodeRef.current?.focus();
          requestAnimationFrame(() => qpBarcodeRef.current?.focus());
          resetBurst();
          return;
        }
        resetBurst();
        return;
      }

      if (e.key.length === 1 && !isBarcodeInput) {
        if (/^[!-~]$/.test(e.key)) {
          if (!buf || now - lastTime > 120) {
            buf = e.key;
            firstTime = now;
            lastTime = now;
            maxGap = 0;
            nameSnapshot = qpNameSnapRef.current;
          } else {
            const gap = now - lastTime;
            maxGap = Math.max(maxGap, gap);
            lastTime = now;
            buf += e.key;
          }
        } else {
          resetBurst();
        }
      } else if (!isBarcodeInput && e.key !== "Shift") {
        resetBurst();
      }
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      clearTimeout(flashTimer);
    };
  }, [qpOpen, db.products, notify]);

  const products = useMemo(
    () => db.products.filter((p) => !p.hidden),
    [db.products],
  );
  const productById = useMemo(() => {
    const map = new Map<number, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);
  const categories = useMemo(() => getStoreCategories(db), [db.categories]);
  const thresholds = useMemo(
    () => getStoreThresholds(db),
    [db.lowStockThreshold, db.expiryAlertDays],
  );

  const trimmedQuery = searchTerm.trim().toLowerCase();
  const filteredProducts = useMemo(() => {
    if (!trimmedQuery) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(trimmedQuery) ||
        (p.code && p.code.toLowerCase().includes(trimmedQuery)),
    );
  }, [products, trimmedQuery]);

  const purchases = db.purchases ?? [];
  const allSummary = useMemo(
    () => summarizePurchasesInRange(purchases, {}),
    [purchases],
  );
  const supplierNames = useMemo(() => {
    const s = new Set<string>();
    purchases.forEach((p) => s.add(p.supplierName));
    return Array.from(s);
  }, [purchases]);

  const draftTotals = useMemo(() => calcPurchaseTotals(items), [items]);
  const shortInvoicesCount = useMemo(
    () =>
      purchases.filter((inv) => getPurchaseReconciliation(inv).status === "short")
        .length,
    [purchases],
  );

  const creditPurchasesCount = useMemo(
    () => purchases.filter((inv) => getPurchaseRemaining(inv) > 0.004).length,
    [purchases],
  );

  const paidPurchasesCount = useMemo(
    () => purchases.filter((inv) => getPurchaseRemaining(inv) <= 0.004).length,
    [purchases],
  );

  const filteredPurchases = useMemo(() => {
    const term = listQuery.trim().toLowerCase();
    return purchases.filter((inv) => {
      const rem = getPurchaseRemaining(inv);
      if (listFilter === "credit" && rem <= 0.004) return false;
      if (listFilter === "paid" && rem > 0.004) return false;
      if (!term) return true;
      return (
        inv.invoiceNo.toLowerCase().includes(term) ||
        inv.supplierName.toLowerCase().includes(term) ||
        (inv.supplierPhone && inv.supplierPhone.toLowerCase().includes(term))
      );
    });
  }, [purchases, listFilter, listQuery]);

  useEffect(() => {
    setPurPage(1);
  }, [listFilter, listQuery, purPageSize]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(filteredPurchases.length / purPageSize));
    if (purPage > maxPage) setPurPage(maxPage);
  }, [filteredPurchases.length, purPageSize, purPage]);

  const pagedPurchases = useMemo(
    () =>
      filteredPurchases.slice(
        (purPage - 1) * purPageSize,
        purPage * purPageSize,
      ),
    [filteredPurchases, purPage, purPageSize],
  );

  async function handleExportPurchases(fmt: ExportFormat) {
    const payload = formatPurchasesExport(filteredPurchases);
    await exportRowsFile({
      format: fmt,
      fileName: buildExportFileName("المشتريات", {
        filterLabel:
          listFilter === "credit"
            ? "آجل"
            : listFilter === "paid"
              ? "مدفوعة"
              : undefined,
        ext: fmt,
      }),
      ...payload,
      notify,
    });
  }

  // Expected supplier invoice total reconciliation
  const expectedTotalNum = useMemo(() => {
    const n = Number(supplierTotal);
    return supplierTotal.trim() !== "" && Number.isFinite(n) && n > 0
      ? round(n)
      : null;
  }, [supplierTotal]);

  const reconciliation = useMemo(() => {
    if (expectedTotalNum === null) return null;
    const diff = round(draftTotals.total - expectedTotalNum);
    const status: "match" | "short" | "over" =
      Math.abs(diff) <= 0.004 ? "match" : diff < 0 ? "short" : "over";
    return { expected: expectedTotalNum, diff, status };
  }, [expectedTotalNum, draftTotals.total]);

  const oldUnitsByProduct = useMemo(() => {
    const map = new Map<number, number>();
    if (!editingInv) return map;
    for (const it of editingInv.items) {
      map.set(it.productId, (map.get(it.productId) ?? 0) + qtyToMilli(it.totalUnits));
    }
    return map;
  }, [editingInv]);

  const stagedUnitsByProduct = useMemo(() => {
    const map = new Map<number, number>();
    for (const it of items) {
      map.set(it.productId, (map.get(it.productId) ?? 0) + qtyToMilli(it.totalUnits));
    }
    return map;
  }, [items]);

  const paymentPreview = useMemo(() => {
    const tot = draftTotals.total;
    if (editingInv) {
      const paid = round(editingInv.paid ?? 0);
      return {
        paid,
        cash: round(editingInv.cashPaid ?? 0),
        card: round(editingInv.cardPaid ?? 0),
        remaining: Math.max(0, round(tot - paid)),
        overpaid: tot > 0 && paid > tot + 0.004,
      };
    }
    if (payMode === "cash") {
      return {
        paid: tot,
        cash: payMethod === "cash" ? tot : 0,
        card: payMethod === "card" ? tot : 0,
        remaining: 0,
        overpaid: false,
      };
    }
    if (payMode === "credit") {
      return { paid: 0, cash: 0, card: 0, remaining: tot, overpaid: false };
    }
    const c = Math.max(0, Number(splitCash) || 0);
    const d = Math.max(0, Number(splitCard) || 0);
    const sum = round(c + d);
    return {
      paid: sum,
      cash: round(c),
      card: round(d),
      remaining: Math.max(0, round(tot - sum)),
      overpaid: tot > 0 && Math.round(sum * 100) > Math.round(tot * 100),
    };
  }, [draftTotals.total, editingInv, payMode, payMethod, splitCash, splitCard]);

  function openNewModal(initialPayMode: PayMode = "cash") {
    setEditingInv(null);
    setStep(1);
    setSupplierName("");
    setSupplierPhone("");
    setInvoiceNo("");
    setInvDate(todayISO());
    setSupplierTotal("");
    setPayMode(initialPayMode);
    setPayMethod("cash");
    setSplitCash("");
    setSplitCard("");
    setFromDrawer(false);
    setNote("");
    setExtraOpen(false);
    setItems([]);
    setSearchTerm("");
    setShowCatalog(false);
    setLastAddedHint("");
    setError("");
    setModalOpen(true);
  }

  function openEditModal(inv: PurchaseInvoice) {
    setEditingInv(inv);
    setStep(2);
    setSupplierName(inv.supplierName);
    setSupplierPhone(inv.supplierPhone || "");
    setInvoiceNo(inv.invoiceNo);
    setInvDate(inv.date);
    setSupplierTotal(inv.supplierTotal && inv.supplierTotal > 0 ? String(inv.supplierTotal) : "");
    setPayMode(
      inv.paymentMode ??
      (inv.paymentStatus === "unpaid"
        ? "credit"
        : inv.cardPaid && inv.cashPaid
          ? "split"
          : "cash"),
    );
    setPayMethod(inv.paymentMethod || "cash");
    setSplitCash(inv.cashPaid ? String(inv.cashPaid) : "");
    setSplitCard(inv.cardPaid ? String(inv.cardPaid) : "");
    setNote(inv.note || "");
    setExtraOpen(Boolean(inv.note));
    setSearchTerm("");
    setShowCatalog(false);
    setLastAddedHint("");
    setError("");

    const loaded: DraftLine[] = inv.items.map((it) => {
      const p = productById.get(it.productId);
      const costEntered =
        it.mode === "box" && it.qtyEntered > 0
          ? round(it.lineTotal / it.qtyEntered)
          : round(it.unitCost);
      const fallbackSale = p
        ? defaultSalePriceFor(p, it.mode)
        : it.salePriceEntered ?? it.unitSalePrice ?? 0;
      const saleEntered = round(
        it.salePriceEntered !== undefined ? it.salePriceEntered : fallbackSale,
      );
      if (p) {
        const effBs =
          !isWeighted(p) && it.mode === "box" && p.boxSize && p.boxSize > 1
            ? p.boxSize
            : 0;
        const unitSaleVal =
          it.unitSalePrice !== undefined ? it.unitSalePrice : p.price;
        const isManual =
          effBs > 1
            ? inferManualPiecePriceFlag(saleEntered, effBs, unitSaleVal)
            : false;
        return toDraftLine(
          p,
          it.mode,
          it.qtyEntered,
          costEntered,
          saleEntered,
          effBs > 1 ? unitSaleVal : undefined,
          isManual,
        );
      }
      return {
        ...it,
        costEntered,
        saleEntered,
        unitSaleEntered: round(it.unitSalePrice ?? saleEntered),
        isPieceSalePriceManuallyEdited: false,
        salePriceEntered: saleEntered,
        expectedProfit: round((saleEntered - costEntered) * it.qtyEntered),
      };
    });
    setItems(loaded);
    setModalOpen(true);
  }

  function goToStep(target: 1 | 2) {
    setError("");
    if (target === 2 && !supplierName.trim()) {
      setError("أدخل اسم المورد أو محل الجملة قبل الانتقال لبنود الفاتورة");
      return;
    }
    setStep(target);
    if (target === 2) {
      setTimeout(() => searchInputRef.current?.focus(), 100);
    }
  }

  function addOrIncrementProduct(
    p: Product,
    opts?: {
      mode?: "piece" | "box" | "weight";
      qty?: number;
      cost?: number;
      sale?: number;
      unitSale?: number;
      manualPiece?: boolean;
    },
  ) {
    setError("");
    const mode = opts?.mode ?? defaultModeFor(p);
    const qtyToAdd = opts?.qty ?? 1;
    const costEntered = opts?.cost ?? defaultCostFor(p, mode);
    const saleEntered = opts?.sale ?? defaultSalePriceFor(p, mode);

    setItems((prev) => {
      const effectiveMode: "piece" | "box" | "weight" = isWeighted(p)
        ? "weight"
        : mode === "box" && p.boxSize && p.boxSize > 1
          ? "box"
          : "piece";
      const idx = prev.findIndex(
        (it) => it.productId === p.id && it.mode === effectiveMode,
      );
      if (idx === -1) {
        const effBs = effectiveMode === "box" && p.boxSize && p.boxSize > 1 ? p.boxSize : 0;
        const initManual =
          opts?.manualPiece !== undefined
            ? opts.manualPiece
            : effBs > 1 && opts?.sale === undefined
              ? inferManualPiecePriceFlag(saleEntered, effBs, p.price)
              : false;
        const initUnitSale =
          opts?.unitSale !== undefined
            ? opts.unitSale
            : initManual
              ? p.price
              : undefined;
        return [
          toDraftLine(
            p,
            effectiveMode,
            qtyToAdd,
            costEntered,
            saleEntered,
            initUnitSale,
            initManual,
          ),
          ...prev,
        ];
      }
      const existing = prev[idx];
      const nextQty =
        existing.unit === "weight"
          ? roundQty(existing.qtyEntered + qtyToAdd)
          : Math.round(existing.qtyEntered + qtyToAdd);
      const keepCost = opts?.cost !== undefined ? opts.cost : existing.costEntered;
      const keepSale = opts?.sale !== undefined ? opts.sale : existing.saleEntered;
      const next = prev.slice();
      next[idx] = toDraftLine(
        p,
        effectiveMode,
        nextQty,
        keepCost,
        keepSale,
        existing.unitSaleEntered,
        existing.isPieceSalePriceManuallyEdited,
      );
      return next;
    });

    const lbl = modeLabel(
      isWeighted(p) ? "weight" : mode === "box" && p.boxSize && p.boxSize > 1 ? "box" : "piece",
      p.boxSize,
    );
    setLastAddedHint(`تمت إضافة "${p.name}" (+${qtyToAdd} ${lbl})`);
  }

  function handleSearchEnter() {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return;
    const exactCode = products.find((p) => (p.code || "").toLowerCase() === q);
    const target = exactCode ?? (filteredProducts.length === 1 ? filteredProducts[0] : null);
    if (!target) {
      if (filteredProducts.length === 0) {
        setError(`الصنف "${searchTerm.trim()}" غير موجود — اضغط «+ إنشاء صنف جديد» لإضافته مباشرة`);
      }
      return;
    }
    addOrIncrementProduct(target);
    setSearchTerm("");
    searchInputRef.current?.focus();
  }

  function updateDraftLine(
    idx: number,
    patch: {
      qtyEntered?: number;
      costEntered?: number;
      saleEntered?: number;
      unitSaleEntered?: number;
      resetPieceSaleFromBox?: boolean;
      mode?: "piece" | "box" | "weight";
    },
  ) {
    setItems((prev) => {
      const target = prev[idx];
      if (!target) return prev;
      const p = productById.get(target.productId);
      const nextMode = patch.mode ?? target.mode;
      const nextQty =
        patch.qtyEntered !== undefined ? patch.qtyEntered : target.qtyEntered;
      if (!Number.isFinite(nextQty) || nextQty <= 0) return prev;

      if (p && patch.mode && patch.mode !== target.mode) {
        const nextCost = defaultCostFor(p, nextMode);
        const nextSale = defaultSalePriceFor(p, nextMode);
        const effBs = nextMode === "box" && p.boxSize && p.boxSize > 1 ? p.boxSize : 0;
        const initManual =
          effBs > 1 ? inferManualPiecePriceFlag(nextSale, effBs, p.price) : false;
        const next = prev.slice();
        next[idx] = toDraftLine(
          p,
          nextMode,
          nextQty,
          nextCost,
          nextSale,
          initManual ? p.price : undefined,
          initManual,
        );
        return next;
      }

      const effBs =
        p && !isWeighted(p) && nextMode === "box" && p.boxSize && p.boxSize > 1
          ? p.boxSize
          : 0;

      if (p && effBs > 1) {
        let state = {
          boxSize: effBs,
          boxCost: target.costEntered,
          boxPrice: target.saleEntered,
          pieceCost: target.unitCost,
          piecePrice: target.unitSaleEntered,
          isPieceSalePriceManuallyEdited: target.isPieceSalePriceManuallyEdited,
        };
        if (patch.costEntered !== undefined) {
          state = applyBoxPricingChange(state, {
            field: "boxCost",
            value: patch.costEntered,
          });
        }
        if (patch.saleEntered !== undefined) {
          state = applyBoxPricingChange(state, {
            field: "boxPrice",
            value: patch.saleEntered,
          });
        }
        if (patch.unitSaleEntered !== undefined) {
          state = applyBoxPricingChange(state, {
            field: "piecePrice",
            value: patch.unitSaleEntered,
          });
        }
        if (patch.resetPieceSaleFromBox) {
          state = applyBoxPricingChange(state, {
            field: "resetPieceSaleFromBox",
          });
        }
        const next = prev.slice();
        next[idx] = toDraftLine(
          p,
          nextMode,
          nextQty,
          state.boxCost,
          state.boxPrice,
          state.piecePrice,
          state.isPieceSalePriceManuallyEdited,
        );
        return next;
      }

      const nextCost = Math.max(
        0,
        Number.isFinite(patch.costEntered ?? target.costEntered)
          ? (patch.costEntered ?? target.costEntered)
          : 0,
      );
      const nextSale = Math.max(
        0,
        Number.isFinite(patch.saleEntered ?? target.saleEntered)
          ? (patch.saleEntered ?? target.saleEntered)
          : 0,
      );

      const next = prev.slice();
      if (p) {
        next[idx] = toDraftLine(p, nextMode, nextQty, nextCost, nextSale);
      } else {
        const lineTotal = round(nextQty * nextCost);
        const expectedProfit = round((nextSale - nextCost) * nextQty);
        next[idx] = {
          ...target,
          mode: nextMode,
          qtyEntered: nextQty,
          totalUnits: nextQty,
          unitCost: round(nextCost),
          lineTotal,
          costEntered: round(nextCost),
          saleEntered: round(nextSale),
          unitSaleEntered: round(nextSale),
          isPieceSalePriceManuallyEdited: false,
          salePriceEntered: round(nextSale),
          unitSalePrice: round(nextSale),
          expectedProfit,
        };
      }
      return next;
    });
  }

  function bumpLineQty(idx: number, delta: number) {
    const it = items[idx];
    if (!it) return;
    const stepVal = it.unit === "weight" ? delta * 0.5 : delta;
    const nextQty =
      it.unit === "weight"
        ? roundQty(it.qtyEntered + stepVal)
        : Math.round(it.qtyEntered + stepVal);
    if (nextQty <= 0) {
      setItems((prev) => prev.filter((_, i) => i !== idx));
      return;
    }
    updateDraftLine(idx, { qtyEntered: nextQty });
  }

  function openQuickProductModal(seedText?: string) {
    const raw = (seedText ?? searchTerm).trim();
    const looksLikeBarcode = /^\d{4,}$/.test(raw);
    setQpName(looksLikeBarcode ? "" : raw);
    setQpCode(looksLikeBarcode ? raw : "");
    setQpCat(categories[0]?.id ?? 0);
    setQpUnitKind("piece");
    setQpBoxSize("12");
    setQpCost("");
    setQpPrice("");
    setQpPieceCost("");
    setQpPiecePrice("");
    setQpIsPieceSaleManual(false);
    setQpMinStock("");
    setQpExpiryDate("");
    setQpExpiryDays("");
    setQpError("");
    setQpScanFlash(false);
    setQpOpen(true);
  }

  function handleQpBoxSizeChange(val: string) {
    setQpBoxSize(val);
    const sz = Math.round(Number(val));
    if (qpUnitKind !== "box" || !Number.isFinite(sz) || sz <= 0) return;
    const priced = applyBoxPricingChange(
      {
        boxSize: Number(qpBoxSize) || 0,
        boxCost: Number(qpCost) || 0,
        boxPrice: Number(qpPrice) || 0,
        pieceCost: Number(qpPieceCost) || 0,
        piecePrice: Number(qpPiecePrice) || 0,
        isPieceSalePriceManuallyEdited: qpIsPieceSaleManual,
      },
      { field: "boxSize", value: sz },
    );
    if (qpCost.trim() !== "") setQpPieceCost(formatPriceInput(priced.pieceCost));
    if (!qpIsPieceSaleManual && qpPrice.trim() !== "") {
      setQpPiecePrice(formatPriceInput(priced.piecePrice));
    }
  }

  function handleQpCostChange(val: string) {
    setQpCost(val);
    if (qpUnitKind !== "box") return;
    const sz = Math.round(Number(qpBoxSize));
    if (!Number.isFinite(sz) || sz <= 0) return;
    if (val.trim() === "") {
      setQpPieceCost("");
      return;
    }
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) return;
    const priced = applyBoxPricingChange(
      {
        boxSize: sz,
        boxCost: Number(qpCost) || 0,
        boxPrice: Number(qpPrice) || 0,
        pieceCost: Number(qpPieceCost) || 0,
        piecePrice: Number(qpPiecePrice) || 0,
        isPieceSalePriceManuallyEdited: qpIsPieceSaleManual,
      },
      { field: "boxCost", value: num },
    );
    setQpPieceCost(formatPriceInput(priced.pieceCost));
  }

  function handleQpPriceChange(val: string) {
    setQpPrice(val);
    if (qpUnitKind !== "box" || qpIsPieceSaleManual) return;
    const sz = Math.round(Number(qpBoxSize));
    if (!Number.isFinite(sz) || sz <= 0) return;
    if (val.trim() === "") {
      setQpPiecePrice("");
      return;
    }
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) return;
    const priced = applyBoxPricingChange(
      {
        boxSize: sz,
        boxCost: Number(qpCost) || 0,
        boxPrice: Number(qpPrice) || 0,
        pieceCost: Number(qpPieceCost) || 0,
        piecePrice: Number(qpPiecePrice) || 0,
        isPieceSalePriceManuallyEdited: false,
      },
      { field: "boxPrice", value: num },
    );
    setQpPiecePrice(formatPriceInput(priced.piecePrice));
  }

  function handleQpPiecePriceChange(val: string) {
    setQpPiecePrice(val);
    setQpIsPieceSaleManual(true);
    // Independent manual edit: NEVER modify qpPrice (box sale price)!
  }

  function handleQpResetPiecePrice() {
    const sz = Math.round(Number(qpBoxSize));
    const bPrice = Number(qpPrice);
    setQpIsPieceSaleManual(false);
    if (Number.isFinite(sz) && sz > 0 && Number.isFinite(bPrice) && bPrice >= 0 && qpPrice.trim() !== "") {
      const derived = calcPieceFromBox(bPrice, sz);
      setQpPiecePrice(derived !== null ? formatPriceInput(derived) : "");
    }
  }

  const qpPreviewMargin = useMemo(() => {
    const c = Number(qpCost);
    const pr = Number(qpPrice);
    if (!Number.isFinite(c) || !Number.isFinite(pr) || (c <= 0 && pr <= 0)) {
      return null;
    }
    return calcMargin(Math.max(0, c), Math.max(0, pr));
  }, [qpCost, qpPrice]);

  const qpPiecePreviewMargin = useMemo(() => {
    if (qpUnitKind !== "box") return null;
    const c = Number(qpPieceCost);
    const pr = Number(qpPiecePrice);
    if (!Number.isFinite(c) || !Number.isFinite(pr) || (c <= 0 && pr <= 0)) {
      return null;
    }
    return calcMargin(Math.max(0, c), Math.max(0, pr));
  }, [qpUnitKind, qpPieceCost, qpPiecePrice]);

  async function submitQuickProduct() {
    setQpError("");
    const cleanName = qpName.trim();
    if (!cleanName) return setQpError("أدخل اسم الصنف الجديد");
    const isWeight = qpUnitKind === "weight";
    const isBox = qpUnitKind === "box";
    const boxSizeNum = isBox ? Math.round(Number(qpBoxSize)) : undefined;
    if (isBox && (!boxSizeNum || boxSizeNum < 2)) {
      return setQpError("أدخل عدد القطع داخل الصندوق (2 على الأقل)");
    }
    const costRaw = qpCost.trim() ? Number(qpCost) : 0;
    const priceRaw = qpPrice.trim() ? Number(qpPrice) : 0;
    if (
      !Number.isFinite(costRaw) ||
      costRaw < 0 ||
      !Number.isFinite(priceRaw) ||
      priceRaw < 0
    ) {
      return setQpError("أدخل أسعاراً صحيحة (0 أو أكثر)");
    }
    const pieceCostRaw = isBox
      ? qpPieceCost.trim() !== ""
        ? Number(qpPieceCost)
        : calcPieceFromBox(costRaw, boxSizeNum!) ?? 0
      : costRaw;
    const piecePriceRaw = isBox
      ? qpPiecePrice.trim() !== ""
        ? Number(qpPiecePrice)
        : calcPieceFromBox(priceRaw, boxSizeNum!) ?? 0
      : priceRaw;
    if (
      !Number.isFinite(pieceCostRaw) ||
      pieceCostRaw < 0 ||
      !Number.isFinite(piecePriceRaw) ||
      piecePriceRaw < 0
    ) {
      return setQpError("أدخل أسعار قطعة صحيحة (0 أو أكثر)");
    }

    const unitCost = round(pieceCostRaw);
    const unitPrice = round(piecePriceRaw);

    const payload = {
      name: cleanName,
      code: qpCode.trim(),
      cat: qpCat,
      unit: (isWeight ? "weight" : "piece") as "piece" | "weight",
      ...(isBox && boxSizeNum
        ? {
          boxSize: boxSizeNum,
          boxCost: round(costRaw),
          boxPrice: round(priceRaw),
        }
        : {}),
      cost: unitCost,
      price: unitPrice,
      ...(qpMinStock.trim() !== "" ? { minStock: Number(qpMinStock) } : {}),
      ...(qpExpiryDate.trim() ? { expiryDate: qpExpiryDate.trim() } : {}),
      ...(qpExpiryDays.trim() !== "" ? { expiryAlertDays: Number(qpExpiryDays) } : {}),
    };

    setQpSaving(true);
    try {
      let created: Product;
      if (desktop) {
        const res = await api().create_quick_product(payload);
        if (!res?.ok) {
          setQpError(res?.error || "تعذّر إنشاء الصنف الجديد");
          return;
        }
        onUpdateStore(migrateStore(res.state, demo));
        created = res.product;
      } else {
        const res = createQuickProductInStore(db, payload);
        if (!res.ok) {
          setQpError(res.error);
          return;
        }
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
        created = res.product;
      }

      const addMode: "piece" | "box" | "weight" = isWeight
        ? "weight"
        : isBox
          ? "box"
          : "piece";
      addOrIncrementProduct(created, {
        mode: addMode,
        qty: 1,
        cost: costRaw,
        sale: priceRaw,
        ...(isBox
          ? { unitSale: unitPrice, manualPiece: qpIsPieceSaleManual }
          : {}),
      });
      setQpOpen(false);
      setSearchTerm("");
      notify(`تم إنشاء "${created.name}" وإضافته تلقائياً لبنود الفاتورة`);
      setTimeout(() => searchInputRef.current?.focus(), 100);
    } catch (err) {
      console.error("create_quick_product failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      setQpError(`حدث خطأ أثناء إنشاء الصنف: ${detail}`);
    } finally {
      setQpSaving(false);
    }
  }

  async function submitPurchase(forceSkipMismatchConfirm = false) {
    setError("");
    if (!supplierName.trim()) {
      setStep(1);
      return setError("أدخل اسم المورد أو محل الجملة");
    }
    if (!items.length) {
      setStep(2);
      return setError("أضف صنفاً واحداً على الأقل للفاتورة");
    }
    const total = draftTotals.total;
    if (total <= 0) {
      return setError("إجمالي الفاتورة يجب أن يكون أكبر من صفر — أدخل سعر الشراء للبنود");
    }

    const cleanItems: PurchaseItem[] = items.map(
      ({
        costEntered: _c,
        saleEntered: _s,
        unitSaleEntered: _u,
        isPieceSalePriceManuallyEdited: _m,
        ...rest
      }) => rest,
    );

    if (!editingInv) {
      if (payMode === "split") {
        const c = Number(splitCash || 0);
        const d = Number(splitCard || 0);
        if (!Number.isFinite(c) || c < 0 || !Number.isFinite(d) || d < 0) {
          setStep(1);
          return setError("أدخل مبالغ صحيحة للكاش والبطاقة (0 أو أكثر)");
        }
        if (Math.round((c + d) * 100) > Math.round(total * 100)) {
          setStep(1);
          return setError(
            `مجموع الكاش والبطاقة (${money(c + d)}) يتجاوز إجمالي الفاتورة (${money(total)})`,
          );
        }
      }
    } else if (Math.round(total * 100) < Math.round((editingInv.paid ?? 0) * 100)) {
      return setError(
        `إجمالي الفاتورة بعد التعديل (${money(total)}) أقل من المدفوع سابقاً (${money(editingInv.paid ?? 0)})`,
      );
    }

    if (
      !forceSkipMismatchConfirm &&
      reconciliation &&
      (reconciliation.status === "short" || reconciliation.status === "over")
    ) {
      setConfirmMismatchOpen(true);
      return;
    }
    setConfirmMismatchOpen(false);

    setWorking(true);
    try {
      const supTotVal = expectedTotalNum ?? undefined;
      if (editingInv) {
        const payload = {
          purchaseId: editingInv.id,
          invoiceNo: invoiceNo.trim(),
          supplierName: supplierName.trim(),
          supplierPhone: supplierPhone.trim(),
          date: invDate,
          supplierTotal: supTotVal,
          items: cleanItems,
          note: note.trim(),
        };
        if (desktop) {
          const res = await api().update_purchase_invoice(payload);
          if (!res?.ok) return setError(res?.error || "تعذّر تحديث فاتورة المشتريات");
          onUpdateStore(migrateStore(res.state, demo));
        } else {
          const res = updatePurchaseInStore(db, { ...payload, user });
          if (!res.ok) return setError(res.error);
          localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
          onUpdateStore(res.store);
        }
        setModalOpen(false);
        setEditingInv(null);
        notify("تم تعديل فاتورة المشتريات وتحديث المخزون والأسعار فوراً");
      } else {
        const cashVal =
          payMode === "cash"
            ? payMethod === "cash"
              ? total
              : 0
            : payMode === "split"
              ? round(Number(splitCash || 0))
              : 0;
        const cardVal =
          payMode === "cash"
            ? payMethod === "card"
              ? total
              : 0
            : payMode === "split"
              ? round(Number(splitCard || 0))
              : 0;
        const paidNow = round(cashVal + cardVal);

        const payload = {
          invoiceNo: invoiceNo.trim(),
          supplierName: supplierName.trim(),
          supplierPhone: supplierPhone.trim(),
          date: invDate,
          supplierTotal: supTotVal,
          items: cleanItems,
          paidNow,
          cashPaid: cashVal,
          cardPaid: cardVal,
          paymentMode: payMode,
          paymentMethod: cardVal > 0 && cashVal === 0 ? ("card" as const) : ("cash" as const),
          fromDrawer: cashVal > 0 && fromDrawer,
          note: note.trim(),
        };
        if (desktop) {
          const res = await api().create_purchase_invoice(payload);
          if (!res?.ok) return setError(res?.error || "تعذّر حفظ فاتورة المشتريات");
          onUpdateStore(migrateStore(res.state, demo));
        } else {
          const res = createPurchaseInStore(db, { ...payload, user });
          if (!res.ok) return setError(res.error);
          localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
          onUpdateStore(res.store);
        }
        setModalOpen(false);
        notify(
          `تم حفظ الفاتورة (${cleanItems.length} ${cleanItems.length === 1 ? "صنف" : "أصناف"}) وتحديث المخزون وأسعار الشراء والبيع فوراً`,
        );
      }
    } catch (err) {
      console.error("save purchase failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      setError(`حدث خطأ أثناء الحفظ: ${detail}`);
    } finally {
      setWorking(false);
    }
  }

  async function submitSupplierPay() {
    if (!payingInv) return;
    setError("");
    const amt = Number(supPayAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return setError("أدخل مبلغ سداد صحيحاً أكبر من صفر");
    }
    setWorking(true);
    try {
      const payload = {
        purchaseId: payingInv.id,
        amount: amt,
        method: supPayMethod,
        fromDrawer: supPayMethod === "cash" && supPayFromDrawer,
        note: supPayNote.trim(),
      };
      if (desktop) {
        const res = await api().pay_supplier_invoice(payload);
        if (!res?.ok) return setError(res?.error || "تعذّر تسجيل السداد");
        onUpdateStore(migrateStore(res.state, demo));
      } else {
        const res = payPurchaseSupplierInStore(db, { ...payload, user });
        if (!res.ok) return setError(res.error);
        localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        onUpdateStore(res.store);
      }
      setPayingInv(null);
      setSupPayAmount("");
      setSupPayFromDrawer(false);
      setSupPayNote("");
      notify("تم تسجيل سداد المورد بنجاح");
    } catch (err) {
      console.error("pay_supplier_invoice failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      setError(`حدث خطأ أثناء تسجيل السداد: ${detail}`);
    } finally {
      setWorking(false);
    }
  }

  const showSearchResults = Boolean(trimmedQuery) || showCatalog;

  return (
    <section className="manager">
      <div className="heading">
        <h1>فواتير المشتريات (الجملة والتوريد)</h1>
        <div className="stk-topbar-actions">
          <button
            type="button"
            className="stk-btn stk-btn-outline stk-btn-lg"
            onClick={() => openNewModal("credit")}
            title="تسجيل فاتورة مشتريات آجلة (ذمة للمورد)"
          >
            <Truck size={18} />
            <span>شراء آجل (ذمة مورد)</span>
          </button>
          <button
            type="button"
            className="stk-btn stk-btn-primary stk-btn-lg"
            onClick={() => openNewModal("cash")}
          >
            <Plus size={18} />
            <span>فاتورة شراء جديدة</span>
          </button>
        </div>
      </div>

      <div className="metrics alert-metrics">
        <button
          type="button"
          className={"metric-card" + (listFilter === "all" ? " is-active" : "")}
          onClick={() => setListFilter("all")}
        >
          <span>عدد فواتير المشتريات</span>
          <h2>{allSummary.count}</h2>
        </button>
        <div className="metric-card">
          <span>إجمالي المشتريات</span>
          <h2>{money(allSummary.totalSpend)}</h2>
        </div>
        <button
          type="button"
          className={"metric-card" + (listFilter === "paid" ? " is-active" : "")}
          onClick={() => setListFilter("paid")}
        >
          <span>المدفوع للموردين</span>
          <h2 className="green">{money(allSummary.totalPaid)}</h2>
          <small>{paidPurchasesCount} فاتورة مسددة</small>
        </button>
        <button
          type="button"
          className={
            "metric-card " +
            (allSummary.totalPayable > 0 ? "is-danger" : "") +
            (listFilter === "credit" ? " is-active" : "")
          }
          onClick={() => setListFilter("credit")}
          title="عرض فواتير الموردين الآجلة والجزئية فقط"
        >
          <span>ذمم للموردين (آجل متبقي)</span>
          <h2 className={allSummary.totalPayable > 0 ? "red" : ""}>
            {money(allSummary.totalPayable)}
          </h2>
          <small>
            {creditPurchasesCount > 0
              ? `${creditPurchasesCount} فاتورة بحاجة للسداد`
              : "لا توجد ذمم آجلة"}
          </small>
        </button>
      </div>

      {shortInvoicesCount > 0 && (
        <div className="pv2-list-short-alert">
          <AlertCircle size={19} />
          <span>
            يوجد{" "}
            <b>
              {shortInvoicesCount === 1
                ? "فاتورة مشتريات واحدة ناقصة"
                : shortInvoicesCount === 2
                  ? "فاتورتا مشتريات ناقصتان"
                  : `${shortInvoicesCount} فواتير مشتريات ناقصة`}
            </b>{" "}
            لم تطابق إجمالي فاتورة المورد — اضغط «تعديل» لاستكمال الأصناف.
          </span>
        </div>
      )}

      {purchases.length > 0 && (
        <div className="pur-toolbar">
          <div className="stk-input-box pur-search-box">
            <Search size={17} className="stk-input-icon" />
            <input
              ref={listSearchRef}
              value={listQuery}
              onChange={(e) => setListQuery(e.target.value)}
              placeholder="بحث برقم الفاتورة أو اسم المورد أو الهاتف..."
              autoComplete="off"
            />
            {listQuery && (
              <button
                type="button"
                className="stk-icon-clear"
                onClick={() => {
                  setListQuery("");
                  listSearchRef.current?.focus();
                }}
              >
                <X size={14} />
              </button>
            )}
            <TouchKeyboardButton
              targetRef={listSearchRef}
              label="لوحة المفاتيح للبحث"
            />
          </div>

          <div className="pur-filter-chips">
            {(
              [
                ["all", "الكل", purchases.length],
                ["credit", "آجل / ذمم الموردين", creditPurchasesCount],
                ["paid", "مدفوعة", paidPurchasesCount],
              ] as const
            ).map(([key, label, cnt]) => (
              <button
                key={key}
                type="button"
                className={"stk-chip" + (listFilter === key ? " is-active" : "")}
                onClick={() => setListFilter(key)}
              >
                <span>{label}</span>
                <span className="stk-chip-num">{cnt}</span>
              </button>
            ))}
            <ExportMenu
              disabled={filteredPurchases.length === 0}
              onExport={handleExportPurchases}
            />
          </div>
        </div>
      )}

      <div className="tablebox">
        {purchases.length === 0 ? (
          <div className="empty-analytics">
            لا توجد فواتير مشتريات مسجلة بعد. اضغط «فاتورة شراء جديدة» لتوريد
            عدة أصناف، إنشاء أصناف جديدة مباشرةً، وتحديث أسعار الشراء والبيع في
            المخزون ونقطة البيع تلقائياً.
          </div>
        ) : filteredPurchases.length === 0 ? (
          <div className="empty-analytics">
            {listFilter === "credit"
              ? "لا توجد فواتير آجلة أو متبقية للموردين حالياً."
              : "لا توجد فواتير مشتريات مطابقة للبحث أو الفلتر."}
          </div>
        ) : (
          <table className="purchases-list-table">
            <thead>
              <tr>
                <th>رقم الفاتورة</th>
                <th>المورد</th>
                <th>التاريخ</th>
                <th>البنود</th>
                <th>الإجمالي</th>
                <th>الربح المتوقع</th>
                <th>المدفوع / المتبقي</th>
                <th>الحالة</th>
                <th>إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {pagedPurchases.map((inv) => {
                const rem = getPurchaseRemaining(inv);
                const expProfit =
                  inv.expectedProfit !== undefined
                    ? inv.expectedProfit
                    : round(inv.items.reduce((s, x) => s + (x.expectedProfit ?? 0), 0));
                const hasProfit =
                  inv.expectedProfit !== undefined ||
                  inv.items.some((x) => x.expectedProfit !== undefined);
                const rec = getPurchaseReconciliation(inv);
                return (
                  <tr
                    key={inv.id}
                    className={
                      rec.status === "short"
                        ? "purchase-row-short"
                        : rec.status === "over"
                          ? "purchase-row-over"
                          : undefined
                    }
                  >
                    <td>
                      <strong dir="ltr">{inv.invoiceNo}</strong>
                      {rec.status === "short" && (
                        <small className="pv2-short-pill">
                          ناقصة (<bdi dir="ltr">-{Math.abs(rec.diff).toFixed(2)}</bdi> د.ل)
                        </small>
                      )}
                      {rec.status === "over" && (
                        <small className="pv2-over-pill">
                          زيادة (<bdi dir="ltr">+{rec.diff.toFixed(2)}</bdi> د.ل)
                        </small>
                      )}
                    </td>
                    <td>
                      <strong>{inv.supplierName}</strong>
                      {inv.supplierPhone && (
                        <small dir="ltr" className="block-note">
                          {inv.supplierPhone}
                        </small>
                      )}
                    </td>
                    <td dir="ltr">{inv.date}</td>
                    <td>{inv.items.length}</td>
                    <td>
                      <b>{money(inv.total)}</b>
                    </td>
                    <td>
                      {hasProfit ? (
                        <span className={expProfit < 0 ? "red" : "green"}>
                          <b>{money(expProfit)}</b>
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <span className="green">{money(inv.paid)}</span>
                      {rem > 0 && (
                        <small className="block-note red">
                          متبقي: {money(rem)}
                        </small>
                      )}
                      {inv.cashPaid && inv.cardPaid ? (
                        <small className="block-note">
                          {money(inv.cashPaid)} كاش / {money(inv.cardPaid)} بطاقة
                        </small>
                      ) : null}
                    </td>
                    <td>
                      <span
                        className={
                          "status-pill " +
                          (inv.paymentStatus === "paid"
                            ? "is-ok"
                            : inv.paymentStatus === "partial"
                              ? "is-soon"
                              : "is-expired")
                        }
                      >
                        {inv.paymentStatus === "paid"
                          ? "مدفوعة"
                          : inv.paymentStatus === "partial"
                            ? "جزئية"
                            : "آجلة"}
                      </span>
                    </td>
                    <td>
                      <div className="purchase-row-actions">
                        <button
                          type="button"
                          className="stk-btn stk-btn-outline stk-btn-xs"
                          onClick={() => openEditModal(inv)}
                        >
                          <Pencil size={13} />
                          <span>تعديل</span>
                        </button>
                        <button
                          type="button"
                          className="stk-btn stk-btn-outline stk-btn-xs"
                          title="طباعة هذه الفاتورة"
                          onClick={() => printPurchaseInvoice(inv)}
                        >
                          <Printer size={13} />
                          <span>طباعة</span>
                        </button>
                        {rem > 0.004 && (
                          <button
                            type="button"
                            className="stk-btn stk-btn-primary stk-btn-xs"
                            onClick={() => {
                              setPayingInv(inv);
                              setSupPayAmount(rem.toFixed(2));
                              setSupPayFromDrawer(false);
                              setError("");
                            }}
                          >
                            سداد
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {filteredPurchases.length > 0 && (
        <PaginationBar
          page={purPage}
          pageSize={purPageSize}
          totalItems={filteredPurchases.length}
          unitLabel="فاتورة"
          onPageChange={setPurPage}
          onPageSizeChange={(sz) => {
            setPurPageSize(sz);
            setPurPage(1);
          }}
        />
      )}

      {/* ===== 2-STEP PURCHASE INVOICE MODAL (CREATE / EDIT) ===== */}
      {modalOpen && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && !qpOpen && e.target === e.currentTarget) {
              setModalOpen(false);
            }
          }}
        >
          <div className={"dialog dialog-purchase-v2" + (step === 1 ? " is-step1" : "")}>
            <div className="pv2-head">
              <div className="pv2-title">
                <Truck size={22} />
                <h2>
                  {editingInv
                    ? `تعديل فاتورة المشتريات ${editingInv.invoiceNo}`
                    : "فاتورة مشتريات / توريد جديدة"}
                </h2>
                <span className="purchase-count-chip">
                  {items.length} {items.length === 1 ? "صنف" : "أصناف"}
                </span>
              </div>
              <button
                type="button"
                className="purchase-close-x"
                aria-label="إغلاق"
                onClick={() => setModalOpen(false)}
              >
                <X size={20} />
              </button>
            </div>

            <div className="pv2-stepper">
              <button
                type="button"
                className={step === 1 ? "is-current" : "is-done"}
                onClick={() => goToStep(1)}
              >
                <em>{step > 1 ? "✓" : "1"}</em>
                <span>بيانات الفاتورة والمورد والدفع</span>
              </button>
              <button
                type="button"
                className={step === 2 ? "is-current" : ""}
                onClick={() => goToStep(2)}
              >
                <em>2</em>
                <span>بنود الفاتورة والأسعار والإجماليات</span>
              </button>
            </div>

            {/* ----- STEP 1: SUPPLIER, EXPECTED TOTAL & PAYMENT ----- */}
            {step === 1 && (
              <div className="pv2-body pv2-step1">
                <div className="pv2-card">
                  <strong className="pv2-card-title">بيانات المورد والفاتورة</strong>
                  <div className="pv2-grid-2">
                    <label>
                      اسم المورد / محل الجملة *
                      <input
                        autoFocus
                        list="suppliers-list"
                        placeholder="مثال: شركة النور للجملة"
                        value={supplierName}
                        onChange={(e) => {
                          setSupplierName(e.target.value);
                          setError("");
                        }}
                      />
                      <datalist id="suppliers-list">
                        {supplierNames.map((n) => (
                          <option key={n} value={n} />
                        ))}
                      </datalist>
                    </label>
                    <label>
                      رقم هاتف المورد (اختياري)
                      <input
                        dir="ltr"
                        placeholder="09xxxxxxxx"
                        value={supplierPhone}
                        onChange={(e) => setSupplierPhone(e.target.value)}
                      />
                    </label>
                    <label>
                      رقم الفاتورة (تلقائي إن تُرك فارغاً)
                      <input
                        dir="ltr"
                        placeholder="PUR-0001"
                        value={invoiceNo}
                        onChange={(e) => setInvoiceNo(e.target.value)}
                      />
                    </label>
                    <label>
                      تاريخ الفاتورة
                      <input
                        type="date"
                        value={invDate}
                        onChange={(e) => setInvDate(e.target.value)}
                      />
                    </label>
                  </div>

                  <label>
                    إجمالي فاتورة المورد المتوقع (د.ل) — للمطابقة أثناء إدخال الأصناف
                    <input
                      className="pv2-expected-input"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="مثال: 450.00 (اختياري — للتأكد أن الفاتورة غير ناقصة)"
                      value={supplierTotal}
                      onChange={(e) => setSupplierTotal(e.target.value)}
                    />
                  </label>
                </div>

                <div className="pv2-card">
                  <strong className="pv2-card-title">حالة وطريقة الدفع</strong>
                  {editingInv ? (
                    <div className="pv2-edit-pay-summary">
                      <span>
                        المدفوع المسجل:{" "}
                        <b className="green">{money(editingInv.paid)}</b>
                      </span>
                      <span>
                        المتبقي للمورد:{" "}
                        <b className={paymentPreview.remaining > 0 ? "red" : "green"}>
                          {money(paymentPreview.remaining)}
                        </b>
                      </span>
                      <small>
                        لتسجيل دفعة إضافية للمورد استخدم زر «سداد» من جدول
                        فواتير المشتريات.
                      </small>
                    </div>
                  ) : (
                    <>
                      <div className="pv2-pay-modes">
                        {(
                          [
                            ["cash", "نقدي (مدفوعة بالكامل)", Banknote],
                            ["split", "مقسم (كاش + بطاقة / جزئي)", Layers],
                            ["credit", "آجل (ذمة على المحل)", Truck],
                          ] as const
                        ).map(([val, lbl, Icon]) => (
                          <button
                            key={val}
                            type="button"
                            className={
                              "pv2-mode-btn" + (payMode === val ? " is-active" : "")
                            }
                            onClick={() => {
                              setPayMode(val);
                              setError("");
                            }}
                          >
                            <Icon size={18} />
                            <span>{lbl}</span>
                          </button>
                        ))}
                      </div>

                      {payMode === "cash" && (
                        <div className="pv2-pay-subrow">
                          <div className="seg-group purchase-seg-lg">
                            <button
                              type="button"
                              className={payMethod === "cash" ? "is-active" : ""}
                              onClick={() => setPayMethod("cash")}
                            >
                              <Banknote size={16} /> كاش
                            </button>
                            <button
                              type="button"
                              className={payMethod === "card" ? "is-active" : ""}
                              onClick={() => setPayMethod("card")}
                            >
                              <CreditCard size={16} /> بطاقة
                            </button>
                          </div>
                          {payMethod === "cash" && (
                            <label className="check-row pv2-check">
                              <input
                                type="checkbox"
                                checked={fromDrawer}
                                onChange={(e) => setFromDrawer(e.target.checked)}
                              />
                              خروج المبلغ من درج الكاشير الحالي (يُخصم من الدرج فقط، لا من صافي الربح)
                            </label>
                          )}
                        </div>
                      )}

                      {payMode === "split" && (
                        <div className="pv2-split-box">
                          <div className="pv2-grid-2">
                            <label>
                              المدفوع كاش (د.ل)
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="0.01"
                                placeholder="0.00"
                                value={splitCash}
                                onChange={(e) => setSplitCash(e.target.value)}
                              />
                            </label>
                            <label>
                              المدفوع بطاقة (د.ل)
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="0.01"
                                placeholder="0.00"
                                value={splitCard}
                                onChange={(e) => setSplitCard(e.target.value)}
                              />
                            </label>
                          </div>
                          <div className="pv2-split-hint">
                            <span>
                              مجموع المدفوع الآن:{" "}
                              <b className="green">{money(paymentPreview.paid)}</b>
                            </span>
                            {(expectedTotalNum ?? draftTotals.total) > 0 && (
                              <span>
                                المتبقي آجل للمورد:{" "}
                                <b
                                  className={
                                    Math.round(paymentPreview.paid * 100) >
                                      Math.round((expectedTotalNum ?? draftTotals.total) * 100)
                                      ? "red"
                                      : Math.round(paymentPreview.paid * 100) <
                                        Math.round((expectedTotalNum ?? draftTotals.total) * 100)
                                        ? "red"
                                        : "green"
                                  }
                                >
                                  {money(
                                    round(
                                      (expectedTotalNum ?? draftTotals.total) -
                                      paymentPreview.paid,
                                    ),
                                  )}
                                </b>
                              </span>
                            )}
                          </div>
                          {Number(splitCash || 0) > 0 && (
                            <label className="check-row pv2-check">
                              <input
                                type="checkbox"
                                checked={fromDrawer}
                                onChange={(e) => setFromDrawer(e.target.checked)}
                              />
                              خروج جزء الكاش من درج الكاشير الحالي (يُخصم من الدرج فقط، لا من صافي الربح)
                            </label>
                          )}
                        </div>
                      )}

                      {payMode === "credit" && (
                        <div className="status-banner is-ok pv2-credit-note">
                          ستُسجّل كامل قيمة الفاتورة كـ <b>ذمة آجلة للمورد</b>،
                          ويمكنك سدادها لاحقاً دفعةً واحدة أو على دفعات من زر «سداد».
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="pv2-accordion">
                  <button
                    type="button"
                    className="pv2-accordion-trigger"
                    onClick={() => setExtraOpen((v) => !v)}
                  >
                    <span>ملاحظات وتفاصيل إضافية (اختياري)</span>
                    {extraOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                  </button>
                  {extraOpen && (
                    <div className="pv2-accordion-body">
                      <textarea
                        rows={3}
                        placeholder="أدخل أي ملاحظات حول الفاتورة، شروط التوريد، أو أرقام الإيصالات..."
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </div>
                  )}
                </div>

                {error && (
                  <div className="status-banner is-error pv2-err">
                    <AlertCircle size={17} />
                    <span>{error}</span>
                  </div>
                )}

                <div className="pv2-footer-actions">
                  <button
                    type="button"
                    className="secondary shift-touch-btn"
                    onClick={() => setModalOpen(false)}
                  >
                    إلغاء
                  </button>
                  <button
                    type="button"
                    className="primary shift-touch-btn pv2-next-btn"
                    onClick={() => goToStep(2)}
                  >
                    <span>التالي: بنود الفاتورة والإجماليات</span>
                    <ArrowLeft size={19} />
                  </button>
                </div>
              </div>
            )}

            {/* ----- STEP 2: LINE ITEMS, RECONCILIATION & SALE PRICE SYNC ----- */}
            {step === 2 && (
              <div className="pv2-body pv2-step2">
                {reconciliation && (
                  <div
                    className={
                      "pv2-reconcile-bar " +
                      (reconciliation.status === "match"
                        ? "is-match"
                        : reconciliation.status === "short"
                          ? "is-short"
                          : "is-over")
                    }
                  >
                    <span>
                      {reconciliation.status === "match"
                        ? "✓ متطابقة تماماً مع إجمالي فاتورة المورد!"
                        : reconciliation.status === "short"
                          ? `تنبيه: الفاتورة ناقصة بـ ${money(Math.abs(reconciliation.diff))}`
                          : `تنبيه: زيادة على فاتورة المورد بـ +${money(reconciliation.diff)}`}
                    </span>
                    <small>
                      المدخل: <b>{money(draftTotals.total)}</b> • فاتورة المورد:{" "}
                      <b>{money(reconciliation.expected)}</b>
                    </small>
                  </div>
                )}

                <div className="pv2-search-bar">
                  <div className="purchase-search-box pv2-search-flex">
                    <Search size={19} />
                    <input
                      ref={searchInputRef}
                      placeholder="ابحث باسم الصنف أو امسح الباركود + Enter..."
                      value={searchTerm}
                      onChange={(e) => {
                        setSearchTerm(e.target.value);
                        setError("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleSearchEnter();
                        }
                      }}
                    />
                    {searchTerm && (
                      <button
                        type="button"
                        className="purchase-clear-search"
                        onClick={() => setSearchTerm("")}
                      >
                        <X size={16} />
                      </button>
                    )}
                    <span className="purchase-scan-badge" title="امسح الباركود لإضافة الصنف">
                      <ScanBarcode size={18} />
                    </span>
                    <TouchKeyboardButton targetRef={searchInputRef} label="لوحة المفاتيح للبحث" />
                  </div>

                  <button
                    type="button"
                    className={
                      "pv2-catalog-toggle" + (showCatalog ? " is-active" : "")
                    }
                    onClick={() => setShowCatalog((v) => !v)}
                  >
                    <span>{showCatalog ? "إخفاء القائمة" : "عرض الأصناف"}</span>
                  </button>

                  <button
                    type="button"
                    className={
                      "pv2-new-prod-btn" +
                      (trimmedQuery && filteredProducts.length === 0
                        ? " is-highlighted"
                        : "")
                    }
                    onClick={() => openQuickProductModal(searchTerm)}
                  >
                    <PackagePlus size={18} />
                    <span>+ إنشاء صنف جديد</span>
                  </button>
                </div>

                {showSearchResults && (
                  <div className="pv2-results-panel">
                    {filteredProducts.length === 0 ? (
                      <div className="pv2-no-match">
                        <span>
                          لا يوجد صنف مطابق لـ <b>«{searchTerm.trim()}»</b> في المخزون.
                        </span>
                        <button
                          type="button"
                          className="primary pv2-inline-create"
                          onClick={() => openQuickProductModal(searchTerm)}
                        >
                          <PackagePlus size={18} />
                          + إنشاء صنف جديد وإضافته للفاتورة
                        </button>
                      </div>
                    ) : (
                      <div className="pv2-results-grid">
                        {filteredProducts.slice(0, 18).map((p) => {
                          const unit: "piece" | "weight" = isWeighted(p)
                            ? "weight"
                            : "piece";
                          const defMode = defaultModeFor(p);
                          const defCost = defaultCostFor(p, defMode);
                          const defSale = defaultSalePriceFor(p, defMode);
                          const stagedM = stagedUnitsByProduct.get(p.id) ?? 0;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              className={
                                "pv2-result-chip" + (stagedM > 0 ? " is-staged" : "")
                              }
                              onClick={() => addOrIncrementProduct(p)}
                            >
                              <div className="pv2-chip-text">
                                <strong>{p.name}</strong>
                                <small>
                                  متوفر: {formatQty(p.stock, unit)} • شراء:{" "}
                                  {money(defCost)} • بيع: {money(defSale)}
                                </small>
                              </div>
                              <span className="pv2-chip-plus">
                                <Plus size={16} />
                                {stagedM > 0 ? formatQty(milliToQty(stagedM), unit) : "أضف"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {lastAddedHint && (
                  <div className="purchase-added-toast">{lastAddedHint}</div>
                )}

                <div className="pv2-items-area">
                  {items.length === 0 ? (
                    <div className="pv2-empty-state">
                      <Truck size={36} />
                      <strong>ابدأ بإضافة بنود الفاتورة</strong>
                      <small>
                        ابحث باسم الصنف أو امسح الباركود لإضافة عدة أصناف وتزويد
                        رصيدها، أو اضغط <b>«+ إنشاء صنف جديد»</b> إن لم يكن الصنف
                        مسجّلاً بعد.
                      </small>
                      <button
                        type="button"
                        className="secondary pv2-browse-cta"
                        onClick={() => setShowCatalog(true)}
                      >
                        تصفّح الأصناف الموجودة ({products.length})
                      </button>
                    </div>
                  ) : (
                    <div className="pv2-lines-list">
                      <div className="pv2-lines-head">
                        <span>الصنف والمخزون</span>
                        <span>الكمية</span>
                        <span>سعر الشراء</span>
                        <span>سعر البيع الجديد</span>
                        <span>هامش الربح</span>
                        <span>الإجمالي</span>
                        <span></span>
                      </div>

                      {items.map((it, idx) => {
                        const p = productById.get(it.productId);
                        const curStock = p ? p.stock : 0;
                        const oldM = oldUnitsByProduct.get(it.productId) ?? 0;
                        const newM = stagedUnitsByProduct.get(it.productId) ?? 0;
                        const afterStock = milliToQty(
                          qtyToMilli(curStock) - oldM + newM,
                        );
                        const canBox =
                          p && !isWeighted(p) && p.boxSize && p.boxSize > 1;
                        const isBoxLine = Boolean(canBox && it.mode === "box");
                        const lineMargin = calcMargin(it.costEntered, it.saleEntered);
                        const pieceMargin = isBoxLine
                          ? calcMargin(it.unitCost, it.unitSaleEntered)
                          : null;
                        const priceChanged =
                          p !== undefined &&
                          (Math.round(it.saleEntered * 100) !==
                            Math.round(defaultSalePriceFor(p, it.mode) * 100) ||
                            (isBoxLine &&
                              Math.round(it.unitSaleEntered * 100) !==
                              Math.round(p.price * 100)));
                        const costLabel =
                          it.mode === "box"
                            ? "شراء الصندوق"
                            : it.mode === "weight"
                              ? "شراء الكيلو"
                              : "شراء القطعة";
                        const saleLabel =
                          it.mode === "box"
                            ? "بيع الصندوق"
                            : it.mode === "weight"
                              ? "بيع الكيلو"
                              : "بيع القطعة";

                        return (
                          <div
                            key={`${it.productId}-${it.mode}-${idx}`}
                            className="pv2-line-row"
                          >
                            <div className="pv2-col-prod">
                              <strong>{it.name}</strong>
                              <small className="purchase-line-stock">
                                {formatQty(curStock, it.unit)} <ArrowLeft size={12} />{" "}
                                <b className="green">
                                  {formatQty(afterStock, it.unit)}
                                </b>{" "}
                                <span className="muted-tag">
                                  (+{formatQty(it.totalUnits, it.unit)})
                                </span>
                              </small>
                              {canBox && (
                                <div className="seg-group pv2-inline-seg">
                                  <button
                                    type="button"
                                    className={it.mode === "piece" ? "is-active" : ""}
                                    onClick={() => updateDraftLine(idx, { mode: "piece" })}
                                  >
                                    قطعة
                                  </button>
                                  <button
                                    type="button"
                                    className={it.mode === "box" ? "is-active" : ""}
                                    onClick={() => updateDraftLine(idx, { mode: "box" })}
                                  >
                                    صندوق ×{p!.boxSize}
                                  </button>
                                </div>
                              )}
                            </div>

                            <div className="pv2-col-qty">
                              <span className="pv2-mobile-lbl">
                                {it.mode === "box"
                                  ? "صناديق"
                                  : it.mode === "weight"
                                    ? "كجم"
                                    : "قطع"}
                              </span>
                              <div className="purchase-stepper pv2-stepper-line">
                                <button
                                  type="button"
                                  onClick={() => bumpLineQty(idx, -1)}
                                >
                                  <Minus size={16} />
                                </button>
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  min="0.001"
                                  step={it.unit === "weight" ? "0.001" : "1"}
                                  value={it.qtyEntered}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v) && v > 0) {
                                      updateDraftLine(idx, { qtyEntered: v });
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => bumpLineQty(idx, 1)}
                                >
                                  <Plus size={16} />
                                </button>
                              </div>
                            </div>

                            <label className="pv2-col-num">
                              <span>{costLabel}</span>
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="0.01"
                                value={it.costEntered}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  if (Number.isFinite(v) && v >= 0) {
                                    updateDraftLine(idx, { costEntered: v });
                                  }
                                }}
                              />
                              {isBoxLine && (
                                <small className="piece-derived-sub">
                                  القطعة: <b>{money(it.unitCost)}</b>
                                </small>
                              )}
                            </label>

                            <div className="pv2-col-num">
                              <span>
                                {saleLabel}{" "}
                                {priceChanged && (
                                  <em className="pv2-sync-dot" title="سيُحدّث في المخزون وPOS">
                                    تحديث
                                  </em>
                                )}
                              </span>
                              <input
                                className={priceChanged ? "is-changed" : ""}
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="0.01"
                                value={it.saleEntered}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  if (Number.isFinite(v) && v >= 0) {
                                    updateDraftLine(idx, { saleEntered: v });
                                  }
                                }}
                              />
                              {isBoxLine && (
                                <div className="pv2-piece-subbox">
                                  <div className="pv2-piece-subrow">
                                    <small className="piece-derived-sub">قطعة:</small>
                                    <input
                                      className={
                                        it.isPieceSalePriceManuallyEdited
                                          ? "is-manual"
                                          : ""
                                      }
                                      type="number"
                                      inputMode="decimal"
                                      min="0"
                                      step="0.01"
                                      title="سعر بيع القطعة (مستقل عند التعديل اليدوي)"
                                      value={it.unitSaleEntered}
                                      onChange={(e) => {
                                        const v = Number(e.target.value);
                                        if (Number.isFinite(v) && v >= 0) {
                                          updateDraftLine(idx, {
                                            unitSaleEntered: v,
                                          });
                                        }
                                      }}
                                    />
                                  </div>
                                  {it.isPieceSalePriceManuallyEdited && (
                                    <button
                                      type="button"
                                      className="recalc-piece-btn"
                                      title="إعادة حساب سعر بيع القطعة من سعر بيع الصندوق"
                                      onClick={() =>
                                        updateDraftLine(idx, {
                                          resetPieceSaleFromBox: true,
                                        })
                                      }
                                    >
                                      <RotateCcw size={11} />
                                      إعادة حساب من الصندوق
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>

                            <div className="pv2-col-margin">
                              <span
                                className={
                                  "pv2-margin-pill " +
                                  (lineMargin.isLoss
                                    ? "is-loss"
                                    : lineMargin.profit > 0
                                      ? "is-ok"
                                      : "is-zero")
                                }
                              >
                                <bdi dir="ltr">{lineMargin.percent.toFixed(1)}%</bdi>
                              </span>
                              <small
                                className={
                                  lineMargin.isLoss ? "red" : lineMargin.profit > 0 ? "green" : ""
                                }
                              >
                                {lineMargin.profit >= 0 ? "+" : ""}
                                {money(it.expectedProfit ?? 0)}
                              </small>
                              {pieceMargin && (
                                <small
                                  className={
                                    "piece-derived-sub " +
                                    (pieceMargin.isLoss ? "red" : "")
                                  }
                                >
                                  قطعة: <bdi dir="ltr">{pieceMargin.percent.toFixed(1)}%</bdi>
                                </small>
                              )}
                            </div>

                            <div className="pv2-col-total">
                              <b>{money(it.lineTotal)}</b>
                            </div>

                            <button
                              type="button"
                              className="purchase-del-line"
                              title="حذف البند"
                              onClick={() =>
                                setItems((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              <Trash2 size={17} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="pv2-footer">
                  <div className="pv2-summary-strip">
                    <div className="pv2-sum-item">
                      <small>إجمالي الفاتورة (التكلفة)</small>
                      <b>{money(draftTotals.total)}</b>
                    </div>
                    <div className="pv2-sum-item">
                      <small>الربح المتوقع ({draftTotals.marginPercent.toFixed(1)}%)</small>
                      <b className={draftTotals.expectedProfit < 0 ? "red" : "green"}>
                        {draftTotals.expectedProfit >= 0 ? "+" : ""}
                        {money(draftTotals.expectedProfit)}
                      </b>
                    </div>
                    <div className="pv2-sum-item">
                      <small>
                        الدفع:{" "}
                        {editingInv
                          ? "حسب السجل"
                          : payMode === "cash"
                            ? payMethod === "card"
                              ? "نقدي (بطاقة)"
                              : "نقدي (كاش)"
                            : payMode === "split"
                              ? "مقسم"
                              : "آجل"}
                      </small>
                      <span className="pv2-sum-pay">
                        مدفوع <b className="green">{money(paymentPreview.paid)}</b>
                        {paymentPreview.remaining > 0 && (
                          <>
                            {" "}
                            • متبقي{" "}
                            <b className="red">{money(paymentPreview.remaining)}</b>
                          </>
                        )}
                      </span>
                    </div>
                  </div>

                  {error && (
                    <div className="status-banner is-error pv2-err">
                      <AlertCircle size={17} />
                      <span>{error}</span>
                    </div>
                  )}

                  <div className="pv2-footer-actions">
                    <button
                      type="button"
                      className="secondary shift-touch-btn"
                      disabled={working}
                      onClick={() => goToStep(1)}
                    >
                      رجوع لبيانات المورد
                    </button>
                    {editingInv && (
                      <button
                        type="button"
                        className="secondary shift-touch-btn"
                        disabled={working}
                        onClick={() => printPurchaseInvoice(editingInv)}
                      >
                        <Printer size={17} />
                        طباعة الفاتورة
                      </button>
                    )}
                    <button
                      type="button"
                      className="primary shift-touch-btn pv2-save-cta"
                      disabled={working || items.length === 0}
                      onClick={() => submitPurchase()}
                    >
                      <CheckCircle2 size={20} />
                      {working
                        ? "جاري الحفظ والتحديث..."
                        : editingInv
                          ? "حفظ التعديلات وتحديث المخزون والأسعار"
                          : "اعتماد الفاتورة وتحديث المخزون والأسعار"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== QUICK NEW PRODUCT MODAL (WITH SCANNER AUTO-CAPTURE) ===== */}
      {qpOpen && (
        <div
          className="overlay overlay-top"
          onMouseDown={(e) => {
            if (!qpSaving && e.target === e.currentTarget) setQpOpen(false);
          }}
        >
          <div className="dialog dialog-quick-prod">
            <div className="pv2-head">
              <div className="pv2-title">
                <PackagePlus size={21} />
                <h2>إنشاء صنف جديد وإضافته للفاتورة</h2>
              </div>
              <button
                type="button"
                className="purchase-close-x"
                aria-label="إغلاق"
                onClick={() => setQpOpen(false)}
              >
                <X size={20} />
              </button>
            </div>

            <div className="pv2-grid-2">
              <label>
                اسم الصنف *
                <input
                  ref={qpNameRef}
                  autoFocus
                  placeholder="مثال: عصير مانجو 1 لتر"
                  value={qpName}
                  onChange={(e) => {
                    setQpName(e.target.value);
                    setQpError("");
                  }}
                />
              </label>

              <div className="pv2-barcode-box">
                <div className="field-label-row">
                  <span>الباركود (اختياري)</span>
                  <span
                    className={
                      "pv2-scan-badge" + (qpScanFlash ? " is-flash" : "")
                    }
                  >
                    <ScanBarcode size={13} />
                    {qpScanFlash ? "تم التقاط الكود ✓" : "المسح التلقائي مفعّل"}
                  </span>
                </div>
                <div className="barcode-input-wrap">
                  <input
                    ref={qpBarcodeRef}
                    dir="ltr"
                    placeholder="امسح أو اكتب الباركود"
                    value={qpCode}
                    onChange={(e) => {
                      setQpCode(e.target.value);
                      setQpError("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="barcode-focus-btn"
                    title="التركيز على خانة الباركود"
                    onClick={() => qpBarcodeRef.current?.focus()}
                  >
                    <ScanBarcode size={17} />
                  </button>
                </div>
              </div>
            </div>

            <div className="pv2-grid-2">
              <label>
                التصنيف
                <select
                  value={qpCat}
                  onChange={(e) => setQpCat(Number(e.target.value))}
                >
                  <option value={0}>بدون تصنيف</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="shift-type-field">
                <span>وحدة القياس</span>
                <div className="seg-group pv2-unit-seg">
                  <button
                    type="button"
                    className={qpUnitKind === "piece" ? "is-active" : ""}
                    onClick={() => setQpUnitKind("piece")}
                  >
                    قطعة
                  </button>
                  <button
                    type="button"
                    className={qpUnitKind === "box" ? "is-active" : ""}
                    onClick={() => setQpUnitKind("box")}
                  >
                    صندوق
                  </button>
                  <button
                    type="button"
                    className={qpUnitKind === "weight" ? "is-active" : ""}
                    onClick={() => setQpUnitKind("weight")}
                  >
                    وزن (كجم)
                  </button>
                </div>
              </div>
            </div>

            {qpUnitKind === "box" ? (
              <div className="qp-box-pricing-card">
                <label>
                  عدد القطع داخل الصندوق الواحد *
                  <input
                    type="number"
                    min="2"
                    step="1"
                    value={qpBoxSize}
                    onChange={(e) => handleQpBoxSizeChange(e.target.value)}
                  />
                </label>

                <div className="pv2-grid-2">
                  <label>
                    سعر شراء الصندوق
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={qpCost}
                      onChange={(e) => handleQpCostChange(e.target.value)}
                    />
                  </label>
                  <label>
                    سعر بيع الصندوق
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={qpPrice}
                      onChange={(e) => handleQpPriceChange(e.target.value)}
                    />
                  </label>
                </div>

                <div className="pv2-grid-2">
                  <label>
                    سعر شراء القطعة (تلقائي من الصندوق)
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={qpPieceCost}
                      onChange={(e) => setQpPieceCost(e.target.value)}
                    />
                  </label>
                  <label>
                    <div className="field-label-row">
                      <span>
                        سعر بيع القطعة{" "}
                        {qpIsPieceSaleManual && (
                          <em className="piece-manual-tag">يدوي</em>
                        )}
                      </span>
                      {qpIsPieceSaleManual && qpPrice.trim() !== "" && (
                        <button
                          type="button"
                          className="recalc-piece-btn"
                          onClick={handleQpResetPiecePrice}
                        >
                          <RotateCcw size={11} />
                          إعادة حساب من الصندوق
                        </button>
                      )}
                    </div>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={qpPiecePrice}
                      onChange={(e) => handleQpPiecePriceChange(e.target.value)}
                    />
                  </label>
                </div>

                {(qpPreviewMargin || qpPiecePreviewMargin) && (
                  <div className="qp-margins-row">
                    {qpPreviewMargin && (
                      <div
                        className={
                          "qp-margin-mini " +
                          (qpPreviewMargin.isLoss
                            ? "is-loss"
                            : qpPreviewMargin.profit > 0
                              ? "is-ok"
                              : "")
                        }
                      >
                        <span>هامش ربح الصندوق</span>
                        <b>
                          {qpPreviewMargin.profit >= 0 ? "+" : ""}
                          {money(qpPreviewMargin.profit)} (
                          {qpPreviewMargin.percent.toFixed(1)}%)
                        </b>
                      </div>
                    )}
                    {qpPiecePreviewMargin && (
                      <div
                        className={
                          "qp-margin-mini " +
                          (qpPiecePreviewMargin.isLoss
                            ? "is-loss"
                            : qpPiecePreviewMargin.profit > 0
                              ? "is-ok"
                              : "")
                        }
                      >
                        <span>هامش ربح القطعة</span>
                        <b>
                          {qpPiecePreviewMargin.profit >= 0 ? "+" : ""}
                          {money(qpPiecePreviewMargin.profit)} (
                          {qpPiecePreviewMargin.percent.toFixed(1)}%)
                        </b>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="pv2-grid-2">
                  <label>
                    {qpUnitKind === "weight"
                      ? "سعر شراء الكيلو (اختياري)"
                      : "سعر شراء القطعة (اختياري)"}
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={qpCost}
                      onChange={(e) => setQpCost(e.target.value)}
                    />
                  </label>
                  <label>
                    {qpUnitKind === "weight"
                      ? "سعر بيع الكيلو (اختياري)"
                      : "سعر بيع القطعة (اختياري)"}
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={qpPrice}
                      onChange={(e) => setQpPrice(e.target.value)}
                    />
                  </label>
                </div>

                {qpPreviewMargin && (
                  <div
                    className={
                      "status-banner " +
                      (qpPreviewMargin.isLoss ? "is-error" : "is-ok")
                    }
                  >
                    هامش الربح التلقائي:{" "}
                    <b>
                      {qpPreviewMargin.profit >= 0 ? "+" : ""}
                      {money(qpPreviewMargin.profit)} (
                      {qpPreviewMargin.percent.toFixed(1)}%)
                    </b>
                  </div>
                )}
              </>
            )}

            <div className="pv2-grid-3">
              <label>
                حد تنبيه الرصيد
                <input
                  type="number"
                  min="0"
                  step={qpUnitKind === "weight" ? "0.001" : "1"}
                  placeholder={`عام (${thresholds.lowStockThreshold})`}
                  value={qpMinStock}
                  onChange={(e) => setQpMinStock(e.target.value)}
                />
              </label>
              <label>
                تاريخ الصلاحية
                <input
                  type="date"
                  value={qpExpiryDate}
                  onChange={(e) => setQpExpiryDate(e.target.value)}
                />
              </label>
              <label>
                أيام تنبيه الصلاحية
                <input
                  type="number"
                  min="0"
                  step="1"
                  placeholder={`عام (${thresholds.expiryAlertDays})`}
                  value={qpExpiryDays}
                  onChange={(e) => setQpExpiryDays(e.target.value)}
                />
              </label>
            </div>

            {qpError && (
              <div className="status-banner is-error pv2-err">
                <AlertCircle size={17} />
                <span>{qpError}</span>
              </div>
            )}

            <div className="pv2-footer-actions">
              <button
                type="button"
                className="secondary shift-touch-btn"
                disabled={qpSaving}
                onClick={() => setQpOpen(false)}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="primary shift-touch-btn pv2-save-cta"
                disabled={qpSaving}
                onClick={submitQuickProduct}
              >
                <CheckCircle2 size={19} />
                {qpSaving ? "جاري الإنشاء..." : "حفظ الصنف وإضافته للفاتورة"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== CONFIRM SAVE DESPITE SHORTAGE / MISMATCH ===== */}
      {confirmMismatchOpen && reconciliation && (
        <div
          className="overlay overlay-top"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) {
              setConfirmMismatchOpen(false);
            }
          }}
        >
          <div className="dialog dialog-mismatch-confirm">
            <div className="pv2-head">
              <div
                className={
                  "pv2-title " +
                  (reconciliation.status === "short" ? "is-amber" : "is-red")
                }
              >
                <AlertCircle size={23} />
                <h2>
                  {reconciliation.status === "short"
                    ? "هل أنت متأكد؟ الفاتورة ناقصة!"
                    : "هل أنت متأكد؟ يوجد فرق بالزيادة!"}
                </h2>
              </div>
              <button
                type="button"
                className="purchase-close-x"
                onClick={() => setConfirmMismatchOpen(false)}
              >
                <X size={20} />
              </button>
            </div>

            <div
              className={
                "pv2-mismatch-box " +
                (reconciliation.status === "short" ? "is-short" : "is-over")
              }
            >
              <div>
                <span>إجمالي الأصناف المدخلة:</span>
                <b>{money(draftTotals.total)}</b>
              </div>
              <div>
                <span>إجمالي فاتورة المورد:</span>
                <b>{money(reconciliation.expected)}</b>
              </div>
              <div className="pv2-mismatch-diff">
                <span>
                  {reconciliation.status === "short" ? "النقص:" : "الزيادة:"}
                </span>
                <b>
                  <bdi dir="ltr">
                    {reconciliation.status === "short"
                      ? `-${Math.abs(reconciliation.diff).toFixed(2)}`
                      : `+${reconciliation.diff.toFixed(2)}`}
                  </bdi>{" "}
                  د.ل
                </b>
              </div>
            </div>

            <small className="pv2-mismatch-note">
              إذا حفظتها الآن ستظهر بعلامة تحذير صفراء في قائمة فواتير المشتريات
              والتقارير حتى ترجع وتستكمل بقية الأصناف.
            </small>

            <div className="pv2-footer-actions">
              <button
                type="button"
                className="secondary shift-touch-btn"
                disabled={working}
                onClick={() => setConfirmMismatchOpen(false)}
              >
                رجوع لاستكمال الأصناف
              </button>
              <button
                type="button"
                className="primary shift-touch-btn pv2-amber-cta"
                disabled={working}
                onClick={() => submitPurchase(true)}
              >
                {working
                  ? "جاري الحفظ..."
                  : reconciliation.status === "short"
                    ? "نعم، حفظ الفاتورة رغم النقص"
                    : "نعم، حفظ الفاتورة رغم الفرق"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== SUPPLIER PAYMENT MODAL ===== */}
      {payingInv && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!working && e.target === e.currentTarget) setPayingInv(null);
          }}
        >
          <div className="dialog dialog-medium">
            <div className="heading">
              <h2>سداد للمورد: {payingInv.supplierName}</h2>
              <button type="button" onClick={() => setPayingInv(null)}>
                <X />
              </button>
            </div>
            <small>
              فاتورة {payingInv.invoiceNo} • المتبقي:{" "}
              <b className="red">{money(getPurchaseRemaining(payingInv))}</b>
            </small>
            <div className="grid-2">
              <label>
                المبلغ المدفوع (د.ل)
                <input
                  autoFocus
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={supPayAmount}
                  onChange={(e) => setSupPayAmount(e.target.value)}
                />
              </label>
              <label>
                الوسيلة
                <select
                  value={supPayMethod}
                  onChange={(e) =>
                    setSupPayMethod(e.target.value as "cash" | "card")
                  }
                >
                  <option value="cash">كاش</option>
                  <option value="card">بطاقة</option>
                </select>
              </label>
            </div>
            {supPayMethod === "cash" && (
              <label className="check-row pv2-check">
                <input
                  type="checkbox"
                  checked={supPayFromDrawer}
                  onChange={(e) => setSupPayFromDrawer(e.target.checked)}
                />
                خروج المبلغ من درج الكاشير الحالي (لا يُخصم من صافي الربح)
              </label>
            )}
            <input
              placeholder="ملاحظة (اختياري)"
              value={supPayNote}
              onChange={(e) => setSupPayNote(e.target.value)}
            />
            {error && <div className="status-banner is-error">{error}</div>}
            <button
              type="button"
              className="primary shift-touch-btn"
              disabled={working}
              onClick={submitSupplierPay}
            >
              تأكيد السداد
            </button>
          </div>
        </div>
      )}

      {/* ===== DEDICATED A4 PRINT SHEET FOR SELECTED PURCHASE INVOICE ===== */}
      {printingInv && (() => {
        const rem = getPurchaseRemaining(printingInv);
        const rec = getPurchaseReconciliation(printingInv);
        const statusLbl =
          printingInv.paymentStatus === "paid"
            ? "مدفوعة بالكامل"
            : printingInv.paymentStatus === "partial"
              ? "مدفوعة جزئياً (متبقي آجل)"
              : "آجلة (ذمة للمورد)";
        return (
          <div className="purchase-print-sheet" dir="rtl">
            <div className="pur-print-head">
              <div>
                <h1>فاتورة مشتريات / توريد</h1>
                <small>{db.name || "NIVO"}</small>
              </div>
              <div className="pur-print-invno">
                <strong dir="ltr">{printingInv.invoiceNo}</strong>
                <span>{statusLbl}</span>
              </div>
            </div>

            <div className="pur-print-meta">
              <div>
                <small>المورد</small>
                <strong>{printingInv.supplierName}</strong>
              </div>
              {printingInv.supplierPhone && (
                <div>
                  <small>الهاتف</small>
                  <strong dir="ltr">{printingInv.supplierPhone}</strong>
                </div>
              )}
              <div>
                <small>تاريخ الفاتورة</small>
                <strong dir="ltr">{printingInv.date}</strong>
              </div>
              <div>
                <small>سُجِّلت بواسطة</small>
                <strong>{printingInv.user}</strong>
              </div>
            </div>

            <table className="pur-print-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>الصنف</th>
                  <th>الوحدة</th>
                  <th>الكمية</th>
                  <th>إجمالي الوحدات</th>
                  <th>تكلفة الوحدة</th>
                  <th>الإجمالي</th>
                </tr>
              </thead>
              <tbody>
                {printingInv.items.map((it, idx) => (
                  <tr key={`${it.productId}-${idx}`}>
                    <td>{idx + 1}</td>
                    <td>{it.name}</td>
                    <td>
                      {it.mode === "box"
                        ? `صندوق ×${it.boxSize || 1}`
                        : it.mode === "weight"
                          ? "كجم"
                          : "قطعة"}
                    </td>
                    <td>{it.qtyEntered}</td>
                    <td>
                      {it.unit === "weight"
                        ? formatQty(it.totalUnits, "weight")
                        : `${it.totalUnits} قطعة`}
                    </td>
                    <td>{money(it.unitCost)}</td>
                    <td>
                      <strong>{money(it.lineTotal)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="pur-print-totals">
              <div>
                <span>إجمالي الفاتورة</span>
                <strong>{money(printingInv.total)}</strong>
              </div>
              {printingInv.supplierTotal && printingInv.supplierTotal > 0 && (
                <div>
                  <span>إجمالي فاتورة المورد</span>
                  <strong>
                    {money(printingInv.supplierTotal)}
                    {rec.status !== "match" && (
                      <> ({rec.diff > 0 ? `+${rec.diff.toFixed(2)}` : rec.diff.toFixed(2)} د.ل)</>
                    )}
                  </strong>
                </div>
              )}
              <div>
                <span>المدفوع للمورد</span>
                <strong>
                  {money(printingInv.paid)}
                  {(printingInv.cashPaid || printingInv.cardPaid) ? (
                    <small>
                      {" "}
                      (كاش {money(printingInv.cashPaid ?? 0)} / بطاقة{" "}
                      {money(printingInv.cardPaid ?? 0)})
                    </small>
                  ) : null}
                </strong>
              </div>
              <div className={rem > 0.004 ? "is-due" : ""}>
                <span>المتبقي آجل للمورد</span>
                <strong>{money(rem)}</strong>
              </div>
            </div>

            {printingInv.payments && printingInv.payments.length > 0 && (
              <div className="pur-print-payments">
                <h3>سجل الدفعات</h3>
                <table className="pur-print-table">
                  <thead>
                    <tr>
                      <th>التاريخ</th>
                      <th>المبلغ</th>
                      <th>الطريقة</th>
                      <th>بواسطة</th>
                      <th>ملاحظة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {printingInv.payments.map((pp, i) => (
                      <tr key={i}>
                        <td dir="ltr">{dateText(pp.date)}</td>
                        <td>{money(pp.amount)}</td>
                        <td>{pp.method === "card" ? "بطاقة" : "كاش"}</td>
                        <td>{pp.user}</td>
                        <td>{pp.note || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {printingInv.note && (
              <div className="pur-print-note">
                <strong>ملاحظات:</strong> {printingInv.note}
              </div>
            )}
          </div>
        );
      })()}
    </section>
  );
}
