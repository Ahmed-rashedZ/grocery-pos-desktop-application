import type { DebtPayment, Expense, PurchaseInvoice, Sale, Shift, ShiftEditLog, ShiftType, Store } from "../data";
import { round2 } from "./inventory";
import { getSalePaymentSplit } from "./sales";
import { isWholesalePurchaseExpense, localDayISO, monthStartISO, todayISO } from "./expenses";

export const SHIFT_TYPE_LABELS: Record<ShiftType, string> = {
  morning: "صباحية",
  evening: "مسائية",
  daily: "يومية",
};

export function isShiftFromPreviousDay(
  shift: Pick<Shift, "status" | "openedAt"> | null | undefined,
  now = new Date(),
): boolean {
  if (!shift || shift.status !== "open") return false;
  const openDay = localDayISO(shift.openedAt);
  const currentDay = todayISO(now);
  return Boolean(openDay && openDay < currentDay);
}

export type ShiftMetrics = {
  salesCount: number;
  cashSales: number; // net cash sales (already after cash returns)
  grossCashSales: number;
  cardSales: number;
  splitCount: number;
  splitCashSales: number;
  splitCardSales: number;
  cashRefunds: number;
  cashExpenses: number;
  cashPurchases: number;
  debtCashCollected: number;
  debtCardCollected: number;
  expectedCash: number;
};

export type CashierVarianceSummary = {
  cashier: string;
  dailyVariance: number;
  dailyShiftsCount: number;
  monthlyVariance: number;
  monthlyShiftsCount: number;
  filteredVariance: number;
  filteredShortage: number;
  filteredSurplus: number;
  filteredShiftsCount: number;
};

export function getShiftCashierLabel(shift: Pick<Shift, "user" | "cashierName">): string {
  const name = (shift.cashierName ?? "").trim();
  return name || shift.user;
}

export function getAnyOpenShift(shifts: Shift[] | undefined): Shift | null {
  if (!Array.isArray(shifts)) return null;
  return shifts.find((s) => s.status === "open") ?? null;
}

export function getOpenShift(
  shifts: Shift[] | undefined,
  user: string,
  cashierName?: string,
  actorId?: number,
): Shift | null {
  if (!Array.isArray(shifts)) return null;
  const targetName = (cashierName ?? "").trim();
  return (
    shifts.find((s) => {
      if (s.status !== "open" || s.user !== user) return false;
      if (user === "أدمن") return true;
      if (s.cashierId != null) return s.cashierId === actorId;
      if (!targetName) return false;
      const shName = (s.cashierName ?? "").trim() || s.user;
      return shName === targetName;
    }) ?? null
  );
}

export function formatOpenShiftBlockMessage(shift: Shift): string {
  const label = getShiftCashierLabel(shift);
  const typeTxt = shift.shiftType ? ` (${SHIFT_TYPE_LABELS[shift.shiftType]})` : "";
  return `لا يمكن فتح وردية جديدة حالياً: توجد وردية مفتوحة رقم #${shift.id}${typeTxt} باسم "${label}". يرجى إغلاقها أولاً أو التواصل مع الأدمن.`;
}

export function getShiftById(
  shifts: Shift[] | undefined,
  id?: number,
): Shift | null {
  if (!id || !Array.isArray(shifts)) return null;
  return shifts.find((s) => s.id === id) ?? null;
}

export function nextShiftId(shifts: Shift[] | undefined): number {
  if (!Array.isArray(shifts) || !shifts.length) return 1;
  return shifts.reduce((m, s) => Math.max(m, s.id), 0) + 1;
}

function isSaleInShift(sale: Sale, shift: Shift): boolean {
  if (typeof sale.shiftId === "number") {
    return sale.shiftId === shift.id;
  }
  // Legacy sales without shiftId fall back to matching user + time window
  if (sale.user !== shift.user) return false;
  const ts = Date.parse(sale.date);
  const start = Date.parse(shift.openedAt);
  const end = shift.closedAt ? Date.parse(shift.closedAt) : Date.now() + 60000;
  if (!Number.isFinite(ts) || !Number.isFinite(start)) return false;
  return ts >= start && ts <= end;
}

