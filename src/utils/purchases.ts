import type { Expense, PurchaseInvoice, PurchaseItem, Store } from "../data";
import { round2 } from "./inventory";
import { localDayISO, todayISO } from "./expenses";
import { isWeighted, milliToQty, qtyToMilli, roundQty } from "./weight";

export function getPurchaseRemaining(inv: Pick<PurchaseInvoice, "total" | "paid">): number {
  return Math.max(0, round2(inv.total - (inv.paid ?? 0)));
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
  return { total, totalQty };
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
  const totalPaid = round2(filtered.reduce((s, x) => s + (x.paid ?? 0), 0));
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

/** Browser-demo mirror of desktop.py create_purchase_invoice() */
export function createPurchaseInStore(
  store: Store,
  payload: {
    invoiceNo: string;
    supplierName: string;
    supplierPhone?: string;
    date: string;
    items: PurchaseItem[];
    paidNow: number;
    paymentMethod: "cash" | "card";
    recordAsExpense: boolean;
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
  const paidNum = Number(payload.paidNow);
  if (!Number.isFinite(paidNum) || paidNum < 0) {
    return { ok: false, error: "المبلغ المدفوع لا يمكن أن يكون سالباً" };
  }
  if (Math.round(paidNum * 100) > Math.round(total * 100)) {
    return { ok: false, error: "المبلغ المدفوع لا يمكن أن يتجاوز إجمالي الفاتورة" };
  }
  const paid = round2(paidNum);
  const status = getPurchaseStatus(total, paid);
  const now = payload.now ?? new Date();
  const nowIso = now.toISOString();
  const purchases = Array.isArray(store.purchases) ? store.purchases : [];
  const newId = purchases.reduce((m, x) => Math.max(m, x.id), 0) + 1;
  const invNo = payload.invoiceNo.trim() || `PUR-${String(newId).padStart(4, "0")}`;

  const inv: PurchaseInvoice = {
    id: newId,
    invoiceNo: invNo,
    supplierName,
    ...(payload.supplierPhone?.trim() ? { supplierPhone: payload.supplierPhone.trim() } : {}),
    date: payload.date || todayISO(now),
    items: payload.items,
    total,
    paid,
    paymentStatus: status,
    paymentMethod: payload.paymentMethod,
    linkedExpense: payload.recordAsExpense && paid > 0,
    ...(payload.note?.trim() ? { note: payload.note.trim() } : {}),
    user: payload.user,
    createdAt: nowIso,
    payments:
      paid > 0
        ? [
            {
              date: nowIso,
              user: payload.user,
              amount: paid,
              method: payload.paymentMethod,
              note: "دفعة عند تسجيل فاتورة الشراء",
            },
          ]
        : [],
  };

  const nextMoves = [...store.moves];
  const nextProducts = store.products.map((p) => {
    const matchedLines = payload.items.filter((it) => it.productId === p.id);
    if (!matchedLines.length) return p;
    let stockMilli = qtyToMilli(p.stock);
    let nextCost = p.cost;
    let nextBoxCost = p.boxCost;
    for (const line of matchedLines) {
      const addUnits = isWeighted(p)
        ? roundQty(line.totalUnits)
        : Math.max(0, Math.round(line.totalUnits));
      stockMilli += qtyToMilli(addUnits);
      if (line.unitCost > 0) {
        nextCost = round2(line.unitCost);
        if (p.boxSize && p.boxSize > 1) {
          nextBoxCost = round2(line.unitCost * p.boxSize);
        }
      }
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
      ...p,
      stock: newStock,
      cost: nextCost,
      ...(nextBoxCost !== undefined ? { boxCost: nextBoxCost } : {}),
    };
  });

  let nextExpenses: Expense[] = store.expenses ?? [];
  if (payload.recordAsExpense && paid > 0) {
    nextExpenses = [
      {
        id: Date.now(),
        title: `شراء جملة: ${supplierName} (${invNo})`,
        amount: paid,
        category: "مشتريات جملة",
        date: inv.date,
        note: payload.note?.trim() || undefined,
        user: payload.user,
        createdAt: nowIso,
        paymentMethod: payload.paymentMethod,
        purchaseId: newId,
      },
      ...nextExpenses,
    ];
  }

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

/** Browser-demo mirror of desktop.py pay_supplier_invoice() */
export function payPurchaseSupplierInStore(
  store: Store,
  payload: {
    purchaseId: number;
    amount: number;
    method: "cash" | "card";
    recordAsExpense: boolean;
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
  const updated: PurchaseInvoice = {
    ...target,
    paid: nextPaid,
    paymentStatus: getPurchaseStatus(target.total, nextPaid),
    payments: [
      ...(target.payments ?? []),
      {
        date: nowIso,
        user: payload.user,
        amount: round2(amt),
        method: payload.method,
        note: payload.note?.trim() || "سداد للمورد",
      },
    ],
  };
  let nextExpenses: Expense[] = store.expenses ?? [];
  if (payload.recordAsExpense) {
    nextExpenses = [
      {
        id: Date.now(),
        title: `سداد مورد: ${target.supplierName} (${target.invoiceNo})`,
        amount: round2(amt),
        category: "مشتريات جملة",
        date: todayISO(now),
        note: payload.note?.trim() || undefined,
        user: payload.user,
        createdAt: nowIso,
        paymentMethod: payload.method,
        purchaseId: target.id,
      },
      ...nextExpenses,
    ];
  }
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
