// tests/unit/viewonce-fully-gone.test.mjs — [v8.79.2]
// المستخدم طلب: أوقف الحفظ، احذف المحفوظ، ولا /peek.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const idx = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
const sys = readFileSync(new URL("../../dist/handlers/system-handler.mjs", import.meta.url), "utf8");
const voRam = readFileSync(new URL("../../dist/lib/vo-ram.mjs", import.meta.url), "utf8");

test("المستمع لا يحفظ رسالة عرض-مرة — يتخطى كل مسار حفظ", () => {
  const at = idx.indexOf("recordMessage(uid, jid, m,");
  // [v8.82.0] صار التخطي كتلة } بدل سطر واحد (فيه التقاط /copy في الرام فقط)
  const guard = idx.lastIndexOf("if (scan) {", at);
  assert.ok(guard > 0, "يجب أن يسبق السجلَ فرعُ عرض-المرة");
  const block = idx.slice(guard, at);
  assert.ok(block.includes("continue;"), "الفرع يجب أن يتخطى الحفظ تماماً");
  assert.doesNotMatch(block, /recordMessage|saveMessage|_devMediaStore\.put/, "لا حفظ ولا قرص داخل الفرع");
  assert.ok(at - guard < 1200, "الفرع قريب من السجل");
});

test("المسار الثاني (history sync) لا يحفظ عرض-مرة أيضاً", () => {
  assert.match(idx, /const _isVO2 = _isViewOnceIngress\(m\)/);
  assert.match(idx, /if \(!_isVO2\) try \{ _chatLogMod\.recordMessage/);
  assert.match(idx, /if \(hasMessage && !_isVO2\)/);
});

test("/peek يردّ بأنه محذوف ولا يستخرج شيئاً", () => {
  const block = sys.slice(sys.indexOf("if (_cmd === 'peek')"), sys.indexOf("// viewonce"));
  assert.match(block, /أُوقف وحُذف/);
  assert.doesNotMatch(block, /peekViewOnce\(/, "لا يجب استدعاء الاستخراج إطلاقاً");
});

test("أوامر تشخيص عرض-المرة موقوفة (كانت تكشف المحفوظ)", () => {
  assert.match(sys, /أوامر تشخيص «عرض مرة واحدة» أُوقفت/);
});

test("محو المحفوظات عند الإقلاع: رام + قرص", () => {
  assert.match(idx, /_purgeViewOnceData/);
  assert.match(idx, /_voRamMod\.purge/);
  assert.match(idx, /_devMediaStore\.clear/);
  assert.match(idx, /_voPending\.clear\(\)/);
});

test("vo-ram يوفّر purge فعلياً", () => {
  assert.match(voRam, /export function purge\(\)/);
});

test("لا رسالة تقول «لا يزال الحفظ شغّالاً»", () => {
  assert.doesNotMatch(idx, /لا يزال الحفظ شغّالاً/);
  assert.doesNotMatch(sys, /لا يزال الحفظ شغّالاً/);
});

test("purge يفرّغ الرام فعلياً", async () => {
  const m = await import("../../dist/lib/vo-ram.mjs");
  m.setMessage("jid@g.us", "id1", { conversation: "سري" }, { id: "id1" });
  m.setMedia("jid@g.us", "id2", Buffer.from("سري"));
  assert.ok(m.stats().mediaItems + m.stats().messages > 0);
  const n = m.purge();
  assert.ok(n > 0, "يجب أن يُرجع عدد ما مُحي");
  assert.equal(m.stats().mediaItems, 0);
  assert.equal(m.getMessage("jid@g.us", "id1"), null);
});

test("مسار _dispatchIncomingMsg لا يسجّل عرض-مرة قبل الفحص", () => {
  const at = idx.indexOf("async function _dispatchIncomingMsg");
  const block = idx.slice(at, at + 1200);
  const guard = block.indexOf("if (_isViewOnceIngress(msg)) return;");
  const record = block.indexOf("_chatLogMod.recordMessage");
  assert.ok(guard > 0, "يجب فحص عرض-مرة في بداية الدالة");
  assert.ok(guard < record, "الفحص قبل السجل");
});

test("TECH: مسار التحديث (stub) لا يحفظ عرض-مرة في أي من الأماكن الثلاثة", () => {
  const at = idx.indexOf("const info = _viewOnceMod.unwrapViewOnce(merged);");
  const block = idx.slice(at, at + 900);
  assert.match(block, /if \(!signal\) \{/);
  const guardAt = block.indexOf("if (!signal)");
  for (const call of ["_chatLogMod.recordMessage", "_rcStoreMod.saveMessage", "_voRamMod.setMessage"]) {
    const i = block.indexOf(call);
    assert.ok(i > guardAt, `${call} يجب أن يكون داخل حماية !signal`);
  }
});
