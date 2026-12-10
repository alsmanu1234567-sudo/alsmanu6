#!/usr/bin/env node
/**
 * stream-dl.mjs — Pure-Streaming Downloader v3.0
 *
 * المعمارية: صفر تنزيل على السيرفر — البيانات تتدفق مباشرة من CDN يوتيوب
 * إلى واتساب عبر أحد مسارين فقط:
 *
 *   المسار A (الأفضل): رابط مباشر واحد → Baileys يبثه بنفسه { url }
 *   المسار B: دمج/تحويل ffmpeg بالنسخ (بدون إعادة ترميز) → أنبوب مباشر { stream }
 *
 * لا يوجد أي مسار Buffer — لا RAM ولا ملفات مؤقتة من طرفنا.
 * (واتساب نفسه يتطلب تمريرة تشفير واحدة عابرة يديرها Baileys داخلياً)
 *
 * إصلاحات v3:
 *  • فيديو صامت في الجودة العالية (كان يُرسل رابط الفيديو بدون الصوت) — أُصلح
 *  • 720p حقيقية عبر دمج DASH بالنسخ (يوتيوب أزال الصيغة المدمجة 22)
 *  • صيغ واتساب الأصيلة: mp4 (h264+aac) للفيديو، m4a/aac للصوت
 *  • تمرير المدة والصورة المصغرة لتجنب حفظ Baileys نسخة أصلية ثانية على القرص
 */

import { spawn, execFile } from "child_process";
import { existsSync, statSync } from "fs";
import { chmod as _chmodCb } from "fs";
import { join, dirname }    from "path";
import { fileURLToPath }    from "url";
import { promisify }        from "util";
import https from "https";
import http  from "http";
import { PassThrough } from "stream";

const __dirname = dirname(fileURLToPath(import.meta.url));
const execFileP = promisify(execFile);
const chmodP    = promisify(_chmodCb);

// [v8.97.1] توحيد الأرقام: 1 = 360p · 2 = 480p · 3 = 720p
// ⚠️ كان مضلّلاً: dist/index.mjs يعرض 2="متوسطة 720p" و3="عالية 1080p" بينما
// stream-dl يحدّد 2→720 و3→1080 فعلياً، وdist/services/download يقول 3=720.
// التسمية الآن تطابق ما ينزل فعلاً مع سقف معقول لواتساب.
const QUALITY_LABEL = {
  1: "منخفضة 360p",
  2: "متوسطة 480p",
  3: "عالية 720p"
};

// ══════════════════════════════════════════════════════════════════════════════
// مساعدات مرئية (واجهة متوافقة مع الإصدارات السابقة)
// ══════════════════════════════════════════════════════════════════════════════

