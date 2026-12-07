// dist/lib/media-stream.mjs — [MEDIA-STREAM v8.65.0] تنزيل وسائط واتساب مشفّرة إلى ملف
// ═══════════════════════════════════════════════════════════════════════════════
// لماذا هذا الملف؟
// downloadMediaMessage في Baileys ينزّل الملف كـ Buffer في الذاكرة إذا كان أصغر من
// 64MB، ثم نمرّره لـ ffmpeg. مع فيديوهات واتساب هذا يعني:
//   • استهلاك ذاكرة كبير (وربما فشل صامت على الاستضافات الصغيرة).
//   • ثم نرفض الملف إن كان كبيراً ⇒ «الملصق لا يعمل على الفيديوهات».
// هنا ننزّل ونفكّ التشفير **بثّاً** (streaming) إلى ملف مؤقت، فلا ذاكرة كبيرة
// ولا حاجة لتمرير Buffer إلى ffmpeg. الصيغة:
//   ملف واتساب = [وسائط مشفّرة AES-256-CBC] ++ [10 بايت MAC]
//   المفاتيح = HKDF-SHA256(mediaKey, info="WhatsApp <Type> Keys", 112 بايت)
// ═══════════════════════════════════════════════════════════════════════════════
import { createDecipheriv, hkdfSync } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const MEDIA_INFO = {
  image: "WhatsApp Image Keys",
  video: "WhatsApp Video Keys",
  audio: "WhatsApp Audio Keys",
  document: "WhatsApp Document Keys",
  sticker: "WhatsApp Image Keys",
  ptv: "WhatsApp Video Keys",
};

export const STREAM_LIMITS = {
  maxBytes: 120 * 1024 * 1024,   // حدّ أعلى للتنزيل (فيديو طويل)
  timeoutMs: 60_000,
};

/** مفاتيح الوسائط من mediaKey (نفس حساب Baileys). */
export function mediaKeys(mediaKey, kind = "video") {
  const key = Buffer.isBuffer(mediaKey) ? mediaKey : Buffer.from(mediaKey || []);
  if (key.length !== 32) throw new Error("mediaKey غير صالح (المطلوب 32 بايت)");
  const info = Buffer.from(MEDIA_INFO[kind] || MEDIA_INFO.video);
  const expanded = Buffer.from(hkdfSync("sha256", key, Buffer.alloc(32, 0), info, 112));
  return {
    cipherKey: expanded.subarray(0, 32),
    iv: expanded.subarray(32, 48),
    macKey: expanded.subarray(48, 80),
  };
}

/** يبني رابط التنزيل من directPath عند غياب url. */
export function urlFromDirectPath(directPath) {
  const dp = String(directPath || "").trim();
  if (!dp) return null;
  if (/^https?:\/\//i.test(dp)) return dp;
  const host = dp.includes("/mms/") ? "https://media.whatsapp.net" : "https://mmg.whatsapp.net";
  return host + (dp.startsWith("/") ? dp : "/" + dp);
}

/**
 * ينزّل وسائط واتساب إلى ملف ويفكّ تشفيرها بثّاً.
 * @returns {Promise<{ok:boolean, path?:string, bytes?:number, error?:string, reason?:string}>}
 */
export async function downloadMediaToFile(media, destPath, { maxBytes = STREAM_LIMITS.maxBytes, timeoutMs = STREAM_LIMITS.timeoutMs, kind = "video", logger = null } = {}) {
  if (!media) return { ok: false, reason: "no-media", error: "لا توجد وسائط" };
  const url = media.url || urlFromDirectPath(media.directPath);
  if (!url) return { ok: false, reason: "no-url", error: "لا يوجد رابط تنزيل للوسائط" };
  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch { } }, timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { "ngrok-skip-browser-warning": "1" } });
    if (!response.ok || !response.body) {
      return { ok: false, reason: "http", error: `تعذّر التنزيل (HTTP ${response.status})` };
    }
    const encrypted = Readable.fromWeb(response.body);
    const out = createWriteStream(destPath);
    const key = media.mediaKey;
    if (!key) {
      // نادراً: وسائط غير مشفّرة
      await pipeline(encrypted, out);
      const info = await stat(destPath);
      return { ok: true, path: destPath, bytes: info.size, encrypted: false };
    }
    const { cipherKey, iv } = mediaKeys(key, kind);
    const decipher = createDecipheriv("aes-256-cbc", cipherKey, iv);
    // آخر 10 بايت في ملف واتساب هي MAC — لا تُفكّ ولا تُكتب
    let carry = Buffer.alloc(0);
    let written = 0;
    const stripMac = async function* (source) {
      for await (const chunk of source) {
        const buf = Buffer.concat([carry, Buffer.from(chunk)]);
        if (buf.length <= 10) { carry = buf; continue; }
        const usable = buf.subarray(0, buf.length - 10);
        carry = buf.subarray(buf.length - 10);
        written += usable.length;
        if (written > maxBytes) throw new Error("حجم الوسائط أكبر من الحد المسموح");
        yield usable;
      }
    };
    await pipeline(encrypted, stripMac, decipher, out);
    const info = await stat(destPath);
    try { logger?.info?.({ bytes: info.size, kind }, "[MEDIA-STREAM] نُزّلت الوسائط وفُكّ تشفيرها"); } catch { }
    return { ok: true, path: destPath, bytes: info.size, encrypted: true };
  } catch (error) {
    const message = String(error?.message || error);
    return {
      ok: false,
      reason: /أكبر من الحد/.test(message) ? "too-large" : controller.signal.aborted ? "timeout" : "download",
      error: message.slice(0, 200),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** مجلد مؤقت يُنظَّف تلقائياً بعد الاستخدام. */
export async function withMediaTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), "wamedia-"));
  try { return await fn(dir); } finally { rm(dir, { recursive: true, force: true }).catch(() => { }); }
}
