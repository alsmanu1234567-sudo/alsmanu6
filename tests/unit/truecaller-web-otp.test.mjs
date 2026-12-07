// tests/unit/truecaller-web-otp.test.mjs — [v8.71.0]
// المسار الذي يعمل فعلاً: نقاط الموقع (send-otp / verify-otp) وليس sendOnboardingOtp
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startTruecallerLogin, verifyTruecallerCode, truecallerStatus, TRUECALLER_BASE, _resetTruecallerForTest } from "../../dist/lib/truecaller-client.mjs";

const seen = [];
const route = (webReply, legacyReply = null) => async (url, init) => {
  seen.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null, headers: init?.headers || {} });
  if (String(url).includes("send-otp")) return { ok: true, status: 200, text: async () => JSON.stringify(webReply) };
  if (String(url).includes("verify-otp")) return { ok: true, status: 200, text: async () => JSON.stringify(webReply) };
  if (legacyReply) return { ok: true, status: 200, text: async () => JSON.stringify(legacyReply) };
  return { ok: false, status: 404, text: async () => "{}" };
};

test("نقطة الموقع هي المسار الأول (قبل المكتبة القديمة)", async () => {
  seen.length = 0;
  const uid = `w-${Date.now()}`;
  const res = await startTruecallerLogin(uid, "+249114375739", { fetchImpl: route({ sessionId: "sess-1" }) });
  assert.equal(res.ok, true);
  assert.equal(res.delivered, true);
  assert.equal(res.via, "web");
  assert.match(seen[0].url, /asia-south1-truecaller-web\.cloudfunctions\.net\/webapi\/noneu\/auth\/truecaller\/v1\/send-otp$/);
  assert.equal(seen.length, 1, "لا يجب أن يلمس المسار القديم إطلاقاً");
  _resetTruecallerForTest(uid);
});

test("جسم الطلب يطابق الموقع: phone رقم صحيح + countryCode ISO", async () => {
  seen.length = 0;
  const uid = `w2-${Date.now()}`;
  await startTruecallerLogin(uid, "+249114375739", { fetchImpl: route({ sessionId: "s" }) });
  assert.deepEqual(seen[0].body, { phone: 249114375739, countryCode: "SD" });
  assert.equal(seen[0].headers.origin, "https://www.truecaller.com");
  _resetTruecallerForTest(uid);
});

test("sessionId يُحفظ داخلياً للتحقق به", async () => {
  const uid = `w3-${Date.now()}`;
  await startTruecallerLogin(uid, "+249114375739", { fetchImpl: route({ sessionId: "sess-abc" }) });
  const st = truecallerStatus(uid);
  assert.equal(st.pending.expiresAt > Date.now(), true);
  assert.equal(st.linked, false);
  _resetTruecallerForTest(uid);
});

test("verify-otp بمفتاح accessToken يُربط الحساب", async () => {
  seen.length = 0;
  const uid = `w4-${Date.now()}`;
  await startTruecallerLogin(uid, "+249114375739", { fetchImpl: route({ sessionId: "sess-xyz" }) });
  const v = await verifyTruecallerCode(uid, "123456", { fetchImpl: route({ accessToken: "tok-abc-123456789" }) });
  assert.equal(v.ok, true);
  assert.equal(v.via, "web");
  assert.equal(truecallerStatus(uid).linked, true);
  const vReq = seen.find((c) => c.url.includes("verify-otp"));
  assert.deepEqual(vReq.body, { sessionId: "sess-xyz", verificationCode: "123456", phone: 249114375739, countryCode: "SD" });
  _resetTruecallerForTest(uid);
});

test("429 من الموقع ⇒ رسالة انتظار واضحة لا ادّعاء إرسال", async () => {
  const uid = `w5-${Date.now()}`;
  const res = await startTruecallerLogin(uid, "+249114375739", { fetchImpl: route({ status: 42901, message: "Too many requests" }) });
  assert.equal(res.ok, false);
  assert.equal(res.delivered, false);
  assert.equal(res.reason, "rate-limited");
  assert.match(res.message, /انتظر/);
  _resetTruecallerForTest(uid);
});
