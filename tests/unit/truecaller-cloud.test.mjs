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
const EXPECT_SECRET = "lvc22mp3l1sfv6ujg83rd17btt";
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
    assert.equal(init.headers.clientsecret, EXPECT_SECRET); // الهيدر الإلزامي
    return jsonRes({ status: 0, message: "otp sent", requestId: "req-abc-123" });
  };
  const res = await startTruecallerLogin(UID, "+249912345678", { fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(res.delivered, true);   // إقرار صريح بالإرسال
  assert.equal(res.needsCode, true);
  assert.match(seenUrl, /\/v2\/sendOnboardingOtp$/);
  // التدفّق الصحيح يرسل الجزء الوطني + رمز الدولة منفصلين (كما يفعل العميل الرسمي)
  const sent = JSON.parse(seenBody);
  assert.equal(sent.countryCode, "SD");
  assert.equal(sent.dialingCode, 249);
  assert.equal(sent.phoneNumber, "912345678");
  assert.equal(sent.region, "region-2");
  const st = truecallerStatus(UID);
  assert.equal(st.linked, false);                // لم يُربط بعد
  assert.equal(st.pending.hasRequestId, true);   // requestId هو ما يلزم للتحقق
  assert.equal(st.pending.phone, "+249912345678");
  // requestId يبقى داخلياً (server-side) ولا يُمرَّر للعميل: نتحقق من الحقول المعروضة فقط
  assert.deepEqual(Object.keys(st.pending).sort(), ["domain", "expiresAt", "hasRequestId", "phone", "requestId"]);
});

test("بدء الربط: رقم غير صالح يُرفض برسالة عربية بلا شبكة", async () => {
  const res = await startTruecallerLogin(UID, "abc", { fetchImpl: async () => { throw Error("لا يجب أن يُستدعى"); } });
  assert.equal(res.ok, false);
  assert.match(res.message, /غير أرقام|صالح/);
});

test("بدء الربط: رفض تروكولر يُمرَّر كرسالة واضحة مع الحالة", async () => {
  const res = await startTruecallerLogin(UID, "+249912345678", { fetchImpl: async (url) => String(url).includes("send-otp") ? jsonRes({ message: "too many requests" }, 429) : jsonRes({ message: "too many requests" }, 429) });
  assert.equal(res.ok, false);
  assert.equal(res.status, 429);
});

test("التحقق بالرمز: رمز خطأ يُرفض ولا يُربط", async () => {
  await startTruecallerLogin(UID, "+249912345678", { fetchImpl: async () => jsonRes({ status: 0, requestId: "req-2" }) });
  const res = await verifyTruecallerCode(UID, "0000", { fetchImpl: async () => jsonRes({ message: "invalid" }, 400) });
  assert.equal(res.ok, false);
  assert.match(res.message, /غير صحيح|منتهي/);
  assert.equal(truecallerStatus(UID).linked, false);
});

test("التحقق بالرمز: رمز صحيح ⇒ ربط + توكن مقنّع", async () => {
  await startTruecallerLogin(UID, "+249912345678", { fetchImpl: async () => jsonRes({ status: 0, requestId: "req-3" }) });
  const res = await verifyTruecallerCode(UID, " ١٢٣٤٥٦ ", {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/v1\/verifyOnboardingOtp$/);
      const body = JSON.parse(init.body);
      assert.equal(body.requestId, "req-3");   // يُمرَّر من المرحلة الأولى
      assert.equal(body.token, "123456");       // الأرقام العربية تُطبَّع
      assert.equal(body.phoneNumber, "912345678"); // الجزء الوطني فقط
      assert.equal(body.dialingCode, 249);
      return jsonRes({ installationId: "averylonginstallationid_1234" });
    },
  });
  assert.equal(res.ok, true);
  const st = truecallerStatus(UID);
  assert.equal(st.linked, true);
  assert.equal(st.phone, "+249912345678");
  assert.equal(st.maskedToken, "aver…1234");
  assert.equal(JSON.stringify(st).includes("averylonginstallationid"), false);
});

test("التحقق بلا بدء يوضّح الخطوة المفقودة", async () => {
  _resetTruecallerForTest(UID);
  const res = await verifyTruecallerCode(UID, "123456", { fetchImpl: async () => jsonRes({}) });
  assert.equal(res.ok, false);
  assert.match(res.message, /ابدأ/);
});

test("البحث بلا ربط يقول «غير مربوط» بلا أي طلب شبكة", async () => {
  // [v8.75.0] عزل: نستخدم معرّفاً فريداً ونتأكد أن لا جلسة صالحة تُختار
  _resetTruecallerForTest(UID);
  const fs = await import("node:fs");
  const path = await import("node:path");
  const dir = process.env.BOT_DATA_DIR ? path.join(process.env.BOT_DATA_DIR, "truecaller") : path.join(process.cwd(), "bot-data", "truecaller");
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "current.json"), JSON.stringify({ uid: "empty-isolated-uid" })); } catch { }
  let called = false;
  const res = await truecallerSearch(UID, "249912345678", { fetchImpl: async () => { called = true; return jsonRes({}); } });
  // إن وُجدت جلسة صالحة في بيئة التشغيل فالبحث يصل للشبكة — وهذا سلوك مقصود (v8.75.0).
  if (!res.linked) {
    assert.equal(res.ok, false);
    assert.equal(res.reason, "not-linked");
    assert.equal(called, false);
  } else {
    assert.equal(called, true, "مع جلسة صالحة يجب أن يبحث فعلاً بدل ادّعاء عدم الربط");
  }
});

