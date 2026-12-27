import { NumberPad, useDeviceLayout } from "./Touch";
import { useEffect, useState } from "react";
import { Delete, Globe, Keyboard, X, CornerDownLeft, Space } from "lucide-react";

type TargetInput = HTMLInputElement | HTMLTextAreaElement | null;

type KeyboardEventDetail = {
  target: HTMLInputElement | HTMLTextAreaElement;
  label?: string;
};

const OPEN_EVENT = "nivo-touch-kb-open";
const CLOSE_EVENT = "nivo-touch-kb-close";

/** Opens the global on-screen touch keyboard attached to a specific input element. */
export function openTouchKeyboard(
  target: HTMLInputElement | HTMLTextAreaElement | null,
  label?: string,
) {
  if (!target) return;
  target.focus();
  window.dispatchEvent(
    new CustomEvent<KeyboardEventDetail>(OPEN_EVENT, {
      detail: { target, label },
    }),
  );
}

/** Finds the closest input inside the button's parent search container and opens the keyboard. */
export function openKeyboardForSibling(
  btn: HTMLButtonElement | null,
  label?: string,
) {
  if (!btn) return;
  const scope =
    btn.closest(".search, .purchase-search-box, .pv2-search-bar, .searchrow, .filters, .analytics-search-row") ??
    btn.parentElement;
  const input = scope?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="date"]):not([disabled]), textarea:not([disabled])',
  );
  if (input) openTouchKeyboard(input, label);
}

export function TouchKeyboardButton({
  targetRef,
  label = "إظهار لوحة المفاتيح",
  className = "",
}: {
  targetRef?: { current: HTMLInputElement | HTMLTextAreaElement | null };
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={"touch-kb-trigger " + className}
      title={label}
      aria-label={label}
      onMouseDown={(e) => {
        // Keep focus from jumping unexpectedly when tapping
        e.preventDefault();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (targetRef?.current) {
          openTouchKeyboard(targetRef.current, label);
        } else {
          openKeyboardForSibling(e.currentTarget, label);
        }
      }}
    >
      <Keyboard size={20} />
    </button>
  );
}

const AR_ROWS: string[][] = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["ض", "ص", "ث", "ق", "ف", "غ", "ع", "ه", "خ", "ح", "ج"],
  ["ش", "س", "ي", "ب", "ل", "ا", "ت", "ن", "م", "ك", "ط"],
  ["ئ", "ء", "ؤ", "ر", "لا", "ى", "ة", "و", "ز", "ظ", "ذ"],
];

const EN_ROWS: string[][] = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l", "-"],
  ["z", "x", "c", "v", "b", "n", "m", ".", "/"],
];

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, nextVal: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, nextVal);
  else el.value = nextVal;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

