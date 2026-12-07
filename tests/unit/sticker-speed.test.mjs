// tests/unit/sticker-speed.test.mjs — [v8.77.0]
// compression_level 6 كان يستهلك 47 ثانية لملصق ثانيتين ⇒ يبدو كأن الأمر معلّق/فاشل.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../dist/lib/audio-sticker.mjs", import.meta.url), "utf8");

test("لا compression_level 6 في مسار الفيديو", () => {
  const i = src.indexOf("for (const attempt of attempts)");
  const block = src.slice(i, i + 800);
  assert.doesNotMatch(block, /"-compression_level", "6"/);
  assert.match(block, /attempt\.cl/);
});

test("المستويات 3-4 فقط (سريعة) والجودة من q", () => {
  const i = src.indexOf("const attempts = [");
  const block = src.slice(i, i + 400);
  for (const m of block.matchAll(/cl: (\d)/g)) {
    assert.ok(Number(m[1]) <= 4, `cl ${m[1]} بطيء جداً`);
  }
});

test("التصغير بـ bilinear (أسرع من lanczos) مع الحفاظ على 512", () => {
  assert.match(src, /force_original_aspect_ratio=decrease:flags=bilinear/);
  assert.match(src, /stickerSize: 512/);
});

test("threads محدّدة حتى لا تستهلك السيرفر", () => {
  assert.match(src, /"-threads", "2"/);
});
