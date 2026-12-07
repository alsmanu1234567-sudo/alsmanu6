/**
 * bootstrap/ffmpeg.mjs — [FFMPEG v8.72.0]
 * ──────────────────────────────────────────
 * ffmpeg مطلوب لتحويل الفيديو/الصورة إلى ملصق. الحزمة `ffmpeg-static` تُثبَّت
 * عبر npm كباقي المكتبات (بنفس مسار EXTERNAL_DEPS_DIR/node_modules)، لكن
 * ملفها التنفيذي يُنزَّل بسكربت install قد يفشل أو يُقطع.
 *
 * القاعدة هنا (مطابقة لسلوك باقي المكتبات):
 *   1) نستعمل نفس مسار node_modules الخارجي — لا مجلد خاص ولا نسخة داخل المشروع.
 *   2) إذا كان الملف التنفيذي موجوداً وسليماً ⇒ لا نُنزّل شيئاً (لا إعادة تثبيت).
 *   3) إذا كان ناقصاً/تالفاً ⇒ نُنزّله إلى نفس المسار مرة واحدة فقط.
 *   4) البوت يستخدم دائماً المسار الصحيح من هذه الوحدة (resolveFfmpegPath).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const RELEASE = process.env.FFMPEG_BINARY_RELEASE || "b6.1.1";
const MIRRORS = [
  (name) => `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}/${name}`,
  (name) => `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}/${name}?raw=1`,
];
const MIN_BYTES = 5 * 1024 * 1024; // أي ملف أصغر من ذلك إما تالف أو رسالة خطأ HTML

function binaryName() {
  const platform = process.env.npm_config_platform || process.platform;
  const arch = process.env.npm_config_arch || process.arch;
  return `ffmpeg-${platform}-${arch}.gz`;
}

/** مسار ملف ffmpeg-static داخل مجلد المكتبات الخارجي (نفس مسار باقي المكتبات). */
export function ffmpegStaticPath(externalDepsDir) {
  return join(externalDepsDir, "node_modules", "ffmpeg-static", "ffmpeg");
}

/** هل الملف التنفيذي صالح فعلاً (موجود + حجم معقول + ينفّذ)؟ */
export function isFfmpegUsable(path) {
  try {
    if (!existsSync(path)) return false;
    if (statSync(path).size < MIN_BYTES) return false;
    const out = spawnSync(path, ["-hide_banner", "-version"], { encoding: "utf8", timeout: 20000 });
    return out.status === 0 && /ffmpeg version/i.test(String(out.stdout || ""));
  } catch {
    return false;
  }
}

async function downloadTo(target, log = null) {
  const name = binaryName();
  const tmp = `${target}.tmp`;
  let lastError = "";
  for (const mirror of MIRRORS) {
    const url = mirror(name);
    try {
      log?.(`تنزيل ffmpeg من ${url.split("?")[0]}`);
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const gz = Buffer.from(await res.arrayBuffer());
      if (gz.length < 1024) {
        lastError = `حجم غير متوقع (${gz.length} بايت)`;
        continue;
      }
      // فكّ gzip يدوياً عبر zlib حتى لا نعتمد على أدوات النظام
      const { gunzipSync } = await import("node:zlib");
      const bin = gunzipSync(gz);
      if (bin.length < MIN_BYTES) {
        lastError = `الملف المفكوك صغير (${bin.length} بايت)`;
        continue;
      }
      writeFileSync(tmp, bin);
      chmodSync(tmp, 0o755);
      renameSync(tmp, target);
      return { ok: true, bytes: bin.length, url };
    } catch (error) {
      lastError = String(error?.message || error);
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch { }
    }
  }
  return { ok: false, error: lastError || "تعذّر التنزيل" };
}

/**
 * يضمن وجود ffmpeg في مسار المكتبات الخارجي.
 * @returns {Promise<{ok:boolean, path:string, action:'present'|'downloaded'|'failed', error?:string}>}
 */
export async function ensureFfmpeg(externalDepsDir, { log = null } = {}) {
  const target = ffmpegStaticPath(externalDepsDir);

  // ① موجود وسليم ⇒ لا نلمسه إطلاقاً
  if (isFfmpegUsable(target)) {
    return { ok: true, path: target, action: "present" };
  }

  // ② المسار محجوز لحزمة npm لكن الملف التنفيذي ناقص ⇒ نُكمله في مكانه
  mkdirSync(join(externalDepsDir, "node_modules", "ffmpeg-static"), { recursive: true });
  try {
    // إن كان هناك package.json للحزمة نبقيه — لا نحذف الحزمة، نُصلح ملفها فقط
    const pkg = join(externalDepsDir, "node_modules", "ffmpeg-static", "package.json");
    if (!existsSync(pkg)) {
      writeFileSync(pkg, JSON.stringify({ name: "ffmpeg-static", version: "5.3.0", main: "index.js" }, null, 2));
    }
    const idx = join(externalDepsDir, "node_modules", "ffmpeg-static", "index.js");
    if (!existsSync(idx)) {
      writeFileSync(idx, 'const path = require("path");\nmodule.exports = path.join(__dirname, "ffmpeg");\n');
    }
  } catch { }

  const got = await downloadTo(target, log);
  if (!got.ok) return { ok: false, path: target, action: "failed", error: got.error };
  if (!isFfmpegUsable(target)) return { ok: false, path: target, action: "failed", error: "الملف نُزّل لكنه لا ينفّذ" };
  return { ok: true, path: target, action: "downloaded", bytes: got.bytes };
}

/**
 * المسار الذي يجب أن يستخدمه البوت فعلياً.
 * الأولوية: FFMPEG_PATH (صريح) ← ffmpeg-static في المكتبات الخارجية ← PATH.
 */
export function resolveFfmpegPath({ externalDepsDir = "", explicit = process.env.FFMPEG_PATH } = {}) {
  if (explicit && isFfmpegUsable(explicit)) return explicit;
  if (externalDepsDir) {
    const candidate = ffmpegStaticPath(externalDepsDir);
    if (isFfmpegUsable(candidate)) return candidate;
  }
  // آخر محاولة: أي نسخة ffmpeg-static معروفة داخل المشروع (التوافق مع تشغيلات قديمة)
  for (const rel of ["node_modules/ffmpeg-static/ffmpeg", "../node_modules/ffmpeg-static/ffmpeg"]) {
    const p = join(process.cwd(), rel);
    if (isFfmpegUsable(p)) return p;
  }
  return "ffmpeg"; // يفشل بوضوح إن لم يوجد شيء
}

/** تقرير قصير لسجل التشغيل. */
export function describeFfmpeg(path) {
  if (!path || path === "ffmpeg") return "ffmpeg: غير متوفر (تحويل الملصقات سيفشل)";
  try {
    return `ffmpeg: ${path} (${(statSync(path).size / 1048576).toFixed(1)}MB)`;
  } catch {
    return `ffmpeg: ${path}`;
  }
}
