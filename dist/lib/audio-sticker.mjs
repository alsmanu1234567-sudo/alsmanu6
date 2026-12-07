// dist/lib/audio-sticker.mjs — [AUDIO-STICKER v8.26.0]
// ملصق واتساب **بصوت** (Audio Sticker) — الطريقة الصحيحة المستخرجة من
// github.com/rafaelsupport/whatsapp-audio-sticker-bot (فحصتُ كوده سطراً سطراً).
//
// الفكرة: واتساب لا يعرف حقل «صوت داخل الملصق» في الرسالة العادية. الطريقة العاملة:
//   • نرفع ملف الـwebp وملف الـogg/Opus **منفصلين** عبر prepareWAMessageMedia.
//   • نُعيد تغليف الرسالة يدوياً في Protobuf بالشكل التالي:
//
//         Message
//          └─ 134 (FutureProofMessage)
//              └─ 1  (Message داخلي)
//                  └─ 26 (StickerMessage bytes) ++ 26 (AudioMessage bytes)
//
//   • نعترض proto.Message.encode لحظة إرسال الملصق فنكتب البايتات أعلاه بدل التغليف العادي.
//
// ملاحظة مهمة: تطبيق واتساب على الجوال (Android/iOS) هو الذي يشغّل الصوت؛
// واتساب ويب لا يشغّله. لذلك الاختبار يكون من الجوال.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile, readFile, mkdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomBytes, createHash } from "node:crypto";

const execFileAsync = promisify(execFile);
const _here = dirname(fileURLToPath(import.meta.url));

export const AUDIO_STICKER_LIMITS = {
  maxAudioSeconds: 5,        // ملف الصوت المرفق (Opus) — حدّ واتساب الصارم
  audioBitrate: "64k",
  audioRate: 48000,
  stickerSize: 512,
  // [STICKER v8.61.0] مدة الملصق المتحرك: كانت 5 ثوانٍ وكانت تقصّ الفيديو دائماً.
  // الافتراضي الآن 10 ثوانٍ (واتساب يقبل حتى ~10)، ويمكن للمستخدم اختيار 3–15.
  maxVideoSeconds: 10,
  minVideoSeconds: 3,
  hardMaxVideoSeconds: 15,
  videoFps: 15,
  videoSizeKB: 500,          // حدّ واتساب الرسمي للملصق المتحرك
  maxStickerItem: 900 * 1024,
};

/** مدة الملصق المطلوبة (تُقصّ على حدود واتساب). */
export function clampStickerSeconds(value, fallback = AUDIO_STICKER_LIMITS.maxVideoSeconds) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(AUDIO_STICKER_LIMITS.minVideoSeconds, Math.min(AUDIO_STICKER_LIMITS.hardMaxVideoSeconds, Math.round(n)));
}

// ───────────────────────── Protobuf wire (بلا أي مكتبة) ─────────────────────────