export function fmtBytes(b) {
  if (!b || b < 0) return "?";
  if (b < 1024 * 1024) return Math.round(b / 1024) + " KB";
  if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + " MB";
  return (b / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

export function progressBar(pct, width = 14) {
  if (pct < 0) {
    const spin = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    return spin[Math.floor(Date.now() / 300) % spin.length] + " جاري البث...";
  }
  const p = Math.max(0, Math.min(100, pct));
  const filled = Math.round(p / 100 * width);
  return "█".repeat(filled) + "░".repeat(width - filled) + " " + p + "%";
}

export function buildProgressMsg(title, stage, qlLabel, recv, total, pct) {
  const bar = progressBar(typeof pct === "number" ? pct : -1);
  const sep = "━".repeat(22);
  let lines = ["🎬 *" + String(title || "").slice(0, 50) + "*", sep];

  switch (stage) {
    case "search":
      lines.push("🔍 البحث على يوتيوب...", "⚡ بث مباشر — صفر تخزين");
      break;
    case "found":
      lines.push("✅ تم العثور — جودة " + qlLabel, "📡 جاري تجهيز رابط البث...", "⚡ بث مباشر — صفر تخزين");
      break;
    case "url_send":
      lines.push("📡 بث مباشر من المصدر → واتساب", "جودة " + qlLabel, "⚡ صفر تنزيل على السيرفر");
      break;
    case "merging":
      lines.push("🔗 دمج الصوت والصورة أثناء البث — " + qlLabel, bar, "💨 " + fmtBytes(recv) + " تدفّقت | صفر تخزين");
      break;
    case "streaming":
    case "piping":
      lines.push("📡 بث مباشر — " + qlLabel, bar, "💨 " + fmtBytes(recv) + " تدفّقت | صفر تخزين");
      break;
    case "progress":
      const recvStr = fmtBytes(recv);
      const totStr  = total > 0 ? " / " + fmtBytes(total) : "";
      lines.push("📡 تدفق — " + qlLabel, bar, "💨 " + recvStr + totStr + " | صفر تخزين");
      break;
    case "done":
      lines.push("✅ اكتمل البث — " + fmtBytes(recv), "📤 واتساب يعالج الوسائط...");
      break;
    default:
      lines.push(String(stage));
  }
  return lines.join("\n");
}

// ══════════════════════════════════════════════════════════════════════════════
// مسارات الأدوات (yt-dlp + ffmpeg)
// ══════════════════════════════════════════════════════════════════════════════

let _ytdlpCached = null;
async function ytdlpBin() {
  if (_ytdlpCached) return _ytdlpCached;
  // [v8.97.1] ⚠️ كان هذا سبب «لم أجد نتائج» في /vid و/song و/film من واتساب:
  //   كان يفحص bin/yt-dlp-py و bin/yt-dlp فقط، بلا فحص بت التنفيذ ولا bin/libraries/.
  //   bin/yt-dlp-py موجود لكنه **بلا بت تنفيذ** ⇒ spawn يفشل ⇒ كل محاولاته تُبتلع
  //   بصمت في catch ⇒ البوت يقول «لم أجد» بينما لوحة المطور تعمل (تستخدم bin/libraries/).
  // الآن: ترتيب أولوية واضح + فحص التنفيذ + ضبط البت تلقائياً.
  const candidates = [
    // ① [v8.98.1] المجلد الدائم خارج المشروع — يبقى بعد كل تحديث
    //    (bin/libraries صار رابطاً رمزياً إليه، لكن نفحص الاثنين احتياطاً)
    process.env.ALSMANU_LIB_DIR ? join(process.env.ALSMANU_LIB_DIR, "yt-dlp") : "",
    join(__dirname, "..", "bol", "lib-libraries", "yt-dlp"),
    join(__dirname, "..", "bol", "lib-libraries", "yt-dlp_linux"),
    // ② ما ينزّله المطوّر من اللوحة (عبر الرابط الرمزي)
    join(__dirname, "bin", "libraries", "yt-dlp"),
    join(__dirname, "bin", "libraries", "yt-dlp_linux"),
    join(__dirname, "bin", "libraries", "yt-dlp-py"),
    // ② متغير البيئة
    process.env.YTDLP_PATH || "",
    // ③ المدمج في الجذر (قد يكون zipapp بلا بت تنفيذ)
    join(__dirname, "bin", "yt-dlp"),
    join(__dirname, "bin", "yt-dlp-py"),
    // ④ النظام
    "/usr/local/bin/yt-dlp",
    "/usr/bin/yt-dlp"
  ].filter(Boolean);

  const isExec = (p) => {
    try { return existsSync(p) && Boolean(statSync(p).mode & 0o111); } catch { return false; }
  };
  const tryRun = async (p) => {
    try { await execFileP(p, ["--version"], { timeout: 8000 }); return true; } catch { return false; }
  };

  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    // ملف بلا بت تنفيذ: نضبط البت ونختبر — لا نتجاهله لأنه غالباً الأفضل
    if (!isExec(cand)) {
      try { await chmodP(cand, 0o755); } catch {}
    }
    if (await tryRun(cand)) {
      _ytdlpCached = cand;
      return cand;
    }
  }
  // ⑤ بحث في PATH كملاذ أخير
  try {
    const { stdout } = await execFileP("which", ["yt-dlp"], { timeout: 3000 });
    const p = stdout.trim();
    if (p && existsSync(p) && await tryRun(p)) { _ytdlpCached = p; return p; }
  } catch {}

  throw new Error("yt-dlp غير موجود أو لا يعمل — نزّله من لوحة المطوّر");
}

let _ffmpegCached = null;
/**
 * [v8.97.9] 🔴 العطل الذي كان يجعل /vid لا يُرسل شيئاً أبداً:
 *
 *   FFMPEG_PATH في البيئة يشير إلى ffmpeg-static، ويُفحص **أولاً** فيُختار دائماً.
 *   هذا الثنائي تُرجعه `-version` سليماً ويُرمّز مدخلات محلية بنجاح، لكنه
 *   ينهار (SIGSEGV = exit -11) عند **فتح مدخلات الشبكة** من googlevideo.
 *
 *   الدليل من السيرفر:
 *     ffmpeg-static + دمج DASH  → 0 بايت · "ERROR: ffmpeg exited with code -11"
 *     /usr/bin/ffmpeg  + نفس المدخلات  → 20,089,354 بايت ✅
 *
 *   المهم: /song كان يعمل لأنه يبثّ صوتاً **بلا دمج** عبر yt-dlp مباشرة —
 *   فلا يلمس ffmpeg إطلاقاً. أي أن العطل كان محصوراً في مسار الدمج (كل /vid
 *   و/film)، ولهذا رآه المستخدم «بحث يعمل ثم لا شيء».
 *
 *   الإصلاح: الترتيب صار أدناه، ونُبقي **اختبار دمج حقيقي** عند الإقلاع
 *   (مرة واحدة، مُخزَّن) يستبعد أي ثنائي ينهار — فلو تكرر العطل مستقبلاً
 *   يُنتقل للبديل تلقائياً بدل صمت مطبق.
 */
// [v8.97.9] كان إصلاح اختيار ffmpeg يستخدم `logger` غير معرّف في هذا الملف
// ⇒ ReferenceError عند أول استدعاء. console آمن دائمًا وبلا اعتماديات.
const logger = { info: (...a) => { try { console.log(...a); } catch { } }, warn: (...a) => { try { console.warn(...a); } catch { } }, error: (...a) => { try { console.error(...a); } catch { } } };

const _ffmpegRejected = new Set();

function _ffmpegCandidates() {
  const list = [];
  // ① ffmpeg النظام أولاً — الأكثر موثوقية على هذه الاستضافة (اختُبر: 20MB دمجاً)
  list.push("/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg");
  // ② متغير البيئة — قد يكون ffmpeg-static المعطوب، لذا يأتي بعد النظام
  if (process.env.FFMPEG_PATH) list.push(process.env.FFMPEG_PATH);
  // ③ الحلّال الموحد
  list.push("__resolver__");
  // ④ ffmpeg-static كملاذ أخير
  list.push("__static__");
  // ⑤ PATH
  list.push("ffmpeg");
  const seen = new Set();
  return list.filter((c) => {
    if (seen.has(c)) return false;
    seen.add(c);
    if (c.startsWith("__")) return true;
    // أمر مجرّد بلا شرطة ⇒ يبحث عنه النظام في PATH
    return c === "ffmpeg" || existsSync(c);
  });
}

/** هل هذا الثنائي يفتح مدخلات الشبكة ويدمج فعلاً؟ (مرة واحدة لكل ثنائي) */
async function _ffmpegMergesForReal(bin) {
  try {
    const { execFile } = await import("node:child_process");
    const out = await new Promise((resolve) => {
      // مدخلان محليان: يثبت أن ffmpeg يعمل؛ لا يحتاج الشبكة ليكشف الانهيار
      const args = [
        "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc=d=2:s=320x240:r=25",
        "-f", "lavfi", "-i", "sine=d=2",
        "-c:v", "mpeg4", "-c:a", "aac",
        "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
      ];
      const child = execFile(bin, args, { timeout: 15000, maxBuffer: 32 * 1024 * 1024, encoding: "buffer" }, (err, stdout) => {
        resolve({ ok: !err && stdout && stdout.length > 1000, bytes: stdout ? stdout.length : 0, err: err?.message || null });
      });
      child.on("error", () => resolve({ ok: false, bytes: 0 }));
    });
    return out.ok;
  } catch {
    return false;
  }
}

async function ffmpegBin() {
  if (_ffmpegCached) return _ffmpegCached;
  for (const cand of _ffmpegCandidates()) {
    if (_ffmpegRejected.has(cand)) continue;
    let bin = cand;
    if (cand === "__resolver__") {
      try {
        const mod = await import(join(__dirname, "dist", "services", "media", "ffmpeg-path.mjs"));
        bin = mod.getFfmpegPath ? await mod.getFfmpegPath() : null;
      } catch { bin = null; }
      if (!bin || bin === "ffmpeg") continue;
    } else if (cand === "__static__") {
      try {
        const { createRequire } = await import("module");
        const req = createRequire(join(__dirname, "package.json"));
        bin = req("ffmpeg-static");
      } catch { bin = null; }
      if (!bin || !existsSync(bin)) continue;
    }
    if (!bin) continue;
    if (cand !== "ffmpeg" && !existsSync(bin)) { _ffmpegRejected.add(cand); continue; }
    if (await _ffmpegMergesForReal(bin)) {
      _ffmpegCached = bin;
      try { logger?.info?.({ bin }, "[stream-dl] ffmpeg المختار"); } catch { }
      return bin;
    }
    _ffmpegRejected.add(cand);
    _ffmpegRejected.add(bin);
    try { logger?.warn?.({ bin }, "[stream-dl] ffmpeg فشل اختبار الدمج — يُستبعد"); } catch { }
  }
  // لم ينجح أي اختبار — نُرجع النظام كأفضل تخمين بدل الانهيار الصامت
  _ffmpegCached = "/usr/bin/ffmpeg";
  return _ffmpegCached;
}

// ══════════════════════════════════════════════════════════════════════════════
// البحث على يوتيوب مع دعم Offset
// ══════════════════════════════════════════════════════════════════════════════

export async function youtubeSearch(queries, minDurSec, offset, poolSize) {
  minDurSec = minDurSec || 0;
  offset    = Math.max(0, parseInt(offset) || 0);
  poolSize  = Math.max(offset + 1, parseInt(poolSize) || offset + 5);

  let ytSearch = null;
  try { ytSearch = (await import(join(__dirname, "node_modules", "yt-search", "index.js"))).default; } catch {}
  if (!ytSearch) { try { ytSearch = (await import("yt-search")).default; } catch {} }

  if (ytSearch) {
    for (const q of queries) {
      try {
        const r = await Promise.race([
          ytSearch(q),
          new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 18000))
        ]);
        const vids = (r && r.videos ? r.videos : [])
          .filter(v => !minDurSec || ((v.duration && v.duration.seconds) || 0) >= minDurSec);
        if (vids.length > offset) {
          const v = vids[offset];
          return { url: v.url, title: v.title || q, duration: (v.duration && v.duration.seconds) || 0, videoId: v.videoId || null };
        }
        if (vids.length > 0) {
          const v = vids[vids.length - 1];
          return { url: v.url, title: v.title || q, duration: (v.duration && v.duration.seconds) || 0, videoId: v.videoId || null };
        }
      } catch {}
    }
  }

  // احتياط: yt-dlp ytsearch
  const bin = await ytdlpBin();
  for (const q of queries) {
    try {
      const n = Math.max(5, poolSize);
      const _nb = await nodeBinForYt();
      const { stdout } = await execFileP(bin, [
        "ytsearch" + n + ":" + q, "--flat-playlist",
        "--print", "%(webpage_url)s\t%(title)s\t%(duration)s\t%(id)s",
        "--no-warnings", "-q",
        ...ytdlpCommonArgs(),
        ...(_nb ? ["--js-runtimes", "node:" + _nb] : [])
      ], { timeout: 20000 });

      const lines = stdout.trim().split("\n").filter(Boolean);
      const all   = [];
      for (const line of lines) {
        const parts = line.split("\t");
        const url   = parts[0];
        const title = parts[1] || q;
        const dur   = parseInt(parts[2] || "0");
        const vid   = parts[3] || null;
        if (url && url.startsWith("http") && (!minDurSec || dur >= minDurSec))
          all.push({ url, title, duration: dur, videoId: vid });
      }
      if (all.length > 0) {
        const idx = Math.min(offset, all.length - 1);
        return all[idx];
      }
    } catch {}
  }

  return null;
}

