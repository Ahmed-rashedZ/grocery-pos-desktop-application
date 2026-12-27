import {
  Expense,
  Product,
  PurchaseInvoice,
  Sale,
  Store,
  api,
  desktop,
  getCategoryName,
} from "../data";
import { todayISO } from "./expenses";
import {
  getEffectiveExpiryAlertDays,
  getEffectiveMinStock,
  getExpiryAlert,
  getStockAlert,
  round2,
} from "./inventory";
import { getPurchaseReconciliation, getPurchaseRemaining } from "./purchases";

export type ExportFormat = "xlsx" | "csv";
export type ExportCell = string | number | boolean | null | undefined;

export function buildExportFileName(
  sectionLabel: string,
  opts: {
    from?: string;
    to?: string;
    filterLabel?: string;
    ext: ExportFormat;
  },
): string {
  const parts = ["NIVO", sectionLabel.trim()];
  if (opts.filterLabel && opts.filterLabel.trim() && opts.filterLabel.trim() !== "الكل") {
    parts.push(opts.filterLabel.trim().replace(/\s+/g, "-"));
  }
  if (opts.from && opts.to) {
    parts.push(`${opts.from}_${opts.to}`);
  } else if (opts.from) {
    parts.push(`من-${opts.from}`);
  } else if (opts.to) {
    parts.push(`إلى-${opts.to}`);
  } else {
    parts.push(todayISO());
  }
  return `${parts.join("-").replace(/[<>:"/\\|?*]+/g, "-")}.${opts.ext}`;
}

export async function exportRowsFile(opts: {
  format: ExportFormat;
  fileName: string;
  sheetName: string;
  headers: string[];
  rows: ExportCell[][];
  notify: (msg: string) => void;
}): Promise<boolean> {
  if (opts.rows.length === 0) {
    opts.notify("لا توجد بيانات مطابقة للتصدير");
    return false;
  }
  try {
    if (desktop) {
      const res = await api().export_table_rows({
        format: opts.format,
        fileName: opts.fileName,
        sheetName: opts.sheetName,
        headers: opts.headers,
        rows: opts.rows,
      });
      if (res?.cancelled) return false;
      if (!res?.ok) {
        opts.notify(res?.error || "تعذّر تصدير ملف Excel");
        return false;
      }
      opts.notify(`تم تصدير ${Number(res.count ?? opts.rows.length).toLocaleString("en-US")} سجل إلى ${res.fileName}`);
      return true;
    }
    opts.notify("تصدير ملفات Excel (.xlsx) متاح في نسخة سطح المكتب");
    return false;
  } catch (err) {
    console.error("exportRowsFile failed:", err);
    opts.notify("حدث خطأ أثناء تصدير ملف Excel");
    return false;
  }
}

export async function exportSalesFile(opts: {
  format: ExportFormat;
  fileName: string;
  from: string;
  to: string;
  query: string;
  cashier?: string;
  financial?: boolean;
  excludeVoided?: boolean;
  localRows: Sale[];
  notify: (msg: string) => void;
}): Promise<boolean> {
  try {
    if (desktop) {
      const res = await api().export_sales({
        format: opts.format,
        fileName: opts.fileName,
        from: opts.from,
        to: opts.to,
        query: opts.query,
        ...(opts.cashier ? { cashier: opts.cashier } : {}),
        financial: opts.financial,
        excludeVoided: Boolean(opts.excludeVoided),
      });
      if (res?.cancelled) return false;
      if (!res?.ok) {
        opts.notify(res?.error || "تعذّر تصدير المبيعات");
        return false;
      }
      opts.notify(`تم تصدير ${Number(res.count ?? 0).toLocaleString("en-US")} فاتورة إلى ${res.fileName}`);
      return true;
    }
    opts.notify("تصدير ملفات Excel (.xlsx) متاح في نسخة سطح المكتب");
    return false;
  } catch (err) {
    console.error("exportSalesFile failed:", err);
    opts.notify("حدث خطأ أثناء تصدير المبيعات");
    return false;
  }
}

