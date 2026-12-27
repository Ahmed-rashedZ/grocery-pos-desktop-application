import type { Expense, Product, PurchaseInvoice, PurchaseItem, Store } from "../data";
import { calcMargin, round2 } from "./inventory";
import { localDayISO, todayISO } from "./expenses";
import { calcLineTotal, isWeighted, milliToQty, qtyToMilli, roundQty } from "./weight";

export function defaultSalePriceFor(
  p: Pick<Product, "price" | "boxPrice" | "boxSize">,
  mode: "piece" | "box" | "weight",
): number {
  if (mode === "box" && p.boxSize && p.boxSize > 1) {
    return round2(p.boxPrice || p.price * p.boxSize || 0);
  }
  return round2(p.price || 0);
}

/** Build or recalculate a purchase invoice line item with cost, sale price sync, and expected profit. */
export function buildPurchaseItem(
  product: Pick<Product, "id" | "name" | "unit" | "boxSize" | "price" | "boxPrice">,
  mode: "piece" | "box" | "weight",
  qtyEntered: number,
  costEntered: number,
  salePriceOverride?: number,
  unitSalePriceOverride?: number,
): PurchaseItem {
  const weighted = isWeighted(product);
  const effectiveMode: "piece" | "box" | "weight" = weighted
    ? "weight"
    : mode === "box" && product.boxSize && product.boxSize > 1
      ? "box"
      : "piece";
  const boxSize =
    effectiveMode === "box" && product.boxSize && product.boxSize > 1
      ? product.boxSize
      : 0;
  const qty = weighted
    ? Math.max(0.001, roundQty(qtyEntered))
    : Math.max(1, Math.round(qtyEntered));
  const safeCost = Math.max(0, round2(costEntered));
  const salePriceEntered =
    salePriceOverride !== undefined && Number.isFinite(salePriceOverride) && salePriceOverride >= 0
      ? round2(salePriceOverride)
      : defaultSalePriceFor(product, effectiveMode);

  const totalUnits = weighted ? qty : boxSize > 1 ? qty * boxSize : qty;
  const lineTotal = calcLineTotal(safeCost, qty);
  const unitCost = boxSize > 1 ? Number((safeCost / boxSize).toFixed(6)) : safeCost;
  const unitSalePrice =
    boxSize > 1
      ? unitSalePriceOverride !== undefined &&
        Number.isFinite(unitSalePriceOverride) &&
        unitSalePriceOverride >= 0
        ? round2(unitSalePriceOverride)
        : round2(salePriceEntered / boxSize)
      : salePriceEntered;
  const boxSalePrice = boxSize > 1 ? salePriceEntered : undefined;
  const expectedProfit = round2(calcLineTotal(salePriceEntered, qty) - lineTotal);

  return {
    productId: product.id,
    name: product.name,
    unit: weighted ? "weight" : "piece",
    mode: effectiveMode,
    ...(boxSize > 1 ? { boxSize } : {}),
    qtyEntered: qty,
    totalUnits,
    unitCost,
    lineTotal,
    salePriceEntered,
    unitSalePrice,
    ...(boxSalePrice !== undefined ? { boxSalePrice } : {}),
    expectedProfit,
  };
}

/** Merge a purchase line into existing items: increments qty if same productId + mode exists. */
export function upsertPurchaseItem(
  items: PurchaseItem[],
  product: Pick<Product, "id" | "name" | "unit" | "boxSize" | "price" | "boxPrice">,
  mode: "piece" | "box" | "weight",
  qtyToAdd: number,
  costEntered: number,
  salePriceOverride?: number,
): { items: PurchaseItem[]; merged: boolean; totalQty: number } {
  const nextLine = buildPurchaseItem(product, mode, qtyToAdd, costEntered, salePriceOverride);
  const idx = items.findIndex(
    (it) => it.productId === nextLine.productId && it.mode === nextLine.mode,
  );
  if (idx === -1) {
    return { items: [nextLine, ...items], merged: false, totalQty: nextLine.qtyEntered };
  }
  const existing = items[idx];
  const combinedQty =
    nextLine.unit === "weight"
      ? roundQty(existing.qtyEntered + nextLine.qtyEntered)
      : existing.qtyEntered + nextLine.qtyEntered;
  const saleToKeep =
    salePriceOverride !== undefined ? salePriceOverride : existing.salePriceEntered;
  const updated = buildPurchaseItem(
    product,
    nextLine.mode,
    combinedQty,
    costEntered >= 0 ? costEntered : existing.unitCost,
    saleToKeep,
  );
  const next = items.slice();
  next[idx] = updated;
  return { items: next, merged: true, totalQty: updated.qtyEntered };
}

