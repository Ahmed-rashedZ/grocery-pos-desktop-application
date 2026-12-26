import { dateText, money, type Waste } from "./data";
import { formatQty } from "./utils/weight";

export default function ShiftWaste({ rows, label = "هالك الوردية" }: {
  rows?: Waste[];
  label?: string;
}) {
  if (!rows?.length) return null;
  const total = rows.reduce((sum, row) => sum + Math.round(row.loss * 100), 0);
  return (
    <details className="shift-waste">
      <summary>{label} ({rows.length}) • {money(total / 100)}</summary>
      <small>خسارة مخزون لا تُخصم من الدرج ولا تُحسب عجزاً على الكاشير.</small>
      <ul>
        {rows.map((row, index) => (
          <li key={index}>
            <strong>{row.name} • {formatQty(row.qty, row.unit)} • {money(row.loss)}</strong>
            <div>{row.reason}{row.saleId != null && " • مرتجع فاتورة #" + row.saleId}</div>
            <small>سجّلها {row.user} • <bdi>{dateText(row.date)}</bdi></small>
          </li>
        ))}
      </ul>
    </details>
  );
}
