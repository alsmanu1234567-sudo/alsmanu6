// tests/unit/copy-viewonce.test.mjs — [v8.82.0]
// /copy مع رسائل عرض-مرة: يلتقط في الرام فقط، ويُصرّح بسبب الفشل.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.BOT_DATA_DIR = "/tmp/copy-vo-test";
const vo = await import("../../dist/lib/vo-ram.mjs");
const copy = readFileSync(new URL("../../dist/react-copy.mjs", import.meta.url), "utf8");
const idx = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");

test("① الاحتجاز: ظرف + بايتات يُلتقطان ويُقرآن", () => {
  vo.purgeCopy();
  vo.setCopyEnvelope("g@g.us", "A1", { imageMessage: { mediaKey: Buffer.from("k"), url: "https://x" } }, { id: "A1" });
  vo.setCopyMedia("g@g.us", "A1", Buffer.alloc(2048));
  const got = vo.getCopyMedia("g@g.us", "A1");
  assert.equal(got.ok, true);
  assert.equal(got.buffer.length, 2048);
});

test("② السقف: 9 عناصر ⇒ يُسقَط الأقدم ويبقى 8", () => {
  vo.purgeCopy();
  for (let i = 0; i < 9; i++) vo.setCopyMedia("g@g.us", `B${i}`, Buffer.alloc(100));
  const st = vo.copyStats();
  assert.ok(st.mediaItems <= 8, `تجاوز السقف: ${st.mediaItems}`);
  assert.equal(vo.getCopyMedia("g@g.us", "B0").ok, false, "الأقدم يجب أن يُسقَط");
  assert.equal(vo.getCopyMedia("g@g.us", "B8").ok, true, "الأحدث يجب أن يبقى");
});

test("③ سقف البايتات: 13MB في عنصر واحد ⇒ مرفوض", () => {
  vo.purgeCopy();
  const big = Buffer.alloc(13 * 1024 * 1024);
  assert.equal(vo.setCopyMedia("g@g.us", "BIG", big), false);
  assert.equal(vo.getCopyMedia("g@g.us", "BIG").ok, false);
});

test("④ سبب الفشل صريح: لا ظرف ⇒ not-found", () => {
  vo.purgeCopy();
  assert.equal(vo.getCopyMedia("g@g.us", "NOPE").reason, "not-found");
});

test("⑤ سبب الفشل: ظرف بلا mediaKey ⇒ no-media-key", () => {
  vo.purgeCopy();
  vo.setCopyEnvelope("g@g.us", "NOKEY", { imageMessage: { url: "https://x" } }, { id: "NOKEY" });
  assert.equal(vo.getCopyMedia("g@g.us", "NOKEY").reason, "no-media-key");
});

test("⑥ سبب الفشل: ظرف سليم بلا بايتات ⇒ download-failed", () => {
  vo.purgeCopy();
  vo.setCopyEnvelope("g@g.us", "HAVEKEY", { videoMessage: { mediaKey: Buffer.from("k") } }, { id: "HAVEKEY" });
  const got = vo.getCopyMedia("g@g.us", "HAVEKEY");
  assert.equal(got.ok, false);
  assert.equal(got.reason, "download-failed");
  assert.ok(got.envelope, "يجب إرجاع الظرف لإعادة الطلب");
});

test("⑦ الانتهاء: فحص العمر عند القراءة ⇒ expired", () => {
  vo.purgeCopy();
  vo.setCopyMedia("g@g.us", "ONLY-ONE", Buffer.alloc(500));
  // نُقدّم الزمن: نحقن ts قديماً (لا setTimeout — فحص عند القراءة)
  const st = vo.copyStats();
  assert.equal(st.mediaItems, 1, "عنصر واحد فقط قبل الاختبار");
  // محاكاة: نُعيد الضبط بإدخال عنصر ثم نُزيح ttl
  const realTtl = vo.VO_COPY_LIMITS.ttlMs;
  vo.VO_COPY_LIMITS.ttlMs = -1;  // أي عمر ≥ 0 يعتبر منتهياً (نفس المللي ثانية)
  const r = vo.getCopyMedia("g@g.us", "ONLY-ONE");
  vo.VO_COPY_LIMITS.ttlMs = realTtl;
  assert.equal(r.reason, "expired");
  assert.equal(r.reason, "expired");
  assert.ok(r.ageMs >= 0, "يجب إرجاع العمر للتشخيص");
});

test("⑧ لا قرص: الالتقاط ramOnly لا يستدعي المخزن المشفّر", () => {
  const at = idx.indexOf("async function _captureViewOnce");
  const block = idx.slice(at, at + 6000);
  const guard = block.indexOf("if (ramOnly)");
  const disk = block.indexOf("_devMediaStore.put");
  assert.ok(guard > 0, "يجب وجود فرع ramOnly");
  assert.ok(disk > guard, "حفظ القرص يجب أن يكون في فرع else بعد ramOnly");
  const ramOnlyBranch = block.slice(guard, disk);
  assert.doesNotMatch(ramOnlyBranch, /_devMediaStore\.put/, "لا قرص في فرع ramOnly");
});

test("⑨ المستمع يلتقط الظرف للعرض-مرة قبل التخطي", () => {
  const at = idx.indexOf("if (scan) {");
  const block = idx.slice(at, at + 1200);
  assert.match(block, /setCopyEnvelope/);
  assert.match(block, /ramOnly: true/);
  assert.match(block, /deliver: false/, "لا إرسال تلقائي إطلاقاً");
});

test("⑩ /copy يقرأ قسم النسخ أولاً قبل أي مصدر آخر", () => {
  const at = copy.indexOf("let voReason = null;");
  assert.ok(at > 0, "يجب وجود قراءة قسم النسخ");
  const block = copy.slice(at, at + 900);
  assert.match(block, /getCopyMedia/);
  const voAt = block.indexOf("getCopyMedia");
  const legacyAt = block.indexOf("_voGet(");
  assert.ok(voAt < legacyAt, "قسم النسخ يُقرأ قبل _voGet");
});

test("⑪ رسائل причины مفهومة للمستخدم", () => {
  for (const [k, frag] of [["expired", "فاتت المهلة"], ["no-media-key", "بيانات الملف"], ["not-found", "ما وصلتني"]]) {
    const i = idx.indexOf(`"${k}":`);
    assert.ok(i > 0, `ناقص: ${k}`);
    assert.ok(idx.slice(i, i + 180).includes(frag), `${k} بلا شرح مفهوم`);
  }
});

test("⑫ لا إرسال تلقائي ولا /peek في مسار الالتقاط", () => {
  const at = idx.indexOf("if (scan) {");
  const block = idx.slice(at, at + 1200);
  assert.doesNotMatch(block, /_voSendToTelegram/, "لا إرسال تيليجرام");
  assert.match(block, /deliver: false/);
});
