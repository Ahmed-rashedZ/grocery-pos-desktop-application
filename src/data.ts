/// <reference types="vite/client" />
import {
  DEFAULT_EXPIRY_ALERT_DAYS,
  DEFAULT_LOW_STOCK_THRESHOLD,
  migrateStore,
  offsetDateISO,
  round2,
} from "./utils/inventory";
export const QUICK_CAT = -1;
export type Category = {
  id: number;
  name: string;
};
export const DEFAULT_CATEGORIES: Category[] = [
  { id: 1, name: "مشروبات" },
  { id: 2, name: "ألبان" },
  { id: 3, name: "مخبوزات" },
  { id: 4, name: "مواد غذائية" },
  { id: 5, name: "تسالي" },
  { id: 6, name: "فواكه" },
];
export const getStoreCategories = (store: Pick<Store, "categories">): Category[] =>
  Array.isArray(store.categories) ? store.categories : DEFAULT_CATEGORIES;
export const getCategoryName = (
  store: Pick<Store, "categories">,
  id: number,
): string => {
  if (!id) return "بدون تصنيف";
  return getStoreCategories(store).find((c) => c.id === id)?.name || "بدون تصنيف";
};
export const nextCategoryId = (list: Category[]): number =>
  list.reduce((max, c) => Math.max(max, c.id), 0) + 1;
