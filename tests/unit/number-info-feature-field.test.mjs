// tests/unit/number-info-feature-field.test.mjs — [v8.74.0]
// الميزة كانت تعمل في البوت لكن بلا حقل في «رسائلي» ⇒ لا يستطيع المستخدم تغيير كودها.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { COMMAND_CONTROL_FEATURES } from "../../dist/my-msgs.mjs";

test("«معلومات الرقم» (numberinfo) ميزة رسمية في قائمة رسائلي", () => {
  const f = COMMAND_CONTROL_FEATURES.find((x) => x.id === "numberinfo");
  assert.ok(f, "يجب أن تكون موجودة في COMMAND_CONTROL_FEATURES");
  assert.equal(f.commandKey, "numberInfoCmd");
  assert.equal(f.defaultCommand, "/من");
  assert.equal(f.enabledKey, "numberInfoEnabled");
  assert.equal(f.defaultEnabled, true);
  assert.match(f.help, /الرقم/);
});

test("البوت يقرأ نفس المفتاح الذي تحفظه الواجهة", () => {
  const bundle = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  assert.match(bundle, /myS\.numberInfoCmd/);
  assert.match(bundle, /myS\.numberInfoEnabled/);
  const ui = readFileSync(new URL("../../dist/my-msgs-web.mjs", import.meta.url), "utf8");
  assert.match(ui, /commandKey/); // الواجهة تبني الحقول من القائمة نفسها
});

test("لا حذف: كل الميزات القديمة باقية (≥26)", () => {
  assert.ok(COMMAND_CONTROL_FEATURES.length >= 26, `عدد الميزات ${COMMAND_CONTROL_FEATURES.length}`);
  for (const id of ["pic", "gm", "copy", "img", "sticker", "numberinfo"]) {
    assert.ok(COMMAND_CONTROL_FEATURES.some((f) => f.id === id), `الميزة ${id} مفقودة`);
  }
});

test("الكود الافتراضي يعمل حتى لو لم يحفظ المستخدم شيئاً", () => {
  const f = COMMAND_CONTROL_FEATURES.find((x) => x.id === "numberinfo");
  // البوت يستخدم: myS.numberInfoCmd || "/من"
  const bundle = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  assert.match(bundle, /myS\.numberInfoCmd \|\| "\/من"/);
});