export function getPurchaseRemaining(inv: Pick<PurchaseInvoice, "total" | "paid">): number {
  return Math.max(0, round2(inv.total - (inv.paid ?? 0)));
}

/** Compares actual invoice line total against optional supplierTotal entered on step 1. */
export function getPurchaseReconciliation(
  inv: Pick<PurchaseInvoice, "total" | "supplierTotal">,
): {
  status: "none" | "match" | "short" | "over";
  expected: number | null;
  diff: number;
} {
  const sup = inv.supplierTotal;
  if (typeof sup !== "number" || !Number.isFinite(sup) || sup <= 0) {
    return { status: "none", expected: null, diff: 0 };
  }
  const expected = round2(sup);
  const diff = round2(inv.total - expected);
  if (Math.abs(diff) <= 0.004) return { status: "match", expected, diff: 0 };
  return { status: diff < 0 ? "short" : "over", expected, diff };
}

export function getPurchaseStatus(
  total: number,
  paid: number,
): "paid" | "partial" | "unpaid" {
  const rem = Math.max(0, round2(total - paid));
  if (rem <= 0.004) return "paid";
  if (paid > 0.004) return "partial";
  return "unpaid";
}

export function calcPurchaseTotals(items: PurchaseItem[]) {
  const total = round2(items.reduce((s, it) => s + round2(it.lineTotal), 0));
  const totalQty = items.reduce((s, it) => s + it.totalUnits, 0);
  const expectedProfit = round2(
    items.reduce((s, it) => s + round2(it.expectedProfit ?? 0), 0),
  );
  const expectedRevenue = round2(total + expectedProfit);
  const margin = calcMargin(total, expectedRevenue);
  return { total, totalQty, expectedProfit, expectedRevenue, marginPercent: margin.percent };
}

export function summarizePurchasesInRange(
  purchases: PurchaseInvoice[] | undefined,
  range: { from?: string; to?: string },
) {
  const list = Array.isArray(purchases) ? purchases : [];
  const filtered = list.filter((inv) => {
    const d = localDayISO(inv.date);
    if (range.from && d < range.from) return false;
    if (range.to && d > range.to) return false;
    return true;
  });
  const totalSpend = round2(filtered.reduce((s, x) => s + x.total, 0));
  const totalPaid = round2(list.reduce((sum, invoice) => {
    const entries = invoice.payments?.length ? invoice.payments
      : [{ date: invoice.date, amount: invoice.paid ?? 0 }];
    return entries.reduce((subtotal, payment) => {
      const day = localDayISO(payment.date);
      if ((range.from && day < range.from) || (range.to && day > range.to)) return subtotal;
      return subtotal + payment.amount;
    }, sum);
  }, 0));
  const totalPayable = round2(
    filtered.reduce((s, x) => s + getPurchaseRemaining(x), 0),
  );
  return {
    count: filtered.length,
    totalSpend,
    totalPaid,
    totalPayable,
    items: filtered,
  };
}

