import type { Line, Product, ScaleBarcodeConfig, Store } from "../data";

export const DEFAULT_SCALE_CONFIG: ScaleBarcodeConfig = {
  enabled: false,
  prefix: "20,21",
  codeLength: 5,
  weightStart: 8,
  weightLength: 5,
  divisor: 1000,
};

export type ParsedScaleBarcode = {
  prefix: string;
  itemCode: string;
  rawWeight: string;
  weightKg: number;
};

export function isWeighted(p?: Pick<Product, "unit"> | null): boolean {
  return p?.unit === "weight";
}

/** Rounds quantity to 3 decimal places (grams) without floating-point noise. */
export function roundQty(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 1000) / 1000;
}

export function qtyToMilli(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 1000);
}

export function milliToQty(m: number): number {
  if (!Number.isFinite(m)) return 0;
  return Math.round(m) / 1000;
}

/**
 * Exact line total using integer cents & milli-units with half-up rounding,
 * matching desktop.py `_line_cents(price, qty)`.
 */
export function calcLineCents(price: number, qty: number): number {
  const priceCents = Math.round(Math.max(0, price) * 100);
  const qtyMilli = Math.round(Math.max(0, qty) * 1000);
  return Math.floor((priceCents * qtyMilli + 500) / 1000);
}

export function calcLineTotal(price: number, qty: number): number {
  return calcLineCents(price, qty) / 100;
}

export function itemCents(line: Line, qty = line.qty): number {
  if (!line.boxQty || !line.boxPrice || !line.boxSize) return calcLineCents(line.price, qty);
  const units = Math.min(qty, line.boxQty * line.boxSize);
  return Math.round(Math.round(line.boxPrice * 100) * units / line.boxSize)
    + calcLineCents(line.price, qty - units);
}

export function formatQty(
  qty: number,
  unit?: "piece" | "weight",
  withUnit = true,
): string {
  if (unit === "weight") {
    const val = roundQty(qty).toFixed(3);
    return withUnit ? `${val} كجم` : val;
  }
  const intVal = Math.round(qty);
  return withUnit ? `${intVal} قطعة` : String(intVal);
}

export function getScaleConfig(
  store: Pick<Store, "scaleConfig">,
): ScaleBarcodeConfig {
  const raw = store.scaleConfig;
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SCALE_CONFIG };
  const codeLen = Math.max(1, Math.min(12, Math.floor(Number(raw.codeLength) || 5)));
  const wLen = Math.max(1, Math.min(8, Math.floor(Number(raw.weightLength) || 5)));
  const wStart = Math.max(1, Math.min(30, Math.floor(Number(raw.weightStart) || 8)));
  const div =
    raw.divisor === 100 || raw.divisor === 10 || raw.divisor === 1
      ? raw.divisor
      : 1000;
  return {
    enabled: Boolean(raw.enabled),
    prefix:
      typeof raw.prefix === "string" && raw.prefix.trim()
        ? raw.prefix.trim()
        : DEFAULT_SCALE_CONFIG.prefix,
    codeLength: codeLen,
    weightStart: wStart,
    weightLength: wLen,
    divisor: div,
  };
}

/**
 * Extracts itemCode and weightKg from a scale barcode using the configured
 * prefix(es), code length, 1-indexed weight start position, weight length, and divisor.
 */
export function parseScaleBarcode(
  barcode: string,
  config: ScaleBarcodeConfig,
): ParsedScaleBarcode | null {
  const code = barcode.trim();
  if (!/^\d+$/.test(code)) return null;
  const prefixes = config.prefix
    .split(/[,،;\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));
  if (!prefixes.length) return null;

  const matchedPrefix = prefixes.find((pf) => code.startsWith(pf));
  if (!matchedPrefix) return null;

  const itemStart = matchedPrefix.length;
  const itemEnd = itemStart + config.codeLength;
  const wStart0 = config.weightStart - 1;
  const wEnd0 = wStart0 + config.weightLength;

  if (code.length < Math.max(itemEnd, wEnd0)) return null;

  const itemCode = code.slice(itemStart, itemEnd);
  const rawWeight = code.slice(wStart0, wEnd0);
  if (!/^\d+$/.test(itemCode) || !/^\d+$/.test(rawWeight)) return null;

  const weightNum = parseInt(rawWeight, 10);
  if (!Number.isFinite(weightNum) || weightNum <= 0) return null;

  const weightKg = roundQty(weightNum / config.divisor);
  if (weightKg <= 0) return null;

  return { prefix: matchedPrefix, itemCode, rawWeight, weightKg };
}

/** Matches a product by exact code first, then stripped leading-zero numeric match. */
export function findProductByScaleCode(
  products: Product[],
  itemCode: string,
): Product | undefined {
  const exact = products.find((p) => p.code && p.code === itemCode);
  if (exact) return exact;
  const normalized = itemCode.replace(/^0+/, "") || "0";
  return products.find((p) => {
    if (!p.code || !/^\d+$/.test(p.code)) return false;
    return (p.code.replace(/^0+/, "") || "0") === normalized;
  });
}