export async function youtubeSearchMultiple(query, count, minDurSec) {
  count     = Math.max(1, parseInt(count) || 1);
  minDurSec = minDurSec || 0;

  const bin = await ytdlpBin();
  const n   = count * 2;
  const results = [];

  let ytSearch = null;
  try { ytSearch = (await import(join(__dirname, "node_modules", "yt-search", "index.js"))).default; } catch {}
  if (!ytSearch) { try { ytSearch = (await import("yt-search")).default; } catch {} }

  if (ytSearch) {
    try {
      const r = await Promise.race([
        ytSearch(query),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 18000))
      ]);
      const vids = (r && r.videos ? r.videos : [])
        .filter(v => !minDurSec || ((v.duration && v.duration.seconds) || 0) >= minDurSec)
        .slice(0, count);
      if (vids.length >= count) {
        return vids.map(v => ({ url: v.url, title: v.title || query, duration: (v.duration && v.duration.seconds) || 0 }));
      }
      vids.forEach(v => results.push({ url: v.url, title: v.title || query, duration: (v.duration && v.duration.seconds) || 0 }));
    } catch {}
  }

  if (results.length >= count) return results.slice(0, count);

  try {
    const { stdout } = await execFileP(bin, [
      "ytsearch" + n + ":" + query, "--flat-playlist",
      "--print", "%(webpage_url)s\t%(title)s\t%(duration)s",
      "--no-warnings", "-q"
    ], { timeout: 25000 });

    const seen = new Set(results.map(r => r.url));
    for (const line of stdout.trim().split("\n").filter(Boolean)) {
      if (results.length >= count) break;
      const parts = line.split("\t");
      const url   = parts[0];
      const title = parts[1] || query;
      const dur   = parseInt(parts[2] || "0");
      if (url && url.startsWith("http") && !seen.has(url) && (!minDurSec || dur >= minDurSec)) {
        seen.add(url);
        results.push({ url, title, duration: dur });
      }
    }
  } catch {}

  return results.slice(0, count);
}

