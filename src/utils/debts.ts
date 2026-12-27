import type {
  Customer,
  DebtAuditEntry,
  DebtPayment,
  DebtPaymentEditLog,
  Sale,
  Shift,
  Store,
} from "../data";
import { round2 } from "./inventory";
import { calcShiftMetrics, calcVariance } from "./shifts";

export type CreditInvoiceStatus = "paid" | "partial" | "unpaid";

export type CustomerDebtSummary = {
  customer: Customer;
  invoicesCount: number;
  totalCredit: number;
  totalPaid: number;
  balance: number;
  invoices: {
    sale: Sale;
    paid: number;
    remaining: number;
    status: CreditInvoiceStatus;
  }[];
  payments: DebtPayment[];
};

export function getCreditInvoiceStatus(sale: Sale): {
  paid: number;
  remaining: number;
  status: CreditInvoiceStatus;
} {
  const total = Math.max(0, round2(sale.total));
  const paid = Math.min(total, Math.max(0, round2(sale.creditPaid ?? 0)));
  const remaining = Math.max(0, round2(total - paid));
  const status: CreditInvoiceStatus =
    remaining <= 0.004 ? "paid" : paid > 0.004 ? "partial" : "unpaid";
  return { paid, remaining, status };
}

export function nextCustomerId(customers: Customer[] | undefined): number {
  if (!Array.isArray(customers) || !customers.length) return 1;
  return customers.reduce((m, c) => Math.max(m, c.id), 0) + 1;
}

export function getCustomerDebtSummaries(
  customers: Customer[] | undefined,
  sales: Sale[],
  debtPayments: DebtPayment[] | undefined,
): CustomerDebtSummary[] {
  const custList = Array.isArray(customers) ? customers : [];
  const payList = Array.isArray(debtPayments) ? debtPayments : [];

  const byCustomer = new Map<number, Sale[]>();
  const paymentsByCustomer = new Map<number, DebtPayment[]>();
  for (const sale of sales) {
    if (sale.voided || sale.method !== "آجل" || sale.customerId == null) continue;
    if (!byCustomer.has(sale.customerId)) byCustomer.set(sale.customerId, []);
    byCustomer.get(sale.customerId)!.push(sale);
  }
  for (const p of payList) {
    if (!paymentsByCustomer.has(p.customerId)) paymentsByCustomer.set(p.customerId, []);
    paymentsByCustomer.get(p.customerId)!.push(p);
  }

  return custList
    .map((customer) => {
      const invoices = (byCustomer.get(customer.id) ?? [])
        .map((sale) => ({ sale, ...getCreditInvoiceStatus(sale) }));
      const totalCredit = round2(
        invoices.reduce((sum, x) => sum + x.sale.total, 0),
      );
      const totalPaid = round2(invoices.reduce((sum, x) => sum + x.paid, 0));
      const balance = Math.max(0, round2(totalCredit - totalPaid));
      const payments = paymentsByCustomer.get(customer.id) ?? [];
      return {
        customer,
        invoicesCount: invoices.length,
        totalCredit,
        totalPaid,
        balance,
        invoices,
        payments,
      };
    })
    .sort((a, b) => {
      if (b.balance !== a.balance) return b.balance - a.balance;
      return a.customer.name.localeCompare(b.customer.name, "ar");
    });
}

export function getTotalDebtTotals(summaries: CustomerDebtSummary[]) {
  const totalCredit = round2(summaries.reduce((s, r) => s + r.totalCredit, 0));
  const totalPaid = round2(summaries.reduce((s, r) => s + r.totalPaid, 0));
  const totalBalance = round2(summaries.reduce((s, r) => s + r.balance, 0));
  const debtorsCount = summaries.filter((r) => r.balance > 0.004).length;
  return { totalCredit, totalPaid, totalBalance, debtorsCount };
}