/** varint بحسب مواصفة Protobuf. */
export function varint(value, out = []) {
  let v = BigInt(value);
  if (v < 0n) throw new Error("varint سالب غير مدعوم");
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

/** حقل بطول محدَّد (wire type 2): tag + length + bytes. */
export function lengthDelimitedField(fieldNumber, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  const head = Buffer.from(varint((fieldNumber << 3) | 2));
  const lenBytes = Buffer.from(varint(buf.length));
  return Buffer.concat([head, lenBytes, buf]);
}

/**
 * يبني الحمولة النهائية: 134 → 1 → (26: sticker ++ 26: audio).
 * @param {Buffer} stickerBytes بايتات StickerMessage المُرمَّزة
 * @param {Buffer} audioBytes بايتات AudioMessage المُرمَّزة
 */
export function buildAudioStickerPayload(stickerBytes, audioBytes) {
  return buildAudioStickerParts(stickerBytes, audioBytes).field134;
}

/**
 * يفكّ الحمولة التي بنيناها (للاختبار/التشخيص).
 * ملاحظة: لا يمكن «تحليل» بايتات الملصق كحقول، لذلك نجد حقل الصوت الأخير
 * بالبحث عن وسم 26 الذي ينتهي بنهابة المخزن بالضبط.
 */
export function parseAudioStickerPayload(payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  const readVarintAt = (pos) => {
    let result = 0n, shift = 0n;
    for (let i = 0; i < 10; i++) {
      const b = buf[pos + i];
      if (b === undefined) return null;
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return { value: Number(result), size: i + 1 };
      shift += 7n;
    }
    return null;
  };
  const readFieldAt = (pos, end) => {
    const tag = readVarintAt(pos);
    if (!tag) return null;
    const field = tag.value >> 3;
    const wire = tag.value & 7;
    if (wire !== 2) return null;
    const len = readVarintAt(pos + tag.size);
    if (!len) return null;
    const start = pos + tag.size + len.size;
    const stop = start + len.value;
    if (stop > end) return null;
    return { field, start, stop, headerSize: tag.size + len.size };
  };

  const top = readFieldAt(0, buf.length);
  if (!top || top.field !== 134) return null;
  const inner = readFieldAt(top.start, top.stop);
  if (!inner || inner.field !== 1) return null;
  const stickerField = readFieldAt(inner.start, inner.stop);
  if (!stickerField || stickerField.field !== 26) return null;

  // من نهاية حمولة الحقل 26 ابحث عن وسم 26 ينتهي عند النهاية تماماً
  const bodyStart = stickerField.start;
  const bodyEnd = stickerField.stop;
  for (let pos = bodyEnd - 1; pos > bodyStart; pos--) {
    if (buf[pos] !== ((26 << 3) | 2)) continue;
    const f = readFieldAt(pos, bodyEnd);
    if (f && f.field === 26 && f.stop === bodyEnd) {
      return { stickerBytes: buf.subarray(bodyStart, pos), audioBytes: buf.subarray(f.start, f.stop), extraFields: 2 };
    }
  }
  return { stickerBytes: buf.subarray(bodyStart, bodyEnd), audioBytes: null, extraFields: 1 };
}

// ───────────────────────── الاعتراض على encode ─────────────────────────

const pending = new Map(); // base64(fileSha256) -> audioMessage
let _hookedProto = null;

function stickerKeyOf(message) {
  try {
    const sha = message?.stickerMessage?.fileSha256;
    if (!sha) return null;
    return Buffer.from(sha).toString("base64");
  } catch { return null; }
}

/**
 * يعترض proto.Message.encode مرة واحدة لكل كائن proto.
 * الكتابة تستخدم فقط الواجهة العامة للـWriter: uint32(tag) ثم bytes(payload)
 * (‏protobufjs يضيف الطول تلقائياً في bytes()).
 */
export function installEncodeHook(proto) {
  if (!proto?.Message?.encode) return false;
  if (_hookedProto === proto || proto.Message.encode.__audioSticker) return false;
  const original = proto.Message.encode.bind(proto.Message);

  const patched = function patchedEncode(message, writer) {
    const key = stickerKeyOf(message);
    const audioMessage = key ? pending.get(key) : null;
    if (!audioMessage) return original(message, writer);
    try {
      const stickerBuf = Buffer.from(proto.Message.StickerMessage.encode(message.stickerMessage).finish());
      const audioBuf = Buffer.from(proto.Message.AudioMessage.encode(audioMessage).finish());
      const { futureProof } = buildAudioStickerParts(stickerBuf, audioBuf);

      // writer جديد إن لم يُمرَّر: نطلبه من الترميز الأصلي لرسالة فارغة (لا يكتب شيئاً)
      const w = writer || original({});
      w.uint32((134 << 3) | 2);
      w.bytes(futureProof);

      const rest = { ...message };
      delete rest.stickerMessage;
      original(rest, w);
      return w;
    } catch {
      return original(message, writer);
    }
  };
  patched.__audioSticker = true;
  proto.Message.encode = patched;
  _hookedProto = proto;
  return true;
}

/** يبني أجزاء الحمولة (كل جزء بالبايتات الجاهزة). */
export function buildAudioStickerParts(stickerBytes, audioBytes) {
  const sticker = Buffer.isBuffer(stickerBytes) ? stickerBytes : Buffer.from(stickerBytes || []);
  const audio = Buffer.isBuffer(audioBytes) ? audioBytes : Buffer.from(audioBytes || []);
  if (!sticker.length) throw new Error("لا توجد بايتات ملصق");
  if (!audio.length) throw new Error("لا توجد بايتات صوت");
  const stickerWithAudio = Buffer.concat([sticker, lengthDelimitedField(26, audio)]);
  const innerMessage = lengthDelimitedField(26, stickerWithAudio);
  const futureProof = lengthDelimitedField(1, innerMessage);
  const field134 = lengthDelimitedField(134, futureProof);
  return { stickerWithAudio, innerMessage, futureProof, field134 };
}

/** يسجّل الصوت المرتبط بالملصق (قبل الإرسال) ويعيد مفتاح الإزالة. */
export function registerPendingAudio(stickerMessage, audioMessage) {
  const key = stickerKeyOf({ stickerMessage });
  if (!key) throw new Error("لم يُعرف مفتاح الملصق (fileSha256 مفقود)");
  pending.set(key, audioMessage);
  return key;
}

export function clearPendingAudio(key) {
  try { pending.delete(key); } catch { }
}

export function pendingCount() { return pending.size; }

/** لأغراض الاختبارات */
export function _resetAudioSticker() {
  pending.clear();
  _hookedProto = null;
}

// ───────────────────────── تحويل الوسائط ─────────────────────────

let _ffmpegCache = null;
/** [STICKER v8.72.0] مسار ffmpeg الجاهز للاستخدام من أي وحدة (ffmpeg-static أو FFMPEG_PATH). */
export function ffmpegPathForCli() { return ffmpegPath(); }
function ffmpegPath() {
  if (_ffmpegCache) return _ffmpegCache;
  // [FFMPEG v8.72.0] ① المسار الذي حدّده bootstrap (مجلد المكتبات الخارجي) — الأعلى أولوية
  if (process.env.FFMPEG_PATH && existsSync(process.env.FFMPEG_PATH)) return (_ffmpegCache = process.env.FFMPEG_PATH);
  // ② مجلد المكتبات الخارجي القياسي للبوت (خارج المشروع)
  for (const base of [process.env.BOT_EXTERNAL_DEPS_DIR, process.env.EXTERNAL_DEPS_DIR].filter(Boolean)) {
    const p = join(base, "node_modules", "ffmpeg-static", "ffmpeg");
    if (existsSync(p)) return (_ffmpegCache = p);
  }
  // [v8.27.1] ffmpeg-static موجود في dependencies ⇒ نستخدمه بدل الاعتماد على PATH
  for (const rel of ["node_modules/ffmpeg-static/ffmpeg", "../node_modules/ffmpeg-static/ffmpeg", "../../node_modules/ffmpeg-static/ffmpeg"]) {
    try {
      const p = join(_here, "..", rel);
      if (existsSync(p)) return (_ffmpegCache = p);
    } catch { }
  }
  try {
    const p = join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");
    if (existsSync(p)) return (_ffmpegCache = p);
  } catch { }
  return (_ffmpegCache = "ffmpeg");
}

/** مدة الملف من مخرجات ffmpeg -i (بلا ffprobe — ffmpeg-static لا يضمّه). */
async function durationFromFfmpeg(path, runner = execFileAsync) {
  try {
    const out = await runner(ffmpegPath(), ["-hide_banner", "-i", path], { timeout: 15000 }).catch((e) => e);
    const text = String(out?.stderr || out?.message || "");
    const m = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (!m) return null;
    const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    return Number.isFinite(secs) ? secs : null;
  } catch { return null; }
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), "ast-"));
  try { return await fn(dir); } finally { rm(dir, { recursive: true, force: true }).catch(() => { }); }
}

