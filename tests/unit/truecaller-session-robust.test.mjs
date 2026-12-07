// tests/unit/truecaller-session-robust.test.mjs — [v8.72.0]
// الكود الذي يصل عبر أوامر البوت قد تُضاف له شرطة أو محارف خفية.
// هذه الاختبارات تمنع رفض كود سليم، وتضمن تمييز «انتهت الجلسة» عن «قيد صلاحية».
import test from "node:test";
import assert from "node:assert/strict";
import { importSessionCode, exportSessionCode, truecallerSearch, setTruecallerToken, _resetTruecallerForTest } from "../../dist/lib/truecaller-client.mjs";

// JWT صالح تاريخياً (exp سنة 2027) — نفس توكن المستخدم
const TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJleHAiOjE3OTkzMjAyODg4MjcsInRva2VuIjoiYTF3MFItMDRlM21iVS1mRmY3eG84dWc3VGZqY0cxZVV1VjN6SllZUFdfZEpMc3ZFaFZTSWlsMWJ4OFJscHhmVklsIiwiY291bnRyeUNvZGUiOiJTRCIsIm5hbWUiOiJBbHNtYW51IGhhcCIsImlzQXBwQWNjb3VudCI6dHJ1ZSwiaWF0IjoxNzk2NjQxODg4fQ.-E5hb4p_ULF_lF1r_cyOBktKJGFypRh2BSds4mX3zCc";

function makeCode(token, phone = "+249960506662") {
  const b64 = Buffer.from(JSON.stringify({ v: 1, phone, linkedAt: Date.now(), token }), "utf8").toString("base64url");
  return `TC1-${b64}`; // بلا checksum — كما يفعل تيليجرام/واتساب أحياناً عند النسخ
}

test("كود بلا تحقق (checksum) لكن حمولته سليمة ⇒ يُقبل", () => {
  const uid = `r1-${Date.now()}`;
  const res = importSessionCode(uid, makeCode(TOKEN));
  assert.equal(res.ok, true, res.message);
  assert.equal(res.status.linked, true);
  _resetTruecallerForTest(uid);
});

test("كود فيه مسافات/محارف خفية ⇒ يُنظّف ويُقبل", () => {
  const uid = `r2-${Date.now()}`;
  const dirty = `  ${makeCode(TOKEN)}\u200F\n `;
  assert.equal(importSessionCode(uid, dirty).ok, true);
  _resetTruecallerForTest(uid);
});

test("تصدير ثم استيراد يعملان دائماً (دورة كاملة)", () => {
  const uid = `r3-${Date.now()}`;
  setTruecallerToken(uid, TOKEN, { phone: "+249960506662" });
  const code = exportSessionCode(uid);
  assert.match(code, /^TC1-/);
  const uid2 = `r3b-${Date.now()}`;
  assert.equal(importSessionCode(uid2, code).ok, true);
  assert.equal(exportSessionCode(uid2), code);
  _resetTruecallerForTest(uid); _resetTruecallerForTest(uid2);
});

test("توكن سليم لكن مرفوض 40110 ⇒ لا نقول «انتهت الجلسة»", async () => {
  const uid = `r4-${Date.now()}`;
  setTruecallerToken(uid, TOKEN, { phone: "+249960506662" });
  const res = await truecallerSearch(uid, "+249114375739", {
    fetchImpl: async (url) => {
      if (String(url).includes("/v2/search")) return { ok: false, status: 401, text: async () => JSON.stringify({ status: 40110, message: "Unauthorized" }) };
      return { ok: true, status: 200, text: async () => "<html>no name here</html>" };
    },
  });
  if (res.reason) {
    assert.notEqual(res.reason, "expired");
    assert.equal(res.reason, "search-scope");
  }
  _resetTruecallerForTest(uid);
});

test("بحث الموقع يستخدم عند فشل التطبيقي ويعيد نتيجة لا استثناء", async () => {
  const uid = `r5-${Date.now()}`;
  setTruecallerToken(uid, TOKEN, { phone: "+249960506662" });
  const res = await truecallerSearch(uid, "+249114375739", {
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("search5-noneu")) return { ok: false, status: 401, text: async () => JSON.stringify({ status: 40110 }) };
      if (u.includes("truecaller.com/search/")) return { ok: true, status: 200, text: async () => '{"fullName":"اختبار الاسم"}' };
      return { ok: false, status: 401, text: async () => "{}" };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.via, "web-fallback");
  assert.equal(res.found, true);
  assert.equal(res.name, "اختبار الاسم");
  _resetTruecallerForTest(uid);
});
