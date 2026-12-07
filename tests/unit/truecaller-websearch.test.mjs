// tests/unit/truecaller-websearch.test.mjs — [v8.73.0]
// الطريقة الصحيحة التي يستخدمها موقع تروكولر بعد تسجيل الدخول:
// GET {webapi}/noneu/search/v2?q=+<رقم>&countryCode=<ISO>&type=44
import test from "node:test";
import assert from "node:assert/strict";
import { truecallerSearch, setTruecallerToken, _resetTruecallerForTest } from "../../dist/lib/truecaller-client.mjs";

const TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJleHAiOjE3OTkzMjE3MzEwNjMsInRva2VuIjoiYTF3MGktMDRlM21iVS1mRjlab2V0RXVSbTVtZW41VFhnelUwUTdDT2JlOVhFbFJTX3ZHM1hxaGw4Umx2U21JIiwiY291bnRyeUNvZGUiOiJTRCIsIm5hbWUiOiJBbHNtYW51IGhhaiIsImlzQXBwQWNjb3VudCI6dHJ1ZSwiaWF0IjoxNzk2NjQzMzMxfQ.test";

test("search/v2 مع type=44 على webapi — يعيد الاسم", async () => {
  const uid = `ws1-${Date.now()}`;
  setTruecallerToken(uid, TOKEN);
  let called = "";
  const res = await truecallerSearch(uid, "+249114375739", {
    fetchImpl: async (url) => {
      called = String(url);
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: "abc==", name: "السماني حاج موسئ", score: 0.33, access: "PUBLIC", phones: [{ numberType: "MOBILE" }] }) };
    },
  });
  assert.match(called, /webapi\/noneu\/search\/v2\?q=%2B249114375739&countryCode=SD&type=44$/);
  assert.equal(res.ok, true);
  assert.equal(res.found, true);
  assert.equal(res.name, "السماني حاج موسئ");
  assert.equal(res.via, "webapi-search-v2");
  _resetTruecallerForTest(uid);
});

test("بيانات إضافية: altName / score / نوع الخط", async () => {
  const uid = `ws2-${Date.now()}`;
  setTruecallerToken(uid, TOKEN);
  const res = await truecallerSearch(uid, "+249912345678", {
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ name: "لنا أزهار", altName: "إزهار سواقة", score: 0.8, phones: [{ numberType: "MOBILE" }] }) }),
  });
  assert.equal(res.altName, "إزهار سواقة");
  assert.equal(res.score, 0.8);
  assert.equal(res.details.numberType, "MOBILE");
  _resetTruecallerForTest(uid);
});

test("رقم بلا اسم ⇒ found:false بلا اختلاق", async () => {
  const uid = `ws3-${Date.now()}`;
  setTruecallerToken(uid, TOKEN);
  const res = await truecallerSearch(uid, "+249999999999", {
    fetchImpl: async (url) => String(url).includes("webapi/noneu/search")
      ? { ok: true, status: 200, text: async () => JSON.stringify({ status: 20001, message: "no result" }) }
      : { ok: false, status: 401, text: async () => "{}" },
  });
  assert.equal(res.found, false);
  assert.equal(res.name, null);
  _resetTruecallerForTest(uid);
});

test("كل رقم يذهب لدولته الصحيحة (ISO)", async () => {
  const uid = `ws4-${Date.now()}`;
  setTruecallerToken(uid, TOKEN);
  const seen = [];
  await truecallerSearch(uid, "+919876543210", {
    fetchImpl: async (url) => { seen.push(String(url)); return { ok: true, status: 200, text: async () => JSON.stringify({ name: "X" }) }; },
  });
  assert.match(seen[0], /countryCode=IN/);
  _resetTruecallerForTest(uid);
});