/** صوت → Ogg/Opus مونو 48kHz ≤5 ثوانٍ (المطلوب لملصق واتساب). */
export async function convertAudioToOpus(input, { seconds = AUDIO_STICKER_LIMITS.maxAudioSeconds, runner = execFileAsync } = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  if (!buf.length) throw new Error("ملف صوتي فارغ");
  return withTempDir(async (dir) => {
    const inPath = join(dir, "in.bin");
    const outPath = join(dir, "out.ogg");
    await writeFile(inPath, buf);
    await runner(ffmpegPath(), [
      "-y", "-i", inPath,
      "-t", String(seconds),
      "-ac", "1",
      "-ar", String(AUDIO_STICKER_LIMITS.audioRate),
      "-c:a", "libopus",
      "-b:a", AUDIO_STICKER_LIMITS.audioBitrate,
      "-f", "ogg",
      outPath,
    ], { timeout: 30000 });
    const out = await readFile(outPath);
    if (!out.length) throw new Error("فشل تحويل الصوت إلى Opus");
    const real = await durationFromFfmpeg(outPath, runner);
    const finalSeconds = Math.max(0.5, Math.min(seconds, real ?? seconds));
    return { buffer: out, seconds: finalSeconds };
  });
}

/**
 * [STICKER v8.61.0] فيديو → WebP متحرك مع **صوته**.
 * سبب وجودها: الطريقة القديمة (`convertImageToWebp` مع `-an`) كانت تحذف الصوت
 * وترفض الفيديو الأطول من المدة القصوى. الآن:
 *   • نقرأ مدة الفيديو الحقيقية ونقصّها على المدة المختارة (افتراضي 10ث، حتى 15).
 *   • نُخرج مسارين: webp متحرك (فيديو) + ogg/Opus (نفس صوت الفيديو) في نفس
 *     الأمر ffmpeg، ونُعيدهما معاً ليُبنى «الملصق بصوت» من الفيديو مباشرة.
 *   • نضبط الجودة تلقائياً حتى يبقى حجم الملصق تحت حدّ واتساب.
 * [STICKER v8.65.0] يقبل **مسار ملف** أو Buffer: ffmpeg يعمل على المسار مباشرةً
 * فلا نمرّر فيديو كامل الذاكرة إلى ffmpeg.
 */