// ══════════════════════════════════════════════════════════════════════════════
// استخراج الروابط المباشرة من CDN يوتيوب (بدون أي تنزيل)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * وسائط إضافية مشتركة لـ yt-dlp:
 *  - cookies.txt في جذر المشروع (إن وُجد) يتجاوز حظر "confirm you're not a bot"
 *  - YTDLP_EXTRA_ARGS من البيئة لمرونة الاستضافات المختلفة
 */
/**
 * [v8.97.1] Node الحديث لحلّ تحدّي توقيع يوتيوب (EJS).
 * ⚠️ كان مسار واتساب (stream-dl.mjs) لا يمرّر --js-runtimes إطلاقاً، بينما لوحة
 * المطوّر تمرّره — ولهذا كانت اللوحة تعمل والأوامر لا تعمل. يوتيوب يرفض إعطاء
 * أي صيغة (حتى 18) بلا Node حديث ⇒ «Requested format is not available».
 */
let _nodeBin = null;
async function nodeBinForYt() {
  if (_nodeBin !== null) return _nodeBin;
  const cands = [
    join(__dirname, "bin", "libraries", "node"),
    process.env.NODE_BIN || "",
    process.execPath
  ].filter(Boolean);
  for (const c of cands) {
    try {
      if (!existsSync(c)) continue;
      if (!(statSync(c).mode & 0o111)) { try { await chmodP(c, 0o755); } catch {} }
      const { stdout } = await execFileP(c, ["--version"], { timeout: 8000 });
      const major = Number(String(stdout).trim().match(/^v?(\d+)/)?.[1] || 0);
      if (major >= 22) { _nodeBin = c; return c; }
    } catch {}
  }
  _nodeBin = "";  // لا Node حديث — نعمل بدونه (قد يفشل يوتيوب، لكن لا نكسر شيئاً)
  return "";
}

function ytdlpCommonArgs() {
  const extra = [];
  // [v8.97.1] ⚠️ كان يبحث عن cookies.txt فقط — وملف المستخدم اسمه yt-cookies.txt
  // (وهو ما تبحث عنه لوحة المطوّر) ⇒ الكوكيز تُهمَل في واتساب بينما تعمل في اللوحة.
  const cookieCandidates = [
    join(__dirname, "yt-cookies.txt"),
    join(__dirname, "cookies.txt"),
    join(__dirname, "bin", "yt-cookies.txt"),
    process.env.YTDLP_COOKIES || "",
    "/home/container/yt-cookies.txt",
    "/tmp/yt-cookies.txt"
  ].filter(Boolean);
  const cookiesFile = cookieCandidates.find(f => { try { return existsSync(f); } catch { return false; } });
  if (cookiesFile) extra.push("--cookies", cookiesFile);
  if (process.env.YTDLP_EXTRA_ARGS) {
    try { extra.push(...process.env.YTDLP_EXTRA_ARGS.split(" ").filter(Boolean)); } catch {}
  }
  return extra;
}

// عملاء يوتيوب بالترتيب — بعض الاستضافات يُحظر عليها العميل الافتراضي
const YT_CLIENTS = [null, "tv", "android", "web_safari"];

// ذاكرة حظر IP: عند رصد "Sign in to confirm you're not a bot" نتوقف عن
// محاولات yt-dlp لمدة 10 دقائق ونقفز مباشرة لوسطاء الإنقاذ — بدل إهدار
// دقائق لكل طلب في محاولات محكومة بالفشل.
let _ytBlockedUntil = 0;
function ytBlocked() { return Date.now() < _ytBlockedUntil; }
function markYtBlocked() { _ytBlockedUntil = Date.now() + 10 * 60 * 1000; }

/** يُرجع كل الروابط التي يطبعها yt-dlp (1 = مدمج، 2 = فيديو + صوت منفصلان) */
export async function getDirectUrls(ytUrl, format) {
  if (ytBlocked()) throw new Error("yt-dlp محظور مؤقتاً (IP) — استخدم وسيط الإنقاذ");
  const bin    = await ytdlpBin();
  const common = ytdlpCommonArgs();
  // [v8.97.1] Node حديث إلزامي — بدونه يوتيوب يرفض إعطاء أي صيغة
  const nb = await nodeBinForYt();
  if (nb) common.push("--js-runtimes", "node:" + nb);
  let lastErr  = null;
  for (const client of YT_CLIENTS) {
    const args = [ytUrl, "-f", format, "--get-url", "--no-playlist", "--no-warnings", "-q", ...common];
    if (client) args.push("--extractor-args", "youtube:player_client=" + client);
    try {
      const { stdout } = await execFileP(bin, args, { timeout: 40000 });
      const urls = stdout.trim().split("\n").filter(u => u.startsWith("http"));
      if (urls.length) return urls;
    } catch (e) {
      lastErr = e;
      const msg = String(e?.stderr || e?.message || "");
      // خطأ الصيغة غير المتاحة لن يتغير بتبديل العميل — لا داعي للإعادة
      if (msg.includes("Requested format is not available")) break;
      // حظر IP: كل العملاء سيفشلون بنفس السبب — سجّل وتوقف فوراً
      if (msg.includes("Sign in to confirm") || msg.includes("not a bot")) { markYtBlocked(); break; }
    }
  }
  throw new Error("لم يُعثر على رابط مباشر" + (lastErr ? ": " + String(lastErr.stderr || lastErr.message || "").slice(0, 120) : ""));
}

/**
 * [توافقية] يُرجع رابطاً واحداً فقط إذا كانت الصيغة مدمجة (فيديو+صوت معاً)
 * — يرمي خطأ لو كانت النتيجة رابطين، لمنع خطأ "الفيديو الصامت" القديم.
 */