export function formatProductsExport(products: Product[], db: Store) {
  return {
    sheetName: "المنتجات",
    headers: [
      "اسم الصنف",
      "الباركود",
      "التصنيف",
      "الوحدة",
      "سعر التكلفة",
      "سعر البيع",
      "الرصيد",
      "حجم الصندوق",
      "تكلفة الصندوق",
      "بيع الصندوق",
      "حد التنبيه",
      "تاريخ الصلاحية",
      "سريع",
    ],
    rows: products.map((p) => [
      p.name,
      p.code || "",
      getCategoryName(db, p.cat),
      p.unit === "weight" ? "كجم" : "قطعة",
      p.cost || 0,
      round2(p.price || 0),
      p.stock,
      p.boxSize ?? "",
      p.boxCost ?? "",
      p.boxPrice ?? "",
      getEffectiveMinStock(p, db),
      p.expiryDate || "",
      p.quick ? "نعم" : "لا",
    ]),
  };
}

export function formatInventoryExport(products: Product[], db: Store) {
  return {
    sheetName: "المخزون",
    headers: [
      "اسم الصنف",
      "الباركود",
      "التصنيف",
      "الوحدة",
      "الرصيد",
      "حالة المخزون",
      "حد تنبيه الرصيد",
      "تاريخ الصلاحية",
      "حالة الصلاحية",
      "أيام تنبيه الصلاحية",
    ],
    rows: products.map((p) => {
      const sAlert = getStockAlert(p, db);
      const eAlert = getExpiryAlert(p, db);
      return [
        p.name,
        p.code || "",
        getCategoryName(db, p.cat),
        p.unit === "weight" ? "كجم" : "قطعة",
        p.stock,
        sAlert.label,
        getEffectiveMinStock(p, db),
        p.expiryDate || "",
        eAlert.level === "none" ? "" : eAlert.label,
        getEffectiveExpiryAlertDays(p, db),
      ];
    }),
  };
}

export function formatMovesExport(moves: Store["moves"]) {
  return {
    sheetName: "سجل الحركات",
    headers: ["الصنف", "التاريخ", "قبل", "بعد", "السبب"],
    rows: moves.map((m) => [
      m.name,
      new Date(m.date).toLocaleString("en-GB", {hour12:false}),
      m.from,
      m.to,
      m.reason,
    ]),
  };
}

export function formatExpensesExport(expenses: Expense[]) {
  return {
    sheetName: "المصروفات",
    headers: ["التاريخ", "البيان", "التصنيف", "المبلغ", "المستخدم", "ملاحظات"],
    rows: expenses.map((e) => [
      e.date,
      e.title,
      e.category,
      round2(e.amount || 0),
      e.user || "",
      e.note || "",
    ]),
  };
}

export function formatPurchasesExport(purchases: PurchaseInvoice[]) {
  return {
    sheetName: "المشتريات",
    headers: [
      "رقم الفاتورة",
      "المورد",
      "الهاتف",
      "التاريخ",
      "عدد البنود",
      "إجمالي الفاتورة",
      "فاتورة المورد",
      "حالة المطابقة",
      "المدفوع",
      "كاش",
      "بطاقة",
      "المتبقي آجل",
      "حالة الدفع",
      "المستخدم",
      "ملاحظات",
    ],
    rows: purchases.map((inv) => {
      const rec = getPurchaseReconciliation(inv);
      const rem = getPurchaseRemaining(inv);
      const payStatus =
        inv.paymentStatus === "paid"
          ? "مدفوعة"
          : inv.paymentStatus === "partial"
            ? "جزئية"
            : "آجلة";
      const recStatus =
        rec.status === "none"
          ? ""
          : rec.status === "match"
            ? "مطابقة"
            : rec.status === "short"
              ? `ناقصة (${rec.diff.toFixed(2)})`
              : `زيادة (+${rec.diff.toFixed(2)})`;
      return [
        inv.invoiceNo,
        inv.supplierName,
        inv.supplierPhone || "",
        inv.date,
        inv.items.length,
        round2(inv.total || 0),
        inv.supplierTotal ?? "",
        recStatus,
        round2(inv.paid || 0),
        round2(inv.cashPaid || 0),
        round2(inv.cardPaid || 0),
        round2(rem),
        payStatus,
        inv.user || "",
        inv.note || "",
      ];
    }),
  };
}
