// اختبارات v8.65.0: تنزيل بثّي مشفّر + عمل «ملصق بصوت» على الفيديو والصور
import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { readFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "stk-"));
process.env.BOT_DATA_DIR = dir;
process.env.BOT_BASE_DIR = dir;

const M = await import("../../dist/lib/media-stream.mjs");
const Cmd = await import("../../dist/lib/audio-sticker-command.mjs");
const Sticker = await import("../../dist/lib/audio-sticker.mjs");

/** يبني ملف واتساب وهمياً: AES-256-CBC + 10 بايت MAC. */
function whatsappBlob(kind, head, size = 5000) {
  const mediaKey = randomBytes(32);
  const { cipherKey, iv } = M.mediaKeys(mediaKey, kind);
  const cipher = createCipheriv("aes-256-cbc", cipherKey, iv);
  const plain = Buffer.concat([Buffer.from(head), randomBytes(size)]);
  const enc = Buffer.concat([cipher.update(plain), cipher.final(), randomBytes(10)]);
  return { mediaKey, enc, plain };
}

test("مفاتيح الوسائط من mediaKey (32 بايت) وتُرفض غير الصالحة", () => {
  const keys = M.mediaKeys(randomBytes(32), "video");
  assert.equal(keys.cipherKey.length, 32);
  assert.equal(keys.iv.length, 16);
  assert.equal(keys.macKey.length, 32);
  assert.throws(() => M.mediaKeys(randomBytes(16), "video"), /mediaKey/);
});

test("التنزيل البثّي يفكّ التشفير بدقة بايت ببايت", async () => {
  const { mediaKey, enc, plain } = whatsappBlob("video", "ftypmp42", 9000);
  globalThis.fetch = async () => ({ ok: true, status: 200, body: Readable.toWeb(Readable.from([enc.subarray(0, 700), enc.subarray(700)])) });
  try {
    await M.withMediaTempDir(async (tmp) => {
      const dest = join(tmp, "v.mp4");
      const out = await M.downloadMediaToFile({ url: "https://mmg.whatsapp.net/x", mediaKey }, dest, { kind: "video" });
      assert.equal(out.ok, true);
      assert.equal(out.bytes, plain.length);
      assert.equal((await readFile(dest)).equals(plain), true);
    });
  } finally { delete globalThis.fetch; }
});

test("رابط مفقود وفشل HTTP يُرجعان سبباً واضحاً بلا رمي", async () => {
  assert.equal((await M.downloadMediaToFile(null, "/tmp/x", {})).reason, "no-media");
  assert.equal((await M.downloadMediaToFile({}, "/tmp/x", {})).reason, "no-url");
  assert.equal((await M.downloadMediaToFile({ directPath: "" }, "/tmp/x", {})).reason, "no-url");
  globalThis.fetch = async () => ({ ok: false, status: 403, body: null });
  try {
    const out = await M.downloadMediaToFile({ url: "https://x" }, "/tmp/x", {});
    assert.equal(out.ok, false);
    assert.match(out.error, /403/);
  } finally { delete globalThis.fetch; }
});

const fakeBaileys = () => ({
  proto: { Message: { StickerMessage: { encode: () => Buffer.from("") }, AudioMessage: { encode: () => Buffer.from("") } } },
  prepareWAMessageMedia: async (spec) => (spec.sticker
    ? { stickerMessage: { fileSha256: Buffer.alloc(32, 7), mediaKey: Buffer.alloc(32, 1), url: "https://x", directPath: "/v/x" } }
    : { audioMessage: { fileSha256: Buffer.alloc(32, 8), mediaKey: Buffer.alloc(32, 2), url: "https://y", directPath: "/v/y", seconds: 5 } }),
});

const fakeRunner = (exts = [".webp", ".ogg"]) => async (bin, args) => {
  for (const a of args) {
    if (typeof a !== "string") continue;
    if (a.endsWith(".webp")) writeFileSync(a, Buffer.alloc(2500, 3));
    if (a.endsWith(".ogg") && exts.includes(".ogg")) writeFileSync(a, Buffer.from("OggS-opus"));
  }
  return { stderr: "Duration: 00:00:09.20, start: 0" };
};

async function runCommand(message, converters) {
  return Cmd.handleAudioStickerCommand({
    sock: { relayMessage: async () => "ok", sendMessage: async () => ({}) },
    msg: { key: { id: "m-" + Math.random().toString(36).slice(2, 7), remoteJid: "1@g.us" }, message },
    jid: "1@g.us",
    baileys: fakeBaileys(),
    logger: null,
    dataDir: join(dir, "as"),
    stickerSeconds: 8,
    converters,
  });
}

test("فيديو: ملصق متحرك بصوت الفيديو بلا downloadMediaMessage (إصلاح no-download)", async () => {
  const vid = whatsappBlob("video", "ftypmp42", 300_000);   // أكبر من الحد القديم
  globalThis.fetch = async () => ({ ok: true, status: 200, body: Readable.toWeb(Readable.from([vid.enc])) });
  try {
    const res = await runCommand(
      { videoMessage: { url: "https://mmg.whatsapp.net/v", mediaKey: vid.mediaKey, seconds: 9, mimetype: "video/mp4" } },
      {
        toVideo: (input, opts) => Sticker.convertVideoToStickerWithAudio(input, { ...opts, runner: fakeRunner() }),
        toOpus: async () => ({ buffer: Buffer.from("OggS"), seconds: 2 }),
        chime: async () => ({ buffer: Buffer.from("OggS"), seconds: 1 }),
      },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.action, "sent");
    assert.equal(res.seconds, 8);
    assert.equal(res.fromVideoAudio, true, "الصوت يجب أن يأتي من الفيديو");
    assert.equal(res.hasAudio, true);
  } finally { delete globalThis.fetch; }
});

test("صورة: ملصق ثابت مع الصوت المحفوظ", async () => {
  const img = whatsappBlob("image", [0xff, 0xd8, 0xff], 60_000);
  globalThis.fetch = async () => ({ ok: true, status: 200, body: Readable.toWeb(Readable.from([img.enc])) });
  try {
    const res = await runCommand(
      { imageMessage: { url: "https://mmg.whatsapp.net/i", mediaKey: img.mediaKey, mimetype: "image/jpeg" } },
      {
        toWebp: (input, opts) => Sticker.convertImageToWebp(input, { ...opts, runner: fakeRunner() }),
        toOpus: async () => ({ buffer: Buffer.from("OggS"), seconds: 2 }),
        chime: async () => ({ buffer: Buffer.from("OggS"), seconds: 1 }),
      },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.action, "sent");
    assert.equal(res.hasAudio, true);
  } finally { delete globalThis.fetch; }
});

test("لا يوجد رفض «too-large» قبل المحاولة", () => {
  const src = readFileSyncSafe();
  assert.doesNotMatch(src, /if \(rawMedia\.length > mediaLimit \* 4\) return \{ ok: false, reason: "too-large" \}/);
  assert.match(src, /downloadToFile/);
  assert.match(src, /withMediaTempDir/);
});

test("المحوّلات تقبل مسار ملف لا Buffer فقط", async () => {
  const src = Sticker.convertVideoToStickerWithAudio.toString();
  assert.match(src, /typeof input === "string"/);
  assert.equal(typeof Sticker.convertMediaFileToSticker, "function");
});

import { readFileSync } from "node:fs";
function readFileSyncSafe() {
  return readFileSync(new URL("../../dist/lib/audio-sticker-command.mjs", import.meta.url), "utf8");
}