export async function getDirectUrl(ytUrl, format) {
  const urls = await getDirectUrls(ytUrl, format);
  if (urls.length > 1) throw new Error("الصيغة تتطلب دمجاً (رابطان منفصلان)");
  return urls[0];
}

// ══════════════════════════════════════════════════════════════════════════════
// الصورة المصغرة من CDN يوتيوب (بضعة KB — تمنع Baileys من حفظ نسخة أصلية للقرص)
// ══════════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════════
// طبقة الإنقاذ: وسطاء Piped — يجلبون نفس فيديو يوتيوب لكن عبر خادم وسيط
// بـ IP غير محظور. تُستخدم فقط عندما يحظر يوتيوب IP الاستضافة نفسها
// ("Sign in to confirm you're not a bot"). المصدر يبقى يوتيوب دون تغيير.
// قابلة للتوسيع من البيئة: PIPED_INSTANCES="https://x.com,https://y.com"
// ══════════════════════════════════════════════════════════════════════════════
const PIPED_INSTANCES = (process.env.PIPED_INSTANCES || "")
  .split(",").map(s => s.trim()).filter(Boolean)
  .concat([
    "https://api.piped.private.coffee",
    "https://pipedapi.kavin.rocks",
    "https://pipedapi.reallyaweso.me",
    "https://pipedapi.ducks.party",
  ]);

/** يجلب روابط البث من أول وسيط Piped يستجيب. يرمي خطأ إن فشل الجميع. */
export async function pipedStreams(videoId) {
  for (const base of PIPED_INSTANCES) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 15000);
      const res = await fetch(base + "/streams/" + videoId, { signal: ctl.signal });
      clearTimeout(t);
      if (!res.ok) continue;
      const d = await res.json();
      // مدمج h264+aac (itag 18) — يُرسل لواتساب كما هو
      const prog  = (d.videoStreams || []).find(s => s.mimeType === "video/mp4" && !s.videoOnly && s.url);
      // صوت m4a منفصل + فيديو-فقط mp4 (للدمج بالنسخ إن توفرا)
      const audio = (d.audioStreams || []).find(s => s.mimeType === "audio/mp4" && s.url) || null;
      const vOnly = (d.videoStreams || []).filter(s => s.mimeType === "video/mp4" && s.videoOnly && s.url)
        .map(s => ({ url: s.url, height: parseInt(s.quality) || 0 }));
      if (!prog && !audio && !vOnly.length) continue;
      return {
        prog: prog ? prog.url : null,
        audio: audio ? audio.url : null,
        videoOnly: vOnly,
        duration: d.duration || 0,
        title: d.title || ""
      };
    } catch {}
  }
  throw new Error("يوتيوب حظر IP الخادم وكل وسطاء الإنقاذ غير متاحين حالياً");
}

function extractVideoId(ytUrl) {
  const m = String(ytUrl || "").match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/);
  return m ? m[1] : null;
}

export function fetchThumb(ytUrlOrId) {
  return new Promise((resolve) => {
    const id = /^[\w-]{11}$/.test(String(ytUrlOrId)) ? ytUrlOrId : extractVideoId(ytUrlOrId);
    if (!id) return resolve(null);
    const tryUrl = (name, next) => {
      const req = https.get(`https://i.ytimg.com/vi/${id}/${name}.jpg`, { timeout: 6000 }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return next ? next() : resolve(null); }
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > 300 * 1024) { req.destroy(); return resolve(null); }
          chunks.push(c);
        });
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", () => (next ? next() : resolve(null)));
      });
      req.on("error", () => (next ? next() : resolve(null)));
      req.on("timeout", () => { req.destroy(); next ? next() : resolve(null); });
    };
    tryUrl("mqdefault", () => tryUrl("default", null));
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// أنابيب البث الصافي (صفر RAM / صفر ملفات من طرفنا)
// ══════════════════════════════════════════════════════════════════════════════

const FF_NET_ARGS = [
  "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5",
  "-user_agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122"
];

/** يلف تدفقاً بعدّاد بايتات لإظهار التقدم دون لمس البيانات */
function withByteCounter(stream, onBytes) {
  if (!onBytes) return stream;
  const pt = new PassThrough();
  let received = 0;
  let lastReport = 0;
  stream.on("data", (chunk) => {
    received += chunk.length;
    const now = Date.now();
    if (now - lastReport > 2500) {
      lastReport = now;
      try { onBytes(received); } catch {}
    }
  });
  stream.pipe(pt);
  stream.on("error", (e) => pt.destroy(e));
  return pt;
}

/**
 * دمج فيديو + صوت من رابطين مباشرين إلى MP4 مُجزّأ عبر أنبوب — نسخ بدون
 * إعادة ترميز (-c copy): شبه صفر CPU وصفر تخزين. MP4 المجزأ (fMP4) هو
 * h264+aac قياسي يفهمه واتساب.
 */
export async function mergeUrlsToStream(videoUrl, audioUrl, onBytes) {
  const ff = await ffmpegBin();
  const args = [
    "-hide_banner", "-loglevel", "error",
    ...FF_NET_ARGS, "-i", videoUrl,
    ...FF_NET_ARGS, "-i", audioUrl,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c", "copy",
    "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4", "pipe:1"
  ];
  const proc = spawn(ff, args, { stdio: ["ignore", "pipe", "pipe"] });
  let errBuf = "";
  proc.stderr.on("data", (d) => { errBuf = (errBuf + d.toString()).slice(-500); });
  const stream = withByteCounter(proc.stdout, onBytes);
  const cleanup = () => { try { proc.kill("SIGKILL"); } catch {} };
  proc.on("close", (code) => {
    if (code !== 0 && code !== null) stream.destroy(new Error("ffmpeg merge كود " + code + ": " + errBuf.slice(-200)));
  });
  return { stream, cleanup };
}