function isExpenseInShift(expense: Expense, shift: Shift): boolean {
  if (typeof expense.shiftId === "number") {
    return expense.shiftId === shift.id;
  }
  if (expense.shiftId === null || !expense.createdAt) return false;
  const ts = Date.parse(expense.createdAt);
  const start = Date.parse(shift.openedAt);
  const end = shift.closedAt ? Date.parse(shift.closedAt) : Date.now() + 60000;
  if (!Number.isFinite(ts) || !Number.isFinite(start)) return false;
  return ts >= start && ts <= end;
}

/**
 * Calculates live or closing drawer metrics for a shift.
 * Use original tender for posted invoices and debit each refund to its executing shift.
 */
export function calcShiftMetrics(
  shift: Shift,
  sales: Sale[],
  expenses: Expense[],
  debtPayments: DebtPayment[] = [],
  purchases: PurchaseInvoice[] = [],
): ShiftMetrics {
  let salesCount = 0;
  let cashSales = 0;
  let cardSales = 0;
  let splitCount = 0;
  let splitCashSales = 0;
  let splitCardSales = 0;
  let cashRefunds = 0;

  for (const raw of sales) {
    if (!isSaleInShift(raw, shift)) continue;
    const s = raw.posted ? {...raw, ...raw.posted, voided:false} : raw;
    if (Array.isArray(s.returns)) {
      for (const r of s.returns) {
        if (!r.kind && Number.isFinite(r.refundCash) && r.refundCash > 0) {
          cashRefunds += r.refundCash;
        }
      }
    }
    if (s.voided) continue;
    salesCount += 1;
    const split = getSalePaymentSplit(s);
    cashSales += split.cash;
    cardSales += split.card;
    if (s.method === "مقسم") {
      splitCount += 1;
      splitCashSales += split.cash;
      splitCardSales += split.card;
    }
  }

  for (const refund of shift.refunds ?? []) {
    cashRefunds += refund.refundCash;
    cashSales -= refund.refundCash;
    cardSales -= refund.refundCard;
  }
  let cashExpenses = 0;
  for (const e of expenses) {
    if (isWholesalePurchaseExpense(e)) continue;
    if (!isExpenseInShift(e, shift)) continue;
    if ((e.paymentMethod ?? "cash") !== "cash") continue;
    if (Number.isFinite(e.amount) && e.amount > 0) {
      cashExpenses += e.amount;
    }
  }

  let cashPurchases = 0;
  const shiftStartMs = Date.parse(shift.openedAt);
  const shiftEndMs = shift.closedAt ? Date.parse(shift.closedAt) : Date.now() + 60000;
  for (const inv of purchases) {
    for (const p of inv.payments ?? []) {
      if (!p.fromDrawer || p.method !== "cash") continue;
      if (!Number.isFinite(p.amount) || p.amount <= 0) continue;
      const pMs = Date.parse(p.date);
      const match =
        typeof p.shiftId === "number"
          ? p.shiftId === shift.id
          : Number.isFinite(pMs) && pMs >= shiftStartMs && pMs <= shiftEndMs;
      if (match) cashPurchases += p.amount;
    }
  }

  let debtCashCollected = 0;
  let debtCardCollected = 0;
  for (const dp of debtPayments) {
    const match =
      typeof dp.shiftId === "number"
        ? dp.shiftId === shift.id
        : dp.user === shift.user &&
          Date.parse(dp.date) >= Date.parse(shift.openedAt) &&
          Date.parse(dp.date) <=
            (shift.closedAt ? Date.parse(shift.closedAt) : Date.now() + 60000);
    if (!match || !Number.isFinite(dp.amount) || dp.amount <= 0) continue;
    if (dp.method === "cash") debtCashCollected += dp.amount;
    else debtCardCollected += dp.amount;
  }

  cashSales = round2(cashSales);
  cardSales = round2(cardSales);
  splitCashSales = round2(splitCashSales);
  splitCardSales = round2(splitCardSales);
  cashRefunds = round2(cashRefunds);
  cashExpenses = round2(cashExpenses);
  cashPurchases = round2(cashPurchases);
  debtCashCollected = round2(debtCashCollected);
  debtCardCollected = round2(debtCardCollected);
  const grossCashSales = round2(cashSales + cashRefunds);
  const expectedCash = round2(
    (Number.isFinite(shift.openingCash) ? shift.openingCash : 0) +
      cashSales +
      debtCashCollected -
      cashExpenses -
      cashPurchases,
  );

  return {
    salesCount,
    cashSales,
    grossCashSales,
    cardSales,
    splitCount,
    splitCashSales,
    splitCardSales,
    cashRefunds,
    cashExpenses,
    cashPurchases,
    debtCashCollected,
    debtCardCollected,
    expectedCash,
  };
}