/** Browser-demo mirror of desktop.py add_customer() */
export function addCustomerInStore(
  store: Store,
  payload: { name: string; phone?: string; note?: string; now?: Date },
): { ok: true; store: Store; customer: Customer } | { ok: false; error: string } {
  const name = payload.name.trim();
  const phone = (payload.phone ?? "").trim();
  if (!name) return { ok: false, error: "أدخل اسم الزبون" };
  const customers = Array.isArray(store.customers) ? store.customers : [];
  const customer: Customer = {
    id: nextCustomerId(customers),
    name,
    phone,
    note: payload.note?.trim() || undefined,
    createdAt: (payload.now ?? new Date()).toISOString(),
  };
  return {
    ok: true,
    customer,
    store: {
      ...store,
      customers: [customer, ...customers],
    },
  };
}

/** Browser-demo mirror of desktop.py record_debt_payment() — atomic FIFO or targeted invoice */
export function recordDebtPaymentInStore(
  store: Store,
  payload: {
    customerId: number;
    amount: number;
    method: "cash" | "card";
    user: string;
    saleId?: number | null;
    shiftId?: number;
    note?: string;
    now?: Date;
  },
): { ok: true; store: Store; payment: DebtPayment } | { ok: false; error: string } {
  const customers = Array.isArray(store.customers) ? store.customers : [];
  const customer = customers.find((c) => c.id === payload.customerId);
  if (!customer) return { ok: false, error: "الزبون غير موجود" };
  if (payload.method !== "cash" && payload.method !== "card") {
    return { ok: false, error: "طريقة الدفع غير صالحة" };
  }
  const amountCents = Math.round(Number(payload.amount) * 100);
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return { ok: false, error: "أدخل مبلغ دفعة صحيحاً أكبر من صفر" };
  }

  // Oldest-first allocation across unpaid credit invoices
  const candidates = store.sales
    .filter(
      (s) =>
        !s.voided &&
        s.method === "آجل" &&
        s.customerId === customer.id &&
        (payload.saleId ? s.id === payload.saleId : true),
    )
    .map((s) => ({
      sale: s,
      ...getCreditInvoiceStatus(s),
    }))
    .filter((x) => x.remaining > 0.004)
    .sort((a, b) => a.sale.id - b.sale.id);

  const totalRemainingCents = candidates.reduce(
    (sum, x) => sum + Math.round(x.remaining * 100),
    0,
  );
  if (totalRemainingCents <= 0) {
    return { ok: false, error: "لا توجد ذمم متبقية مستحقة للسداد" };
  }
  if (amountCents > totalRemainingCents) {
    return {
      ok: false,
      error: `المبلغ يتجاوز الرصيد المتبقي (${(totalRemainingCents / 100).toFixed(2)} د.ل)`,
    };
  }

  let leftCents = amountCents;
  const allocations: { saleId: number; amount: number }[] = [];
  const saleUpdates = new Map<number, number>();

  for (const cand of candidates) {
    if (leftCents <= 0) break;
    const remCents = Math.round(cand.remaining * 100);
    const takeCents = Math.min(leftCents, remCents);
    if (takeCents <= 0) continue;
    const newPaid = (Math.round(cand.paid * 100) + takeCents) / 100;
    saleUpdates.set(cand.sale.id, newPaid);
    allocations.push({ saleId: cand.sale.id, amount: takeCents / 100 });
    leftCents -= takeCents;
  }

  const nextSales = store.sales.map((s) => {
    const newPaid = saleUpdates.get(s.id);
    if (newPaid === undefined) return s;
    return { ...s, creditPaid: newPaid, paid: newPaid };
  });

  const payment: DebtPayment = {
    id: Date.now(),
    date: (payload.now ?? new Date()).toISOString(),
    user: payload.user,
    customerId: customer.id,
    customerName: customer.name,
    amount: amountCents / 100,
    method: payload.method,
    ...(payload.shiftId ? { shiftId: payload.shiftId } : {}),
    ...(payload.note?.trim() ? { note: payload.note.trim() } : {}),
    allocations,
  };

  return {
    ok: true,
    payment,
    store: {
      ...store,
      sales: nextSales,
      debtPayments: [payment, ...(store.debtPayments ?? [])],
    },
  };
}

