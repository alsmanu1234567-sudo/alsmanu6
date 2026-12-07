// tests/unit/forward-authz.test.mjs — [v8.85.0]
// تغيّر جوهري: أُلغيت فحوص الملكية للمصادر والوجهات بطلب المستخدم.
// ما يبقى محمياً: قاعدة المستخدم نفسه، والشكل الصالح، ومنع الحلقة، والسقوف.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";

const src = fs.readFileSync(new URL("../../dist/forward.mjs", import.meta.url), "utf8");
const createBlock = src.slice(src.indexOf("export function webCreateRule"), src.indexOf("export function webUpdateRule"));
const updateBlock = src.slice(src.indexOf("export function webUpdateRule"), src.indexOf("export function webDeleteRule"));

test("① الإنشاء لا يشترط ملكية المصادر — لكنه يوحّد المعرّفات", () => {
  assert.doesNotMatch(createBlock, /allowedIds/, "لا قائمة مسموح");
  assert.doesNotMatch(createBlock, /هذه المصادر غير متاحة لك/, "لا رفض ملكية");
  assert.match(createBlock, /normalizeTargetList\(sources\)/, "تطبيع الشكل فقط");
});

test("② الإنشاء لا يشترط ملكية الوجهات — يقبل أي شكل صالح", () => {
  assert.doesNotMatch(createBlock, /الوجهة غير موجودة في قنواتك/);
  assert.doesNotMatch(createBlock, /dstIsPerson/);
  assert.match(createBlock, /buildDestinations\(/, "قائمة وجهات موحّدة");
});

test("③ الحلقة (مصدر = وجهة) مرفوضة في الإنشاء", () => {
  assert.match(createBlock, /findSelfLoop/);
  assert.match(createBlock, /المصدر نفسه لا يصلح وجهة/);
});

test("④ التعديل لا يشترط ملكية المصادر ولا الوجهات", () => {
  assert.doesNotMatch(updateBlock, /allowedIds/);
  assert.doesNotMatch(updateBlock, /هذه المصادر غير متاحة لك/);
  assert.doesNotMatch(updateBlock, /الوجهة غير موجودة في قنواتك/);
  assert.match(updateBlock, /destinationsOf/);
});

test("⑤ التعديل يفلتر بالمالك (يبقى محمياً)", () => {
  assert.match(updateBlock, /String\(r\.ownerUid\) === uid/, "قاعدة مستخدم آخر لا تُعدَّل");
});

test("⑥ التعديل يمنع الحلقة أيضاً", () => {
  assert.match(updateBlock, /findSelfLoop/);
  assert.match(updateBlock, /المصدر نفسه لا يصلح وجهة/);
});

test("⑦ رقم الناقل: لا يُشترط أن يكون مملوكاً — فقط متصلاً إن حُدِّد", () => {
  // [v8.88.0] الرقم يُطبَّع لنص أولاً (كائن {number,id} يمنع التنفيذ)
  assert.match(createBlock, /normalizePhone\(sourceNumber\)/, "تطبيع الرقم");
  assert.match(createBlock, /if \(_srcNum && numbers\.length && !numbers\.some/, "الشرط على النص");
  assert.match(updateBlock, /getConnectedForwardNumbers|numbers\.some/);
});

test("⑧ سقوف الأداء واسعة لا ضيّقة", () => {
  // [v8.85.0] السقوف تأتي من وحدة forward-targets (مصدر واحد للحقيقة)
  const tgt = fs.readFileSync(new URL("../../services/forward-targets.mjs", import.meta.url), "utf8");
  assert.match(tgt, /maxSources:\s*200/);
  assert.match(tgt, /maxDestinations:\s*50/);
  assert.match(tgt, /maxRules:\s*50/);
  assert.match(src, /maxSources: TARGET_LIMITS\.maxSources/, "forward.mjs يشتقها لا يكرّرها");
  assert.match(createBlock, /checkTargetLimits\(_srcList, _dstList\)/, "السقف مطبَّق على الإنشاء");
  assert.match(updateBlock, /checkTargetLimits\(/, "السقف مطبَّق على التعديل");
});

test("⑨ قائمة بيضاء للحقول في التعديل (لا تمرير أعمى)", () => {
  assert.match(updateBlock, /const allowed = \[/);
  assert.doesNotMatch(updateBlock, /for \(const k of Object\.keys\(patch\)\)/);
});

test("⑩ دليل سلوكي: مصدر غير مملوك يُقبل فعلياً", async () => {
  process.env.BOT_DATA_DIR = fs.mkdtempSync(os.tmpdir() + "/fw-a-");
  const fw = await import("../../dist/forward.mjs");
  const uid = "az-" + Date.now();
  const r = fw.webCreateRule(uid, {
    sources: ["120363111111111111@g.us", "999999999999"],
    destinations: ["120363222222222222@g.us", "555555555555"],
  });
  assert.equal(r.sources.length, 2);
  assert.equal(r.destinations.length, 2);
  assert.equal(r.sources[1], "999999999999@s.whatsapp.net", "الرقم غير المملوك يُقبل ويُوحَّد");
  fw.webDeleteRule(uid, r.id);
});

test("⑪ دليل سلوكي: التعديل يقبل معرّفات جديدة بلا ملكية", async () => {
  process.env.BOT_DATA_DIR = fs.mkdtempSync(os.tmpdir() + "/fw-a2-");
  const fw = await import("../../dist/forward.mjs");
  const uid = "az2-" + Date.now();
  const r = fw.webCreateRule(uid, { sources: ["a@g.us"], destinations: ["b@g.us"] });
  const u = fw.webUpdateRule(uid, r.id, { sources: ["c@newsletter", "d@g.us"], destinations: ["e@g.us", "f@g.us"] });
  assert.deepEqual(u.sources, ["c@newsletter", "d@g.us"]);
  assert.deepEqual(u.destinations, ["e@g.us", "f@g.us"]);
  fw.webDeleteRule(uid, r.id);
});
