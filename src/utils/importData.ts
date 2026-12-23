import type { Customer, Product, Store } from "../data";
import { round2 } from "./inventory";
import { todayISO } from "./expenses";

export type ImportEntity = "products" | "customers";

export type ProductFieldKey =
  | "name"
  | "code"
  | "price"
  | "cost"
  | "stock"
  | "boxSize"
  | "unit"
  | "expiryDate";

export type CustomerFieldKey = "name" | "phone" | "note";

export type ImportRowError = {
  rowIndex: number; // 1-based data row (excluding header)
  reason: string;
};

export type ValidatedImport = {
  validProducts: Product[];
  validCustomers: Customer[];
  errors: ImportRowError[];
  duplicatesCount: number;
};

const PRODUCT_SYNONYMS: Record<ProductFieldKey, string[]> = {
  name: ["name", "product", "item", "الاسم", "اسم", "اسم الصنف", "الصنف", "المنتج"],
  code: ["code", "barcode", "sku", "باركود", "الباركود", "كود", "الرمز"],
  price: ["price", "sell", "sale", "سعر البيع", "السعر", "بيع"],
  cost: ["cost", "buy", "purchase", "التكلفة", "سعر الشراء", "شراء", "الجملة"],
  stock: ["stock", "qty", "quantity", "الرصيد", "الكمية", "المخزون"],
  boxSize: ["boxsize", "box_size", "box", "صندوق", "قطع/صندوق", "عدد القطع"],
  unit: ["unit", "type", "وحدة", "الوحدة", "نوع"],
  expiryDate: ["expiry", "expirydate", "exp", "صلاحية", "تاريخ الصلاحية", "انتهاء"],
};

const CUSTOMER_SYNONYMS: Record<CustomerFieldKey, string[]> = {
  name: ["name", "customer", "client", "الاسم", "اسم", "اسم الزبون", "الزبون", "العميل"],
  phone: ["phone", "mobile", "tel", "هاتف", "رقم", "رقم الهاتف", "موبايل"],
  note: ["note", "notes", "address", "ملاحظة", "ملاحظات", "عنوان"],
};

export function autoDetectMapping(
  headers: string[],
  entity: ImportEntity,
): Record<string, string> {
  const dict = entity === "products" ? PRODUCT_SYNONYMS : CUSTOMER_SYNONYMS;
  const mapping: Record<string, string> = {};
  const normalized = headers.map((h) => h.trim().toLowerCase());
  for (const [field, hints] of Object.entries(dict)) {
    const idx = normalized.findIndex((h) =>
      hints.some((hint) => h === hint.toLowerCase() || h.includes(hint.toLowerCase())),
    );
    if (idx >= 0) mapping[field] = headers[idx];
  }
  return mapping;
}

/** Simple CSV parser supporting quotes and UTF-8 BOM for browser demo mode. */
export function parseCsvText(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const clean = text.replace(/^\uFEFF/, "");
  const lines: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === "," || ch === ";") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some((c) => c !== "")) lines.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== "")) lines.push(row);
  if (!lines.length) return { headers: [], rows: [] };
  const headers = lines[0].map((h, i) => h || `col_${i + 1}`);
  const rows = lines.slice(1).map((cols) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? "";
    });
    return obj;
  });
  return { headers, rows };
}

