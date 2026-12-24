/**
 * Reliable offline-safe clipboard copy for Windows pywebview (WebView2) and browsers.
 * Prefers the native desktop Win32 clipboard API, then Clipboard API, then execCommand fallback.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  const value = String(text ?? "");
  if (!value) return false;

  // 1. Native desktop bridge (works reliably even in non-HTTPS WebView2 load_html)
  try {
    const bridge = (
      window as unknown as {
        pywebview?: { api?: { copy_text?: (t: string) => Promise<unknown> } };
      }
    ).pywebview?.api;
    if (bridge?.copy_text) {
      const res = await bridge.copy_text(value);
      if (res === true || (typeof res === "object" && res !== null && (res as { ok?: boolean }).ok)) {
        return true;
      }
    }
  } catch {
    // Fall through to browser methods
  }

  // 2. Modern Clipboard API
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to legacy textarea fallback
  }

  // 3. Legacy execCommand fallback
  try {
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, value.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
