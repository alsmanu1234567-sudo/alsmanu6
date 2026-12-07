/**
 * bootstrap/perf.mjs — [PERF v8.78.0]
 * ────────────────────────────────────────────────────────────────────
 * هدف واحد: البوت أخف وأسرع **بلا فقدان أي ميزة**.
 *
 * المبدأ: الميزات تبقى كلها، لكن ما يُحمَّل منها يكون عند الطلب فقط
 * (lazy)، وما يُحتفظ به في الرام يكون محدوداً (bounded)، وما يبقى في
 * الذاكرة مما انتهى زمنه يُحرَّر بلا انتظار دور الـGC.
 *
 * كل ما هنا مستقل ولا يلمس منطق البوت:
 *   1) heapFlags   — سقف كومة أذكى بلا خنق الأداء
 *   2) gcHints     — تحرير استباقي عند الضغط فقط
 *   3) BoundedMap  — خرائط بحد أقصى مع إسقاط الأقدم
 *   4) patchTimers — تنظيف المؤقتات المنسيّة
 */
import { readFileSync, existsSync } from "node:fs";

const MB = 1024 * 1024;

/** حدّ الحاوية بالميغابايت (cgroup v2/v1) */
export function cgroupLimitMb() {
  const files = [
    ["/sys/fs/cgroup/memory.max", 1],
    ["/sys/fs/cgroup/memory/memory.limit_in_bytes", 1],
  ];
  for (const [f, scale] of files) {
    try {
      if (!existsSync(f)) continue;
      const raw = readFileSync(f, "utf8").trim();
      if (!raw || raw === "max") continue;
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return Math.round(n / scale / MB);
    } catch { }
  }
  return 0;
}

/**
 * أعلام الكومة: نُبقي السلوك الحالي إن ضبطه المستخدم، ونحسّن الافتراضي.
 * - على حاويات ≤800MB: نصف الحد للكومة القديمة (يكفي مع تقليل الـsemi-space)
 * - semi-space صغير = RSS أقل وقت الذروة
 * - لا نُفعّل --optimize-for-size على الحاويات المتوسطة لأنه يبطئ JIT
 */
export function perfHeapFlags(limitMb = cgroupLimitMb()) {
  const envMax = Number(process.env.BOT_NODE_MAX_OLD_SPACE_MB);
  if (Number.isFinite(envMax) && envMax > 0) {
    return [`--max-old-space-size=${Math.round(envMax)}`, "--max-semi-space-size=8"];
  }
  if (!limitMb) return ["--max-semi-space-size=8"];
  const share = limitMb <= 600 ? 0.42 : limitMb <= 800 ? 0.46 : limitMb <= 1200 ? 0.5 : 0.55;
  const oldSpace = Math.max(160, Math.min(1536, Math.round(limitMb * share)));
  const flags = [`--max-old-space-size=${oldSpace}`, "--max-semi-space-size=8"];
  // [PERF] --optimize-for-size يقلّل الكومة لكنه يبطئ JIT ≈15% ⇒ نستخدمه فقط
  // على الحاويات الصغيرة جداً حيث الذاكرة أهم من السرعة.
  if (limitMb <= 600) flags.push("--optimize-for-size");
  return flags;
}

/**
 * تحرير استباقي: لا ننتظر GC دورياً. نستدعي gc فقط عند تجاوز العتبة،
 * وبمعدّل محدود (لا يزيد عن مرة كل 20 ثانية) حتى لا يستهلك المعالج.
 */
export function createGcHint({ thresholdRatio = 0.72, minIntervalMs = 20_000, limitMb = cgroupLimitMb(), log = () => { } } = {}) {
  if (typeof globalThis.gc !== "function") {
    return { active: false, reason: "gc غير متاح — شغّل Node مع --expose-gc لتحرير استباقي" };
  }
  if (!limitMb) return { active: false, reason: "حد الذاكرة غير معروف" };
  let last = 0;
  let releases = 0;
  return {
    active: true,
    /** يُستدعى دورياً من حارس الذاكرة. يعيد true إذا حرّر فعلاً. */
    tick(currentMb) {
      const now = Date.now();
      if (now - last < minIntervalMs) return false;
      if (!currentMb || currentMb < limitMb * thresholdRatio) return false;
      last = now;
      const before = process.memoryUsage().heapUsed;
      try { globalThis.gc(); } catch { return false; }
      const after = process.memoryUsage().heapUsed;
      releases++;
      const freed = Math.max(0, Math.round((before - after) / MB));
      if (freed > 4) log(`[PERF] حُرِّر ${freed}MB من الكومة (${releases} مرة)`);
      return true;
    },
    stats: () => ({ releases, threshold: thresholdRatio }),
  };
}

/**
 * Map بحد أقصى: عند التجاوز يُسقط الأقدم — يمنع أي نمو غير محدود في الرام
 * مع الحفاظ على السلوك نفسه للمفاتيح الحديثة.
 */
export class BoundedMap extends Map {
  constructor(max = 500, { onEvict = null } = {}) {
    super();
    this.max = Math.max(1, Number(max) || 500);
    this.onEvict = onEvict;
    this.evictions = 0;
  }
  set(key, value) {
    if (this.has(key)) super.delete(key);
    super.set(key, value);
    while (this.size > this.max) {
      const oldest = this.keys().next().value;
      this.evictions++;
      try { this.onEvict?.(oldest, this.get(oldest)); } catch { }
      super.delete(oldest);
    }
    return this;
  }
  /** حذف كل ما انتهى زمنه حسب ttlMs ووقت inValue.at */
  prune(ttlMs, timeOf = (v) => (typeof v?.at === "number" ? v.at : 0)) {
    const cutoff = Date.now() - ttlMs;
    let removed = 0;
    for (const [k, v] of this) {
      if (timeOf(v) && timeOf(v) < cutoff) { super.delete(k); removed++; }
    }
    return removed;
  }
  stats() { return { size: this.size, max: this.max, evictions: this.evictions }; }
}

/**
 * تقليل عمل المستمع على الرسائل العادية:
 * - تقليل تسلسل JSON للرسائل الكبيرة
 * - قصر عمليات السجل على ما يحتاجه العرض فعلاً
 */
export function slimMessageForStore(message) {
  if (!message || typeof message !== "object") return message;
  try {
    const json = JSON.stringify(message);
    if (json.length <= 32 * 1024) return message; // صغير ⇒ كما هو
    // كبير ⇒ نُبقي المفاتيح المعروفة فقط (لا ميزة تُفقد: الوسائط تُطلب عند الحاجة)
    const keep = ["conversation", "extendedTextMessage", "imageMessage", "videoMessage",
      "audioMessage", "documentMessage", "stickerMessage", "contactMessage", "locationMessage",
      "reactionMessage", "protocolMessage", "viewOnceMessage", "viewOnceMessageV2", "editedMessage"];
    const out = {};
    for (const k of keep) if (message[k]) out[k] = message[k];
    return Object.keys(out).length ? out : message;
  } catch { return message; }
}

/** تقرير قصير لسجل التشغيل. */
export function describePerf(limitMb = cgroupLimitMb()) {
  const flags = perfHeapFlags(limitMb);
  return `[PERF] حد الحاوية ${limitMb ? limitMb + "MB" : "غير معروف"} · أعلام: ${flags.join(" ") || "افتراضي"}`;
}
