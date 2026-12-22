import type { Product, Store } from "../data";

export const DEFAULT_LOW_STOCK_THRESHOLD = 5;
export const DEFAULT_EXPIRY_ALERT_DAYS = 30;

export type MarginInfo = {
  cost: number;
  price: number;
  profit: number;
  /** Profit margin percentage relative to selling price: (price - cost) / price * 100 */
  percent: number;
  /** Markup percentage relative to cost price: (price - cost) / cost * 100 */
  markupPercent: number | null;
  isLoss: boolean;
};

export type StockBreakdown = {
  total: number;
  boxSize: number;
  boxes: number;
  loose: number;
};

export type StockAlertLevel = "ok" | "low" | "out";
export type StockAlert = {
  level: StockAlertLevel;
  threshold: number;
  label: string;
};

export type ExpiryAlertLevel = "none" | "ok" | "soon" | "expired";
export type ExpiryAlert = {
  level: ExpiryAlertLevel;
  daysLeft: number | null;
  thresholdDays: number;
  label: string;
};

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function cleanPositiveInt(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? n : undefined;
}

export function cleanNonNegativeInt(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function cleanNonNegativeMoney(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? round2(n) : undefined;
}

export function cleanNonNegativeQty(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

export function getStoreThresholds(store: Pick<Store, "lowStockThreshold" | "expiryAlertDays">) {
  return {
    lowStockThreshold:
      cleanNonNegativeInt(store.lowStockThreshold) ?? DEFAULT_LOW_STOCK_THRESHOLD,
    expiryAlertDays:
      cleanNonNegativeInt(store.expiryAlertDays) ?? DEFAULT_EXPIRY_ALERT_DAYS,
  };
}

/**
 * Safely normalizes legacy store data in memory without mutating product dicts
 * (preserving strict dict equality with Python StoreAPI.save() for cashiers).
 */
export function migrateStore(
  raw: Partial<Store> | null | undefined,
  fallback: Store,
): Store {
  if (!raw || typeof raw !== "object") return fallback;
  const thresholds = getStoreThresholds(raw);
  return {
    ...fallback,
    ...raw,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name : fallback.name,
    width: raw.width === 58 ? 58 : 80,
    auto: Boolean(raw.auto),
    lowStockThreshold: thresholds.lowStockThreshold,
    expiryAlertDays: thresholds.expiryAlertDays,
    products: Array.isArray(raw.products) ? raw.products : fallback.products,
    sales: Array.isArray(raw.sales) ? raw.sales : [],
    moves: Array.isArray(raw.moves) ? raw.moves : [],
    expenses: Array.isArray(raw.expenses) ? raw.expenses : [],
    categories: Array.isArray(raw.categories)
      ? raw.categories.filter(
          (c) =>
            c &&
            typeof c.id === "number" &&
            typeof c.name === "string" &&
            c.name.trim(),
        )
      : fallback.categories,
    scaleConfig:
      raw.scaleConfig && typeof raw.scaleConfig === "object"
        ? raw.scaleConfig
        : fallback.scaleConfig,
  };
}

/** Computes profit amount, margin % (of sale price), and markup % (of cost). */
export function calcMargin(cost: number, price: number): MarginInfo {
  const safeCost = Number.isFinite(cost) && cost >= 0 ? cost : 0;
  const safePrice = Number.isFinite(price) && price >= 0 ? price : 0;
  const profit = round2(safePrice - safeCost);
  const percent = safePrice > 0 ? round2((profit / safePrice) * 100) : 0;
  const markupPercent =
    safeCost > 0 ? round2((profit / safeCost) * 100) : null;
  return {
    cost: round2(safeCost),
    price: round2(safePrice),
    profit,
    percent,
    markupPercent,
    isLoss: profit < 0,
  };
}

export function getEffectiveBoxSize(
  p: Pick<Product, "boxSize">,
  override?: number,
): number {
  const chosen = cleanPositiveInt(override ?? p.boxSize);
  return chosen ?? 0;
}

export function getEffectiveBoxCost(
  p: Pick<Product, "cost" | "boxSize" | "boxCost">,
  overrideBoxSize?: number,
): { value: number; derived: boolean } | null {
  const boxSize = getEffectiveBoxSize(p, overrideBoxSize);
  if (boxSize < 1) return null;
  const explicit = cleanNonNegativeMoney(p.boxCost);
  if (explicit !== undefined && explicit > 0) {
    return { value: explicit, derived: false };
  }
  const unitCost = Number.isFinite(p.cost) && p.cost >= 0 ? p.cost : 0;
  return { value: round2(unitCost * boxSize), derived: true };
}

export function getEffectiveBoxPrice(
  p: Pick<Product, "price" | "boxSize" | "boxPrice">,
  overrideBoxSize?: number,
): { value: number; derived: boolean } | null {
  const boxSize = getEffectiveBoxSize(p, overrideBoxSize);
  if (boxSize < 1) return null;
  const explicit = cleanNonNegativeMoney(p.boxPrice);
  if (explicit !== undefined && explicit > 0) {
    return { value: explicit, derived: false };
  }
  const unitPrice = Number.isFinite(p.price) && p.price >= 0 ? p.price : 0;
  return { value: round2(unitPrice * boxSize), derived: true };
}

export function getProductMargins(
  p: Pick<Product, "cost" | "price" | "boxSize" | "boxCost" | "boxPrice">,
  overrideBoxSize?: number,
) {
  const piece = calcMargin(p.cost, p.price);
  const effBoxCost = getEffectiveBoxCost(p, overrideBoxSize);
  const effBoxPrice = getEffectiveBoxPrice(p, overrideBoxSize);
  const box =
    effBoxCost && effBoxPrice
      ? calcMargin(effBoxCost.value, effBoxPrice.value)
      : null;
  return {
    piece,
    box,
    boxCost: effBoxCost,
    boxPrice: effBoxPrice,
  };
}

/** Splits total pieces into full boxes + loose remaining pieces. */
export function splitStock(stock: number, boxSize?: number): StockBreakdown {
  const total = Math.max(0, Math.floor(Number.isFinite(stock) ? stock : 0));
  const size = cleanPositiveInt(boxSize) ?? 0;
  if (size <= 1) {
    return { total, boxSize: size, boxes: 0, loose: total };
  }
  return {
    total,
    boxSize: size,
    boxes: Math.floor(total / size),
    loose: total % size,
  };
}

/** Combines full boxes and loose pieces into total piece stock. */
export function combineStock(
  boxes: number,
  loose: number,
  boxSize?: number,
): number {
  const safeBoxes = Math.max(0, Math.floor(Number.isFinite(boxes) ? boxes : 0));
  const safeLoose = Math.max(0, Math.floor(Number.isFinite(loose) ? loose : 0));
  const size = cleanPositiveInt(boxSize) ?? 0;
  if (size <= 1) return safeLoose;
  return safeBoxes * size + safeLoose;
}

export function formatStockBreakdown(stock: number, boxSize?: number): string {
  const b = splitStock(stock, boxSize);
  if (b.boxSize <= 1) return `${b.total} قطعة`;
  if (b.boxes === 0) return `${b.loose} قطعة (الصندوق ${b.boxSize} ق)`;
  if (b.loose === 0) return `${b.boxes} صندوق (${b.total} قطعة)`;
  return `${b.boxes} صندوق + ${b.loose} ق (${b.total} قطعة)`;
}

export function getEffectiveMinStock(
  p: Pick<Product, "minStock">,
  store: Pick<Store, "lowStockThreshold" | "expiryAlertDays">,
): number {
  return (
    cleanNonNegativeInt(p.minStock) ?? getStoreThresholds(store).lowStockThreshold
  );
}

export function getEffectiveExpiryAlertDays(
  p: Pick<Product, "expiryAlertDays">,
  store: Pick<Store, "lowStockThreshold" | "expiryAlertDays">,
): number {
  return (
    cleanNonNegativeInt(p.expiryAlertDays) ??
    getStoreThresholds(store).expiryAlertDays
  );
}

export function getStockAlert(
  p: Pick<Product, "stock" | "minStock" | "unit">,
  store: Pick<Store, "lowStockThreshold" | "expiryAlertDays">,
): StockAlert {
  const threshold = getEffectiveMinStock(p, store);
  const stock = Number.isFinite(p.stock) ? p.stock : 0;
  const unitSuffix = p.unit === "weight" ? " كجم" : "";
  if (stock <= 0) {
    return { level: "out", threshold, label: "نفد المخزون" };
  }
  if (stock <= threshold) {
    return { level: "low", threshold, label: `منخفض (≤ ${threshold}${unitSuffix})` };
  }
  return { level: "ok", threshold, label: "متوفر" };
}

/** Local calendar day difference between today and YYYY-MM-DD expiryDate. */
export function getDaysUntilExpiry(
  expiryDate?: string,
  now = new Date(),
): number | null {
  if (!expiryDate || typeof expiryDate !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiryDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const target = new Date(year, month - 1, day);
  if (
    target.getFullYear() !== year ||
    target.getMonth() !== month - 1 ||
    target.getDate() !== day
  ) {
    return null;
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

export function getExpiryAlert(
  p: Pick<Product, "expiryDate" | "expiryAlertDays">,
  store: Pick<Store, "lowStockThreshold" | "expiryAlertDays">,
  now = new Date(),
): ExpiryAlert {
  const thresholdDays = getEffectiveExpiryAlertDays(p, store);
  const daysLeft = getDaysUntilExpiry(p.expiryDate, now);
  if (daysLeft === null) {
    return { level: "none", daysLeft: null, thresholdDays, label: "—" };
  }
  if (daysLeft < 0) {
    const ago = Math.abs(daysLeft);
    return {
      level: "expired",
      daysLeft,
      thresholdDays,
      label: ago === 1 ? "منتهي منذ يوم" : `منتهي منذ ${ago} يوم`,
    };
  }
  if (daysLeft === 0) {
    return { level: "expired", daysLeft: 0, thresholdDays, label: "ينتهي اليوم" };
  }
  if (daysLeft <= thresholdDays) {
    return {
      level: "soon",
      daysLeft,
      thresholdDays,
      label: daysLeft === 1 ? "ينتهي غداً" : `باقي ${daysLeft} يوم`,
    };
  }
  return {
    level: "ok",
    daysLeft,
    thresholdDays,
    label: p.expiryDate || "صالح",
  };
}

export function countStoreAlerts(
  products: Product[],
  store: Pick<Store, "lowStockThreshold" | "expiryAlertDays">,
  now = new Date(),
) {
  let lowStock = 0;
  let outOfStock = 0;
  let expiringSoon = 0;
  let expired = 0;
  let totalFlagged = 0;
  for (const p of products) {
    if (p.hidden) continue;
    const s = getStockAlert(p, store);
    const e = getExpiryAlert(p, store, now);
    if (s.level === "out") outOfStock++;
    else if (s.level === "low") lowStock++;
    if (e.level === "expired") expired++;
    else if (e.level === "soon") expiringSoon++;
    if (s.level !== "ok" || e.level === "expired" || e.level === "soon") {
      totalFlagged++;
    }
  }
  return { lowStock, outOfStock, expiringSoon, expired, totalFlagged };
}

export function offsetDateISO(daysFromNow: number, base = new Date()): string {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + daysFromNow);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
