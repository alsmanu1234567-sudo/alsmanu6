// tests/unit/number-info-spaces.test.mjs — [v8.79.0]
// /من +249 96 234 2324  ⇒  يُحذف الفراغ ثم يُرسل «+249962342324»
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanPhoneInput, normalizePhone } from "../../dist/lib/number-intel.mjs";

const TARGET = "+249962342324";

test("يحذف كل الفراغات العادية", () => {
  assert.equal(cleanPhoneInput("+249 96 234 2324"), TARGET);
});

test("يحذف علامة الاتجاه الخفية التي يضيفها واتساب (سبب العطل)", () => {
  assert.equal(cleanPhoneInput("+249 96 234 2324\u200f"), TARGET);
  assert.equal(cleanPhoneInput("\u202a+249 96 234 2324\u202c"), TARGET);
});

test("يحذف المسافة غير القابلة للكسر والرقيقة", () => {
  assert.equal(cleanPhoneInput("+249\u00a096\u00a0234\u00a02324"), TARGET);
  assert.equal(cleanPhoneInput("+249\u200996\u2009234\u20092324"), TARGET);
});

test("يقبل الأرقام العربية والفارسية", () => {
  assert.equal(cleanPhoneInput("+٢٤٩ ٩٦ ٢٣٤ ٢٣٢٤"), TARGET);
  assert.equal(cleanPhoneInput("+۲۴۹ ۹۶ ۲۳۴ ۲۳۲۴"), TARGET);
});

test("يقبل الشرطات والأقواس", () => {
  assert.equal(cleanPhoneInput("+249 (96) 234-2324"), TARGET);
  assert.equal(cleanPhoneInput("+249-96-234-2324"), TARGET);
});

test("القيمة النظيفة تعبر بوّابة الفحص الجديدة", () => {
  const gate = (s) => /^\+?\d{6,20}$/.test(s);
  for (const raw of ["+249 96 234 2324", "+249 96 234 2324\u200f", "+٢٤٩ ٩٦ ٢٣٤ ٢٣٢٤", "0962342324"])
    assert.ok(gate(cleanPhoneInput(raw)), `يجب أن يمر: ${JSON.stringify(raw)}`);
});

test("النتيجة تُطبَّع إلى E164 الصحيح", () => {
  const n = normalizePhone(cleanPhoneInput("+249 96 234 2324"));
  assert.equal(n.ok, true);
  assert.equal(n.e164, TARGET);
  assert.equal(n.digits, "249962342324");
});

test("مدخل فارغ أو بلا أرقام لا ينفجر", () => {
  assert.equal(cleanPhoneInput(""), "");
  assert.equal(cleanPhoneInput(null), "");
  assert.equal(cleanPhoneInput("   "), "");
  assert.equal(cleanPhoneInput("+"), "");
});

test("البوت ينظّف قبل الفحص فعلياً في الكود", () => {
  const bundle = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  const start = bundle.indexOf('const _niCmd = String(myS.numberInfoCmd');
  const cleanAt = bundle.indexOf("cleanPhoneInput(_niArg)", start);
  const gateAt = bundle.indexOf("const _niNum", start);
  assert.ok(cleanAt > start, "يجب استدعاء التنظيف بعد قراءة الوسيط");
  assert.ok(gateAt > cleanAt, "التنظيف يجب أن يسبق الفحص");
  assert.match(bundle, /\/\^\\\+\?\\d\{6,20\}\$\/\.test\(_niArg\)/, "البوابة تقبل الصيغة النظيفة");
});