/** Browser-demo mirror of desktop.py create_quick_product() */
export function createQuickProductInStore(
  store: Store,
  payload: {
    name: string;
    code?: string;
    cat: number;
    unit: "piece" | "weight";
    boxSize?: number;
    cost?: number;
    price?: number;
    boxCost?: number;
    boxPrice?: number;
    minStock?: number;
    expiryDate?: string;
    expiryAlertDays?: number;
  },
): { ok: true; store: Store; product: Product } | { ok: false; error: string } {
  const name = payload.name.trim();
  if (!name) return { ok: false, error: "أدخل اسم الصنف الجديد" };
  const code = (payload.code ?? "").trim();
  if (
    code &&
    store.products.some((p) => !p.hidden && (p.code || "").trim() === code)
  ) {
    return { ok: false, error: `الباركود "${code}" مستخدم مسبقاً لصنف آخر` };
  }
  const unit: "piece" | "weight" = payload.unit === "weight" ? "weight" : "piece";
  const boxSize =
    unit === "piece" && payload.boxSize && Math.round(payload.boxSize) >= 2
      ? Math.round(payload.boxSize)
      : undefined;
  const cost = Math.max(0, round2(Number(payload.cost) || 0));
  const price = Math.max(0, round2(Number(payload.price) || 0));
  const nextId = store.products.reduce((m, p) => Math.max(m, p.id), 0) + 1;

  const product: Product = {
    id: nextId,
    name,
    code,
    cat: Number.isFinite(payload.cat) ? Math.round(payload.cat) : 0,
    price,
    cost,
    stock: 0,
    pic: "",
    unit,
    ...(boxSize
      ? {
          boxSize,
          boxCost:
            payload.boxCost !== undefined && Number.isFinite(payload.boxCost) && payload.boxCost >= 0
              ? round2(payload.boxCost)
              : round2(cost * boxSize),
          boxPrice:
            payload.boxPrice !== undefined && Number.isFinite(payload.boxPrice) && payload.boxPrice >= 0
              ? round2(payload.boxPrice)
              : round2(price * boxSize),
        }
      : {}),
    ...(payload.minStock !== undefined &&
    Number.isFinite(payload.minStock) &&
    payload.minStock >= 0
      ? { minStock: unit === "weight" ? roundQty(payload.minStock) : Math.round(payload.minStock) }
      : {}),
    ...(payload.expiryDate?.trim() ? { expiryDate: payload.expiryDate.trim() } : {}),
    ...(payload.expiryAlertDays !== undefined &&
    Number.isFinite(payload.expiryAlertDays) &&
    payload.expiryAlertDays >= 0
      ? { expiryAlertDays: Math.round(payload.expiryAlertDays) }
      : {}),
  };

  return {
    ok: true,
    product,
    store: {
      ...store,
      products: [product, ...store.products],
    },
  };
}

function applyPriceSyncToProduct(p: Product, line: PurchaseItem): Product {
  let nextCost = p.cost;
  let nextBoxCost = p.boxCost;
  let nextPrice = p.price;
  let nextBoxPrice = p.boxPrice;

  if (line.unitCost > 0) {
    nextCost = line.unitCost;
    if (p.boxSize && p.boxSize > 1) {
      nextBoxCost =
        line.mode === "box" && line.qtyEntered > 0
          ? round2(line.lineTotal / line.qtyEntered)
          : round2(line.unitCost * p.boxSize);
    }
  }
  if (line.unitSalePrice !== undefined && line.unitSalePrice > 0) {
    nextPrice = round2(line.unitSalePrice);
  }
  if (p.boxSize && p.boxSize > 1) {
    if (line.boxSalePrice !== undefined && line.boxSalePrice > 0) {
      nextBoxPrice = round2(line.boxSalePrice);
    } else if (!p.boxPrice && line.unitSalePrice !== undefined && line.unitSalePrice > 0) {
      nextBoxPrice = round2(line.unitSalePrice * p.boxSize);
    }
  }

  return {
    ...p,
    cost: nextCost,
    price: nextPrice,
    ...(nextBoxCost !== undefined ? { boxCost: nextBoxCost } : {}),
    ...(nextBoxPrice !== undefined ? { boxPrice: nextBoxPrice } : {}),
  };
}