export function calcVariance(actualCash: number, expectedCash: number): number {
  return round2(actualCash - expectedCash);
}

export function canEditClosedShift(isAdmin: boolean, reason: string): boolean {
  return isAdmin && reason.trim().length >= 3;
}

export function filterShifts(
  shifts: Shift[] | undefined,
  opts: { cashier?: string; from?: string; to?: string },
): Shift[] {
  const list = Array.isArray(shifts) ? shifts : [];
  const term = (opts.cashier ?? "").trim();
  return list.filter((s) => {
    const label = getShiftCashierLabel(s);
    if (term && term !== "الكل" && !label.includes(term) && !s.user.includes(term)) {
      return false;
    }
    const day = localDayISO(s.closedAt || s.openedAt);
    if (opts.from && day < opts.from) return false;
    if (opts.to && day > opts.to) return false;
    return true;
  });
}

/**
 * Summarizes cumulative shortage/surplus variance per cashier at daily, monthly,
 * and currently filtered ranges.
 */
export function summarizeCashierVariances(
  shifts: Shift[] | undefined,
  opts?: { cashier?: string; from?: string; to?: string; now?: Date },
): CashierVarianceSummary[] {
  const now = opts?.now ?? new Date();
  const today = todayISO(now);
  const monthStart = monthStartISO(now);
  const closed = (Array.isArray(shifts) ? shifts : []).filter(
    (s) => s.status === "closed",
  );
  const filtered = filterShifts(closed, {
    cashier: opts?.cashier,
    from: opts?.from,
    to: opts?.to,
  });

  const map = new Map<string, CashierVarianceSummary>();
  const ensure = (name: string) => {
    let row = map.get(name);
    if (!row) {
      row = {
        cashier: name,
        dailyVariance: 0,
        dailyShiftsCount: 0,
        monthlyVariance: 0,
        monthlyShiftsCount: 0,
        filteredVariance: 0,
        filteredShortage: 0,
        filteredSurplus: 0,
        filteredShiftsCount: 0,
      };
      map.set(name, row);
    }
    return row;
  };

  for (const s of closed) {
    const label = getShiftCashierLabel(s);
    if (
      opts?.cashier &&
      opts.cashier.trim() &&
      opts.cashier !== "الكل" &&
      !label.includes(opts.cashier.trim()) &&
      !s.user.includes(opts.cashier.trim())
    ) {
      continue;
    }
    const v = round2(s.variance ?? (s.actualCash ?? 0) - (s.expectedCash ?? 0));
    const day = localDayISO(s.closedAt || s.openedAt);
    if (day === today) {
      const row = ensure(label);
      row.dailyVariance = round2(row.dailyVariance + v);
      row.dailyShiftsCount += 1;
    }
    if (day >= monthStart && day <= today) {
      const row = ensure(label);
      row.monthlyVariance = round2(row.monthlyVariance + v);
      row.monthlyShiftsCount += 1;
    }
  }

  for (const s of filtered) {
    const label = getShiftCashierLabel(s);
    const v = round2(s.variance ?? (s.actualCash ?? 0) - (s.expectedCash ?? 0));
    const row = ensure(label);
    row.filteredVariance = round2(row.filteredVariance + v);
    row.filteredShiftsCount += 1;
    if (v < 0) row.filteredShortage = round2(row.filteredShortage + v);
    else if (v > 0) row.filteredSurplus = round2(row.filteredSurplus + v);
  }

  return Array.from(map.values()).sort((a, b) =>
    a.cashier.localeCompare(b.cashier, "ar"),
  );
}

