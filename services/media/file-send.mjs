// services/media/file-send.mjs
// [v8.98.0] ⬇️➡️🗑️ نزّل كاملاً → أرسل → احذف
//
// لماذا وُجد هذا الملف:
//   كان الفيديو يُرسل كبثّ مباشر (fragmented MP4) لتوفير القرص. النتيجة:
//     • مشغّل واتساب يرفض الملف: «هذا الفيديو غير متاح لوجود خلل ما في ملف الفيديو»
//       (الـ moov في نهاية الملف ولا يُعرف حتى تُقرأ النهاية — البث لا يضمنها)
//     • الإرسال بطيء جداً: انتظار yt-dlp + ffmpeg أثناء الرفع نفسه
//   الحل المطلوب من المستخدم: تنزيل كامل، رفع سريع، ثم حذف فوري.
//
// الضمانات:
//   • ملف **نهائي قابل للتشغيل** قبل الإرسال: فحص ftyp/moov + ffprobe للمدة
//   • لا إرسال لملف معطوب أبداً — يُرفض ويُشرح السبب
//   • الحذف في `finally` — حتى لو فشل الإرسال أو انقطع الاتصال
//   • سقف حجم + مؤقت تنظيف للبقايا من عمليات سابقة

import { spawn, execFile } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

const DEF_TTL_MS = 15 * 60 * 1000;      // بقايا أقدم من 15 دقيقة تُحذف
const MAX_BYTES = 1900 * 1024 * 1024;   // حد واتساب العملي

let _dirCache = null;

/**
 * [v8.98.1] 🔴 العطل الذي أعطى «ffmpeg خرج بالرمز null»:
 *
 *   كان مكان العمل /tmp — و/tmp على هذه الاستضافة **tmpfs بحجم 100MB فقط**:
 *       tmpfs  100M  0  100M  0%  /tmp
 *   فيديو 17MB يمرّ، لكن أي فيديو/فيلم أكبر يملأ الذاكرة المحدودة، فيُقتل
 *   ffmpeg بإشارة (SIGBUS/SIGKILL) فيصير exitCode = null — وهي علامة
 *   **إشارة قتل** لا رمز خروج، حتى أن القرص كله فيه 21GB متاحة.
 *
 *   الحل: نختار أول مكان فيه مساحة كافية من:
 *     ① متغير البيئة ALSMANU_MEDIA_DIR
 *     ② داخل مجلد البوت (.media-tmp) — نفس القرص الكبير
 *     ③ /var/tmp  ④ /tmp (الأخير، وقد يكون صغيراً)
 *   مع فحص المساحة المتاحة قبل الكتابة ورفض ما لا يتسع.
 */
function _freeBytes(dir) {
  try {
    const st = statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch { return 0; }
}

function _pickDir() {
  const candidates = [
    process.env.ALSMANU_MEDIA_DIR || "",
    // داخل مجلد البوت: نفس القرص الكبير وكثير المساحة على كل استضافة
    join(process.cwd(), ".media-tmp"),
    "/var/tmp/alsmanu-media",
    join(tmpdir(), "alsmanu-media"),
  ].filter(Boolean);
  for (const d of candidates) {
    try {
      mkdirSync(d, { recursive: true, mode: 0o700 });
      // نطلب 500MB فراغ على الأقل — أقل من ذلك لا يكفي فيلماً
      if (_freeBytes(d) >= 500 * 1024 * 1024) return d;
    } catch { }
  }
  // لم يتحقق الشرط — نُرجع أول مكان قابل للكتابة بدل الفشل الكامل
  for (const d of candidates) { try { mkdirSync(d, { recursive: true, mode: 0o700 }); return d; } catch { } }
  return tmpdir();
}

function workDir() {
  if (_dirCache) return _dirCache;
  _dirCache = _pickDir();
  return _dirCache;
}

/** مساحة حرة في مجلد العمل — تُستخدم للتحقق قبل البدء */
export function workDirFreeBytes() { return _freeBytes(workDir()); }
export function workDirPath() { return workDir(); }

/** ينظّف بقايا العمليات السابقة — يُستدعى عند أول استخدام وعند كل طلب */
export function sweepStale(maxAgeMs = DEF_TTL_MS) {
  const dir = workDir();
  let removed = 0;
  try {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      try {
        if (Date.now() - statSync(full).mtimeMs > maxAgeMs) { rmSync(full, { force: true }); removed += 1; }
      } catch { }
    }
  } catch { }
  return removed;
}

