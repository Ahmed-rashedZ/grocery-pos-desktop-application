import { sendTicket } from "./DeviceSettings";
import { useReader, useScanner } from "./scanner";
import { playScanBeep } from "./utils/stocktake";
import ShiftWaste from "./ShiftWaste";
import HealthPanel from "./HealthPanel";
import { HeartPulse } from "lucide-react";
import { useState, useEffect, useRef, useMemo } from "react";
import {
  Monitor,
  ReceiptText,
  Package,
  Warehouse,
  ChartColumn,
  Settings,
  ChevronDown,
  Calculator,
  Search,
  ScanBarcode,
  Plus,
  Minus,
  Trash2,
  ShoppingCart,
  Pause,
  Play,
  Tag,
  Banknote,
  CreditCard,
  CheckCircle2,
  X,
  Printer,
  LogOut,
  Clock3,
  LayoutGrid,
  List,
  UserRound,
  Star,
  Box,
  Layers,
  Delete,
  Check,
  Pencil,
  AlertTriangle,
  Split,
  RotateCcw,
  Wallet,
  Eye,
  EyeOff,
  Scale,
  BookUser,
  Truck,
  KeyRound,
  Copy,
} from "lucide-react";
import {
  STORE_STORAGE_KEY,
  demo,
  initial,
  api,
  desktop,
  CashierPermissions,
  Shift,
  ShiftType,
  Store,
  Sale,
  Product,
  HeldInvoice,
  QUICK_CAT,
  getStoreCategories,
  money,
  round,
  invoice,
  dateText,
  pics,
} from "./data";
import {
  countStoreAlerts,
  getExpiryAlert,
  getStockAlert,
  migrateStore,
} from "./utils/inventory";
import {
  applyReturnToStore,
  computeRefundBreakdown,
  findReturnableSales,
  formatPaymentLabel,
  getRecentSoldProductIds,
  getSalePaymentSplit,
  validateSplitPayment,
} from "./utils/sales";
import {
  calcLineTotal,
  itemCents,
  findProductByScaleCode,
  formatQty,
  getScaleConfig,
  isWeighted,
  milliToQty,
  parseScaleBarcode,
  qtyToMilli,
  roundQty,
} from "./utils/weight";
import Manager from "./Manager";
import { copyToClipboard } from "./utils/clipboard";
import { CategoryStrip, TenderPanel, loadDeviceLayout, useDeviceLayout } from "./Touch";
import TouchKeyboard, { TouchKeyboardButton } from "./TouchKeyboard";
import { NivoMark, NivoWordmark } from "./NivoLogo";
import {
  SHIFT_TYPE_LABELS,
  addShiftExpenseInStore,
  calcShiftMetrics,
  calcVariance,
  closeShiftInStore,
  formatOpenShiftBlockMessage,
  getAnyOpenShift,
  getOpenShift,
  getShiftCashierLabel,
  isShiftFromPreviousDay,
  openShiftInStore,
} from "./utils/shifts";
import {
  DEFAULT_PERMISSIONS,
  DEMO_RECOVERY_KEY,
  getDemoAdminName,
  loadDemoCashiers,
  setDemoAdminName,
} from "./CashiersSettings";
import PurchasesPanel from "./PurchasesPanel";
import { EXPENSE_CATEGORIES } from "./utils/expenses";
import {
  addCustomerInStore,
  createCreditSaleInStore,
  getCustomerDebtSummaries,
} from "./utils/debts";
import DebtsPanel from "./DebtsPanel";
const tabs = [
  "نقطة البيع",
  "المبيعات",
  "المنتجات",
  "المخزون",
  "التقارير",
  "الإعدادات",
  "المصروفات",
  "الديون",
  "المشتريات",
  "صحة المحل",
];
const navItems: { index: number; Icon: typeof Monitor }[] = [
  { index: 0, Icon: Monitor },
  { index: 9, Icon: HeartPulse },
  { index: 1, Icon: ReceiptText },
  { index: 2, Icon: Package },
  { index: 3, Icon: Warehouse },
  { index: 8, Icon: Truck },
  { index: 6, Icon: Wallet },
  { index: 7, Icon: BookUser },
  { index: 4, Icon: ChartColumn },
];
const DEMO_PINS_KEY = "nivo-demo-pins";
export function getDemoPins(): Record<string, string> {
  try {
    const raw = JSON.parse(
      localStorage.getItem(DEMO_PINS_KEY) ||
      localStorage.getItem("zad-demo-pins") ||
      "null",
    );
    if (raw && typeof raw === "object") {
      return {
        أدمن: typeof raw["أدمن"] === "string" ? raw["أدمن"] : "1234",
        كاشير: typeof raw["كاشير"] === "string" ? raw["كاشير"] : "0000",
      };
    }
  } catch {
    // ignore
  }
  return { أدمن: "1234", كاشير: "0000" };
}
export function setDemoPins(pins: Record<string, string>) {
  localStorage.setItem(DEMO_PINS_KEY, JSON.stringify(pins));
}
export function Photo({ p }: { p: Product }) {
  return p.pic ? (
    <img alt={p.name} src={pics[`./items/${p.pic}.webp`] || p.pic} />
  ) : (
    <Package size={33} />
  );
}
const start = desktop ? demo : initial();
type Cart = Record<number, number>;
const initialCart: Cart =
  !desktop && start === demo ? { 1: 1, 2: 2, 3: 1 } : {};
