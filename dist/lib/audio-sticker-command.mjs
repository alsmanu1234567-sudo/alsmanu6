// dist/lib/audio-sticker-command.mjs — [AUDIO-STICKER v8.26.0]
// أمر واتساب «!as» (قابل للتغيير): دمج ملصق/صورة/فيديو مع صوت وإرساله كـ«ملصق بصوت».
//
// الاستخدام:
//   1) ردّ على رسالة صوتية بالأمر  ⇒ يحفظ ذلك الصوت كصوتٍ افتراضي لهذه المحادثة.
//   2) أرسل الأمر مع ملصق/صورة/فيديو، أو ردّ على أحدها بالأمر ⇒ يرسل ملصقاً بصوت
//      (يستخدم الصوت المحفوظ، أو نغمة افتراضية إن لم يوجد).

import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  sendAudioSticker,
  convertAudioToOpus,
  convertImageToWebp,
  convertVideoToStickerWithAudio,
  convertMediaFileToSticker,
  clampStickerSeconds,
  makeDefaultChime,
  AUDIO_STICKER_LIMITS,
} from "./audio-sticker.mjs";
import { downloadMediaToFile, withMediaTempDir } from "./media-stream.mjs";

const MEDIA_KEYS = ["stickerMessage", "imageMessage", "videoMessage"];

/** يحلّ دوال Baileys اللازمة من أي شكل تصدير. */
export function resolveBaileysApi(baileys) {
  const root = baileys?.default && typeof baileys.default === "object" ? baileys.default : baileys;
  const proto = root?.proto || baileys?.proto || root?.WAProto || null;
  const prepare = typeof root?.prepareWAMessageMedia === "function"
    ? root.prepareWAMessageMedia
    : (typeof root?.Utils?.prepareWAMessageMedia === "function" ? root.Utils.prepareWAMessageMedia : null);
  const download = typeof root?.downloadMediaMessage === "function"
    ? root.downloadMediaMessage
    : (typeof root?.Utils?.downloadMediaMessage === "function" ? root.Utils.downloadMediaMessage : null);
  return { proto, prepare, download };
}

function contextInfoOf(message) {
  if (!message) return null;
  for (const key of ["extendedTextMessage", "imageMessage", "videoMessage", "stickerMessage", "audioMessage", "documentMessage"]) {
    const ctx = message[key]?.contextInfo;
    if (ctx) return ctx;
  }
  return null;
}

/**
 * [STICKER v8.62.0] يقرأ عدد الثواني المكتوب **بعد الكود نفسه** في نص الأمر.
 * أمثلة: "!as 8" ⇒ 8 · "!as8" ⇒ 8 · "!as 12s" ⇒ 12 · "!as" ⇒ null.
 * لا يلتقط أرقاماً في وسط نص آخر، ولا يعتبر الأمر نفسه رقماً.
 */
export function parseSecondsArg(text, command = "!as") {
  const body = String(text || "").trim();
  const cmd = String(command || "!as").trim();
  if (!body || !cmd) return null;
  const lower = body.toLowerCase();
  if (!lower.startsWith(cmd.toLowerCase())) return null;
  const rest = body.slice(cmd.length).trim();
  if (!rest) return null;
  const m = rest.match(/^(\d{1,2})\s*(?:s|sec|secs|ث|ثانية|ثواني|ثوانٍ)?$/i);
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.max(AUDIO_STICKER_LIMITS.minVideoSeconds, Math.min(AUDIO_STICKER_LIMITS.hardMaxVideoSeconds, value));
}