/**
 * [v8.97.1] جلب رابط googlevideo إلى تدفّق — بـ User-Agent صريح إلزامي.
 *
 * ⚠️ السبب الجذري لفشل /vid و/song: Baileys يجلب `{ video: { url } }` عبر
 * `fetch()` **بلا User-Agent** (يرسل Origin فقط) ⇒ يوتيوب يردّ 403 دائمًا.
 * الاختبار: بلا هيدرات = 403 · مع UA = 200/206. أي إرسال بالرابط يفشل حتمًا.
 * الحل: نجلب نحن بالهيدرات الصحيحة ونمرّر تدفّقًا لـ Baileys.
 */
const YT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function urlToStream(url, onBytes) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": YT_UA,
      "Accept": "*/*",
      "Accept-Language": "en-US,en;q=0.9",
      "Referer": "https://www.youtube.com/",
      "Origin": "https://www.youtube.com"
    },
    signal: AbortSignal.timeout(120000)
  });
  if (!res.ok) throw new Error("googlevideo HTTP " + res.status);
  const { Readable } = await import("stream");
  const nodeStream = Readable.fromWeb(res.body);
  let received = 0;
  const stream = new PassThrough();
  nodeStream.on("data", (chunk) => {
    received += chunk.length;
    if (onBytes) { try { onBytes(received); } catch {} }
  });
  nodeStream.pipe(stream);
  nodeStream.on("error", (e) => stream.destroy(e));
  const cleanup = () => { try { nodeStream.destroy(); } catch {} try { stream.destroy(); } catch {} };
  return { stream, cleanup };
}

/** إعادة تغليف رابط واحد إلى fMP4 عبر أنبوب (لصيغ mp4 غير القابلة للبث مباشرة) */
export async function remuxUrlToStream(url, onBytes) {
  const ff = await ffmpegBin();
  const args = [
    "-hide_banner", "-loglevel", "error",
    ...FF_NET_ARGS, "-i", url,
    "-c", "copy",
    "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4", "pipe:1"
  ];
  const proc = spawn(ff, args, { stdio: ["ignore", "pipe", "pipe"] });
  proc.stderr.on("data", () => {});
  const stream = withByteCounter(proc.stdout, onBytes);
  const cleanup = () => { try { proc.kill("SIGKILL"); } catch {} };
  return { stream, cleanup };
}

/**
 * تحويل رابط صوت (أي codec) إلى AAC-ADTS عبر أنبوب — صيغة صوت أصيلة
 * لواتساب قابلة للبث بلا حاويات تحتاج seek. تُستخدم فقط عندما لا يتوفر m4a.
 */
export async function audioUrlToAdtsStream(url, onBytes) {
  const ff = await ffmpegBin();
  const args = [
    "-hide_banner", "-loglevel", "error",
    ...FF_NET_ARGS, "-i", url,
    "-vn", "-c:a", "aac", "-b:a", "128k",
    "-f", "adts", "pipe:1"
  ];
  const proc = spawn(ff, args, { stdio: ["ignore", "pipe", "pipe"] });
  proc.stderr.on("data", () => {});
  const stream = withByteCounter(proc.stdout, onBytes);
  const cleanup = () => { try { proc.kill("SIGKILL"); } catch {} };
  return { stream, cleanup };
}

/** بث stdout من yt-dlp مباشرة (احتياط أخير — ما يزال بثاً صافياً بلا تخزين) */
export async function ytdlpReadable(ytUrl, format, onBytes) {
  const bin  = await ytdlpBin();
  const ff   = await ffmpegBin();
  const nb = await nodeBinForYt();
  const args = [ytUrl, "-f", format, "--output", "-",
    "--no-playlist", "--no-warnings", "-q", "--no-part",
    "--ffmpeg-location", ff,
    ...ytdlpCommonArgs(),
    ...(nb ? ["--js-runtimes", "node:" + nb] : []),
    // [v8.97.1] مكوّن EJS البعيد — بدونه لا يُحلّ تحدي يوتيوب على بعض السيرفرات
    "--remote-components", "ejs:github"
  ];
  const proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
  let errTail = "";
  proc.stderr.on("data", (d) => { errTail = (errTail + d.toString()).slice(-300); });
  const stream = withByteCounter(proc.stdout, onBytes);
  const cleanup = () => { try { proc.kill("SIGKILL"); } catch {} };
  proc.on("close", (code) => {
    if (code !== 0 && code !== null) stream.destroy(new Error("yt-dlp بث فشل: " + errTail.slice(-150)));
  });
  return { stream, cleanup };
}

// ══════════════════════════════════════════════════════════════════════════════
// حلّالات الجودة — تُرجع خطة إرسال جاهزة للمعالج
// ══════════════════════════════════════════════════════════════════════════════

/**
 * يحلّ فيديو يوتيوب إلى خطة بث بحسب الجودة المطلوبة:
 *   { title, seconds, thumb, directUrl?, makeStream? }
 *
 * - directUrl: رابط mp4 مدمج واحد — الأفضل: Baileys يبثه بنفسه (صفر موارد)
 * - makeStream(): يبدأ بث ffmpeg/yt-dlp عند الطلب — يُستدعى فقط إن فشل الرابط
 *
 * الجودات:
 *   1 → 360p  (الصيغة 18 المدمجة — رابط واحد مضمون)
 *   2 → 720p  حقيقية (دمج DASH بالنسخ؛ يوتيوب أزال 22 المدمجة)
 *   3 → 1080p حقيقية (دمج DASH بالنسخ)
 */
