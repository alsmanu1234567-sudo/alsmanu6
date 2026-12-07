// tests/unit/forward-filters.test.mjs — [v8.84.0]
// فلترة التحويلات: الروابط والصور/الفيديو داخل الأغلفة (مؤقتة/عرض-مرة).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const src = fs.readFileSync(new URL("../../dist/forward.mjs", import.meta.url), "utf8");

// نستخرج الدوال فعلياً من الملف
function loadHelpers() {
  const at = src.indexOf("function unwrapForwardMessage");
  const end = src.indexOf("// ═══", src.indexOf("function extractMsgText"));
  const code = src.slice(at, end);
  const mod = { exports: {} };
  new Function("module", "exports", code + "\nmodule.exports={unwrapForwardMessage,extractMsgText};")(mod, mod.exports);
  return mod.exports;
}

test("① الرسالة المؤقتة: النص يُستخرج من الداخل", () => {
  const { extractMsgText } = loadHelpers();
  const m = { message: { ephemeralMessage: { message: { imageMessage: { caption: "شوف https://spam.com" } } } } };
  assert.equal(extractMsgText(m), "شوف https://spam.com");
});

test("② عرض-مرة: الفيديو والتعليق يُقرآن", () => {
  const { unwrapForwardMessage, extractMsgText } = loadHelpers();
  const m = { message: { viewOnceMessageV2: { message: { videoMessage: { caption: "مقطع https://x.co" } } } } };
  assert.match(extractMsgText(m), /https:\/\/x\.co/);
  assert.ok(unwrapForwardMessage(m.message).videoMessage, "blockVideos يجد الفيديو الآن");
});

test("③ حجب الصور يعمل على المؤقتة (كان يفشل سابقاً)", () => {
  const { unwrapForwardMessage } = loadHelpers();
  const m = { message: { ephemeralMessage: { message: { imageMessage: { caption: "x" } } } } };
  assert.ok(unwrapForwardMessage(m.message).imageMessage, "كان return false سابقاً ⇒ الصورة تمرّ");
});

test("④ حجب الصوت يشمل الرسائل الصوتية ptt", () => {
  // [v8.86.0] الفحص صار على النوع المصنَّف لا على اسم الحقل:
  // الحقل الحقيقي هو audioMessage.ptt (لا يوجد pttMessage)، والفيديو
  // الدائري ptvMessage والملصق كانا يمرّان رغم تفعيل الحجب.
  assert.match(src, /_clsEarly\.kind === "audio" \|\| _clsEarly\.kind === "ptt"/, "ptt مصنَّف لا حقل");
  assert.match(src, /"ptv"/, "الفيديو الدائري يُحجب مع الفيديو");
  assert.match(src, /"sticker"/, "الملصق يُحجب مع الصور");
});

test("⑤ الرسائل العادية لم تتغيّر (لا كسر)", () => {
  const { extractMsgText } = loadHelpers();
  assert.equal(extractMsgText({ message: { conversation: "أهلاً" } }), "أهلاً");
  assert.equal(extractMsgText({ message: { extendedTextMessage: { text: "مرحبا" } } }), "مرحبا");
  assert.equal(extractMsgText({ message: { imageMessage: { caption: "تعليق" } } }), "تعليق");
});

test("⑥ الأغلفة المتداخلة تُفكّ حتى النهاية", () => {
  const { extractMsgText } = loadHelpers();
  const m = { message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: { caption: "متداخل" } } } } } } };
  assert.equal(extractMsgText(m), "متداخل");
});

test("⑦ أزرار الرد والقوائم تُقرأ كنص", () => {
  const { extractMsgText } = loadHelpers();
  assert.equal(extractMsgText({ message: { buttonsResponseMessage: { selectedDisplayText: "نعم" } } }), "نعم");
  assert.equal(extractMsgText({ message: { listResponseMessage: { title: "الخيار" } } }), "الخيار");
});

test("⑧ الرسالة الفارغة لا تُسقط البوت", () => {
  const { extractMsgText, unwrapForwardMessage } = loadHelpers();
  assert.equal(extractMsgText({}), "");
  assert.equal(extractMsgText({ message: null }), "");
  assert.deepEqual(unwrapForwardMessage(null), {});
});

test("⑨ blockLinks يفحص تعليق الصورة/الفيديو", () => {
  assert.match(src, /blockLinks[\s\S]{0,400}?unwrapForwardMessage/, "يجب فحص التعليق");
  assert.match(src, /_captionOnly/, "يجب التمييز بين نص وتعليق");
});
