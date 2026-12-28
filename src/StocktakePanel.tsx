import PhoneStock from "./PhoneStock";
import { useReader } from "./scanner";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Eye,
  EyeOff,
  History,
  Layers,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Scale,
  ScanBarcode,
  Search,
  ShieldCheck,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  Store,
  api,
  dateText,
  desktop,
  getCategoryName,
  getStoreCategories,
  money,
} from "./data";
import { TouchKeyboardButton } from "./TouchKeyboard";
import { copyToClipboard } from "./utils/clipboard";
import {
  findProductByScaleCode,
  getScaleConfig,
  parseScaleBarcode,
  roundQty,
} from "./utils/weight";
import {
  StocktakeCountLine,
  StocktakeProgress,
  StocktakeReviewLine,
  StocktakeReviewSummary,
  StocktakeSession,
  applyStatusLabel,
  formatCountQty,
  formatSignedMoney,
  formatSignedQty,
  historyActionLabel,
  issueLabel,
  normalizeSearchText,
  playScanBeep,
  sessionStatusLabel,
} from "./utils/stocktake";

type Props = {
  db: Store;
  admin: boolean;
  user: string;
  onUpdateStore: (next: Store) => void;
  notify: (msg: string) => void;
};

type CountFilter = "all" | "remaining" | "counted" | "recount";
type ReviewFilter =
  | "all"
  | "short"
  | "over"
  | "match"
  | "uncounted"
  | "issues"
  | "recount";

const EMPTY_PROGRESS: StocktakeProgress = {
  total: 0,
  counted: 0,
  remaining: 0,
  recount: 0,
};