export function validateImportRows(
  rows: Record<string, string>[],
  mapping: Record<string, string>,
  entity: ImportEntity,
  existingProducts: Product[],
  existingCustomers: Customer[],
): ValidatedImport {
  const errors: ImportRowError[] = [];
  let duplicatesCount = 0;
  const validProducts: Product[] = [];
  const validCustomers: Customer[] = [];
  const existingCodes = new Set(
    existingProducts.filter((p) => p.code).map((p) => p.code.trim()),
  );
  const existingNames = new Set(
    existingCustomers.map((c) => c.name.trim().toLowerCase()),
  );

  let nextProdId = existingProducts.reduce((m, p) => Math.max(m, p.id), 0) + 1;
  let nextCustId = existingCustomers.reduce((m, c) => Math.max(m, c.id), 0) + 1;

  if (entity === "products") {
    const get = (r: Record<string, string>, k: ProductFieldKey) =>
      mapping[k] ? String(r[mapping[k]] ?? "").trim() : "";

    rows.forEach((r, idx) => {
      const rowNum = idx + 1;
      const name = get(r, "name");
      if (!name) {
        errors.push({ rowIndex: rowNum, reason: "اسم الصنف مفقود" });
        return;
      }
      const rawPrice = get(r, "price").replace(/[^\d.,-]/g, "").replace(",", ".");
      const price = rawPrice === "" ? 0 : Number(rawPrice);
      if (!Number.isFinite(price) || price <= 0) {
        errors.push({ rowIndex: rowNum, reason: `سعر البيع غير صالح للصنف "${name}"` });
        return;
      }
      const rawCost = get(r, "cost").replace(/[^\d.,-]/g, "").replace(",", ".");
      const cost = rawCost === "" ? 0 : Number(rawCost);
      if (!Number.isFinite(cost) || cost < 0) {
        errors.push({ rowIndex: rowNum, reason: `التكلفة غير صالحة للصنف "${name}"` });
        return;
      }
      const rawStock = get(r, "stock").replace(/[^\d.,-]/g, "").replace(",", ".");
      const stock = rawStock === "" ? 0 : Number(rawStock);
      if (!Number.isFinite(stock) || stock < 0) {
        errors.push({ rowIndex: rowNum, reason: `الرصيد غير صالح للصنف "${name}"` });
        return;
      }
      const code = get(r, "code");
      if (code && existingCodes.has(code)) duplicatesCount++;
      const unitRaw = get(r, "unit").toLowerCase();
      const isWeight =
        unitRaw.includes("kg") ||
        unitRaw.includes("weight") ||
        unitRaw.includes("كجم") ||
        unitRaw.includes("وزن") ||
        unitRaw.includes("كيلو");
      const rawBox = get(r, "boxSize").replace(/[^\d]/g, "");
      const boxSize = !isWeight && rawBox ? Math.max(0, parseInt(rawBox, 10)) : 0;
      const expiryRaw = get(r, "expiryDate");
      const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(expiryRaw) ? expiryRaw : undefined;

      validProducts.push({
        id: nextProdId++,
        name,
        code,
        cat: 0,
        price: round2(price),
        cost: round2(cost),
        stock: isWeight ? Math.round(stock * 1000) / 1000 : Math.floor(stock),
        pic: "",
        ...(isWeight ? { unit: "weight" as const } : {}),
        ...(boxSize > 1 ? { boxSize } : {}),
        ...(expiryDate ? { expiryDate } : {}),
      });
    });
  } else {
    const get = (r: Record<string, string>, k: CustomerFieldKey) =>
      mapping[k] ? String(r[mapping[k]] ?? "").trim() : "";

    rows.forEach((r, idx) => {
      const rowNum = idx + 1;
      const name = get(r, "name");
      if (!name) {
        errors.push({ rowIndex: rowNum, reason: "اسم الزبون مفقود" });
        return;
      }
      if (existingNames.has(name.toLowerCase())) duplicatesCount++;
      validCustomers.push({
        id: nextCustId++,
        name,
        phone: get(r, "phone"),
        note: get(r, "note") || undefined,
        createdAt: todayISO(),
      });
    });
  }

  return { validProducts, validCustomers, errors, duplicatesCount };
}

export function applyImportInStore(
  store: Store,
  validated: ValidatedImport,
  entity: ImportEntity,
  duplicateMode: "skip" | "update",
): { store: Store; added: number; updated: number; skipped: number } {
  let added = 0;
  let updated = 0;
  let skipped = 0;

  if (entity === "products") {
    const nextProducts = [...store.products];
    for (const p of validated.validProducts) {
      const matchIdx = p.code
        ? nextProducts.findIndex((x) => !x.hidden && x.code === p.code)
        : -1;
      if (matchIdx >= 0) {
        if (duplicateMode === "update") {
          nextProducts[matchIdx] = {
            ...nextProducts[matchIdx],
            name: p.name,
            price: p.price,
            cost: p.cost,
            stock: p.stock,
            ...(p.boxSize ? { boxSize: p.boxSize } : {}),
            ...(p.expiryDate ? { expiryDate: p.expiryDate } : {}),
          };
          updated++;
        } else {
          skipped++;
        }
      } else {
        const freshId = nextProducts.reduce((m, x) => Math.max(m, x.id), 0) + 1;
        nextProducts.unshift({ ...p, id: freshId });
        added++;
      }
    }
    return { store: { ...store, products: nextProducts }, added, updated, skipped };
  }

  const nextCustomers = [...(store.customers ?? [])];
  for (const c of validated.validCustomers) {
    const matchIdx = nextCustomers.findIndex(
      (x) => x.name.trim().toLowerCase() === c.name.trim().toLowerCase(),
    );
    if (matchIdx >= 0) {
      if (duplicateMode === "update") {
        nextCustomers[matchIdx] = {
          ...nextCustomers[matchIdx],
          phone: c.phone || nextCustomers[matchIdx].phone,
          note: c.note || nextCustomers[matchIdx].note,
        };
        updated++;
      } else {
        skipped++;
      }
    } else {
      const freshId = nextCustomers.reduce((m, x) => Math.max(m, x.id), 0) + 1;
      nextCustomers.unshift({ ...c, id: freshId, createdAt: new Date().toISOString() });
      added++;
    }
  }
  return { store: { ...store, customers: nextCustomers }, added, updated, skipped };
}
