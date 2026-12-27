import { useEffect, useState } from "react";
import { copyToClipboard } from "./utils/clipboard";
import {
  Users,
  Plus,
  Pencil,
  Trash2,
  KeyRound,
  Copy,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Eye,
  EyeOff,
} from "lucide-react";
import {
  CashierAccount,
  CashierPermissions,
  Store,
  api,
  dateText,
  demo,
  desktop,
} from "./data";
import { migrateStore } from "./utils/inventory";

export const DEMO_CASHIERS_KEY = "nivo-demo-cashiers";
export const DEMO_RECOVERY_KEY = "nivo-demo-recovery";
export const DEMO_ADMIN_NAME_KEY = "nivo-demo-admin-name";

export function getDemoAdminName(): string {
  try {
    const val = (localStorage.getItem(DEMO_ADMIN_NAME_KEY) || "").trim();
    return val || "أدمن";
  } catch {
    return "أدمن";
  }
}

export function setDemoAdminName(name: string) {
  const clean = name.trim() || "أدمن";
  localStorage.setItem(DEMO_ADMIN_NAME_KEY, clean);
}

export const DEFAULT_PERMISSIONS: CashierPermissions = {
  canReturn: true,
  canDiscount: true,
  canDebts: true,
  canCreditSale: true,
  canPurchases: false,
  canReports: false,
  canInventory: false,
};

export type DemoCashierStored = CashierAccount & { pin: string };

