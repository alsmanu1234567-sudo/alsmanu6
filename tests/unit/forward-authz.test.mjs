// tests/unit/forward-authz.test.mjs — [v8.84.0]
// webUpdateRule كان يقبل أي مصدر/وجهة بلا تحقق — ثغرة صلاحيات مغلقة الآن.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const src = fs.readFileSync(new URL("../../dist/forward.mjs", import.meta.url), "utf8");
const updateBlock = src.slice(src.indexOf("export function webUpdateRule"), src.indexOf("export function webDeleteRule"));
const createBlock = src.slice(src.indexOf("export function webCreateRule"), src.indexOf("export function webUpdateRule"));

test("① webUpdateRule يتحقق من صلاحية المصادر", () => {
  assert.match(updateBlock, /allowedIds/, "يجب بناء قائمة المسموح");
  assert.match(updateBlock, /هذه المصادر غير متاحة لك/, "رسالة رفض واضحة");
});

test("② webUpdateRule يتحقق من صلاحية الوجهة", () => {
  assert.match(updateBlock, /الوجهة غير موجودة في قنواتك/, "رفض وجهة غير مملوكة");
  assert.match(updateBlock, /dstIsPerson/, "يسمح بالوجهة الشخصية كالإنشاء");
});

test("③ webUpdateRule يمنع التحويل لنفس المصدر", () => {
  assert.match(updateBlock, /لا يمكن التحويل إلى نفس المصدر/);
});

test("④ webUpdateRule يتحقق أن الرقم تابع للمستخدم", () => {
  assert.match(updateBlock, /getConnectedForwardNumbers/);
  assert.match(updateBlock, /_samePhone/);
});

test("⑤ التعديل يفلتر بالمالك (لم يُكسر)", () => {
  assert.match(updateBlock, /String\(r\.ownerUid\) === uid/, "قاعدة مستخدم آخر لا تُعدَّل");
});

test("⑥ الإنشاء والتعديل يستخدمان نفس الفحص", () => {
  for (const rule of [/allowedIds/, /dstIsPerson/, /لا يمكن التحويل إلى نفس المصدر/]) {
    assert.match(createBlock, rule, "الإنشاء يجب أن يتحقق أيضاً");
    assert.match(updateBlock, rule, "التعديل يجب أن يتحقق كذلك");
  }
});

test("⑦ لا يوجد سقف مفقود: الحقول المسموحة محدودة", () => {
  assert.match(updateBlock, /const allowed = \[/, "قائمة بيضاء للحقول");
  assert.doesNotMatch(updateBlock, /for \(const k of Object\.keys\(patch\)\)/, "لا تمرير أعمى");
});

test("⑧ سقوف الأداء موجودة (قواعد ومصادر)", () => {
  assert.match(src, /FW_LIMITS = \{ maxRules: 50, maxSources: 20 \}/, "السقوف محددة");
  assert.match(src, /sources\.length > FW_LIMITS\.maxSources/, "سقف المصادر في الإنشاء");
  assert.match(src, /بلغت الحد \$\{FW_LIMITS\.maxRules\} قاعدة/, "سقف القواعد");
});

test("⑨ السقف مطبَّق على التعديل أيضاً (لا التفاف عليه)", () => {
  const updateBlock2 = src.slice(src.indexOf("export function webUpdateRule"), src.indexOf("export function webDeleteRule"));
  assert.match(updateBlock2, /rule\.sources\.length > FW_LIMITS\.maxSources/, "التعديل لا يتجاوز السقف");
});
