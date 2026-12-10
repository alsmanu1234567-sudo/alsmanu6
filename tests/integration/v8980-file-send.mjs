// tests/integration/v8980-file-send.mjs
// [v8.98.0] اختبارات «نزّل كاملاً → أرسل → احذف»
// كل حالة هنا تمثّل عطلاً رآه المستخدم فعلاً.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { probeVideo, tempPath, removeQuiet } from "../../services/media/file-send.mjs";

const T = "/tmp/fsend-test";
function fresh() { rmSync(T, { recursive: true, force: true }); mkdirSync(T, { recursive: true }); return T; }

test("① moov بعد mdat يُرفض — سبب «خلل ما في ملف الفيديو»", async () => {
  fresh();
  const f = join(T, "bad.mp4");
  const b = Buffer.alloc(300000);
  b.write("ftyp", 4, "latin1"); b.write("isom", 8, "latin1");
  b.write("mdat", 1000, "latin1"); b.write("moov", 200000, "latin1");
  writeFileSync(f, b);
  const r = await probeVideo(f);
  assert.equal(r.ok, false, "ملف لا يشغّله واتساب قُبل");
  assert.match(r.reason, /faststart|moov/);
});

test("② moov قبل mdat يُقبل (faststart)", async () => {
  fresh();
  const f = join(T, "good.mp4");
  const b = Buffer.alloc(300000);
  b.write("ftyp", 4, "latin1"); b.write("isom", 8, "latin1");
  b.write("moov", 60, "latin1"); b.write("mdat", 1000, "latin1");
  writeFileSync(f, b);
  const r = await probeVideo(f);
  assert.equal(r.ok, true, "ملف سليم رُفض");
});

test("③ نموذج مجزّأ (moov في النهاية فقط) يُرفض", async () => {
  fresh();
  const f = join(T, "end.mp4");
  const b = Buffer.alloc(300000);
  b.write("ftyp", 4, "latin1"); b.write("isom", 8, "latin1");
  b.write("mdat", 1000, "latin1"); b.write("moov", 290000, "latin1");
  writeFileSync(f, b);
  const r = await probeVideo(f);
  assert.equal(r.ok, false);
});

test("④ ملف صغير جداً (تنزيل ناقص) يُرفض", async () => {
  fresh();
  const f = join(T, "tiny.mp4");
  writeFileSync(f, Buffer.alloc(400));
  const r = await probeVideo(f);
  assert.equal(r.ok, false);
  assert.match(r.reason, /صغير|ناقص/);
});

test("⑤ غير MP4 يُرفض", async () => {
  fresh();
  const f = join(T, "x.mp4");
  writeFileSync(f, Buffer.alloc(300000, 65));
  const r = await probeVideo(f);
  assert.equal(r.ok, false);
  assert.match(r.reason, /ftyp/);
});

test("⑥ ملف غير موجود يُرفض بلا انهيار", async () => {
  const r = await probeVideo("/tmp/definitely-not-here.mp4");
  assert.equal(r.ok, false);
  assert.ok(r.reason);
});

test("⑦ tempPath ينشئ مسارات فريدة", () => {
  const a = tempPath("v", "mp4"), b = tempPath("v", "mp4");
  assert.notEqual(a, b);
  assert.match(a, /\.mp4$/);
});

test("⑧ removeQuiet يحذف ولا يرمي على غير الموجود", () => {
  fresh();
  const f = join(T, "del.mp4");
  writeFileSync(f, "x");
  assert.equal(removeQuiet(f), true);
  assert.equal(existsSync(f), false);
  assert.equal(removeQuiet(f), false);
  assert.equal(removeQuiet(null), false);
});
