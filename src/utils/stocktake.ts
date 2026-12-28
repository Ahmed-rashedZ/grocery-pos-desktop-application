import { formatQty, roundQty } from "./weight";

export type StocktakeStatus = "open" | "applied" | "cancelled";

export type UnknownBarcodeEntry = {
  code: string;
  count: number;
  lastBy: string;
  lastAt: string;
};

export type StocktakeHistoryEvent = {
  action: "first" | "add" | "replace" | "recount" | "recount_request";
  qty?: number | null;
  prevQty?: number | null;
  newQty?: number | null;
  by: string;
  role?: string;
  at: string;
  soldBetween?: number;
  salesBetweenCount?: number;
  returnedBetween?: number;
  stockDeltaBetween?: number;
  note?: string;
};

export type StocktakeApplySummary = {
  appliedCount: number;
  unchangedCount: number;
  skippedCount: number;
  uncountedCount: number;
  blockedCount: number;
  blocked?: {
    productId: number;
    name: string;
    reason: "deleted" | "hidden" | "negative";
    liveStock?: number;
    diff?: number;
    projectedStock?: number;
  }[];
  shortValue: number;
  overValue: number;
  netDiffValue: number;
  backupFileName?: string;
};

export type StocktakeSession = {
  id: number;
  status: StocktakeStatus;
  title: string;
  scope: "all" | "categories";
  categoryIds: number[];
  blind: boolean;
  createdBy: string;
  createdAt: string;
  appliedBy?: string | null;
  appliedAt?: string | null;
  cancelledBy?: string | null;
  cancelledAt?: string | null;
  note: string;
  unknownCount: number;
  unknownBarcodes?: UnknownBarcodeEntry[];
  applySummary?: StocktakeApplySummary | null;
  totalItems?: number;
  countedItems?: number;
  recountItems?: number;
};

export type StocktakeProgress = {
  total: number;
  counted: number;
  remaining: number;
  recount: number;
};

export type StocktakeCountLine = {
  id: number;
  sessionId: number;
  productId: number;
  name: string;
  code: string;
  categoryId: number;
  unit: "piece" | "weight";
  boxSize: number;
  counted: boolean;
  countedQty: number | null;
  recountRequested: boolean;
  recountNote: string;
  recountBy: string;
  recountAt: string;
  countedBy?: string | null;
  countedById?: number | null;
  countedByRole?: string | null;
  countedAt?: string | null;
  countRevision: string;
  history: StocktakeHistoryEvent[];
  unavailable: boolean;
  pic: string;
  // Present ONLY when blind === false
  systemQty?: number | null;
  diff?: number | null;
};

export type StocktakeReviewIssue = "deleted" | "hidden" | "negative" | "recount";

export type StocktakeReviewLine = {
  id: number;
  sessionId: number;
  productId: number;
  name: string;
  code: string;
  categoryId: number;
  unit: "piece" | "weight";
  boxSize: number;
  cost: number;
  counted: boolean;
  countedQty: number | null;
  systemQty: number | null;
  diff: number | null;
  diffValue: number;
  liveStock: number | null;
  projectedStock: number | null;
  category: "short" | "over" | "match" | "uncounted";
  recountRequested: boolean;
  recountNote: string;
  recountBy: string;
  recountAt: string;
  selected: boolean;
  canApply: boolean;
  issues: StocktakeReviewIssue[];
  countedBy?: string | null;
  countedAt?: string | null;
  countRevision: string;
  firstCountedAt?: string | null;
  soldAfterCount: number;
  hadAddBetweenSales: boolean;
  applied: boolean;
  appliedFrom: number | null;
  appliedTo: number | null;
  applyStatus: string | null;
  history: StocktakeHistoryEvent[];
};

export type StocktakeReviewSummary = {
  total: number;
  counted: number;
  shortCount: number;
  shortValue: number;
  overCount: number;
  overValue: number;
  netDiffValue: number;
  matchCount: number;
  uncountedCount: number;
  blockedCount: number;
  recountCount: number;
};

export function normalizeSearchText(input: string): string {
  return String(input || "")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatCountQty(
  qty: number | null | undefined,
  unit: "piece" | "weight",
  boxSize = 0,
): string {
  if (qty === null || qty === undefined || !Number.isFinite(qty)) return "—";
  if (unit === "weight") return formatQty(qty, "weight");
  const whole = Math.round(qty);
  if (boxSize > 1 && whole >= boxSize) {
    const boxes = Math.floor(whole / boxSize);
    const loose = whole % boxSize;
    return loose > 0
      ? `${whole} ق (${boxes} صندوق + ${loose})`
      : `${whole} ق (${boxes} صندوق)`;
  }
  return `${whole} قطعة`;
}

export function formatSignedQty(
  qty: number | null | undefined,
  unit: "piece" | "weight",
): string {
  if (qty === null || qty === undefined || !Number.isFinite(qty)) return "—";
  const prefix = qty > 0 ? "+" : "";
  if (unit === "weight") return `${prefix}${roundQty(qty).toFixed(3)} كجم`;
  return `${prefix}${Math.round(qty)}`;
}

export function formatSignedMoney(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const prefix = safe > 0 ? "+" : "";
  return `${prefix}${safe.toFixed(2)} د.ل`;
}

export function issueLabel(issue: StocktakeReviewIssue): string {
  switch (issue) {
    case "deleted":
      return "صنف محذوف";
    case "hidden":
      return "صنف مخفي";
    case "negative":
      return "نتيجة سالبة";
    case "recount":
      return "إعادة عدّ";
  }
}

export function applyStatusLabel(status: string | null): string {
  switch (status) {
    case "applied":
      return "معتمد";
    case "unchanged":
      return "مطابق";
    case "uncounted":
      return "غير معدود";
    case "skipped":
      return "غير محدد";
    case "blocked_deleted":
      return "محجوب (محذوف)";
    case "blocked_hidden":
      return "محجوب (مخفي)";
    case "blocked_negative":
      return "محجوب (سالب)";
    default:
      return "—";
  }
}

export function sessionStatusLabel(status: StocktakeStatus): string {
  switch (status) {
    case "open":
      return "مفتوحة";
    case "applied":
      return "معتمدة";
    case "cancelled":
      return "ملغاة";
  }
}

export function historyActionLabel(
  action: StocktakeHistoryEvent["action"],
): string {
  switch (action) {
    case "first":
      return "عدّة أولى";
    case "add":
      return "جمع";
    case "replace":
      return "تصحيح";
    case "recount":
      return "إعادة عدّ";
    case "recount_request":
      return "طلب إعادة عدّ";
  }
}

/**
 * Offline Web Audio API cues (zero dependencies, safe no-op if audio blocked).
 */
let audioCtx: AudioContext | null = null;
function getAudioCtx(): AudioContext | null {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch {
    return null;
  }
}

export function playScanBeep(kind: "found" | "saved" | "unknown"): void {
  const ctx = getAudioCtx();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    if (kind === "unknown") {
      // Distinct double low buzzer tone for unknown barcode
      [0, 0.16].forEach((offset) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(240, now + offset);
        osc.frequency.linearRampToValueAtTime(175, now + offset + 0.11);
        gain.gain.setValueAtTime(0.001, now + offset);
        gain.gain.linearRampToValueAtTime(0.14, now + offset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.13);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.14);
      });
    } else if (kind === "saved") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(1174, now + 0.055);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.14);
    } else {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(740, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.06, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.08);
    }
  } catch {
    // Audio playback is best-effort only
  }
}
