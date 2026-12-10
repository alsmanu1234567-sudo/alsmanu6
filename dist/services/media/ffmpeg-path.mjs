// dist/services/media/ffmpeg-path.mjs
// ────────────────────────────────────────────────────────────────
// يحلّ مسار ثنائي ffmpeg بشكل يعمل على أي استضافة، مع تفضيل النسخة
// المثبتة في النظام لتوفير مساحة القرص (بعض الاستضافات تعطي 1GB فقط):
//   1. متغير البيئة FFMPEG_PATH (إن ضبطه المشغّل)
//   2. ffmpeg الموجود في PATH بالنظام (لا يستهلك مساحة إضافية)
//   3. حزمة ffmpeg-static المرفقة (احتياط لمنصة واحدة، ~80MB)
//
// ملاحظة: أُزيلت ffprobe-static تماماً (كانت 351MB وتملأ القرص) —
// نستخرج مدة الصوت من ffmpeg نفسه في audio-chunker.mjs.
//
// النتيجة تُخزَّن (cache) بعد أول حساب لتفادي إعادة الفحص لكل استدعاء.

import { existsSync } from "fs";
import { execFileSync } from "child_process";
import { createRequire } from "module";

let _ffmpegCached = null;

function _systemHasFfmpeg() {
  try {
    // "command -v" لا يحمّل الثنائي كاملاً، مجرد فحص وجوده في PATH
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

// createRequire أوثق من import() الديناميكي لحزم CJS التي تصدّر نصاً
// (ffmpeg-static يصدّر module.exports = "/path") — import() كان يفشل معها.
const _require = createRequire(import.meta.url);

function _tryRequirePath(mod) {
  try {
    const p = _require(mod);
    return typeof p === "string" ? p : (typeof p?.default === "string" ? p.default : null);
  } catch {
    return null;
  }
}

/**
 * يُعيد مسار ffmpeg القابل للتنفيذ.
 * @returns {Promise<string>}
 */
/**
 * [v8.98.2] 🔴 سبب «ffmpeg أُوقف بإشارة SIGSEGV» رغم إصلاح v8.97.9:
 *
 *   كان FFMPEG_PATH يُفحص **أولاً** ويُعاد كما هو بلا أي اختبار. وعلى هذه
 *   الاستضافة يشير إلى `ffmpeg-static`، وهذا الثنائي:
 *       -version       → يعمل ✅
 *       ترميز محلي    → يعمل ✅
 *       تنزيل من شبكة → **SIGSEGV** ✗  (googlevideo تحديداً)
 *   وقسم stream-dl كان يجرّب ويرفض، لكن dist/index.mjs يستدعي
 *   getFfmpegPath() هذه مباشرة **فتتجاوز كل ذلك** وتُرجع المعطوب.
 *
 *   الآن: نفس الاختبار الحقيقي هنا — فلا يُعاد ثنائي ينهار.
 */
const _rejected = new Set();
let _probeDone = false;

/**
 * الاختبار الحاسم: هل يفتح ffmpeg **مدخلاً عبر الشبكة** وينتج بيانات؟
 * الاختبار المحلي (lavfi) لا يكشف عطل ffmpeg-static — فهو ينجح محلياً
 * وينهار (SIGSEGV) على مدخلات googlevideo. لذا نجرّب مدخلاً حقيقياً من
 * الشبكة، ونقبل أيضاً النجاح الجزئي (يكفي أن يفتح المدخل ويبدأ الكتابة).
 */
function _opensNetworkInput(bin) {
  return new Promise((resolve) => {
    try {
      const { execFile } = _require("node:child_process");
      // مدخل HTTPS صغير وبسيط؛ ffmpeg يفكّ الحاوية ويبدأ البث.
      // حتى لو أخطأ في البنية لاحقاً، المهم ألا يُقتل بإشارة.
      execFile(bin, [
        "-hide_banner", "-loglevel", "error",
        "-user_agent", "Mozilla/5.0",
        "-i", "https://upload.wikimedia.org/wikipedia/commons/transcoded/c/c0/Big_Buck_Bunny_4K.webm/Big_Buck_Bunny_4K.webm.360p.vp9.webm",
        "-t", "1", "-c", "copy", "-f", "matroska", "pipe:1",
      ], { timeout: 25000, maxBuffer: 16 * 1024 * 1024, encoding: "buffer" }, (err, stdout, stderr) => {
        const sig = err && (err.signal || (err.killed ? "SIGKILL" : null));
        if (sig) return resolve({ ok: false, why: "signal:" + sig });
        if (stdout && stdout.length > 1000) return resolve({ ok: true, why: "bytes:" + stdout.length });
        // فشل شبكي عادي (403/شبكة محجوبة) — لا يثبت أن الثنائي معطوب، لكنه لا يُثبته سليماً
        return resolve({ ok: false, why: "no-data" });
      });
    } catch { resolve({ ok: false, why: "spawn-failed" }); }
  });
}

function _mergesLocally(bin) {
  return new Promise((resolve) => {
    try {
      const { execFile } = _require("node:child_process");
      execFile(bin, [
        "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc=d=1:s=320x240:r=25",
        "-f", "lavfi", "-i", "sine=d=1",
        "-c:v", "mpeg4", "-c:a", "aac",
        "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
      ], { timeout: 15000, maxBuffer: 32 * 1024 * 1024, encoding: "buffer" }, (err, stdout) => {
        resolve(!err && stdout && stdout.length > 1000);
      });
    } catch { resolve(false); }
  });
}

export async function getFfmpegPath() {
  if (_ffmpegCached) return _ffmpegCached;

  const candidates = [];
  // ① ffmpeg النظام — الأكثر موثوقية (اختُبر: 20MB دمجاً على هذه الاستضافة)
  if (_systemHasFfmpeg()) candidates.push("/usr/bin/ffmpeg");
  candidates.push("/usr/local/bin/ffmpeg");
  // ② متغيّر البيئة — يأتي **بعد** النظام لأنه قد يشير إلى ffmpeg-static المعطوب
  if (process.env.FFMPEG_PATH && existsSync(process.env.FFMPEG_PATH)) candidates.push(process.env.FFMPEG_PATH);
  // ③ ffmpeg-static المرفق (احتياط)
  const staticPath = _tryRequirePath("ffmpeg-static");
  if (staticPath && existsSync(staticPath)) candidates.push(staticPath);
  // ④ الاسم المجرّد
  candidates.push("ffmpeg");

  const unique = [...new Set(candidates)].filter((c) => !_rejected.has(c));
  for (const bin of unique) {
    // "ffmpeg" المجرّد يعتمد على PATH؛ نجرّبه مرة واحدة
    if (bin !== "ffmpeg" && !existsSync(bin)) { _rejected.add(bin); continue; }
    if (!(await _mergesLocally(bin))) { _rejected.add(bin); continue; }
    // ⚠️ الحاسم: بعض الثنائيات تنجح محلياً وتُقتل على الشبكة (ffmpeg-static)
    const net = await _opensNetworkInput(bin);
    if (!net.ok && /^signal:/.test(net.why)) {
      // قُتل بإشارة على مدخل شبكي ⇒ معطوب بذات العطل الذي رآه المستخدم
      _rejected.add(bin);
      continue;
    }
    _ffmpegCached = bin;
    _probeDone = true;
    return bin;
  }
  // لم ينجح أي اختبار — لا نُرجع المعطوب المعروف
  _ffmpegCached = existsSync("/usr/bin/ffmpeg") ? "/usr/bin/ffmpeg" : "ffmpeg";
  return _ffmpegCached;
}

/** مسار ffprobe المقابل — يُستخدم للتحقق قبل الإرسال */
export function ffprobeFor(ffmpegPath) {
  const p = String(ffmpegPath || "");
  if (p.includes("ffmpeg")) {
    const cand = p.replace(/ffmpeg(\.[a-z]+)?$/, "ffprobe$1");
    if (cand !== p && existsSync(cand)) return cand;
  }
  if (existsSync("/usr/bin/ffprobe")) return "/usr/bin/ffprobe";
  return null;
}
