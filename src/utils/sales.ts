import type { DebtPayment, Product, Sale, Store } from "../data";
import { round2 } from "./inventory";
import { itemCents, isWeighted, milliToQty, qtyToMilli, roundQty } from "./weight";

export const RETURN_WINDOW_MS = 24 * 60 * 60 * 1000;

export type PaymentSplit = {
  cash: number;
  card: number;
};

export type ReturnableMatch = {
  sale: Sale;
  qtyInSale: number;
  unitPrice: number;
  hoursAgo: number;
};

export type ReturnRequest = {
  saleId: number;
  productId: number;
  qty: number;
  user: string;
  reason?: string;
  now?: Date;
};

export type ReturnResult = {
  ok: true;
  store: Store;
  updatedSale: Sale;
  refund: number;
  refundCash: number;
  refundCard: number;
  newStock: number;
};

export type ReturnFailure = {
  ok: false;
  error: string;
};

/** Extracts cash and card portions of a sale accurately, supporting legacy sales. */
export function getSalePaymentSplit(
  sale: Pick<Sale, "method" | "total" | "cashPaid" | "cardPaid" | "voided">,
): PaymentSplit {
  if (sale.voided || sale.method === "آجل") return { cash: 0, card: 0 };
  if (
    typeof sale.cashPaid === "number" ||
    typeof sale.cardPaid === "number"
  ) {
    return {
      cash: round2(Math.max(0, sale.cashPaid ?? 0)),
      card: round2(Math.max(0, sale.cardPaid ?? 0)),
    };
  }
  if (sale.method === "بطاقة") {
    return { cash: 0, card: round2(Math.max(0, sale.total)) };
  }
  return { cash: round2(Math.max(0, sale.total)), card: 0 };
}

/** True if the sale timestamp is within the last 24 hours (allowing minor clock skew). */
export function isWithin24Hours(dateIso: string, now = new Date()): boolean {
  const ts = Date.parse(dateIso);
  if (!Number.isFinite(ts)) return false;
  const diff = now.getTime() - ts;
  return diff >= -5 * 60 * 1000 && diff <= RETURN_WINDOW_MS;
}

/** Returns non-voided sales from the last 24 hours that contain the given productId. */
export function findReturnableSales(
  sales: Sale[],
  productId: number,
  now = new Date(),
): ReturnableMatch[] {
  const matches: ReturnableMatch[] = [];
  for (const sale of sales) {
    if (sale.voided || !isWithin24Hours(sale.date, now)) continue;
    const line = sale.items.find((it) => it.id === productId);
    if (!line || line.qty <= 0) continue;
    const hoursAgo = Math.max(0, (now.getTime() - Date.parse(sale.date)) / 3600000);
    matches.push({
      sale,
      qtyInSale: line.qty,
      unitPrice: line.price,
      hoursAgo,
    });
  }
  return matches;
}

/** Lists unique product IDs sold within the last 24 hours (for quick selection). */
export function getRecentSoldProductIds(
  sales: Sale[],
  now = new Date(),
): number[] {
  const seen = new Set<number>();
  for (const sale of sales) {
    if (sale.voided || !isWithin24Hours(sale.date, now)) continue;
    for (const item of sale.items) {
      if (item.qty > 0) seen.add(item.id);
    }
  }
  return Array.from(seen);
}

export function refundTender(sale: Sale, newTotal: number, payments: DebtPayment[] = []) {
  const cents = (v: number) => Math.round(v * 100);
  const credit = sale.method === "آجل";
  const split = getSalePaymentSplit(sale);
  let due = Math.max(0, cents(credit ? sale.creditPaid ?? 0 : sale.total) - cents(newTotal));
  let cash = credit ? 0 : Math.min(cents(split.cash), due);
  let card = credit ? 0 : Math.min(cents(split.card), due - cash);
  const refunded = new Map<number, number>();
  if (credit) {
    for (const payment of [...payments].sort((a,b) => b.id - a.id)) {
      if (!due) break;
      const allocation = payment.allocations.find(a => a.saleId === sale.id);
      if (!allocation) continue;
      const take = Math.min(due, cents(allocation.amount));
      if (!take) continue;
      if (payment.method === "cash") cash += take;
      else card += take;
      refunded.set(payment.id, take / 100);
      due -= take;
    }
  }
  return {cash: cash / 100, card: card / 100, refunded};
}

