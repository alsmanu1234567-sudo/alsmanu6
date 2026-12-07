// اختبارات v8.61.0: مدة الملصق المتحرك + صوت الفيديو + مدة الصوت الحقيقية
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const Sticker = await import("../../dist/lib/audio-sticker.mjs");

const ROOT = new URL("../../", import.meta.url).pathname;

test("مدة الملصق الافتراضية أكبر من 5 ثوانٍ وقابلة للاختيار 3–15", () => {
  assert.ok(Sticker.AUDIO_STICKER_LIMITS.maxVideoSeconds > 5);
  assert.equal(Sticker.AUDIO_STICKER_LIMITS.minVideoSeconds, 3);
  assert.equal(Sticker.AUDIO_STICKER_LIMITS.hardMaxVideoSeconds, 15);
  assert.equal(Sticker.clampStickerSeconds(0), 10);
  assert.equal(Sticker.clampStickerSeconds(7), 7);
  assert.equal(Sticker.clampStickerSeconds(1), 3);
  assert.equal(Sticker.clampStickerSeconds(99), 15);
});

test("محوّل الفيديو يخرج webp متحرك + صوت من نفس الفيديو (بلا ffmpeg حقيقي)", async () => {
  const fs = await import("node:fs");
  const calls = [];
  const runner = async (bin, args) => {
    calls.push(args);
    for (const path of args) {
      if (typeof path !== "string") continue;
      if (path.endsWith(".webp")) fs.writeFileSync(path, Buffer.alloc(2400, 1));
      if (path.endsWith(".ogg")) fs.writeFileSync(path, Buffer.from("OggS-fake-opus"));
    }
    return { stdout: "", stderr: "Duration: 00:00:08.40, start: 0.0" };
  };
  const out = await Sticker.convertVideoToStickerWithAudio(Buffer.from("fake-mp4"), { seconds: 7, runner });
  assert.equal(out.animated, true);
  assert.equal(out.seconds, 7);
  assert.ok(out.audioBuffer?.length, "يجب أن يحمل صوت الفيديو");
  assert.equal(out.hasAudio, true);
  assert.ok(out.sourceSeconds > 8);
  // أول نداء هو قراءة المدة، والثاني هو التحويل (يخرج الصورة والصوت معاً)
  const convertCalls = calls.filter((args) => args.includes("libwebp"));
  assert.equal(convertCalls.length, 1, "أمر ffmpeg واحد يخرج الصورة والصوت معاً");
  const args = convertCalls[0].join(" ");
  assert.match(args, /libwebp/);
  assert.match(args, /libopus/);
  assert.match(args, /-t 7/);
  assert.match(args, /-vn .*-ac 1/);
});

test("convertVideoToStickerWithAudio يحترم مدة الفيديو الأقصر من المطلوب", async () => {
  const fs = await import("node:fs");
  const runner = async (bin, args) => {
    for (const path of args) {
      if (typeof path !== "string") continue;
      if (path.endsWith(".webp")) fs.writeFileSync(path, Buffer.alloc(1000, 1));
      if (path.endsWith(".ogg")) fs.writeFileSync(path, Buffer.from("OggS"));
    }
    return { stdout: "", stderr: "Duration: 00:00:02.50, start: 0" };
  };
  const out = await Sticker.convertVideoToStickerWithAudio(Buffer.from("mp4"), { seconds: 12, runner });
  assert.ok(out.seconds <= 2.6, `المدة المحسوبة ${out.seconds} يجب ألا تتجاوز مدة الفيديو`);
});

test("sendAudioSticker يضبط مدة الصوت الحقيقية لا 5 ثوانٍ ثابتة", async () => {
  const src = readFileSync(ROOT + "dist/lib/audio-sticker.mjs", "utf8");
  assert.match(src, /converter\.audioSeconds/);
  assert.match(src, /audioMessage\.seconds = Math\.max\(1, Math\.round/);
});

test("أمر الملصق بصوت يمرّر المدة المختارة ويعرضها", async () => {
  const cmd = readFileSync(ROOT + "dist/lib/audio-sticker-command.mjs", "utf8");
  assert.match(cmd, /stickerSeconds = AUDIO_STICKER_LIMITS\.maxVideoSeconds/);
  assert.match(cmd, /convertVideoToStickerWithAudio/);
  assert.match(cmd, /fromVideoAudio/);
  const idx = readFileSync(ROOT + "dist/index.mjs", "utf8");
  assert.match(idx, /stickerSeconds: _asSeconds/);
  assert.match(idx, /let _asSeconds = Number\(myS\.stickerMins\) \|\| 10/);
});

test("ملصق الفيديو لا يستبدل صوته بالصوت المحفوظ", async () => {
  const cmd = readFileSync(ROOT + "dist/lib/audio-sticker-command.mjs", "utf8");
  assert.match(cmd, /if \(!videoAudio\) \{\s*\n\s*const stored/);
});

test("إعداد المدة محفوظ في رسائلي ضمن 3–15", () => {
  const src = readFileSync(ROOT + "dist/my-msgs.mjs", "utf8");
  assert.match(src, /stickerMins: Math\.max\(3, Math\.min\(15/);
  assert.match(src, /mymsgs_sticker_mins/);
  assert.match(src, /mymsgs_set_sticker_mins_/);
});

test("أمر !sticker يقبل الفيديو ويحوّله لملصق متحرك", () => {
  const idx = readFileSync(ROOT + "dist/index.mjs", "utf8");
  assert.match(idx, /stkQuoted\?\.imageMessage \|\| stkQuoted\?\.stickerMessage \|\| stkQuoted\?\.videoMessage/);
});

test("صفحة الانضمام التلقائي لا تتجاوز عرض الشاشة", () => {
  const css = readFileSync(ROOT + "public/auto-join-web.js", "utf8");
  assert.match(css, /\.aj-wrap\{[^}]*max-width:100%/);
  assert.match(css, /\.aj-table-wrap\{[^}]*max-width:100%/);
  assert.match(css, /overflow-wrap:anywhere/);
  // على الجوال يتحول الجدول إلى بطاقات
  assert.match(css, /@media\(max-width:560px\)[\s\S]*?\.aj-table thead\{display:none\}/);
  const page = readFileSync(ROOT + "dist/webapp.mjs", "utf8");
  assert.match(page, /#view\{overflow-x:clip\}/);
});
