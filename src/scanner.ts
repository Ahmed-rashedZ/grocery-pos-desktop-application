import { useLayoutEffect, useRef } from "react";
import { playScanBeep } from "./utils/stocktake";

type Scope = "page" | "return" | "product" | "purchase" | "quick" | "test" | "labels";
type Reader = (code: string) => boolean | void;
const readers = new Map<Scope, Reader>();

// The active overlay owns the scan. Never pass a scan through a dialog.
function scope(): Scope | undefined {
  const layers = document.querySelectorAll<HTMLElement>(".overlay");
  return layers.length ? layers[layers.length - 1].dataset.scan as Scope | undefined : "page";
}

export function useReader(name: Scope, enabled: boolean, read: Reader) {
  const current = useRef(read);
  useLayoutEffect(() => { current.current = read; });
  useLayoutEffect(() => {
    if (!enabled) return;
    const fn: Reader = code => current.current(code);
    readers.set(name, fn);
    return () => { if (readers.get(name) === fn) readers.delete(name); };
  }, [name, enabled]);
}

type Field = HTMLInputElement | HTMLTextAreaElement;
function restore(field: Field, value: string) {
  if (!field.isConnected || field.value === value) return;
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

export function useScanner(enabled: boolean, notify: (message: string) => void, known: (code: string) => boolean) {
  const isKnown = useRef(known);
  useLayoutEffect(() => { isKnown.current = known; });
  const alert = useRef(notify);
  useLayoutEffect(() => { alert.current = notify; });
  useLayoutEffect(() => {
    if (!enabled) return;
    let code = "", first = 0, last = 0, initial = "", prefixed = false;
    let field: Field | null = null;
    let startReader: Reader | undefined;
    function reset() {
      code = "";
      prefixed = false;
      field = null;
      initial = "";
      startReader = undefined;
    }
    function owner() {
      const name = scope();
      return name && readers.get(name);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Shift") return;
      const now = e.timeStamp;
      const target = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement ? e.target : null;
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey || target?.type === "password") return reset();
      const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (now - last > (prefixed ? 1500 : 180)) reset();
      // Optional F8 prefix lets a configured HID reader bypass typing entirely.
      if (e.key === "F8") {
        stop();
        reset();
        prefixed = true;
        startReader = owner();
        last = now;
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        const numeric = target && (target.type === "number" || ["numeric", "decimal"].includes(target.inputMode));
        const speed = (last - first) / Math.max(1, code.length - 1);
        const match = code.length >= 3 && isKnown.current(code);
        // Slow typing in money fields should keep normal Enter/Tab behaviour.
        const burst = code.length >= 4 && speed <= (numeric && code.length < 6 ? 30 : 65);
        const scan = prefixed || burst || match || (!target && !!code && e.key === "Enter");
        if (!scan) return reset();
        stop();
        const value = code;
        const read = startReader;
        const previous = field;
        const original = initial;
        reset();
        if (previous) restore(previous, original);
        if (!value || !read || owner() !== read) {
          playScanBeep("unknown");
          alert.current("تم تجاهل المسح لحماية البيانات. افتح شاشة الصنف أولاً.");
          return;
        }
        const accepted = read(value);
        // Stocktake uses its own sound preferences.
        if (accepted !== undefined) playScanBeep(accepted ? "found" : "unknown");
        return;
      }
      if (e.key.length !== 1 || !/^[!-~]$/.test(e.key)) return reset();
      if (target !== field && !prefixed && code) reset();
      if (!code) {
        first = now;
        if (!prefixed) {
          startReader = owner();
          field = target;
          initial = target?.value ?? "";
        }
      }
      if (prefixed) stop();
      last = now;
      code += e.key;
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
    };
  }, [enabled]);
}
