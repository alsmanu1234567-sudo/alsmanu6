// tests/unit/webapp-rule-sheet.test.mjs — [v8.88.0]
// 🐞 المستخدم: «لم أضغط إضافة قاعدة تحويل لم يحصل شيء».
// السبب: openRuleSheet لم يكن يُهيّئ SHEET.dstSel (أُضيف في v8.85.0)
// ⇒ كل مسار يقرأ dstSel.length يرمي TypeError فيموت الزر بلا رسالة.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const web = fs.readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");

test("① openRuleSheet يهيّئ dstSel دائماً", () => {
  const at = web.indexOf("function openRuleSheet(");
  assert.ok(at > 0, "الدالة موجودة");
  const block = web.slice(at, at + 700);
  assert.match(block, /dstSel:/, "يجب تهيئة dstSel — بدونها الزر ميت");
  assert.match(block, /Array\.isArray\(r\.destinations\)/, "يقرأ القائمة الجديدة");
  assert.match(block, /r\.destination \? \[r\.destination\] : \[\]/, "وتوافق القاعدة القديمة");
});

test("② كل مسار يقرأ dstSel يجد مصفوفة لا undefined", () => {
  const at = web.indexOf("function openRuleSheet(");
  const block = web.slice(at, at + 700);
  const m = block.match(/dstSel:\s*r\s*\?[\s\S]{0,220}?: \[\]/);
  assert.ok(m, "التهيئة تغطّي الحالتين: تعديل وإنشاء");
});

test("③ الحفظ يرسل destinations ورقم الناقل", () => {
  const at = web.indexOf("async function saveRule");
  const block = web.slice(at, at + 3200);
  assert.match(block, /destinations: SHEET\.dstSel/);
  assert.match(block, /destination: SHEET\.dstSel\[0\]/);
  assert.match(block, /sourceNumber: SHEET\.num/);
});

test("④ الحفظ يمنع الحلقة والتكرار قبل الإرسال", () => {
  const at = web.indexOf("async function saveRule");
  const block = web.slice(at, at + 3200);
  assert.match(block, /_clash/, "مصدر=وجهة");
  assert.match(block, /توجد قاعدة مطابقة/, "التكرار");
});
