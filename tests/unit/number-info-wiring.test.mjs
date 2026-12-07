// tests/unit/number-info-wiring.test.mjs — [NUMBER-INFO v8.67.0]
// إثبات أن الميزة موصولة فعلاً: مسارات، خدمة، واجهة داخل «رسائلي»، وأمر واتساب.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");

test("مسارات الويب آب: بحث + حالة تروكولر + دورة الربط", () => {
  const web = read("dist/webapp.mjs");
  for (const route of [
    "/api/my-msgs/number-info'",
    "/api/my-msgs/number-info/text'",
    "/api/my-msgs/truecaller'",
    "/api/my-msgs/truecaller/start'",
    "/api/my-msgs/truecaller/verify'",
    "/api/my-msgs/truecaller/token'",
    "/api/my-msgs/truecaller/logout'",
    "/api/my-msgs/truecaller/selftest'",
    "/number-info-web.js'",
  ]) assert.ok(web.includes(route), `المسار مفقود: ${route}`);
  assert.match(web, /app\.post\('\/api\/my-msgs\/truecaller\/start',parseJson,guard/);
});

test("الخدمة تُصدّر الدوال الجديدة كلها", () => {
  const svc = read("dist/my-msgs-web.mjs");
  const exported = svc.match(/return \{overview[^}]*\};/)?.[0] || "";
  for (const fn of ["numberInfo", "numberInfoText", "truecallerOverview", "truecallerStart", "truecallerVerify", "truecallerToken", "truecallerLogout"]) {
    assert.ok(exported.includes(fn), `دالة غير مُصدَّرة: ${fn}`);
  }
  assert.match(svc, /async function sockFor/);
  assert.match(svc, /resolveSock/);
});

test("الواجهة تُركَّب داخل قسم رسائلي مع رقم القسم", () => {
  const myMsgs = read("public/my-msgs-web.js");
  assert.match(myMsgs, /id="mm-number-info"/);
  assert.match(myMsgs, /data-phone=/);
  assert.match(myMsgs, /window\.NumberInfoUI\.mount/);
  assert.match(myMsgs, /mountNumberInfo\(\)/);
  const web = read("dist/webapp.mjs");
  assert.match(web, /<script defer src="\/number-info-web\.js\?v=8\.73\.0"><\/script>/);
});

test("الواجهة: بطاقة بحث + تبويبا ربط (رمز/توكن) + مغلّف أمان", () => {
  const ui = read("public/number-info-web.js");
  assert.match(ui, /window\.NumberInfoUI/);
  assert.match(ui, /بناء|معلومات الرقم/);
  assert.match(ui, /data-tc-tab="otp"/);
  assert.match(ui, /data-tc-tab="token"/);
  assert.match(ui, /ni-tc-verify|تحقق/);
  assert.match(ui, /ni-tc-selftest/);
  assert.match(ui, /فحص الاتصال/);
  // لا يكشف التوكن: يستخدم maskedToken
  assert.match(ui, /maskedToken/);
  // بلا موارد خارجية (iframe بلا شبكة)
  assert.equal(/https?:\/\/(?!pps\.whatsapp\.net)/.test(ui.replace(/pps\.whatsapp\.net/g, "")), false);
  assert.equal(ui.includes("<link "), false);
  assert.equal(ui.includes("<script src"), false);
});

test("ميزة «معلومات الرقم» مسجّلة في قسم رسائلي مع أمر افتراضي", () => {
  const myMsgs = read("dist/my-msgs.mjs");
  assert.match(myMsgs, /numberInfoCmd: "\/من"/);
  assert.match(myMsgs, /numberInfoEnabled: true/);
  assert.match(myMsgs, /id: "numberinfo"/);
  assert.match(myMsgs, /defaultCommand: "\/من"/);
});

test("أمر واتساب موصول في المعالج الرئيسي مع حد زمني وأخطاء واضحة", () => {
  const index = read("dist/index.mjs");
  assert.match(index, /\[NUMBER-INFO v8\.67\.0\] «معلومات الرقم»/);
  assert.match(index, /myS\.numberInfoCmd/);
  assert.match(index, /buildNumberInfo/);
  assert.match(index, /formatReportForWhatsApp/);
  assert.match(index, /الصق|مثال/);
});

test("حلّ السوكت للقسم يستخدم الحلّال الموحّد لا بديلاً صامتاً", () => {
  const index = read("dist/index.mjs");
  assert.match(index, /resolveSock:\(uid,phone\)=>\{try\{const found=_waSockMod\.resolveSockDetailed/);
  assert.match(index, /getContacts:\(uid\)/);
});
