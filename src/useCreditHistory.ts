import { useEffect, useState } from "react";
import { api, desktop, type Sale, type Store } from "./data";

// The POS has recent and outstanding invoices only. The debts screen also needs
// the paid history, without bringing every line item across the desktop bridge.
export function useCreditHistory(db: Store, enabled = true) {
  const [result, setResult] = useState<{ source: Store; rows?: Sale[]; error?: string }>();
  useEffect(() => {
    if (!desktop || !enabled) return;
    let cancelled = false;
    async function load() {
      try {
        const res = await api().credit_history();
        if (!res?.ok || !Array.isArray(res.items)) throw new Error();
        if (!cancelled) setResult({ source: db, rows: res.items.map((row: Sale) => ({
          ...row, method: "آجل", creditPaid: row.creditPaid ?? 0, paid: row.creditPaid ?? 0,
          items: [], user: "", discount: 0,
        })) });
      } catch {
        if (!cancelled) setResult({ source: db, error: "تعذّر تحميل سجل الديون. أعد فتح الشاشة." });
      }
    }
    load();
    return () => { cancelled = true; };
  }, [db, enabled]);
  if (!desktop || !enabled) return { rows: db.sales, status: "" };
  const current = result?.source === db ? result : undefined;
  return { rows: current?.rows ?? db.sales,
    status: current?.rows ? "" : current?.error ?? "جاري تحميل سجل الديون…" };
}