/** Browser-demo mirror of desktop.py open_shift() */
export function openShiftInStore(
  store: Store,
  payload: {
    user: string;
    cashierName?: string;
    shiftType?: ShiftType;
    openingCash: number;
    now?: Date;
  },
): { ok: true; store: Store; shift: Shift } | { ok: false; error: string; openShift?: Shift } {
  const shifts = Array.isArray(store.shifts) ? store.shifts : [];
  const existingOpen = getAnyOpenShift(shifts);
  if (existingOpen) {
    return {
      ok: false,
      error: formatOpenShiftBlockMessage(existingOpen),
      openShift: existingOpen,
    };
  }
  if (!Number.isFinite(payload.openingCash) || payload.openingCash < 0) {
    return { ok: false, error: "أدخل رصيداً افتتاحياً صحيحاً (0 أو أكثر)" };
  }
  const shift: Shift = {
    id: nextShiftId(shifts),
    user: payload.user,
    cashierName: (payload.cashierName ?? "").trim() || payload.user,
    shiftType: payload.shiftType ?? "daily",
    openedAt: (payload.now ?? new Date()).toISOString(),
    openingCash: round2(payload.openingCash),
    status: "open",
  };
  return {
    ok: true,
    shift,
    store: {
      ...store,
      shifts: [shift, ...shifts],
    },
  };
}

/** Browser-demo mirror of desktop.py add_shift_expense() */
export function addShiftExpenseInStore(
  store: Store,
  payload: {
    shiftId: number;
    user: string;
    title: string;
    amount: number;
    category?: string;
    note?: string;
    now?: Date;
  },
): { ok: true; store: Store; expense: Expense } | { ok: false; error: string } {
  const shifts = Array.isArray(store.shifts) ? store.shifts : [];
  const shift = getShiftById(shifts, payload.shiftId);
  if (!shift || shift.status !== "open") {
    return { ok: false, error: "الوردية غير مفتوحة" };
  }
  if (!payload.title.trim()) {
    return { ok: false, error: "أدخل بيان المصروف" };
  }
  if (!Number.isFinite(payload.amount) || payload.amount <= 0) {
    return { ok: false, error: "أدخل مبلغاً صحيحاً أكبر من صفر" };
  }
  const now = payload.now ?? new Date();
  const expense: Expense = {
    id: Date.now(),
    title: payload.title.trim(),
    amount: round2(payload.amount),
    category: payload.category?.trim() || "مشتريات تشغيلية",
    date: todayISO(now),
    note: payload.note?.trim() || undefined,
    user: payload.user,
    createdAt: now.toISOString(),
    shiftId: shift.id,
    paymentMethod: "cash",
  };
  return {
    ok: true,
    expense,
    store: {
      ...store,
      expenses: [expense, ...(store.expenses ?? [])],
    },
  };
}

