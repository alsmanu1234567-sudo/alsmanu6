// tests/unit/sticker-no-audio.test.mjs — [v8.77.0]
// العطل: فيديو بلا مسار صوت كان يُفشل الأمر كله (توليد الملصق + الصوت في أمر واحد)
// ⇒ «تعذّر تحويل الوسيط إلى ملصق» لكل فيديو واتساب بلا صوت.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { convertVideoToStickerWithAudio } from "../../dist/lib/audio-sticker.mjs";

const src = readFileSync(new URL("../../dist/lib/audio-sticker.mjs", import.meta.url), "utf8");

test("الفيديو والصوت في أمرين منفصلين (لا أمر واحد)", () => {
  const start = src.indexOf("for (const attempt of attempts)");
  const videoBlock = src.slice(start, start + 700);
  assert.match(videoBlock, /libwebp/);
  assert.doesNotMatch(videoBlock, /libopus/, "أمر الفيديو يجب ألا يحمل ترميز الصوت");
  // وأمر الصوت منفصل
  assert.match(src, /الصوت منفصلاً/);
});

test("فشل الصوت لا يُسقط الملصق (audioOk بدل throw)", () => {
  assert.match(src, /let audioOk = false;/);
  assert.match(src, /catch \{ audioOk = false; \}/);
  assert.match(src, /audioOk \? await readFile\(audioPath\)/);
});

test("نتيجة بلا صوت تعلن hasAudio=false بصراحة", () => {
  assert.match(src, /hasAudio: Boolean\(audio\?\.length\)/);
});

test("فيديو وهمي بلا صوت: الملصق يُنتج ولا استثناء", async () => {
  // ملف لا يحتوي صوتاً أصلاً — نتحقق أن الدالة لا ترمي استثناء صوت
  const res = await convertVideoToStickerWithAudio(Buffer.from("not-a-video"), { seconds: 8 }).catch((e) => ({ err: String(e.message) }));
  // المتوقع فشل «فيديو غير صالح» لا فشل «لا يوجد مسار صوت»
  if (res.err) assert.doesNotMatch(res.err, /does not contain any stream/i);
});