export async function convertVideoToStickerWithAudio(input, {
  seconds = AUDIO_STICKER_LIMITS.maxVideoSeconds,
  fps = AUDIO_STICKER_LIMITS.videoFps,
  size = AUDIO_STICKER_LIMITS.stickerSize,
  runner = execFileAsync,
} = {}) {
  const externalPath = typeof input === "string" ? input : null;
  const buf = externalPath ? null : (Buffer.isBuffer(input) ? input : Buffer.from(input || []));
  if (!externalPath && !buf?.length) throw new Error("ملف فيديو فارغ");
  const clip = clampStickerSeconds(seconds);
  return withTempDir(async (dir) => {
    const inPath = externalPath || join(dir, "in.bin");
    const outPath = join(dir, "out.webp");
    const audioPath = join(dir, "out.ogg");
    if (!externalPath) await writeFile(inPath, buf);
    const duration = (await durationFromFfmpeg(inPath, runner)) ?? clip;
    const useSeconds = Math.max(0.6, Math.min(clip, duration));
    const vf = (quality) =>
      `scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=bilinear,` +
      `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,` +
      `fps=${fps},format=rgba`;
    // نحاول جودات متنازلة حتى ينزل الحجم تحت حدّ الملصق
    const attempts = [
      { q: 72, cl: 4, vf: vf(72), extra: ["-b:v", "0"] },
      { q: 58, cl: 4, vf: vf(58), extra: ["-b:v", "0"] },
      { q: 40, cl: 3, vf: vf(40), extra: ["-b:v", "0"] },
    ];
    let out = null;
    let used = attempts[0];
    // [STICKER v8.77.0] 🎯 العطل الجذري: كان الفيديو والصوت يُنفّذان في أمر ffmpeg واحد.
    // أي فيديو **بلا مسار صوت** (شائع جداً في فيديوهات واتساب) يجعل ffmpeg يفشل بـ
    // «Output file does not contain any stream» ⇒ يُلغى الأمر كله ⇒ «تعذّر تحويل الوسيط إلى ملصق».
    // الحل: الفيديو أولاً (لا يفشل أبداً)، ثم الصوت في أمر منفصل يُتجاهل فشله.
    for (const attempt of attempts) {
      used = attempt;
      await runner(ffmpegPath(), [
        "-y", "-i", inPath,
        "-t", String(useSeconds),
        "-vf", attempt.vf,
        "-c:v", "libwebp", "-lossless", "0", "-q:v", String(attempt.q),
        // [STICKER v8.77.0] ⚡ compression_level 6 كان يستهلك 47 ثانية لملصق 2 ثانية
        // (مسح كامل) مما يجعل الأمر يبدو معلّقاً في واتساب. المستوى 4 يُنتج نفس
        // الجودة تقريباً في نصف ثانية. وفي كل الأحوال: لا ننزل تحت 3.
        "-compression_level", String(attempt.cl ?? 4), "-loop", "0", "-an",
        "-threads", "2", outPath,
      ], { timeout: 60000 });
      out = await readFile(outPath).catch(() => null);
      if (out?.length && out.length <= AUDIO_STICKER_LIMITS.videoSizeKB * 1024) break;
    }
    // الصوت منفصلاً — فيديو بلا صوت ليس عطلاً، الملصق يُرسل بلا صوت.
    let audioOk = false;
    try {
      await runner(ffmpegPath(), [
        "-y", "-i", inPath,
        "-t", String(Math.min(useSeconds, AUDIO_STICKER_LIMITS.maxAudioSeconds)),
        "-vn", "-ac", "1", "-ar", String(AUDIO_STICKER_LIMITS.audioRate),
        "-c:a", "libopus", "-b:a", AUDIO_STICKER_LIMITS.audioBitrate, "-f", "ogg", audioPath,
      ], { timeout: 60000 });
      audioOk = true;
    } catch { audioOk = false; }
    if (!out?.length) throw new Error("فشل تحويل الفيديو إلى WebP");
    const audio = audioOk ? await readFile(audioPath).catch(() => null) : null;
    const audioSeconds = audio?.length ? Math.min(AUDIO_STICKER_LIMITS.maxAudioSeconds, useSeconds) : 0;
    return {
      buffer: out,
      animated: true,
      audioBuffer: audio?.length ? audio : null,
      audioSeconds,
      seconds: useSeconds,
      sourceSeconds: duration,
      hasAudio: Boolean(audio?.length),
      quality: used.q,
    };
  });
}

