import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

type Props = {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  pageSizeOptions?: number[];
  loading?: boolean;
  unitLabel?: string;
};

function buildPageTokens(current: number, totalPages: number): (number | "dots")[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const tokens: (number | "dots")[] = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) tokens.push("dots");
  for (let i = start; i <= end; i++) tokens.push(i);
  if (end < totalPages - 1) tokens.push("dots");
  tokens.push(totalPages);
  return tokens;
}

export default function PaginationBar({
  page,
  pageSize,
  totalItems,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [20, 50, 100],
  loading = false,
  unitLabel = "سجل",
}: Props) {
  const totalPages = Math.max(1, Math.ceil(totalItems / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const [jumpInput, setJumpInput] = useState(String(safePage));

  useEffect(() => {
    setJumpInput(String(safePage));
  }, [safePage]);

  const tokens = useMemo(
    () => buildPageTokens(safePage, totalPages),
    [safePage, totalPages],
  );

  const rangeStart = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const rangeEnd = Math.min(totalItems, safePage * pageSize);

  function commitJump() {
    const num = Math.floor(Number(jumpInput));
    if (!Number.isFinite(num) || num < 1) {
      setJumpInput(String(safePage));
      return;
    }
    const target = Math.min(totalPages, num);
    setJumpInput(String(target));
    if (target !== safePage) onPageChange(target);
  }

  return (
    <div className="pg-bar" dir="rtl" aria-label="التنقل بين الصفحات">
      <div className="pg-info">
        <strong>
          صفحة {safePage.toLocaleString("en-US")} من{" "}
          {totalPages.toLocaleString("en-US")}
        </strong>
        <span className="pg-sep">•</span>
        <span>
          إجمالي {totalItems.toLocaleString("en-US")} {unitLabel}
        </span>
        {totalItems > 0 && (
          <small className="pg-range">
            ({rangeStart.toLocaleString("en-US")}–{rangeEnd.toLocaleString("en-US")})
          </small>
        )}
      </div>

      <div className="pg-controls">
        <button
          type="button"
          className="pg-btn pg-nav"
          disabled={loading || safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
        >
          <ChevronRight size={17} />
          <span>السابق</span>
        </button>

        <div className="pg-pages">
          {tokens.map((tok, idx) =>
            tok === "dots" ? (
              <span className="pg-dots" key={`d-${idx}`}>
                …
              </span>
            ) : (
              <button
                key={tok}
                type="button"
                className={"pg-btn pg-num" + (tok === safePage ? " is-active" : "")}
                disabled={loading}
                aria-current={tok === safePage ? "page" : undefined}
                onClick={() => onPageChange(tok)}
              >
                {tok.toLocaleString("en-US")}
              </button>
            ),
          )}
        </div>

        <button
          type="button"
          className="pg-btn pg-nav"
          disabled={loading || safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
        >
          <span>التالي</span>
          <ChevronLeft size={17} />
        </button>

        {totalPages > 7 && (
          <form
            className="pg-jump"
            onSubmit={(e) => {
              e.preventDefault();
              commitJump();
            }}
          >
            <input
              type="number"
              min={1}
              max={totalPages}
              inputMode="numeric"
              aria-label="انتقال مباشر لرقم الصفحة"
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
              onBlur={commitJump}
            />
            <button type="submit" className="pg-btn pg-jump-btn" disabled={loading}>
              انتقال
            </button>
          </form>
        )}
      </div>

      <label className="pg-size">
        <span>عرض</span>
        <select
          value={pageSize}
          disabled={loading}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
        >
          {pageSizeOptions.map((sz) => (
            <option key={sz} value={sz}>
              {sz}
            </option>
          ))}
        </select>
        <span>لكل صفحة</span>
      </label>
    </div>
  );
}