function boxSummary(qty: number, price: number, boxSize?: number, salePrice?: number, boxes = 0) {
  if (!boxSize || boxSize < 1) return "";
  const boxPrice = money(salePrice || round(price * boxSize));
  if (!boxes) return `الصندوق: ${boxSize} ق (${boxPrice})`;
  const rem = qty - boxes * boxSize;
  return rem
    ? `${boxes} صندوق + ${rem} ق • الصندوق ${boxSize} ق (${boxPrice})`
    : `${boxes} صندوق • الصندوق ${boxSize} ق (${boxPrice})`;
}
const HELD_STORAGE_KEY = "nivo-held-invoices";
function loadHeld(): HeldInvoice[] {
  try {
    const raw = JSON.parse(
      localStorage.getItem(HELD_STORAGE_KEY) ||
      localStorage.getItem("zad-held-invoices") ||
      "[]",
    );
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}
function persistHeld(list: HeldInvoice[]) {
  try {
    localStorage.setItem(HELD_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors cleanly
  }
}
export default function App() {
  const [training, setTraining] = useState(false);
  return <Session key={String(training)} training={training} setTraining={setTraining} />;
}

const installed = desktop;
function Session({ training, setTraining }: { training: boolean; setTraining: (v: boolean) => void }) {
  const desktop = installed && !training;
  const layout = useDeviceLayout();
  const touch = layout !== "normal";
  const fast = layout === "fast";
  const [removed, setRemoved] = useState<{
    id: number; name: string; qty: number; boxes: number; expires: number;
  } | null>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const [padOpen, setPadOpen] = useState(false);
  const openQuantity = (id: number) => {
    selectLine(id);
    if (matchMedia("(max-height: 684px), (max-width: 930px)").matches) setPadOpen(true);
  };
  const [db, setDb] = useState(() => training
    ? { ...structuredClone(demo), name: "تدريب • فاتورة غير فعلية", expenses: [] }
    : start),
    [user, setUser] = useState(training ? "كاشير" : desktop ? "" : "أدمن"),
    [page, go] = useState(0),
    [modal, show] = useState(desktop ? "تحميل" : ""),
    [msg, say] = useState(""),
    [clock, tick] = useState(new Date()),
    [receipt, view] = useState<Sale | null>(null);
  const [cart, setCart] = useState<Cart>(training ? {} : initialCart),
    [heldList, setHeldList] = useState<HeldInvoice[]>(training ? [] : loadHeld),
    [cat, filter] = useState(QUICK_CAT),
    [q, search] = useState(""),
    [list, toggle] = useState(fast),
    [discount, off] = useState(0),
    [method, pay] = useState("نقدي"),
    [amount, cash] = useState(""),
    [splitCard, setSplitCard] = useState(""),
    [splitCash, setSplitCash] = useState(""),
    [returnQuery, setReturnQuery] = useState(""),
    [returnProductId, setReturnProductId] = useState<number | null>(null),
    [returnSaleId, setReturnSaleId] = useState<number | null>(null),
    [returnQty, setReturnQty] = useState(1),
    [returnReason, setReturnReason] = useState("ترجيع زبون"),
    [showPin, setShowPin] = useState(false),
    [busy, wait] = useState(false),
    [selectedId, setSelectedId] = useState<number | null>(
      !training && Object.keys(initialCart).length ? Number(Object.keys(initialCart)[0]) : null,
    ),
    [entryMode, setEntryMode] = useState<"piece" | "box">("piece"),
    [padBuffer, setPadBuffer] = useState(""),
    [boxes, setBoxes] = useState<Cart>({}),
    [boxOverrides, setBoxOverrides] = useState<Record<number, number>>({}),
    [pickingBox, setPickingBox] = useState(false),
    [customBox, setCustomBox] = useState(""),
    [shiftOpeningCash, setShiftOpeningCash] = useState("0"),
    [shiftCashierName, setShiftCashierName] = useState(""),
    [shiftType, setShiftType] = useState<ShiftType>("daily"),
    [actorId, setActorId] = useState<number>(),
    [actorName, setActorName] = useState(training ? "كاشير" : desktop ? "" : "أدمن"),
    [perms, setPerms] = useState<CashierPermissions>({
      canReturn: true,
      canDiscount: true,
      canDebts: true,
      canCreditSale: true,
      canPurchases: true,
      canReports: true,
      canInventory: true,
    }),
    [loginAccounts, setLoginAccounts] = useState<{ type: string; id: string | number; name: string }[]>([
      { type: "admin", id: "admin", name: desktop ? "أدمن" : getDemoAdminName() },
    ]),
    [selectedAccountKey, setSelectedAccountKey] = useState("admin:admin"),
    [setupRecoveryKey, setSetupRecoveryKey] = useState(""),
    [recoveryInput, setRecoveryInput] = useState(""),
    [recoveryNewPin, setRecoveryNewPin] = useState(""),
    [recoveryErr, setRecoveryErr] = useState(""),
    [shiftActualCash, setShiftActualCash] = useState(""),
    [shiftCloseNote, setShiftCloseNote] = useState(""),
    [shiftCloseStep, setShiftCloseStep] = useState<1 | 2>(1),
    [shiftCloseError, setShiftCloseError] = useState(""),
    [shiftOpenError, setShiftOpenError] = useState(""),
    [closingShiftId, setClosingShiftId] = useState<number | null>(null),
    [shiftExpOpen, setShiftExpOpen] = useState(false),
    [shiftExpTitle, setShiftExpTitle] = useState(""),
    [shiftExpAmount, setShiftExpAmount] = useState(""),
    [shiftExpCat, setShiftExpCat] = useState<string>(EXPENSE_CATEGORIES[5]),
    [shiftExpNote, setShiftExpNote] = useState(""),
    [creditCustomerId, setCreditCustomerId] = useState<number | null>(null),
    [newCustOpen, setNewCustOpen] = useState(false),
    [newCustName, setNewCustName] = useState(""),
    [newCustPhone, setNewCustPhone] = useState(""),
    [newCustNote, setNewCustNote] = useState(""),
    [creditStep, setCreditStep] = useState<"select" | "confirm">("select"),
    [creditMode, setCreditMode] = useState<"full" | "partial">("full"),
    [creditInitialPaid, setCreditInitialPaid] = useState(""),
    [creditInitialMethod, setCreditInitialMethod] = useState<"cash" | "card">("cash"),
    [creditError, setCreditError] = useState("");
  const timer = useRef(0),
    input = useRef<HTMLInputElement>(null),
    lock = useRef(false);
  const admin = user === "أدمن",
    invoiceName = db.name || "NIVO",
    products = useMemo(() => db.products.filter((p) => !p.hidden), [db.products]),
    barcodeIndex = useMemo(() => {
      const index = new Map<string, Product>();
      for (const p of products) if (p.code && !index.has(p.code)) index.set(p.code, p);
      return index;
    }, [products]),
    storeAlerts = useMemo(() => countStoreAlerts(products, db), [products, db]),
    anyOpenShift = getAnyOpenShift(db.shifts),
    myOpenShift = user ? getOpenShift(db.shifts, user, actorName || user, actorId) : null,
    activeShift = myOpenShift,
    foreignOpenShift = anyOpenShift && !myOpenShift ? anyOpenShift : null,
    closingShift =
      (closingShiftId
        ? (db.shifts ?? []).find(
          (s) => s.id === closingShiftId && s.status === "open",
        ) ?? null
        : null) ??
      myOpenShift ??
      (admin ? anyOpenShift : null),
    isForceClosing = Boolean(
      closingShift &&
      admin &&
      closingShift.id !== myOpenShift?.id &&
      (closingShift.user !== user ||
        (closingShift.cashierName &&
          closingShift.cashierName !== (actorName || user))),
    ),
    shiftIsStale = isShiftFromPreviousDay(
      myOpenShift ?? (admin ? anyOpenShift : null),
    ),
    activeShiftMetrics = modal === "تصكير الوردية" && closingShift
      ? calcShiftMetrics(
        closingShift,
        db.sales,
        db.expenses ?? [],
        db.debtPayments ?? [],
        db.purchases ?? [],
      )
      : null,
    debtSummaries = useMemo(() =>
      modal === "إتمام البيع" && method === "آجل"
        ? getCustomerDebtSummaries(db.customers, db.sales, []) : [],
      [modal, method, db.customers, db.sales]),
    items = products
      .filter((p) => cart[p.id])
      .map((p) => {
        const qty = cart[p.id];
        const boxQty = !isWeighted(p) && p.boxSize && p.boxPrice
          ? Math.min(Math.floor(qty / p.boxSize), boxes[p.id] || 0) : 0;
        return { ...p, qty, ...(boxQty ? {boxQty} : {}) };
      }),
    sum = round(items.reduce((s, p) => s + itemCents(p) / 100, 0)),
    total = round(sum - Math.min(sum, discount)),
    term = q.trim(),
    visible = useMemo(() => products.filter(
      (p) =>
        (cat === QUICK_CAT ? Boolean(p.quick) : !cat || p.cat === cat) &&
        (!term || p.name.includes(term) || (p.code && p.code.includes(term))),
    ), [products, cat, term]),
    [productPage, setProductPage] = useState(0),
    lastProductPage = Math.max(0, Math.ceil(visible.length / 60) - 1),
    pageIndex = Math.min(productPage, lastProductPage),
    activeItem = items.find((p) => p.id === selectedId) ?? items[0] ?? null,
    activeWeighted = isWeighted(activeItem),
    effectiveBox =
      activeItem && !activeWeighted
        ? boxOverrides[activeItem.id] ?? activeItem.boxSize ?? 0
        : 0,
    enteredNum = padBuffer
      ? activeWeighted
        ? roundQty(parseFloat(padBuffer) || 0)
        : parseInt(padBuffer, 10)
      : 0,
    modeReady = activeWeighted
      ? true
      : entryMode === "piece" || effectiveBox >= 1,
    computedTarget = activeItem
      ? padBuffer
        ? activeWeighted
          ? enteredNum
          : entryMode === "box"
            ? enteredNum * effectiveBox
            : enteredNum
        : 0
      : 0,
    computedDelta = activeItem
      ? activeWeighted
        ? padBuffer && enteredNum > 0
          ? enteredNum
          : 0.25
        : entryMode === "box"
          ? (padBuffer ? enteredNum : 1) * effectiveBox
          : padBuffer
            ? enteredNum
            : 1
      : 0,
    overStock = Boolean(
      activeItem &&
      padBuffer &&
      modeReady &&
      qtyToMilli(computedTarget) > qtyToMilli(activeItem.stock),
    ),
    canRemoveDelta = Boolean(
      activeItem &&
      modeReady &&
      qtyToMilli(computedDelta) > 0 &&
      qtyToMilli(activeItem.qty) >= qtyToMilli(computedDelta),
    ),
    deltaUnits = padBuffer ? enteredNum : 1;
  useEffect(() => {
    document.title = "NIVO | منظومة المبيعات والمخزون";
  }, []);
  useEffect(() => {
    document.documentElement.dataset.layout = layout;
    toggle(layout === "fast");
  }, [layout]);

  useEffect(() => {
    if (!removed) return;
    if (modal || page || !user || cart[removed.id]) {
      setRemoved(null);
      return;
    }
    const timeout = window.setTimeout(() => setRemoved(null), removed.expires - Date.now());
    return () => clearTimeout(timeout);
  }, [removed, modal, page, user, cart]);

  useEffect(() => {
    if (!activeItem || !linesRef.current || page || modal) return;
    const row = linesRef.current.querySelector<HTMLElement>(".selected-line");
    row?.scrollIntoView({ block: "nearest" });
    if (touch && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      row?.animate([{ backgroundColor: "#b3f3d9" }, { backgroundColor: "#eefbf5" }], 520);
    }
  }, [activeItem?.id, activeItem?.qty, page, touch]);

  useEffect(() => {
    if (modal || page || !activeItem) setPadOpen(false);
  }, [modal, page, activeItem?.id]);

  useEffect(() => setProductPage(0), [cat, term]);
  function notify(t: string) {
    say(t);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => say(""), 2800);
  }
  useEffect(() => {
    let id = setInterval(() => tick(new Date()), 1000);
    if (desktop) {
      const init = async () => {
        const isCfg = await api().configured();
        await loadDeviceLayout();
        if (isCfg) {
          try {
            const list = await api().list_login_accounts();
            if (Array.isArray(list) && list.length) {
              setLoginAccounts(list);
              setSelectedAccountKey(`${list[0].type}:${list[0].id}`);
            }
          } catch (err) {
            console.error("list_login_accounts failed:", err);
          }
          show("تسجيل الدخول");
        } else {
          show("إعداد الحسابات");
        }
      };
      // WebView2 creates an empty api object before it registers the Python methods.
      if (typeof (window as any).pywebview?.api?.configured === "function") init();
      else window.addEventListener("pywebviewready", init, { once: true });
      return () => {
        clearInterval(id);
        window.removeEventListener("pywebviewready", init);
      };
    }
    if (training) {
      setActorName("متدرب");
      return () => clearInterval(id);
    }
    const extras = loadDemoCashiers().filter((c) => c.enabled);
    setActorName(getDemoAdminName());
    setLoginAccounts([
      { type: "admin", id: "admin", name: getDemoAdminName() },
      ...extras.map((c) => ({ type: "cashier", id: c.id, name: c.name })),
    ]);
    return () => clearInterval(id);
  }, []);
  async function refreshLoginAccounts(keepSelection = false) {
    if (desktop) {
      try {
        const list = await api().list_login_accounts();
        if (Array.isArray(list) && list.length) {
          setLoginAccounts(list);
          if (!keepSelection) {
            setSelectedAccountKey(`${list[0].type}:${list[0].id}`);
          } else {
            const exists = list.some(
              (a: { type: string; id: string | number }) =>
                `${a.type}:${a.id}` === selectedAccountKey,
            );
            if (!exists) setSelectedAccountKey(`${list[0].type}:${list[0].id}`);
          }
        }
      } catch (err) {
        console.error("list_login_accounts failed:", err);
      }
      return;
    }
    const extras = loadDemoCashiers().filter((c) => c.enabled);
    const list = [
      { type: "admin", id: "admin", name: getDemoAdminName() },
      ...extras.map((c) => ({ type: "cashier", id: c.id, name: c.name })),
    ];
    setLoginAccounts(list);
    if (!keepSelection) setSelectedAccountKey(`${list[0].type}:${list[0].id}`);
  }
  useEffect(() => {
    if (!user && modal === "تسجيل الدخول") {
      refreshLoginAccounts(true);
    }
  }, [user, modal]);
  useEffect(() => {
    if (shiftExpOpen) document.querySelector(".shift-expense-form")?.scrollIntoView({ block:"nearest" });
  }, [shiftExpOpen]);
  async function save(next: Store) {
    if (lock.current) return false;
    lock.current = true;
    wait(true);
    try {
      if (desktop) {
        const saved = next.sales.length === db.sales.length + 1
          ? await api().save_sale(next.sales[0])
          : await api().save(next);
        if (!saved) {
          let detail = "";
          try {
            detail = (await api().last_save_error?.()) || "";
          } catch {
            // ignore
          }
          notify(detail || "تعذّر الحفظ. أعد المحاولة أو تحقق من قاعدة البيانات");
          return false;
        }
      } else if (!training) localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(next));
      setDb(next);
      return true;
    } catch (err) {
      console.error("save failed:", err);
      const detail = err instanceof Error && err.message ? `: ${err.message}` : "";
      notify(`تعذّر الحفظ. تحقق من مساحة التخزين والصلاحيات${detail}`);
      return false;
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  async function recordWaste(p: Product, qty: number, reason: string) {
    if (!admin || lock.current) return false;
    const amount = qtyToMilli(qty);
    if (!Number.isFinite(qty) || amount <= 0 || amount > qtyToMilli(p.stock) ||
        (!isWeighted(p) && !Number.isInteger(qty)) || Math.abs(qty * 1000 - amount) > 0.00001) {
      notify("تحقق من الكمية والوحدة والرصيد المتاح");
      return false;
    }
    const stock = milliToQty(qtyToMilli(p.stock) - amount);
    if (desktop) {
      lock.current = true;
      try {
        const res = await api().record_waste(p.id, qty, reason);
        if (!res?.ok) {
          notify(res?.error || "تعذّر حفظ الهالك");
          return false;
        }
        setDb(migrateStore(res.state, demo));
      } catch {
        notify("تعذّر حفظ الهالك، تحقق من السجل قبل المحاولة مجدداً");
        return false;
      } finally {
        lock.current = false;
      }
    } else {
      const date = new Date().toISOString();
      const loss = Math.round(Math.round(p.cost * 100) * amount / 1000) / 100;
      if (!await save({
        ...db,
        products: db.products.map(item => item.id === p.id ? {...item, stock} : item),
        moves: [{name: p.name, from: p.stock, to: stock, reason, date}, ...db.moves],
        waste: [{shiftId: anyOpenShift?.id ?? null, productId:p.id, name:p.name, unit:p.unit, user:actorName || user, reason, qty, date, loss}, ...(db.waste ?? [])],
      })) return false;
    }
    notify("تم تسجيل الهالك وخصم الكمية من المخزون");
    return true;
  }
  function add(p: Product, d?: number) {
    const weighted = isWeighted(p);
    const delta =
      d !== undefined
        ? d
        : weighted
          ? Math.min(1, p.stock)
          : 1;
    if (delta < 0 && qtyToMilli((cart[p.id] || 0) + delta) <= 0) {
      return removeLine(p);
    }
    if (delta > 0) {
      if (activeItem?.id !== p.id) {
        setEntryMode("piece");
        setPickingBox(false);
      }
      setSelectedId(p.id);
      setPadBuffer("");
    }
    if (delta < 0 && p.boxSize) {
      const max = Math.max(0, Math.floor(((cart[p.id] || 0) + delta) / p.boxSize));
      setBoxes(b => ({...b, [p.id]:Math.min(b[p.id] || 0, max)}));
    }
    setCart((c) => {
      const curMilli = qtyToMilli(c[p.id] || 0);
      const nextMilli = curMilli + qtyToMilli(delta);
      const stockMilli = qtyToMilli(p.stock);
      if (nextMilli > stockMilli) {
        queueMicrotask(() =>
          notify("الكمية المتوفرة: " + formatQty(p.stock, p.unit)),
        );
        return c;
      }
      if (nextMilli <= 0) {
        const next = { ...c };
        delete next[p.id];
        return next;
      }
      return { ...c, [p.id]: milliToQty(nextMilli) };
    });
  }
  function selectLine(id: number) {
    setSelectedId(id);
    setPadBuffer("");
    if (activeItem?.id !== id) {
      setEntryMode("piece");
      setPickingBox(false);
    }
  }
  function setLineQty(p: Product, targetQty: number, deltaBoxes?: number) {
    const targetMilli = qtyToMilli(targetQty);
    const stockMilli = qtyToMilli(p.stock);
    if (targetMilli <= 0) {
      notify(isWeighted(p) ? "أدخل وزناً أكبر من صفر" : "أدخل كمية 1 أو أكثر");
      return false;
    }
    if (targetMilli > stockMilli) {
      notify("الكمية المتوفرة: " + formatQty(p.stock, p.unit));
      return false;
    }
    if (p.boxSize && p.boxPrice) {
      const max = Math.floor(targetQty / p.boxSize);
      const count = entryMode === "box" && effectiveBox === p.boxSize
        ? (deltaBoxes === undefined ? max : Math.min(max, Math.max(0, (boxes[p.id] || 0) + deltaBoxes)))
        : Math.min(max, boxes[p.id] || 0);
      setBoxes(b => ({...b, [p.id]:count}));
    }
    setCart((c) => ({ ...c, [p.id]: milliToQty(targetMilli) }));
    return true;
  }
  function switchMode(mode: "piece" | "box") {
    if (activeWeighted) return;
    setEntryMode(mode);
    setPadBuffer("");
    if (mode === "box" && activeItem && !(boxOverrides[activeItem.id] ?? activeItem.boxSize)) {
      setPickingBox(true);
    } else {
      setPickingBox(false);
    }
  }
  function chooseBoxSize(size: number) {
    if (!activeItem || !Number.isFinite(size) || size < 1) return;
    const clean = Math.floor(size);
    setBoxOverrides((o) => ({ ...o, [activeItem.id]: clean }));
    setPickingBox(false);
    setCustomBox("");
    setEntryMode("box");
    setPadBuffer("");
  }
  function pressDigit(digit: string) {
    if (!activeItem) return;
    if (activeWeighted) {
      setPadBuffer((b) => {
        if (digit === ".") {
          if (b.includes(".")) return b;
          return b ? b + "." : "0.";
        }
        if (b === "0") return digit;
        const dotIdx = b.indexOf(".");
        if (dotIdx !== -1 && b.length - dotIdx - 1 >= 3) return b;
        if (b.length >= 7) return b;
        return b + digit;
      });
      return;
    }
    if (entryMode === "box" && effectiveBox < 1) {
      setPickingBox(true);
      notify("حدد عدد القطع في الصندوق أولاً");
      return;
    }
    setPadBuffer((b) => {
      if (b === "0") return digit;
      if (b.length >= 4) return b;
      return b + digit;
    });
  }
  function applyQuickWeight(kg: number) {
    if (!activeItem || !activeWeighted) return;
    if (setLineQty(activeItem, kg)) {
      setPadBuffer("");
      notify(
        `${activeItem.name}: ${formatQty(kg, "weight")} (${money(calcLineTotal(activeItem.price, kg))})`,
      );
    }
  }
  function applyPad() {
    if (!activeItem) return;
    if (activeWeighted) {
      if (!padBuffer) return;
      if (setLineQty(activeItem, computedTarget)) {
        setPadOpen(false);
        notify(
          `${activeItem.name}: ${formatQty(computedTarget, "weight")} (${money(calcLineTotal(activeItem.price, computedTarget))})`,
        );
        setPadBuffer("");
      }
      return;
    }
    if (entryMode === "box" && effectiveBox < 1) {
      setPickingBox(true);
      return notify("حدد عدد القطع في الصندوق أولاً");
    }
    if (!padBuffer) return;
    if (setLineQty(activeItem, computedTarget)) {
      setPadOpen(false);
      if (entryMode === "box") {
        notify(`${enteredNum} صندوق = ${computedTarget} قطعة`);
      }
      setPadBuffer("");
    }
  }
  function undoRemoval() {
    if (!removed || Date.now() >= removed.expires || cart[removed.id]) return;
    const p = products.find(product => product.id === removed.id);
    setRemoved(null);
    if (!p || qtyToMilli(p.stock) < qtyToMilli(removed.qty)) return notify("راجع الكمية المتوفرة");
    setCart(c => ({ ...c, [p.id]: removed.qty }));
    setBoxes(b => ({ ...b, [p.id]: removed.boxes }));
    selectLine(p.id);
  }

  function removeLine(p: Product) {
    if (!cart[p.id]) return;
    setRemoved({ id: p.id, name: p.name, qty: cart[p.id], boxes: boxes[p.id] ?? 0, expires: Date.now() + 5000 });
    setBoxes(b => ({...b, [p.id]:0}));
    if (activeItem?.id === p.id) {
      setSelectedId(null);
      setPadBuffer("");
      setEntryMode("piece");
      setPickingBox(false);
    }
    setCart((c) => {
      const next = { ...c };
      delete next[p.id];
      return next;
    });
  }
  function incrementPad() {
    if (!activeItem) return;
    if (!activeWeighted && entryMode === "box" && effectiveBox < 1) {
      setPickingBox(true);
      return notify("حدد عدد القطع في الصندوق أولاً");
    }
    if (qtyToMilli(computedDelta) <= 0) return notify("أدخل كمية أكبر من صفر");
    const nextQty = milliToQty(qtyToMilli(activeItem.qty) + qtyToMilli(computedDelta));
    if (setLineQty(activeItem, nextQty, deltaUnits)) {
      if (activeWeighted) {
        notify(`+${formatQty(computedDelta, "weight")}`);
      } else if (entryMode === "box") {
        notify(
          `تمت إضافة ${deltaUnits} صندوق (+${computedDelta} قطعة)`,
        );
      }
      setPadBuffer("");
    }
  }
  function decrementPad() {
    if (!activeItem) return;
    if (!activeWeighted && entryMode === "box" && effectiveBox < 1) {
      setPickingBox(true);
      return notify("حدد عدد القطع في الصندوق أولاً");
    }
    if (qtyToMilli(computedDelta) <= 0) return notify("أدخل كمية أكبر من صفر");
    if (qtyToMilli(activeItem.qty) < qtyToMilli(computedDelta)) {
      return notify(
        activeWeighted
          ? `الوزن الموجود: ${formatQty(activeItem.qty, "weight")}`
          : entryMode === "box"
            ? `الموجود (${activeItem.qty}) أقل من ${deltaUnits} صندوق (${computedDelta} قطعة)`
            : `الكمية الموجودة: ${activeItem.qty}`,
      );
    }
    const nextMilli = qtyToMilli(activeItem.qty) - qtyToMilli(computedDelta);
    if (nextMilli <= 0) {
      removeLine(activeItem);
      return;
    }
    const nextQty = milliToQty(nextMilli);
    if (setLineQty(activeItem, nextQty, -deltaUnits)) {
      if (activeWeighted) {
        notify(`−${formatQty(computedDelta, "weight")}`);
      } else if (entryMode === "box") {
        notify(
          `تم حذف ${deltaUnits} صندوق (-${computedDelta} قطعة)`,
        );
      }
      setPadBuffer("");
    }
  }
  function scan(code: string): boolean {
    const trimmed = code.trim();
    const exact = barcodeIndex.get(trimmed);
    const cfg = getScaleConfig(db);
    const parsed = !exact && cfg.enabled ? parseScaleBarcode(trimmed, cfg) : null;
    const p = exact ?? (parsed && findProductByScaleCode(products, parsed.itemCode));
    if (!p || (parsed && !isWeighted(p))) {
      notify(parsed ? "باركود الميزان غير مرتبط بصنف موزون" : "الباركود غير مسجل");
      return false;
    }
    const qty = parsed?.weightKg ?? (isWeighted(p) ? Math.min(1, p.stock) : 1);
    if (qty <= 0 || qtyToMilli(cart[p.id] || 0) + qtyToMilli(qty) > qtyToMilli(p.stock)) {
      notify("الكمية المتوفرة: " + formatQty(p.stock, p.unit));
      return false;
    }
    add(p, qty);
    search("");
    if (parsed) notify(`ميزان: ${p.name} (${formatQty(qty, "weight")})`);
    return true;
  }
  function openCloseShiftModal(target?: Shift | null) {
    setClosingShiftId(target?.id ?? null);
    setShiftActualCash("");
    setShiftCloseNote("");
    setShiftExpOpen(false);
    setShiftCloseStep(1);
    setShiftCloseError("");
    show("تصكير الوردية");
  }
  function openOpenShiftModal() {
    setShiftOpenError("");
    setShiftCashierName(actorName || user);
    setShiftOpeningCash("0");
    setShiftType("daily");
    show("فتح وردية");
  }
  function checkout(preferred = method) {
    if (!items.length) return;
    if (items.some((p) => p.qty > p.stock))
      return notify("راجع الكميات المتاحة");
    if (foreignOpenShift || (!admin && !myOpenShift)) {
      openOpenShiftModal();
      return notify(
        foreignOpenShift
          ? formatOpenShiftBlockMessage(foreignOpenShift)
          : "افتح وردية عمل أولاً لبدء تسجيل المبيعات",
      );
    }
    cash("");
    confirmPayment("");
    setSplitCard("");
    setSplitCash("");
    setNewCustOpen(false);
    setCreditStep("select");
    setCreditMode("full");
    setCreditInitialPaid("");
    setCreditInitialMethod("cash");
    setCreditError("");
    if (preferred === "آجل" && creditCustomerId === null && db.customers?.length) {
      setCreditCustomerId(db.customers[0].id);
    }
    show("إتمام البيع");
  }
  async function handleQuickAddCustomer() {
    if (!newCustName.trim()) return notify("أدخل اسم الزبون");
    wait(true);
    try {
      if (desktop) {
        const res = await api().add_customer({
          name: newCustName.trim(),
          phone: newCustPhone.trim(),
          note: newCustNote.trim(),
        });
        if (!res?.ok) return notify(res?.error || "تعذّر إضافة الزبون");
        setDb(migrateStore(res.state, demo));
        setCreditCustomerId(res.customer.id);
      } else {
        const res = addCustomerInStore(db, {
          name: newCustName.trim(),
          phone: newCustPhone.trim(),
          note: newCustNote.trim(),
        });
        if (!res.ok) return notify(res.error);
        if (!training) localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        setDb(res.store);
        setCreditCustomerId(res.customer.id);
      }
      setNewCustName("");
      setNewCustPhone("");
      setNewCustNote("");
      setNewCustOpen(false);
      notify("تمت إضافة الزبون واختياره للفاتورة");
    } catch (err) {
      console.error("handleQuickAddCustomer failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      setCreditError(`حدث خطأ أثناء إضافة الزبون: ${detail}`);
      notify(`حدث خطأ أثناء إضافة الزبون: ${detail}`);
    } finally {
      wait(false);
    }
  }
  async function handleOpenShift() {
    setShiftOpenError("");
    if (anyOpenShift) {
      const msgTxt = formatOpenShiftBlockMessage(anyOpenShift);
      setShiftOpenError(msgTxt);
      return notify(msgTxt);
    }
    const val = shiftOpeningCash.trim() ? Number(shiftOpeningCash) : 0;
    if (!Number.isFinite(val) || val < 0) {
      const msgTxt = "أدخل رصيداً افتتاحياً صحيحاً (0 أو أكثر)";
      setShiftOpenError(msgTxt);
      return notify(msgTxt);
    }
    wait(true);
    try {
      if (desktop) {
        const res = await api().open_shift({
          cashierName: shiftCashierName.trim() || actorName || user,
          shiftType,
          openingCash: val,
        });
        if (!res?.ok) {
          const errTxt = res?.error || "تعذّر فتح الوردية";
          setShiftOpenError(errTxt);
          return notify(errTxt);
        }
        setDb(migrateStore(res.state, demo));
      } else {
        const res = openShiftInStore(db, {
          user,
          cashierName: shiftCashierName.trim() || actorName || user,
          shiftType,
          openingCash: val,
        });
        if (!res.ok) {
          setShiftOpenError(res.error);
          return notify(res.error);
        }
        if (!training) localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        setDb(res.store);
      }
      setShiftOpenError("");
      show("");
      notify("تم فتح الوردية وتسجيل الرصيد الافتتاحي");
    } catch (err) {
      console.error("open_shift failed:", err);
      const errTxt = "حدث خطأ أثناء فتح الوردية";
      setShiftOpenError(errTxt);
      notify(errTxt);
    } finally {
      wait(false);
    }
  }
  async function handleAddShiftExpense() {
    if (!closingShift) return;
    setShiftCloseError("");
    const amt = Number(shiftExpAmount);
    if (!shiftExpTitle.trim() || !Number.isFinite(amt) || amt <= 0) {
      const errTxt = "أدخل بيان المصروف ومبلغاً أكبر من صفر";
      setShiftCloseError(errTxt);
      return notify(errTxt);
    }
    wait(true);
    try {
      if (desktop) {
        const res = await api().add_shift_expense({
          shiftId: closingShift.id,
          title: shiftExpTitle.trim(),
          amount: amt,
          category: shiftExpCat,
          note: shiftExpNote.trim(),
        });
        if (!res?.ok) {
          const errTxt = res?.error || "تعذّر تسجيل المصروف";
          setShiftCloseError(errTxt);
          return notify(errTxt);
        }
        setDb(migrateStore(res.state, demo));
      } else {
        const res = addShiftExpenseInStore(db, {
          shiftId: closingShift.id,
          user,
          title: shiftExpTitle.trim(),
          amount: amt,
          category: shiftExpCat,
          note: shiftExpNote.trim(),
        });
        if (!res.ok) {
          setShiftCloseError(res.error);
          return notify(res.error);
        }
        if (!training) localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        setDb(res.store);
      }
      setShiftExpTitle("");
      setShiftExpAmount("");
      setShiftExpNote("");
      setShiftExpOpen(false);
      notify("تم تسجيل المصروف النقدي ضمن الوردية");
    } catch (err) {
      console.error("add_shift_expense failed:", err);
      const errTxt = "حدث خطأ أثناء تسجيل المصروف";
      setShiftCloseError(errTxt);
      notify(errTxt);
    } finally {
      wait(false);
    }
  }
  async function handleCloseShift() {
    if (!closingShift) return;
    setShiftCloseError("");
    const actual = shiftActualCash.trim() === "" ? NaN : Number(shiftActualCash);
    if (!Number.isFinite(actual) || actual < 0) {
      const errTxt = "أدخل النقد الفعلي المعدود في الدرج (0 أو أكثر)";
      setShiftCloseError(errTxt);
      return notify(errTxt);
    }
    wait(true);
    try {
      if (desktop) {
        const res = await api().close_shift({
          shiftId: closingShift.id,
          actualCash: actual,
          note: shiftCloseNote.trim(),
        });
        if (!res?.ok) {
          const errTxt = res?.error || "تعذّر تصكير الوردية";
          setShiftCloseError(errTxt);
          return notify(errTxt);
        }
        setDb(migrateStore(res.state, demo));
        const v = res.shift?.variance ?? 0;
        const tag = res.shift?.forceClosed ? "تصكير إجباري للوردية" : "تم تصكير الوردية";
        notify(
          `${tag} #${closingShift.id} • ${Math.abs(v) < 0.005 ? "مطابق تماماً" : v < 0 ? `عجز ${money(v)}` : `زيادة +${money(v)}`}`,
        );
      } else {
        const res = closeShiftInStore(db, {
          shiftId: closingShift.id,
          actualCash: actual,
          note: shiftCloseNote.trim(),
          user,
          cashierName: actorName || user,
          isAdmin: admin,
        });
        if (!res.ok) {
          setShiftCloseError(res.error);
          return notify(res.error);
        }
        if (!training) localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        setDb(res.store);
        const v = res.shift.variance ?? 0;
        const tag = res.shift.forceClosed ? "تصكير إجباري للوردية" : "تم تصكير الوردية";
        notify(
          `${tag} #${closingShift.id} • ${Math.abs(v) < 0.005 ? "مطابق تماماً" : v < 0 ? `عجز ${money(v)}` : `زيادة +${money(v)}`}`,
        );
      }
      setShiftActualCash("");
      setShiftCloseNote("");
      setShiftExpOpen(false);
      setShiftCloseStep(1);
      setShiftCloseError("");
      setClosingShiftId(null);
      show("");
    } catch (err) {
      console.error("close_shift failed:", err);
      const errTxt = "حدث خطأ أثناء تصكير الوردية";
      setShiftCloseError(errTxt);
      notify(errTxt);
    } finally {
      wait(false);
    }
  }
  function updateHeld(next: HeldInvoice[]) {
    setHeldList(next);
    if (!training) persistHeld(next);
  }
  function parkCurrentInvoice() {
    if (!items.length) return notify("الفاتورة فارغة");
    const entry: HeldInvoice = {
      id: Date.now(),
      createdAt: new Date().toISOString(),
      items: { ...cart }, boxes: { ...boxes },
      discount,
      method,
    };
    updateHeld([entry, ...heldList]);
    clear();
    notify("تم وضع الفاتورة بالانتظار");
  }
  function resumeHeldInvoice(entry: HeldInvoice) {
    let remaining = heldList.filter((h) => h.id !== entry.id);
    if (items.length) {
      const parkedCurrent: HeldInvoice = {
        id: Date.now(),
        createdAt: new Date().toISOString(),
        items: { ...cart }, boxes: { ...boxes },
        discount,
        method,
      };
      remaining = [parkedCurrent, ...remaining];
    }
    updateHeld(remaining);
    setRemoved(null);
    setCart({ ...entry.items });
    setBoxes(entry.boxes ?? {});
    setBoxOverrides({});
    off(entry.discount || 0);
    pay(entry.method || "نقدي");
    setSelectedId(
      Object.keys(entry.items).length
        ? Number(Object.keys(entry.items)[0])
        : null,
    );
    setPadBuffer("");
    setEntryMode("piece");
    setPickingBox(false);
    show("");
    notify("تم استدعاء الفاتورة");
  }
  function deleteHeldInvoice(id: number) {
    updateHeld(heldList.filter((h) => h.id !== id));
    notify("تم حذف الفاتورة من الانتظار");
  }
  function openReturnModal() {
    setReturnQuery("");
    setReturnProductId(null);
    setReturnSaleId(null);
    setReturnQty(1);
    setReturnReason("ترجيع زبون");
    show("ترجيع بضاعة");
  }
  function pickReturnProduct(p: Product) {
    setReturnProductId(p.id);
    setReturnQuery(p.name);
    const matches = findReturnableSales(db.sales, p.id);
    if (matches.length === 1) {
      setReturnSaleId(matches[0].sale.id);
      setReturnQty(
        isWeighted(p) ? Math.min(0.25, matches[0].qtyInSale) : 1,
      );
    } else {
      setReturnSaleId(null);
      setReturnQty(1);
    }
  }
  async function confirmReturn() {
    if (!returnProductId || !returnSaleId || lock.current) return;
    const retProd = db.products.find((p) => p.id === returnProductId);
    const retLabel = formatQty(returnQty, retProd?.unit);
    lock.current = true;
    wait(true);
    try {
      if (desktop) {
        const res = await api().return_item({
          saleId: returnSaleId,
          productId: returnProductId,
          qty: returnQty,
          reason: returnReason,
        });
        if (!res?.ok) {
          return notify(res?.error || "تعذّر تنفيذ عملية الترجيع");
        }
        setDb(migrateStore(res.state, demo));
        notify(`تم ترجيع ${retLabel} • ردّ نقداً ${money(res.refundCash)} • بطاقة ${money(res.refundCard)}`);
        show("");
      } else {
        const res = applyReturnToStore(db, {
          saleId: returnSaleId,
          productId: returnProductId,
          qty: returnQty,
          user: actorName || user,
          reason: returnReason,
        });
        if (!res.ok) return notify(res.error);
        if (!training) localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
        setDb(res.store);
        notify(`تم ترجيع ${retLabel} • ردّ نقداً ${money(res.refundCash)} • بطاقة ${money(res.refundCard)}`);
        show("");
      }
    } catch {
      notify("حدث خطأ أثناء تنفيذ عملية الترجيع");
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  useScanner(Boolean(user), notify, code => products.some(p => p.code === code));
  useReader("page", Boolean(user) && page === 0 && !modal && !busy, scan);
  useReader("return", modal === "ترجيع بضاعة" && !busy, code => {
    const p = db.products.find(p => p.code === code);
    if (!p || !findReturnableSales(db.sales, p.id).length) {
      setReturnQuery(code);
      setReturnProductId(null);
      setReturnSaleId(null);
      notify("لا توجد فاتورة قابلة للترجيع لهذا الباركود");
      return false;
    }
    pickReturnProduct(p);
    return true;
  });
  useEffect(() => {
    if (!user || page || modal || busy) return;
    function key(e: KeyboardEvent) {
      if (e.key === "F2") {
        e.preventDefault();
        input.current?.select();
      } else if (e.key === "F9") {
        e.preventDefault();
        checkout();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function clear() {
    setRemoved(null);
    setCart({});
    setBoxes({});
    setBoxOverrides({});
    setSelectedId(null);
    setPadBuffer("");
    setEntryMode("piece");
    setPickingBox(false);
    off(0);
    pay("نقدي");
    setSplitCard("");
    setSplitCash("");
    setCreditStep("select");
    setCreditMode("full");
    setCreditInitialPaid("");
    setCreditInitialMethod("cash");
    setCreditError("");
    show("");
  }
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState("");
  const autoPrint = useRef(false);
  async function printReceipt() {
    if (training || printing || !document.getElementById("ticket")) return;
    if (!desktop || !db.directPrint) return window.print();
    setPrinting(true);
    setPrintError("");
    try {
      const result = await sendTicket(db.printer ?? "");
      if (!result.ok) setPrintError(result.error);
    } finally {
      setPrinting(false);
    }
  }
  useEffect(() => {
    if (modal !== "تفاصيل الفاتورة" || !receipt || !autoPrint.current) return;
    autoPrint.current = false;
    void printReceipt();
  }, [modal, receipt]);
  function openReceipt(s: Sale) {
    setPrintError("");
    view(s);
    show("تفاصيل الفاتورة");
  }
  const [checkedPayment, confirmPayment] = useState("");
  const paymentValues = method === "نقدي" ? [amount] : method === "مقسم" ? [splitCash, splitCard] :
    creditMode === "partial" && method === "آجل" ? [creditInitialPaid] : [];
  const suspicious = modal === "إتمام البيع" && paymentValues.some(v =>
    /^\d{8,}$/.test(v.trim()) || (v.trim().length >= 4 && products.some(p => p.code === v.trim())));
  const paymentKey = JSON.stringify([method, total, ...paymentValues]);
  async function finish() {
    if (!items.length || lock.current || busy) return;
    if (suspicious && checkedPayment !== paymentKey) {
      notify("المبلغ يشبه باركوداً. راجعه قبل تأكيد الدفع");
      return;
    }
    let cashPaid = 0;
    let cardPaid = 0;
    let cashReceived = 0;
    let paidTotal = total;

    if (method === "نقدي") {
      cashReceived = amount.trim() ? round(Number(amount)) : total;
      if (!Number.isFinite(cashReceived) || cashReceived < total) {
        return notify("المبلغ المستلم أقل من الإجمالي");
      }
      cashPaid = total;
      paidTotal = cashReceived;
    } else if (method === "بطاقة") {
      cardPaid = total;
      paidTotal = total;
    } else if (method === "مقسم") {
      const check = validateSplitPayment(total, splitCard, splitCash);
      if (!check.valid) return notify(check.error);
      cashPaid = check.cashPaid;
      cardPaid = check.cardPaid;
      cashReceived = check.cashReceived;
      paidTotal = check.paid;
    } else if (method === "آجل") {
      if (!perms.canCreditSale) return notify("لا تملك صلاحية البيع الآجل");
      setCreditError("");
      const cust = (db.customers ?? []).find((c) => c.id === creditCustomerId);
      if (!cust) {
        setCreditError("اختر زبوناً أو أضف زبوناً جديداً للفاتورة الآجلة");
        return notify("اختر زبوناً أو أضف زبوناً جديداً للفاتورة الآجلة");
      }
      if (creditStep === "select") {
        setCreditStep("confirm");
        return;
      }
      let initPaid = 0;
      if (creditMode === "partial") {
        const raw = creditInitialPaid.trim();
        const parsed = raw === "" ? NaN : Number(raw);
        if (!Number.isFinite(parsed) || parsed < 0) {
          setCreditError("أدخل مبلغاً مدفوعاً صحيحاً (0 أو أكثر)");
          return notify("أدخل مبلغاً مدفوعاً صحيحاً (0 أو أكثر)");
        }
        if (Math.round(parsed * 100) > Math.round(total * 100)) {
          const msgTxt = `المبلغ المدفوع الآن (${money(parsed)}) لا يمكن أن يتجاوز إجمالي الفاتورة (${money(total)})`;
          setCreditError(msgTxt);
          return notify(msgTxt);
        }
        initPaid = round(parsed);
      }
      const nextSaleId =
        db.nextSaleId ??
        db.sales.reduce((m, x) => Math.max(m, x.id), 0) + 1;
      const creditSale: Sale = {
        id: nextSaleId,
        user,
        date: new Date().toISOString(),
        items: desktop ? items.map(item => item.pic ? {...item, pic: ""} : item) : items,
        total,
        discount: round(sum - total),
        paid: 0,
        method: "آجل",
        cashPaid: 0,
        cardPaid: 0,
        cashReceived: 0,
        customerId: cust.id,
        customerName: cust.name,
        creditPaid: 0,
        cashierName: activeShift
          ? getShiftCashierLabel(activeShift)
          : actorName || user,
        ...(activeShift ? { shiftId: activeShift.id } : {}),
      };
      if (lock.current) return;
      lock.current = true;
      wait(true);
      try {
        if (desktop) {
          const res = await api().create_credit_sale({
            sale: creditSale,
            initialPaid: initPaid,
            initialMethod: creditInitialMethod,
          });
          if (!res?.ok) {
            const errTxt = res?.error || "تعذّر تسجيل الفاتورة الآجلة";
            setCreditError(errTxt);
            return notify(errTxt);
          }
          setDb(migrateStore(res.state, demo));
          clear();
          autoPrint.current = db.auto && !training;
          openReceipt(res.sale);
          notify(
            initPaid > 0
              ? `تم تسجيل الفاتورة الآجلة (مدفوع ${money(initPaid)} ${creditInitialMethod === "cash" ? "كاش" : "بطاقة"} • دين ${money(round(total - initPaid))})`
              : `تم تحويل كامل الفاتورة (${money(total)}) إلى دين`,
          );
        } else {
          const res = createCreditSaleInStore(db, {
            sale: creditSale,
            initialPaid: initPaid,
            initialMethod: creditInitialMethod,
            user,
            shiftId: activeShift?.id,
          });
          if (!res.ok) {
            setCreditError(res.error);
            return notify(res.error);
          }
          if (!training) localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(res.store));
          setDb(res.store);
          clear();
          autoPrint.current = db.auto && !training;
          openReceipt(res.sale);
          notify(
            initPaid > 0
              ? `تم تسجيل الفاتورة الآجلة (مدفوع ${money(initPaid)} ${creditInitialMethod === "cash" ? "كاش" : "بطاقة"} • دين ${money(round(total - initPaid))})`
              : `تم تحويل كامل الفاتورة (${money(total)}) إلى دين`,
          );
        }
      } catch (err) {
        console.error("create_credit_sale failed:", err);
        const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
        setCreditError(`فشل حفظ الفاتورة الآجلة: ${detail}`);
        notify(`فشل حفظ الفاتورة الآجلة: ${detail}`);
      } finally {
        lock.current = false;
        wait(false);
      }
      return;
    }

    const nextSaleId =
      db.nextSaleId ??
      db.sales.reduce((m, x) => Math.max(m, x.id), 0) + 1;
    const s: Sale = {
      id: nextSaleId,
      user,
      date: new Date().toISOString(),
      items: desktop ? items.map(item => item.pic ? {...item, pic: ""} : item) : items,
      total,
      discount: round(sum - total),
      paid: paidTotal,
      method,
      cashPaid,
      cardPaid,
      cashReceived,
      cashierName: activeShift
        ? getShiftCashierLabel(activeShift)
        : actorName || user,
      ...(activeShift ? { shiftId: activeShift.id } : {}),
    };
    if (method !== "آجل" && s.paid < total) return;
    if (
      await save({
        ...db,
        nextSaleId: nextSaleId + 1,
        totalSalesCount: (db.totalSalesCount ?? db.sales.length) + 1,
        sales: [s, ...db.sales],
        products: db.products.map((p) => ({
          ...p,
          stock: cart[p.id]
            ? milliToQty(qtyToMilli(p.stock) - qtyToMilli(cart[p.id]))
            : p.stock,
        })),
      })
    ) {
      clear();
      autoPrint.current = db.auto && !training;
      openReceipt(s);
    }
  }
  async function login(form: HTMLFormElement) {
    let f = new FormData(form),
      pin = String(f.get("pin"));
    try {
      let nextShifts = db.shifts;
      let role = "أدمن";
      let accountId: number | undefined;
      let displayName = "أدمن";
      let nextPerms: CashierPermissions = {
        canReturn: true,
        canDiscount: true,
        canDebts: true,
        canCreditSale: true,
        canPurchases: true,
        canReports: true,
        canInventory: true,
      };
      if (desktop) {
        if (modal === "إعداد الحسابات") {
          const rawAdminName = String(f.get("adminName") || "").trim() || "أدمن";
          const setupRes = await api().setup_with_recovery(
            pin,
            "",
            rawAdminName,
          );
          if (!setupRes?.ok) {
            return notify(
              setupRes?.error || "اختر كلمة مرور للأدمن (4 خانات على الأقل)",
            );
          }
          const loginRes = await api().login_account("admin", "admin", pin);
          if (!loginRes?.ok) return notify(loginRes?.error || "تعذّر تسجيل الدخول");
          const migrated = migrateStore(loginRes.state, demo);
          nextShifts = migrated.shifts;
          setDb(migrated);
          setActorName(loginRes.actorName || setupRes.adminName || rawAdminName);
          setPerms(nextPerms);
          setShowPin(false);
          setUser("أدمن");
          setSetupRecoveryKey(setupRes.recoveryKey || "");
          show("مفتاح الاستعادة");
          return;
        }
        const [accType, accId] = selectedAccountKey.split(":");
        const res = await api().login_account(
          accType || "admin",
          accType === "cashier" ? Number(accId) : accId || "admin",
          pin,
        );
        if (!res?.ok) return notify(res?.error || "كلمة المرور غير صحيحة");
        const migrated = migrateStore(res.state, demo);
        nextShifts = migrated.shifts;
        role = res.role;
        accountId = res.actorId;
        displayName = res.actorName || res.role;
        nextPerms = res.permissions || DEFAULT_PERMISSIONS;
        setDb(migrated);
      } else {
        const [accType, accId] = selectedAccountKey.split(":");
        if (accType === "cashier") {
          const found = loadDemoCashiers().find((c) => c.id === Number(accId));
          if (!found || !found.enabled || found.pin !== pin) {
            return notify("كلمة المرور غير صحيحة أو الحساب معطّل");
          }
          role = "كاشير";
          displayName = found.name;
          nextPerms = { ...DEFAULT_PERMISSIONS, ...found.permissions };
        } else if (accType === "admin") {
          role = "أدمن";
          displayName = getDemoAdminName();
          const pins = getDemoPins();
          if (pin !== pins["أدمن"]) return notify("كلمة المرور غير صحيحة");
        } else {
          return notify(
            "الحساب الافتراضي تم إيقافه — اطلب من الأدمن إنشاء حساب كاشير خاص بك",
          );
        }
      }
      setShowPin(false);
      setUser(role);
      setActorId(accountId);
      setActorName(displayName);
      setPerms(nextPerms);
      const anyOpen = getAnyOpenShift(nextShifts);
      const openFound = getOpenShift(nextShifts, role, displayName, accountId);
      if (role !== "أدمن" && !openFound) {
        setShiftOpenError("");
        setShiftCashierName(displayName);
        setShiftOpeningCash("0");
        setShiftType("daily");
        show("فتح وردية");
        if (anyOpen) {
          notify(formatOpenShiftBlockMessage(anyOpen));
        }
      } else if (isShiftFromPreviousDay(openFound ?? (role === "أدمن" ? anyOpen : null))) {
        openCloseShiftModal(openFound ?? anyOpen);
        notify("تنبيه: توجد وردية مفتوحة من يوم سابق — يُنصح بتصكيرها أولاً");
      } else {
        show("");
      }
    } catch (err) {
      console.error("login failed:", err);
      notify("تعذّر فتح قاعدة البيانات");
    }
  }
  async function handleRecoverAdmin() {
    setRecoveryErr("");
    if (recoveryNewPin.trim().length < 4) {
      return setRecoveryErr("كلمة المرور الجديدة يجب أن تكون 4 خانات على الأقل");
    }
    wait(true);
    try {
      if (desktop) {
        const res = await api().reset_admin_with_recovery(
          recoveryInput.trim(),
          recoveryNewPin,
        );
        if (!res?.ok) {
          return setRecoveryErr(res?.error || "فشلت إعادة تعيين رمز الأدمن");
        }
      } else {
        const saved = localStorage.getItem(DEMO_RECOVERY_KEY) || "";
        const normIn = recoveryInput.toUpperCase().replace(/[^A-Z0-9]/g, "");
        const normSaved = saved.toUpperCase().replace(/[^A-Z0-9]/g, "");
        if (!saved || normIn !== normSaved) {
          return setRecoveryErr("مفتاح الاستعادة غير صحيح");
        }
        const cur = getDemoPins();
        setDemoPins({ ...cur, أدمن: recoveryNewPin });
      }
      setRecoveryInput("");
      setRecoveryNewPin("");
      show("تسجيل الدخول");
      notify("تمت إعادة تعيين رمز الأدمن بنجاح وتوثيقها في سجل التدقيق");
    } catch (err) {
      console.error("reset_admin_with_recovery failed:", err);
      setRecoveryErr("حدث خطأ أثناء إعادة تعيين رمز الأدمن");
    } finally {
      wait(false);
    }
  }
  const changePage = (i: number) => {
    go(i);
    show("");
    search("");
    filter(QUICK_CAT);
  };
  return (
    <>
      <header>
        <nav>
          {training && <strong className="training-note">وضع تدريبي • لا تُحفظ العمليات</strong>}
          {!training && navItems.map(
            ({ index: i, Icon }) =>
              (admin ||
                i < 2 ||
                (i === 3 && perms.canInventory) ||
                (i === 4 && perms.canReports) ||
                (i === 7 && perms.canDebts) ||
                (i === 8 && perms.canPurchases)) && (
                <button
                  key={i}
                  className={page === i ? "selected" : ""}
                  onClick={() => changePage(i)}
                >
                  <Icon />
                  {tabs[i]}
                  {i === 3 && admin && storeAlerts.totalFlagged > 0 && (
                    <em
                      className={
                        "nav-badge" +
                        (storeAlerts.expired + storeAlerts.outOfStock > 0
                          ? " is-danger"
                          : "")
                      }
                      title="تنبيهات المخزون والصلاحية"
                    >
                      {storeAlerts.totalFlagged}
                    </em>
                  )}
                </button>
              ),
          )}
        </nav>
        <div className="tools">
          {user && (
            <button
              type="button"
              className={
                "shift-pill-btn" +
                (shiftIsStale || (!admin && foreignOpenShift)
                  ? " is-stale"
                  : myOpenShift || (admin && anyOpenShift)
                    ? " is-open"
                    : "")
              }
              title={
                shiftIsStale
                  ? "تنبيه: توجد وردية مفتوحة من يوم سابق!"
                  : myOpenShift
                    ? "متابعة وتصكير الوردية الحالية"
                    : admin && anyOpenShift
                      ? `تصكير الوردية المفتوحة #${anyOpenShift.id} (${getShiftCashierLabel(anyOpenShift)})`
                      : foreignOpenShift
                        ? formatOpenShiftBlockMessage(foreignOpenShift)
                        : "فتح وردية عمل جديدة"
              }
              onClick={() => {
                if (myOpenShift) {
                  openCloseShiftModal(myOpenShift);
                } else if (admin && anyOpenShift) {
                  openCloseShiftModal(anyOpenShift);
                } else {
                  openOpenShiftModal();
                }
              }}
            >
              <span className="shift-dot" />
              <span>
                {shiftIsStale
                  ? "وردية قديمة!"
                  : myOpenShift
                    ? "تصكير الوردية"
                    : admin && anyOpenShift
                      ? `تصكير #${anyOpenShift.id}`
                      : foreignOpenShift
                        ? `وردية #${foreignOpenShift.id} مفتوحة`
                        : "فتح وردية"}
              </span>
            </button>
          )}
          <span className="time">
            <Clock3 />
            {clock.toLocaleTimeString("ar-LY-u-nu-latn", {
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
            })}
          </span>
          {admin && (
            <button title="الإعدادات" onClick={() => changePage(5)}>
              <Settings />
            </button>
          )}
          {training ? <button className="training-note" onClick={() => setTraining(false)}>إنهاء التدريب</button> :
          <button className="user" onClick={() => show("الحساب")}>
            <i>
              <UserRound />
            </i>
            {actorName || user}
            <ChevronDown size={16} />
          </button>}
        </div>
        <div className="brand" title="NIVO | منظومة المبيعات والمخزون">
          <span className="brand-logo">
            <NivoMark size={40} />
          </span>
          <strong dir="ltr">NIVO</strong>
        </div>
      </header>
      {user &&
        (!page ? (
          <main className="pos-main">
            <aside className="invoice-card">
              <div className="carthead">
                <ShoppingCart />
                <h2>الفاتورة الحالية</h2>
                <em>{items.length}</em>
                <div className="grow" />
                <button type="button" className="cart-action-btn quantity-launch"
                  disabled={!activeItem} onClick={() => activeItem && openQuantity(activeItem.id)}
                  aria-label="تعديل الكمية" aria-expanded={padOpen}>
                  <Calculator size={18}/><span>الكمية</span>
                </button>
                <button
                  type="button"
                  className="cart-action-btn"
                  title="وضع الفاتورة الحالية بالانتظار"
                  disabled={!items.length}
                  onClick={parkCurrentInvoice}
                >
                  <Pause size={16} />
                  <span>انتظار</span>
                </button>
                <button
                  type="button"
                  className={
                    "cart-action-btn held-list-btn" +
                    (heldList.length ? " has-items" : "")
                  }
                  title="عرض فواتير الانتظار"
                  onClick={() => show("فواتير الانتظار")}
                >
                  <Clock3 size={16} />
                  <span>المعلّقة</span>
                  {heldList.length > 0 && <b>{heldList.length}</b>}
                </button>
                <button
                  title="تفريغ الفاتورة"
                  className="red"
                  disabled={!items.length}
                  onClick={() => show("تفريغ الفاتورة")}
                >
                  <Trash2 />
                </button>
              </div>
              <div className={"cartbody" + (padOpen ? " pad-open" : "")}>
                {padOpen && <button type="button" aria-label="إخفاء لوحة الكمية" className="pad-shade" onClick={() => setPadOpen(false)}/>}
                <div
                  className={
                    "numpad-pane" + (!activeItem ? " is-idle" : "")
                  }
                >
                  {padOpen && <button type="button" className="pad-close" onClick={() => setPadOpen(false)}><X size={19}/>إغلاق لوحة الكمية</button>}
                  <div className="pad-status">
                    {activeItem ? (
                      <>
                        <div className="pad-item-row">
                          <div className="pad-item-title">
                            <strong>{activeItem.name}</strong>
                            <small>
                              المتاح: {formatQty(activeItem.stock, activeItem.unit)}
                            </small>
                          </div>
                          <button
                            type="button"
                            className="pad-item-delete"
                            title="حذف الصنف من الفاتورة"
                            aria-label="حذف الصنف من الفاتورة"
                            onClick={() => removeLine(activeItem)}
                          >
                            <Trash2 size={15} />
                            <span>حذف</span>
                          </button>
                        </div>
                        <div className="pad-readout">
                          <b className={overStock ? "red" : ""}>
                            {activeWeighted
                              ? padBuffer || formatQty(activeItem.qty, "weight", false)
                              : padBuffer
                                ? enteredNum
                                : entryMode === "piece"
                                  ? activeItem.qty
                                  : effectiveBox >= 1
                                    ? Math.floor(activeItem.qty / effectiveBox)
                                    : 0}
                          </b>
                          <span>
                            {activeWeighted
                              ? "كجم"
                              : entryMode === "box"
                                ? "صندوق"
                                : "قطعة"}
                          </span>
                        </div>
                        <div
                          className={
                            "pad-formula" + (overStock ? " red" : "")
                          }
                        >
                          {activeWeighted ? (
                            <span>
                              {padBuffer
                                ? overStock
                                  ? `${formatQty(computedTarget, "weight")} (تجاوز الرصيد)`
                                  : `${formatQty(computedTarget, "weight")} × ${activeItem.price.toFixed(2)} = ${money(calcLineTotal(activeItem.price, computedTarget))}`
                                : `الحالي: ${formatQty(activeItem.qty, "weight")} • ${money(activeItem.price)}/كجم`}
                            </span>
                          ) : entryMode === "box" ? (
                            effectiveBox >= 1 ? (
                              <>
                                <span>
                                  {padBuffer
                                    ? `${enteredNum} × ${effectiveBox} = ${computedTarget} ق (${money(round(enteredNum * (effectiveBox === activeItem.boxSize && activeItem.boxPrice || effectiveBox * activeItem.price)))})`
                                    : activeItem.qty % effectiveBox
                                      ? `الحالي: ${activeItem.qty} ق • الصندوق = ${effectiveBox} ق (${money(effectiveBox === activeItem.boxSize && activeItem.boxPrice || round(effectiveBox * activeItem.price))})`
                                      : `الصندوق = ${effectiveBox} ق (${money(effectiveBox === activeItem.boxSize && activeItem.boxPrice || round(effectiveBox * activeItem.price))})`}
                                  {overStock ? " (تجاوز الرصيد)" : ""}
                                </span>
                                <button
                                  type="button"
                                  className="pad-box-edit"
                                  title="تغيير عدد القطع في الصندوق"
                                  onClick={() => {
                                    setPickingBox((v) => !v);
                                    setCustomBox(String(effectiveBox));
                                  }}
                                >
                                  <Pencil size={13} />
                                </button>
                              </>
                            ) : (
                              <span>اختر عدد القطع في الصندوق</span>
                            )
                          ) : (
                            <span>
                              {padBuffer
                                ? overStock
                                  ? `${computedTarget} قطعة (تجاوز الرصيد)`
                                  : `تعيين الكمية: ${computedTarget} قطعة`
                                : `الحالي: ${activeItem.qty} قطعة`}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="pad-empty">
                        <Box size={22} />
                        <span>أضف صنفاً أو اختره لتعديل الكمية</span>
                      </div>
                    )}
                  </div>
                  {activeWeighted ? (
                    <div className="weight-shortcuts">
                      {[0.25, 0.5, 1].map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => applyQuickWeight(w)}
                        >
                          {w} كجم
                        </button>
                      ))}
                      <button
                        type="button"
                        className="pad-clear-mini"
                        onClick={() => setPadBuffer("")}
                      >
                        مسح
                      </button>
                    </div>
                  ) : (
                    <div className="pad-modes">
                      <button
                        type="button"
                        disabled={!activeItem}
                        className={entryMode === "piece" ? "active" : ""}
                        onClick={() => switchMode("piece")}
                      >
                        <Layers size={16} />
                        <span>قطاعي (قطع)</span>
                      </button>
                      <button
                        type="button"
                        disabled={!activeItem}
                        className={entryMode === "box" ? "active" : ""}
                        onClick={() => switchMode("box")}
                      >
                        <Box size={16} />
                        <span>
                          صندوق{effectiveBox >= 1 ? ` ×${effectiveBox}` : ""}
                        </span>
                      </button>
                    </div>
                  )}
                  {pickingBox && activeItem && !activeWeighted ? (
                    <div className="box-picker">
                      <small>عدد القطع في الصندوق الواحد:</small>
                      <div className="box-presets">
                        {[6, 12, 20, 24].map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={effectiveBox === n ? "active" : ""}
                            onClick={() => chooseBoxSize(n)}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                      <form
                        className="box-custom"
                        onSubmit={(e) => {
                          e.preventDefault();
                          chooseBoxSize(Number(customBox));
                        }}
                      >
                        <input
                          type="number"
                          min="1"
                          step="1"
                          inputMode="numeric"
                          placeholder="عدد آخر"
                          value={customBox}
                          onChange={(e) => setCustomBox(e.target.value)}
                        />
                        <button type="submit" className="primary">
                          حفظ
                        </button>
                      </form>
                      {effectiveBox >= 1 && (
                        <button
                          type="button"
                          className="secondary box-cancel"
                          onClick={() => setPickingBox(false)}
                        >
                          رجوع للوحة الأرقام
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="pad-grid" dir="ltr">
                      {["7", "8", "9", "4", "5", "6", "1", "2", "3"].map(
                        (digit) => (
                          <button
                            key={digit}
                            type="button"
                            disabled={!activeItem}
                            onClick={() => pressDigit(digit)}
                          >
                            {digit}
                          </button>
                        ),
                      )}
                      {activeWeighted ? (
                        <button
                          type="button"
                          className="pad-dot"
                          disabled={!activeItem}
                          onClick={() => pressDigit(".")}
                        >
                          .
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="pad-clear"
                          disabled={!activeItem}
                          onClick={() => setPadBuffer("")}
                        >
                          مسح
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!activeItem}
                        onClick={() => pressDigit("0")}
                      >
                        0
                      </button>
                      <button
                        type="button"
                        className="pad-back"
                        aria-label="حذف رقم"
                        disabled={!activeItem}
                        onClick={() => setPadBuffer((b) => b.slice(0, -1))}
                      >
                        <Delete size={20} />
                      </button>
                    </div>
                  )}
                  <div className="pad-actions">
                    <button
                      type="button"
                      className="primary pad-apply"
                      disabled={
                        !activeItem ||
                        !padBuffer ||
                        !modeReady ||
                        overStock ||
                        (activeWeighted && qtyToMilli(computedTarget) <= 0)
                      }
                      onClick={applyPad}
                    >
                      <Check size={17} />
                      <span>
                        {padBuffer && modeReady
                          ? activeWeighted
                            ? `تعيين (${formatQty(computedTarget, "weight")})`
                            : entryMode === "box"
                              ? `تعيين ${enteredNum} صندوق (${computedTarget} ق)`
                              : `تعيين (${computedTarget} قطعة)`
                          : activeWeighted
                            ? "تطبيق الوزن"
                            : "تطبيق الكمية"}
                      </span>
                    </button>
                    <div className="pad-step-row">
                      <button
                        type="button"
                        className="secondary pad-plus"
                        disabled={!activeItem || !modeReady}
                        title={
                          activeWeighted
                            ? "زيادة الوزن فوق الحالي"
                            : entryMode === "box"
                              ? "إضافة صندوق كامل فوق الكمية الحالية"
                              : "إضافة فوق الكمية الحالية"
                        }
                        onClick={incrementPad}
                      >
                        <Plus size={16} />
                        <span>
                          {activeWeighted
                            ? `${roundQty(computedDelta)} كجم`
                            : !modeReady
                              ? "إضافة"
                              : entryMode === "box"
                                ? deltaUnits === 1
                                  ? `صندوق (${computedDelta})`
                                  : `${deltaUnits} صندوق (${computedDelta})`
                                : `${computedDelta} قطعة`}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="secondary pad-minus"
                        disabled={!canRemoveDelta}
                        title={
                          activeWeighted
                            ? "طرح الوزن من الحالي"
                            : entryMode === "box"
                              ? "حذف صندوق كامل من الكمية الحالية"
                              : "طرح من الكمية الحالية"
                        }
                        onClick={decrementPad}
                      >
                        <Minus size={16} />
                        <span>
                          {activeWeighted
                            ? `${roundQty(computedDelta)} كجم`
                            : !modeReady
                              ? "حذف"
                              : entryMode === "box"
                                ? deltaUnits === 1
                                  ? `صندوق (${computedDelta})`
                                  : `${deltaUnits} صندوق (${computedDelta})`
                                : `${computedDelta} قطعة`}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
                <div className="cart-list">
                <div className="lines" ref={linesRef}>
                  {items.map((p) => {
                    const isSelected = activeItem?.id === p.id;
                    const weighted = isWeighted(p);
                    const pBox = !weighted ? boxOverrides[p.id] ?? p.boxSize : undefined;
                    const bText = !weighted ? boxSummary(p.qty, p.price, pBox, pBox === p.boxSize ? p.boxPrice : undefined, p.boxQty) : "";
                    const step = weighted ? 0.25 : 1;
                    return (
                      <div
                        className={"line" + (isSelected ? " selected-line" : "")}
                        key={p.id}
                      >
                        <button
                          type="button"
                          className="line-select"
                          onClick={() => openQuantity(p.id)}
                        >
                          <div className="thumb">
                            <Photo p={p} />
                          </div>
                          <div className="line-info">
                            <strong>{p.name}</strong>
                            <small>
                              <span>
                                {weighted ? `${money(p.price)} / كجم` : money(p.price)}
                              </span>
                              {weighted && (
                                <em className="weight-chip">
                                  <Scale size={11} />
                                  وزن
                                </em>
                              )}
                              {bText && <em className="box-chip">{bText}</em>}
                            </small>
                          </div>
                        </button>
                        <div className="line-controls">
                          <div className="quantity">
                            <button
                              type="button"
                              aria-label={weighted ? "زيادة 0.25 كجم" : "زيادة قطعة"}
                              onClick={() => add(p, step)}
                            >
                              <Plus />
                            </button>
                            <button
                              type="button"
                              className="qty-val"
                              onClick={() => openQuantity(p.id)}
                            >
                              {weighted ? formatQty(p.qty, "weight", false) : p.qty}
                            </button>
                            <button
                              type="button"
                              aria-label={weighted ? "إنقاص 0.25 كجم" : "إنقاص قطعة"}
                              onClick={() => add(p, -step)}
                            >
                              <Minus />
                            </button>
                          </div>
                          <b>{money(itemCents(p) / 100)}</b>
                          <button
                            type="button"
                            className="line-delete"
                            title="حذف الصنف"
                            aria-label={`حذف ${p.name}`}
                            onClick={() => removeLine(p)}
                          >
                            <Trash2 size={17} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {!items.length && (
                    <div className="empty">
                      <ShoppingCart size={38} />
                      أضف منتجات للفاتورة
                    </div>
                  )}
                </div>
                {removed && !cart[removed.id] && (
                  <div className="undo-row" role="status" key={removed.expires}>
                    <span>حُذف {removed.name}</span>
                    <button type="button" onClick={undoRemoval}><RotateCcw size={18}/>تراجع</button>
                  </div>
                )}
                </div>
              </div>
              <div className="summary">
                <div className="summary-row">
                  <span>
                    المجموع الفرعي <b>{money(sum)}</b>
                  </span>
                  <span className="discount-pair">
                    <button
                      className="green"
                      onClick={() => {
                        if (!admin && !perms.canDiscount) {
                          return notify("ليس لديك صلاحية عمل خصم");
                        }
                        show("خصم على الفاتورة");
                      }}
                      disabled={!items.length || (!admin && !perms.canDiscount)}
                    >
                      <Tag size={16} />
                      {discount ? "تعديل الخصم" : "خصم"}
                    </button>
                    <b>{money(sum - total)}</b>
                  </span>
                </div>
                <div className="total">
                  <span>الإجمالي</span>
                  <b>
                    {total.toFixed(2)} <small>د.ل</small>
                  </b>
                </div>
                <div className="checkout-row">
                  <div className="payments">
                    {(
                      [
                        ["نقدي", Banknote],
                        ["بطاقة", CreditCard],
                        ["مقسم", Split],
                        ["آجل", BookUser],
                      ] as const
                    ).map(([label, Icon]) => (
                      <button
                        key={label}
                        disabled={label === "آجل" && !perms.canCreditSale}
                        className={method === label ? "chosen" : ""}
                        aria-pressed={method === label}
                        onClick={() => {
                          pay(label);
                          if (fast && items.length) checkout(label);
                        }}
                      >
                        <Icon size={18} />
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    className="primary checkout"
                    onClick={() => checkout()}
                    disabled={!items.length}
                  >
                    <CheckCircle2 />
                    إتمام البيع<kbd>F9</kbd>
                  </button>
                </div>
              </div>
            </aside>
            <section className="catalog">
              <div className="searchrow">
                <label className="search">
                  <Search />
                  <input
                    aria-label="البحث عن منتج بالاسم أو الباركود"
                    ref={input}
                    value={q}
                    onChange={(e) => {
                      search(e.target.value);
                      filter(0);
                    }}
                    placeholder="ابحث عن منتج أو امسح الباركود..."
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const trimmed = q.trim();
                        if (!trimmed) return;
                        if (visible.length === 1 && !/^\d+$/.test(trimmed)) {
                          add(visible[0]);
                          search("");
                        } else playScanBeep(scan(trimmed) ? "found" : "unknown");
                      }
                    }}
                  />
                  {q ? (
                    <button aria-label="مسح البحث" onClick={() => search("")}>
                      <X />
                    </button>
                  ) : (
                    <kbd>F2</kbd>
                  )}
                  <ScanBarcode size={25} />
                  <TouchKeyboardButton targetRef={input} label="لوحة المفاتيح للبحث" />
                </label>
                <button
                  type="button"
                  className="return-trigger"
                  aria-label="ترجيع بضاعة"
                  title="ترجيع بضاعة من فواتير آخر 24 ساعة"
                  disabled={!admin && !perms.canReturn}
                  onClick={() => {
                    if (!admin && !perms.canReturn) {
                      return notify("ليس لديك صلاحية ترجيع البضاعة");
                    }
                    openReturnModal();
                  }}
                >
                  <RotateCcw size={18} />
                  <span>ترجيع</span>
                </button>
                <div className="switch">
                  {[LayoutGrid, List].map((I, i) => (
                    <button
                      key={i}
                      aria-label={i ? "عرض قائمة" : "عرض شبكة"}
                      className={+list === i ? "selected" : ""}
                      onClick={() => toggle(!!i)}
                    >
                      <I />
                    </button>
                  ))}
                </div>
              </div>
              <CategoryStrip categories={getStoreCategories(db)}>
                <button
                  className={
                    "quick-tab" + (cat === QUICK_CAT ? " active" : "")
                  }
                  onClick={() => {
                    filter(QUICK_CAT);
                    search("");
                  }}
                >
                  سريع
                </button>
                <button
                  className={cat === 0 ? "active" : ""}
                  onClick={() => {
                    filter(0);
                    search("");
                  }}
                >
                  الكل
                </button>
                {getStoreCategories(db).map((c) => (
                  <button
                    key={c.id}
                    className={cat === c.id ? "active" : ""}
                    onClick={() => {
                      filter(c.id);
                      search("");
                    }}
                  >
                    {c.name}
                  </button>
                ))}
              </CategoryStrip>
              <div className={"products " + (list ? "rows" : "")} key={cat + q + ":" + pageIndex}>
                {lastProductPage > 0 && (
                  <div className="catalog-pages">
                    <button type="button" disabled={!pageIndex} onClick={() => setProductPage(pageIndex - 1)}>السابق</button>
                    <span>{pageIndex + 1} / {lastProductPage + 1} • {visible.length} صنف</span>
                    <button type="button" disabled={pageIndex === lastProductPage} onClick={() => setProductPage(pageIndex + 1)}>التالي</button>
                  </div>
                )}
                {visible.slice(pageIndex * 60, pageIndex * 60 + 60).map((p) => {
                  const sAlert = getStockAlert(p, db);
                  const eAlert = getExpiryAlert(p, db);
                  const showAlert =
                    eAlert.level === "expired" ||
                    eAlert.level === "soon" ||
                    sAlert.level === "low";
                  return (
                    <button
                      key={p.id}
                      data-tint={p.pic ? undefined : p.cat % 6}
                      className={
                        "card" +
                        (eAlert.level === "expired"
                          ? " card-expired"
                          : eAlert.level === "soon" || sAlert.level === "low"
                            ? " card-warn"
                            : "")
                      }
                      disabled={!p.stock}
                      onClick={() => add(p)}
                    >
                      {(p.quick || (p.boxSize && p.boxSize > 1) || isWeighted(p)) && (
                        <div className="card-badges">
                          {p.quick && (
                            <span className="badge-star" title="صنف سريع">
                              <Star size={12} fill="currentColor" />
                            </span>
                          )}
                          {isWeighted(p) ? (
                            <span className="badge-weight" title="صنف بالوزن (كجم)">
                              كجم
                            </span>
                          ) : (
                            p.boxSize &&
                            p.boxSize > 1 && (
                              <span className="badge-box">×{p.boxSize}</span>
                            )
                          )}
                        </div>
                      )}
                      <div className="photo">
                        <Photo p={p} />
                        {cart[p.id] > 0 && <span className="in-basket" title="الكمية في الفاتورة">
                          <ShoppingCart size={14}/>{formatQty(cart[p.id], p.unit, false)}
                        </span>}
                      </div>
                      <strong>{p.name}</strong>
                      {showAlert && (
                        <div className="card-alerts">
                          {eAlert.level === "expired" && (
                            <span className="status-pill is-expired">
                              <AlertTriangle size={11} />
                              {eAlert.label}
                            </span>
                          )}
                          {eAlert.level === "soon" && (
                            <span className="status-pill is-soon">
                              {eAlert.label}
                            </span>
                          )}
                          {sAlert.level === "low" && (
                            <span className="status-pill is-low">
                              متبقي {p.stock}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="price">
                        <b>
                          {p.stock ? (
                            <>
                              {p.price.toFixed(2)}{" "}
                              <small>{isWeighted(p) ? "د.ل/كجم" : "د.ل"}</small>
                            </>
                          ) : (
                            "نفد المخزون"
                          )}
                        </b>
                        <i>
                          <Plus size={20} />
                        </i>
                      </div>
                    </button>
                  );
                })}
                {!visible.length && (
                  <p className="empty">
                    {cat === QUICK_CAT
                      ? "لا توجد أصناف في القائمة السريعة بعد. حدّدها من صفحة المنتجات بالنقر على النجمة."
                      : products.length
                        ? "لا توجد نتائج مطابقة"
                        : "أضف أصناف المحل من صفحة المنتجات"}
                  </p>
                )}
              </div>
            </section>
          </main>
        ) : page === 9 && admin ? (
          <HealthPanel db={db} recordWaste={recordWaste} />
        ) : page === 7 ? (
          <DebtsPanel
            db={db}
            user={actorName || user}
            admin={admin}
            activeShift={activeShift}
            onUpdateStore={(next) => setDb(migrateStore(next, demo))}
            notify={notify}
            openReceipt={openReceipt}
          />
        ) : page === 8 ? (
          <PurchasesPanel
            admin={admin} save={save}
            drawerId={activeShift?.id}
            db={db}
            user={actorName || user}
            onUpdateStore={(next) => setDb(migrateStore(next, demo))}
            notify={notify}
          />
        ) : (
          <Manager
            key={page}
            {...{ db, page, admin, save, recordWaste, notify, openReceipt }}
            user={actorName || user}
            onRequestCloseShift={(sh) => openCloseShiftModal(sh)}
            onUpdateStore={(next) => setDb(migrateStore(next, demo))}
            onAdminNameChange={(nextName) => {
              if (admin) setActorName(nextName);
              if (!desktop) setDemoAdminName(nextName);
            }}
            onRestore={(next) => {
              setDb(migrateStore(next, demo));
              clear();
            }}
            title={tabs[page]}
          />
        ))}
      {modal && (
        <div
          className="overlay"
          data-scan={modal === "ترجيع بضاعة" ? "return" : undefined}
          onMouseDown={(e) => {
            if (user && !printing && e.target === e.currentTarget) show("");
          }}
        >
          <section
            className={
              "dialog" +
              (modal === "إتمام البيع" && touch && (method === "نقدي" || method === "مقسم") ? " tender-dialog" : "") +
              (modal === "تصكير الوردية"
                ? " dialog-shift-close"
                : modal === "ترجيع بضاعة" || modal === "فواتير الانتظار"
                  ? " dialog-medium"
                  : "")
            }
          >
            <div className="heading">
              <h2>{modal}</h2>
              {user && (
                <button aria-label="إغلاق النافذة" disabled={printing} onClick={() => show("")}>
                  <X />
                </button>
              )}
            </div>
            {!user && modal !== "تحميل" && modal !== "استعادة رمز الأدمن" && modal !== "مفتاح الاستعادة" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  login(e.currentTarget);
                }}
              >
                <div className="login-brand">
                  <NivoWordmark size={46} />
                </div>
                {modal === "إعداد الحسابات" ? (
                  <>
                    <p>
                      أنشئ حساب الأدمن (4 خانات على الأقل لكلمة المرور). يمكنك
                      لاحقاً إضافة حسابات الكاشير يدوياً من الإعدادات.
                    </p>
                    <input
                      type="text"
                      name="adminName"
                      maxLength={64}
                      defaultValue="أدمن"
                      placeholder="اسم الأدمن (مثال: أحمد)"
                    />
                  </>
                ) : (
                  <select
                    dir="rtl"
                    className="login-account-select"
                    value={selectedAccountKey}
                    onChange={(e) => setSelectedAccountKey(e.target.value)}
                  >
                    {loginAccounts.map((a) => (
                      <option key={`${a.type}:${a.id}`} value={`${a.type}:${a.id}`}>
                        {a.name}
                        {a.type === "cashier" ? " (كاشير)" : ""}
                      </option>
                    ))}
                  </select>
                )}
                <div className="password-field">
                  <input
                    autoFocus
                    type={showPin ? "text" : "password"}
                    required
                    minLength={4}
                    maxLength={128}
                    autoComplete="current-password"
                    placeholder={
                      modal === "إعداد الحسابات"
                        ? "كلمة مرور الأدمن (4 خانات أو أكثر)"
                        : "كلمة المرور / رمز الدخول"
                    }
                    name="pin"
                  />
                  <button
                    type="button"
                    className="eye-btn"
                    aria-label={showPin ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
                    onClick={() => setShowPin((v) => !v)}
                  >
                    {showPin ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
                {modal === "تسجيل الدخول" && loginAccounts.length === 1 && (
                  <small>
                    لإضافة حساب كاشير، سجّل دخولك كأدمن ثم افتح الإعدادات ← حسابات
                    المستخدمين ← «+ إضافة كاشير».
                  </small>
                )}
                {!desktop && (
                  <small>
                    العرض التجريبي الافتراضي: أدمن 1234 (يمكن تعديل الاسم وكلمة
                    المرور وإضافة الكاشيرين من الإعدادات)
                  </small>
                )}
                <button className="primary">دخول</button>
                {modal === "تسجيل الدخول" && <button type="button" className="secondary" onClick={() => setTraining(true)}>تدريب الكاشير ببيانات تجريبية</button>}
                {modal === "تسجيل الدخول" && (
                  <button
                    type="button"
                    className="forgot-pin-btn"
                    onClick={() => {
                      setRecoveryErr("");
                      show("استعادة رمز الأدمن");
                    }}
                  >
                    <KeyRound size={18} />
                    <span>نسيت رمز الأدمن؟ الاستعادة بمفتاح الأمان</span>
                  </button>
                )}
              </form>
            )}
            {modal === "مفتاح الاستعادة" && (
              <div className="credit-panel">
                <div className="status-banner is-ok">
                  تم إنشاء حساباتك بنجاح! احتفظ بمفتاح الاستعادة التالي في مكان
                  آمن لاسترجاع حساب الأدمن عند نسيان الرمز (يعمل Offline).
                </div>
                <div className="recovery-key-display">
                  <code dir="ltr">{setupRecoveryKey}</code>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={async () => {
                      const ok = await copyToClipboard(setupRecoveryKey);
                      notify(
                        ok
                          ? "تم نسخ مفتاح الاستعادة"
                          : "تعذّر النسخ تلقائياً — حدّد المفتاح وانسخه يدوياً (Ctrl+C)",
                      );
                    }}
                  >
                    <Copy size={13} /> نسخ
                  </button>
                </div>
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    setSetupRecoveryKey("");
                    show("");
                  }}
                >
                  حفظت المفتاح — دخول للنظام
                </button>
              </div>
            )}
            {modal === "استعادة رمز الأدمن" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleRecoverAdmin();
                }}
              >
                <small>
                  أدخل مفتاح الاستعادة الذي حصلت عليه عند أول تشغيل لإعادة تعيين
                  كلمة مرور الأدمن محلياً. سيتم توثيق العملية في سجل التدقيق.
                </small>
                <label>
                  مفتاح الاستعادة (Recovery Key)
                  <input
                    autoFocus
                    dir="ltr"
                    required
                    placeholder="NIVO-XXXX-XXXX-XXXX"
                    value={recoveryInput}
                    onChange={(e) => setRecoveryInput(e.target.value)}
                  />
                </label>
                <label>
                  كلمة مرور الأدمن الجديدة (4–128 خانة)
                  <input
                    type="password"
                    required
                    minLength={4}
                    maxLength={128}
                    value={recoveryNewPin}
                    onChange={(e) => setRecoveryNewPin(e.target.value)}
                  />
                </label>
                {recoveryErr && (
                  <div className="status-banner is-error">{recoveryErr}</div>
                )}
                <button type="submit" className="primary" disabled={busy}>
                  إعادة تعيين رمز الأدمن
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => show("تسجيل الدخول")}
                >
                  رجوع لتسجيل الدخول
                </button>
              </form>
            )}
            {modal === "الحساب" && (
              <>
                <p>
                  NIVO • {actorName || user}
                </p>
                <button
                  className="secondary"
                  onClick={async () => {
                    if (desktop) await api().logout();
                    clear();
                    setUser("");
                    setActorId(undefined);
                    setActorName("");
                    go(0);
                    await refreshLoginAccounts(false);
                    show("تسجيل الدخول");
                  }}
                >
                  <LogOut />
                  تسجيل الخروج
                </button>
                <small>سيتم تفريغ الفاتورة الحالية عند الخروج • فواتير الانتظار تبقى محفوظة</small>
              </>
            )}
            {modal === "فتح وردية" && (
              anyOpenShift ? (
                <div className="shift-close-stack">
                  <div className="status-banner is-error shift-block-banner">
                    <AlertTriangle size={20} />
                    <div>
                      <strong>لا يمكن فتح وردية جديدة الآن</strong>
                      <p>{formatOpenShiftBlockMessage(anyOpenShift)}</p>
                      <small>
                        فُتحت بتاريخ:{" "}
                        <bdi dir="ltr">{dateText(anyOpenShift.openedAt)}</bdi> •
                        الرصيد الافتتاحي: {money(anyOpenShift.openingCash)}
                      </small>
                    </div>
                  </div>
                  {admin ? (
                    <button
                      type="button"
                      className="primary danger shift-touch-btn"
                      onClick={() => openCloseShiftModal(anyOpenShift)}
                    >
                      تصكير إجباري للوردية المفتوحة #{anyOpenShift.id}
                    </button>
                  ) : (
                    <small className="text-center">
                      اطلب من الكاشير صاحب الوردية إغلاقها أو تواصل مع الأدمن لإغلاقها إجبارياً.
                    </small>
                  )}
                  <button
                    type="button"
                    className="secondary shift-touch-btn"
                    onClick={() => show("")}
                  >
                    حسناً / إغلاق
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleOpenShift();
                  }}
                >
                  <div className="status-banner is-ok">
                    الرصيد الافتتاحي هنا هو <b>الفكة الموجودة في الدرج فقط</b> (لإرجاع
                    الباقي للزبائن)، وليس رأس مال المحل.
                  </div>
                  <div className="shift-type-field">
                    <span>نوع الوردية</span>
                    <div className="seg-group" style={{ display: "flex", width: "100%" }}>
                      {(["morning", "evening", "daily"] as ShiftType[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          style={{ flex: 1 }}
                          className={shiftType === st ? "is-active" : ""}
                          onClick={() => setShiftType(st)}
                        >
                          {SHIFT_TYPE_LABELS[st]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label>
                    اسم الكاشير
                    <input
                      readOnly={!admin}
                      value={admin ? shiftCashierName : actorName}
                      onChange={(e) => setShiftCashierName(e.target.value)}
                      placeholder={actorName || user}
                    />
                  </label>
                  <label>
                    الرصيد الافتتاحي / الفكة بالدرج (د.ل)
                    <input
                      autoFocus
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={shiftOpeningCash}
                      onChange={(e) => {
                        setShiftOpeningCash(e.target.value);
                        setShiftOpenError("");
                      }}
                    />
                  </label>
                  {shiftOpenError && (
                    <div className="status-banner is-error">{shiftOpenError}</div>
                  )}
                  <button type="submit" className="primary shift-touch-btn" disabled={busy}>
                    فتح الوردية الآن
                  </button>
                </form>
              )
            )}
            {modal === "تصكير الوردية" && closingShift && activeShiftMetrics && (() => {
              const actualNum =
                shiftActualCash.trim() === "" ? null : Number(shiftActualCash);
              const liveVariance =
                actualNum !== null && Number.isFinite(actualNum) && actualNum >= 0
                  ? calcVariance(actualNum, activeShiftMetrics.expectedCash)
                  : null;
              const isVarianceNeg = liveVariance !== null && liveVariance < -0.004;
              const isVariancePos = liveVariance !== null && liveVariance > 0.004;
              return (
                <div className="shift-close-stack">
                  <div className="shift-close-steps" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={shiftCloseStep === 1}
                      className={shiftCloseStep === 1 ? "is-current" : "is-done"}
                      onClick={() => setShiftCloseStep(1)}
                    >
                      <em>{shiftCloseStep > 1 ? "✓" : "1"}</em>
                      <span>ملخص الوردية والمصروفات</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={shiftCloseStep === 2}
                      className={shiftCloseStep === 2 ? "is-current" : ""}
                      onClick={() => {
                        setShiftCloseError("");
                        setShiftCloseStep(2);
                      }}
                    >
                      <em>2</em>
                      <span>عدّ الدرج والتصكير</span>
                    </button>
                  </div>

                  {shiftCloseStep === 1 ? (
                    <div className="shift-step-pane">
                      <div className="shift-meta-bar">
                        <span>
                          وردية <b>#{closingShift.id}</b>{" "}
                          {closingShift.shiftType && (
                            <span className="status-pill is-none">
                              {SHIFT_TYPE_LABELS[closingShift.shiftType]}
                            </span>
                          )}{" "}
                          • <b>{getShiftCashierLabel(closingShift)}</b>
                        </span>
                        <small dir="ltr">فُتحت: {dateText(closingShift.openedAt)}</small>
                      </div>

                      {isForceClosing && (
                        <div className="status-banner is-error">
                          <strong>تصكير إجباري بصلاحية الأدمن:</strong> أنت تغلق وردية
                          الكاشير <b>{getShiftCashierLabel(closingShift)}</b> (#
                          {closingShift.id}). سيتم توثيق العملية والملاحظة في سجل التدقيق.
                        </div>
                      )}

                      {isShiftFromPreviousDay(closingShift) && (
                        <div className="status-banner is-error">
                          تنبيه: هذه الوردية مفتوحة منذ يوم سابق! يُنصح بتصكيرها الآن وفتح
                          وردية جديدة لليوم لضمان دقة تقارير الصندوق.
                        </div>
                      )}

                      <div className="shift-metrics-grid">
                        <div className="detail-card">
                          <small>الرصيد الافتتاحي (الفكة)</small>
                          <b>{money(closingShift.openingCash)}</b>
                        </div>
                        <div className="detail-card">
                          <small>مبيعات الكاش (صافي)</small>
                          <b>{money(activeShiftMetrics.cashSales)}</b>
                          {activeShiftMetrics.debtCashCollected > 0 && (
                            <small className="green">
                              + تحصيل ديون كاش:{" "}
                              {money(activeShiftMetrics.debtCashCollected)}
                            </small>
                          )}
                          {activeShiftMetrics.cashRefunds > 0 && (
                            <small className="red">
                              بعد خصم مرتجع: {money(activeShiftMetrics.cashRefunds)}
                            </small>
                          )}
                        </div>
                        <div className="detail-card">
                          <small>مبيعات البطاقة / المقسم</small>
                          <b>{money(activeShiftMetrics.cardSales)}</b>
                          {activeShiftMetrics.debtCardCollected > 0 && (
                            <small className="green">
                              + تحصيل ديون بطاقة:{" "}
                              {money(activeShiftMetrics.debtCardCollected)}
                            </small>
                          )}
                          {activeShiftMetrics.splitCount > 0 && (
                            <small>
                              مقسم ({activeShiftMetrics.splitCount}):{" "}
                              {money(activeShiftMetrics.splitCashSales)} كاش +{" "}
                              {money(activeShiftMetrics.splitCardSales)} بطاقة
                            </small>
                          )}
                        </div>
                        <div className="detail-card">
                          <small>مصروفات نقدية بالوردية</small>
                          <b className={activeShiftMetrics.cashExpenses > 0 ? "red" : ""}>
                            {money(activeShiftMetrics.cashExpenses)}
                          </b>
                          {activeShiftMetrics.cashPurchases > 0 && (
                            <small>
                              + مشتريات من الدرج:{" "}
                              <b className="red">
                                {money(activeShiftMetrics.cashPurchases)}
                              </b>
                            </small>
                          )}
                        </div>
                      </div>

                      <ShiftWaste rows={db.waste?.filter(w => w.shiftId === closingShift.id)} />
                      <div
                        className={
                          "shift-expected-box" +
                          (activeShiftMetrics.expectedCash < -0.004
                            ? " is-negative"
                            : "")
                        }
                      >
                        <span>النقد المتوقع في الدرج</span>
                        <b>{money(activeShiftMetrics.expectedCash)}</b>
                        <small>
                          ({money(closingShift.openingCash)} + {money(activeShiftMetrics.cashSales)}
                          {activeShiftMetrics.debtCashCollected > 0
                            ? ` + تحصيل ${money(activeShiftMetrics.debtCashCollected)}`
                            : ""}{" "}
                          − {money(activeShiftMetrics.cashExpenses)}
                          {activeShiftMetrics.cashPurchases > 0
                            ? ` − مشتريات ${money(activeShiftMetrics.cashPurchases)}`
                            : ""}
                          )
                        </small>
                      </div>

                      {!isForceClosing && <div className="shift-expense-section">
                        <button
                          type="button"
                          className={
                            "shift-exp-trigger" + (shiftExpOpen ? " is-open" : "")
                          }
                          onClick={() => {
                            setShiftCloseError("");
                            setShiftExpOpen((v) => !v);
                          }}
                        >
                          {shiftExpOpen ? <X size={19} /> : <Plus size={20} />}
                          <span>
                            {shiftExpOpen
                              ? "إخفاء نموذج المصروف"
                              : "تسجيل مصروف نقدي من الدرج خلال الوردية"}
                          </span>
                        </button>
                        {shiftExpOpen && (
                          <div className="shift-expense-form">
                            <div className="grid-2">
                              <label>
                                بيان المصروف
                                <input
                                  placeholder="مثال: ماء للمحل، توصيل..."
                                  value={shiftExpTitle}
                                  onChange={(e) => setShiftExpTitle(e.target.value)}
                                />
                              </label>
                              <label>
                                المبلغ (د.ل)
                                <input
                                  type="number"
                                  min="0.01"
                                  step="0.01"
                                  value={shiftExpAmount}
                                  onChange={(e) => setShiftExpAmount(e.target.value)}
                                />
                              </label>
                            </div>
                            <div className="grid-2">
                              <label>
                                التصنيف
                                <select
                                  value={shiftExpCat}
                                  onChange={(e) => setShiftExpCat(e.target.value)}
                                >
                                  {EXPENSE_CATEGORIES.map((c) => (
                                    <option key={c} value={c}>
                                      {c}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label>
                                ملاحظة (اختياري)
                                <input
                                  value={shiftExpNote}
                                  onChange={(e) => setShiftExpNote(e.target.value)}
                                />
                              </label>
                            </div>
                            <button
                              type="button"
                              className="secondary shift-touch-btn"
                              disabled={busy}
                              onClick={handleAddShiftExpense}
                            >
                              حفظ المصروف وخصمه من الدرج
                            </button>
                          </div>
                        )}
                      </div>}

                      {shiftCloseError && (
                        <div className="status-banner is-error">
                          {shiftCloseError}
                        </div>
                      )}

                      <button
                        type="button"
                        className="primary shift-touch-btn"
                        onClick={() => {
                          setShiftCloseError("");
                          setShiftCloseStep(2);
                        }}
                      >
                        التالي: عدّ الدرج والتصكير
                      </button>
                    </div>
                  ) : (
                    <form
                      className="shift-step-pane"
                      noValidate
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleCloseShift();
                      }}
                    >
                      <div
                        className={
                          "shift-expected-compact" +
                          (activeShiftMetrics.expectedCash < -0.004
                            ? " is-negative"
                            : "")
                        }
                      >
                        <div>
                          <small>
                            وردية #{closingShift.id} •{" "}
                            {getShiftCashierLabel(closingShift)}
                          </small>
                          <span>النقد المتوقع في الدرج</span>
                        </div>
                        <b>{money(activeShiftMetrics.expectedCash)}</b>
                      </div>

                      {isForceClosing && (
                        <div className="status-banner is-error">
                          وضع <b>التصكير الإجباري (الأدمن)</b> — سيتم حفظ الملاحظة
                          في سجل التدقيق.
                        </div>
                      )}

                      <label className="shift-actual-label">
                        النقد الفعلي المعدود في الدرج (د.ل)
                        <input
                          autoFocus
                          className="shift-actual-input"
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.01"
                          placeholder={activeShiftMetrics.expectedCash.toFixed(2)}
                          value={shiftActualCash}
                          onChange={(e) => {
                            setShiftActualCash(e.target.value);
                            setShiftCloseError("");
                          }}
                        />
                      </label>

                      <div
                        className={
                          "shift-variance-box " +
                          (liveVariance === null
                            ? "is-idle"
                            : isVarianceNeg
                              ? "is-shortage"
                              : isVariancePos
                                ? "is-surplus"
                                : "is-exact")
                        }
                      >
                        <span>الفرق (الفعلي − المتوقع)</span>
                        <b>
                          {liveVariance === null
                            ? "أدخل المبلغ المعدود"
                            : isVarianceNeg
                              ? `عجز ${money(liveVariance)}`
                              : isVariancePos
                                ? `زيادة +${money(liveVariance)}`
                                : "مطابق تماماً (0.00 د.ل)"}
                        </b>
                      </div>

                      <label>
                        {isForceClosing
                          ? "ملاحظة / سبب التصكير الإجباري (يُوثّق في سجل التدقيق)"
                          : "ملاحظات التصكير (اختياري)"}
                        <input
                          className="shift-note-input"
                          placeholder={
                            isForceClosing
                              ? "مثال: نسي الكاشير إغلاق الوردية وتم العدّ من الأدمن"
                              : "أي ملاحظات على الصندوق..."
                          }
                          value={shiftCloseNote}
                          onChange={(e) => setShiftCloseNote(e.target.value)}
                        />
                      </label>

                      {shiftCloseError && (
                        <div className="status-banner is-error">
                          {shiftCloseError}
                        </div>
                      )}

                      <div className="shift-step-actions">
                        <button
                          type="button"
                          className="secondary shift-touch-btn shift-back-btn"
                          disabled={busy}
                          onClick={() => {
                            setShiftCloseError("");
                            setShiftCloseStep(1);
                          }}
                        >
                          رجوع
                        </button>
                        <button
                          type="submit"
                          className={
                            "primary shift-touch-btn shift-confirm-btn" +
                            (isForceClosing ? " danger" : "")
                          }
                          disabled={busy}
                        >
                          <CheckCircle2 size={19} />
                          {busy
                            ? "جاري التصكير..."
                            : isForceClosing
                              ? "تأكيد التصكير الإجباري وإغلاق الوردية"
                              : "تأكيد إغلاق الوردية وتصكير الصندوق"}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })()}
            {modal === "تفريغ الفاتورة" && (
              <>
                <p>حذف جميع الأصناف من الفاتورة الحالية؟</p>
                <button className="primary danger" onClick={clear}>
                  تفريغ الفاتورة
                </button>
              </>
            )}
            {modal === "خصم على الفاتورة" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  off(Number(new FormData(e.currentTarget).get("value")));
                  show("");
                }}
              >
                <label>
                  قيمة الخصم بالدينار
                  <input
                    autoFocus
                    type="number"
                    name="value"
                    min="0"
                    max={sum}
                    step="0.01"
                    required
                    defaultValue={Math.min(sum, discount)}
                  />
                </label>
                <button className="primary">تطبيق الخصم</button>
              </form>
            )}
            {modal === "إتمام البيع" && (() => {
              const splitCheck =
                method === "مقسم"
                  ? validateSplitPayment(total, splitCard, splitCash)
                  : null;
              return (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    finish();
                  }}
                >
                  {method !== "نقدي" && method !== "مقسم" && (
                    <h2 className="checkout-total-banner">
                      الإجمالي: <span>{money(total)}</span>
                    </h2>
                  )}
                  {method === "نقدي" || method === "مقسم" ? (
                    <TenderPanel total={total} keypad={touch} check={splitCheck}
                      cash={splitCheck ? splitCash : amount} setCash={splitCheck ? setSplitCash : cash}
                      card={splitCheck ? splitCard : ""} setCard={setSplitCard}/>
                  ) : method === "بطاقة" ? (
                    <p>
                      تأكد من نجاح عملية الدفع على جهاز البطاقة قبل تسجيل البيع.
                    </p>
                  ) : method === "آجل" ? (() => {
                    const selCust = (db.customers ?? []).find(
                      (c) => c.id === creditCustomerId,
                    );
                    const rawPart = creditInitialPaid.trim();
                    const partNum = rawPart === "" ? 0 : Number(rawPart);
                    const partInvalid =
                      creditMode === "partial" &&
                      (rawPart === "" ||
                        !Number.isFinite(partNum) ||
                        partNum < 0 ||
                        Math.round(partNum * 100) > Math.round(total * 100));
                    const partApplied =
                      creditMode === "partial" && Number.isFinite(partNum) && partNum >= 0
                        ? round(Math.min(partNum, total))
                        : 0;
                    const remDebt = round(Math.max(0, total - partApplied));
                    return creditStep === "select" ? (
                      <div className="credit-panel">
                        <div className="status-banner is-error">
                          ستُسجّل هذه الفاتورة على حساب الزبون. في الخطوة التالية
                          سيتم سؤالك إن كانت <b>بالكامل دين</b> أو <b>دفع جزء الآن</b>.
                        </div>
                        <label>
                          اختر الزبون
                          <select
                            value={creditCustomerId ?? ""}
                            onChange={(e) => {
                              setCreditCustomerId(
                                e.target.value ? Number(e.target.value) : null,
                              );
                              setCreditError("");
                            }}
                          >
                            <option value="">— اختر زبوناً —</option>
                            {debtSummaries.map((ds) => (
                              <option key={ds.customer.id} value={ds.customer.id}>
                                {ds.customer.name}
                                {ds.customer.phone ? ` (${ds.customer.phone})` : ""}
                                {ds.balance > 0 ? ` — دين حالي: ${money(ds.balance)}` : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="inline-link-btn"
                          onClick={() => setNewCustOpen((v) => !v)}
                        >
                          {newCustOpen ? "إخفاء نموذج الزبون الجديد" : "+ إضافة زبون جديد"}
                        </button>
                        {newCustOpen && (
                          <div className="credit-new-box">
                            <input
                              placeholder="اسم الزبون (مطلوب)"
                              value={newCustName}
                              onChange={(e) => setNewCustName(e.target.value)}
                            />
                            <input
                              dir="ltr"
                              placeholder="رقم الهاتف"
                              value={newCustPhone}
                              onChange={(e) => setNewCustPhone(e.target.value)}
                            />
                            <input
                              placeholder="ملاحظات (اختياري)"
                              value={newCustNote}
                              onChange={(e) => setNewCustNote(e.target.value)}
                            />
                            <button
                              type="button"
                              className="secondary"
                              disabled={busy}
                              onClick={handleQuickAddCustomer}
                            >
                              حفظ واختيار الزبون
                            </button>
                          </div>
                        )}
                        {creditError && (
                          <div className="status-banner is-error">{creditError}</div>
                        )}
                      </div>
                    ) : (
                      <div className="credit-panel">
                        <div className="credit-confirm-head">
                          <strong>تأكيد تسجيل الفاتورة الآجلة</strong>
                          <small>
                            الزبون: <b>{selCust?.name || "—"}</b> • الإجمالي:{" "}
                            <b>{money(total)}</b>
                          </small>
                        </div>

                        <div className="credit-mode-grid">
                          <button
                            type="button"
                            className={
                              "credit-mode-card" +
                              (creditMode === "full" ? " is-active" : "")
                            }
                            onClick={() => {
                              setCreditMode("full");
                              setCreditInitialPaid("");
                              setCreditError("");
                            }}
                          >
                            <strong>تحويل كامل الفاتورة إلى دين</strong>
                            <small>
                              المدفوع الآن: 0.00 د.ل • المتبقي دين: {money(total)}
                            </small>
                          </button>
                          <button
                            type="button"
                            className={
                              "credit-mode-card" +
                              (creditMode === "partial" ? " is-active" : "")
                            }
                            onClick={() => {
                              setCreditMode("partial");
                              setCreditError("");
                            }}
                          >
                            <strong>دفع جزء الآن والباقي دين</strong>
                            <small>تسجيل دفعة أولية مع الفاتورة تلقائياً</small>
                          </button>
                        </div>

                        {creditMode === "partial" && (
                          <div className="credit-partial-box">
                            <label>
                              <div className="split-label-row">
                                <span>المبلغ المدفوع الآن (د.ل)</span>
                                <button
                                  type="button"
                                  className="mini-btn"
                                  onClick={() => {
                                    setCreditInitialPaid((total / 2).toFixed(2));
                                    setCreditError("");
                                  }}
                                >
                                  نصف ({(total / 2).toFixed(2)})
                                </button>
                              </div>
                              <input
                                autoFocus
                                type="number"
                                min="0"
                                max={total}
                                step="0.01"
                                placeholder="0.00"
                                value={creditInitialPaid}
                                onChange={(e) => {
                                  setCreditInitialPaid(e.target.value);
                                  setCreditError("");
                                }}
                              />
                            </label>
                            <div className="seg-group">
                              <button
                                type="button"
                                className={
                                  creditInitialMethod === "cash" ? "is-active" : ""
                                }
                                onClick={() => setCreditInitialMethod("cash")}
                              >
                                <Banknote size={15} />
                                كاش
                              </button>
                              <button
                                type="button"
                                className={
                                  creditInitialMethod === "card" ? "is-active" : ""
                                }
                                onClick={() => setCreditInitialMethod("card")}
                              >
                                <CreditCard size={15} />
                                بطاقة
                              </button>
                            </div>
                            <div
                              className={
                                "pay-status-box " +
                                (partInvalid ? "is-warn" : "is-ok")
                              }
                            >
                              {partInvalid ? (
                                <span className="red">
                                  {rawPart === ""
                                    ? "أدخل المبلغ المدفوع الآن (0 إلى " + money(total) + ")"
                                    : partNum < 0
                                      ? "لا يمكن إدخال مبلغ سالب"
                                      : `المبلغ يتجاوز إجمالي الفاتورة (${money(total)})`}
                                </span>
                              ) : (
                                <>
                                  <span>
                                    المدفوع الآن ({creditInitialMethod === "cash" ? "كاش" : "بطاقة"}):{" "}
                                    <b>{money(partApplied)}</b>
                                  </span>
                                  <b>المتبقي دين: {money(remDebt)}</b>
                                </>
                              )}
                            </div>
                            {!partInvalid && remDebt === 0 && (
                              <small>
                                ملاحظة: المبلغ يغطي كامل الفاتورة، ستُسجّل كفاتورة آجلة مسددة بالكامل.
                              </small>
                            )}
                            {creditInitialMethod === "cash" && activeShift && !partInvalid && partApplied > 0 && (
                              <small>
                                ستُضاف الدفعة النقدية الأولية ({money(partApplied)}) تلقائياً إلى صندوق الوردية #{activeShift.id}.
                              </small>
                            )}
                          </div>
                        )}

                        {creditError && (
                          <div className="status-banner is-error">{creditError}</div>
                        )}
                      </div>
                    );
                  })() : null}
                  {suspicious && <label className="check-row status-banner is-error">
                    <input type="checkbox" checked={checkedPayment === paymentKey}
                      onChange={e => confirmPayment(e.target.checked ? paymentKey : "")}/>
                    الرقم يشبه باركوداً. راجعت المبلغ وأؤكد أنه صحيح.
                  </label>}
                  {method === "آجل" && creditStep === "confirm" ? (
                    <div className="credit-footer-row">
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => {
                          setCreditStep("select");
                          setCreditError("");
                        }}
                      >
                        السابق
                      </button>
                      <button
                        disabled={
                          busy ||
                          (creditMode === "partial" &&
                            (creditInitialPaid.trim() === "" ||
                              !Number.isFinite(Number(creditInitialPaid)) ||
                              Number(creditInitialPaid) < 0 ||
                              Math.round(Number(creditInitialPaid) * 100) >
                              Math.round(total * 100)))
                        }
                        className="primary"
                      >
                        {creditMode === "full"
                          ? `تأكيد: كامل الفاتورة دين (${money(total)})`
                          : "تأكيد وتسجيل الفاتورة والدفعة"}
                      </button>
                    </div>
                  ) : (
                    <button
                      disabled={
                        busy ||
                        (method === "نقدي" && amount !== "" && Number(amount) < total) ||
                        (method === "مقسم" && !splitCheck?.valid) ||
                        (method === "آجل" && !creditCustomerId)
                      }
                      className="primary"
                    >
                      {method === "آجل"
                        ? "التالي: تأكيد طريقة تسجيل الدين"
                        : `تأكيد الدفع • ${method}`}
                    </button>
                  )}
                </form>
              );
            })()}
            {modal === "فواتير الانتظار" && (
              <div className="held-modal-list">
                {heldList.length === 0 ? (
                  <p className="empty-inline">لا توجد فواتير في الانتظار حالياً</p>
                ) : (
                  heldList.map((entry, idx) => {
                    const entryLines = db.products
                      .filter((p) => entry.items[p.id])
                      .map((p) => ({ ...p, qty: entry.items[p.id], boxQty: entry.boxes?.[p.id] }));
                    const entrySum = round(
                      entryLines.reduce((s, p) => s + itemCents(p) / 100, 0),
                    );
                    const entryTotal = round(
                      entrySum - Math.min(entrySum, entry.discount || 0),
                    );
                    return (
                      <div className="held-card" key={entry.id}>
                        <div className="held-card-info">
                          <div className="held-card-top">
                            <strong>فاتورة انتظار #{heldList.length - idx}</strong>
                            <small dir="ltr">{dateText(entry.createdAt)}</small>
                          </div>
                          <small className="held-card-preview">
                            {entryLines.length} صنف:{" "}
                            {entryLines
                              .slice(0, 3)
                              .map((l) => `${l.name} ×${l.qty}`)
                              .join(" • ")}
                            {entryLines.length > 3 ? " ..." : ""}
                          </small>
                          <b className="green">{money(entryTotal)}</b>
                        </div>
                        <div className="held-card-actions">
                          <button
                            type="button"
                            className="primary"
                            onClick={() => resumeHeldInvoice(entry)}
                          >
                            <Play size={16} />
                            استدعاء
                          </button>
                          <button
                            type="button"
                            className="secondary red"
                            onClick={() => deleteHeldInvoice(entry.id)}
                          >
                            <Trash2 size={16} />
                            حذف
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
                {items.length > 0 && heldList.length > 0 && (
                  <small>
                    ملاحظة: عند استدعاء فاتورة، تُحفظ فاتورتك الحالية تلقائياً
                    في الانتظار حتى لا تفقدها.
                  </small>
                )}
              </div>
            )}
            {modal === "ترجيع بضاعة" && (() => {
              const recentIds = getRecentSoldProductIds(db.sales);
              const recentProducts = recentIds
                .map((id) => db.products.find((p) => p.id === id))
                .filter((p): p is Product => Boolean(p));
              const rTerm = returnQuery.trim();
              const searchMatches = rTerm
                ? db.products.filter(
                  (p) =>
                    p.name.includes(rTerm) ||
                    (p.code && p.code.includes(rTerm)),
                )
                : [];
              const selectedProd = returnProductId
                ? db.products.find((p) => p.id === returnProductId) || null
                : null;
              const returnMatches = returnProductId
                ? findReturnableSales(db.sales, returnProductId)
                : [];
              const selectedMatch =
                returnMatches.find((m) => m.sale.id === returnSaleId) || null;
              const refundPreview =
                selectedMatch && returnProductId
                  ? computeRefundBreakdown(
                    selectedMatch.sale,
                    returnProductId,
                    Math.min(returnQty, selectedMatch.qtyInSale),
                    db.debtPayments,
                  )
                  : null;
              return (
                <div className="return-modal">
                  <label className="search return-search">
                    <ScanBarcode size={20} />
                    <input
                      autoFocus
                      placeholder="امسح الباركود أو اكتب اسم الصنف المراد ترجيعه..."
                      value={returnQuery}
                      onChange={(e) => {
                        setReturnQuery(e.target.value);
                        setReturnProductId(null);
                        setReturnSaleId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const trimmed = returnQuery.trim();
                          if (!trimmed) return;
                          const byCode = db.products.find(
                            (p) => p.code && p.code === trimmed,
                          );
                          if (byCode) pickReturnProduct(byCode);
                          else if (searchMatches.length === 1)
                            pickReturnProduct(searchMatches[0]);
                          else notify("لم يتم العثور على الصنف");
                        }
                      }}
                    />
                    <TouchKeyboardButton label="لوحة المفاتيح للبحث عن الترجيع" />
                    {returnQuery && (
                      <button
                        type="button"
                        aria-label="مسح بحث الترجيع"
                        onClick={() => {
                          setReturnQuery("");
                          setReturnProductId(null);
                          setReturnSaleId(null);
                        }}
                      >
                        <X size={16} />
                      </button>
                    )}
                  </label>

                  {!selectedProd && rTerm && searchMatches.length > 0 && (
                    <div className="return-chips">
                      {searchMatches.slice(0, 8).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className="chip-btn"
                          onClick={() => pickReturnProduct(p)}
                        >
                          {p.name}
                          {p.code ? <small>({p.code})</small> : null}
                        </button>
                      ))}
                    </div>
                  )}

                  {!selectedProd && !rTerm && (
                    <div className="return-recent">
                      <small>أصناف مباعة خلال آخر 24 ساعة:</small>
                      {recentProducts.length ? (
                        <div className="return-chips">
                          {recentProducts.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className="chip-btn"
                              onClick={() => pickReturnProduct(p)}
                            >
                              {p.name}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="empty-inline">
                          لا توجد مبيعات مسجلة خلال آخر 24 ساعة
                        </p>
                      )}
                    </div>
                  )}

                  {selectedProd && (
                    <div className="return-results">
                      <div className="return-selected-bar">
                        <strong>{selectedProd.name}</strong>
                        <small>
                          الرصيد الحالي:{" "}
                          {formatQty(selectedProd.stock, selectedProd.unit)}
                        </small>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => {
                            setReturnProductId(null);
                            setReturnSaleId(null);
                            setReturnQuery("");
                          }}
                        >
                          تغيير الصنف
                        </button>
                      </div>

                      {returnMatches.length === 0 ? (
                        <p className="empty-inline">
                          لا توجد فواتير خلال آخر 24 ساعة تحتوي على هذا الصنف
                        </p>
                      ) : (
                        <div className="return-invoices">
                          {returnMatches.map((m) => (
                            <button
                              key={m.sale.id}
                              type="button"
                              className={
                                "return-inv-card" +
                                (returnSaleId === m.sale.id ? " active" : "")
                              }
                              onClick={() => {
                                setReturnSaleId(m.sale.id);
                                setReturnQty(
                                  isWeighted(selectedProd)
                                    ? Math.min(0.25, m.qtyInSale)
                                    : 1,
                                );
                              }}
                            >
                              <div>
                                <strong>
                                  <bdi>{invoice(m.sale.id)}</bdi>
                                </strong>
                                <small dir="ltr">{dateText(m.sale.date)}</small>
                              </div>
                              <div>
                                <small>
                                  الكمية بالفاتورة:{" "}
                                  {formatQty(m.qtyInSale, selectedProd.unit)}
                                </small>
                                <small>
                                  {formatPaymentLabel(m.sale)}
                                </small>
                              </div>
                              <b>{money(m.sale.total)}</b>
                            </button>
                          ))}
                        </div>
                      )}

                      {selectedMatch && refundPreview && (
                        <div className="return-confirm-box">
                          <div className="return-qty-row">
                            <span>
                              {isWeighted(selectedProd)
                                ? "الوزن المرجع (كجم):"
                                : "الكمية المرجعة:"}
                            </span>
                            {isWeighted(selectedProd) ? (
                              <div className="return-weight-ctrl">
                                <input
                                  type="number"
                                  min="0.001"
                                  max={selectedMatch.qtyInSale}
                                  step="0.001"
                                  value={returnQty}
                                  onChange={(e) => {
                                    const val = roundQty(Number(e.target.value));
                                    setReturnQty(
                                      Math.min(
                                        selectedMatch.qtyInSale,
                                        Math.max(0, val),
                                      ),
                                    );
                                  }}
                                />
                                {[0.25, 0.5, 1]
                                  .filter((w) => w <= selectedMatch.qtyInSale)
                                  .map((w) => (
                                    <button
                                      key={w}
                                      type="button"
                                      className="mini-btn"
                                      onClick={() => setReturnQty(w)}
                                    >
                                      {w}
                                    </button>
                                  ))}
                                <button
                                  type="button"
                                  className="mini-btn"
                                  onClick={() =>
                                    setReturnQty(selectedMatch.qtyInSale)
                                  }
                                >
                                  الكل
                                </button>
                              </div>
                            ) : (
                              <div className="quantity">
                                <button
                                  type="button"
                                  disabled={returnQty >= selectedMatch.qtyInSale}
                                  onClick={() =>
                                    setReturnQty((v) =>
                                      Math.min(selectedMatch.qtyInSale, v + 1),
                                    )
                                  }
                                >
                                  <Plus />
                                </button>
                                <span className="qty-val-static">
                                  {returnQty}
                                </span>
                                <button
                                  type="button"
                                  disabled={returnQty <= 1}
                                  onClick={() =>
                                    setReturnQty((v) => Math.max(1, v - 1))
                                  }
                                >
                                  <Minus />
                                </button>
                              </div>
                            )}
                            <select
                              value={returnReason}
                              onChange={(e) => setReturnReason(e.target.value)}
                            >
                              <option>ترجيع زبون</option>
                              <option>خطأ بالبيع</option>
                              <option>تالف</option>
                            </select>
                          </div>
                          <div className="return-summary-grid">
                            <div>
                              <small>قيمة البضاعة المرتجعة</small>
                              <b className="red">{money(refundPreview.refund)}</b>
                            </div>
                            <div>
                              <small>استرجاع كاش / بطاقة</small>
                              <b>
                                {money(refundPreview.refundCash)} /{" "}
                                {money(refundPreview.refundCard)}
                              </b>
                            </div>
                            <div>
                              <small>الإجمالي الجديد للفاتورة</small>
                              <b className="green">
                                {money(refundPreview.newTotal)}
                              </b>
                            </div>
                            <div>
                              <small>الرصيد بعد الإرجاع</small>
                              <b>
                                {formatQty(
                                  milliToQty(
                                    qtyToMilli(selectedProd.stock) +
                                    (returnReason === "تالف" ? 0 : qtyToMilli(returnQty)),
                                  ),
                                  selectedProd.unit,
                                )}
                              </b>
                            </div>
                          </div>
                          <button
                            type="button"
                            className="primary danger"
                            disabled={busy || qtyToMilli(returnQty) <= 0}
                            onClick={confirmReturn}
                          >
                            <RotateCcw size={18} />
                            {returnReason === "تالف" ? "تأكيد الترجيع وتسجيل تالف بدون زيادة المخزون" :
                              `تأكيد الترجيع وإرجاع ${formatQty(returnQty, selectedProd.unit)} للمخزون`}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
            {modal === "تفاصيل الفاتورة" && receipt && (() => {
              const split = getSalePaymentSplit(receipt);
              return (
                <>
                  <div id="ticket" style={{ maxWidth: db.width - 10 + "mm" }}>
                    <h2>{invoiceName}</h2>
                    <p>
                      {receipt.fullyReturned ? "مرتجعة بالكامل" : receipt.voided ? "فاتورة ملغاة" : "فاتورة بيع"}{" "}
                      <bdi>{invoice(receipt.id)}</bdi>
                    </p>
                    <bdi>{dateText(receipt.date)}</bdi> • {receipt.cashierName || receipt.user}
                    <hr />
                    {receipt.items.map((p) => (
                      <div key={p.id}>
                        <span>
                          {p.name} ×{" "}
                          {isWeighted(p)
                            ? formatQty(p.qty, "weight")
                            : p.qty}
                          {p.boxQty ? " • بسعر الصندوق" : ""}
                        </span>
                        {money(itemCents(p) / 100)}
                      </div>
                    ))}
                    <hr />
                    <div>
                      الخصم <span>{money(receipt.discount)}</span>
                    </div>
                    <div>
                      الإجمالي ({receipt.method})<b>{money(receipt.total)}</b>
                    </div>
                    {receipt.method === "مقسم" && (
                      <>
                        <div>
                          مدفوع كاش <span>{money(split.cash)}</span>
                        </div>
                        <div>
                          مدفوع بطاقة <span>{money(split.card)}</span>
                        </div>
                      </>
                    )}
                    {receipt.method === "آجل" && (
                      <>
                        {receipt.customerName && (
                          <div>
                            الزبون <span>{receipt.customerName}</span>
                          </div>
                        )}
                        <div>
                          المسدد من الدين <span>{money(receipt.creditPaid ?? 0)}</span>
                        </div>
                        <div>
                          المتبقي (دين){" "}
                          <b>{money(Math.max(0, round(receipt.total - (receipt.creditPaid ?? 0))))}</b>
                        </div>
                      </>
                    )}
                    {receipt.method !== "آجل" && (
                      <>
                        <div>
                          المدفوع <span>{money(receipt.paid)}</span>
                        </div>
                        <div>
                          الباقي{" "}
                          <span>{money(Math.max(0, receipt.paid - receipt.total))}</span>
                        </div>
                      </>
                    )}
                    {receipt.returns && receipt.returns.length > 0 && (
                      <>
                        <hr />
                        <p>
                          <strong>المرتجعات</strong>
                        </p>
                        {receipt.returns.map((r, i) => {
                          const rProd = db.products.find(
                            (p) => p.id === r.productId,
                          );
                          return (
                            <div key={i}>
                              <span>
                                {r.name} ×{" "}
                                {isWeighted(rProd)
                                  ? formatQty(r.qty, "weight")
                                  : r.qty}
                              </span>
                              <span>−{money(r.refund)}</span>
                            </div>
                          );
                        })}
                      </>
                    )}
                    <p>شكرًا لزيارتكم</p>
                  </div>
                  {printError && <div className="status-banner is-error">
                    {printError} الفاتورة محفوظة. لا تسجّل البيع مرة أخرى.
                    <button className="secondary" onClick={() => window.print()}>اختيار الطابعة يدوياً</button>
                  </div>}
                  {!training && <button className="primary" disabled={printing} onClick={printReceipt}>
                    <Printer />
                    {printing ? "جارٍ إرسال الفاتورة…" : printError ? "إعادة محاولة الطباعة" : "طباعة الفاتورة"}
                  </button>}
                  <button className="secondary" disabled={printing} onClick={() => show("")}>
                    إغلاق
                  </button>
                </>
              );
            })()}
          </section>
        </div>
      )}
      {msg && <div role="status" className="toast">{msg}</div>}
      <TouchKeyboard />
    </>
  );
}