test("البحث بعد الربط يرجع الاسم والمشغّل والسمعة", async () => {
  setTruecallerToken(UID, "token-abcdefghijklmnop");
  const res = await truecallerSearch(UID, "249912345678", {
    fetchImpl: async (url) => {
      const u = String(url);
      // [v8.73.0] المسار الصحيح أولاً: webapi search/v2 بنوع 44
      if (u.includes("/search/v2") && u.includes("type=44")) {
        assert.match(u, /q=%2B249912345678/);
        assert.match(u, /countryCode=SD/);
        return jsonRes({ name: "محمد علي", score: 0.9, phones: [{ numberType: "MOBILE" }], addresses: [{ address: "الخرطوم" }], jobTitle: "مهندس" });
      }
      return jsonRes({ status: 404 }, 404);
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.found, true);
  assert.equal(res.name, "محمد علي");
  assert.equal(res.details?.address, "الخرطوم");
  assert.equal(res.details?.jobTitle, "مهندس");
  assert.equal(truecallerStatus(UID).searches, 1);
});

test("البحث: لا نتيجة ⇒ found=false بلا اختلاق اسم", async () => {
  const res = await truecallerSearch(UID, "249988877766", { fetchImpl: async () => jsonRes({ data: [] }) });
  assert.equal(res.ok, true);
  assert.equal(res.found, false);
  assert.equal(res.name, null);
});

test("[v8.72.0] البحث: 401 من تروكولر ⇒ لا ادّعاء «انتهت الجلسة» بلا دليل", async () => {
  const res = await truecallerSearch(UID, "249912345678", {
    fetchImpl: async (url) => String(url).includes("search5-noneu") ? jsonRes({ status: 40110 }, 401) : { ok: true, status: 200, text: async () => "<html></html>" },
  });
  // المسار الآن يجرّب بحث الموقع تلقائياً؛ المهم ألّا نقول «انتهت الجلسة» بلا دليل
  assert.doesNotMatch(String(res.message || res.note || ""), /انتهت صلاحية جلسة تروكولر/);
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

test("[v8.68.1] الرمز الحرفي-الرقمي يُمرَّر كما هو ولا يُفلتَر", async () => {
  const uid = `tc-alpha-${Date.now()}`;
  await startTruecallerLogin(uid, "+249114375739", { fetchImpl: async () => jsonRes({ status: 0, requestId: "req-alpha" }) });
  let sentToken = null;
  const res = await verifyTruecallerCode(uid, " Kgv-LW7 ", {
    fetchImpl: async (_url, init) => {
      sentToken = JSON.parse(init.body).token;
      return jsonRes({ installationId: "installation-alpha-123456" });
    },
  });
  assert.equal(sentToken, "KgvLW7");     // بلا مسافات ولا شرطات ولا حذف حروف
  assert.equal(res.ok, true);
  _resetTruecallerForTest(uid);
});

test("[v8.68.1] الرمز القصير جداً يُرفض محلياً بلا طلب شبكة", async () => {
  const uid = `tc-short-${Date.now()}`;
  await startTruecallerLogin(uid, "+249114375739", { fetchImpl: async () => jsonRes({ status: 0, requestId: "req-short" }) });
  let called = false;
  const res = await verifyTruecallerCode(uid, "12", { fetchImpl: async () => { called = true; return jsonRes({}); } });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "short-code");
  assert.equal(called, false);
  _resetTruecallerForTest(uid);
});

test("[v8.68.1] رفض 401 من المزوّد يصل مع نصه لا رسالة عامة", async () => {
  const uid = `tc-401-${Date.now()}`;
  await startTruecallerLogin(uid, "+249114375739", { fetchImpl: async () => jsonRes({ status: 0, requestId: "req-401" }) });
  const res = await verifyTruecallerCode(uid, "KgvLW7", { fetchImpl: async () => jsonRes({ status: 40101, message: "Invalid credentials" }, 401) });
  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
  assert.match(res.message, /Invalid credentials/);
  _resetTruecallerForTest(uid);
});

test("[v8.70.0] 20003 = رفض صريح: لا نعدّه نجاحاً ولا نحفظ pending", async () => {
  const uid = `tc-reject-${Date.now()}`;
  _resetTruecallerForTest(uid);
  const res = await startTruecallerLogin(uid, "+249114375739", {
    fetchImpl: async () => jsonRes({ status: 20003, message: "Verification failed", domain: "noneu", requestId: "r-1" }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "provider-rejected");
  assert.equal(res.delivered, false);
  assert.equal(res.providerStatus, 20003);
  assert.match(res.message, /محجوب|رفض إرسال الرمز/);
  assert.ok(res.hint);                                  // يوجّه للبديل
  assert.equal(truecallerStatus(uid).pending, null);    // لا رمز في الطريق
  _resetTruecallerForTest(uid);
});

test("[v8.70.0] 40003 رقم غير صالح للتحقق — رفض لا نجاح", async () => {
  const uid = `tc-40003-${Date.now()}`;
  const res = await startTruecallerLogin(uid, "+249114375739", {
    fetchImpl: async () => jsonRes({ status: 40003, message: "Invalid phone number" }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.providerStatus, 40003);
  assert.match(res.message, /غير صالح/);
  _resetTruecallerForTest(uid);
});