/** Browser-demo mirror of desktop.py create_purchase_invoice() */
export function createPurchaseInStore(
  store: Store,
  payload: {
    invoiceNo: string;
    supplierName: string;
    supplierPhone?: string;
    date: string;
    items: PurchaseItem[];
    supplierTotal?: number;
    paidNow: number;
    cashPaid?: number;
    cardPaid?: number;
    paymentMode?: "cash" | "credit" | "split";
    paymentMethod: "cash" | "card";
    recordAsExpense?: boolean;
    fromDrawer?: boolean;
    shiftId?: number;
    note?: string;
    user: string;
    now?: Date;
  },
): { ok: true; store: Store; invoice: PurchaseInvoice } | { ok: false; error: string } {
  const supplierName = payload.supplierName.trim();
  if (!supplierName) return { ok: false, error: "أدخل اسم المورد أو محل الجملة" };
  if (!payload.items.length) return { ok: false, error: "أضف صنفاً واحداً على الأقل لفاتورة المشتريات" };
  const total = round2(payload.items.reduce((s, it) => s + it.lineTotal, 0));
  if (total <= 0) return { ok: false, error: "إجمالي الفاتورة يجب أن يكون أكبر من صفر" };

  let cashPaid = 0;
  let cardPaid = 0;
  if (payload.paymentMode === "split" || (payload.cashPaid !== undefined || payload.cardPaid !== undefined)) {
    cashPaid = round2(Number(payload.cashPaid) || 0);
    cardPaid = round2(Number(payload.cardPaid) || 0);
    if (cashPaid < 0 || cardPaid < 0) {
      return { ok: false, error: "مبالغ الدفع لا يمكن أن تكون سالبة" };
    }
  } else {
    const pNow = round2(Number(payload.paidNow) || 0);
    if (pNow < 0) return { ok: false, error: "المبلغ المدفوع لا يمكن أن يكون سالباً" };
    if (payload.paymentMethod === "card") cardPaid = pNow;
    else cashPaid = pNow;
  }

  const paid = round2(cashPaid + cardPaid);
  if (Math.round(paid * 100) > Math.round(total * 100)) {
    return { ok: false, error: "مجموع المبلغ المدفوع يتجاوز إجمالي الفاتورة" };
  }

  const status = getPurchaseStatus(total, paid);
  const mode: "cash" | "credit" | "split" =
    payload.paymentMode ?? (paid === 0 ? "credit" : cardPaid > 0 && cashPaid > 0 ? "split" : "cash");
  const now = payload.now ?? new Date();
  const nowIso = now.toISOString();
  const purchases = Array.isArray(store.purchases) ? store.purchases : [];
  const newId = purchases.reduce((m, x) => Math.max(m, x.id), 0) + 1;
  const invNo = payload.invoiceNo.trim() || `PUR-${String(newId).padStart(4, "0")}`;
  const expectedProfit = round2(
    payload.items.reduce((s, it) => s + (it.expectedProfit ?? 0), 0),
  );

  const openShiftId =
    typeof payload.shiftId === "number"
      ? payload.shiftId
      : (store.shifts ?? []).find((s) => s.status === "open")?.id;
  const cashFromDrawer = Boolean(payload.fromDrawer && cashPaid > 0);
  if (cashFromDrawer && openShiftId == null) return {ok:false, error:"افتح وردية لاستخدام الدرج"};

  const payments: NonNullable<PurchaseInvoice["payments"]> = [];
  if (cashPaid > 0) {
    payments.push({
      date: nowIso,
      user: payload.user,
      amount: cashPaid,
      method: "cash",
      note: cashFromDrawer
        ? "دفعة كاش من درج الكاشير عند تسجيل فاتورة الشراء"
        : "دفعة كاش عند تسجيل فاتورة الشراء",
      ...(cashFromDrawer ? { fromDrawer: true, ...(openShiftId != null ? { shiftId: openShiftId } : {}) } : {}),
    });
  }
  if (cardPaid > 0) {
    payments.push({
      date: nowIso,
      user: payload.user,
      amount: cardPaid,
      method: "card",
      note: "دفعة بطاقة عند تسجيل فاتورة الشراء",
    });
  }

  const inv: PurchaseInvoice = {
    id: newId,
    invoiceNo: invNo,
    supplierName,
    ...(payload.supplierPhone?.trim() ? { supplierPhone: payload.supplierPhone.trim() } : {}),
    date: payload.date || todayISO(now),
    items: payload.items,
    total,
    ...(payload.supplierTotal !== undefined &&
    Number.isFinite(payload.supplierTotal) &&
    payload.supplierTotal > 0
      ? { supplierTotal: round2(payload.supplierTotal) }
      : {}),
    paid,
    cashPaid,
    cardPaid,
    expectedProfit,
    paymentStatus: status,
    paymentMode: mode,
    paymentMethod: cardPaid > 0 && cashPaid === 0 ? "card" : "cash",
    linkedExpense: false,
    ...(payload.note?.trim() ? { note: payload.note.trim() } : {}),
    user: payload.user,
    createdAt: nowIso,
    payments,
  };

  const nextMoves = [...store.moves];
  const nextProducts = store.products.map((p) => {
    const matchedLines = payload.items.filter((it) => it.productId === p.id);
    if (!matchedLines.length) return p;
    let stockMilli = qtyToMilli(p.stock);
    let updated: Product = p;
    for (const line of matchedLines) {
      const addUnits = isWeighted(p)
        ? roundQty(line.totalUnits)
        : Math.max(0, Math.round(line.totalUnits));
      stockMilli += qtyToMilli(addUnits);
      updated = applyPriceSyncToProduct(updated, line);
    }
    const newStock = milliToQty(stockMilli);
    nextMoves.unshift({
      date: nowIso,
      name: p.name,
      from: p.stock,
      to: newStock,
      reason: `توريد فاتورة شراء ${invNo} (${supplierName})`,
    });
    return {
      ...updated,
      stock: newStock,
    };
  });

  // Wholesale purchases are inventory/asset acquisitions, NOT operating expenses.
  // Cost of goods sold is already deducted from profit when each item is sold.
  const nextExpenses: Expense[] = store.expenses ?? [];

  return {
    ok: true,
    invoice: inv,
    store: {
      ...store,
      products: nextProducts,
      moves: nextMoves,
      purchases: [inv, ...purchases],
      expenses: nextExpenses,
    },
  };
}