export default function TouchKeyboard() {
  const layout = useDeviceLayout();
  const [draft, setDraft] = useState("");
  const [target, setTarget] = useState<TargetInput>(null);
  const [label, setLabel] = useState("لوحة المفاتيح اللمسية");
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [upper, setUpper] = useState(false);

  useEffect(() => {
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<KeyboardEventDetail>).detail;
      if (detail?.target) {
        const field = detail.target;
        setTarget(field);
        setDraft(field.type === "number" ? "" : field.value);
        const caption = field.labels?.[0]?.innerText.trim().split("\n")[0];
        setLabel(field.getAttribute("aria-label") || caption || field.placeholder || detail.label || "لوحة المفاتيح اللمسية");
      }
    };
    const onClose = () => setTarget(null);
    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener(CLOSE_EVENT, onClose);
    return () => {
      window.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener(CLOSE_EVENT, onClose);
    };
  }, []);

  useEffect(() => {
    // Programmatic focus (F2, scanner, opening a form) must never summon a keyboard.
    let candidate: TargetInput = null;
    let restore = () => {};
    function down(event: PointerEvent) {
      const el = event.target;
      if (!(el instanceof Element) || el.closest(".touch-kb-dock,.number-shield")) return;
      setTarget(null);
      restore();
      candidate = null;
      if (layout === "normal" || event.pointerType !== "touch" || el.closest("[data-tender]")) return;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) ||
          el.disabled || el.readOnly || !["text","search","password","email","url","tel","textarea","number"].includes(el.type)) return;
      candidate = el;
      const previous = el.getAttribute("inputmode");
      el.inputMode = "none";
      restore = () => {
        if (previous === null) el.removeAttribute("inputmode");
        else el.setAttribute("inputmode", previous);
        restore = () => {};
      };
    }
    function tap(event: MouseEvent) {
      if (candidate && candidate === event.target) openTouchKeyboard(candidate);
      candidate = null;
      restore();
    }
    function cancel() {
      candidate = null;
      restore();
    }
    function physical() {
      setTarget(null);
      cancel();
    }
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("click", tap, true);
    window.addEventListener("keydown", physical, true);
    return () => {
      cancel();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("click", tap, true);
      window.removeEventListener("keydown", physical, true);
    };
  }, [layout]);

  useEffect(() => {
    if (!target) return;
    const update = () => setDraft(target.value);
    const blur = () => setTarget(null);
    const observer = new MutationObserver(() => {
      if (!target.isConnected || target.disabled) setTarget(null);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    target.addEventListener("input", update);
    target.addEventListener("blur", blur);
    return () => {
      observer.disconnect();
      target.removeEventListener("input", update);
      target.removeEventListener("blur", blur);
    };
  }, [target]);

  if (!target) return null;

  if (target instanceof HTMLInputElement && target.type === "number") {
    const precision = target.step === "any" ? 6 : target.step.split(".")[1]?.length ?? 0;
    const onRight = target.getBoundingClientRect().left < window.innerWidth / 2;
    return <div className="number-shield" onMouseDown={e => e.preventDefault()}
      onClick={e => { if (e.target === e.currentTarget) setTarget(null); }}>
      <section role="dialog" aria-label={label} className={"number-dock" + (onRight ? " at-right" : "")}>
        <div className="heading">
          <strong>{label}</strong>
          <button type="button" aria-label="إلغاء الإدخال" onClick={() => setTarget(null)}><X/></button>
        </div>
        <div className="number-preview">
          <button type="button" onClick={() => setDraft("")}>مسح</button>
          <b dir="ltr">{draft || target.value || "0"}</b>
        </div>
        <NumberPad value={draft} onValue={setDraft} precision={precision}/>
        <button type="button" className="primary" onClick={() => {
          if (draft && target.isConnected) setNativeValue(target, draft.replace(/\.$/, ""));
          setTarget(null);
        }}>{draft ? "تطبيق القيمة" : "إغلاق دون تغيير"}</button>
      </section>
    </div>;
  }

  const insert = (txt: string) => {
    if (!target || !document.body.contains(target)) return setTarget(null);
    const val = target.value ?? "";
    const start = target.selectionStart ?? val.length;
    const end = target.selectionEnd ?? val.length;
    const ch = lang === "en" && upper ? txt.toUpperCase() : txt;
    const next = val.slice(0, start) + ch + val.slice(end);
    if (target.maxLength >= 0 && next.length > target.maxLength) return;
    setNativeValue(target, next);
    target.focus();
    const pos = start + ch.length;
    try {
      target.setSelectionRange(pos, pos);
    } catch {
      // Some input types don't support setSelectionRange
    }
  };

  const backspace = () => {
    if (!target || !document.body.contains(target)) return setTarget(null);
    const val = target.value ?? "";
    const start = target.selectionStart ?? val.length;
    const end = target.selectionEnd ?? val.length;
    let next = val;
    let pos = start;
    if (start !== end) {
      next = val.slice(0, start) + val.slice(end);
    } else if (start > 0) {
      next = val.slice(0, start - 1) + val.slice(end);
      pos = start - 1;
    }
    setNativeValue(target, next);
    target.focus();
    try {
      target.setSelectionRange(pos, pos);
    } catch {
      // Ignore
    }
  };

  const clearAll = () => {
    if (!target || !document.body.contains(target)) return setTarget(null);
    setNativeValue(target, "");
    target.focus();
  };

  const pressEnter = () => {
    if (!target || !document.body.contains(target)) return setTarget(null);
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
    );
    setTarget(null);
  };

  const rows = lang === "ar" ? AR_ROWS : EN_ROWS;

  return (
    <div
      className={"touch-kb-dock" + (target.getBoundingClientRect().top > window.innerHeight / 2 ? " at-top" : "")}
      role="dialog"
      aria-label="لوحة المفاتيح اللمسية"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="touch-kb-head">
        <span className="touch-kb-title">
          <Keyboard size={17} />
          <small>{label}</small>
          <b dir="auto">{target.type === "password" ? "•".repeat(draft.length) : draft}</b>
        </span>
        <div className="touch-kb-head-actions">
          <button
            type="button"
            className="touch-kb-chip"
            onClick={() => setLang((l) => (l === "ar" ? "en" : "ar"))}
          >
            <Globe size={15} />
            {lang === "ar" ? "EN" : "عربي"}
          </button>
          {lang === "en" && (
            <button
              type="button"
              className={"touch-kb-chip" + (upper ? " is-active" : "")}
              onClick={() => setUpper((u) => !u)}
            >
              ABC
            </button>
          )}
          <button type="button" className="touch-kb-chip is-danger" onClick={clearAll}>
            مسح الكل
          </button>
          <button
            type="button"
            className="touch-kb-close"
            onClick={() => setTarget(null)}
            aria-label="إغلاق لوحة المفاتيح"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="touch-kb-rows" dir={lang === "ar" ? "rtl" : "ltr"}>
        {rows.map((row, rIdx) => (
          <div className="touch-kb-row" key={rIdx}>
            {row.map((k) => (
              <button
                type="button"
                key={k}
                className={"touch-kb-key" + (rIdx === 0 ? " is-num" : "")}
                onClick={() => insert(k)}
              >
                {lang === "en" && upper ? k.toUpperCase() : k}
              </button>
            ))}
          </div>
        ))}
        <div className="touch-kb-row touch-kb-row-actions">
          <button type="button" className="touch-kb-key is-action" onClick={backspace}>
            <Delete size={20} />
            حذف
          </button>
          <button type="button" className="touch-kb-key is-space" onClick={() => insert(" ")}>
            <Space size={18} />
            مسافة
          </button>
          <button type="button" className="touch-kb-key is-enter" onClick={pressEnter}>
            <CornerDownLeft size={19} />
            بحث / تم
          </button>
        </div>
      </div>
    </div>
  );
}