export default function StocktakePanel({
  db,
  admin,
  onUpdateStore,
  notify,
}: Props) {
  const [subTab, setSubTab] = useState<"count" | "review">("count");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Open session (Count tab)
  const [session, setSession] = useState<StocktakeSession | null>(null);
  const [lines, setLines] = useState<StocktakeCountLine[]>([]);
  const sessionCats = useMemo(() => new Set(lines.map(line => line.categoryId)), [lines]);
  const [progress, setProgress] = useState<StocktakeProgress>(EMPTY_PROGRESS);

  // Count filters & scanner
  const [barcode, setBarcode] = useState("");
  const [nameQuery, setNameQuery] = useState("");
  const [countFilter, setCountFilter] = useState<CountFilter>("all");
  const [unknownFlash, setUnknownFlash] = useState<string>("");
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Start session modal (Admin)
  const [startOpen, setStartOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newScope, setNewScope] = useState<"all" | "categories">("all");
  const [newCatIds, setNewCatIds] = useState<number[]>([]);
  const [newBlind, setNewBlind] = useState(true);
  const [newNote, setNewNote] = useState("");

  // Count item modal
  const [activeLine, setActiveLine] = useState<StocktakeCountLine | null>(null);
  const [countMode, setCountMode] = useState<"set" | "add" | "replace">("set");
  const [useBoxSplit, setUseBoxSplit] = useState(false);
  const [qtyInput, setQtyInput] = useState("");
  const [boxesInput, setBoxesInput] = useState("");
  const [looseInput, setLooseInput] = useState("");
  const [countNote, setCountNote] = useState("");
  const [countConflict, setCountConflict] = useState(false);
  const [countError, setCountError] = useState("");

  // Review tab (Admin)
  const [sessionsHistory, setSessionsHistory] = useState<StocktakeSession[]>([]);
  const [reviewSessionId, setReviewSessionId] = useState<number | null>(null);
  const [reviewSession, setReviewSession] = useState<StocktakeSession | null>(null);
  const [reviewLines, setReviewLines] = useState<StocktakeReviewLine[]>([]);
  const [reviewSummary, setReviewSummary] =
    useState<StocktakeReviewSummary | null>(null);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("all");
  const [reviewQuery, setReviewQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  // Review modals
  const [recountTarget, setRecountTarget] =
    useState<StocktakeReviewLine | null>(null);
  const [recountNoteInput, setRecountNoteInput] = useState("");
  const [historyTarget, setHistoryTarget] =
    useState<StocktakeReviewLine | null>(null);
  const [approval, setApproval] = useState<{
    sessionId: number;
    versions: Record<string, string>;
    count: number;
    value: number;
  } | null>(null);
  const [applyNote, setApplyNote] = useState("");
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [cancelNote, setCancelNote] = useState("");
  const [printing, setPrinting] = useState(false);

  const barcodeRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const reviewSearchRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  const boxesRef = useRef<HTMLInputElement>(null);
  const flashTimerRef = useRef<number>(0);

  const categories = getStoreCategories(db);
  const [phonesOpen, setPhonesOpen] = useState(false);
  const hasAnyModal = Boolean(
    phonesOpen || startOpen ||
      activeLine ||
      recountTarget ||
      historyTarget ||
      approval ||
      cancelConfirmOpen,
  );

  const focusBarcode = useCallback(() => {
    window.setTimeout(() => {
      if (subTab === "count" && !hasAnyModal) {
        barcodeRef.current?.focus();
      }
    }, 50);
  }, [subTab, hasAnyModal]);

  const notification = useRef(notify);
  notification.current = notify;
  const loadOverview = useCallback(async () => {
    if (!desktop) return;
    setLoading(true);
    try {
      const res = await api().get_stocktake_overview();
      if (!res?.ok) {
        notification.current(res?.error || "تعذّر تحميل بيانات الجرد");
        return;
      }
      setSession(res.session ?? null);
      setLines(Array.isArray(res.lines) ? res.lines : []);
      setProgress(res.progress ?? EMPTY_PROGRESS);
    } catch (err) {
      console.error("get_stocktake_overview failed:", err);
      notification.current("تعذّر الاتصال بقاعدة البيانات لتحميل الجرد");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadReview = useCallback(
    async (targetId?: number | null, keepSelection = false) => {
      if (!desktop || !admin) return;
      setLoading(true);
      try {
        const [histRes, revRes] = await Promise.all([
          api().list_stocktake_sessions(),
          api().get_stocktake_review(
            targetId !== undefined ? targetId : reviewSessionId,
          ),
        ]);
        if (histRes?.ok && Array.isArray(histRes.sessions)) {
          setSessionsHistory(histRes.sessions);
        }
        if (!revRes?.ok) {
          notify(revRes?.error || "تعذّر تحميل مراجعة الجرد");
          return;
        }
        const rs: StocktakeSession | null = revRes.session ?? null;
        const rl: StocktakeReviewLine[] = Array.isArray(revRes.lines)
          ? revRes.lines
          : [];
        setReviewSession(rs);
        setReviewSessionId(rs ? rs.id : null);
        setReviewLines(rl);
        setReviewSummary(revRes.summary ?? null);
        const sel = new Set<number>();
        for (const item of rl) {
          if (item.selected && item.canApply && !item.recountRequested) {
            sel.add(item.productId);
          }
        }
        setSelectedIds(previous => keepSelection
          ? new Set(rl.filter(item => item.canApply && !item.recountRequested && previous.has(item.productId))
              .map(item => item.productId))
          : sel);
      } catch (err) {
        console.error("get_stocktake_review failed:", err);
        notify("تعذّر تحميل بيانات مراجعة الجرد");
      } finally {
        setLoading(false);
      }
    },
    [admin, notify, reviewSessionId],
  );

  useEffect(() => {
    if (subTab === "review" && admin) {
      loadReview();
    } else if (subTab === "count") {
      loadOverview();
      // Only auto-focus barcode if the user is not currently typing in name search
      if (document.activeElement !== nameRef.current) {
        window.setTimeout(() => barcodeRef.current?.focus(), 60);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab, admin]);

  useEffect(() => {
    const onAfterPrint = () => {
      document.body.classList.remove("printing-stocktake");
      setPrinting(false);
    };
    window.addEventListener("afterprint", onAfterPrint);
    return () => {
      window.removeEventListener("afterprint", onAfterPrint);
      document.body.classList.remove("printing-stocktake");
      clearTimeout(flashTimerRef.current);
    };
  }, []);

  function openLineForCount(line: StocktakeCountLine, prefillQty?: string) {
    if (line.unavailable) {
      notify("هذا الصنف محذوف أو مخفي حالياً — راجع الأدمن");
      return;
    }
    setActiveLine(line);
    setCountConflict(false);
    setCountError("");
    setCountNote("");
    const needsChoice = line.counted && !line.recountRequested;
    setCountMode(needsChoice ? "set" : line.recountRequested ? "replace" : "set");
    const canBox = line.unit !== "weight" && line.boxSize > 1;
    setUseBoxSplit(canBox && !prefillQty);
    setQtyInput(prefillQty ?? "");
    setBoxesInput("");
    setLooseInput("");
    if (!needsChoice) {
      window.setTimeout(() => {
        if (canBox && !prefillQty) boxesRef.current?.focus();
        else qtyRef.current?.focus();
      }, 45);
    }
  }

  function closeCountModal(refocusScanner = true) {
    setActiveLine(null);
    setCountError("");
    setQtyInput("");
    setBoxesInput("");
    setLooseInput("");
    setCountNote("");
    if (refocusScanner) focusBarcode();
  }

  function chooseDuplicateMode(mode: "add" | "replace") {
    setCountMode(mode);
    setCountError("");
    setQtyInput("");
    setBoxesInput("");
    setLooseInput("");
    window.setTimeout(() => {
      if (useBoxSplit) boxesRef.current?.focus();
      else qtyRef.current?.focus();
    }, 40);
  }

  useReader("page", subTab === "count" && !!session && !hasAnyModal && !busy && !loading, code => {
    void handleBarcodeSubmit(code);
  });
  async function handleBarcodeSubmit(raw: string) {
    const code = raw.trim();
    setBarcode("");
    if (!code || !session) {
      focusBarcode();
      return;
    }
    // 1. Exact barcode match in current session lines
    const exact = lines.find((l) => l.code && l.code.trim() === code);
    if (exact) {
      if (soundEnabled) playScanBeep("found");
      openLineForCount(exact);
      return;
    }
    // 2. Scale barcode match if enabled in store config
    const scaleCfg = getScaleConfig(db);
    if (scaleCfg.enabled) {
      const parsed = parseScaleBarcode(code, scaleCfg);
      if (parsed) {
        const matchedProd = findProductByScaleCode(db.products, parsed.itemCode);
        if (matchedProd?.unit === "weight") {
          const inSession = lines.find((l) => l.productId === matchedProd.id);
          if (inSession) {
            if (soundEnabled) playScanBeep("found");
            openLineForCount(inSession, roundQty(parsed.weightKg).toFixed(3));
            return;
          }
        }
      }
    }
    // 3. Unknown barcode -> distinct alarm sound + log for admin
    if (soundEnabled) playScanBeep("unknown");
    setUnknownFlash(code);
    clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setUnknownFlash(""), 4500);
    notify(`باركود مجهول أو خارج الجلسة: ${code}`);
    try {
      const res = await api().record_unknown_barcode({
        sessionId: session.id,
        barcode: code,
      });
      if (res?.ok) {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                unknownCount: res.unknownCount ?? prev.unknownCount + 1,
                ...(res.unknownBarcodes
                  ? { unknownBarcodes: res.unknownBarcodes }
                  : {}),
              }
            : prev,
        );
      }
    } catch (err) {
      console.error("record_unknown_barcode failed:", err);
    } finally {
      focusBarcode();
    }
  }

  async function handleSaveCount() {
    if (!session || !activeLine || busy || countConflict) return;
    if (activeLine.counted && !activeLine.recountRequested && countMode === "set") {
      setCountError("اختر أولاً: تجمع على العدّة السابقة أم تصححها؟");
      return;
    }
    setCountError("");
    const payload: Record<string, unknown> = {
      sessionId: session.id,
      productId: activeLine.productId,
      countRevision: activeLine.countRevision,
      mode: activeLine.recountRequested ? "replace" : countMode,
      note: countNote.trim(),
    };
    const isWeight = activeLine.unit === "weight";
    if (!isWeight && useBoxSplit && activeLine.boxSize > 1) {
      const bStr = boxesInput.trim();
      const lStr = looseInput.trim();
      if (!bStr && !lStr) {
        setCountError("أدخل عدد الصناديق أو القطع الفرط");
        return;
      }
      const bNum = bStr ? Number(bStr) : 0;
      const lNum = lStr ? Number(lStr) : 0;
      if (
        !Number.isInteger(bNum) ||
        !Number.isInteger(lNum) ||
        bNum < 0 ||
        lNum < 0
      ) {
        setCountError("الصناديق والفرط يجب أن تكون أعداداً صحيحة (0 أو أكثر)");
        return;
      }
      payload.boxes = bNum;
      payload.loose = lNum;
    } else {
      const raw = qtyInput.trim();
      if (!raw) {
        setCountError("أدخل الكمية المعدودة");
        return;
      }
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        setCountError("أدخل كمية صحيحة (0 أو أكثر)");
        return;
      }
      if (isWeight) {
        if (Math.abs(num * 1000 - Math.round(num * 1000)) > 1e-5) {
          setCountError("الوزن يقبل حتى 3 خانات عشرية فقط (مثال: 1.250)");
          return;
        }
      } else if (!Number.isInteger(num)) {
        setCountError("هذا الصنف بالقطعة — أدخل رقماً صحيحاً");
        return;
      }
      if (num > 1_000_000) {
        setCountError("الكمية كبيرة جداً — تأكد من عدم مسح الباركود في حقل الكمية");
        return;
      }
      payload.qty = num;
    }

    setBusy(true);
    try {
      const res = await api().save_stocktake_count(payload);
      if (!res?.ok) {
        if (res?.conflict) {
          setCountConflict(true);
          setCountError(res.error);
          await loadOverview();
          return;
        }
        if (res?.needsChoice) {
          setCountMode("set");
          setCountError(res.message || "تم عدّ هذا الصنف سابقاً — تجمع أو تصحح؟");
          return;
        }
        setCountError(res?.error || "تعذّر حفظ العدّة");
        return;
      }
      const updatedLine: StocktakeCountLine = res.line;
      setLines((prev) =>
        prev.map((l) => (l.productId === updatedLine.productId ? updatedLine : l)),
      );
      if (res.progress) setProgress(res.progress);
      if (soundEnabled) playScanBeep("saved");
      if (res.action === "add") {
        const soldTxt =
          res.soldBetween && res.soldBetween > 0
            ? ` (احتُسب ${formatCountQty(res.soldBetween, updatedLine.unit)} مباعة بين العدّتين)`
            : "";
        notify(
          `${updatedLine.name}: الإجمالي ${formatCountQty(updatedLine.countedQty, updatedLine.unit, updatedLine.boxSize)}${soldTxt}`,
        );
      } else {
        notify(
          `${updatedLine.name}: ${formatCountQty(updatedLine.countedQty, updatedLine.unit, updatedLine.boxSize)}`,
        );
      }
      closeCountModal(true);
    } catch (err) {
      console.error("save_stocktake_count failed:", err);
      setCountError("حدث خطأ أثناء حفظ العدّة");
    } finally {
      setBusy(false);
    }
  }

  async function handleStartSession() {
    if (!admin || busy) return;
    if (newScope === "categories" && newCatIds.length === 0) {
      notify("اختر قسماً واحداً على الأقل أو اختر كل المحل");
      return;
    }
    setBusy(true);
    try {
      const res = await api().create_stocktake_session({
        title: newTitle.trim(),
        scope: newScope,
        categoryIds: newScope === "categories" ? newCatIds : [],
        blind: newBlind,
        note: newNote.trim(),
      });
      if (!res?.ok) {
        notify(res?.error || "تعذّر بدء جلسة الجرد");
        return;
      }
      setSession(res.session);
      setLines(Array.isArray(res.lines) ? res.lines : []);
      setProgress(res.progress ?? EMPTY_PROGRESS);
      setStartOpen(false);
      setNewTitle("");
      setNewScope("all");
      setNewCatIds([]);
      setNewBlind(true);
      setNewNote("");
      setSubTab("count");
      setCountFilter("all");
      setNameQuery("");
      notify(`تم بدء جلسة الجرد #${res.session.id}`);
      focusBarcode();
    } catch (err) {
      console.error("create_stocktake_session failed:", err);
      notify("حدث خطأ أثناء بدء الجلسة");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleBlind() {
    if (!admin || !session || busy) return;
    setBusy(true);
    try {
      const res = await api().set_stocktake_blind({
        sessionId: session.id,
        blind: !session.blind,
      });
      if (!res?.ok) {
        notify(res?.error || "تعذّر تغيير وضع الجرد الأعمى");
        return;
      }
      setSession(res.session);
      setLines(Array.isArray(res.lines) ? res.lines : []);
      setProgress(res.progress ?? EMPTY_PROGRESS);
      notify(
        res.session?.blind
          ? "تم تفعيل الجرد الأعمى"
          : "تم إظهار رصيد المنظومة في صفحة العدّ",
      );
    } catch (err) {
      console.error("set_stocktake_blind failed:", err);
      notify("حدث خطأ أثناء تغيير الإعداد");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleSelect(line: StocktakeReviewLine) {
    if (!reviewSession || reviewSession.status !== "open" || !line.canApply || line.recountRequested) return;
    const nextSelected = !selectedIds.has(line.productId);
    setSelectedIds((prev) => {
      const copy = new Set(prev);
      if (nextSelected) copy.add(line.productId);
      else copy.delete(line.productId);
      return copy;
    });
    try {
      const result = await api().toggle_stocktake_selection({
        sessionId: reviewSession.id,
        productIds: [line.productId],
        selected: nextSelected,
      });
      if (!result?.ok) {
        notify(result?.error || "تعذّر تحديد الأصناف");
        await loadReview(reviewSession.id);
      }
    } catch (err) {
      console.error("toggle_stocktake_selection failed:", err);
    }
  }

  async function handleBulkSelect(mode: "all" | "none") {
    if (!reviewSession || reviewSession.status !== "open") return;
    const eligible = reviewLines
      .filter((l) => l.canApply && !l.recountRequested)
      .map((l) => l.productId);
    if (!eligible.length) return;
    const next = mode === "all" ? new Set(eligible) : new Set<number>();
    setSelectedIds(next);
    try {
      const result = await api().toggle_stocktake_selection({
        sessionId: reviewSession.id,
        productIds: eligible,
        selected: mode === "all",
      });
      if (!result?.ok) {
        notify(result?.error || "تعذّر تحديد الأصناف");
        await loadReview(reviewSession.id);
      }
    } catch (err) {
      console.error("bulk toggle failed:", err);
    }
  }

  async function handleRequestRecount() {
    if (!reviewSession || !recountTarget || busy) return;
    setBusy(true);
    try {
      const res = await api().request_stocktake_recount({
        sessionId: reviewSession.id,
        productId: recountTarget.productId,
        countRevision: recountTarget.countRevision,
        note: recountNoteInput.trim(),
      });
      if (!res?.ok) {
        if (res?.conflict) {
          setRecountTarget(null);
          await loadReview(reviewSession.id);
        }
        notify(res?.error || "تعذّر طلب إعادة العدّ");
        return;
      }
      setRecountTarget(null);
      setRecountNoteInput("");
      notify("تم طلب إعادة العدّ وسيظهر الصنف في صفحة العدّ");
      await Promise.all([loadReview(reviewSession.id), loadOverview()]);
    } catch (err) {
      console.error("request_stocktake_recount failed:", err);
      notify("حدث خطأ أثناء طلب إعادة العدّ");
    } finally {
      setBusy(false);
    }
  }

  async function handleClearUnknown(code?: string) {
    if (!reviewSession || !admin) return;
    try {
      const res = await api().clear_unknown_barcode({
        sessionId: reviewSession.id,
        code,
      });
      if (!res?.ok) {
        notify(res?.error || "تعذّر تحديث قائمة الباركودات المجهولة");
        return;
      }
      const nextList = res.unknownBarcodes ?? [];
      const nextCnt = nextList.reduce(
        (acc: number, u: { count?: number }) => acc + (u.count || 1),
        0,
      );
      setReviewSession((prev) =>
        prev ? { ...prev, unknownBarcodes: nextList, unknownCount: nextCnt } : prev,
      );
      if (session && session.id === reviewSession.id) {
        setSession((prev) =>
          prev
            ? { ...prev, unknownBarcodes: nextList, unknownCount: nextCnt }
            : prev,
        );
      }
    } catch (err) {
      console.error("clear_unknown_barcode failed:", err);
    }
  }

  async function handleApplySession() {
    if (!reviewSession || !admin || busy || !approval || approval.sessionId !== reviewSession.id) return;
    const ids = Object.keys(approval.versions).map(Number);
    if (!ids.length) {
      notify("اختر صنفاً واحداً على الأقل للاعتماد");
      return;
    }
    setBusy(true);
    try {
      const res = await api().apply_stocktake_session({
        sessionId: reviewSession.id,
        productIds: ids,
        countRevisions: approval.versions,
        note: applyNote.trim(),
      });
      if (!res?.ok) {
        setApproval(null);
        if (res?.conflict) await loadReview(reviewSession.id);
        notify(res?.error || "تعذّر اعتماد جلسة الجرد");
        return;
      }
      if (res.state) onUpdateStore(res.state);
      setApproval(null);
      setApplyNote("");
      const sumInfo = res.summary;
      notify(
        `تم اعتماد الجلسة #${reviewSession.id} — تعديل ${sumInfo?.appliedCount ?? 0} صنف (نسخة أمان: ${res.backupFileName || "محفوظة"})`,
      );
      await Promise.all([loadOverview(), loadReview(reviewSession.id)]);
    } catch (err) {
      console.error("apply_stocktake_session failed:", err);
      notify("حدث خطأ أثناء اعتماد جلسة الجرد");
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelSession() {
    const targetId = reviewSession?.status === "open" ? reviewSession.id : session?.id;
    if (!targetId || !admin || busy) return;
    setBusy(true);
    try {
      const res = await api().cancel_stocktake_session({
        sessionId: targetId,
        note: cancelNote.trim(),
      });
      if (!res?.ok) {
        notify(res?.error || "تعذّر إلغاء الجلسة");
        return;
      }
      setCancelConfirmOpen(false);
      setCancelNote("");
      notify(`تم إلغاء جلسة الجرد #${targetId} دون تعديل أي رصيد`);
      await Promise.all([loadOverview(), loadReview(targetId)]);
    } catch (err) {
      console.error("cancel_stocktake_session failed:", err);
      notify("حدث خطأ أثناء إلغاء الجلسة");
    } finally {
      setBusy(false);
    }
  }

  function handlePrintReport() {
    if (!reviewSession) return;
    setPrinting(true);
    document.body.classList.add("printing-stocktake");
    window.setTimeout(() => {
      window.print();
      window.setTimeout(() => {
        document.body.classList.remove("printing-stocktake");
        setPrinting(false);
      }, 1500);
    }, 80);
  }

  const filteredCountLines = useMemo(() => {
    const term = normalizeSearchText(nameQuery);
    return lines.filter((l) => {
      if (countFilter === "remaining" && l.counted && !l.recountRequested) {
        return false;
      }
      if (countFilter === "counted" && (!l.counted || l.recountRequested)) {
        return false;
      }
      if (countFilter === "recount" && !l.recountRequested) return false;
      if (!term) return true;
      const normName = normalizeSearchText(l.name);
      const normCode = normalizeSearchText(l.code || "");
      const normCat = normalizeSearchText(getCategoryName(db, l.categoryId));
      return (
        normName.includes(term) ||
        normCode.includes(term) ||
        normCat.includes(term)
      );
    });
  }, [lines, countFilter, nameQuery, db]);

  const filteredReviewLines = useMemo(() => {
    const term = normalizeSearchText(reviewQuery);
    return reviewLines.filter((l) => {
      if (reviewFilter === "short" && l.category !== "short") return false;
      if (reviewFilter === "over" && l.category !== "over") return false;
      if (reviewFilter === "match" && l.category !== "match") return false;
      if (reviewFilter === "uncounted" && l.category !== "uncounted") return false;
      if (
        reviewFilter === "issues" &&
        !l.issues.some((i) => i === "deleted" || i === "hidden" || i === "negative")
      ) {
        return false;
      }
      if (reviewFilter === "recount" && !l.recountRequested) return false;
      if (!term) return true;
      return (
        normalizeSearchText(l.name).includes(term) ||
        normalizeSearchText(l.code || "").includes(term)
      );
    });
  }, [reviewLines, reviewFilter, reviewQuery]);

  const selectedStats = useMemo(() => {
    const versions: Record<string, string> = {};
    let count = 0;
    let value = 0;
    for (const l of reviewLines) {
      if (!l.canApply || l.recountRequested || !selectedIds.has(l.productId)) continue;
      versions[l.productId] = l.countRevision;
      count++;
      value += l.diffValue;
    }
    return { versions, count, value: Math.round(value * 100) / 100 };
  }, [reviewLines, selectedIds]);

  const issueLines = useMemo(
    () =>
      reviewLines.filter((l) =>
        l.issues.some(
          (i) =>
            i === "deleted" || i === "hidden" || i === "negative" || i === "recount",
        ),
      ),
    [reviewLines],
  );

  if (!desktop) {
    return (
      <div className="stk-empty">
        <ClipboardList size={40} />
        <h2>جلسة الجرد متاحة في نسخة سطح المكتب</h2>
        <p>تعتمد جلسة الجرد على قاعدة SQLite المحلية لضمان حفظ كل عدّة بأمان.</p>
      </div>
    );
  }

  const pct =
    progress.total > 0
      ? Math.round((progress.counted / progress.total) * 100)
      : 0;

  return (
    <div className="stk-root">
      {/* Top Toolbar */}
      <div className="stk-topbar">
        <div className="stk-tabs">
          <button
            type="button"
            className={"stk-tab" + (subTab === "count" ? " is-active" : "")}
            onClick={() => setSubTab("count")}
          >
            <ScanBarcode size={16} />
            <span>العدّ</span>
            {session && (
              <span className="stk-tab-count">
                {progress.counted}/{progress.total}
              </span>
            )}
          </button>
          {admin && (
            <button
              type="button"
              className={"stk-tab" + (subTab === "review" ? " is-active" : "")}
              onClick={() => setSubTab("review")}
            >
              <ClipboardList size={16} />
              <span>المراجعة والسجل</span>
              {session && session.unknownCount > 0 && (
                <span className="stk-tab-count is-warn">
                  {session.unknownCount}
                </span>
              )}
            </button>
          )}
        </div>

        <div className="stk-topbar-actions">
          {admin && session && <PhoneStock key={session.id} session={session.id}
            categories={categories.filter(c=>sessionCats.has(c.id))}
            open={phonesOpen} toggle={setPhonesOpen}
            refresh={()=>{void loadOverview(); if(subTab==="review") void loadReview(undefined,true)}}/>}
          {subTab === "count" && session && (
            <>
              <span
                className={
                  "stk-badge " + (session.blind ? "is-green" : "is-amber")
                }
              >
                {session.blind ? <EyeOff size={13} /> : <Eye size={13} />}
                <span>{session.blind ? "جرد أعمى" : "الرصيد ظاهر"}</span>
              </span>
              {admin && (
                <button
                  type="button"
                  className="stk-btn stk-btn-outline"
                  disabled={busy}
                  onClick={handleToggleBlind}
                >
                  {session.blind ? <Eye size={15} /> : <EyeOff size={15} />}
                  <span>{session.blind ? "إظهار الرصيد" : "إخفاء الرصيد"}</span>
                </button>
              )}
              <button
                type="button"
                className="stk-btn stk-btn-outline"
                onClick={() => setSoundEnabled((v) => !v)}
                title={soundEnabled ? "كتم صوت المسح" : "تشغيل صوت المسح"}
              >
                {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
                <span>{soundEnabled ? "الصوت" : "صامت"}</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="stk-btn stk-btn-outline"
            disabled={loading}
            onClick={() => (subTab === "count" ? loadOverview() : loadReview())}
          >
            <RefreshCw size={15} />
            <span>تحديث</span>
          </button>
          {admin && !session && (
            <button
              type="button"
              className="stk-btn stk-btn-primary"
              onClick={() => {
                setNewScope("all");
                setNewCatIds([]);
                setNewBlind(true);
                setNewTitle("");
                setNewNote("");
                setStartOpen(true);
              }}
            >
              <Plus size={16} />
              <span>بدء جلسة جديدة</span>
            </button>
          )}
        </div>
      </div>

      {/* === TAB 1: COUNTING === */}
      {subTab === "count" && (
        <>
          {!session ? (
            <div className="stk-empty">
              <div className="stk-empty-icon">
                <ClipboardList size={34} />
              </div>
              <h2>لا توجد جلسة جرد مفتوحة حالياً</h2>
              <p>
                {admin
                  ? "ابدأ جلسة لكل المحل أو لأقسام محددة. تُحفظ كل عدّة فوراً ويمكنك الخروج وإغلاق البرنامج والإكمال لاحقاً."
                  : "انتظر حتى يبدأ الأدمن جلسة جرد جديدة لتظهر لك الأصناف المطلوب عدّها."}
              </p>
              {admin && (
                <div className="stk-empty-actions">
                  <button
                    type="button"
                    className="stk-btn stk-btn-primary stk-btn-lg"
                    onClick={() => setStartOpen(true)}
                  >
                    <Plus size={18} />
                    <span>بدء جلسة جرد جديدة</span>
                  </button>
                  <button
                    type="button"
                    className="stk-btn stk-btn-outline stk-btn-lg"
                    onClick={() => setSubTab("review")}
                  >
                    <History size={17} />
                    <span>سجل الجلسات</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="stk-stack">
              {/* Session header + Progress + Filter pills */}
              <div className="stk-card stk-session-card">
                <div className="stk-session-top">
                  <div className="stk-session-info">
                    <div className="stk-session-title-row">
                      <strong>
                        جلسة #{session.id}
                        {session.title ? ` — ${session.title}` : ""}
                      </strong>
                      <span className="stk-badge is-green">مفتوحة</span>
                    </div>
                    <small>
                      النطاق:{" "}
                      {session.scope === "all"
                        ? "كل المحل"
                        : session.categoryIds
                            .map((cid) => getCategoryName(db, cid))
                            .join("، ")}
                      {" • "}
                      <bdi dir="ltr">{dateText(session.createdAt)}</bdi>
                      {" • "}
                      {session.createdBy}
                    </small>
                  </div>

                  <div className="stk-progress-box">
                    <div className="stk-progress-head">
                      <span>
                        انعدّ <b>{progress.counted}</b> من <b>{progress.total}</b>
                      </span>
                      <strong>{pct}%</strong>
                    </div>
                    <div className="stk-progress-track">
                      <div
                        className="stk-progress-fill"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="stk-filter-bar">
                  {(
                    [
                      ["all", "الكل", progress.total],
                      ["remaining", "مازال", progress.remaining],
                      ["counted", "تم", progress.counted],
                      ...(progress.recount > 0
                        ? ([["recount", "إعادة عدّ", progress.recount]] as const)
                        : []),
                    ] as const
                  ).map(([key, label, cnt]) => (
                    <button
                      key={key}
                      type="button"
                      className={
                        "stk-chip" + (countFilter === key ? " is-active" : "")
                      }
                      onClick={() => setCountFilter(key)}
                    >
                      <span>{label}</span>
                      <span className="stk-chip-num">{cnt}</span>
                    </button>
                  ))}
                  {session.unknownCount > 0 && (
                    <span className="stk-badge is-red stk-push-end">
                      <AlertTriangle size={13} />
                      <span>باركود مجهول: {session.unknownCount}</span>
                    </span>
                  )}
                </div>
              </div>

              {unknownFlash && (
                <div className="stk-alert is-red" role="alert">
                  <AlertTriangle size={18} />
                  <span>
                    باركود مجهول أو خارج هذه الجلسة:{" "}
                    <b dir="ltr">{unknownFlash}</b> — تم تسجيله في قائمة الأدمن
                  </span>
                </div>
              )}

              {/* Barcode + Name Search */}
              <div className="stk-search-grid">
                <form
                  className="stk-input-box is-scanner"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleBarcodeSubmit(barcode);
                  }}
                >
                  <ScanBarcode size={20} className="stk-input-icon" />
                  <input
                    ref={barcodeRef}
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    placeholder="امسح الباركود واضغط Enter..."
                    autoComplete="off"
                    inputMode="text"
                  />
                  {barcode && (
                    <button
                      type="button"
                      className="stk-icon-clear"
                      aria-label="مسح الباركود"
                      onClick={() => {
                        setBarcode("");
                        barcodeRef.current?.focus();
                      }}
                    >
                      <X size={15} />
                    </button>
                  )}
                  <button type="submit" className="stk-btn stk-btn-primary stk-btn-sm">
                    فتح
                  </button>
                </form>

                <div className="stk-input-box">
                  <Search size={18} className="stk-input-icon" />
                  <input
                    ref={nameRef}
                    value={nameQuery}
                    onChange={(e) => setNameQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (filteredCountLines.length === 1) {
                          openLineForCount(filteredCountLines[0]);
                        }
                      }
                    }}
                    placeholder="بحث بالاسم أو الكود أو القسم..."
                    autoComplete="off"
                  />
                  {nameQuery && (
                    <button
                      type="button"
                      className="stk-icon-clear"
                      aria-label="مسح البحث"
                      onClick={() => {
                        setNameQuery("");
                        nameRef.current?.focus();
                      }}
                    >
                      <X size={15} />
                    </button>
                  )}
                  <TouchKeyboardButton
                    targetRef={nameRef}
                    label="لوحة المفاتيح للبحث"
                  />
                </div>
              </div>

              {/* Count Items Table */}
              <div className="stk-table-card">
                <div className="stk-table-wrap">
                <table className="stk-table">
                  <thead>
                    <tr>
                      <th>الحالة</th>
                      <th>الصنف</th>
                      <th>القسم</th>
                      <th>المعدود</th>
                      {!session.blind && <th>رصيد المنظومة</th>}
                      {!session.blind && <th>الفرق</th>}
                      <th>العادّ / الوقت</th>
                      <th className="stk-col-action">الإجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCountLines.map((line) => {
                      const isDone = line.counted && !line.recountRequested;
                      return (
                        <tr
                          key={line.productId}
                          className={
                            line.unavailable
                              ? "stk-row-danger"
                              : line.recountRequested
                                ? "stk-row-warn"
                                : isDone
                                  ? "stk-row-done"
                                  : ""
                          }
                          onClick={() => openLineForCount(line)}
                          style={{ cursor: line.unavailable ? "default" : "pointer" }}
                        >
                          <td>
                            {line.unavailable ? (
                              <span className="stk-badge is-red">محذوف/مخفي</span>
                            ) : line.recountRequested ? (
                              <span className="stk-badge is-amber">
                                <RotateCcw size={12} />
                                <span>إعادة عدّ</span>
                              </span>
                            ) : isDone ? (
                              <span className="stk-badge is-green">
                                <CheckCircle2 size={13} />
                                <span>تم</span>
                              </span>
                            ) : (
                              <span className="stk-badge is-gray">مازال</span>
                            )}
                          </td>
                          <td>
                            <div className="stk-cell-main">
                              <div className="stk-cell-title">
                                <strong>{line.name}</strong>
                                {line.unit === "weight" && (
                                  <span className="stk-tag is-blue">
                                    <Scale size={11} />
                                    كجم
                                  </span>
                                )}
                                {line.unit !== "weight" && line.boxSize > 1 && (
                                  <span className="stk-tag is-teal">
                                    صندوق <bdi dir="ltr">×{line.boxSize}</bdi>
                                  </span>
                                )}
                              </div>
                              <small dir="ltr">
                                {line.code || "بدون باركود"}
                              </small>
                              {line.recountRequested && line.recountNote && (
                                <small className="stk-note-amber">
                                  ملاحظة الأدمن: {line.recountNote}
                                </small>
                              )}
                            </div>
                          </td>
                          <td>
                            <span className="stk-muted">
                              {getCategoryName(db, line.categoryId)}
                            </span>
                          </td>
                          <td>
                            {line.counted ? (
                              <div className="stk-cell-main">
                                <strong>
                                  {formatCountQty(
                                    line.countedQty,
                                    line.unit,
                                    line.boxSize,
                                  )}
                                </strong>
                                {line.history.length > 1 && (
                                  <small>{line.history.length} عدّات</small>
                                )}
                              </div>
                            ) : (
                              <span className="stk-muted">—</span>
                            )}
                          </td>
                          {!session.blind && (
                            <td>
                              {line.systemQty !== null &&
                              line.systemQty !== undefined ? (
                                <span>
                                  {formatCountQty(
                                    line.systemQty,
                                    line.unit,
                                    line.boxSize,
                                  )}
                                </span>
                              ) : (
                                <span className="stk-muted">—</span>
                              )}
                            </td>
                          )}
                          {!session.blind && (
                            <td>
                              {line.counted &&
                              line.diff !== null &&
                              line.diff !== undefined ? (
                                <span
                                  className={
                                    "stk-diff-pill " +
                                    (line.diff < 0
                                      ? "is-neg"
                                      : line.diff > 0
                                        ? "is-pos"
                                        : "is-zero")
                                  }
                                >
                                  {formatSignedQty(line.diff, line.unit)}
                                </span>
                              ) : (
                                <span className="stk-muted">—</span>
                              )}
                            </td>
                          )}
                          <td>
                            {line.countedBy ? (
                              <div className="stk-cell-main">
                                <span>{line.countedBy}</span>
                                {line.countedAt && (
                                  <small dir="ltr">
                                    {dateText(line.countedAt)}
                                  </small>
                                )}
                              </div>
                            ) : (
                              <span className="stk-muted">—</span>
                            )}
                          </td>
                          <td className="stk-col-action">
                            <button
                              type="button"
                              className={
                                "stk-btn " +
                                (isDone ? "stk-btn-outline" : "stk-btn-primary")
                              }
                              disabled={line.unavailable}
                              onClick={(e) => {
                                e.stopPropagation();
                                openLineForCount(line);
                              }}
                            >
                              {line.recountRequested
                                ? "إعادة العدّ"
                                : isDone
                                  ? "تعديل / جمع"
                                  : "عدّ"}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {!filteredCountLines.length && (
                      <tr>
                        <td
                          colSpan={session.blind ? 6 : 8}
                          className="stk-table-empty"
                        >
                          لا توجد أصناف مطابقة للبحث أو الفلتر الحالي.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* === TAB 2: REVIEW & HISTORY (ADMIN ONLY) === */}
      {subTab === "review" && admin && (
        <div className="stk-stack">
          {/* Review header bar */}
          <div className="stk-card stk-review-bar">
            <div className="stk-session-picker">
              <History size={16} />
              <span>الجلسة:</span>
              <select
                value={reviewSessionId ?? ""}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v) loadReview(v);
                }}
              >
                {sessionsHistory.length === 0 && (
                  <option value="">لا توجد جلسات بعد</option>
                )}
                {sessionsHistory.map((s) => (
                  <option key={s.id} value={s.id}>
                    #{s.id} {s.title ? `— ${s.title}` : ""} (
                    {sessionStatusLabel(s.status)}) • {dateText(s.createdAt)}
                  </option>
                ))}
              </select>
            </div>

            {reviewSession && (
              <div className="stk-review-actions">
                <button
                  type="button"
                  className="stk-btn stk-btn-outline"
                  onClick={handlePrintReport}
                  disabled={printing}
                >
                  <Printer size={15} />
                  <span>طباعة التقرير</span>
                </button>
                {reviewSession.status === "open" && (
                  <>
                    <button
                      type="button"
                      className="stk-btn stk-btn-danger-outline"
                      disabled={busy}
                      onClick={() => {
                        setCancelNote("");
                        setCancelConfirmOpen(true);
                      }}
                    >
                      <X size={15} />
                      <span>إلغاء الجلسة</span>
                    </button>
                    <button
                      type="button"
                      className="stk-btn stk-btn-primary"
                      disabled={busy || selectedStats.count === 0}
                      onClick={() => {
                        setApplyNote("");
                        setApproval({sessionId: reviewSession.id, ...selectedStats});
                      }}
                    >
                      <ShieldCheck size={16} />
                      <span>اعتماد المحدد ({selectedStats.count})</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {!reviewSession || !reviewSummary ? (
            <div className="stk-empty">
              <div className="stk-empty-icon">
                <History size={34} />
              </div>
              <h2>لا توجد جلسات جرد مسجلة بعد</h2>
              <p>عند بدء أول جلسة جرد ستظهر تفاصيل المراجعة والسجل هنا.</p>
            </div>
          ) : (
            <>
              {/* Closed/cancelled status banner */}
              {reviewSession.status !== "open" && (
                <div
                  className={
                    "stk-alert " +
                    (reviewSession.status === "applied" ? "is-green" : "is-red")
                  }
                >
                  <CheckCircle2 size={18} />
                  <span>
                    <strong>
                      جلسة #{reviewSession.id} —{" "}
                      {sessionStatusLabel(reviewSession.status)}
                    </strong>
                    {reviewSession.status === "applied" &&
                      reviewSession.appliedAt && (
                        <>
                          {" • "}بواسطة {reviewSession.appliedBy} في{" "}
                          <bdi dir="ltr">{dateText(reviewSession.appliedAt)}</bdi>
                          {reviewSession.applySummary?.backupFileName
                            ? ` • نسخة أمان: ${reviewSession.applySummary.backupFileName}`
                            : ""}
                        </>
                      )}
                    {reviewSession.status === "cancelled" &&
                      reviewSession.cancelledAt && (
                        <>
                          {" • "}بواسطة {reviewSession.cancelledBy} في{" "}
                          <bdi dir="ltr">{dateText(reviewSession.cancelledAt)}</bdi>
                          {reviewSession.note
                            ? ` • السبب: ${reviewSession.note}`
                            : ""}
                        </>
                      )}
                  </span>
                </div>
              )}

              {/* Summary KPIs — crisp 5-column equal cards */}
              <div className="stk-kpi-grid">
                <button
                  type="button"
                  className={
                    "stk-kpi" +
                    (reviewSummary.shortCount > 0 ? " is-red" : "") +
                    (reviewFilter === "short" ? " is-active" : "")
                  }
                  onClick={() => setReviewFilter("short")}
                >
                  <span className="stk-kpi-label">الناقص</span>
                  <strong className="stk-kpi-val">{reviewSummary.shortCount}</strong>
                  <small className="stk-text-red">
                    {formatSignedMoney(reviewSummary.shortValue)}
                  </small>
                </button>
                <button
                  type="button"
                  className={
                    "stk-kpi" +
                    (reviewSummary.overCount > 0 ? " is-green" : "") +
                    (reviewFilter === "over" ? " is-active" : "")
                  }
                  onClick={() => setReviewFilter("over")}
                >
                  <span className="stk-kpi-label">الزائد</span>
                  <strong className="stk-kpi-val">{reviewSummary.overCount}</strong>
                  <small className="stk-text-green">
                    {formatSignedMoney(reviewSummary.overValue)}
                  </small>
                </button>
                <button
                  type="button"
                  className={
                    "stk-kpi" + (reviewFilter === "match" ? " is-active" : "")
                  }
                  onClick={() => setReviewFilter("match")}
                >
                  <span className="stk-kpi-label">المطابق</span>
                  <strong className="stk-kpi-val">{reviewSummary.matchCount}</strong>
                  <small>بلا فرق</small>
                </button>
                <button
                  type="button"
                  className={
                    "stk-kpi" +
                    (reviewSummary.uncountedCount > 0 ? " is-amber" : "") +
                    (reviewFilter === "uncounted" ? " is-active" : "")
                  }
                  onClick={() => setReviewFilter("uncounted")}
                >
                  <span className="stk-kpi-label">غير المعدود</span>
                  <strong className="stk-kpi-val">
                    {reviewSummary.uncountedCount}
                  </strong>
                  <small>يبقى كما هو</small>
                </button>
                <div className="stk-kpi is-static">
                  <span className="stk-kpi-label">صافي الفرق (تكلفة)</span>
                  <strong
                    className={
                      "stk-kpi-val " +
                      (reviewSummary.netDiffValue < 0
                        ? "stk-text-red"
                        : reviewSummary.netDiffValue > 0
                          ? "stk-text-green"
                          : "")
                    }
                  >
                    {formatSignedMoney(reviewSummary.netDiffValue)}
                  </strong>
                  <small>
                    انعدّ {reviewSummary.counted} من {reviewSummary.total}
                  </small>
                </div>
              </div>

              {/* Issues banner */}
              {issueLines.length > 0 && reviewSession.status === "open" && (
                <div className="stk-alert is-amber">
                  <AlertTriangle size={18} />
                  <span>
                    <strong>
                      أصناف تحتاج مراجعة ({issueLines.length}) — لا تُعتمد تلقائياً:
                    </strong>
                    {reviewSummary.blockedCount > 0
                      ? ` ${reviewSummary.blockedCount} محجوب (سالب / محذوف / مخفي)`
                      : ""}
                    {reviewSummary.recountCount > 0
                      ? ` • ${reviewSummary.recountCount} بانتظار إعادة العدّ`
                      : ""}
                  </span>
                </div>
              )}

              {/* Unknown barcodes box */}
              {reviewSession.unknownBarcodes &&
                reviewSession.unknownBarcodes.length > 0 && (
                  <div className="stk-card stk-unknown-card">
                    <div className="stk-unknown-head">
                      <strong>
                        <AlertTriangle size={16} />
                        باركودات مجهولة ({reviewSession.unknownBarcodes.length})
                      </strong>
                      <button
                        type="button"
                        className="stk-btn stk-btn-outline stk-btn-sm"
                        onClick={() => handleClearUnknown()}
                      >
                        مسح الكل
                      </button>
                    </div>
                    <div className="stk-unknown-list">
                      {reviewSession.unknownBarcodes.map((u) => (
                        <div className="stk-unknown-tag" key={u.code}>
                          <b dir="ltr">{u.code}</b>
                          <small>
                            ×{u.count} • {u.lastBy}
                          </small>
                          <button
                            type="button"
                            className="stk-icon-btn"
                            title="نسخ"
                            onClick={async () => {
                              if (await copyToClipboard(u.code)) {
                                notify(`تم نسخ ${u.code}`);
                              }
                            }}
                          >
                            <Copy size={13} />
                          </button>
                          <button
                            type="button"
                            className="stk-icon-btn is-red"
                            title="حذف"
                            onClick={() => handleClearUnknown(u.code)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {/* Review search + filters + bulk select */}
              <div className="stk-card stk-review-controls">
                <div className="stk-input-box stk-review-search">
                  <Search size={17} className="stk-input-icon" />
                  <input
                    ref={reviewSearchRef}
                    value={reviewQuery}
                    onChange={(e) => setReviewQuery(e.target.value)}
                    placeholder="بحث بالاسم أو الباركود..."
                    autoComplete="off"
                  />
                  {reviewQuery && (
                    <button
                      type="button"
                      className="stk-icon-clear"
                      onClick={() => {
                        setReviewQuery("");
                        reviewSearchRef.current?.focus();
                      }}
                    >
                      <X size={15} />
                    </button>
                  )}
                  <TouchKeyboardButton
                    targetRef={reviewSearchRef}
                    label="لوحة المفاتيح"
                  />
                </div>

                <div className="stk-filter-bar">
                  {(
                    [
                      ["all", "الكل"],
                      ["short", "الناقص"],
                      ["over", "الزائد"],
                      ["match", "المطابق"],
                      ["uncounted", "غير معدود"],
                      ...(reviewSummary.blockedCount > 0
                        ? ([["issues", "محجوب"]] as const)
                        : []),
                      ...(reviewSummary.recountCount > 0
                        ? ([["recount", "إعادة عدّ"]] as const)
                        : []),
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      className={
                        "stk-chip" + (reviewFilter === k ? " is-active" : "")
                      }
                      onClick={() => setReviewFilter(k)}
                    >
                      <span>{lbl}</span>
                    </button>
                  ))}

                  {reviewSession.status === "open" && (
                    <div className="stk-bulk-btns">
                      <button
                        type="button"
                        className="stk-btn stk-btn-outline stk-btn-sm"
                        onClick={() => handleBulkSelect("all")}
                      >
                        تحديد الصالح
                      </button>
                      <button
                        type="button"
                        className="stk-btn stk-btn-outline stk-btn-sm"
                        onClick={() => handleBulkSelect("none")}
                      >
                        إلغاء التحديد
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Review Table */}
              <div className="stk-table-card">
                <div className="stk-table-wrap">
                <table className="stk-table">
                  <thead>
                    <tr>
                      {reviewSession.status === "open" && (
                        <th className="stk-col-check">اعتماد</th>
                      )}
                      <th>الصنف</th>
                      <th>المعدود</th>
                      <th>عند العدّ</th>
                      <th>الفرق</th>
                      <th>قيمة الفرق</th>
                      <th>
                        {reviewSession.status === "open"
                          ? "الحالي ← بعد"
                          : "قبل ← بعد"}
                      </th>
                      <th>الحالة / إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredReviewLines.map((line) => {
                      const hasBlock = line.issues.some(
                        (i) =>
                          i === "deleted" || i === "hidden" || i === "negative",
                      );
                      return (
                        <tr
                          key={line.productId}
                          className={
                            hasBlock
                              ? "stk-row-danger"
                              : line.recountRequested
                                ? "stk-row-warn"
                                : ""
                          }
                        >
                          {reviewSession.status === "open" && (
                            <td className="stk-col-check">
                              <input
                                type="checkbox"
                                className="stk-checkbox"
                                disabled={!line.canApply || line.recountRequested}
                                checked={selectedIds.has(line.productId)}
                                onChange={() => handleToggleSelect(line)}
                              />
                            </td>
                          )}
                          <td>
                            <div className="stk-cell-main">
                              <strong>{line.name}</strong>
                              <small>
                                <bdi dir="ltr">{line.code || "—"}</bdi> • تكلفة{" "}
                                {money(line.cost)}
                              </small>
                            </div>
                          </td>
                          <td>
                            {line.counted ? (
                              <div className="stk-cell-main">
                                <strong>
                                  {formatCountQty(
                                    line.countedQty,
                                    line.unit,
                                    line.boxSize,
                                  )}
                                </strong>
                                <small>
                                  {line.countedBy || "—"}
                                  {line.countedAt
                                    ? ` • ${dateText(line.countedAt)}`
                                    : ""}
                                </small>
                                {line.hadAddBetweenSales && (
                                  <span className="stk-tag is-amber">
                                    جُمِع مع بيع
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="stk-muted">—</span>
                            )}
                          </td>
                          <td>
                            {line.counted
                              ? formatCountQty(
                                  line.systemQty,
                                  line.unit,
                                  line.boxSize,
                                )
                              : "—"}
                          </td>
                          <td>
                            {line.counted ? (
                              <span
                                className={
                                  "stk-diff-pill " +
                                  ((line.diff ?? 0) < 0
                                    ? "is-neg"
                                    : (line.diff ?? 0) > 0
                                      ? "is-pos"
                                      : "is-zero")
                                }
                              >
                                {formatSignedQty(line.diff, line.unit)}
                              </span>
                            ) : (
                              <span className="stk-muted">—</span>
                            )}
                          </td>
                          <td>
                            {line.counted && line.diff !== 0 ? (
                              <strong
                                className={
                                  line.diffValue < 0
                                    ? "stk-text-red"
                                    : "stk-text-green"
                                }
                              >
                                {formatSignedMoney(line.diffValue)}
                              </strong>
                            ) : (
                              <span className="stk-muted">—</span>
                            )}
                          </td>
                          <td>
                            {reviewSession.status === "open" ? (
                              <div className="stk-cell-main">
                                <span>
                                  {line.liveStock !== null
                                    ? formatCountQty(
                                        line.liveStock,
                                        line.unit,
                                        line.boxSize,
                                      )
                                    : "محذوف"}
                                  {line.counted &&
                                    line.projectedStock !== null && (
                                      <>
                                        {" ← "}
                                        <b
                                          className={
                                            line.projectedStock < 0
                                              ? "stk-text-red"
                                              : ""
                                          }
                                        >
                                          {formatCountQty(
                                            line.projectedStock,
                                            line.unit,
                                            line.boxSize,
                                          )}
                                        </b>
                                      </>
                                    )}
                                </span>
                                {line.soldAfterCount > 0 && (
                                  <small className="stk-note-amber">
                                    بيع بعد العدّ:{" "}
                                    {formatCountQty(
                                      line.soldAfterCount,
                                      line.unit,
                                    )}
                                  </small>
                                )}
                              </div>
                            ) : line.applied ? (
                              <span>
                                {formatCountQty(line.appliedFrom, line.unit)} ←{" "}
                                <b>
                                  {formatCountQty(line.appliedTo, line.unit)}
                                </b>
                              </span>
                            ) : (
                              <span className="stk-muted">—</span>
                            )}
                          </td>
                          <td>
                            <div className="stk-cell-status">
                              <div className="stk-badge-row">
                                {reviewSession.status !== "open" ? (
                                  <span
                                    className={
                                      "stk-badge " +
                                      (line.applyStatus === "applied"
                                        ? "is-green"
                                        : line.applyStatus?.startsWith("blocked")
                                          ? "is-red"
                                          : "is-gray")
                                    }
                                  >
                                    {applyStatusLabel(line.applyStatus)}
                                  </span>
                                ) : line.issues.length > 0 ? (
                                  line.issues.map((iss) => (
                                    <span
                                      key={iss}
                                      className={
                                        "stk-badge " +
                                        (iss === "recount"
                                          ? "is-amber"
                                          : "is-red")
                                      }
                                    >
                                      {issueLabel(iss)}
                                    </span>
                                  ))
                                ) : (
                                  <span
                                    className={
                                      "stk-badge " +
                                      (line.category === "match"
                                        ? "is-green"
                                        : line.category === "uncounted"
                                          ? "is-gray"
                                          : line.category === "short"
                                            ? "is-red"
                                            : "is-amber")
                                    }
                                  >
                                    {line.category === "short"
                                      ? "ناقص"
                                      : line.category === "over"
                                        ? "زائد"
                                        : line.category === "match"
                                          ? "مطابق"
                                          : "غير معدود"}
                                  </span>
                                )}
                              </div>
                              <div className="stk-row-tools">
                                {reviewSession.status === "open" &&
                                  !line.issues.includes("deleted") &&
                                  !line.issues.includes("hidden") && (
                                    <button
                                      type="button"
                                      className="stk-btn stk-btn-outline stk-btn-xs"
                                      onClick={() => {
                                        setRecountTarget(line);
                                        setRecountNoteInput(
                                          line.recountNote || "",
                                        );
                                      }}
                                    >
                                      <RotateCcw size={12} />
                                      <span>إعادة عدّ</span>
                                    </button>
                                  )}
                                {line.history.length > 0 && (
                                  <button
                                    type="button"
                                    className="stk-btn stk-btn-outline stk-btn-xs"
                                    onClick={() => setHistoryTarget(line)}
                                  >
                                    <History size={12} />
                                    <span>السجل ({line.history.length})</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {!filteredReviewLines.length && (
                      <tr>
                        <td
                          colSpan={reviewSession.status === "open" ? 8 : 7}
                          className="stk-table-empty"
                        >
                          لا توجد أصناف مطابقة للفلتر الحالي.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                </div>
              </div>

              {/* Sessions History Table */}
              {sessionsHistory.length > 0 && (
                <div className="stk-card stk-history-card">
                  <div className="stk-card-head">
                    <h2>سجل جلسات الجرد ({sessionsHistory.length})</h2>
                  </div>
                  <div className="stk-table-wrap">
                    <table className="stk-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>العنوان / النطاق</th>
                          <th>الحالة</th>
                          <th>التقدم</th>
                          <th>تاريخ البدء</th>
                          <th>الإنهاء / صافي الفرق</th>
                          <th className="stk-col-action"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {sessionsHistory.map((s) => (
                          <tr
                            key={s.id}
                            className={
                              reviewSession.id === s.id ? "stk-row-selected" : ""
                            }
                          >
                            <td>#{s.id}</td>
                            <td>
                              <div className="stk-cell-main">
                                <strong>{s.title || "جلسة جرد"}</strong>
                                <small>
                                  {s.scope === "all"
                                    ? "كل المحل"
                                    : s.categoryIds
                                        .map((cid) => getCategoryName(db, cid))
                                        .join("، ")}
                                </small>
                              </div>
                            </td>
                            <td>
                              <span
                                className={
                                  "stk-badge " +
                                  (s.status === "applied"
                                    ? "is-green"
                                    : s.status === "open"
                                      ? "is-amber"
                                      : "is-gray")
                                }
                              >
                                {sessionStatusLabel(s.status)}
                              </span>
                            </td>
                            <td>
                              {s.countedItems ?? 0} / {s.totalItems ?? 0}
                            </td>
                            <td dir="ltr">{dateText(s.createdAt)}</td>
                            <td>
                              {s.status === "applied" && s.applySummary ? (
                                <div className="stk-cell-main">
                                  <strong
                                    className={
                                      s.applySummary.netDiffValue < 0
                                        ? "stk-text-red"
                                        : s.applySummary.netDiffValue > 0
                                          ? "stk-text-green"
                                          : ""
                                    }
                                  >
                                    {formatSignedMoney(
                                      s.applySummary.netDiffValue,
                                    )}
                                  </strong>
                                  <small>
                                    عدّل {s.applySummary.appliedCount} صنف
                                  </small>
                                </div>
                              ) : s.status === "cancelled" ? (
                                <small>ملغاة ({s.cancelledBy})</small>
                              ) : (
                                <small>مفتوحة</small>
                              )}
                            </td>
                            <td className="stk-col-action">
                              <button
                                type="button"
                                className="stk-btn stk-btn-outline stk-btn-sm"
                                onClick={() => loadReview(s.id)}
                              >
                                عرض
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* === DEDICATED PRINT REPORT === */}
      {reviewSession && reviewSummary && (
        <div className="stocktake-print-sheet" dir="rtl">
          <h1>
            تقرير جلسة الجرد #{reviewSession.id}
            {reviewSession.title ? ` — ${reviewSession.title}` : ""}
          </h1>
          <div className="st-print-meta">
            <span>اسم الفاتورة: {db.name || "NIVO"}</span>
            <span>الحالة: {sessionStatusLabel(reviewSession.status)}</span>
            <span>البدء: {dateText(reviewSession.createdAt)}</span>
            <span>بواسطة: {reviewSession.createdBy}</span>
            {reviewSession.appliedAt && (
              <span>
                الاعتماد: {dateText(reviewSession.appliedAt)} (
                {reviewSession.appliedBy})
              </span>
            )}
          </div>
          <div className="st-print-kpis">
            <span>
              المعدود: {reviewSummary.counted} / {reviewSummary.total}
            </span>
            <span>
              الناقص: {reviewSummary.shortCount} (
              {formatSignedMoney(reviewSummary.shortValue)})
            </span>
            <span>
              الزائد: {reviewSummary.overCount} (
              {formatSignedMoney(reviewSummary.overValue)})
            </span>
            <span>المطابق: {reviewSummary.matchCount}</span>
            <span>غير المعدود: {reviewSummary.uncountedCount}</span>
            <span>
              الصافي بالتكلفة: {formatSignedMoney(reviewSummary.netDiffValue)}
            </span>
          </div>
          <table>
            <thead>
              <tr>
                <th>الصنف</th>
                <th>الكود</th>
                <th>المعدود</th>
                <th>رصيد النظام</th>
                <th>الفرق</th>
                <th>القيمة (تكلفة)</th>
                <th>العادّ</th>
                <th>الحالة</th>
              </tr>
            </thead>
            <tbody>
              {reviewLines.map((l) => (
                <tr key={l.productId}>
                  <td>{l.name}</td>
                  <td>{l.code || "—"}</td>
                  <td>
                    {l.counted
                      ? formatCountQty(l.countedQty, l.unit, l.boxSize)
                      : "—"}
                  </td>
                  <td>
                    {l.counted
                      ? formatCountQty(l.systemQty, l.unit, l.boxSize)
                      : "—"}
                  </td>
                  <td>{l.counted ? formatSignedQty(l.diff, l.unit) : "—"}</td>
                  <td>
                    {l.counted && l.diff !== 0
                      ? formatSignedMoney(l.diffValue)
                      : "—"}
                  </td>
                  <td>{l.countedBy || "—"}</td>
                  <td>
                    {reviewSession.status === "open"
                      ? l.issues.length > 0
                        ? l.issues.map(issueLabel).join(" / ")
                        : l.category === "short"
                          ? "ناقص"
                          : l.category === "over"
                            ? "زائد"
                            : l.category === "match"
                              ? "مطابق"
                              : "غير معدود"
                      : applyStatusLabel(l.applyStatus)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* === MODAL: START SESSION === */}
      {startOpen && admin && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!busy && e.target === e.currentTarget) setStartOpen(false);
          }}
        >
          <form
            className="dialog dialog-medium"
            onSubmit={(e) => {
              e.preventDefault();
              handleStartSession();
            }}
          >
            <div className="heading">
              <h2>بدء جلسة جرد جديدة</h2>
              <button type="button" onClick={() => setStartOpen(false)}>
                <X />
              </button>
            </div>
            <label>
              عنوان الجلسة (اختياري)
              <input
                autoFocus
                placeholder="مثال: جرد نهاية الشهر، جرد المشروبات..."
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
            </label>
            <div className="shift-type-field">
              <span>نطاق الجرد</span>
              <div className="seg-group">
                <button
                  type="button"
                  className={newScope === "all" ? "is-active" : ""}
                  onClick={() => setNewScope("all")}
                >
                  كل المحل
                </button>
                <button
                  type="button"
                  className={newScope === "categories" ? "is-active" : ""}
                  onClick={() => setNewScope("categories")}
                >
                  أقسام محددة
                </button>
              </div>
            </div>
            {newScope === "categories" && (
              <div className="stk-cat-grid">
                {categories.map((c) => {
                  const checked = newCatIds.includes(c.id);
                  return (
                    <label key={c.id} className="check-row">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setNewCatIds((prev) =>
                            e.target.checked
                              ? [...prev, c.id]
                              : prev.filter((x) => x !== c.id),
                          );
                        }}
                      />
                      <span>{c.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
            <label className="check-row">
              <input
                type="checkbox"
                checked={newBlind}
                onChange={(e) => setNewBlind(e.target.checked)}
              />
              <span>
                <strong>جرد أعمى (موصى به)</strong> — إخفاء رصيد المنظومة عن صفحة
                العدّ
              </span>
            </label>
            <label>
              ملاحظات (اختياري)
              <input
                placeholder="تعليمات للعادّين..."
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
              />
            </label>
            <div className="stk-modal-footer">
              <button
                type="submit"
                className="stk-btn stk-btn-primary stk-btn-lg"
                disabled={busy}
              >
                <Check size={17} />
                <span>بدء الجلسة</span>
              </button>
              <button
                type="button"
                className="stk-btn stk-btn-outline stk-btn-lg"
                onClick={() => setStartOpen(false)}
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* === MODAL: COUNT ITEM === */}
      {activeLine && session && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!busy && e.target === e.currentTarget) closeCountModal(true);
          }}
        >
          <form
            className="dialog dialog-medium"
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveCount();
            }}
          >
            <div className="heading">
              <div className="stk-cell-main">
                <h2>{activeLine.name}</h2>
                <small>
                  <bdi dir="ltr">{activeLine.code || "بدون باركود"}</bdi> •{" "}
                  {activeLine.unit === "weight"
                    ? "بالوزن (كجم — 3 خانات عشرية)"
                    : activeLine.boxSize > 1
                      ? `قطعة / صندوق (×${activeLine.boxSize})`
                      : "قطع صحيحة"}
                </small>
              </div>
              <button type="button" onClick={() => closeCountModal(true)}>
                <X />
              </button>
            </div>

            {activeLine.recountRequested && (
              <div className="stk-alert is-red">
                <RotateCcw size={16} />
                <span>
                  <strong>طلب إعادة عدّ من الأدمن</strong>
                  {activeLine.recountNote ? `: ${activeLine.recountNote}` : ""}
                </span>
              </div>
            )}

            {!session.blind && activeLine.systemQty !== undefined && (
              <div className="stk-alert is-amber">
                <Eye size={16} />
                <span>
                  رصيد المنظومة:{" "}
                  <strong>
                    {formatCountQty(
                      activeLine.systemQty,
                      activeLine.unit,
                      activeLine.boxSize,
                    )}
                  </strong>
                </span>
              </div>
            )}

            {activeLine.counted && !activeLine.recountRequested && (
              <div className="stk-dup-box">
                <div className="stk-cell-main">
                  <strong>
                    انعدّ سابقاً:{" "}
                    {formatCountQty(
                      activeLine.countedQty,
                      activeLine.unit,
                      activeLine.boxSize,
                    )}
                  </strong>
                  <small>
                    بواسطة {activeLine.countedBy || "—"}
                    {activeLine.countedAt
                      ? ` • ${dateText(activeLine.countedAt)}`
                      : ""}
                  </small>
                </div>
                <p className="stk-dup-q">تجمع أو تصحح؟</p>
                <div className="stk-dup-grid">
                  <button
                    type="button"
                    className={
                      "stk-btn stk-btn-lg " +
                      (countMode === "add" ? "stk-btn-primary" : "stk-btn-outline")
                    }
                    onClick={() => chooseDuplicateMode("add")}
                  >
                    <Plus size={16} />
                    <span>تجمع على السابقة</span>
                  </button>
                  <button
                    type="button"
                    className={
                      "stk-btn stk-btn-lg " +
                      (countMode === "replace"
                        ? "stk-btn-primary"
                        : "stk-btn-outline")
                    }
                    onClick={() => chooseDuplicateMode("replace")}
                  >
                    <RotateCcw size={16} />
                    <span>تصحح (استبدال)</span>
                  </button>
                </div>
                {countMode === "add" && (
                  <small className="stk-text-green">
                    أدخل الكمية الإضافية فقط — تُحتسب المبيعات بين العدّتين تلقائياً.
                  </small>
                )}
              </div>
            )}

            {(!activeLine.counted ||
              activeLine.recountRequested ||
              countMode !== "set") && (
              <>
                {activeLine.unit !== "weight" && activeLine.boxSize > 1 && (
                  <div className="stk-mode-toggle">
                    <button
                      type="button"
                      className={
                        "stk-chip" + (useBoxSplit ? " is-active" : "")
                      }
                      onClick={() => {
                        setUseBoxSplit(true);
                        window.setTimeout(() => boxesRef.current?.focus(), 30);
                      }}
                    >
                      <Box size={15} />
                      <span>صناديق + فرط (×{activeLine.boxSize})</span>
                    </button>
                    <button
                      type="button"
                      className={
                        "stk-chip" + (!useBoxSplit ? " is-active" : "")
                      }
                      onClick={() => {
                        setUseBoxSplit(false);
                        window.setTimeout(() => qtyRef.current?.focus(), 30);
                      }}
                    >
                      <Layers size={15} />
                      <span>إجمالي القطع</span>
                    </button>
                  </div>
                )}

                {activeLine.unit !== "weight" &&
                activeLine.boxSize > 1 &&
                useBoxSplit ? (
                  <div className="grid-2">
                    <label>
                      {countMode === "add" ? "صناديق إضافية" : "عدد الصناديق"}
                      <input
                        ref={boxesRef}
                        type="number"
                        min="0"
                        step="1"
                        inputMode="numeric"
                        placeholder="0"
                        value={boxesInput}
                        onChange={(e) => setBoxesInput(e.target.value)}
                      />
                    </label>
                    <label>
                      {countMode === "add" ? "قطع فرط إضافية" : "قطع فرط"}
                      <input
                        type="number"
                        min="0"
                        step="1"
                        inputMode="numeric"
                        placeholder="0"
                        value={looseInput}
                        onChange={(e) => setLooseInput(e.target.value)}
                      />
                    </label>
                    <div className="stk-box-sum" style={{ gridColumn: "1 / -1" }}>
                      المجموع:{" "}
                      <strong>
                        {Math.max(0, parseInt(boxesInput || "0", 10) || 0) *
                          activeLine.boxSize +
                          Math.max(0, parseInt(looseInput || "0", 10) || 0)}{" "}
                        قطعة
                      </strong>
                      {countMode === "add" && activeLine.countedQty !== null && (
                        <span>
                          {" "}
                          (بعد الجمع:{" "}
                          {Math.round(activeLine.countedQty) +
                            Math.max(0, parseInt(boxesInput || "0", 10) || 0) *
                              activeLine.boxSize +
                            Math.max(0, parseInt(looseInput || "0", 10) || 0)}{" "}
                          قطعة)
                        </span>
                      )}
                    </div>
                  </div>
                ) : (
                  <label>
                    {activeLine.unit === "weight"
                      ? countMode === "add"
                        ? "الوزن الإضافي (كجم — 3 خانات عشرية)"
                        : "الوزن الفعلي (كجم — 3 خانات عشرية)"
                      : countMode === "add"
                        ? "الكمية الإضافية (قطع صحيحة)"
                        : "الكمية المعدودة (قطع صحيحة)"}
                    <input
                      ref={qtyRef}
                      type="number"
                      min="0"
                      step={activeLine.unit === "weight" ? "0.001" : "1"}
                      inputMode={
                        activeLine.unit === "weight" ? "decimal" : "numeric"
                      }
                      placeholder={
                        activeLine.unit === "weight" ? "مثال: 1.250" : "0"
                      }
                      value={qtyInput}
                      onChange={(e) => setQtyInput(e.target.value)}
                    />
                  </label>
                )}

                <label>
                  ملاحظة (اختياري)
                  <input
                    placeholder="مثال: رف علوي / مخزن..."
                    value={countNote}
                    onChange={(e) => setCountNote(e.target.value)}
                  />
                </label>
              </>
            )}

            {countError && <div className="stk-alert is-red">{countError}</div>}

            <div className="stk-modal-footer">
              <button
                type="submit"
                className="stk-btn stk-btn-primary stk-btn-lg"
                disabled={
                  busy || countConflict ||
                  (activeLine.counted &&
                    !activeLine.recountRequested &&
                    countMode === "set")
                }
              >
                <Check size={17} />
                <span>
                  {countMode === "add"
                    ? "جمع وحفظ"
                    : countMode === "replace"
                      ? "تصحيح وحفظ"
                      : "حفظ العدّة"}
                </span>
              </button>
              <button
                type="button"
                className="stk-btn stk-btn-outline stk-btn-lg"
                onClick={() => closeCountModal(true)}
              >
                {countConflict ? "الرجوع للقائمة المحدّثة" : "إلغاء"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* === MODAL: REQUEST RECOUNT === */}
      {recountTarget && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!busy && e.target === e.currentTarget) setRecountTarget(null);
          }}
        >
          <form
            className="dialog"
            onSubmit={(e) => {
              e.preventDefault();
              handleRequestRecount();
            }}
          >
            <div className="heading">
              <h2>طلب إعادة عدّ: {recountTarget.name}</h2>
              <button type="button" onClick={() => setRecountTarget(null)}>
                <X />
              </button>
            </div>
            <label>
              ملاحظة للعادّ (اختياري)
              <input
                autoFocus
                placeholder="مثال: تأكد من الرف الخلفي..."
                value={recountNoteInput}
                onChange={(e) => setRecountNoteInput(e.target.value)}
              />
            </label>
            <div className="stk-modal-footer">
              <button
                type="submit"
                className="stk-btn stk-btn-primary stk-btn-lg"
                disabled={busy}
              >
                <RotateCcw size={16} />
                <span>إرسال الطلب</span>
              </button>
              <button
                type="button"
                className="stk-btn stk-btn-outline stk-btn-lg"
                onClick={() => setRecountTarget(null)}
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* === MODAL: LINE HISTORY === */}
      {historyTarget && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setHistoryTarget(null);
          }}
        >
          <div className="dialog dialog-medium">
            <div className="heading">
              <h2>سجل العدّات: {historyTarget.name}</h2>
              <button type="button" onClick={() => setHistoryTarget(null)}>
                <X />
              </button>
            </div>
            <div className="stk-history-list">
              {historyTarget.history.map((ev, i) => (
                <div className="stk-history-row" key={i}>
                  <div className="stk-history-top">
                    <strong>{historyActionLabel(ev.action)}</strong>
                    <small dir="ltr">{dateText(ev.at)}</small>
                  </div>
                  <small>بواسطة: {ev.by}</small>
                  {ev.action !== "recount_request" && (
                    <span>
                      الكمية:{" "}
                      {formatCountQty(
                        ev.qty ?? null,
                        historyTarget.unit,
                        historyTarget.boxSize,
                      )}{" "}
                      ← الإجمالي:{" "}
                      <b>
                        {formatCountQty(
                          ev.newQty ?? null,
                          historyTarget.unit,
                          historyTarget.boxSize,
                        )}
                      </b>
                    </span>
                  )}
                  {ev.action === "add" && (
                    <small>
                      مبيعات بين العدّتين:{" "}
                      {formatCountQty(ev.soldBetween ?? 0, historyTarget.unit)}
                      {ev.returnedBetween
                        ? ` • مرتجعات: ${formatCountQty(ev.returnedBetween, historyTarget.unit)}`
                        : ""}
                      {ev.stockDeltaBetween
                        ? ` • تغيّر المنظومة: ${formatSignedQty(ev.stockDeltaBetween, historyTarget.unit)}`
                        : ""}
                    </small>
                  )}
                  {ev.note && <small>ملاحظة: {ev.note}</small>}
                </div>
              ))}
            </div>
            <div className="stk-modal-footer">
              <button
                type="button"
                className="stk-btn stk-btn-outline stk-btn-lg"
                onClick={() => setHistoryTarget(null)}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* === MODAL: CONFIRM APPLY === */}
      {approval && reviewSession && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!busy && e.target === e.currentTarget) setApproval(null);
          }}
        >
          <form
            className="dialog dialog-medium"
            onSubmit={(e) => {
              e.preventDefault();
              handleApplySession();
            }}
          >
            <div className="heading">
              <h2>تأكيد اعتماد الجلسة #{reviewSession.id}</h2>
              <button type="button" onClick={() => setApproval(null)}>
                <X />
              </button>
            </div>
            <div className="stk-alert is-green">
              <ShieldCheck size={17} />
              <span>
                تُؤخذ <strong>نسخة احتياطية تلقائية</strong> أولاً؛ إذا فشلت لن
                يتغير أي رصيد.
              </span>
            </div>
            {!!reviewSummary?.recountCount && (
              <div className="stk-alert is-red">
                بانتظار إعادة العدّ ({reviewSummary.recountCount}). اعتماد بقية الأصناف يغلق الجلسة دون تعديل هذه الأصناف.
              </div>
            )}
            <div className="stk-apply-grid">
              <div>
                <small>الأصناف المحددة</small>
                <strong>{approval.count} صنف</strong>
              </div>
              <div>
                <small>صافي الفرق بالتكلفة</small>
                <strong
                  className={
                    approval.value < 0
                      ? "stk-text-red"
                      : approval.value > 0
                        ? "stk-text-green"
                        : ""
                  }
                >
                  {formatSignedMoney(approval.value)}
                </strong>
              </div>
            </div>
            <small>
              • المعادلة: <strong>الرصيد الجديد = الرصيد الحالي + الفرق</strong>{" "}
              (المبيعات أثناء الجرد محفوظة).
              <br />• غير المعدود وغير المحدد والمحجوب لا يتغير أبداً.
            </small>
            <label>
              ملاحظة الاعتماد (اختياري)
              <input
                placeholder="مثال: جرد شهري معتمد..."
                value={applyNote}
                onChange={(e) => setApplyNote(e.target.value)}
              />
            </label>
            <div className="stk-modal-footer">
              <button
                type="submit"
                className="stk-btn stk-btn-primary stk-btn-lg"
                disabled={busy}
              >
                <ShieldCheck size={17} />
                <span>تأكيد الاعتماد</span>
              </button>
              <button
                type="button"
                className="stk-btn stk-btn-outline stk-btn-lg"
                onClick={() => setApproval(null)}
              >
                رجوع
              </button>
            </div>
          </form>
        </div>
      )}

      {/* === MODAL: CONFIRM CANCEL === */}
      {cancelConfirmOpen && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (!busy && e.target === e.currentTarget)
              setCancelConfirmOpen(false);
          }}
        >
          <form
            className="dialog"
            onSubmit={(e) => {
              e.preventDefault();
              handleCancelSession();
            }}
          >
            <div className="heading">
              <h2>إلغاء جلسة الجرد؟</h2>
              <button type="button" onClick={() => setCancelConfirmOpen(false)}>
                <X />
              </button>
            </div>
            <small>
              لن يتغير أي رصيد في المخزون، وستُحفظ الجلسة في السجل كملغاة.
            </small>
            <label>
              سبب الإلغاء (اختياري)
              <input
                value={cancelNote}
                onChange={(e) => setCancelNote(e.target.value)}
                placeholder="مثال: إعادة الجرد لاحقاً..."
              />
            </label>
            <div className="stk-modal-footer">
              <button
                type="submit"
                className="stk-btn stk-btn-danger stk-btn-lg"
                disabled={busy}
              >
                تأكيد الإلغاء
              </button>
              <button
                type="button"
                className="stk-btn stk-btn-outline stk-btn-lg"
                onClick={() => setCancelConfirmOpen(false)}
              >
                رجوع
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
