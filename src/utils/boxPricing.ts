import { round2 } from "./inventory";

export type BoxPricingInput = {
  boxSize: number;
  boxCost: number;
  boxPrice: number;
  pieceCost: number;
  piecePrice: number;
  isPieceSalePriceManuallyEdited: boolean;
};

export type BoxPricingChange =
  | { field: "boxSize"; value: number }
  | { field: "boxCost"; value: number }
  | { field: "boxPrice"; value: number }
  | { field: "pieceCost"; value: number }
  | { field: "piecePrice"; value: number }
  | { field: "resetPieceSaleFromBox" };

/** Safe non-negative currency rounding (2 decimals, avoids NaN / negative / float noise). */
export function roundUnitPrice(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return round2(value);
}

/** Formats a numeric price for <input> without trailing float noise (e.g. "5" or "8.33"). */
export function formatPriceInput(value: number): string {
  const safe = roundUnitPrice(value);
  return String(safe);
}

/** Safely computes per-piece price from box amount ÷ boxSize (prevents divide-by-zero & negatives). */
export function calcPieceFromBox(boxAmount: number, boxSize: number): number | null {
  if (!Number.isFinite(boxSize) || boxSize <= 0) return null;
  if (!Number.isFinite(boxAmount) || boxAmount < 0) return null;
  return roundUnitPrice(boxAmount / boxSize);
}

/** Infers whether an existing product/line already has a custom piece sale price different from boxPrice ÷ boxSize. */
export function inferManualPiecePriceFlag(
  boxPrice: number,
  boxSize: number,
  piecePrice: number,
): boolean {
  if (
    !Number.isFinite(boxSize) ||
    boxSize <= 0 ||
    !Number.isFinite(boxPrice) ||
    boxPrice <= 0 ||
    !Number.isFinite(piecePrice) ||
    piecePrice <= 0
  ) {
    return false;
  }
  const derived = calcPieceFromBox(boxPrice, boxSize);
  if (derived === null) return false;
  return Math.round(piecePrice * 100) !== Math.round(derived * 100);
}

/**
 * Shared state transition for box-based pricing:
 * - boxCost / boxSize change -> ALWAYS recalculates pieceCost = boxCost ÷ boxSize.
 * - boxPrice / boxSize change -> updates piecePrice ONLY while isPieceSalePriceManuallyEdited is false.
 * - piecePrice manual change -> sets isPieceSalePriceManuallyEdited = true and NEVER modifies boxPrice.
 * - resetPieceSaleFromBox -> clears manual flag and recalculates piecePrice from boxPrice ÷ boxSize.
 */
export function applyBoxPricingChange(
  state: BoxPricingInput,
  change: BoxPricingChange,
): BoxPricingInput {
  const next: BoxPricingInput = { ...state };
  const safeSize =
    change.field === "boxSize"
      ? Number.isFinite(change.value) && change.value > 0
        ? Math.round(change.value)
        : 0
      : Number.isFinite(state.boxSize) && state.boxSize > 0
        ? Math.round(state.boxSize)
        : 0;

  switch (change.field) {
    case "boxSize": {
      next.boxSize = safeSize;
      if (safeSize > 0) {
        if (next.boxCost > 0) {
          const derivedCost = calcPieceFromBox(next.boxCost, safeSize);
          if (derivedCost !== null) next.pieceCost = derivedCost;
        }
        if (!next.isPieceSalePriceManuallyEdited && next.boxPrice > 0) {
          const derivedSale = calcPieceFromBox(next.boxPrice, safeSize);
          if (derivedSale !== null) next.piecePrice = derivedSale;
        }
      }
      return next;
    }
    case "boxCost": {
      next.boxCost = roundUnitPrice(change.value);
      if (safeSize > 0) {
        const derivedCost = calcPieceFromBox(next.boxCost, safeSize);
        next.pieceCost = derivedCost ?? 0;
      }
      return next;
    }
    case "boxPrice": {
      next.boxPrice = roundUnitPrice(change.value);
      if (safeSize > 0 && !next.isPieceSalePriceManuallyEdited) {
        const derivedSale = calcPieceFromBox(next.boxPrice, safeSize);
        next.piecePrice = derivedSale ?? 0;
      }
      return next;
    }
    case "pieceCost": {
      next.pieceCost = roundUnitPrice(change.value);
      return next;
    }
    case "piecePrice": {
      next.piecePrice = roundUnitPrice(change.value);
      next.isPieceSalePriceManuallyEdited = true;
      // Independent manual edit: NEVER modify boxPrice!
      return next;
    }
    case "resetPieceSaleFromBox": {
      next.isPieceSalePriceManuallyEdited = false;
      if (safeSize > 0) {
        const derivedSale = calcPieceFromBox(next.boxPrice, safeSize);
        next.piecePrice = derivedSale ?? 0;
      }
      return next;
    }
  }
}