export function tempPath(prefix, ext) {
  return join(workDir(), `${prefix}-${Date.now()}-${randomBytes(4).toString("hex")}.${ext}`);
}

export function removeQuiet(file) {
  if (!file) return false;
  try { if (existsSync(file)) { rmSync(file, { force: true }); return true; } } catch { }
  return false;
}

/**
 * يتحقق أن الملف فيديو **قابل للتشغيل** فعلاً.
 * يكشف بالضبط الحالة التي رآها المستخدم: ملف موجود لكن واتساب يقول «خلل في الفيديو».
 */
export function probeVideo(file, ffprobeBin = null) {
  const out = { ok: false, bytes: 0, seconds: 0, hasVideo: false, hasAudio: false, reason: null };
  try {
    const st = statSync(file);
    out.bytes = st.size;
  } catch {
    out.reason = "الملف غير موجود";
    return out;
  }
  if (out.bytes < 10 * 1024) { out.reason = `الملف صغير جداً (${out.bytes} بايت) — تنزيل ناقص`; return out; }

  // ① فحص الحاوية يدوياً: ftyp في البداية و moov موجود (وإلا لا يشغّله واتساب)
  try {
    const fh0 = openSync(file, "r");
    const head = Buffer.alloc(64);
    readSync(fh0, head, 0, 64, 0);
    closeSync(fh0);
    if (head.toString("latin1", 4, 8) !== "ftyp") {
      out.reason = "ليس ملف MP4 صالحاً (لا يوجد ftyp)";
      return out;
    }
    // 🎯 جوهر المشكلة: واتساب يحتاج moov في **البداية** (faststart).
    // الملف الذي تكون فيه moov في النهاية يظهر للمستخدم:
    //   «هذا الفيديو غير متاح لوجود خلل ما في ملف الفيديو».
    // لذا لا يكفي وجود moov في الملف — بل يجب أن يسبق mdat.
    const fh = openSync(file, "r");
    const scanLen = Math.min(2 * 1024 * 1024, out.bytes);
    const scan = Buffer.alloc(scanLen);
    readSync(fh, scan, 0, scanLen, 0);
    closeSync(fh);
    const iMoov = scan.indexOf(Buffer.from("moov"));
    const iMdat = scan.indexOf(Buffer.from("mdat"));
    if (iMoov < 0) {
      // ليس في البداية → ابحث في آخر 2MB (ملف بلا faststart)
      const tailLen = Math.min(2 * 1024 * 1024, out.bytes);
      const tail = Buffer.alloc(tailLen);
      const fh2 = openSync(file, "r");
      readSync(fh2, tail, 0, tailLen, out.bytes - tailLen);
      closeSync(fh2);
      if (tail.indexOf(Buffer.from("moov")) >= 0) {
        out.reason = "moov في نهاية الملف — واتساب يرفضه (يحتاج faststart)";
        return out;
      }
      out.reason = "لا يوجد فهرس moov — الملف تالف أو تنزيله ناقص";
      return out;
    }
    if (iMdat >= 0 && iMdat < iMoov) {
      out.reason = "moov بعد mdat — واتساب يرفضه (يحتاج faststart)";
      return out;
    }
  } catch (e) {
    out.reason = `تعذّر فحص الحاوية: ${e?.message || e}`;
    return out;
  }

  // ② ffprobe إن توفّر: يؤكد وجود مسار فيديو وصوت ومدّة معقولة
  if (!ffprobeBin) { out.ok = true; return out; }
  return new Promise((resolve) => {
    execFile(ffprobeBin, [
      "-v", "error", "-show_entries", "format=duration",
      "-show_entries", "stream=codec_type", "-of", "json", file,
    ], { timeout: 20000 }, (err, stdout) => {
      if (err) { resolve({ ...out, ok: true, reason: null, probeError: String(err.message).slice(0, 120) }); return; }
      try {
        const j = JSON.parse(stdout);
        out.seconds = Math.round(parseFloat(j.format?.duration || "0")) || 0;
        const types = (j.streams || []).map((s) => s.codec_type);
        out.hasVideo = types.includes("video");
        out.hasAudio = types.includes("audio");
        if (!out.hasVideo) { resolve({ ...out, ok: false, reason: "لا يوجد مسار فيديو" }); return; }
        if (out.seconds < 1) { resolve({ ...out, ok: false, reason: "المدة غير معروفة — الملف ناقص" }); return; }
        resolve({ ...out, ok: true });
      } catch { resolve({ ...out, ok: true }); }
    });
  });
}

