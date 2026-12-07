// tests/unit/forward-rebuild.test.mjs — [v8.81.0]
// إعادة بناء قسم التحويلات: إضافة قناة بالرابط + إحصاءات + تحقق قبل الحفظ.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fw = readFileSync(new URL("../../dist/forward.mjs", import.meta.url), "utf8");
const web = readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");

test("① إضافة قناة تقبل رابطاً لا معرّفاً فقط", () => {
  const at = fw.indexOf("export async function webAddChannel");
  const block = fw.slice(at, at + 2200);
  assert.match(block, /ch\?\.input \|\| ch\?\.id/, "يجب قبول input (رابط)");
  assert.match(block, /webPreviewChannel\(uid, input\)/, "يحلّ الرابط بنفسه");
  assert.match(block, /endsWith\("@newsletter"\)/, "يتحقق أنها قناة فعلاً");
});

test("② الإضافة تشترك فعلياً حتى تصل الرسائل", () => {
  const at = fw.indexOf("export async function webAddChannel");
  const block = fw.slice(at, at + 2400);
  assert.match(block, /subscribeNewsletterUpdates/);
  assert.match(block, /subscribed/);
});

test("③ لا تكرار: قناة محفوظة تُرجع already بلا خطأ", () => {
  const at = fw.indexOf("export async function webAddChannel");
  const block = fw.slice(at, at + 1500);
  assert.match(block, /already/);
  assert.doesNotMatch(block.slice(0, 1500), /throw new Error\("القناة موجودة"\)/, "لا يُفشل الإضافة");
});

test("④ عدة مصادر + عدة أهداف مدعومة (مصفوفة)", () => {
  const at = fw.indexOf("export function webCreateRule");
  const block = fw.slice(at, at + 1600);
  // [v8.85.0] القائمة تُوحَّد بـnormalizeTargetList بدل فحص الملكية القديم
  assert.match(block, /normalizeTargetList\(sources\)/, "توحيد المصادر");
  assert.match(block, /buildDestinations\(/, "قائمة وجهات متعددة");
  assert.match(block, /checkTargetLimits\(/, "السقف الواسع");
});

test("⑤ الوجهة قد تكون رقماً شخصياً لا مجموعة فقط", () => {
  const at = fw.indexOf("export function webCreateRule");
  const block = fw.slice(at, at + 2000);
  // [v8.85.0] أي معرّف صالح: مجموعة/قناة/رقم شخصي — بلا شرط ملكية
  assert.match(block, /buildDestinations\(/);
  assert.doesNotMatch(block, /dstIsPerson/, "أُزيل فحص الملكية");
});

test("⑥ لا تحويل إلى نفس المصدر (خطأ كان ممكناً)", () => {
  assert.match(fw, /المصدر نفسه لا يصلح وجهة/);
});

test("⑦ إحصاءات لكل قاعدة: sent / skipped / failed", () => {
  assert.match(fw, /function _fwTrack/);
  const at = fw.indexOf("function _fwTrack");
  const block = fw.slice(at, at + 700);
  assert.match(block, /st\.sent\+\+/);
  assert.match(block, /st\.skipped\+\+/);
  assert.match(block, /st\.failed\+\+|else st\.failed\+\+/);
});

test("⑧ المحرك يسجّل النتيجة فعلياً (دليل أنه يعمل)", () => {
  assert.match(fw, /_fwTrack\(rule\.id, "sent"/);
  assert.match(fw, /_fwTrack\(rule\.id, "skipped"/);
  assert.match(fw, /_fwTrack\(rule\.id, "failed"/);
});

test("⑨ سجل النشاط محدود (لا تسريب ذاكرة)", () => {
  assert.match(fw, /_FW_ACTIVITY_MAX/);
  assert.match(fw, /_FW_STATS_MAX/);
});

test("⑩ API الإحصاءات محمي بالمصادقة", () => {
  assert.match(web, /app\.get\("\/api\/fw\/stats", guard\(/);
});

test("⑪ الواجهة: صندوق إضافة قناة بالرابط", () => {
  assert.match(web, /id="chUrl"/);
  assert.match(web, /function previewChannelUrl/);
  assert.match(web, /function addChannelNow/);
});

test("⑫ الواجهة: عرض الإحصاءات في بطاقة القاعدة", () => {
  assert.match(web, /function loadFwStats/);
  assert.match(web, /__fwStats/);
  const at = web.indexOf("function renderRules");
  const block = web.slice(at, at + 3000);
  assert.match(block, /s\.sent/);
  assert.match(block, /s\.failed/);
});

test("⑬ اختيار جماعي للمصادر (الكل/لا شيء/عكس)", () => {
  assert.match(web, /function pickAll/);
  assert.match(web, /function pickInvert/);
});

test("⑭ تحقق قبل الحفظ: لا وجهة = لا طلب", () => {
  const at = web.indexOf("async function saveRule");
  const block = web.slice(at, at + 3000);   // [v8.85.0] الكتلة كبرت مع قائمة الوجهات
  // [v8.85.0] الواجهة تمنع الحلقة والتكرار محلياً قبل الإرسال
  assert.match(block, /_clash/, "منع مصدر=وجهة في الواجهة");
  assert.match(block, /توجد قاعدة مطابقة/, "منع التكرار");
  assert.match(block, /destinations: SHEET\.dstSel/, "ترسل القائمة كاملة");
});

test("⑮ نسخ قاعدة (إعادة استخدام الإعدادات)", () => {
  assert.match(web, /async function cloneRule/);
});

test("⑯ كل دالة يستدعيها HTML معرّفة فعلاً", () => {
  const called = [...new Set([...web.matchAll(/onclick="(\w+)\(/g)].map((m) => m[1]))];
  const defined = new Set([...web.matchAll(/(?:function\s+|const\s+)(\w+)\s*[=(]/g)].map((m) => m[1]));
  const missing = called.filter((f) => !defined.has(f));
  assert.deepEqual(missing, [], `دوال غير معرّفة: ${missing.join(", ")}`);
});
