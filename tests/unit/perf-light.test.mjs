// tests/unit/perf-light.test.mjs — [v8.78.0]
// البوت أخف وأسرع بلا فقدان أي ميزة:
//  - أعلام كومة أذكى + تحرير استباقي عند الضغط فقط
//  - خرائط بحد أقصى (لا نمو غير محدود)
//  - مخزن الرسائل أخف مع بقاء إعادة الإرسال
//  - view-once موقوفة ومحذوفة
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BoundedMap, perfHeapFlags, createGcHint, slimMessageForStore, describePerf } from "../../bootstrap/perf.mjs";

test("BoundedMap: يحترم الحد ويسقط الأقدم", () => {
  const m = new BoundedMap(10);
  for (let i = 0; i < 50; i++) m.set(`k${i}`, i);
  assert.equal(m.size, 10);
  assert.equal(m.has("k49"), true);
  assert.equal(m.has("k0"), false);
  assert.equal(m.evictions, 40);
});

test("BoundedMap.prune يحذف المنتهي فقط", () => {
  const m = new BoundedMap(100);
  m.set("old", { at: Date.now() - 10_000 });
  m.set("new", { at: Date.now() });
  assert.equal(m.prune(5_000), 1);
  assert.equal(m.has("new"), true);
});

test("perfHeapFlags: سقف معقول + semi صغير", () => {
  const f = perfHeapFlags(512).join(" ");
  assert.match(f, /--max-old-space-size=\d+/);
  assert.match(f, /--max-semi-space-size=8/);
  // احترام قيمة المستخدم
  process.env.BOT_NODE_MAX_OLD_SPACE_MB = "300";
  assert.match(perfHeapFlags(512).join(" "), /--max-old-space-size=300/);
  delete process.env.BOT_NODE_MAX_OLD_SPACE_MB;
});

test("createGcHint لا يحرّر بلا داعٍ ولا بشكل متكرر", () => {
  const h = createGcHint({ limitMb: 512, thresholdRatio: 0.9 });
  if (!h.active) return; // بلا --expose-gc
  assert.equal(h.tick(100), false); // أقل من العتبة
  assert.equal(h.tick(500), true);  // فوقها ⇒ تحرير
  assert.equal(h.tick(500), false); // فوراً بعدها ⇒ لا تكرار
});

test("slimMessageForStore يبقي النص والوسائط ويقصّ الضخم", () => {
  const small = { conversation: "مرحبا" };
  assert.equal(slimMessageForStore(small), small);
  const big = { conversation: "x".repeat(40_000), imageMessage: { url: "u" }, junkField: { a: 1 } };
  const slim = slimMessageForStore(big);
  assert.ok(slim.conversation && slim.imageMessage);
  assert.equal(slim.junkField, undefined);
});

test("وصف الأداء يُنتج سطراً مفهوماً", () => {
  assert.match(describePerf(512), /\[PERF\]/);
});

test("view-once موقوفة افتراضياً ويمكن تشغيلها بمتغيّر فقط", () => {
  const bundle = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  assert.match(bundle, /VIEW_ONCE_ENABLED === "1" \? \(ms\.viewOnceEnabled \?\? s\.enabled \?\? true\) : false/);
  assert.match(bundle, /_viewOnceEnabledFor/);
  // الأمر يرد بأنها محذوفة
  assert.match(bundle, /أُوقفت وحُذفت/);
});

test("مخزن الرسائل أخف: 20 رسالة/15 محادثة/4 وسائط", async () => {
  delete process.env.STORE_MESSAGES_PER_GROUP;
  const { STORE_LIMITS } = await import("../../dist/lib/react-copy-store.mjs").then((m) => ({ STORE_LIMITS: m.STORE_LIMITS }));
  assert.equal(STORE_LIMITS.messagesPerGroup, 20);
  assert.equal(STORE_LIMITS.groups, 15);
  assert.equal(STORE_LIMITS.mediaItems, 4);
  assert.ok(STORE_LIMITS.mediaBudget <= 12 * 1024 * 1024);
});

test("إعادة الإرسال تعمل رغم الحدود الأضيق", async () => {
  const store = await import("../../dist/lib/react-copy-store.mjs");
  const uid = `perf-${Date.now()}`;
  const jid = "249114375739@s.whatsapp.net";
  for (let i = 0; i < 30; i++) store.saveMessage(uid, jid, { id: `m${i}`, remoteJid: jid }, { conversation: `رسالة ${i}` });
  const last = store.loadMessage(uid, jid, "m29");
  assert.ok(last?.message?.conversation, "آخر رسالة يجب أن تبقى لإعادة الإرسال");
});

test("bootstrap يربط محرّك الأداء", () => {
  const src = readFileSync(new URL("../../bootstrap/index.mjs", import.meta.url), "utf8");
  assert.match(src, /from "\.\/perf\.mjs"/);
  assert.match(src, /createGcHint/);
  assert.match(src, /describePerf/);
});