function syncClosedShiftAfterDebtChange(
  shifts: Shift[] | undefined,
  shiftId: number | undefined,
  sales: Sale[],
  expenses: Store["expenses"],
  debtPayments: DebtPayment[],
  meta: { user: string; reason: string; nowIso: string },
  purchases?: Store["purchases"],
): Shift[] | undefined {
  if (!shiftId || !Array.isArray(shifts)) return shifts;
  return shifts.map((sh) => {
    if (sh.id !== shiftId || sh.status !== "closed") return sh;
    const m = calcShiftMetrics(sh, sales, expenses ?? [], debtPayments, purchases ?? []);
    const prevActual = sh.actualCash ?? 0;
    const prevVar = sh.variance ?? calcVariance(prevActual, sh.expectedCash ?? 0);
    const newVar = calcVariance(prevActual, m.expectedCash);
    return {
      ...sh,
      ...m,
      variance: newVar,
      editLog: [
        ...(sh.editLog ?? []),
        {
          date: meta.nowIso,
          user: meta.user,
          reason: `تعديل/حذف دفعة دين: ${meta.reason}`,
          previousActualCash: prevActual,
          newActualCash: prevActual,
          previousVariance: prevVar,
          newVariance: newVar,
        },
      ],
    };
  });
}

/** Browser-demo mirror of desktop.py create_credit_sale() — saves invoice + optional initial payment atomically */
export function createCreditSaleInStore(
  store: Store,
  payload: {
    sale: Sale;
    initialPaid: number;
    initialMethod: "cash" | "card";
    user: string;
    shiftId?: number;
    now?: Date;
  },
):
  | { ok: true; store: Store; sale: Sale; payment?: DebtPayment }
  | { ok: false; error: string } {
  const { sale, initialMethod, user } = payload;
  if (sale.method !== "آجل" || !sale.customerId) {
    return { ok: false, error: "اختر زبوناً صالحاً للفاتورة الآجلة" };
  }
  const customer = (store.customers ?? []).find((c) => c.id === sale.customerId);
  if (!customer) return { ok: false, error: "الزبون غير موجود" };
  if (initialMethod !== "cash" && initialMethod !== "card") {
    return { ok: false, error: "وسيلة الدفع الأولية غير صالحة" };
  }
  const totalCents = Math.round(sale.total * 100);
  const initCents = Math.round(Number(payload.initialPaid || 0) * 100);
  if (!Number.isFinite(initCents) || initCents < 0) {
    return { ok: false, error: "المبلغ المدفوع الآن لا يمكن أن يكون سالباً" };
  }
  if (initCents > totalCents) {
    return {
      ok: false,
      error: `المبلغ المدفوع الآن (${(initCents / 100).toFixed(2)} د.ل) يتجاوز إجمالي الفاتورة (${(totalCents / 100).toFixed(2)} د.ل)`,
    };
  }
  const nowIso = (payload.now ?? new Date()).toISOString();
  const initVal = initCents / 100;
  const savedSale: Sale = {
    ...sale,
    date: sale.date || nowIso,
    cashPaid: 0,
    cardPaid: 0,
    cashReceived: 0,
    paid: initVal,
    creditPaid: initVal,
    customerId: customer.id,
    customerName: customer.name,
  };

  let payment: DebtPayment | undefined;
  let nextPayments = store.debtPayments ?? [];
  let nextAudit = store.debtAuditLog ?? [];
  if (initCents > 0) {
    payment = {
      id: Date.now(),
      date: nowIso,
      user,
      customerId: customer.id,
      customerName: customer.name,
      amount: initVal,
      method: initialMethod,
      ...(payload.shiftId ? { shiftId: payload.shiftId } : {}),
      note: `دفعة أولية مع الفاتورة #${String(savedSale.id).padStart(5, "0")}`,
      allocations: [{ saleId: savedSale.id, amount: initVal }],
    };
    nextPayments = [payment, ...nextPayments];
    nextAudit = [
      {
        date: nowIso,
        user,
        action: "initial",
        customerId: customer.id,
        customerName: customer.name,
        paymentId: payment.id,
        reason: `دفعة أولية عند تسجيل الفاتورة الآجلة #${String(savedSale.id).padStart(5, "0")}`,
        newAmount: initVal,
        newMethod: initialMethod,
        ...(payload.shiftId ? { shiftId: payload.shiftId } : {}),
        affectedSales: [savedSale.id],
      },
      ...nextAudit,
    ];
  }

  return {
    ok: true,
    sale: savedSale,
    payment,
    store: {
      ...store,
      sales: [savedSale, ...store.sales],
      debtPayments: nextPayments,
      debtAuditLog: nextAudit,
      products: store.products.map((p) => {
        const line = savedSale.items.find((it) => it.id === p.id);
        if (!line) return p;
        return {
          ...p,
          stock: Math.round((p.stock - line.qty) * 1000) / 1000,
        };
      }),
    },
  };
}