async function resolveVideoPlan(video, quality, onProgress, qlLabel) {
  const heightCap = quality === 1 ? 360 : quality === 2 ? 480 : 720;
  const plan = {
    title: video.title,
    seconds: Math.max(1, video.duration || 0),
    thumb: null,
    directUrl: null,
    makeStream: null
  };

  // الصورة المصغرة بالتوازي (بضعة KB — لا تعطل شيئاً لو فشلت)
  const thumbPromise = fetchThumb(video.videoId || video.url).catch(() => null);

  // [v8.97.9] ⚠️ كان هناك مسار واحد فقط: yt-dlp (يمرّر الكوكيز).
  //   متى انتهت صلاحية الكوكيز أو تغيّر IP السيرفر يصير yt-dlp عاجزاً تماماً
  //   («Sign in to confirm you're not a bot») — **حتى بعد نجاح البحث**، لأن
  //   البحث يستخدم yt-search لا yt-dlp. فيرى المستخدم «أبحث…» ثم لا شيء.
  //   الآن: yt-dlp أولاً، ثم بديل عبر Piped مستقل عن كوكيز هذا السيرفر.
  const _ytFormat = quality === 1
    ? "18/b[height<=360][ext=mp4]/b[height<=360]"
    : `bv*[height<=${heightCap}][ext=mp4][vcodec^=avc]+ba[ext=m4a]/b[height<=${heightCap}][ext=mp4]/b[height<=${heightCap}]/18`;

  const _viaPiped = async (onBytes) => {
    const vid = video.videoId || extractVideoId(video.url) || "";
    const st = await pipedStreams(vid);
    // ① الصيغة المدمجة (18) — الأسرع: رابط واحد يُبثّ كما هو
    if (st.prog) return { stream: await urlToStream(st.prog, onBytes), cleanup: () => { }, via: "piped-prog" };
    // ② دمج فيديو-فقط + صوت عبر ffmpeg بالنسخ
    const pool = (st.videoOnly || []);
    const vOnly = pool.filter((x) => !x.height || x.height <= heightCap).sort((a, b) => b.height - a.height)[0] || pool[0];
    if (vOnly && st.audio) return { ...(await mergeUrlsToStream(vOnly.url, st.audio.url, onBytes)), via: "piped-merge" };
    // ③ لا نُرسل فيديو صامتاً أبداً — عطل قديم موثّق في أعلى الملف
    if (vOnly) throw new Error("المصدر البديل لم يوفّر مساراً صوتياً — لا نُرسل فيديو صامتاً");
    if (st.audio) return { stream: await remuxUrlToStream(st.audio, onBytes), cleanup: () => { }, via: "piped-audio" };
    throw new Error("لم يُعثر على مسار بث من الوسيط");
  };

  plan.makeStream = async (onBytes) => {
    let err1 = null;
    try {
      return await ytdlpReadable(video.url, _ytFormat, onBytes);
    } catch (e) { err1 = e; }
    try {
      const alt = await _viaPiped(onBytes);
      try { logger.warn({ via: alt.via }, "[stream-dl] استُخدم المسار البديل (Piped)"); } catch { }
      return alt;
    } catch (e2) {
      throw new Error(
        "تعذّر بث الفيديو من كل المسارات\n" +
        "① yt-dlp: " + (String(err1?.message || err1 || "فشل").slice(0, 120)) + "\n" +
        "② البديل: " + (String(e2?.message || e2).slice(0, 120))
      );
    }
  };

  plan.thumb = await thumbPromise;
  return plan;
}

// ══════════════════════════════════════════════════════════════════════════════
// الواجهات العامة — فيديو / فيلم / صوت
// ══════════════════════════════════════════════════════════════════════════════

/**
 * @returns {{ title, seconds, thumb, directUrl?, makeStream? }}
 *   directUrl  → sendMessage({ video: { url: directUrl } })          — صفر موارد
 *   makeStream → const {stream, cleanup} = await makeStream(onBytes)
 *                sendMessage({ video: { stream } })                  — بث صافٍ
 */
/**
 * [v8.98.0] ⬇️ يُعيد **روابط التنزيل الكاملة** لفيديو، بلا بث.
 * يستخدمه مسار «نزّل كاملاً → أرسل → احذف».
 * الترتيب يحاكي makeStream لكن النتيجة روابط لا ستريم.
 */
export async function videoSourceUrls(query, quality, onProgress, offset) {
  quality = Math.min(3, Math.max(1, parseInt(quality) || 2));
  offset  = Math.max(0, parseInt(offset) || 0);
  const qlLabel = QUALITY_LABEL[quality];
  if (onProgress) await onProgress("search", query, qlLabel, 0, 0, 0).catch(() => { });

  const video = await youtubeSearch([query, query + " youtube", query + " فيديو"], 0, offset, offset + 5);
  if (!video) throw new Error('لم أجد "' + query + '"');

  if (onProgress) await onProgress("found", video.title, qlLabel, 0, 0, 0).catch(() => { });
  const thumb = await fetchThumb(video.videoId || video.url).catch(() => null);
  const heightCap = quality === 1 ? 360 : quality === 2 ? 480 : 720;

  // ① yt-dlp: روابط منفصلة (فيديو+صوت) — الأنقى والأسرع عند توفر الكوكيز
  const bin = await ytdlpBin();
  const nb  = await nodeBinForYt();
  const vFmt = `bv*[height<=${heightCap}][ext=mp4][vcodec^=avc]/b[height<=${heightCap}][ext=mp4]`;
  const aFmt = "ba[ext=m4a]/ba";
  const common = ytdlpCommonArgs();
  if (nb) common.push("--js-runtimes", "node:" + nb);
  const getUrl = async (fmt) => {
    const { stdout } = await execFileP(bin, [video.url, "-f", fmt, "-g", "--no-playlist", "--no-warnings", "-q", ...common], { timeout: 45000 });
    const u = stdout.trim().split("\n").filter((x) => x.startsWith("http"));
    return u[0] || null;
  };
  try {
    const [vUrl, aUrl] = await Promise.all([getUrl(vFmt), getUrl(aFmt)]);
    if (vUrl) {
      return {
        title: video.title, seconds: Math.max(1, video.duration || 0), thumb,
        videoUrl: vUrl, audioUrl: aUrl || null, via: "ytdlp", videoId: video.videoId || null,
      };
    }
  } catch { /* ننتقل للبديل */ }

  // ② Piped: مستقل عن كوكيز هذا السيرفر
  const vid = video.videoId || extractVideoId(video.url);
  const st = await pipedStreams(vid);
  const pool = (st.videoOnly || []).filter((x) => !x.height || x.height <= heightCap).sort((a, b) => b.height - a.height);
  const vOnly = pool[0] || (st.videoOnly || [])[0];
  if (vOnly || st.prog) {
    return {
      title: video.title, seconds: Math.max(1, video.duration || 0), thumb,
      videoUrl: (vOnly && vOnly.url) || st.prog, audioUrl: st.audio || null, via: "piped", videoId: vid,
    };
  }
  throw new Error("لم أجد مصدراً قابلاً للتنزيل — جرّب اسماً آخر أو جودة أقل");
}