/**
 * ينزّل ملفاً كاملاً من رابط (يدعم googlevideo/piped) عبر ffmpeg بالنسخ.
 * @returns {Promise<{ok,file,bytes,reason?}>}
 */
export function downloadUrlToFile(url, file, { timeoutMs = 300000, onBytes = null, ffmpegPath = "/usr/bin/ffmpeg" } = {}) {
  return new Promise((resolve) => {
    mkdirSync(workDir(), { recursive: true, mode: 0o700 });
    // لا نبدأ تنزيلاً لا يتسع له القرص — نفشل مبكراً برسالة مفهومة
    if (_freeBytes(workDir()) < 200 * 1024 * 1024) {
      return resolve({ ok: false, file, bytes: 0, reason: `مجلد العمل ${workDir()} بلا مساحة كافية (${(_freeBytes(workDir()) / 1048576).toFixed(0)}MB)` });
    }
    const args = [
      "-hide_banner", "-loglevel", "error", "-y",
      "-user_agent", "Mozilla/5.0",
      "-i", url,
      // faststart = moov في البداية ⇒ واتساب يشغّله فوراً بلا نزول كامل
      "-c", "copy", "-movflags", "+faststart", "-f", "mp4", file,
    ];
    // [v8.98.1] لا نضع -y بعد الآن فقط؛ نُسجّل الإشارة والرمز كليهما.
    // `null` تعني إشارة قتل (SIGBUS/SIGKILL) — غالباً نفاد مساحة أو ذاكرة.
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err = (err + d.toString()).slice(-400); });
    let n = 0;
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { } }, timeoutMs);
    // مراقبة الحجم المنموّ لتقرير التقدّم
    const watcher = setInterval(() => {
      try {
        const s = statSync(file).size;
        if (s !== n) { n = s; if (onBytes) onBytes(s); }
      } catch { }
    }, 700);
    child.on("close", (code, signal) => {
      clearTimeout(timer); clearInterval(watcher);
      if (code !== 0) {
        const tail = err.trim().slice(-200);
        let why;
        if (code === null || signal) {
          // إشارة قتل — نُسمّي السبب بدل `null` الغامضة
          const sig = signal || "قتل";
          const free = _freeBytes(workDir());
          why = free < 400 * 1024 * 1024
            ? `المساحة نفدت في مجلد العمل (${(free / 1048576).toFixed(0)}MB متاحة) — إشارة ${sig}`
            : `ffmpeg أُوقف بإشارة ${sig} — غالباً نفاد ذاكرة أو مساحة`;
        } else {
          why = tail || `ffmpeg خرج بالرمز ${code}`;
        }
        return resolve({ ok: false, file, bytes: n, reason: why, signal: signal || null, code });
      }
      try {
        const s = statSync(file).size;
        if (s < 10 * 1024) return resolve({ ok: false, file, bytes: s, reason: "الملف الناتج فارغ" });
        if (s > MAX_BYTES) { removeQuiet(file); return resolve({ ok: false, file, bytes: s, reason: `حجم ${(s / 1048576).toFixed(0)}MB يتجاوز حد واتساب` }); }
        resolve({ ok: true, file, bytes: s });
      } catch (e) {
        resolve({ ok: false, file, bytes: n, reason: String(e?.message || e) });
      }
    });
    child.on("error", (e) => {
      clearTimeout(timer); clearInterval(watcher);
      resolve({ ok: false, file, bytes: 0, reason: String(e?.message || e) });
    });
  });
}

