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
  name: ["name", "product name", "item name", "اسم المنتج", "product", "item", "الاسم", "اسم", "اسم الصنف", "الصنف", "المنتج"],
  code: ["code", "product code", "item code", "bar code", "barcode", "sku", "باركود", "الباركود", "كود", "الرمز"],
  price: ["price", "selling price", "sale price", "sales price", "sell price", "unit price", "retail price", "sell", "sale", "سعر البيع", "السعر", "بيع"],
  cost: ["cost", "سعر التكلفة", "cost price", "purchase price", "unit cost", "buy price", "buy", "purchase", "التكلفة", "سعر الشراء", "شراء", "الجملة"],
  stock: ["stock", "stock quantity", "stock qty", "stock balance", "qty", "quantity", "الرصيد", "الكمية", "المخزون"],
  boxSize: ["حجم الصندوق", "box size", "boxsize", "box_size", "box", "صندوق", "قطع/صندوق", "عدد القطع"],
  unit: ["unit", "type", "وحدة", "الوحدة", "نوع"],
  expiryDate: ["expiry", "expirydate", "exp", "صلاحية", "تاريخ الصلاحية", "انتهاء"],
};

const CUSTOMER_SYNONYMS: Record<CustomerFieldKey, string[]> = {
  name: ["name", "customer name", "client name", "customer", "client", "الاسم", "اسم", "اسم الزبون", "الزبون", "العميل"],
  phone: ["phone", "phone number", "mobile number", "mobile", "tel", "هاتف", "رقم", "رقم الهاتف", "موبايل"],
  note: ["note", "notes", "address", "ملاحظة", "ملاحظات", "عنوان"],
};

export function autoDetectMapping(
  headers: string[],
  entity: ImportEntity,
): Record<string, string> {
  const dict = entity === "products" ? PRODUCT_SYNONYMS : CUSTOMER_SYNONYMS;
  const mapping: Record<string, string> = {};
  const normalize = (s: string) => s.trim().toLowerCase().replace(/[_\s-]+/g, " ");
  // Match whole headings only. Ask for manual selection when two headings fit.
  for (const [field, hints] of Object.entries(dict)) {
    const aliases = new Set(hints.map(normalize));
    const matches = headers.filter(h => aliases.has(normalize(h)));
    if (matches.length === 1 && !Object.values(mapping).includes(matches[0]))
      mapping[field] = matches[0];
  }
  return mapping;
}

export function duplicateMapping(mapping: Record<string, string>) {
  const fields = Object.values(mapping).filter(Boolean);
  return fields.length !== new Set(fields).size;
}

function importNumber(raw: string, integer = false): number {
  const s = raw.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) & 15)).replace(/٫/g, ".");
  if (!s) return 0;
  if (/^(?:\d+(\.\d+)?|\.\d+)$/.test(s)) return Number(s);
  if (/^[1-9]\d{0,2}(٬\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/٬/g, ""));
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(s)) {
    // A lone comma and three decimals are ambiguous for prices and weights.
    if (!integer && !s.includes(".") && s.indexOf(",") === s.lastIndexOf(",")) return NaN;
    return Number(s.replace(/,/g, ""));
  }
  if (!integer && /^\d+,\d{1,2}$/.test(s)) return Number(s.replace(",", "."));
  return NaN;
}

/** Simple CSV parser supporting quotes and UTF-8 BOM for browser demo mode. */
export function parseCsvText(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const clean = text.replace(/^\uFEFF/, "");
  const header = clean.split(/[\r\n]/, 1)[0];
  const delimiter = header.split(";").length > header.split(",").length ? ";" : ",";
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
    } else if (ch === delimiter) {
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
  if (inQuotes || new Set(headers.map(h => h.toLowerCase())).size !== headers.length)
    throw new Error("راجع عناوين الأعمدة المكررة وعلامات الاقتباس");
  const rows = lines.slice(1).map((cols) => {
    if (cols.length !== headers.length) throw new Error("عدد الأعمدة في الصف لا يطابق عناوين الملف");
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
  if (duplicateMapping(mapping)) return {
    validProducts, validCustomers, duplicatesCount,
    errors: [{rowIndex: 0, reason: "لا يمكن استخدام نفس العمود لأكثر من حقل"}],
  };
  const existingCodes = new Map(
    existingProducts.filter((p) => p.code && !p.hidden).map((p) => [p.code.trim(), p]),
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
      const code = get(r, "code");
      if (code && existingCodes.has(code)) duplicatesCount++;
      const unitRaw = get(r, "unit").toLowerCase();
      const existing = existingCodes.get(code);
      const isWeight = (!unitRaw && existing?.unit === 'weight') ||
        unitRaw.includes("kg") ||
        unitRaw.includes("weight") ||
        unitRaw.includes("كجم") ||
        unitRaw.includes("وزن") ||
        unitRaw.includes("كيلو");
      const price = importNumber(get(r, "price"));
      const rawCost = get(r, "cost");
      const cost = importNumber(rawCost);
      const rawStock = get(r, "stock");
      const stock = importNumber(rawStock, !isWeight);
      const boxSize = importNumber(get(r, "boxSize"), true);
      const invalid = !Number.isFinite(price) || round2(price) <= 0 ? "سعر البيع"
        : !Number.isFinite(cost) ? "التكلفة"
        : !Number.isFinite(stock) ? "الرصيد"
        : !Number.isSafeInteger(boxSize) ? "حجم الصندوق" : "";
      if (invalid) {
        errors.push({rowIndex: rowNum, reason: invalid + " غير صالح أو ملتبس. استخدم النقطة للكسور وأرقاماً بلا فواصل آلاف"});
        return;
      }
      if (existing && (existing.unit === "weight") !== isWeight) {
        errors.push({rowIndex: rowNum, reason: "وحدة الصنف مختلفة عن الوحدة المسجلة"});
        return;
      }
      if ((!isWeight && !Number.isInteger(stock)) || Math.abs(stock * 1000 - Math.round(stock * 1000)) > 1e-6) {
        errors.push({rowIndex: rowNum, reason: "عدد القطع يجب أن يكون صحيحاً والوزن حتى ثلاث خانات"});
        return;
      }
      const expiryRaw = get(r, "expiryDate");
      const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(expiryRaw) ? expiryRaw : undefined;

      const product: Product = {
        id: nextProdId++,
        name,
        code,
        cat: 0,
        price: round2(price),
        cost: rawCost === "" ? existing?.cost ?? 0 : Number(cost.toFixed(6)),
        stock: rawStock === "" ? existing?.stock ?? 0 : stock,
        pic: "",
        ...(isWeight ? { unit: "weight" as const } : {}),
        ...(!isWeight && boxSize > 1 ? { boxSize } : {}),
        ...(expiryDate ? { expiryDate } : {}),
      };
      validProducts.push(product);
      if (code) existingCodes.set(code, product);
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