export const pics = import.meta.glob("./items/*.webp", {
  eager: true,
  import: "default",
}) as Record<string, string>;
export type ScaleBarcodeConfig = {
  enabled: boolean;
  prefix: string;
  codeLength: number;
  weightStart: number;
  weightLength: number;
  divisor: number;
};
export type Product = {
  id: number;
  name: string;
  code: string;
  cat: number;
  price: number;
  cost: number;
  stock: number;
  pic: string;
  hidden?: boolean;
  quick?: boolean;
  unit?: "piece" | "weight";
  boxSize?: number;
  boxCost?: number;
  boxPrice?: number;
  expiryDate?: string;
  minStock?: number;
  expiryAlertDays?: number;
};
export type Line = Product & { qty: number; boxQty?: number };
export type ReturnRecord = {
  kind?: "return";
  shiftId?: number | null;
  costMicros?: number;
  date: string;
  user: string;
  productId: number;
  name: string;
  qty: number;
  refund: number;
  refundCash: number;
  refundCard: number;
  reason: string;
};
export type HeldInvoice = {
  boxes?: Record<number, number>;
  id: number;
  createdAt: string;
  items: Record<number, number>;
  discount: number;
  method: string;
  note?: string;
};
export type ShiftEditLog = {
  date: string;
  user: string;
  reason: string;
  previousActualCash: number;
  newActualCash: number;
  previousVariance: number;
  newVariance: number;
};
export type Customer = {
  id: number;
  name: string;
  phone: string;
  note?: string;
  createdAt: string;
};
export type DebtPaymentEditLog = {
  date: string;
  user: string;
  reason: string;
  previousAmount: number;
  newAmount: number;
  previousMethod: "cash" | "card";
  newMethod: "cash" | "card";
};
export type DebtAuditEntry = {
  date: string;
  user: string;
  action: "edit" | "delete" | "initial";
  customerId: number;
  customerName: string;
  paymentId: number;
  reason: string;
  previousAmount?: number;
  newAmount?: number;
  previousMethod?: "cash" | "card";
  newMethod?: "cash" | "card";
  shiftId?: number;
  affectedSales: number[];
};
export type DebtPayment = {
  refunds?: {amount:number; saleId:number; date:string; user:string; shiftId?:number | null}[];
  id: number;
  date: string;
  user: string;
  cashierName?: string;
  customerId: number;
  customerName: string;
  amount: number;
  method: "cash" | "card";
  shiftId?: number;
  note?: string;
  allocations: { saleId: number; amount: number }[];
  editLog?: DebtPaymentEditLog[];
};
export type ShiftType = "morning" | "evening" | "daily";
export type CashierPermissions = {
  canReturn: boolean;
  canDiscount: boolean;
  canDebts: boolean;
  canCreditSale: boolean;
  canPurchases: boolean;
  canReports: boolean;
  canInventory: boolean;
};
export type CashierAccount = {
  id: number;
  name: string;
  enabled: boolean;
  permissions: CashierPermissions;
  createdAt: string;
};
export type AuthAuditEntry = {
  date: string;
  user: string;
  action:
    | "admin_updated"
    | "admin_pin_reset"
    | "recovery_key_regenerated"
    | "cashier_created"
    | "cashier_updated"
    | "cashier_toggled"
    | "cashier_deleted"
    | "shift_force_closed";
  details: string;
};
export type PurchaseItem = {
  productId: number;
  name: string;
  unit: "piece" | "weight";
  mode: "piece" | "box" | "weight";
  boxSize?: number;
  qtyEntered: number;
  totalUnits: number;
  unitCost: number;
  lineTotal: number;
  salePriceEntered?: number;
  unitSalePrice?: number;
  boxSalePrice?: number;
  expectedProfit?: number;
};
export type PurchasePaymentRecord = {
  date: string;
  user: string;
  amount: number;
  method: "cash" | "card";
  note?: string;
  fromDrawer?: boolean;
  shiftId?: number;
};
export type PurchaseInvoice = {
  id: number;
  invoiceNo: string;
  supplierName: string;
  supplierPhone?: string;
  date: string;
  items: PurchaseItem[];
  total: number;
  supplierTotal?: number;
  paid: number;
  cashPaid?: number;
  cardPaid?: number;
  expectedProfit?: number;
  paymentStatus: "paid" | "partial" | "unpaid";
  paymentMode?: "cash" | "credit" | "split";
  paymentMethod?: "cash" | "card";
  linkedExpense?: boolean;
  note?: string;
  user: string;
  createdAt: string;
  updatedAt?: string;
  payments?: PurchasePaymentRecord[];
};
export type Shift = {
  cashierId?: number | null;
  refunds?: {refundCash:number; refundCard:number; saleId:number; date:string; user:string; kind:string}[];
  id: number;
  user: string;
  cashierName?: string;
  shiftType?: ShiftType;
  openedAt: string;
  openingCash: number;
  closedAt?: string;
  status: "open" | "closed";
  expectedCash?: number;
  actualCash?: number;
  variance?: number;
  cashSales?: number;
  cardSales?: number;
  splitCashSales?: number;
  splitCardSales?: number;
  cashRefunds?: number;
  cashExpenses?: number;
  cashPurchases?: number;
  debtCashCollected?: number;
  debtCardCollected?: number;
  salesCount?: number;
  note?: string;
  closedBy?: string;
  forceClosed?: boolean;
  forceCloseReason?: string;
  editLog?: ShiftEditLog[];
};
export type Sale = {
  movementId?: number;
  posted?: {total:number; method:string; cashPaid:number; cardPaid:number; costMicros:number; returnedTotal:number};
  cancellation?: {date:string; refund:number; refundCash:number; refundCard:number; costMicros:number};
  fullyReturned?: boolean;
  id: number;
  date: string;
  user: string;
  items: Line[];
  total: number;
  discount: number;
  paid: number;
  method: string;
  voided?: boolean;
  cashPaid?: number;
  cardPaid?: number;
  cashReceived?: number;
  returnedTotal?: number;
  returns?: ReturnRecord[];
  shiftId?: number;
  cashierName?: string;
  customerId?: number;
  customerName?: string;
  creditPaid?: number;
};
export type Expense = {
  id: number;
  title: string;
  amount: number;
  category: string;
  date: string;
  note?: string;
  user?: string;
  createdAt?: string;
  shiftId?: number | null;
  paymentMethod?: "cash" | "card";
  editedAt?: string;
  editedBy?: string;
  purchaseId?: number;
};
export type Waste = {
  // null means outside a shift. Earlier releases did not record this field.
  shiftId?: number | null;
  productId: number;
  name: string;
  qty: number;
  unit?: "piece" | "weight";
  date: string;
  reason: string;
  user: string;
  loss: number;
  saleId?: number;
};
export type Store = {
  waste?: Waste[];
  directPrint?: boolean;
  printer?: string;
  products: Product[];
  sales: Sale[];
  moves: {
    date: string;
    name: string;
    from: number;
    to: number;
    reason: string;
  }[];
  expenses?: Expense[];
  shifts?: Shift[];
  customers?: Customer[];
  debtPayments?: DebtPayment[];
  debtAuditLog?: DebtAuditEntry[];
  purchases?: PurchaseInvoice[];
  authAuditLog?: AuthAuditEntry[];
  totalSalesCount?: number;
  nextSaleId?: number;
  categories?: Category[];
  scaleConfig?: ScaleBarcodeConfig;
  name: string;
  width: number;
  auto: boolean;
  lowStockThreshold?: number;
  expiryAlertDays?: number;
};
const rows: [
  number,
  string,
  number,
  number,
  number,
  boolean?,
  number?,
  number?,
][] = [
  [1, "حليب كامل الدسم 1 لتر", 2, 6.5, 32, false, 12, 10],
  [0, "كوكاكولا 330 مل", 1, 3, 48, false, 24, 120],
  [2, "خبز توست أبيض", 3, 4.5, 18, true, undefined, 2],
  [3, "عصير برتقال 1 لتر", 1, 7, 24, false, 12, 45],
  [5, "مياه معدنية 500 مل", 1, 1, 96, true, 12, 240],
  [4, "شيبس ملح 150 جم", 5, 3.5, 36, false, 12, 90],
  [7, "زيت دوار الشمس 1 لتر", 4, 10, 21, false, 12, 360],
  [6, "أرز أبيض 1 كجم", 4, 8, 35, false, 10, 300],
  [8, "شوكولاتة بالبندق", 5, 14, 12, false, 12, 18],
  [9, "زبادي بالفواكه", 2, 2.5, 19, false, 12, 7],
  [11, "بيض طازج 6 حبات", 4, 5, 5, true, undefined, 5],
  [14, "مكرونة سباغيتي", 4, 4, 25, false, 20, 420],
  [10, "لوح شوكولاتة", 5, 3, 42, false, 24, 150],
  [12, "مشروب ليمون", 1, 3, 32, false, 24, 110],
  [13, "معجون طماطم", 4, 4, 8, false, 12, 210],
  [15, "كرواسون", 3, 2, 15, true, undefined, 1],
  [16, "سكر 1 كجم", 4, 5, 42, false, 10, 500],
  [17, "تفاح أخضر", 6, 6.5, 18.5, true, undefined, 6],
];
export const demo: Store = {
  name: "NIVO",
  width: 80,
  auto: false,
  lowStockThreshold: DEFAULT_LOW_STOCK_THRESHOLD,
  expiryAlertDays: DEFAULT_EXPIRY_ALERT_DAYS,
  categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
  scaleConfig: {
    enabled: false,
    prefix: "20,21",
    codeLength: 5,
    weightStart: 8,
    weightLength: 5,
    divisor: 1000,
  },
  sales: [],
  moves: [],
  expenses: [
    {
      id: 1,
      title: "إيجار المحل",
      amount: 1200,
      category: "إيجار",
      date: offsetDateISO(0),
      note: "إيجار الشهر الحالي",
      user: "أدمن",
    },
    {
      id: 2,
      title: "فاتورة كهرباء وماء",
      amount: 185,
      category: "كهرباء وماء",
      date: offsetDateISO(-2),
      user: "أدمن",
    },
  ],
  products: rows.map(
    ([pic, name, cat, price, stock, quick, boxSize, expiryDays], i) => {
      const cost = round2(price * 0.8);
      const isWeightDemo = pic === 17;
      return {
        id: i + 1,
        name,
        code: String(10001 + i),
        cat,
        price,
        stock,
        cost,
        pic: String(pic),
        ...(isWeightDemo ? { unit: "weight" as const } : {}),
        ...(quick ? { quick: true } : {}),
        ...(boxSize && !isWeightDemo
          ? {
              boxSize,
              boxCost: round2(cost * boxSize),
              boxPrice: round2(price * boxSize),
            }
          : {}),
        ...(expiryDays !== undefined
          ? { expiryDate: offsetDateISO(expiryDays) }
          : {}),
      };
    },
  ),
};
export const round = (v: number) => Math.round(v * 100) / 100;
export const money = (v: number) => v.toFixed(2) + " د.ل";
export const dateText = (s: string) =>
  new Date(s).toLocaleString("en-GB", {
    dateStyle: "short",
    timeStyle: "short",
  });
export const invoice = (n: number) => "#" + String(n).padStart(5, "0");
export const desktop = Boolean((window as any).__NIVO_DESKTOP__);
export const api = () => (window as any).pywebview.api;
export const STORE_STORAGE_KEY = "nivo-store";
export const initial = (): Store => {
  try {
    const raw =
      localStorage.getItem(STORE_STORAGE_KEY) ||
      localStorage.getItem("zad-store") ||
      "null";
    const parsed = JSON.parse(raw);
    if (parsed && !localStorage.getItem(STORE_STORAGE_KEY)) {
      localStorage.setItem(STORE_STORAGE_KEY, raw);
    }
    return parsed ? migrateStore(parsed, demo) : demo;
  } catch {
    return demo;
  }
};