/** Browser-demo mirror of desktop.py close_shift() */
export function closeShiftInStore(
  store: Store,
  payload: {
    shiftId: number;
    actualCash: number;
    note?: string;
    user?: string;
    cashierName?: string;
    isAdmin?: boolean;
    now?: Date;
  },
): { ok: true; store: Store; shift: Shift } | { ok: false; error: string } {
  const shifts = Array.isArray(store.shifts) ? store.shifts : [];
  const target = getShiftById(shifts, payload.shiftId);
  if (!target) return { ok: false, error: "الوردية غير موجودة" };
  if (target.status === "closed") {
    return { ok: false, error: "الوردية مغلقة بالفعل" };
  }
  const actorLabel = (payload.cashierName ?? payload.user ?? "").trim();
  const targetLabel = getShiftCashierLabel(target);
  const isOtherOwner =
    Boolean(payload.user) &&
    (target.user !== payload.user ||
      (target.user !== "أدمن" &&
        Boolean(actorLabel) &&
        targetLabel !== actorLabel));
  if (isOtherOwner && !payload.isAdmin) {
    return {
      ok: false,
      error: `لا يمكنك إغلاق وردية الكاشير "${targetLabel}" (#${target.id}). يرجى التواصل مع الأدمن.`,
    };
  }
  if (!Number.isFinite(payload.actualCash) || payload.actualCash < 0) {
    return { ok: false, error: "أدخل النقد الفعلي المعدود (0 أو أكثر)" };
  }
  const now = payload.now ?? new Date();
  const closedAt = now.toISOString();
  const tempShift: Shift = { ...target, closedAt };
  const m = calcShiftMetrics(
    tempShift,
    store.sales,
    store.expenses ?? [],
    store.debtPayments ?? [],
    store.purchases ?? [],
  );
  const actualCash = round2(payload.actualCash);
  const variance = calcVariance(actualCash, m.expectedCash);
  const forceClosed = Boolean(payload.isAdmin && isOtherOwner);
  const cleanNote = payload.note?.trim() || "";
  const forceReason = forceClosed
    ? cleanNote || "تصكير إجباري بواسطة الأدمن"
    : "";
  const closedShift: Shift = {
    ...target,
    status: "closed",
    closedAt,
    expectedCash: m.expectedCash,
    actualCash,
    variance,
    cashSales: m.cashSales,
    cardSales: m.cardSales,
    splitCashSales: m.splitCashSales,
    splitCardSales: m.splitCardSales,
    cashRefunds: m.cashRefunds,
    cashExpenses: m.cashExpenses,
    cashPurchases: m.cashPurchases,
    debtCashCollected: m.debtCashCollected,
    debtCardCollected: m.debtCardCollected,
    salesCount: m.salesCount,
    ...(cleanNote ? { note: cleanNote } : {}),
    ...(actorLabel ? { closedBy: actorLabel } : {}),
    ...(forceClosed ? { forceClosed: true, forceCloseReason: forceReason } : {}),
  };
  const nextAudit = forceClosed
    ? [
        {
          date: closedAt,
          user: actorLabel || "أدمن",
          action: "shift_force_closed" as const,
          details: `تصكير إجباري للوردية #${target.id} (الكاشير: ${targetLabel}) • المتوقع: ${m.expectedCash.toFixed(2)} • الفعلي: ${actualCash.toFixed(2)} • السبب: ${forceReason}`,
        },
        ...(store.authAuditLog ?? []),
      ].slice(0, 200)
    : store.authAuditLog;
  return {
    ok: true,
    shift: closedShift,
    store: {
      ...store,
      shifts: shifts.map((s) => (s.id === closedShift.id ? closedShift : s)),
      ...(nextAudit ? { authAuditLog: nextAudit } : {}),
    },
  };
}

/** Browser-demo mirror of desktop.py edit_closed_shift() — Admin only with mandatory reason */
export function editClosedShiftInStore(
  store: Store,
  payload: {
    shiftId: number;
    actualCash: number;
    note?: string;
    reason: string;
    user: string;
    isAdmin: boolean;
    now?: Date;
  },
): { ok: true; store: Store; shift: Shift } | { ok: false; error: string } {
  if (!payload.isAdmin) {
    return { ok: false, error: "تعديل وردية مغلقة متاح للأدمن فقط" };
  }
  const cleanReason = payload.reason.trim();
  if (cleanReason.length < 3) {
    return { ok: false, error: "يجب إدخال سبب واضح للتعديل (3 أحرف على الأقل)" };
  }
  if (!Number.isFinite(payload.actualCash) || payload.actualCash < 0) {
    return { ok: false, error: "أدخل مبلغاً صحيحاً للنقد الفعلي المعدود" };
  }
  const shifts = Array.isArray(store.shifts) ? store.shifts : [];
  const target = getShiftById(shifts, payload.shiftId);
  if (!target) return { ok: false, error: "الوردية غير موجودة" };
  if (target.status !== "closed") {
    return { ok: false, error: "هذه الوردية لا تزال مفتوحة" };
  }
  const expected = target.expectedCash ?? 0;
  const prevActual = target.actualCash ?? 0;
  const prevVar = target.variance ?? round2(prevActual - expected);
  const newActual = round2(payload.actualCash);
  const newVar = calcVariance(newActual, expected);
  const logEntry: ShiftEditLog = {
    date: (payload.now ?? new Date()).toISOString(),
    user: payload.user,
    reason: cleanReason,
    previousActualCash: prevActual,
    newActualCash: newActual,
    previousVariance: prevVar,
    newVariance: newVar,
  };
  const updated: Shift = {
    ...target,
    actualCash: newActual,
    variance: newVar,
    note: payload.note?.trim() || target.note,
    editLog: [...(target.editLog ?? []), logEntry],
  };
  return {
    ok: true,
    shift: updated,
    store: {
      ...store,
      shifts: shifts.map((s) => (s.id === updated.id ? updated : s)),
    },
  };
}