export function loadDemoCashiers(): DemoCashierStored[] {
  try {
    const raw = JSON.parse(localStorage.getItem(DEMO_CASHIERS_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveDemoCashiers(list: DemoCashierStored[]) {
  localStorage.setItem(DEMO_CASHIERS_KEY, JSON.stringify(list));
}

export function generateDemoRecoveryKey(): string {
  const arr = new Uint8Array(6);
  crypto.getRandomValues(arr);
  const hex = Array.from(arr, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `NIVO-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

const PERM_LABELS: { key: keyof CashierPermissions; label: string }[] = [
  { key: "canReturn", label: "ترجيع بضاعة (24 ساعة)" },
  { key: "canDiscount", label: "عمل خصم بالفاتورة" },
  { key: "canCreditSale", label: "إصدار فواتير آجلة" },
  { key: "canDebts", label: "إدارة وتحصيل الديون" },
  { key: "canPurchases", label: "تسجيل فواتير المشتريات" },
  { key: "canReports", label: "عرض التقارير" },
  { key: "canInventory", label: "عرض وتعديل المخزون" },
];

type Props = {
  db: Store;
  onUpdateStore: (next: Store) => void;
  notify: (t: string) => void;
  onAdminNameChange?: (name: string) => void;
  onChangeDemoAdminPin?: (pin: string) => void;
};

export default function CashiersSettings({
  db,
  onUpdateStore,
  notify,
  onAdminNameChange,
  onChangeDemoAdminPin,
}: Props) {
  const [cashiers, setCashiers] = useState<CashierAccount[]>([]);
  const [adminDisplayName, setAdminDisplayName] = useState("أدمن");
  const [adminFormOpen, setAdminFormOpen] = useState(false);
  const [adminNameDraft, setAdminNameDraft] = useState("");
  const [adminPinDraft, setAdminPinDraft] = useState("");
  const [showAdminPin, setShowAdminPin] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [perms, setPerms] = useState<CashierPermissions>({ ...DEFAULT_PERMISSIONS });
  const [hasRecovery, setHasRecovery] = useState(false);
  const [revealedKey, setRevealedKey] = useState("");
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    async function load() {
      if (desktop) {
        try {
          const [res, rk, adm] = await Promise.all([
            api().get_cashiers(),
            api().has_recovery_key(),
            api().get_admin_account?.(),
          ]);
          if (!alive) return;
          if (res?.ok && Array.isArray(res.cashiers)) setCashiers(res.cashiers);
          setHasRecovery(Boolean(rk));
          if (adm?.ok && typeof adm.name === "string" && adm.name.trim()) {
            setAdminDisplayName(adm.name.trim());
          }
        } catch (err) {
          console.error("Failed to load cashiers:", err);
        }
      } else {
        setCashiers(loadDemoCashiers());
        setHasRecovery(Boolean(localStorage.getItem(DEMO_RECOVERY_KEY)));
        setAdminDisplayName(getDemoAdminName());
      }
    }
    load();
    return () => {
      alive = false;
    };
  }, []);

  function openAdminEdit() {
    setFormOpen(false);
    setAdminNameDraft(adminDisplayName);
    setAdminPinDraft("");
    setShowAdminPin(false);
    setStatusMsg(null);
    setAdminFormOpen(true);
  }

  async function saveAdminAccount() {
    setStatusMsg(null);
    const cleanName = adminNameDraft.trim();
    if (!cleanName) {
      return setStatusMsg({ ok: false, text: "أدخل اسم الأدمن" });
    }
    if (cleanName.length > 64) {
      return setStatusMsg({ ok: false, text: "اسم الأدمن طويل جداً (الحد الأقصى 64 حرفاً)" });
    }
    if (adminPinDraft && ( !adminPinDraft.trim() || adminPinDraft.length < 4 || adminPinDraft.length > 128)) {
      return setStatusMsg({ ok: false, text: "كلمة مرور الأدمن يجب أن تكون 4 خانات على الأقل" });
    }
    if (cleanName === adminDisplayName && !adminPinDraft) {
      return setStatusMsg({ ok: false, text: "لم يتم تغيير الاسم أو كلمة المرور" });
    }
    setBusy(true);
    try {
      if (desktop) {
        const res = await api().save_admin_account({
          name: cleanName,
          pin: adminPinDraft,
        });
        if (!res?.ok) {
          return setStatusMsg({ ok: false, text: res?.error || "تعذّر تحديث حساب الأدمن" });
        }
        const savedName = (res.adminName || cleanName).trim();
        setAdminDisplayName(savedName);
        onAdminNameChange?.(savedName);
        if (res.state) onUpdateStore(migrateStore(res.state, demo));
      } else {
        if (cashiers.some((c) => c.name.trim().toLowerCase() === cleanName.toLowerCase())) {
          return setStatusMsg({ ok: false, text: "هذا الاسم مستخدم لحساب كاشير — اختر اسماً آخر" });
        }
        setDemoAdminName(cleanName);
        setAdminDisplayName(cleanName);
        onAdminNameChange?.(cleanName);
        if (adminPinDraft) onChangeDemoAdminPin?.(adminPinDraft);
      }
      setAdminPinDraft("");
      setAdminFormOpen(false);
      setStatusMsg({ ok: true, text: "تم تحديث حساب الأدمن بنجاح" });
      notify("تم تحديث حساب الأدمن بنجاح");
    } catch (err) {
      console.error("save_admin_account failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      setStatusMsg({ ok: false, text: `تعذّر تحديث حساب الأدمن: ${detail}` });
    } finally {
      setBusy(false);
    }
  }

  function openNew() {
    setAdminFormOpen(false);
    setEditId(null);
    setName("");
    setPin("");
    setPerms({ ...DEFAULT_PERMISSIONS });
    setFormOpen(true);
    setStatusMsg(null);
  }

  function openEdit(c: CashierAccount) {
    setAdminFormOpen(false);
    setEditId(c.id);
    setName(c.name);
    setPin("");
    setPerms({ ...DEFAULT_PERMISSIONS, ...c.permissions });
    setFormOpen(true);
    setStatusMsg(null);
  }

  async function saveAccount() {
    setStatusMsg(null);
    const cleanName = name.trim();
    if (
      !cleanName ||
      cleanName.toLowerCase() === "أدمن" ||
      cleanName.toLowerCase() === adminDisplayName.trim().toLowerCase()
    ) {
      return setStatusMsg({
        ok: false,
        text: "أدخل اسماً صالحاً للكاشير (مختلفاً عن اسم الأدمن)",
      });
    }
    if (!editId && pin.length < 4) {
      return setStatusMsg({ ok: false, text: "كلمة المرور يجب أن تكون 4 خانات على الأقل" });
    }
    if (pin && pin.length < 4) {
      return setStatusMsg({ ok: false, text: "كلمة المرور الجديدة يجب أن تكون 4 خانات على الأقل" });
    }
    setBusy(true);
    try {
      if (desktop) {
        const res = await api().save_cashier({
          id: editId ?? undefined,
          name: cleanName,
          pin,
          enabled: true,
          permissions: perms,
        });
        if (!res?.ok) {
          return setStatusMsg({ ok: false, text: res?.error || "تعذّر حفظ الحساب" });
        }
        setCashiers(res.cashiers || []);
        if (res.state) onUpdateStore(migrateStore(res.state, demo));
      } else {
        const list = loadDemoCashiers();
        if (list.some((x) => x.name === cleanName && x.id !== editId)) {
          return setStatusMsg({ ok: false, text: "يوجد كاشير آخر بنفس الاسم" });
        }
        if (editId) {
          const next = list.map((x) =>
            x.id === editId
              ? { ...x, name: cleanName, pin: pin || x.pin, permissions: perms }
              : x,
          );
          saveDemoCashiers(next);
          setCashiers(next);
        } else {
          const nextId = list.reduce((m, x) => Math.max(m, x.id), 0) + 1;
          const next = [
            ...list,
            {
              id: nextId,
              name: cleanName,
              pin,
              enabled: true,
              permissions: perms,
              createdAt: new Date().toISOString(),
            },
          ];
          saveDemoCashiers(next);
          setCashiers(next);
        }
      }
      setFormOpen(false);
      notify(editId ? "تم تحديث حساب الكاشير" : "تم إنشاء حساب الكاشير بنجاح");
    } catch (err) {
      console.error("save_cashier failed:", err);
      const detail = err instanceof Error ? err.message : "خطأ غير متوقع";
      setStatusMsg({ ok: false, text: `تعذّر حفظ الحساب: ${detail}` });
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(c: CashierAccount) {
    setBusy(true);
    try {
      if (desktop) {
        const res = await api().toggle_cashier(c.id, !c.enabled);
        if (!res?.ok) return notify(res?.error || "تعذّر تحديث الحالة");
        setCashiers(res.cashiers || []);
        if (res.state) onUpdateStore(migrateStore(res.state, demo));
      } else {
        const next = loadDemoCashiers().map((x) =>
          x.id === c.id ? { ...x, enabled: !c.enabled } : x,
        );
        saveDemoCashiers(next);
        setCashiers(next);
      }
      notify(c.enabled ? "تم تعطيل الحساب" : "تم تفعيل الحساب");
    } catch (err) {
      console.error("toggle_cashier failed:", err);
      notify("حدث خطأ أثناء تغيير حالة الحساب");
    } finally {
      setBusy(false);
    }
  }

  async function deleteAccount(c: CashierAccount) {
    setBusy(true);
    try {
      if (desktop) {
        const res = await api().delete_cashier(c.id);
        if (!res?.ok) return notify(res?.error || "تعذّر حذف الحساب");
        setCashiers(res.cashiers || []);
        if (res.state) onUpdateStore(migrateStore(res.state, demo));
      } else {
        const next = loadDemoCashiers().filter((x) => x.id !== c.id);
        saveDemoCashiers(next);
        setCashiers(next);
      }
      notify("تم حذف حساب الكاشير");
    } catch (err) {
      console.error("delete_cashier failed:", err);
      notify("حدث خطأ أثناء حذف الحساب");
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerateKey() {
    setBusy(true);
    try {
      if (desktop) {
        const res = await api().regenerate_recovery_key();
        if (!res?.ok) return notify(res?.error || "تعذّر توليد مفتاح الاستعادة");
        setRevealedKey(res.recoveryKey);
        setHasRecovery(true);
        if (res.state) onUpdateStore(migrateStore(res.state, demo));
      } else {
        const key = generateDemoRecoveryKey();
        localStorage.setItem(DEMO_RECOVERY_KEY, key);
        setRevealedKey(key);
        setHasRecovery(true);
      }
      notify("تم توليد مفتاح استعادة جديد — احتفظ به في مكان آمن");
    } catch (err) {
      console.error("regenerate_recovery_key failed:", err);
      notify("حدث خطأ أثناء توليد مفتاح الاستعادة");
    } finally {
      setBusy(false);
    }
  }

  const auditLogs = db.authAuditLog ?? [];

  return (
    <div className="cashiers-settings-stack">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <small>
          عدّل اسم أو كلمة مرور الأدمن، وأنشئ حساباً مستقلاً لكل كاشير بكلمة مرور
          خاصة وصلاحيات محددة.
        </small>
        <button type="button" className="mini-btn is-pay-trigger" onClick={openNew}>
          <Plus size={14} />
          إضافة كاشير
        </button>
      </div>

      {statusMsg && (
        <div className={"status-banner " + (statusMsg.ok ? "is-ok" : "is-error")}>
          {statusMsg.text}
        </div>
      )}

      {/* Admin Account Row */}
      <div className="cashier-row">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck size={15} />
            <strong>{adminDisplayName}</strong>
            <span className="status-pill is-ok">أدمن</span>
          </div>
          <small>صلاحيات كاملة لإدارة النظام والمستخدمين والإعدادات</small>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            className="mini-btn"
            disabled={busy}
            onClick={openAdminEdit}
          >
            <Pencil size={13} />
            تعديل
          </button>
        </div>
      </div>

      {adminFormOpen && (
        <div className="cashier-form-card">
          <strong>تعديل حساب الأدمن</strong>
          <div className="grid-2">
            <label>
              اسم الأدمن (يظهر بالدخول والواجهة)
              <input
                maxLength={64}
                placeholder="مثال: أحمد"
                value={adminNameDraft}
                onChange={(e) => setAdminNameDraft(e.target.value)}
              />
            </label>
            <label>
              كلمة مرور جديدة (اتركها فارغة للإبقاء)
              <div className="password-field">
                <input
                  type={showAdminPin ? "text" : "password"}
                  maxLength={128}
                  autoComplete="new-password"
                  placeholder="4–128 خانة"
                  value={adminPinDraft}
                  onChange={(e) => setAdminPinDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="eye-btn"
                  aria-label={showAdminPin ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
                  onClick={() => setShowAdminPin((v) => !v)}
                >
                  {showAdminPin ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={saveAdminAccount}
            >
              حفظ حساب الأدمن
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setAdminFormOpen(false)}
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {formOpen && (
        <div className="cashier-form-card">
          <strong>{editId ? "تعديل حساب الكاشير" : "حساب كاشير جديد"}</strong>
          <div className="grid-2">
            <label>
              اسم الكاشير (يظهر بالدخول والوردية)
              <input
                placeholder="مثال: محمد علي"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              {editId ? "كلمة مرور جديدة (اتركها فارغة للإبقاء)" : "كلمة المرور (4–128 خانة)"}
              <div className="password-field">
                <input
                  type={showPin ? "text" : "password"}
                  minLength={editId ? undefined : 4}
                  maxLength={128}
                  placeholder="مثال: 6 أو 8 أرقام أو أكثر"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                />
                <button
                  type="button"
                  className="eye-btn"
                  onClick={() => setShowPin((v) => !v)}
                >
                  {showPin ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
          </div>
          <div className="perm-grid">
            {PERM_LABELS.map(({ key, label }) => (
              <label className="check-row" key={key}>
                <input
                  type="checkbox"
                  checked={perms[key]}
                  onChange={(e) =>
                    setPerms({ ...perms, [key]: e.target.checked })
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="primary" disabled={busy} onClick={saveAccount}>
              حفظ الحساب
            </button>
            <button type="button" className="secondary" onClick={() => setFormOpen(false)}>
              إلغاء
            </button>
          </div>
        </div>
      )}

      {cashiers.length === 0 ? (
        <div className="empty-inline">
          لا توجد حسابات كاشير بعد — اضغط «+ إضافة كاشير» لإنشاء أول حساب.
        </div>
      ) : (
        <div className="cashiers-list">
          {cashiers.map((c) => (
            <div className={"cashier-row" + (!c.enabled ? " is-disabled" : "")} key={c.id}>
              <div>
                <div className="flex items-center gap-2">
                  <Users size={15} />
                  <strong>{c.name}</strong>
                  <span className={"status-pill " + (c.enabled ? "is-ok" : "is-expired")}>
                    {c.enabled ? "مفعّل" : "معطّل"}
                  </span>
                </div>
                <small>
                  الصلاحيات:{" "}
                  {PERM_LABELS.filter((p) => c.permissions?.[p.key])
                    .map((p) => p.label.split(" ")[0])
                    .join(" • ") || "البيع فقط"}
                </small>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  className="mini-btn"
                  disabled={busy}
                  onClick={() => openEdit(c)}
                >
                  <Pencil size={13} />
                  تعديل
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  disabled={busy}
                  onClick={() => toggleEnabled(c)}
                >
                  {c.enabled ? "تعطيل" : "تفعيل"}
                </button>
                <button
                  type="button"
                  className="mini-btn is-danger-btn"
                  disabled={busy}
                  onClick={() => deleteAccount(c)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="recovery-box">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <strong>
            <KeyRound size={16} />
            مفتاح استعادة رمز الأدمن (Recovery Key)
          </strong>
          <span className={"status-pill " + (hasRecovery ? "is-ok" : "is-soon")}>
            {hasRecovery ? "مفعّل" : "غير مولّد بعد"}
          </span>
        </div>
        <small>
          يُستخدم محلياً من شاشة الدخول («نسيت رمز الأدمن؟») لإعادة تعيين كلمة
          مرور الأدمن مع توثيق العملية في سجل التدقيق.
        </small>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={handleRegenerateKey}
        >
          <RefreshCw size={16} />
          {hasRecovery ? "توليد مفتاح استعادة جديد" : "توليد مفتاح الاستعادة الآن"}
        </button>
        {revealedKey && (
          <div className="recovery-key-display">
            <code dir="ltr">{revealedKey}</code>
            <button
              type="button"
              className="mini-btn"
              onClick={async () => {
                const ok = await copyToClipboard(revealedKey);
                notify(
                  ok
                    ? "تم نسخ مفتاح الاستعادة"
                    : "تعذّر النسخ تلقائياً — حدّد المفتاح وانسخه يدوياً (Ctrl+C)",
                );
              }}
            >
              <Copy size={13} />
              نسخ
            </button>
            <small className="red">
              احفظ هذا المفتاح في مكان آمن الآن — لن يظهر كاملاً مرة أخرى بعد
              إغلاق الصفحة.
            </small>
          </div>
        )}
      </div>

      {auditLogs.length > 0 && (
        <details className="debt-tech-item">
          <summary>
            <ShieldAlert size={14} /> سجل تدقيق الحسابات والأمان ({auditLogs.length})
          </summary>
          <div className="debt-tech-body">
            {auditLogs.slice(0, 15).map((ev, i) => (
              <small key={i}>
                {dateText(ev.date)} • <b>{ev.user}</b> — {ev.details}
              </small>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