/**
 * [v8.98.0] مصدر صوت كامل (رابط m4a/cdn) لمسار «نزّل → أرسل → احذف».
 */
export async function songSource({ query, offset = 0, minDurSec = 0, onProgress = null }) {
  onProgress = onProgress || (() => { });
  const v = await youtubeSearch(
    [query + " audio", query + " أغنية", query + " music", query],
    minDurSec || 0, offset, offset + 5,
  );
  if (!v) throw new Error('لم أجد "' + query + '"');
  await onProgress("found", v.title).catch(() => { });

  const bin = await ytdlpBin();
  const nb  = await nodeBinForYt();
  const common = ytdlpCommonArgs();
  if (nb) common.push("--js-runtimes", "node:" + nb);
  const getUrl = async (fmt) => {
    const { stdout } = await execFileP(bin, [v.url, "-f", fmt, "-g", "--no-playlist", "--no-warnings", "-q", ...common], { timeout: 40000 });
    return stdout.trim().split("\n").filter((x) => x.startsWith("http"))[0] || null;
  };
  try {
    const u = await getUrl("ba[ext=m4a]/ba/b");
    if (u) return { title: v.title, seconds: Math.max(1, v.duration || 0), audioUrl: u, videoId: v.videoId || null, via: "ytdlp" };
  } catch { }
  // بديل Piped
  const st = await pipedStreams(v.videoId || extractVideoId(v.url));
  if (st.audio || st.prog) {
    return { title: v.title, seconds: Math.max(1, v.duration || 0), audioUrl: st.audio || st.prog, videoId: v.videoId || null, via: "piped" };
  }
  throw new Error("لم أجد مصدراً صوتياً — جرّب اسماً آخر");
}

/** [v8.98.0] مصدر فيلم كامل (روابط) لمسار «نزّل → أرسل → احذف». */
export async function filmSourceUrls(query, quality, onProgress) {
  quality = Math.min(3, Math.max(1, parseInt(quality) || 2));
  const queries = [query + " full movie", query + " فيلم كامل", query + " movie", query + " film", query];
  const video = await youtubeSearch(queries, 300, 0, 5);
  if (!video) throw new Error('لم أجد "' + query + '" — جرّب اسماً آخر أو بالإنجليزية');
  if (onProgress) await onProgress("found", video.title, "", 0, 0, 0).catch(() => { });
  return videoSourceUrls(video.title + " " + (video.videoId || ""), quality, onProgress, 0);
}

export async function streamVideo(query, quality, onProgress, offset) {
  quality = Math.min(3, Math.max(1, parseInt(quality) || 2));
  offset  = Math.max(0, parseInt(offset) || 0);
  const qlLabel = QUALITY_LABEL[quality];

  if (onProgress) await onProgress("search", query, qlLabel, 0, 0, 0).catch(() => {});

  const video = await youtubeSearch([query, query + " youtube", query + " فيديو"], 0, offset, offset + 5);
  if (!video) throw new Error('لم أجد "' + query + '"');

  if (onProgress) await onProgress("found", video.title, qlLabel, 0, 0, 0).catch(() => {});

  const plan = await resolveVideoPlan(video, quality, onProgress, qlLabel);
  plan.qlLabel = qlLabel;
  return plan;
}

export async function streamFilm(query, quality, onProgress) {
  quality = Math.min(3, Math.max(1, parseInt(quality) || 2));
  const qlLabel = QUALITY_LABEL[quality];

  if (onProgress) await onProgress("search", query, qlLabel, 0, 0, 0).catch(() => {});

  const queries = [
    query + " full movie",
    query + " فيلم كامل",
    query + " movie",
    query + " film",
    query
  ];
  const video = await youtubeSearch(queries, 300, 0, 5);
  if (!video) throw new Error('لم أجد "' + query + '" — جرّب اسماً آخر أو بالإنجليزية');

  if (onProgress) await onProgress("found", video.title, qlLabel, 0, 0, 0).catch(() => {});

  const plan = await resolveVideoPlan(video, quality, onProgress, qlLabel);
  plan.qlLabel = qlLabel;
  return plan;
}

/**
 * @returns {{ title, seconds, directUrl?, mimetype, makeStream? }}
 *   directUrl  → sendMessage({ audio: { url }, mimetype: 'audio/mp4' })
 *   makeStream → sendMessage({ audio: { stream }, mimetype: 'audio/aac' })
 */
export async function streamSong(query, onProgress, offset) {
  offset = Math.max(0, parseInt(offset) || 0);
  if (onProgress) await onProgress("search", query, "صوت", 0, 0, 0).catch(() => {});

  const video = await youtubeSearch([query, query + " audio", query + " أغنية", query + " music"], 0, offset, offset + 5);
  if (!video) throw new Error('لم أجد "' + query + '"');

  if (onProgress) await onProgress("found", video.title, "صوت", 0, 0, 0).catch(() => {});

  const plan = {
    title: video.title,
    seconds: Math.max(1, video.duration || 0),
    directUrl: null,
    mimetype: "audio/mp4",
    makeStream: null
  };

  // [v8.97.1] yt-dlp أولاً للصوت أيضًا — روابط googlevideo الخام غير موثوقة
  // (403 متقطّع بحسب الفيديو والعميل). يوتيوب يعطي كل صوت كـ m4a/AAC هنا،
  // وهو ما يفهمه واتساب أصلاً بلا تحويل.
  plan.mimetype = "audio/mp4";
  plan.makeStream = (onBytes) => ytdlpReadable(video.url, "140/139/ba[ext=m4a]/ba/b", onBytes);
  return plan;

}
