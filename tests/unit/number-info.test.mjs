// tests/unit/number-info.test.mjs — [NUMBER-INFO v8.67.0]
// دمج المصادر + نص واتساب. الشبكة مزيّفة تماماً.
import test from "node:test";
import assert from "node:assert/strict";
import { buildNumberInfo, formatReportForWhatsApp, whatsappLookup } from "../../dist/lib/number-info.mjs";
import {
  setTruecallerToken,
  _resetTruecallerForTest,
} from "../../dist/lib/truecaller-client.mjs";
import { _resetNumberIntelCacheForTest } from "../../dist/lib/number-intel.mjs";

const uid = (tag) => `ni-${tag}-${process.pid}-${Date.now()}`;

const fakeSock = ({ exists = true, about = "متاح", photo = false, biz = null } = {}) => {
  const sock = {
    onWhatsApp: async (d) => [{ exists, jid: `${d}@s.whatsapp.net` }],
    fetchStatus: async () => (about ? { status: about } : null),
    profilePictureUrl: async () => (photo ? "https://pps.whatsapp.net/x.jpg" : null),
    getBusinessProfile: async () => biz,
  };
  return sock;
};

test("رقم غير صالح لا يُنتج تقريراً ولا اسمًا مُختلَقاً", async () => {
  const r = await buildNumberInfo({ uid: uid("bad"), rawNumber: "xx", skipCache: true, useTruecaller: false });
  assert.equal(r.ok, false);
  assert.match(r.message, /أرقام|صالح/);
  assert.equal(r.name, undefined);
});

test("بلا سوكت وبلا تروكولر: دولة ونوع خط ومعلومات، والاسم null", async () => {
  _resetNumberIntelCacheForTest();
  const r = await buildNumberInfo({ uid: uid("offline"), rawNumber: "+249912345678", sock: null, useTruecaller: false, skipCache: true });
  assert.equal(r.ok, true);
  assert.equal(r.number, "249912345678");
  assert.equal(r.country.iso, "SD");
  assert.equal(r.country.flag, "🇸🇩");
  assert.equal(r.line.type, "mobile");
  assert.equal(r.whatsapp.checked, false);
  assert.equal(r.whatsapp.exists, null);
  assert.equal(r.name, null);            // لا اختلاق
  assert.equal(r.hasName, false);
  assert.equal(r.confidence.score, 0);
  assert.equal(r.truecaller.linked, false);
});

test("اسم تروكولر يظهر عند الربط ويُوسم بمصدره", async () => {
  _resetNumberIntelCacheForTest();
  const u = uid("tc");
  setTruecallerToken(u, "token-for-tests-123456");
  const r = await buildNumberInfo({
    uid: u,
    rawNumber: "249912345678",
    sock: fakeSock(),
    useTruecaller: true,
    skipCache: true,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ name: "عبدالله محمد" }] }) }),
  });
  assert.equal(r.name.value, "عبدالله محمد");
  assert.equal(r.name.source, "truecaller");
  assert.equal(r.name.sourceLabel, "Truecaller");
  assert.ok(r.confidence.score >= 55);
});

test("جهات الاتصال المحفوظة تتقدّم على تروكولر", async () => {
  _resetNumberIntelCacheForTest();
  const u = uid("contact");
  setTruecallerToken(u, "token-for-tests-abcdefgh");
  const r = await buildNumberInfo({
    uid: u,
    rawNumber: "249912345678",
    sock: fakeSock(),
    contacts: [{ jid: "249912345678@s.whatsapp.net", name: "أمي" }],
    useTruecaller: true,
    skipCache: true,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ name: "اسم تجاري" }] }) }),
  });
  assert.equal(r.name.value, "أمي");
  assert.equal(r.name.source, "contact");
  assert.equal(r.candidates.length, 2); // يحتفظ بالمصدر الثاني كبديل
});