/** Browser-demo mirror of desktop.py edit_debt_payment() */
export function editDebtPaymentInStore(
  store: Store,
  payload: {
    paymentId: number;
    amount: number;
    method: "cash" | "card";
    note?: string;
    reason: string;
    user: string;
    isAdmin: boolean;
    now?: Date;
  },
): { ok: true; store: Store; payment: DebtPayment } | { ok: false; error: string } {
  if (!payload.isAdmin) {
    return { ok: false, error: "تعديل الدفعات السابقة متاح لحساب الأدمن فقط" };
  }
  const cleanReason = payload.reason.trim();
  if (cleanReason.length < 3) {
    return { ok: false, error: "يجب إدخال سبب التعديل (3 أحرف على الأقل)" };
  }
  if (payload.method !== "cash" && payload.method !== "card") {
    return { ok: false, error: "وسيلة الدفع غير صالحة" };
  }
  const newAmountCents = Math.round(Number(payload.amount) * 100);
  if (!Number.isFinite(newAmountCents) || newAmountCents <= 0) {
    return { ok: false, error: "أدخل مبلغاً صحيحاً أكبر من صفر" };
  }
  const payments = store.debtPayments ?? [];
  const target = payments.find((p) => p.id === payload.paymentId);
  if (!target) return { ok: false, error: "الدفعة غير موجودة" };

  // Roll back old allocations in memory
  const rolledSales = store.sales.map((s) => {
    const alloc = target.allocations.find((a) => a.saleId === s.id);
    if (!alloc) return s;
    const prevCents = Math.round((s.creditPaid ?? 0) * 100);
    const backCents = Math.round(alloc.amount * 100);
    const nextVal = Math.max(0, prevCents - backCents) / 100;
    return { ...s, creditPaid: nextVal, paid: nextVal };
  });

  // Prefer previously allocated invoices first, then any other unpaid credit invoice for this customer
  const prevSaleIds = target.allocations.map((a) => a.saleId);
  const candidates = rolledSales
    .filter(
      (s) =>
        !s.voided &&
        s.method === "آجل" &&
        s.customerId === target.customerId,
    )
    .map((s) => ({ sale: s, ...getCreditInvoiceStatus(s) }))
    .filter((x) => x.remaining > 0.004)
    .sort((a, b) => {
      const aPrev = prevSaleIds.includes(a.sale.id) ? 0 : 1;
      const bPrev = prevSaleIds.includes(b.sale.id) ? 0 : 1;
      if (aPrev !== bPrev) return aPrev - bPrev;
      return a.sale.id - b.sale.id;
    });

  const maxRemCents = candidates.reduce(
    (sum, x) => sum + Math.round(x.remaining * 100),
    0,
  );
  if (newAmountCents > maxRemCents) {
    return {
      ok: false,
      error: `المبلغ الجديد يتجاوز إجمالي المستحق على الفواتير (${(maxRemCents / 100).toFixed(2)} د.ل)`,
    };
  }

  let leftCents = newAmountCents;
  const newAllocations: { saleId: number; amount: number }[] = [];
  const updates = new Map<number, number>();
  for (const cand of candidates) {
    if (leftCents <= 0) break;
    const remCents = Math.round(cand.remaining * 100);
    const takeCents = Math.min(leftCents, remCents);
    if (takeCents <= 0) continue;
    updates.set(cand.sale.id, (Math.round(cand.paid * 100) + takeCents) / 100);
    newAllocations.push({ saleId: cand.sale.id, amount: takeCents / 100 });
    leftCents -= takeCents;
  }

  const nextSales = rolledSales.map((s) => {
    const u = updates.get(s.id);
    if (u === undefined) return s;
    return { ...s, creditPaid: u, paid: u };
  });

  const nowIso = (payload.now ?? new Date()).toISOString();
  const editEntry: DebtPaymentEditLog = {
    date: nowIso,
    user: payload.user,
    reason: cleanReason,
    previousAmount: target.amount,
    newAmount: newAmountCents / 100,
    previousMethod: target.method,
    newMethod: payload.method,
  };
  const updatedPayment: DebtPayment = {
    ...target,
    amount: newAmountCents / 100,
    method: payload.method,
    note: payload.note?.trim() || target.note,
    allocations: newAllocations,
    editLog: [...(target.editLog ?? []), editEntry],
  };
  const nextPayments = payments.map((p) =>
    p.id === target.id ? updatedPayment : p,
  );
  const affectedSales = Array.from(
    new Set([...prevSaleIds, ...newAllocations.map((a) => a.saleId)]),
  );
  const auditEntry: DebtAuditEntry = {
    date: nowIso,
    user: payload.user,
    action: "edit",
    customerId: target.customerId,
    customerName: target.customerName,
    paymentId: target.id,
    reason: cleanReason,
    previousAmount: target.amount,
    newAmount: updatedPayment.amount,
    previousMethod: target.method,
    newMethod: updatedPayment.method,
    ...(target.shiftId ? { shiftId: target.shiftId } : {}),
    affectedSales,
  };
  const nextShifts = syncClosedShiftAfterDebtChange(
    store.shifts,
    target.shiftId,
    nextSales,
    store.expenses,
    nextPayments,
    { user: payload.user, reason: cleanReason, nowIso },
    store.purchases,
  );

  return {
    ok: true,
    payment: updatedPayment,
    store: {
      ...store,
      sales: nextSales,
      debtPayments: nextPayments,
      debtAuditLog: [auditEntry, ...(store.debtAuditLog ?? [])],
      shifts: nextShifts,
    },
  };
}