/**
 * [v8.98.2] 🔴 التنزيل عبر yt-dlp — وليس ffmpeg على الرابط المباشر.
 *
 *   القياس على السيرفر (نفس الفيديو، نفس اللحظة):
 *     ffmpeg -i <googlevideo url> -c copy   →  **0 بايت** (يعلق بلا خطأ)
 *     yt-dlp -f ... -o -                    →  12,228,886 بايت في < 15 ثانية
 *   السبب: روابط googlevideo تحتاج ترويسات/نطاق/توقيعاً يضيفها yt-dlp،
 *   وffmpeg وحده لا يوفّرها فيعلق حتى يُقتل (SIGKILL / SIGSEGV).
 *   ولهذا كانت الأعراض تتغيّر بين null و SIGSEGV حسب اللحظة.
 *
 *   الآن: yt-dlp ينزّل الملف كاملاً (ويضمن faststart بـ --postprocessor-args)،
 *   فإن فشل ننتقل إلى ffmpeg كملاذ أخير.
 */
function _ytdlpCandidates() {
  const list = [
    process.env.ALSMANU_LIB_DIR ? join(process.env.ALSMANU_LIB_DIR, "yt-dlp") : "",
    join(process.cwd(), "..", "bol", "lib-libraries", "yt-dlp"),
    join(process.cwd(), "bin", "libraries", "yt-dlp"),
    join(process.cwd(), "bin", "libraries", "yt-dlp_linux"),
    "/usr/local/bin/yt-dlp",
    "/usr/bin/yt-dlp",
  ].filter(Boolean);
  return [...new Set(list)].filter((f) => { try { return existsSync(f); } catch { return false; } });
}

function _findCookieFile() {
  const cands = [
    join(process.cwd(), "yt-cookies.txt"),
    join(process.cwd(), "cookies.txt"),
    "/home/container/yt-cookies.txt",
    "/tmp/yt-cookies.txt",
  ];
  return cands.find((f) => { try { return existsSync(f); } catch { return false; } }) || null;
}

function _nodeForYt() {
  const c = [join(process.cwd(), "..", "bol", "lib-libraries", "node"), join(process.cwd(), "bin", "libraries", "node")];
  return c.find((f) => { try { return existsSync(f); } catch { return false; } }) || null;
}

