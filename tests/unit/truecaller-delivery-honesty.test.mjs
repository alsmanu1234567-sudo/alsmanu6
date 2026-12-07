// tests/unit/truecaller-delivery-honesty.test.mjs — [v8.70.0]
// القاعدة الذهبية: لا نقول «أُرسل الرمز» إلا إذا لم يرفض تروكولر.
// تروكولر يُرجع requestId حتى عند الفشل — لذلك requestId ليس دليل إرسال.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startTruecallerLogin, selfTest, _resetTruecallerForTest } from "../../dist/lib/truecaller-client.mjs";

const mk = (status, extra = {}) => async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status, ...extra }) });

test("requestId موجود + status 20003 ⇒ delivered:false (لا خداع)", async () => {
  const uid = `hon-${Date.now()}`;
  const res = await startTruecallerLogin(uid, "+249114375739", {
    fetchImpl: mk(20003, { requestId: "abc-123", domain: "noneu", message: "Verification failed" }),
  });
  assert.equal(res.delivered, false);
  assert.equal(res.ok, false);
  _resetTruecallerForTest(uid);
});

test("النجاح الحقيقي فقط يعطي delivered:true", async () => {
  const uid = `hon2-${Date.now()}`;
  const res = await startTruecallerLogin(uid, "+249114375739", {
    fetchImpl: mk(0, { requestId: "abc-999", message: "sent" }),
  });
  assert.equal(res.delivered, true);
  _resetTruecallerForTest(uid);
});

test("الفحص الذاتي لا يقول «سليم» إذا فشل إرسال الرمز", async () => {
  const r = await selfTest({
    probePhone: "+249114375739",
    fetchImpl: async (url) => {
      if (String(url).includes("sendOnboardingOtp")) return { ok: true, status: 200, text: async () => JSON.stringify({ status: 20003, message: "Verification failed", requestId: "r" }) };
      return { ok: false, status: 400, text: async () => JSON.stringify({ status: 40010, message: "Missing authentication parameter." }) };
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.otpDelivery, false);
  assert.match(r.verdict, /يرفض إرسال|حجب/);
  // ويجب أن يذكر البديل
  assert.match(r.verdict, /توكن|جلسة/);
});

test("الواجهة تعرض البديل عند الرفض ولا تدّعي النجاح", () => {
  const ui = readFileSync(new URL("../../public/number-info-web.js", import.meta.url), "utf8");
  assert.match(ui, /لم يقبل إرسال رمز/);
  assert.match(ui, /لصق توكن/);
  assert.match(ui, /استعادة جلسة/);
  assert.match(ui, /otpDelivery === false/);
});
