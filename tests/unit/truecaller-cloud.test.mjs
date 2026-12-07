// tests/unit/truecaller-cloud.test.mjs — [TRUECALLER v8.67.0]
// الربط بالرمز ثم البحث بالاسم — كل الشبكة مُستبدلة بمزيّف، فلا اتصال حقيقي.
import test from "node:test";
import assert from "node:assert/strict";
import {
  startTruecallerLogin,
  verifyTruecallerCode,
  truecallerSearch,
  truecallerStatus,
  setTruecallerToken,
  logoutTruecaller,
  maskToken,
  _resetTruecallerForTest,
} from "../../dist/lib/truecaller-client.mjs";

const UID = `tc-test-${process.pid}-${Date.now()}`;
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
});

test("بدء الربط: يطلب رمزاً ويرفع المرحلة الوسيطة بلا كشف التوكن", async () => {
  _resetTruecallerForTest(UID);
  let seenUrl = "", seenBody = "";
  const fetchImpl = async (url, init) => {
    seenUrl = url;
    seenBody = init.body;
    return jsonRes({ status: 1, otpToken: "tmp-token-abc123456" });
  };
  const res = await startTruecallerLogin(UID, "+249912345678", { fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(res.needsCode, true);
  assert.match(seenUrl, /otp\/send$/);
  assert.match(seenBody, /\+249912345678/);
  const st = truecallerStatus(UID);
  assert.equal(st.linked, false);              // لم يُربط بعد
  assert.equal(st.pending.hasToken, true);     // مرحلة وسيطة محفوظة
  assert.equal(st.pending.phone, "+249912345678");
  assert.equal(JSON.stringify(st).includes("tmp-token-abc123456"), false); // لا تسريب
});

test("بدء الربط: رقم غير صالح يُرفض برسالة عربية بلا شبكة", async () => {
  const res = await startTruecallerLogin(UID, "abc", { fetchImpl: async () => { throw Error("لا يجب أن يُستدعى"); } });
  assert.equal(res.ok, false);
  assert.match(res.message, /غير أرقام|صالح/);
});

test("بدء الربط: رفض تروكولر يُمرَّر كرسالة واضحة مع الحالة", async () => {
  const res = await startTruecallerLogin(UID, "+249912345678", { fetchImpl: async () => jsonRes({ message: "too many requests" }, 429) });
  assert.equal(res.ok, false);
  assert.equal(res.status, 429);
});

test("التحقق بالرمز: رمز خطأ يُرفض ولا يُربط", async () => {
  await startTruecallerLogin(UID, "+249912345678", { fetchImpl: async () => jsonRes({ otpToken: "tmp-2" }) });
  const res = await verifyTruecallerCode(UID, "0000", { fetchImpl: async () => jsonRes({ message: "invalid" }, 400) });
  assert.equal(res.ok, false);
  assert.match(res.message, /غير صحيح|منتهي/);
  assert.equal(truecallerStatus(UID).linked, false);
});

test("التحقق بالرمز: رمز صحيح ⇒ ربط + توكن مقنّع", async () => {
  await startTruecallerLogin(UID, "+249912345678", { fetchImpl: async () => jsonRes({ otpToken: "tmp-3" }) });
  const res = await verifyTruecallerCode(UID, " ١٢٣٤٥٦ ", { fetchImpl: async () => jsonRes({ accessToken: "averylongaccesstoken_1234" }) });
  assert.equal(res.ok, true);
  const st = truecallerStatus(UID);
  assert.equal(st.linked, true);
  assert.equal(st.phone, "+249912345678");
  assert.equal(st.maskedToken, "aver…1234");
  assert.equal(JSON.stringify(st).includes("averylongaccesstoken"), false);
});

test("التحقق بلا بدء يوضّح الخطوة المفقودة", async () => {
  _resetTruecallerForTest(UID);
  const res = await verifyTruecallerCode(UID, "123456", { fetchImpl: async () => jsonRes({}) });
  assert.equal(res.ok, false);
  assert.match(res.message, /ابدأ/);
});

test("البحث بلا ربط يقول «غير مربوط» بلا أي طلب شبكة", async () => {
  _resetTruecallerForTest(UID);
  let called = false;
  const res = await truecallerSearch(UID, "249912345678", { fetchImpl: async () => { called = true; return jsonRes({}); } });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "not-linked");
  assert.equal(called, false);
});

test("البحث بعد الربط يرجع الاسم والمشغّل والسمعة", async () => {
  setTruecallerToken(UID, "token-abcdefghijklmnop");
  const res = await truecallerSearch(UID, "249912345678", {
    fetchImpl: async (url) => {
      assert.match(url, /v2\/search\?q=%2B249912345678/);
      assert.match(url, /countryCode=SD/);
      return jsonRes({ data: [{ name: "محمد علي", phones: [{ carrier: "Zain SD" }], spamInfo: { spamScore: 12, spamType: "NOT_SPAM" }, addresses: [{ city: "الخرطوم" }], jobTitle: "مهندس" }] });
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.found, true);
  assert.equal(res.name, "محمد علي");
  assert.equal(res.carrier, "Zain SD");
  assert.equal(res.spam.score, 12);
  assert.equal(res.address, "الخرطوم");
  assert.equal(truecallerStatus(UID).searches, 1);
});

test("البحث: لا نتيجة ⇒ found=false بلا اختلاق اسم", async () => {
  const res = await truecallerSearch(UID, "249988877766", { fetchImpl: async () => jsonRes({ data: [] }) });
  assert.equal(res.ok, true);
  assert.equal(res.found, false);
  assert.equal(res.name, null);
});

test("البحث: 401 يعطي رسالة إعادة ربط", async () => {
  const res = await truecallerSearch(UID, "249912345678", { fetchImpl: async () => jsonRes({}, 401) });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "auth");
  assert.match(res.message, /أعد الربط/);
});

test("لصق التوكن: يرفض القصير والمحارف غير المسموحة ويقبل الصالح", () => {
  assert.equal(setTruecallerToken(UID, "short").ok, false);
  assert.equal(setTruecallerToken(UID, "has spaces inside token").ok, false);
  const ok = setTruecallerToken(UID, "valid_token-1234567890", { phone: "+249900000000" });
  assert.equal(ok.ok, true);
  assert.equal(ok.status.linked, true);
  assert.equal(ok.status.phone, "+249900000000");
});

test("الفصل يمحو التوكن ويعيد الحالة غير مربوطة", () => {
  setTruecallerToken(UID, "valid_token-0987654321");
  assert.equal(truecallerStatus(UID).linked, true);
  logoutTruecaller(UID);
  const st = truecallerStatus(UID);
  assert.equal(st.linked, false);
  assert.equal(st.maskedToken, "");
  assert.equal(st.pending, null);
});

test("maskToken لا يكشف أكثر من 4 محارف من كل طرف", () => {
  assert.equal(maskToken(""), "");
  assert.equal(maskToken("12345678"), "••••••••");
  assert.equal(maskToken("abcdefghijkl"), "abcd…ijkl");
});