/** Browser-demo mirror of desktop.py update_purchase_invoice() (delta-safe stock & price sync) */
export function updatePurchaseInStore(
  store: Store,
  payload: {
    purchaseId: number;
    invoiceNo: string;
    supplierName: string;
    supplierPhone?: string;
    date: string;
    items: PurchaseItem[];
    supplierTotal?: number;
    note?: string;
    user: string;
    now?: Date;
  },
): { ok: true; store: Store; invoice: PurchaseInvoice } | { ok: false; error: string } {
  const purchases = Array.isArray(store.purchases) ? store.purchases : [];
  const target = purchases.find((x) => x.id === payload.purchaseId);
  if (!target) return { ok: false, error: "فاتورة المشتريات غير موجودة" };
  const supplierName = payload.supplierName.trim();
  if (!supplierName) return { ok: false, error: "أدخل اسم المورد أو محل الجملة" };
  if (!payload.items.length) return { ok: false, error: "يجب أن تحتوي الفاتورة على صنف واحد على الأقل" };

  const total = round2(payload.items.reduce((s, it) => s + it.lineTotal, 0));
  if (total <= 0) return { ok: false, error: "إجمالي الفاتورة يجب أن يكون أكبر من صفر" };
  if (Math.round(total * 100) < Math.round((target.paid ?? 0) * 100)) {
    return {
      ok: false,
      error: `إجمالي الفاتورة الجديد (${total.toFixed(2)} د.ل) أقل من المبلغ المدفوع سابقاً (${(target.paid ?? 0).toFixed(2)} د.ل)`,
    };
  }

  const deltaByProd = new Map<number, number>();
  for (const oldIt of target.items) {
    deltaByProd.set(oldIt.productId, (deltaByProd.get(oldIt.productId) ?? 0) - qtyToMilli(oldIt.totalUnits));
  }
  for (const newIt of payload.items) {
    deltaByProd.set(newIt.productId, (deltaByProd.get(newIt.productId) ?? 0) + qtyToMilli(newIt.totalUnits));
  }

  for (const [pid, deltaM] of deltaByProd.entries()) {
    const p = store.products.find((x) => x.id === pid);
    if (!p) return { ok: false, error: `الصنف غير موجود (ID: ${pid})` };
    if (qtyToMilli(p.stock) + deltaM < 0) {
      return {
        ok: false,
        error: `لا يمكن إنقاص كمية "${p.name}" لأن جزءاً منها تم بيعه بالفعل (المتوفر: ${p.stock})`,
      };
    }
  }

  const now = payload.now ?? new Date();
  const nowIso = now.toISOString();
  const invNo = payload.invoiceNo.trim() || target.invoiceNo;
  const expectedProfit = round2(
    payload.items.reduce((s, it) => s + (it.expectedProfit ?? 0), 0),
  );

  const nextMoves = [...store.moves];
  const nextProducts = store.products.map((p) => {
    const deltaM = deltaByProd.get(p.id) ?? 0;
    const matchedLines = payload.items.filter((it) => it.productId === p.id);
    if (deltaM === 0 && !matchedLines.length) return p;
    let updated: Product = p;
    const newer = (store.purchases ?? []).some(inv =>
      inv.id > target.id && inv.items.some(it => it.productId === p.id));
    for (const line of matchedLines) {
      if (newer) continue;
      const prev = target.items.find(it => it.productId === p.id && it.mode === line.mode);
      updated = applyPriceSyncToProduct(updated, {
        ...line,
        unitCost: line.unitCost === prev?.unitCost ? 0 : line.unitCost,
        unitSalePrice: line.unitSalePrice === prev?.unitSalePrice ? undefined : line.unitSalePrice,
        boxSalePrice: line.boxSalePrice === prev?.boxSalePrice ? undefined : line.boxSalePrice,
      });
    }
    const newStock = milliToQty(qtyToMilli(p.stock) + deltaM);
    if (deltaM !== 0) {
      nextMoves.unshift({
        date: nowIso,
        name: p.name,
        from: p.stock,
        to: newStock,
        reason: `تعديل فاتورة شراء ${invNo} (${supplierName})`,
      });
    }
    return { ...updated, stock: newStock };
  });

  const updatedInv: PurchaseInvoice = {
    ...target,
    invoiceNo: invNo,
    supplierName,
    ...(payload.supplierPhone?.trim() ? { supplierPhone: payload.supplierPhone.trim() } : { supplierPhone: undefined }),
    date: payload.date || target.date,
    items: payload.items,
    total,
    ...(payload.supplierTotal !== undefined &&
    Number.isFinite(payload.supplierTotal) &&
    payload.supplierTotal > 0
      ? { supplierTotal: round2(payload.supplierTotal) }
      : { supplierTotal: undefined }),
    expectedProfit,
    paymentStatus: getPurchaseStatus(total, target.paid ?? 0),
    ...(payload.note?.trim() ? { note: payload.note.trim() } : { note: undefined }),
    updatedAt: nowIso,
  };

  return {
    ok: true,
    invoice: updatedInv,
    store: {
      ...store,
      products: nextProducts,
      moves: nextMoves,
      purchases: purchases.map((x) => (x.id === updatedInv.id ? updatedInv : x)),
    },
  };
}