/** صورة/ملصق → WebP 512×512. */
export async function convertImageToWebp(input, { animated = false, fps = AUDIO_STICKER_LIMITS.videoFps, seconds = AUDIO_STICKER_LIMITS.maxVideoSeconds, runner = execFileAsync } = {}) {
  const externalPath = typeof input === "string" ? input : null;
  const buf = externalPath ? null : (Buffer.isBuffer(input) ? input : Buffer.from(input || []));
  if (!externalPath && !buf?.length) throw new Error("ملف فارغ");
  return withTempDir(async (dir) => {
    const inPath = externalPath || join(dir, "in.bin");
    const outPath = join(dir, "out.webp");
    if (!externalPath) await writeFile(inPath, buf);
    const size = AUDIO_STICKER_LIMITS.stickerSize;
    const args = animated
      ? ["-y", "-i", inPath, "-t", String(clampStickerSeconds(seconds)),
        "-vf", `scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,fps=${fps}`,
        "-c:v", "libwebp", "-lossless", "0", "-q:v", "70", "-loop", "0", "-an", outPath]
      : ["-y", "-i", inPath,
        "-vf", `scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
        "-c:v", "libwebp", "-lossless", "1", "-loop", "0", outPath];
    await runner(ffmpegPath(), args, { timeout: 60000 });
    const out = await readFile(outPath);
    if (!out.length) throw new Error("فشل تحويل الصورة إلى WebP");
    return { buffer: out, animated };
  });
}

/** صوت افتراضي مُصنَّع (نغمة قصيرة) — لا يحتاج أي ملف خارجي. */
export async function makeDefaultChime({ runner = execFileAsync } = {}) {
  return withTempDir(async (dir) => {
    const outPath = join(dir, "chime.ogg");
    await runner(ffmpegPath(), [
      "-y", "-f", "lavfi", "-i", "sine=frequency=880:duration=0.45",
      "-f", "lavfi", "-i", "sine=frequency=1320:duration=0.55",
      "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1,afade=t=out:st=0.8:d=0.2",
      "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "64k", "-t", "1.2", outPath,
    ], { timeout: 30000 });
    const out = await readFile(outPath);
    return { buffer: out, seconds: 1.2 };
  });
}

// ───────────────────────── الإرسال ─────────────────────────

/**
 * يرسل ملصقاً بصوت.
 * @param {object} p
 * @param {any} p.sock سوكت Baileys (فيه relayMessage و waUploadToServer)
 * @param {string} p.jid الهدف
 * @param {Buffer} p.stickerBuffer بايتات webp (أو صورة/فيديو تُحوَّل)
 * @param {Buffer} p.audioBuffer بايتات الصوت (أي صيغة)
 * @param {(m:any,o:any)=>Promise<any>} p.prepareWAMessageMedia
 * @param {any} p.proto WAProto
 */
export async function sendAudioSticker({ sock, jid, stickerBuffer, audioBuffer, prepareWAMessageMedia, proto, logger, replyToKey = null, converter = {} }) {
  if (!sock?.relayMessage) throw new Error("السوكت لا يدعم relayMessage");
  if (!prepareWAMessageMedia) throw new Error("prepareWAMessageMedia غير متاح");
  if (!proto?.Message?.StickerMessage?.encode) throw new Error("WAProto غير متاح");

  // [STICKER v8.61.0] المدة الحقيقية للصوت (كانت 5 ثوانٍ ثابتة ⇒ شريط الصوت خطأ)
  const audioSeconds = Number(converter.audioSeconds) > 0
    ? Math.min(AUDIO_STICKER_LIMITS.maxAudioSeconds, Number(converter.audioSeconds))
    : AUDIO_STICKER_LIMITS.maxAudioSeconds;
  const audio = audioBuffer?.length
    ? { buffer: audioBuffer, seconds: audioSeconds }
    : await (converter.makeDefaultChime || makeDefaultChime)();
  const webp = converter.toWebp ? await converter.toWebp(stickerBuffer) : { buffer: stickerBuffer };

  installEncodeHook(proto);

  // [AUDIO-STICKER v8.27.1] خطأ حقيقي كان يمنع الإرسال:
  // prepareWAMessageMedia يتوقع **مسار ملف** في `url` وليس Buffer
  // (كان يرمي: "The argument 'path' must be a string … Received <Buffer 52 49 46 46>" = RIFF/WebP).
  const { stickerMedia, audioMedia } = await withTempDir(async (dir) => {
    const stickerPath = join(dir, "sticker.webp");
    const audioPath = join(dir, "audio.ogg");
    await writeFile(stickerPath, webp.buffer);
    await writeFile(audioPath, audio.buffer);
    const stickerMedia = await prepareWAMessageMedia(
      { sticker: { url: stickerPath } },
      { upload: sock.waUploadToServer },
    );
    const audioMedia = await prepareWAMessageMedia(
      { audio: { url: audioPath }, mimetype: "audio/ogg; codecs=opus", ptt: false },
      { upload: sock.waUploadToServer },
    );
    return { stickerMedia, audioMedia };
  });

  const stickerMessage = stickerMedia.stickerMessage;
  stickerMessage.width = AUDIO_STICKER_LIMITS.stickerSize;
  stickerMessage.height = AUDIO_STICKER_LIMITS.stickerSize;
  stickerMessage.isAnimated = Boolean(webp.animated);
  stickerMessage.stickerSentTs = Date.now();
  stickerMessage.isAvatar = false;
  stickerMessage.isAiSticker = false;
  stickerMessage.isLottie = false;
  // دائماً اضبط المدة الفعلية (واتساب يعتمد عليها في تشغيل الصوت كاملاً)
  audioMedia.audioMessage.seconds = Math.max(1, Math.round(Number(audio.seconds) || 1));
  audioMedia.audioMessage.ptt = false;
  if (replyToKey) stickerMessage.contextInfo = { stanzaId: replyToKey.id, participant: replyToKey.participant || undefined, remoteJid: replyToKey.remoteJid };

  const key = registerPendingAudio(stickerMessage, audioMedia.audioMessage);
  try {
    const messageId = "3EB0" + randomBytes(9).toString("hex").toUpperCase();
    await sock.relayMessage(jid, { stickerMessage }, { messageId });
    try { logger?.info?.({ jid, messageId, animated: Boolean(webp.animated) }, "[AUDIO-STICKER] أُرسل ملصق بصوت"); } catch { }
    return { ok: true, messageId };
  } finally {
    clearPendingAudio(key);
  }
}

/** بصمة قصيرة للملصق (للتشخيص). */
export function stickerFingerprint(buf) {
  try { return createHash("sha256").update(buf).digest("hex").slice(0, 16); } catch { return null; }
}

/** يضمن وجود مجلد تخزين الأصوات. */
export async function ensureAudioDir(dir) {
  try { await mkdir(dir, { recursive: true }); return true; } catch { return false; }
}

/**
 * [STICKER v8.65.0] واجهة موحّدة: مسار ملف أو Buffer ⇒ ملصق.
 * video=true يُخرج الصوت أيضاً (ogg/Opus) من نفس الفيديو.
 */
export async function convertMediaFileToSticker(input, options = {}) {
  const fromPath = typeof input === "string";
  const read = async () => (fromPath ? await readFile(input) : (Buffer.isBuffer(input) ? input : Buffer.from(input || [])));
  return options.video
    ? convertVideoToStickerWithAudio(input, options)
    : convertImageToWebp(fromPath ? input : await read(), options);
}