test("اسم واتساب يُستخرج من جهات اتصال السوكت", async () => {
  const wa = await whatsappLookup({
    sock: fakeSock({ exists: true }),
    digits: "249912345678",
    contacts: [{ jid: "249912345678@s.whatsapp.net", name: "خالد" }],
  });
  assert.equal(wa.exists, true);
  assert.equal(wa.name, "خالد");
  assert.equal(wa.about, "متاح");
});

test("رقم غير مسجّل في واتساب يتوقف فوراً بلا استعلامات إضافية", async () => {
  let statusCalls = 0;
  const sock = {
    onWhatsApp: async () => [{ exists: false }],
    fetchStatus: async () => { statusCalls++; return null; },
  };
  const wa = await whatsappLookup({ sock, digits: "249900000000" });
  assert.equal(wa.exists, false);
  assert.equal(statusCalls, 0);
});

test("حساب أعمال يظهر ضمن التقرير", async () => {
  _resetNumberIntelCacheForTest();
  const r = await buildNumberInfo({
    uid: uid("biz"),
    rawNumber: "249912345678",
    sock: fakeSock({ biz: { category: "مطعم", description: "أفضل مشاوي", email: "a@b.c" } }),
    useTruecaller: false,
    skipCache: true,
  });
  assert.equal(r.whatsapp.business.category, "مطعم");
  assert.match(formatReportForWhatsApp(r), /حساب أعمال/);
});

test("نص واتساب يذكر «لا يوجد اسم» عند غياب الاسم", async () => {
  const r = await buildNumberInfo({ uid: uid("n"), rawNumber: "+249912345678", useTruecaller: false, skipCache: true });
  const text = formatReportForWhatsApp(r);
  assert.match(text, /لا يوجد اسم/);
  assert.match(text, /السودان/);
  assert.match(text, /غير مربوط/); // تروكولر
  assert.equal(formatReportForWhatsApp({ ok: false, message: "رقم غير صالح" }), "❌ رقم غير صالح");
});

test("الذاكرة المؤقتة تُخدَم مرة ثانية بلا إعادة استعلام", async () => {
  _resetNumberIntelCacheForTest();
  const u = uid("cache");
  const sock = fakeSock();
  const first = await buildNumberInfo({ uid: u, rawNumber: "249912345678", sock, useTruecaller: false });
  assert.equal(first.cached, undefined);
  const second = await buildNumberInfo({ uid: u, rawNumber: "+249912345678", sock, useTruecaller: false });
  assert.equal(second.cached, true);
  assert.equal(second.number, "249912345678");
});

test("المصادر الفاشلة لا تُسقط التقرير (سوكت يرمي)", async () => {
  _resetNumberIntelCacheForTest();
  const badSock = {
    onWhatsApp: async () => { throw Error("انفصل الاتصال"); },
    fetchStatus: async () => { throw Error("no"); },
    profilePictureUrl: async () => { throw Error("no"); },
    getBusinessProfile: async () => { throw Error("no"); },
  };
  const r = await buildNumberInfo({ uid: uid("bad-sock"), rawNumber: "249912345678", sock: badSock, useTruecaller: false, skipCache: true });
  assert.equal(r.ok, true);
  assert.equal(r.name, null);
  assert.equal(r.country.iso, "SD");
});

test("توكن تروكولر منتهي يعطي رسالة إعادة ربط داخل التقرير", async () => {
  _resetNumberIntelCacheForTest();
  const u = uid("expired");
  setTruecallerToken(u, "expired-token-1234567");
  const r = await buildNumberInfo({
    uid: u, rawNumber: "249912345678", sock: fakeSock(), skipCache: true,
    fetchImpl: async () => ({ ok: false, status: 401, text: async () => "{}" }),
  });
  assert.equal(r.truecaller.linked, true);
  assert.equal(r.truecaller.found, false);
  // [v8.72.0] الرسالة صارت صريحة ولا تدّعي انتهاء الجلسة بلا دليل
  assert.ok(String(r.truecaller.message || "").length > 0, "يجب أن توجد رسالة تفسيرية");
  assert.equal(r.name, null);
});

test("تنظيف ملفات الاختبار", () => {
  _resetTruecallerForTest(uid("expired"));
  assert.ok(true);
});
