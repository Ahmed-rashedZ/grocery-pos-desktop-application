import { useMemo, useRef, useState } from "react";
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
} from "lucide-react";
import {
  Product,
  PurchaseInvoice,
  PurchaseItem,
  Store,
  STORE_STORAGE_KEY,
  api,
  demo,
  desktop,
  getStoreCategories,
  money,
  round,
} from "./data";
import { calcMargin, getStoreThresholds, migrateStore } from "./utils/inventory";
import { todayISO } from "./utils/expenses";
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
): DraftLine {
  const built = buildPurchaseItem(p, mode, qty, costEntered, saleEntered);
  return {
    ...built,
    costEntered: round(Math.max(0, costEntered)),
    saleEntered: built.salePriceEntered ?? round(Math.max(0, saleEntered)),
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

  // Step 1: Supplier, Invoice & Payment info
  const [supplierName, setSupplierName] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invDate, setInvDate] = useState(() => todayISO());
  const [payMode, setPayMode] = useState<PayMode>("cash");
  const [payMethod, setPayMethod] = useState<"cash" | "card">("cash");
  const [splitCash, setSplitCash] = useState("");
  const [splitCard, setSplitCard] = useState("");
  const [recordExpense, setRecordExpense] = useState(true);
  const [note, setNote] = useState("");
  const [extraOpen, setExtraOpen] = useState(false);

  // Step 2: Invoice items & search/scanner
  const [items, setItems] = useState<DraftLine[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [showCatalog, setShowCatalog] = useState(false);
  const [lastAddedHint, setLastAddedHint] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Quick New Product Modal state
  const [qpOpen, setQpOpen] = useState(false);
  const [qpName, setQpName] = useState("");
  const [qpCode, setQpCode] = useState("");
  const [qpCat, setQpCat] = useState<number>(0);
  const [qpUnitKind, setQpUnitKind] = useState<"piece" | "box" | "weight">("piece");
  const [qpBoxSize, setQpBoxSize] = useState("12");
  const [qpCost, setQpCost] = useState("");
  const [qpPrice, setQpPrice] = useState("");
  const [qpMinStock, setQpMinStock] = useState("");
  const [qpExpiryDate, setQpExpiryDate] = useState("");
  const [qpExpiryDays, setQpExpiryDays] = useState("");
  const [qpError, setQpError] = useState("");
  const [qpSaving, setQpSaving] = useState(false);

  // Supplier payment modal
  const [payingInv, setPayingInv] = useState<PurchaseInvoice | null>(null);
  const [supPayAmount, setSupPayAmount] = useState("");
  const [supPayMethod, setSupPayMethod] = useState<"cash" | "card">("cash");
  const [supPayNote, setSupPayNote] = useState("");

  // Shared error / busy state
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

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
  const thresholds = useMemo(() => getStoreThresholds(db), [db.lowStockThreshold, db.expiryAlertDays]);

  const trimmedQuery = searchTerm.trim().toLowerCase();
  const filteredProducts = useMemo(() => {
    if (!trimmedQuery) return products;
    return products.filter(
      (p) =>
      p.name.toLowerCase().includes(trimmedQuery) ||
      (p.code && p.code.toLowerCase().includes(trimmedQuery)),
    );
  }, [products, searchTerm]);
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
const selectedProd = pickProductId ? productById.get(pickProductId) ?? null : null;

// Map productId -> total units already staged in this purchase invoice
// Original quantities per product when editing (to preview true stock delta)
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
    const prev = map.get(it.productId) ?? 0;
    map.set(it.productId, milliToQty(qtyToMilli(prev) + qtyToMilli(it.totalUnits)));
    map.set(it.productId, (map.get(it.productId) ?? 0) + qtyToMilli(it.totalUnits));
  }
  return map;
}, [items]);

// Payment breakdown preview for Step 1 & Step 2 footer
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

function openNewModal() {
  setEditingInv(null);
  setStep(1);
  setSupplierName("");
  setSupplierPhone("");
  setInvoiceNo("");
  setInvDate(todayISO());
  setPayMode("cash");
  setPayMethod("cash");
  setSplitCash("");
  setSplitCard("");
  setRecordExpense(true);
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
  setSearchTerm("");
  setNewOpen(true);
  if (!pickProductId && products.length) {
    selectProduct(products[0]);
  }
  setTimeout(() => searchInputRef.current?.focus(), 120);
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
      return toDraftLine(p, it.mode, it.qtyEntered, costEntered, saleEntered);
    }
    return {
      ...it,
      costEntered,
      saleEntered,
      salePriceEntered: saleEntered,
      expectedProfit: round((saleEntered - costEntered) * it.qtyEntered),
    };
  });
  setItems(loaded);
  setModalOpen(true);
}

