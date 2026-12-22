import type { Customer, DebtPayment, Sale, Store } from "../data";
import { round2 } from "./inventory";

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

  return custList
    .map((customer) => {
      const invoices = sales
        .filter(
          (s) =>
            !s.voided &&
            s.method === "آجل" &&
            s.customerId === customer.id,
        )
        .map((sale) => ({
          sale,
          ...getCreditInvoiceStatus(sale),
        }));
      const totalCredit = round2(
        invoices.reduce((sum, x) => sum + x.sale.total, 0),
      );
      const totalPaid = round2(invoices.reduce((sum, x) => sum + x.paid, 0));
      const balance = Math.max(0, round2(totalCredit - totalPaid));
      const payments = payList.filter((p) => p.customerId === customer.id);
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