/** Browser-demo mirror of desktop.py delete_debt_payment() */
export function deleteDebtPaymentInStore(
  store: Store,
  payload: {
    paymentId: number;
    reason: string;
    user: string;
    isAdmin: boolean;
    now?: Date;
  },
): { ok: true; store: Store } | { ok: false; error: string } {
  if (!payload.isAdmin) {
    return { ok: false, error: "حذف الدفعات السابقة متاح لحساب الأدمن فقط" };
  }
  const cleanReason = payload.reason.trim();
  if (cleanReason.length < 3) {
    return { ok: false, error: "يجب إدخال سبب الحذف (3 أحرف على الأقل)" };
  }
  const payments = store.debtPayments ?? [];
  const target = payments.find((p) => p.id === payload.paymentId);
  if (!target) return { ok: false, error: "الدفعة غير موجودة" };

  const nextSales = store.sales.map((s) => {
    const alloc = target.allocations.find((a) => a.saleId === s.id);
    if (!alloc) return s;
    const prevCents = Math.round((s.creditPaid ?? 0) * 100);
    const backCents = Math.round(alloc.amount * 100);
    const nextVal = Math.max(0, prevCents - backCents) / 100;
    return { ...s, creditPaid: nextVal, paid: nextVal };
  });
  const nextPayments = payments.filter((p) => p.id !== target.id);
  const nowIso = (payload.now ?? new Date()).toISOString();
  const auditEntry: DebtAuditEntry = {
    date: nowIso,
    user: payload.user,
    action: "delete",
    customerId: target.customerId,
    customerName: target.customerName,
    paymentId: target.id,
    reason: cleanReason,
    previousAmount: target.amount,
    previousMethod: target.method,
    ...(target.shiftId ? { shiftId: target.shiftId } : {}),
    affectedSales: target.allocations.map((a) => a.saleId),
  };
  const nextShifts = syncClosedShiftAfterDebtChange(
    store.shifts,
    target.shiftId,
    nextSales,
    store.expenses,
    nextPayments,
    { user: payload.user, reason: cleanReason, nowIso },
    store.purchases,
  );

  return {
    ok: true,
    store: {
      ...store,
      sales: nextSales,
      debtPayments: nextPayments,
      debtAuditLog: [auditEntry, ...(store.debtAuditLog ?? [])],
      shifts: nextShifts,
    },
  };
}