/** يجد الوسائط (ملصق/صورة/فيديو) في الرسالة نفسها أو في المقتبس. */
export function findMediaSource(msg) {
  const direct = MEDIA_KEYS.map((k) => msg?.message?.[k] && { key: k, media: msg.message[k], source: "message" });
  const hitDirect = direct.find(Boolean);
  if (hitDirect) return hitDirect;
  const ctx = contextInfoOf(msg?.message);
  const quoted = ctx?.quotedMessage;
  if (!quoted) return null;
  for (const k of MEDIA_KEYS) {
    if (quoted[k]) {
      return {
        key: k,
        media: quoted[k],
        source: "quoted",
        quotedKey: { remoteJid: msg?.key?.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
        quotedMessage: quoted,
      };
    }
  }
  return null;
}

/** يجد الصوت في الرسالة نفسها أو في المقتبس. */
export function findAudioSource(msg) {
  const direct = msg?.message?.audioMessage;
  if (direct) return { media: direct, source: "message" };
  const ctx = contextInfoOf(msg?.message);
  const quoted = ctx?.quotedMessage;
  if (quoted?.audioMessage) {
    return {
      media: quoted.audioMessage,
      source: "quoted",
      quotedKey: { remoteJid: msg?.key?.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
      quotedMessage: quoted,
    };
  }
  return null;
}

export function audioStorePath(dataDir, jid) {
  const safe = String(jid || "unknown").replace(/[^\w@.\-]/g, "_");
  return join(dataDir, `${safe}.ogg`);
}

/**
 * ينفّذ الأمر.
 * @returns {Promise<{ok:boolean, action?:string, reason?:string, bytes?:number}>}
 */
export async function handleAudioStickerCommand({
  sock, msg, jid, baileys, logger, dataDir,
  mediaLimit = AUDIO_STICKER_LIMITS.maxStickerItem,
  // [STICKER v8.61.0] مدة الفيديو المختارة من المستخدم (3–15 ثانية)
  stickerSeconds = AUDIO_STICKER_LIMITS.maxVideoSeconds,
  converters = {},   // للحقن في الاختبارات (ffmpeg غير متاح دائماً)
}) {
  const toOpus = converters.toOpus || convertAudioToOpus;
  const toWebp = converters.toWebp || convertImageToWebp;
  const toVideo = converters.toVideo || convertVideoToStickerWithAudio;
  const chime = converters.chime || makeDefaultChime;
  const wantedSeconds = clampStickerSeconds(stickerSeconds);
  const api = resolveBaileysApi(baileys);
  if (!api.proto) return { ok: false, reason: "no-proto" };
  if (!api.prepare) return { ok: false, reason: "no-prepare" };
  // [STICKER v8.65.0] لم نعد نشترط downloadMediaMessage: التنزيل البثّي يعمل
  // من url/directPath مباشرةً. كانت هذه الشروط تُفشل الميزة كاملةً (no-download)
  // إذا لم تُلتقط دالة Baileys من شكل التصدير. الصوت المحفوظ (!as) وحده يحتاجها.
  const canDownload = typeof api.download === "function";

  const mediaSrc = findMediaSource(msg);
  const audioSrc = findAudioSource(msg);

  const downloadAs = async (src) => {
    if (!canDownload) throw new Error("تنزيل Baileys غير متاح في هذه النسخة");
    const target = src.source === "quoted"
      ? { key: src.quotedKey, message: src.quotedMessage }
      : { key: msg?.key, message: msg?.message };
    const buf = await api.download(target, "buffer", {}, { logger, reuploadRequest: (m) => sock.updateMediaMessage?.(m) });
    if (!buf?.length) throw new Error("تنزيل فارغ");
    return buf;
  };

  // [STICKER v8.65.0] تنزيل الوسائط الكبيرة (فيديو) بثّاً إلى ملف — يتجاوز
  // حدّ الذاكرة وحدّ الحجم الذي كان يرفض الفيديوهات قبل التحويل.
  const downloadToFile = async (src, destPath) => {
    const media = src?.media || {};
    const kind = src?.key === "videoMessage" ? "video" : src?.key === "audioMessage" ? "audio" : "image";
    const streamed = await downloadMediaToFile(media, destPath, { kind, logger });
    if (streamed.ok) return { path: destPath, bytes: streamed.bytes, streamed: true };
    // احتياط: الطريقة القديمة (تعمل للوسائط الصغيرة وبعض الحالات الخاصة)
    try {
      const buf = await downloadAs(src);
      const { writeFile } = await import("node:fs/promises");
      await writeFile(destPath, buf);
      return { path: destPath, bytes: buf.length, streamed: false };
    } catch (error) {
      // نُظهر سبب التنزيل البثّي أولاً (غالباً هو الجذر: فك تشفير/شبكة)
      const streamReason = streamed.error || streamed.reason || "";
      const legacy = String(error?.message || error).slice(0, 140);
      return {
        path: null, bytes: 0,
        error: (streamReason ? "تنزيل: " + streamReason : "تنزيل: " + legacy).slice(0, 200),
        streamReason, legacy,
      };
    }
  };

  // الحالة 1: صوت فقط (بدون وسائط) ⇒ احفظه كصوت افتراضي للمحادثة
  if (audioSrc && !mediaSrc) {
    const raw = await downloadAs(audioSrc);
    const { buffer, seconds } = await toOpus(raw);
    await mkdir(dataDir, { recursive: true });
    await writeFile(audioStorePath(dataDir, jid), buffer);
    try { logger?.info?.({ jid, seconds }, "[AUDIO-STICKER] حُفظ الصوت الافتراضي للمحادثة"); } catch { }
    return { ok: true, action: "audio-saved", bytes: buffer.length, seconds };
  }

  if (!mediaSrc) return { ok: false, reason: "no-media" };

  // الحالة 2: وسائط ⇒ أرسل ملصقاً بصوت
  // [STICKER v8.65.0] لا نرفض أي حجم قبل المحاولة: الفيديو يُنزَّل بثّاً إلى
  // ملف ويُحوَّل من الملف. كان `too-large` يمنع كل فيديو واتساب عادي.
  let webp;
  let videoAudio = null;   // صوت مأخوذ من الفيديو نفسه
  const guarded = async (fn, reason) => {
    try { return await fn(); }
    catch (error) { if (!error?.reason) { try { error.reason = reason; } catch { } } throw error; }
  };
  if (mediaSrc.key === "stickerMessage") {
    // الملصق ويب-بي جاهز: ننزّله بثّاً إلى ملف ثم نقرأه (أو الطريقة القديمة)
    webp = await withMediaTempDir(async (dir) => {
      const dest = join(dir, "in.webp");
      const got = await downloadToFile(mediaSrc, dest);
      if (got.path) {
        const { readFile: rf } = await import("node:fs/promises");
        return { buffer: await rf(dest), animated: Boolean(mediaSrc.media?.isAnimated) };
      }
      const rawSticker = await downloadAs(mediaSrc);
      return { buffer: rawSticker, animated: Boolean(mediaSrc.media?.isAnimated) };
    });
  } else {
    webp = await guarded(() => withMediaTempDir(async (dir) => {
      // (سبب الفشل يُرفع كـ reason: "download" أو "convert" للرسالة العربية)
      const dest = join(dir, mediaSrc.key === "videoMessage" ? "in.mp4" : "in.img");
      const got = await downloadToFile(mediaSrc, dest);
      if (!got.path) {
        const error = new Error(got.error || "تعذّر تنزيل الوسائط");
        error.reason = "download";
        throw error;
      }
      if (mediaSrc.key === "videoMessage") {
        // [STICKER v8.72.0] الفيديو يُحوَّل من **المسار** وليس من Buffer.
        // أي انتقال إلى تمرير Buffer كان يجعل ffmpeg يفشل في تحديد الصيغة.
        try {
          logger?.info?.({ dest, bytes: got.bytes, seconds: wantedSeconds }, "[STICKER v8.72.0] تحويل فيديو من الملف");
          return await toVideo(dest, { seconds: wantedSeconds });
        } catch (err) {
          const msg = String(err?.message || err).slice(0, 300);
          logger?.warn?.({ err: msg, dest }, "[STICKER v8.72.0] فشل تحويل الفيديو");
          const e2 = new Error(`تعذّر تحويل الفيديو إلى ملصق: ${msg}`);
          e2.reason = "convert";
          throw e2;
        }
      }
      // صور/وسائط أخرى ⇒ ملصق ثابت من المسار مباشرةً
      return toWebp(dest, { animated: false });
    }), "convert");
    if (webp?.audioBuffer?.length) videoAudio = { buffer: webp.audioBuffer, seconds: webp.audioSeconds };
  }

  let audioBuffer = null;
  let audioSeconds = 1;
  // الأصوات المحفوظة (!as على رسالة صوتية) لا تُستخدم إلا لصورة/ملصق،
  // أما الفيديو فصوته هو الأصل ولا نستبدله.
  if (!videoAudio) {
    const stored = audioStorePath(dataDir, jid);
    if (existsSync(stored)) {
      try {
        audioBuffer = await readFile(stored);
        audioSeconds = AUDIO_STICKER_LIMITS.maxAudioSeconds;
      } catch { audioBuffer = null; }
    }
    if (!audioBuffer && audioSrc) {
      const raw = await downloadAs(audioSrc);
      const conv = await toOpus(raw);
      audioBuffer = conv.buffer;
      audioSeconds = conv.seconds;
    }
  }
  if (videoAudio) {
    audioBuffer = videoAudio.buffer;
    audioSeconds = videoAudio.seconds;
  }
  if (!audioBuffer) {
    const dflt = await chime();
    audioBuffer = dflt.buffer;
    audioSeconds = dflt.seconds;
  }

  const res = await sendAudioSticker({
    sock, jid, stickerBuffer: webp.buffer, audioBuffer,
    prepareWAMessageMedia: api.prepare, proto: api.proto, logger,
    replyToKey: null,
    converter: {
      toWebp: async (b) => ({ buffer: b, animated: webp.animated }),
      audioSeconds,
    },
  });
  return {
    ok: true, action: "sent", ...res,
    bytes: webp.buffer.length,
    seconds: webp.seconds || null,
    sourceSeconds: webp.sourceSeconds || null,
    hasAudio: Boolean(audioBuffer?.length) && audioSeconds > 0.2,
    fromVideoAudio: Boolean(videoAudio),
  };
}