export function postRefund(store: Store, sale: Sale, remaining: Sale["items"], newTotal: number,
  date: string, user: string, kind: "return" | "void") {
  const split = getSalePaymentSplit(sale);
  const cost = (items: Sale["items"]) => Math.floor(items.reduce((sum,i) =>
    sum + Math.round(i.cost * 1e6) * qtyToMilli(i.qty), 0) / 1000);
  const posted = sale.posted ?? { total:sale.total, method:sale.method, cashPaid:split.cash,
    cardPaid:split.card, costMicros:cost(sale.items), returnedTotal:sale.returnedTotal ?? 0 };
  const {cash,card,refunded} = refundTender(sale, newTotal, store.debtPayments);
  const shiftId = store.shifts?.find(s => s.status === "open")?.id ?? null;
  const entry = {date, user, kind, shiftId, saleId:sale.id, refund:round2(sale.total - newTotal),
    refundCash:cash, refundCard:card, costMicros:cost(sale.items) - cost(remaining)};
  const shifts = store.shifts?.map(sh => sh.id === shiftId ? {...sh, refunds:[...(sh.refunds ?? []),entry]} : sh);
  const debtPayments = store.debtPayments?.map(p => {
    const amount = refunded.get(p.id);
    if (!amount) return p;
    return {...p, refunds:[...(p.refunds ?? []),{...entry, amount}],
      allocations:p.allocations.map(a => a.saleId === sale.id ? {...a, amount:round2(a.amount - amount)} : a)};
  });
  return {posted, entry, shifts, debtPayments};
}

/** Computes refund allocation (cash-first) for preview and execution. */
export function computeRefundBreakdown(
  sale: Sale,
  productId: number,
  returnQty: number,
  payments: DebtPayment[] = [],
) {
  const line = sale.items.find((it) => it.id === productId);
  const lineMilli = line ? qtyToMilli(line.qty) : 0;
  const retMilli = qtyToMilli(returnQty);
  if (!line || retMilli <= 0 || retMilli > lineMilli) {
    return null;
  }
  const toCents = (v: number) => Math.round(v * 100);
  const oldSub = sale.items.reduce(
    (s, it) => s + itemCents(it),
    0,
  );
  const remMilli = Math.max(0, lineMilli - retMilli);
  const newSub = sale.items.reduce(
    (s, it) =>
      s +
      (it.id === productId
        ? itemCents(it, milliToQty(remMilli))
        : itemCents(it)),
    0,
  );
  const oldDisc = toCents(sale.discount || 0);
  const newDisc = Math.min(oldDisc, newSub);
  const oldTotal = toCents(sale.total);
  const newTotal = newSub - newDisc;
  const refundCents = Math.max(0, oldTotal - newTotal);

  const split = getSalePaymentSplit(sale);
  const isCredit = sale.method === "آجل";
  const oldCash = isCredit ? 0 : toCents(split.cash);
  const oldCard = isCredit ? 0 : toCents(split.card);
  const tender = refundTender(sale, newTotal / 100, payments);
  const refundCashCents = toCents(tender.cash);
  const refundCardCents = toCents(tender.card);
  const newCash = Math.max(0, oldCash - refundCashCents);
  const newCard = Math.max(0, oldCard - refundCardCents);

  return {
    newSubtotal: newSub / 100,
    newDiscount: newDisc / 100,
    newTotal: newTotal / 100,
    refund: refundCents / 100,
    refundCash: refundCashCents / 100,
    refundCard: refundCardCents / 100,
    newCashPaid: newCash / 100,
    newCardPaid: newCard / 100,
    oldSub: oldSub / 100,
  };
}