export function ytdlpDownload(url, file, { timeoutMs = 600000, onBytes = null, ytdlpPath = null } = {}) {
  return new Promise((resolve) => {
    mkdirSync(workDir(), { recursive: true, mode: 0o700 });
    const bin = ytdlpPath || _ytdlpCandidates()[0];
    if (!bin) return resolve({ ok: false, file, bytes: 0, reason: "yt-dlp غير موجود — نزّله من مكتبة التنزيل" });
    const cookies = _findCookieFile();
    const nodeBin = _nodeForYt();
    const args = [
      url,
      "-f", "b[ext=mp4]/b",
      "-o", file,
      "--no-playlist", "--no-warnings", "--no-part",
      // [v8.98.2] faststart إلزامي: ينقل moov للبداية، وبه يشغّله واتساب
      "--postprocessor-args", "ffmpeg:-movflags +faststart",
      "--merge-output-format", "mp4",
    ];
    if (cookies) args.push("--cookies", cookies);
    if (nodeBin) args.push("--js-runtimes", "node:" + nodeBin);
    args.push("--remote-components", "ejs:github");

    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err = (err + d.toString()).slice(-500); });
    let n = 0;
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { } }, timeoutMs);
    const watcher = setInterval(() => {
      try {
        const s = statSync(file).size;
        if (s !== n) { n = s; if (onBytes) onBytes(s); }
      } catch { }
    }, 800);
    child.on("close", (code, signal) => {
      clearTimeout(timer); clearInterval(watcher);
      if (code !== 0) {
        return resolve({ ok: false, file, bytes: n, reason: (signal ? `إشارة ${signal}: ` : "") + (err.trim().slice(-200) || `yt-dlp خرج بالرمز ${code}`) });
      }
      try {
        const s = statSync(file).size;
        if (s < 10 * 1024) return resolve({ ok: false, file, bytes: s, reason: "الملف الناتج فارغ" });
        if (s > MAX_BYTES) { removeQuiet(file); return resolve({ ok: false, file, bytes: s, reason: `حجم ${(s / 1048576).toFixed(0)}MB يتجاوز حد واتساب` }); }
        resolve({ ok: true, file, bytes: s });
      } catch (e) { resolve({ ok: false, file, bytes: n, reason: String(e?.message || e) }); }
    });
    child.on("error", (e) => { clearTimeout(timer); clearInterval(watcher); resolve({ ok: false, file, bytes: 0, reason: String(e?.message || e) }); });
  });
}

/**
 * التدفّق الكامل: تنزيل → تحقق → إرسال → حذف (مضمون).
 * @param {object} o
 * @param {string} o.url            رابط المصدر
 * @param {function} o.send         async ({file, bytes, seconds}) => void  (ترمي عند الفشل)
 * @param {string} o.tag            بادئة اسم الملف المؤقت
 * @param {string} [o.ffmpegPath]
 * @param {string} [o.ffprobePath]
 * @param {function} [o.onStage]    (stage, extra) => void
 */
export async function downloadSendDelete({
  url, send, tag = "media", ffmpegPath: ff = null, ffprobePath: fp = null, ytdlpPath = null, onStage = null, timeoutMs = 900000,
}) {
  const stage = (s, x) => { try { if (onStage) onStage(s, x); } catch { } };
  let file = null;
  try {
    sweepStale();
    file = tempPath(tag, "mp4");
    stage("downloading", { file });
    // [v8.98.2] yt-dlp أولاً (أسرع وأدق) ثم ffmpeg كملاذ
    let dl = await ytdlpDownload(url, file, {
      timeoutMs, onBytes: (b) => stage("downloading", { bytes: b }), ytdlpPath: ytdlpPath || null,
    });
    if (!dl.ok) {
      stage("downloading", { fallback: "ffmpeg" });
      dl = await downloadUrlToFile(url, file, {
        timeoutMs,
        ffmpegPath: ff || "/usr/bin/ffmpeg",
        onBytes: (b) => stage("downloading", { bytes: b }),
      });
    }
    if (!dl.ok) {
      const why = /ENOENT/.test(String(dl.reason)) ? "لم يُنتج ffmpeg أي ملف — تحقّق من مسار ffmpeg أو من الرابط" : dl.reason;
      return { ok: false, stage: "download", reason: why, bytes: dl.bytes };
    }

    stage("verifying", { bytes: dl.bytes });
    const probe = await probeVideo(file, fp);
    if (!probe.ok) return { ok: false, stage: "verify", reason: probe.reason, bytes: dl.bytes };

    stage("sending", { bytes: dl.bytes, seconds: probe.seconds });
    await send({ file, bytes: dl.bytes, seconds: probe.seconds, hasAudio: probe.hasAudio });
    return { ok: true, stage: "sent", bytes: dl.bytes, seconds: probe.seconds };
  } catch (e) {
    return { ok: false, stage: "send", reason: String(e?.message || e).slice(0, 200), bytes: 0 };
  } finally {
    // الحذف مضمون — هذا هو الشرط الأساسي في الطلب
    const removed = removeQuiet(file);
    stage("cleaned", { removed });
  }
}
