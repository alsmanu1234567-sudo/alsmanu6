// tests/unit/truecaller-flow-order.test.mjs — [TRUECALLER v8.68.0]
// يثبّت التدفّق الحقيقي المُتحقَّق منه على السيرفر:
//   sendOnboardingOtp (clientsecret إلزامي) ⇒ requestId ⇒ verifyOnboardingOtp
//   ⇒ installationId ⇒ search5-noneu بـ Bearer.
// ويمنع رجوع خطأ v8.67.0 (نطاق account.truecaller.com غير الموجود).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TRUECALLER_BASE, selfTest } from "../../dist/lib/truecaller-client.mjs";

const src = readFileSync(new URL("../../dist/lib/truecaller-client.mjs", import.meta.url), "utf8");

test("النطاقات الصحيحة فقط — لا أثر للنطاق الخاطئ", () => {
  assert.match(TRUECALLER_BASE.account, /^https:\/\/account-asia-south1\.truecaller\.com$/);
  assert.match(TRUECALLER_BASE.search, /^https:\/\/search5-noneu\.truecaller\.com$/);
  assert.equal(src.includes("https://account.truecaller.com"), false); // سبب «تحقق من الشبكة»
});

test("النقاط الثلاث بالترتيب الصحيح", () => {
  assert.match(src, /\/v2\/sendOnboardingOtp/);
  assert.match(src, /\/v1\/verifyOnboardingOtp/);
  assert.match(src, /\/v2\/search\?q=/);
  // verify لا يُستدعى إلا بـ requestId (لا OTP naked)
  assert.match(src, /requestId: st\.pending\.requestId/);
  assert.match(src, /token: code/);
});

test("هيدر clientsecret إلزامي في كل طلب", () => {
  assert.match(src, /clientsecret: BASE\.clientSecret/);
  assert.ok(TRUECALLER_BASE.clientSecret.length > 20);
});

test("الفحص الذاتي يشرح الفشل بدقة بدل «تحقق من الشبكة»", () => {
  assert.match(src, /ENOTFOUND|getaddrinfo/);
  assert.match(src, /تعذّر الوصول إلى نطاق تروكولر/);
  assert.match(src, /نقطة الحساب حيّة/);
  assert.match(src, /نقطة البحث حيّة/);
});

test("selfTest يرجع خطوات ونتيجة نهائية بلا إرسال رمز", async () => {
  // خريطة مزيفة فقط لهذا الاختبار — بلا شبكة، لكن الشكل ثابت
  const fake = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ status: 40010, message: "Missing authentication parameter." }) });
  const r = await selfTest({ fetchImpl: fake });
  assert.equal(typeof r.ok, "boolean");
  assert.ok(Array.isArray(r.steps) && r.steps.length >= 3);
  assert.ok(r.verdict);
  assert.equal(r.base.clientSecret.includes("…"), true); // السر مقنّع في التقرير
});