/** Pure mirror of desktop.py StoreAPI.return_item() for browser demo mode. */
export function applyReturnToStore(
  store: Store,
  req: ReturnRequest,
): ReturnResult | ReturnFailure {
  const now = req.now ?? new Date();
  const sale = store.sales.find((s) => s.id === req.saleId);
  if (!sale) return { ok: false, error: "الفاتورة غير موجودة" };
  if (sale.voided) return { ok: false, error: "الفاتورة ملغاة بالفعل" };
  if (!isWithin24Hours(sale.date, now)) {
    return { ok: false, error: "انتهت مدة الترجيع (24 ساعة)" };
  }
  const line = sale.items.find((it) => it.id === req.productId);
  if (!line) return { ok: false, error: "الصنف غير موجود في الفاتورة" };
  const weighted = isWeighted(line);
  const qty = weighted ? roundQty(req.qty) : Math.floor(req.qty);
  const qtyMilli = qtyToMilli(qty);
  const lineMilli = qtyToMilli(line.qty);
  if (qtyMilli <= 0 || qtyMilli > lineMilli) {
    return { ok: false, error: "كمية الترجيع غير صالحة" };
  }

  const calc = computeRefundBreakdown(sale, req.productId, qty, store.debtPayments);
  if (!calc) return { ok: false, error: "تعذّر حساب مبلغ الترجيع" };

  const newItems = sale.items
    .map((it) => {
      if (it.id !== req.productId) return it;
      const rem = milliToQty(qtyToMilli(it.qty) - qtyMilli);
      return { ...it, qty: rem };
    })
    .filter((it) => qtyToMilli(it.qty) > 0);

  const isNowVoided = newItems.length === 0;
  let newMethod = sale.method;
  const isCredit = sale.method === "آجل";
  if (!isNowVoided && !isCredit) {
    if (calc.newCashPaid > 0 && calc.newCardPaid > 0) newMethod = "مقسم";
    else if (calc.newCardPaid > 0) newMethod = "بطاقة";
    else newMethod = "نقدي";
  }

  const movement = postRefund(store, sale, newItems, calc.newTotal, now.toISOString(), req.user, "return");
  const returnEntry = {
    kind: "return" as const,
    shiftId: movement.entry.shiftId,
    costMicros: movement.entry.costMicros,
    date: now.toISOString(),
    user: req.user,
    productId: req.productId,
    name: line.name,
    qty,
    refund: calc.refund,
    refundCash: calc.refundCash,
    refundCard: calc.refundCard,
    reason: req.reason?.trim() || "ترجيع زبون",
  };

  const nextCreditPaid = isCredit
    ? Math.min(round2(sale.creditPaid ?? 0), calc.newTotal)
    : undefined;
  const updatedSale: Sale = {
    ...sale,
    posted: movement.posted,
    items: newItems,
    discount: calc.newDiscount,
    total: calc.newTotal,
    paid: isCredit ? (nextCreditPaid ?? 0) : calc.newTotal,
    method: newMethod,
    cashPaid: isCredit ? 0 : calc.newCashPaid,
    cardPaid: isCredit ? 0 : calc.newCardPaid,
    cashReceived: isNowVoided || isCredit ? 0 : calc.newCashPaid,
    returnedTotal: round2((sale.returnedTotal || 0) + calc.refund),
    returns: [...(sale.returns || []), returnEntry],
    ...(isCredit ? { creditPaid: nextCreditPaid } : {}),
    ...(isNowVoided ? { voided: true, fullyReturned:true } : {}),
  };

  const damaged = returnEntry.reason === "تالف";
  let oldStock = 0;
  let newStock = 0;
  let prodName = line.name;
  const nextProducts: Product[] = store.products.map((p) => {
    if (p.id !== req.productId) return p;
    oldStock = p.stock;
    newStock = damaged ? oldStock : milliToQty(qtyToMilli(p.stock) + qtyMilli);
    prodName = p.name;
    return { ...p, stock: newStock };
  });

  const invTag = "#" + String(sale.id).padStart(5, "0");
  const nextMoves = [
    {
      date: now.toISOString(),
      name: prodName,
      from: oldStock,
      to: newStock,
      reason: `ترجيع فاتورة ${invTag} (${returnEntry.reason})`,
    },
    ...store.moves,
  ];

  const nextSales = store.sales.map((s) =>
    s.id === sale.id ? updatedSale : s,
  );

  return {
    ok: true,
    store: {
      ...store,
      shifts: movement.shifts,
      debtPayments: movement.debtPayments,
      products: nextProducts,
      sales: nextSales,
      moves: nextMoves,
      ...(damaged ? { waste: [{
        ...returnEntry, saleId: sale.id, unit: line.unit,
        shiftId: store.shifts?.find(s => s.status === "open")?.id ?? null,
        loss: round2(line.cost * qty),
      }, ...(store.waste ?? [])] } : {}),
    },
    updatedSale,
    refund: calc.refund,
    refundCash: calc.refundCash,
    refundCard: calc.refundCard,
    newStock,
  };
}

/** Validates split payment inputs and returns normalized payment fields. */
export function validateSplitPayment(
  total: number,
  cardInput: string,
  cashInput: string,
) {
  const totalCents = Math.round(total * 100);
  const cardVal = cardInput.trim() === "" ? 0 : Number(cardInput);
  const cashVal = cashInput.trim() === "" ? 0 : Number(cashInput);
  if (
    !Number.isFinite(cardVal) ||
    !Number.isFinite(cashVal) ||
    cardVal < 0 ||
    cashVal < 0
  ) {
    return { valid: false as const, error: "أدخل مبالغ صحيحة (0 أو أكثر)" };
  }
  const cardCents = Math.round(cardVal * 100);
  const cashCents = Math.round(cashVal * 100);
  if (cardCents > totalCents) {
    return {
      valid: false as const,
      error: "مبلغ البطاقة لا يمكن أن يتجاوز الإجمالي",
    };
  }
  const sumCents = cardCents + cashCents;
  const remainingCents = Math.max(0, totalCents - sumCents);
  const changeCents = Math.max(0, sumCents - totalCents);
  if (remainingCents > 0) {
    return {
      valid: false as const,
      error: `المبلغ غير مكتمل (المتبقي ${(remainingCents / 100).toFixed(2)} د.ل)`,
      remaining: remainingCents / 100,
      change: 0,
    };
  }
  const cashAppliedCents = totalCents - cardCents;
  return {
    valid: true as const,
    cardPaid: cardCents / 100,
    cashPaid: cashAppliedCents / 100,
    cashReceived: cashCents / 100,
    paid: (cardCents + cashCents) / 100,
    remaining: 0,
    change: changeCents / 100,
  };
}

export function formatPaymentLabel(sale: Sale): string {
  if (sale.method === "آجل") {
    return sale.customerName ? `آجل (${sale.customerName})` : "آجل / دين";
  }
  if (sale.method !== "مقسم") return sale.method;
  const split = getSalePaymentSplit(sale);
  return `مقسم (كاش ${split.cash.toFixed(2)} • بطاقة ${split.card.toFixed(2)})`;
}
