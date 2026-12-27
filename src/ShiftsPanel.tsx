import { useMemo, useState } from "react";
import { TouchKeyboardButton } from "./TouchKeyboard";
import { Clock3, Pencil, ShieldAlert, X, Search } from "lucide-react";
import { Shift, Store, dateText, desktop, api, money } from "./data";
import ShiftWaste from "./ShiftWaste";
import type { Waste } from "./data";
import { getPeriodRange, localDayISO, todayISO } from "./utils/expenses";
import {
  SHIFT_TYPE_LABELS,
  calcShiftMetrics,
  calcVariance,
  editClosedShiftInStore,
  filterShifts,
  getShiftCashierLabel,
  isShiftFromPreviousDay,
  summarizeCashierVariances,
} from "./utils/shifts";
import { migrateStore } from "./utils/inventory";
import { demo } from "./data";

type Props = {
  db: Store;
  admin: boolean;
  user: string;
  onUpdateStore: (next: Store) => void;
  notify: (t: string) => void;
  externalFrom?: string;
  externalTo?: string;
  hideDateFilters?: boolean;
  onRequestCloseShift?: (sh: Shift) => void;
};

export default function ShiftsPanel({
  db,
  admin,
  user,
  onUpdateStore,
  notify,
  externalFrom,
  externalTo,
  hideDateFilters,
  onRequestCloseShift,
}: Props) {
  const [cashierFilter, setCashierFilter] = useState("");
  const [localFrom, setLocalFrom] = useState("");
  const [localTo, setLocalTo] = useState("");
  const from = externalFrom !== undefined ? externalFrom : localFrom;
  const to = externalTo !== undefined ? externalTo : localTo;
  const setFrom = setLocalFrom;
  const setTo = setLocalTo;
  const [editing, setEditing] = useState<Shift | null>(null);
  const [editActual, setEditActual] = useState("");
  const [editReason, setEditReason] = useState("");
  const [editNote, setEditNote] = useState("");
  const [saving, setSaving] = useState(false);

  const shifts = db.shifts ?? [];
  const expenses = db.expenses ?? [];

  const wasteGroups = useMemo(() => {
    const groups = new Map<Waste["shiftId"], Waste[]>();
    for (const row of db.waste ?? []) {
      // Linked rows follow the shift filters, even when the shift spans midnight.
      if (row.shiftId == null) {
        const day = localDayISO(row.date);
        if (cashierFilter.trim() || (from && day < from) || (to && day > to)) continue;
      }
      const group = groups.get(row.shiftId);
      if (group) group.push(row);
      else groups.set(row.shiftId, [row]);
    }
    return groups;
  }, [db.waste, cashierFilter, from, to]);

  const cashierNames = useMemo(() => {
    const s = new Set<string>();
    for (const sh of shifts) s.add(getShiftCashierLabel(sh));
    return Array.from(s).sort((a, b) => a.localeCompare(b, "ar"));
  }, [shifts]);

  const filteredShifts = useMemo(
    () => filterShifts(shifts, { cashier: cashierFilter, from, to }),
    [shifts, cashierFilter, from, to],
  );

  const summaries = useMemo(
    () =>
      summarizeCashierVariances(shifts, {
        cashier: cashierFilter,
        from,
        to,
      }),
    [shifts, cashierFilter, from, to],
  );

  const totalFilteredVariance = useMemo(
    () => summaries.reduce((s, r) => s + r.filteredVariance, 0),
    [summaries],
  );

  function openEditModal(sh: Shift) {
    setEditing(sh);
    setEditActual(String(sh.actualCash ?? 0));
    setEditReason("");
    setEditNote(sh.note ?? "");
  }

  async function saveEditedShift() {
    if (!editing) return;
    const actualNum = Number(editActual);
    if (!Number.isFinite(actualNum) || actualNum < 0) {
      return notify("أدخل النقد الفعلي المعدود (0 أو أكثر)");
    }
    if (editReason.trim().length < 3) {
      return notify("يجب كتابة سبب التعديل (3 أحرف على الأقل)");
    }
    setSaving(true);
    try {
      if (desktop) {
        const res = await api().edit_closed_shift({
          shiftId: editing.id,
          actualCash: actualNum,
          reason: editReason.trim(),
          note: editNote.trim(),
        });
        if (!res?.ok) return notify(res?.error || "تعذّر تعديل الوردية");
        onUpdateStore(migrateStore(res.state, demo));
      } else {
        const res = editClosedShiftInStore(db, {
          shiftId: editing.id,
          actualCash: actualNum,
          reason: editReason.trim(),
          note: editNote.trim(),
          user,
          isAdmin: admin,
        });
        if (!res.ok) return notify(res.error);
        localStorage.setItem("nivo-store", JSON.stringify(res.store));
        onUpdateStore(res.store);
      }
      notify("تم تعديل الوردية وتسجيل سبب التعديل في السجل");
      setEditing(null);
    } catch {
      notify("حدث خطأ أثناء تعديل الوردية");
    } finally {
      setSaving(false);
    }
  }

  const formatVariancePill = (v: number) => {
    if (Math.abs(v) < 0.005) {
      return <span className="status-pill is-ok">مطابق 0.00 د.ل</span>;
    }
    if (v < 0) {
      return <span className="status-pill is-expired">عجز {money(v)}</span>;
    }
    return <span className="status-pill is-soon">زيادة +{money(v)}</span>;
  };

  return (
    <div className="analytics-stack">
      <div className="filters">
        <label className="search">
          <Search />
          <input
            placeholder="ابحث باسم الكاشير..."
            value={cashierFilter}
            onChange={(e) => setCashierFilter(e.target.value)}
            list="shift-cashiers-list"
          />
          <TouchKeyboardButton label="لوحة المفاتيح للبحث" />
          <datalist id="shift-cashiers-list">
            {cashierNames.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </label>
        {!hideDateFilters && (
          <>
            من
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            إلى
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
            <button
              type="button"
              className="secondary"
              onClick={() => {
                const r = getPeriodRange("today");
                setFrom(r.from);
                setTo(r.to);
              }}
            >
              اليوم
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                const r = getPeriodRange("month");
                setFrom(r.from);
                setTo(r.to);
              }}
            >
              هذا الشهر
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setFrom("");
                setTo("");
                setCashierFilter("");
              }}
            >
              كل الفترات
            </button>
          </>
        )}
      </div>

      {/* Cumulative Variance Summary per Cashier */}
      <div className="analytics-section">
        <div className="analytics-head">
          <div className="analytics-title">
            <Clock3 size={19} />
            <h2>ملخص العجز / الزيادة التراكمي لكل كاشير</h2>
          </div>
          <span className="status-pill is-none">
            اليوم ({todayISO()}) • صافي الفترة: {totalFilteredVariance > 0 ? "+" : ""}
            {money(totalFilteredVariance)}
          </span>
        </div>

        {summaries.length === 0 ? (
          <div className="empty-analytics">
            لا توجد ورديات مغلقة مطابقة للفلتر الحالي بعد.
          </div>
        ) : (
          <div className="tablebox analytics-table">
            <table>
              <thead>
                <tr>
                  <th>الكاشير</th>
                  <th>تراكمي اليوم</th>
                  <th>تراكمي هذا الشهر</th>
                  <th>إجمالي العجز (الفترة)</th>
                  <th>إجمالي الزيادة (الفترة)</th>
                  <th>الصافي (الفترة)</th>
                </tr>
              </thead>
              <tbody>
                {summaries.map((r) => (
                  <tr key={r.cashier}>
                    <td>
                      <strong>{r.cashier}</strong>
                      <small className="block-note">
                        {r.filteredShiftsCount} وردية مغلقة
                      </small>
                    </td>
                    <td>
                      {formatVariancePill(r.dailyVariance)}
                      <small className="block-note">
                        {r.dailyShiftsCount} وردية
                      </small>
                    </td>
                    <td>
                      {formatVariancePill(r.monthlyVariance)}
                      <small className="block-note">
                        {r.monthlyShiftsCount} وردية
                      </small>
                    </td>
                    <td>
                      <b className={r.filteredShortage < 0 ? "red" : ""}>
                        {money(r.filteredShortage)}
                      </b>
                    </td>
                    <td>
                      <b className={r.filteredSurplus > 0 ? "green" : ""}>
                        {r.filteredSurplus > 0 ? "+" : ""}
                        {money(r.filteredSurplus)}
                      </b>
                    </td>
                    <td>{formatVariancePill(r.filteredVariance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ShiftWaste rows={wasteGroups.get(null)} label="هالك خارج الوردية" />
      <ShiftWaste rows={wasteGroups.get(undefined)} label="هالك سابق دون ربط بوردية" />

      {/* Individual Shifts Log */}
      <div className="analytics-section">
        <div className="analytics-head">
          <h2>سجل تصكير الورديات ({filteredShifts.length})</h2>
        </div>

        <div className="tablebox analytics-table">
          {filteredShifts.length === 0 ? (
            <div className="empty-analytics">
              لم يتم فتح أو إغلاق أي وردية بعد. يمكنك فتح وردية من الشريط العلوي.
            </div>
          ) : (
            <table className="shifts-log-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>الكاشير / الحالة</th>
                  <th>الفتح / الإغلاق</th>
                  <th>الافتتاحي</th>
                  <th>كاش صافي</th>
                  <th>بطاقة / مقسم</th>
                  <th>مصروفات</th>
                  <th>الهالك</th>
                  <th>المتوقع / الفعلي</th>
                  <th>العجز / الزيادة</th>
                  <th>إجراء</th>
                </tr>
              </thead>
              <tbody>
                {filteredShifts.map((sh) => {
                  const isClosed = sh.status === "closed";
                  const live = isClosed
                    ? null
                    : calcShiftMetrics(
                        sh,
                        db.sales,
                        expenses,
                        db.debtPayments ?? [],
                        db.purchases ?? [],
                      );
                  const debtCash = isClosed
                    ? sh.debtCashCollected ?? 0
                    : live!.debtCashCollected;
                  const debtCard = isClosed
                    ? sh.debtCardCollected ?? 0
                    : live!.debtCardCollected;
                  const cashSales = isClosed
                    ? sh.cashSales ?? 0
                    : live!.cashSales;
                  const cardSales = isClosed
                    ? sh.cardSales ?? 0
                    : live!.cardSales;
                  const splitCash = isClosed
                    ? sh.splitCashSales ?? 0
                    : live!.splitCashSales;
                  const splitCard = isClosed
                    ? sh.splitCardSales ?? 0
                    : live!.splitCardSales;
                  const cashRefunds = isClosed
                    ? sh.cashRefunds ?? 0
                    : live!.cashRefunds;
                  const cashExp = isClosed
                    ? sh.cashExpenses ?? 0
                    : live!.cashExpenses;
                  const cashPur = isClosed
                    ? sh.cashPurchases ?? 0
                    : live!.cashPurchases;
                  const expected = isClosed
                    ? sh.expectedCash ?? 0
                    : live!.expectedCash;
                  const variance = isClosed
                    ? sh.variance ?? (sh.actualCash ?? 0) - expected
                    : null;
                  return (
                    <tr key={sh.id}>
                      <td>#{sh.id}</td>
                      <td>
                        <strong>{getShiftCashierLabel(sh)}</strong>
                        <small className="block-note">
                          <span
                            className={
                              "status-pill " +
                              (isClosed ? "is-none" : isShiftFromPreviousDay(sh) ? "is-expired" : "is-ok")
                            }
                          >
                            {isClosed
                              ? "مغلقة"
                              : isShiftFromPreviousDay(sh)
                                ? "مفتوحة من يوم سابق!"
                                : "مفتوحة الآن"}
                          </span>{" "}
                          {sh.shiftType && (
                            <span className="status-pill is-none">
                              {SHIFT_TYPE_LABELS[sh.shiftType]}
                            </span>
                          )}
                        </small>
                        {sh.forceClosed && (
                          <small
                            className="block-note shift-override-badge"
                            title={sh.forceCloseReason || "تصكير إجباري بواسطة الأدمن"}
                          >
                            تصكير إجباري ({sh.closedBy || "أدمن"})
                          </small>
                        )}
                        {sh.editLog && sh.editLog.length > 0 && (
                          <small className="block-note shift-edited-flag">
                            <ShieldAlert size={12} /> عُدّلت ({sh.editLog.length})
                          </small>
                        )}
                      </td>
                      <td>
                        <small dir="ltr" className="block-note">
                          فتح: {dateText(sh.openedAt)}
                        </small>
                        <small dir="ltr" className="block-note">
                          إغلاق: {sh.closedAt ? dateText(sh.closedAt) : "—"}
                        </small>
                      </td>
                      <td>{money(sh.openingCash)}</td>
                      <td>
                        <b>{money(cashSales)}</b>
                        {debtCash > 0 && (
                          <small className="block-note green">
                            تحصيل ديون: +{money(debtCash)}
                          </small>
                        )}
                        {!!sh.refunds?.length && (
                          <details>
                            <summary>ترجيع وإلغاء ({sh.refunds.length})</summary>
                            {sh.refunds.map((r,i) => (
                              <small className="block-note" key={i}>
                                {r.kind === "void" ? "إلغاء" : "ترجيع"} #{r.saleId} • {r.user} • {dateText(r.date)}
                                {" "}• نقدي {money(r.refundCash)} • بطاقة {money(r.refundCard)}
                              </small>
                            ))}
                          </details>
                        )}
                        {cashRefunds > 0 && (
                          <small className="block-note red">
                            مبالغ نقدية مردودة {money(cashRefunds)}
                          </small>
                        )}
                      </td>
                      <td>
                        {money(cardSales)}
                        {debtCard > 0 && (
                          <small className="block-note green">
                            تحصيل ديون: +{money(debtCard)}
                          </small>
                        )}
                        {(splitCash > 0 || splitCard > 0) && (
                          <small className="block-note">
                            مقسم: {money(splitCash)} كاش / {money(splitCard)} بطاقة
                          </small>
                        )}
                      </td>
                      <td className={cashExp > 0 || cashPur > 0 ? "red" : ""}>
                        {money(cashExp)}
                        {cashPur > 0 && (
                          <small className="block-note red">
                            مشتريات درج: {money(cashPur)}
                          </small>
                        )}
                      </td>
                      <td>
                        {wasteGroups.has(sh.id)
                          ? <ShiftWaste label="التفاصيل" rows={wasteGroups.get(sh.id)} />
                          : "—"}
                      </td>
                      <td>
                        <b>{money(expected)}</b>
                        <small className="block-note">
                          الفعلي: {isClosed ? money(sh.actualCash ?? 0) : "—"}
                        </small>
                      </td>
                      <td>
                        {isClosed && variance !== null
                          ? formatVariancePill(variance)
                          : "—"}
                      </td>
                      <td>
                        {!isClosed && admin && onRequestCloseShift && (
                          <button
                            type="button"
                            className="mini-btn force-close-btn"
                            onClick={() => onRequestCloseShift(sh)}
                          >
                            تصكير إجباري
                          </button>
                        )}
                        {isClosed && admin && (
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => openEditModal(sh)}
                          >
                            <Pencil size={13} />
                            تعديل
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {editing && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!saving && e.target === e.currentTarget) setEditing(null);
          }}
        >
          <form
            className="dialog dialog-medium"
            onSubmit={(e) => {
              e.preventDefault();
              saveEditedShift();
            }}
          >
            <div className="heading">
              <h2>تعديل وردية مغلقة #{editing.id} ({getShiftCashierLabel(editing)})</h2>
              <button type="button" onClick={() => setEditing(null)}>
                <X />
              </button>
            </div>
            <div className="status-banner is-error">
              هذا الإجراء متاح للأدمن فقط ويتم حفظ سبب التعديل والقيم السابقة في
              سجل التدقيق بشكل دائم.
            </div>
            <div className="detail-grid">
              <div className="detail-card">
                <small>النقد المتوقع في الدرج</small>
                <b>{money(editing.expectedCash ?? 0)}</b>
              </div>
              <div className="detail-card">
                <small>الفعلي المسجل سابقاً</small>
                <b>{money(editing.actualCash ?? 0)}</b>
              </div>
            </div>
            <label>
              النقد الفعلي المعدود الجديد (د.ل)
              <input
                autoFocus
                type="number"
                min="0"
                step="0.01"
                required
                value={editActual}
                onChange={(e) => setEditActual(e.target.value)}
              />
            </label>
            <div className="pay-status-box">
              <span>العجز / الزيادة بعد التعديل</span>
              <b>
                {(() => {
                  const v = calcVariance(
                    Number(editActual) || 0,
                    editing.expectedCash ?? 0,
                  );
                  return `${v > 0 ? "+" : ""}${money(v)}`;
                })()}
              </b>
            </div>
            <label>
              سبب التعديل (إلزامي)
              <input
                required
                minLength={3}
                placeholder="مثال: إعادة عدّ النقدية، خطأ إدخال الكاشير..."
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
              />
            </label>
            <label>
              ملاحظات إضافية (اختياري)
              <input
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
              />
            </label>
            {editing.editLog && editing.editLog.length > 0 && (
              <div className="shift-audit-log">
                <strong>سجل التعديلات السابقة</strong>
                {editing.editLog.map((lg, idx) => (
                  <small key={idx} className="block-note">
                    {dateText(lg.date)} ({lg.user}): {money(lg.previousActualCash)}{" "}
                    ← {money(lg.newActualCash)} • السبب: {lg.reason}
                  </small>
                ))}
              </div>
            )}
            <div className="dialog-footer">
              <button type="submit" className="primary" disabled={saving}>
                حفظ التعديل وتسجيل السبب
              </button>
              <button
                type="button"
                className="secondary"
                disabled={saving}
                onClick={() => setEditing(null)}
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