function selectProduct(p: Product) {
  setPickProductId(p.id);
  const mode = defaultModeFor(p);
  setPickMode(mode);
  setPickCost(String(defaultCostFor(p, mode) || ""));
  setPickQty("1");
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
    mode: "piece" | "box" | "weight",
    qtyToAdd: number,
    costEntered: number,
    opts?: { mode?: "piece" | "box" | "weight"; qty?: number; cost?: number; sale?: number },
  ) {
    setError("");
    if (!Number.isFinite(qtyToAdd) || qtyToAdd <= 0) {
      setError("أدخل كمية صحيحة أكبر من صفر");
      return false;
    }
    if (!Number.isFinite(costEntered) || costEntered < 0) {
      setError("أدخل سعر جملة صحيحاً");
      return false;
    }
    const mode = opts?.mode ?? defaultModeFor(p);
    const qtyToAdd = opts?.qty ?? 1;
    const costEntered = opts?.cost ?? defaultCostFor(p, mode);
    const saleEntered = opts?.sale ?? defaultSalePriceFor(p, mode);

    const baseItems: PurchaseItem[] = items;
    const res = upsertPurchaseItem(baseItems, p, mode, qtyToAdd, costEntered);
    const lineCost = costEntered >= 0 ? costEntered : 0;

    setItems((prev) => {
      const effectiveMode: "piece" | "box" | "weight" = isWeighted(p)
        ? "weight"
        : mode === "box" && p.boxSize && p.boxSize > 1
          ? "box"
          : "piece";
      const idx = prev.findIndex(
        (it) =>
          it.productId === p.id &&
          it.mode ===
          (isWeighted(p)
            ? "weight"
            : mode === "box" && p.boxSize && p.boxSize > 1
              ? "box"
              : "piece"),
        (it) => it.productId === p.id && it.mode === effectiveMode,
      );
      if (idx === -1) {
        const built = buildPurchaseItem(p, mode, qtyToAdd, lineCost);
        return [{ ...built, costEntered: lineCost }, ...prev];
        return [toDraftLine(p, effectiveMode, qtyToAdd, costEntered, saleEntered), ...prev];
      }
      const existing = prev[idx];
      const nextQty =
        existing.unit === "weight"
          ? roundQty(existing.qtyEntered + qtyToAdd)
          : Math.round(existing.qtyEntered + qtyToAdd);
      const keepCost = lineCost > 0 ? lineCost : existing.costEntered;
      const updated = buildPurchaseItem(p, existing.mode, nextQty, keepCost);
      const keepCost = opts?.cost !== undefined ? opts.cost : existing.costEntered;
      const keepSale = opts?.sale !== undefined ? opts.sale : existing.saleEntered;
      const next = prev.slice();
      next[idx] = { ...updated, costEntered: keepCost };
      next[idx] = toDraftLine(p, effectiveMode, nextQty, keepCost, keepSale);
      return next;
    });

    const lbl = modeLabel(
      isWeighted(p)
        ? "weight"
        : mode === "box" && p.boxSize && p.boxSize > 1
          ? "box"
          : "piece",
      isWeighted(p) ? "weight" : mode === "box" && p.boxSize && p.boxSize > 1 ? "box" : "piece",
      p.boxSize,
    );
    setLastAddedHint(
      res.merged
        ? `تمت زيادة "${p.name}" إلى ${res.totalQty} (${lbl})`
        : `تمت إضافة "${p.name}" (+${qtyToAdd} ${lbl})`,
    );
    return true;
    setLastAddedHint(`تمت إضافة "${p.name}" (+${qtyToAdd} ${lbl})`);
  }

  function addSelectedLine() {
    if (!selectedProd) return setError("اختر صنفاً موجوداً من القائمة أولاً");
    const qty = Number(pickQty);
    const enteredCost = Number(pickCost || 0);
    if (addOrIncrementProduct(selectedProd, pickMode, qty, enteredCost)) {
      setPickQty("1");
      searchInputRef.current?.focus();
    }
  }

  function quickAddProduct(p: Product) {
    const mode = defaultModeFor(p);
    const cost = defaultCostFor(p, mode);
    selectProduct(p);
    addOrIncrementProduct(p, mode, 1, cost);
  }

  function handleSearchEnter() {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return;
    // Exact barcode match first
    const exactCode = products.find((p) => (p.code || "").toLowerCase() === q);
    const target = exactCode ?? (filteredProducts.length === 1 ? filteredProducts[0] : null);
    if (!target) {
      if (filteredProducts.length > 0) {
        selectProduct(filteredProducts[0]);
        setError("");
      } else {
        setError("لا يوجد صنف مطابق للبحث أو الباركود — أضفه من شاشة المنتجات أولاً");
        if (filteredProducts.length === 0) {
          setError(`الصنف "${searchTerm.trim()}" غير موجود — اضغط «+ إنشاء صنف جديد» لإضافته مباشرة`);
        }
        return;
      }
      quickAddProduct(target);
      addOrIncrementProduct(target);
      setSearchTerm("");
      searchInputRef.current?.focus();
    }

    function updateDraftLine(
      idx: number,
      patch: { qtyEntered?: number; costEntered?: number; mode?: "piece" | "box" | "weight" },
      patch: {
        qtyEntered?: number;
        costEntered?: number;
        saleEntered?: number;
        mode?: "piece" | "box" | "weight";
      },
    ) {
      setItems((prev) => {
        const target = prev[idx];
        if (!target) return prev;
        const p = productById.get(target.productId);
        if (!p) return prev;
        const nextMode = patch.mode ?? target.mode;
        const nextQty = patch.qtyEntered !== undefined ? patch.qtyEntered : target.qtyEntered;
        const nextCost =
          patch.costEntered !== undefined
            ? patch.costEntered
            : patch.mode && patch.mode !== target.mode
              ? defaultCostFor(p, nextMode)
              : target.costEntered;
        const nextQty =
          patch.qtyEntered !== undefined ? patch.qtyEntered : target.qtyEntered;
        if (!Number.isFinite(nextQty) || nextQty <= 0) return prev;
        const safeCost = Number.isFinite(nextCost) && nextCost >= 0 ? nextCost : 0;
        const rebuilt = buildPurchaseItem(p, nextMode, nextQty, safeCost);

        let nextCost =
          patch.costEntered !== undefined ? patch.costEntered : target.costEntered;
        let nextSale =
          patch.saleEntered !== undefined ? patch.saleEntered : target.saleEntered;

        if (p && patch.mode && patch.mode !== target.mode) {
          nextCost = defaultCostFor(p, nextMode);
          nextSale = defaultSalePriceFor(p, nextMode);
        }

        if (!Number.isFinite(nextCost) || nextCost < 0) nextCost = 0;
        if (!Number.isFinite(nextSale) || nextSale < 0) nextSale = 0;

        const next = prev.slice();
        next[idx] = { ...rebuilt, costEntered: safeCost };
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
      const step = it.unit === "weight" ? delta * 0.5 : delta;
      const nextQty =
        it.unit === "weight"
          ? roundQty(it.qtyEntered + step)
          : Math.round(it.qtyEntered + step);
      if (nextQty <= 0) {
        setItems((prev) => prev.filter((_, i) => i !== idx));
        return;
      }
      updateDraftLine(idx, { qtyEntered: nextQty });
    }

    const previewNewStockForPicker = useMemo(() => {
      if (!selectedProd) return null;
      const qty = Number(pickQty);
      if (!Number.isFinite(qty) || qty <= 0) return null;
      const weighted = isWeighted(selectedProd);
      const boxSize =
        !weighted && pickMode === "box" && selectedProd.boxSize && selectedProd.boxSize > 1
          ? selectedProd.boxSize
          : 0;
      const addingUnits = weighted
        ? roundQty(qty)
        : boxSize > 1
          ? Math.round(qty) * boxSize
          : Math.round(qty);
      const alreadyStaged = stagedUnitsByProduct.get(selectedProd.id) ?? 0;
      const afterAll = milliToQty(
        qtyToMilli(selectedProd.stock) + qtyToMilli(alreadyStaged) + qtyToMilli(addingUnits),
      );
      return {
        current: selectedProd.stock,
        alreadyStaged,
        addingUnits,
        afterAll,
        unit: weighted ? ("weight" as const) : ("piece" as const),
        // Open quick new-product modal, smartly pre-filling name or barcode from search box
        function openQuickProductModal(seedText ?: string) {
        const raw = (seedText ?? searchTerm).trim();
        const looksLikeBarcode = /^\d{4,}$/.test(raw);
        setQpName(looksLikeBarcode ? "" : raw);
        setQpCode(looksLikeBarcode ? raw : "");
        setQpCat(categories[0]?.id ?? 0);
        setQpUnitKind("piece");
        setQpBoxSize("12");
        setQpCost("");
        setQpPrice("");
        setQpMinStock("");
        setQpExpiryDate("");
        setQpExpiryDays("");
        setQpError("");
        setQpOpen(true);
      }

      const qpPreviewMargin = useMemo(() => {
        const c = Number(qpCost);
        const pr = Number(qpPrice);
        if (!Number.isFinite(c) || !Number.isFinite(pr) || (c <= 0 && pr <= 0)) {
          return null;
        }
        return calcMargin(Math.max(0, c), Math.max(0, pr));
      }, [qpCost, qpPrice]);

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
        if (!Number.isFinite(costRaw) || costRaw < 0 || !Number.isFinite(priceRaw) || priceRaw < 0) {
          return setQpError("أدخل أسعاراً صحيحة (0 أو أكثر)");
        }
        // If box mode and user entered box cost/price, convert to unit cost/price cleanly
        const unitCost = isBox && boxSizeNum ? round(costRaw / boxSizeNum) : round(costRaw);
        const unitPrice = isBox && boxSizeNum ? round(priceRaw / boxSizeNum) : round(priceRaw);

        const payload = {
          name: cleanName,
          code: qpCode.trim(),
          cat: qpCat,
          unit: (isWeight ? "weight" : "piece") as "piece" | "weight",
          ...(isBox && boxSizeNum ? { boxSize: boxSizeNum } : {}),
          cost: unitCost,
          price: unitPrice,
          ...(qpMinStock.trim() !== "" ? { minStock: Number(qpMinStock) } : {}),
          ...(qpExpiryDate.trim() ? { expiryDate: qpExpiryDate.trim() } : {}),
          ...(qpExpiryDays.trim() !== "" ? { expiryAlertDays: Number(qpExpiryDays) } : {}),
        };
      }, [selectedProd, pickQty, pickMode, stagedUnitsByProduct]);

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

      // Immediately stage the newly created product into the current invoice without losing existing lines!
      const addMode: "piece" | "box" | "weight" = isWeight ? "weight" : isBox ? "box" : "piece";
      addOrIncrementProduct(created, {
        mode: addMode,
        qty: 1,
        cost: costRaw,
        sale: priceRaw,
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

  async function submitPurchase() {
    setError("");
    if (!supplierName.trim()) return setError("أدخل اسم المورد أو محل الجملة");
    if (!items.length) return setError("أضف صنفاً واحداً على الأقل للفاتورة");
    if (!supplierName.trim()) {
      setStep(1);
      return setError("أدخل اسم المورد أو محل الجملة");
    }
    if (!items.length) {
      setStep(2);
      return setError("أضف صنفاً واحداً على الأقل للفاتورة");
    }
    const total = draftTotals.total;
    const actualPaid =
      payStatus === "cash"
        ? total
        : payStatus === "credit"
          ? 0
          : Number(paidNow || 0);
    if (!Number.isFinite(actualPaid) || actualPaid < 0 || actualPaid > total) {
      return setError(`المبلغ المدفوع يجب أن يكون بين 0 و ${money(total)}`);
      if (total <= 0) {
        return setError("إجمالي الفاتورة يجب أن يكون أكبر من صفر — أدخل سعر الشراء للبنود");
      }

      const cleanItems: PurchaseItem[] = items.map(
        ({ costEntered: _c, saleEntered: _s, ...rest }) => rest,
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

      setWorking(true);
      try {
        const cleanItems: PurchaseItem[] = items.map(({ costEntered: _c, ...rest }) => rest);
        const payload = {
          invoiceNo: invoiceNo.trim(),
          supplierName: supplierName.trim(),
          supplierPhone: supplierPhone.trim(),
          date: invDate,
          items: cleanItems,
          paidNow: actualPaid,
          paymentMethod: payMethod,
          recordAsExpense: recordExpense,
          note: note.trim(),
        };
        if (desktop) {
          const res = await api().create_purchase_invoice(payload);
          if (!res?.ok) return setError(res?.error || "تعذّر حفظ فاتورة المشتريات");
          onUpdateStore(migrateStore(res.state, demo));
          if (editingInv) {
            const payload = {
              purchaseId: editingInv.id,
              invoiceNo: invoiceNo.trim(),
              supplierName: supplierName.trim(),
              supplierPhone: supplierPhone.trim(),
              date: invDate,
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
            notify(`تم تعديل فاتورة المشتريات وتحديث المخزون والأسعار فوراً`);
          } else {
            const res = createPurchaseInStore(db, { ...payload, user });
            if (!res.ok) return setError(res.error);
            localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
            onUpdateStore(res.store);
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
              items: cleanItems,
              paidNow,
              cashPaid: cashVal,
              cardPaid: cardVal,
              paymentMode: payMode,
              paymentMethod: cardVal > 0 && cashVal === 0 ? ("card" as const) : ("cash" as const),
              recordAsExpense: recordExpense,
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
          setNewOpen(false);
          setSupplierName("");
          setSupplierPhone("");
          setInvoiceNo("");
          setNote("");
          setItems([]);
          setPaidNow("");
          setLastAddedHint("");
          notify(`تم حفظ فاتورة المشتريات (${cleanItems.length} أصناف) وتحديث المخزون والتكلفة`);
        } catch (err) {
          console.error("create_purchase_invoice failed:", err);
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
            recordAsExpense: true,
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
          setSupPayNote("");
          notify("تم تسجيل سداد المورد بنجاح");
        } catch (err) {
          console.error("pay_supplier_invoice failed:", err);
          setError("حدث خطأ أثناء تسجيل السداد");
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
            <button className="primary purchase-open-btn" onClick={openNewModal}>
              <Plus />
              <Plus size={19} />
              فاتورة شراء جديدة
            </button>
          </div>

          <div className="metrics alert-metrics">
            <div className="metric-card">
              <span>عدد فواتير المشتريات</span>
              <h2>{allSummary.count}</h2>
            </div>
            <div className="metric-card">
              <span>إجمالي المشتريات</span>
              <h2>{money(allSummary.totalSpend)}</h2>
            </div>
            <div className="metric-card">
              <span>المدفوع للموردين</span>
              <h2 className="green">{money(allSummary.totalPaid)}</h2>
            </div>
            <div className={"metric-card " + (allSummary.totalPayable > 0 ? "is-danger" : "")}>
              <span>ذمم للموردين (آجل متبقي)</span>
              <h2 className={allSummary.totalPayable > 0 ? "red" : ""}>
                {money(allSummary.totalPayable)}
              </h2>
            </div>
          </div>

          <div className="tablebox">
            {purchases.length === 0 ? (
              <div className="empty-analytics">
                لا توجد فواتير مشتريات مسجلة بعد. اضغط «فاتورة شراء جديدة» لتوريد
                عدة أصناف دفعة واحدة وتحديث المخزون وتكلفة الشراء تلقائياً.
                عدة أصناف، إنشاء أصناف جديدة مباشرةً، وتحديث أسعار الشراء والبيع في
                المخزون ونقطة البيع تلقائياً.
              </div>
            ) : (
              <table>
                <table className="purchases-list-table">
                  <thead>
                    <tr>
                      <th>رقم الفاتورة</th>
                      <th>المورد</th>
                      <th>التاريخ</th>
                      <th>عدد البنود</th>
                      <th>البنود</th>
                      <th>الإجمالي</th>
                      <th>الربح المتوقع</th>
                      <th>المدفوع / المتبقي</th>
                      <th>الحالة</th>
                      <th></th>
                      <th>إجراءات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {purchases.map((inv) => {
                      const rem = getPurchaseRemaining(inv);
                      const expProfit =
                        inv.expectedProfit !== undefined
                          ? inv.expectedProfit
                          : round(inv.items.reduce((s, x) => s + (x.expectedProfit ?? 0), 0));
                      const hasProfit = inv.expectedProfit !== undefined || inv.items.some((x) => x.expectedProfit !== undefined);
                      return (
                        <tr key={inv.id}>
                          <td>
                            <strong dir="ltr">{inv.invoiceNo}</strong>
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
                          <td>{inv.items.length} صنف</td>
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
                            {rem > 0.004 && (
                              <div className="purchase-row-actions">
                                <button
                                  type="button"
                                  className="mini-btn is-pay-trigger"
                                  onClick={() => {
                                    setPayingInv(inv);
                                    setSupPayAmount(rem.toFixed(2));
                                    setError("");
                                  }}
                                  className="mini-btn"
                                  onClick={() => openEditModal(inv)}
                                >
                                  سداد للمورد
                                  <Pencil size={13} />
                                  تعديل
                                </button>
                      )}
                                {rem > 0.004 && (
                                  <button
                                    type="button"
                                    className="mini-btn is-pay-trigger"
                                    onClick={() => {
                                      setPayingInv(inv);
                                      setSupPayAmount(rem.toFixed(2));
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

      {newOpen && (
              {/* ===== 2-STEP PURCHASE INVOICE MODAL (CREATE / EDIT) ===== */ }
      {modalOpen && (
              <div
                className="overlay"
                onMouseDown={(e) => {
                  if (!working && e.target === e.currentTarget) setNewOpen(false);
                  if (!working && !qpOpen && e.target === e.currentTarget) {
                    setModalOpen(false);
                  }
                }}
              >
                <div className="dialog dialog-purchase">
                  <div className="purchase-modal-head">
                    <h2>
                      <Truck size={22} /> فاتورة مشتريات / توريد جديدة
                      <div className="dialog dialog-purchase-v2">
                        {/* Header + 2-Step Tabs */}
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
                          </h2>
                        </div>
                        <button
                          type="button"
                          className="purchase-close-x"
                          aria-label="إغلاق"
                          onClick={() => setNewOpen(false)}
                          onClick={() => setModalOpen(false)}
                        >
                          <X size={20} />
                        </button>
                      </div>

                      {/* Supplier & Invoice Metadata */}
                      <div className="purchase-meta-grid">
                        <label>
                          اسم المورد / محل الجملة
                          <input
                            list="suppliers-list"
                            placeholder="مثال: شركة النور للجملة"
                            value={supplierName}
                            onChange={(e) => setSupplierName(e.target.value)}
                          />
                          <datalist id="suppliers-list">
                            {supplierNames.map((n) => (
                              <option key={n} value={n} />
                            ))}
                          </datalist>
                        </label>
                        <label>
                          هاتف المورد (اختياري)
                          <input
                            dir="ltr"
                            placeholder="09xxxxxxxx"
                            value={supplierPhone}
                            onChange={(e) => setSupplierPhone(e.target.value)}
                          />
                        </label>
                        <label>
                          رقم فاتورة المورد
                          <input
                            dir="ltr"
                            placeholder="تلقائي إن تُرك فارغاً"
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

                        {/* 2-Column Workspace: Right = Pick Existing Products, Left = Multi-Item Invoice */}
                        <div className="purchase-workspace">
                          {/* Right Column: Search/Scan Existing Products + Quick Add */}
                          <div className="purchase-col purchase-picker-col">
                            <div className="purchase-col-head">
                              <strong>
                                <PackagePlus size={18} /> الأصناف الموجودة (زيادة الرصيد)
                              </strong>
                              <small>{filteredProducts.length} صنف</small>
                              {/* ----- STEP 1: SUPPLIER & PAYMENT ----- */}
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
                                  </div>

                                  <div className="purchase-search-box">
                                    <Search size={18} />
                                    <input
                                      ref={searchInputRef}
                                      placeholder="ابحث باسم الصنف أو امسح الباركود + Enter..."
                                      value={searchTerm}
                                      onChange={(e) => setSearchTerm(e.target.value)}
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
                                    <span className="purchase-scan-badge" title="امسح الباركود لإضافة الصنف فوراً">
                                      <ScanBarcode size={16} />
                                    </span>
                                  </div>

                                  {/* Selected Product Detailed Adder */}
                                  {selectedProd && (
                                    <div className="purchase-selected-card">
                                      <div className="purchase-selected-top">
                                        <div>
                                          <strong>{selectedProd.name}</strong>
                                          <small className="block-note">
                                            الرصيد الحالي:{" "}
                                            <b>
                                              {formatQty(
                                                selectedProd.stock,
                                                isWeighted(selectedProd) ? "weight" : "piece",
                                              )}
                                            </b>
                                            {selectedProd.code ? ` • باركود: ${selectedProd.code}` : ""}
                                          </small>
                                        </div>
                                        {!isWeighted(selectedProd) &&
                                          selectedProd.boxSize &&
                                          selectedProd.boxSize > 1 ? (
                                          <div className="seg-group purchase-seg-lg">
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
                            className={pickMode === "piece" ? "is-active" : ""}
                            className={
                              "pv2-mode-btn" + (payMode === val ? " is-active" : "")
                            }
                            onClick={() => {
                              setPickMode("piece");
                              setPickCost(String(defaultCostFor(selectedProd, "piece") || ""));
                              setPayMode(val);
                              setError("");
                            }}
                          >
                            قطعة
                            <Icon size={18} />
                            <span>{lbl}</span>
                          </button>
                          <button
                            type="button"
                            className={pickMode === "box" ? "is-active" : ""}
                            onClick={() => {
                              setPickMode("box");
                              setPickCost(String(defaultCostFor(selectedProd, "box") || ""));
                            }}
                          >
                            صندوق ×{selectedProd.boxSize}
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
                                                      <label className="check-row pv2-check">
                                                        <input
                                                          type="checkbox"
                                                          checked={recordExpense}
                                                          onChange={(e) => setRecordExpense(e.target.checked)}
                                                        />
                                                        تسجيل المبلغ تلقائياً في سجل المصروفات (مشتريات جملة)
                                                      </label>
                                                    </div>
                                                  ) : (
                                                  <span className="status-pill is-none">
                                                    {isWeighted(selectedProd) ? "بالوزن (كجم)" : "بالقطعة"}
                                                  </span>
                      )}
                                                </div>

                                              <div className="purchase-selected-inputs">
                                                <label>
                                                  {pickMode === "weight"
                                                    ? "الوزن المضاف (كجم)"
                                                    : pickMode === "box"
                                                      ? "عدد الصناديق"
                                                      : "عدد القطع"}
                                                  <div className="purchase-stepper">
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        const step = pickMode === "weight" ? 0.5 : 1;
                                                        const next = Math.max(
                                                          step,
                                                          pickMode === "weight"
                                                            ? roundQty(Number(pickQty || 0) - step)
                                                            : Math.round(Number(pickQty || 0) - step),
                                                        );
                                                        setPickQty(String(next));
                                                      }}
                                                    >
                                                      <Minus size={17} />
                                                    </button>
                                                    <input
                                                      type="number"
                                                      inputMode="decimal"
                                                      min="0.001"
                                                      step={pickMode === "weight" ? "0.001" : "1"}
                                                      value={pickQty}
                                                      onChange={(e) => setPickQty(e.target.value)}
                                                      onKeyDown={(e) => {
                                                        if (e.key === "Enter") {
                                                          e.preventDefault();
                                                          addSelectedLine();
                                                        }
                                                      }}
                                                    />
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        const step = pickMode === "weight" ? 0.5 : 1;
                                                        const next =
                                                          pickMode === "weight"
                                                            ? roundQty(Number(pickQty || 0) + step)
                                                            : Math.round(Number(pickQty || 0) + step);
                                                        setPickQty(String(Math.max(step, next)));
                                                      }}
                                                    >
                                                      <Plus size={17} />
                                                    </button>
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
                                                          {draftTotals.total > 0 && (
                                                            <span>
                                                              المتبقي آجل للمورد:{" "}
                                                              <b
                                                                className={
                                                                  paymentPreview.overpaid
                                                                    ? "red"
                                                                    : paymentPreview.remaining > 0
                                                                      ? "red"
                                                                      : "green"
                                                                }
                                                              >
                                                                {paymentPreview.overpaid
                                                                  ? "يتجاوز الإجمالي!"
                                                                  : money(paymentPreview.remaining)}
                                                              </b>
                                                            </span>
                                                          )}
                                                        </div>
                                                        <label className="check-row pv2-check">
                                                          <input
                                                            type="checkbox"
                                                            checked={recordExpense}
                                                            onChange={(e) => setRecordExpense(e.target.checked)}
                                                          />
                                                          تسجيل المدفوع تلقائياً في سجل المصروفات (مشتريات جملة)
                                                        </label>
                                                      </div>
                      </label>
                                                <label>
                                                  {pickMode === "box"
                                                    ? "سعر شراء الصندوق (د.ل)"
                                                    : pickMode === "weight"
                                                      ? "سعر شراء الكيلو (د.ل)"
                                                      : "سعر شراء القطعة (د.ل)"}
                                                  <input
                                                    className="purchase-cost-input"
                                                    type="number"
                                                    inputMode="decimal"
                                                    min="0"
                                                    step="0.01"
                                                    value={pickCost}
                                                    onChange={(e) => setPickCost(e.target.value)}
                                                    onKeyDown={(e) => {
                                                      if (e.key === "Enter") {
                                                        e.preventDefault();
                                                        addSelectedLine();
                                                      }
                                                    }}
                                                  />
                                                </label>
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

                                            {/* Collapsible secondary details & notes */}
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

                                            {previewNewStockForPicker && (
                                              <div className="purchase-stock-preview">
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

                                            {/* ----- STEP 2: LINE ITEMS, SALE PRICE SYNC & TOTALS ----- */}
                                            {step === 2 && (
                                              <div className="pv2-body pv2-step2">
                                                {/* Search / Scan + "+ إنشاء صنف جديد" Bar */}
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

                                                {/* Search Results or Toggleable Catalog */}
                                                {showSearchResults && (
                                                  <div className="pv2-results-panel">
                                                    {filteredProducts.length === 0 ? (
                                                      <div className="pv2-no-match">
                                                        <span>
                                                          الرصيد: <b>{formatQty(previewNewStockForPicker.current, previewNewStockForPicker.unit)}</b>
                                                          لا يوجد صنف مطابق لـ <b>«{searchTerm.trim()}»</b> في المخزون.
                                                        </span>
                                                        <ArrowLeft size={14} />
                                                        <span className="green">
                                                          بعد الحفظ:{" "}
                                                          <b>{formatQty(previewNewStockForPicker.afterAll, previewNewStockForPicker.unit)}</b>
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

                                                    <button
                                                      type="button"
                                                      className="primary purchase-add-main-btn"
                                                      onClick={addSelectedLine}
                                                    >
                                                      <Plus size={19} />
                                                      {items.some(
                                                        (it) =>
                                                          it.productId === selectedProd.id && it.mode === pickMode,
                                                      )
                                                        ? `زيادة الكمية على "${selectedProd.name}" في الفاتورة`
                                                        : `أضف "${selectedProd.name}" للفاتورة`}
                                                    </button>
                                                  </div>
                                                )}

                                                {lastAddedHint && (
                                                  <div className="purchase-added-toast">{lastAddedHint}</div>
                                                )}

                                                {/* Quick-pick list of existing products */}
                                                <div className="purchase-product-list">
                                                  {filteredProducts.length === 0 ? (
                                                    <div className="purchase-list-empty">
                                                      لا يوجد صنف مطابق. يمكنك إضافته من شاشة «المنتجات» أولاً ثم
                                                      توريده هنا.
                                                    </div>
                                                  ) : (
                                                    filteredProducts.map((p) => {
                                                      const staged = stagedUnitsByProduct.get(p.id) ?? 0;
                                                      const isSel = pickProductId === p.id;
                                                      const unit: "piece" | "weight" = isWeighted(p) ? "weight" : "piece";
                                                      const defMode = defaultModeFor(p);
                                                      const defCost = defaultCostFor(p, defMode);
                                                      return (
                                                        <div
                                                          key={p.id}
                                                          className={
                                                            "purchase-prod-row" +
                                                            (isSel ? " is-selected" : "") +
                                                            (staged > 0 ? " is-staged" : "")
                                                          }
                                                          onClick={() => selectProduct(p)}
                                                        >
                                                          <div className="purchase-prod-info">
                                                            <strong>{p.name}</strong>
                                                            <small>
                                                              المتوفر: <b>{formatQty(p.stock, unit)}</b>
                                                              {defMode === "box" && p.boxSize
                                                                ? ` • صندوق ×${p.boxSize}`
                                                                : ""}
                                                              {defCost > 0 ? ` • آخر شراء: ${money(defCost)}` : ""}
                                                            </small>
                                                          </div>
                                                          <div className="purchase-prod-actions">
                                                            {staged > 0 && (
                                                              <span className="purchase-staged-badge">
                                                                +{formatQty(staged, unit)}
                                                              </span>
                                                            )}
                                                            <button
                                                              type="button"
                                                              className="purchase-quick-plus"
                                                              title={`إضافة سريعة (+1 ${modeLabel(defMode, p.boxSize)})`}
                                                              onClick={(e) => {
                                                                e.stopPropagation();
                                                                quickAddProduct(p);
                                                              }}
                                                            >
                                                              <Plus size={16} />
                                                              <span>1</span>
                                                            </button>
                                                          </div>
                                                        </div>
                                                      );
                                                    })
                                                  )}
                                                </div>
                                              </div>

              {/* Left Column: Current Multi-Item Invoice */}
                                            <div className="purchase-col purchase-cart-col">
                                              <div className="purchase-col-head">
                                                <strong>بنود الفاتورة الحالية ({items.length})</strong>
                                                {items.length > 0 && (
                                                  <button
                                                    type="button"
                                                    className="purchase-clear-all"
                                                    onClick={() => setItems([])}
                                                  >
                                                    تفريغ الكل
                                                  </button>
                                                )}
                                              </div>

                                              <div className="purchase-lines-scroll">
                                                {/* Main Focus: Clean Multi-Item Invoice Table / Cards */}
                                                <div className="pv2-items-area">
                                                  {items.length === 0 ? (
                                                    <div className="purchase-empty-invoice">
                                                      <Truck size={34} />
                                                      <strong>الفاتورة جاهزة لاستقبال عدة أصناف</strong>
                                                      <div className="pv2-empty-state">
                                                        <Truck size={36} />
                                                        <strong>ابدأ بإضافة بنود الفاتورة</strong>
                                                        <small>
                                                          اضغط زر <b>+1</b> بجانب أي صنف موجود على اليمين أو امسح
                                                          الباركود لإضافة أكثر من منتج وتزويد رصيده في نفس الفاتورة.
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
                    items.map((it, idx) => {
                      const p = productById.get(it.productId);
                                                      const curStock = p ? p.stock : 0;
                                                      const afterStock = milliToQty(
                                                      qtyToMilli(curStock) +
                                                      qtyToMilli(stagedUnitsByProduct.get(it.productId) ?? 0),
                                                      );
                                                      const canBox =
                        p && !isWeighted(p) && p.boxSize && p.boxSize > 1;
                                                      return (
                                                      <div key={`${it.productId}-${it.mode}-${idx}`} className="purchase-line-card">
                                                        <div className="purchase-line-top">
                                                          <div>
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
                                                                const lineMargin = calcMargin(it.costEntered, it.saleEntered);
                                                                const priceChanged =
                                                                  p !== undefined &&
                                                                  Math.round(it.saleEntered * 100) !==
                                                                  Math.round(defaultSalePriceFor(p, it.mode) * 100);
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
                            {/* Product & Stock Delta */}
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
                            <div className="purchase-line-total-wrap">
                              <b className="purchase-line-total">
                                {money(it.lineTotal)}
                              </b>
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
                          </div>

                          <div className="purchase-line-controls">
                            {canBox && (
                              <div className="seg-group purchase-seg-sm">
                            {/* Qty Stepper */}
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
                                  className={it.mode === "piece" ? "is-active" : ""}
                                  onClick={() => updateDraftLine(idx, { mode: "piece" })}
                                  onClick={() => bumpLineQty(idx, -1)}
                                >
                                  قطعة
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
                                  className={it.mode === "box" ? "is-active" : ""}
                                  onClick={() => updateDraftLine(idx, { mode: "box" })}
                                  onClick={() => bumpLineQty(idx, 1)}
                                >
                                  صندوق ×{p!.boxSize}
                                  <Plus size={16} />
                                </button>
                              </div>
                            )}
                            </div>

                            <div className="purchase-stepper is-compact">
                              <button
                                type="button"
                                onClick={() => bumpLineQty(idx, -1)}
                              >
                                <Minus size={15} />
                              </button>
                            {/* Cost Input */}
                            <label className="pv2-col-num">
                              <span>{costLabel}</span>
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0.001"
                                step={it.unit === "weight" ? "0.001" : "1"}
                                value={it.qtyEntered}
                                min="0"
                                step="0.01"
                                value={it.costEntered}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  if (Number.isFinite(v) && v > 0) {
                                    updateDraftLine(idx, { qtyEntered: v });
                                  if (Number.isFinite(v) && v >= 0) {
                                    updateDraftLine(idx, { costEntered: v });
                                  }
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => bumpLineQty(idx, 1)}
                              >
                                <Plus size={15} />
                              </button>
                            </div>
                            </label>

                            <label className="purchase-inline-cost">
                            {/* Sale Price Sync Input */}
                            <label className="pv2-col-num">
                              <span>
                                {it.mode === "box"
                                  ? "سعر الصندوق"
                                  : it.mode === "weight"
                                    ? "سعر الكيلو"
                                    : "سعر القطعة"}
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
                                value={it.costEntered}
                                value={it.saleEntered}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  if (Number.isFinite(v) && v >= 0) {
                                    updateDraftLine(idx, { costEntered: v });
                                    updateDraftLine(idx, { saleEntered: v });
                                  }
                                }}
                              />
                            </label>

                            {/* Live Calculated Profit Margin */}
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
                                {lineMargin.percent.toFixed(1)}%
                              </span>
                              <small
                                className={
                                  lineMargin.isLoss ? "red" : lineMargin.profit > 0 ? "green" : ""
                                }
                              >
                                {lineMargin.profit >= 0 ? "+" : ""}
                                {money(it.expectedProfit ?? 0)}
                              </small>
                            </div>

                            {/* Line Total */}
                            <div className="pv2-col-total">
                              <b>{money(it.lineTotal)}</b>
                            </div>

                            {/* Delete */}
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
                        </div>
                                                                );
                                                              })
                        );
                      })}
                                                            </div>
                  )}
                                                          </div>
                                                        </div>
                                                      </div>

                                                      {/* Bottom Summary & Payment Footer */}
                                                      <div className="purchase-footer">
                                                        <div className="purchase-pay-row">
                                                          <div className="purchase-total-badge">
                                                            <small>إجمالي الفاتورة ({items.length} أصناف)</small>
                                                            <b>{money(draftTotals.total)}</b>
                                                          </div>
                                                          {/* Totals & Save Footer */}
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

                                                            <div className="seg-group purchase-seg-lg">
                                                              {(
                                                                [
                                                                  ["cash", "نقدي (مدفوعة)"],
                                                                  ["partial", "دفع جزئي"],
                                                                  ["credit", "آجل (ذمة مورد)"],
                                                                ] as const
                                                              ).map(([v, lbl]) => (
                                                                <button
                                                                  key={v}
                                                                  type="button"
                                                                  className={payStatus === v ? "is-active" : ""}
                                                                  onClick={() => setPayStatus(v)}
                                                                >
                                                                  {lbl}
                                                                </button>
                                                              ))}
                                                            </div>
                                                            {error && (
                                                              <div className="status-banner is-error pv2-err">
                                                                <AlertCircle size={17} />
                                                                <span>{error}</span>
                                                              </div>
                                                            )}

                                                            {payStatus === "partial" && (
                                                              <label className="purchase-partial-inp">
                                                                <span>المدفوع الآن (د.ل)</span>
                                                                <input
                                                                  type="number"
                                                                  min="0"
                                                                  max={draftTotals.total}
                                                                  step="0.01"
                                                                  value={paidNow}
                                                                  onChange={(e) => setPaidNow(e.target.value)}
                                                                />
                                                              </label>
                                                            )}

                                                            {payStatus !== "credit" && (
                                                              <div className="seg-group purchase-seg-lg">
                                                                <div className="pv2-footer-actions">
                                                                  <button
                                                                    type="button"
                                                                    className={payMethod === "cash" ? "is-active" : ""}
                                                                    onClick={() => setPayMethod("cash")}
                                                                    className="secondary shift-touch-btn"
                                                                    disabled={working}
                                                                    onClick={() => goToStep(1)}
                                                                  >
                                                                    <Banknote size={15} /> كاش
                                                                    رجوع لبيانات المورد
                                                                  </button>
                                                                  <button
                                                                    type="button"
                                                                    className={payMethod === "card" ? "is-active" : ""}
                                                                    onClick={() => setPayMethod("card")}
                                                                    className="primary shift-touch-btn pv2-save-cta"
                                                                    disabled={working || items.length === 0}
                                                                    onClick={submitPurchase}
                                                                  >
                                                                    <CreditCard size={15} /> بطاقة
                                                                    <CheckCircle2 size={20} />
                                                                    {working
                                                                      ? "جاري الحفظ والتحديث..."
                                                                      : editingInv
                                                                        ? "حفظ التعديلات وتحديث المخزون والأسعار"
                                                                        : "اعتماد الفاتورة وتحديث المخزون والأسعار"}
                                                                  </button>
                                                                </div>
                )}
                                                              </div>
              </div>
            )}
                                                        </div>
                                                      </div>
      )}

                                                      <div className="purchase-footer-bottom">
                                                        <div className="purchase-footer-options">
                                                          {payStatus !== "credit" && (
                                                            <label className="check-row">
                                                              <input
                                                                type="checkbox"
                                                                checked={recordExpense}
                                                                onChange={(e) => setRecordExpense(e.target.checked)}
                                                              />
                                                              تسجيل في المصروفات (مشتريات جملة)
                                                            </label>
                                                          )}
                                                          <input
                                                            className="purchase-note-input"
                                                            placeholder="ملاحظات على فاتورة الشراء (اختياري)"
                                                            value={note}
                                                            onChange={(e) => setNote(e.target.value)}
                                                          />
                                                          {/* ===== QUICK NEW PRODUCT MODAL (INSIDE INVOICE) ===== */}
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
                                                                      autoFocus
                                                                      placeholder="مثال: عصير مانجو 1 لتر"
                                                                      value={qpName}
                                                                      onChange={(e) => {
                                                                        setQpName(e.target.value);
                                                                        setQpError("");
                                                                      }}
                                                                    />
                                                                  </label>
                                                                  <label>
                                                                    الباركود (اختياري)
                                                                    <input
                                                                      dir="ltr"
                                                                      placeholder="امسح أو اكتب الباركود"
                                                                      value={qpCode}
                                                                      onChange={(e) => setQpCode(e.target.value)}
                                                                    />
                                                                  </label>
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
                                                                    <button
                                                                      type="button"
                                                                      className="primary purchase-save-btn"
                                                                      disabled={working}
                                                                      onClick={submitPurchase}
                                                                    >
                                                                      <CheckCircle2 size={20} />
                                                                      {working
                                                                        ? "جاري الحفظ..."
                                                                        : items.length > 0
                                                                          ? `حفظ الفاتورة (${items.length} أصناف) وتحديث المخزون`
                                                                          : "حفظ الفاتورة وتحديث المخزون والتكلفة"}
                                                                    </button>
                                                                  </div>
                                                                  {error && <div className="status-banner is-error">{error}</div>}
                                                                </div>

                                                                {qpUnitKind === "box" && (
                                                                  <label>
                                                                    عدد القطع داخل الصندوق الواحد *
                                                                    <input
                                                                      type="number"
                                                                      min="2"
                                                                      step="1"
                                                                      value={qpBoxSize}
                                                                      onChange={(e) => setQpBoxSize(e.target.value)}
                                                                    />
                                                                  </label>
                                                                )}

                                                                <div className="pv2-grid-2">
                                                                  <label>
                                                                    {qpUnitKind === "box"
                                                                      ? "سعر شراء الصندوق (اختياري)"
                                                                      : qpUnitKind === "weight"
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
                                                                    {qpUnitKind === "box"
                                                                      ? "سعر بيع الصندوق (اختياري)"
                                                                      : qpUnitKind === "weight"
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
                                                                      {money(qpPreviewMargin.profit)} ({qpPreviewMargin.percent.toFixed(1)}%)
                                                                    </b>
                                                                  </div>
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
                                                        </section>
                                                        );
}