/** Browser-demo mirror of desktop.py pay_supplier_invoice() */
export function payPurchaseSupplierInStore(
  store: Store,
  payload: {
    purchaseId: number;
    amount: number;
    method: "cash" | "card";
    recordAsExpense?: boolean;
    fromDrawer?: boolean;
    shiftId?: number;
    note?: string;
    user: string;
    now?: Date;
  },
): { ok: true; store: Store; invoice: PurchaseInvoice } | { ok: false; error: string } {
  const purchases = Array.isArray(store.purchases) ? store.purchases : [];
  const target = purchases.find((x) => x.id === payload.purchaseId);
  if (!target) return { ok: false, error: "فاتورة المشتريات غير موجودة" };
  const rem = getPurchaseRemaining(target);
  const amt = Number(payload.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    return { ok: false, error: "أدخل مبلغ سداد صحيحاً أكبر من صفر" };
  }
  if (Math.round(amt * 100) > Math.round(rem * 100)) {
    return { ok: false, error: `المبلغ يتجاوز المتبقي للمورد (${rem.toFixed(2)} د.ل)` };
  }
  const now = payload.now ?? new Date();
  const nowIso = now.toISOString();
  const nextPaid = round2((target.paid ?? 0) + amt);
  const openShiftId =
    typeof payload.shiftId === "number"
      ? payload.shiftId
      : (store.shifts ?? []).find((s) => s.status === "open")?.id;
  const cashFromDrawer = Boolean(payload.fromDrawer && payload.method === "cash");
  if (cashFromDrawer && openShiftId == null) return {ok:false, error:"افتح وردية لاستخدام الدرج"};
  const updated: PurchaseInvoice = {
    ...target,
    paid: nextPaid,
    cashPaid: round2((target.cashPaid ?? 0) + (payload.method === "cash" ? amt : 0)),
    cardPaid: round2((target.cardPaid ?? 0) + (payload.method === "card" ? amt : 0)),
    paymentStatus: getPurchaseStatus(target.total, nextPaid),
    payments: [
      ...(target.payments ?? []),
      {
        date: nowIso,
        user: payload.user,
        amount: round2(amt),
        method: payload.method,
        note:
          payload.note?.trim() ||
          (cashFromDrawer ? "سداد للمورد من درج الكاشير" : "سداد للمورد"),
        ...(cashFromDrawer ? { fromDrawer: true, ...(openShiftId != null ? { shiftId: openShiftId } : {}) } : {}),
      },
    ],
  };
  // Wholesale supplier payments affect cash/liquidity only, never operating profit.
  const nextExpenses: Expense[] = store.expenses ?? [];
  return {
    ok: true,
    invoice: updated,
    store: {
      ...store,
      purchases: purchases.map((x) => (x.id === updated.id ? updated : x)),
      expenses: nextExpenses,
    },
  };
}
