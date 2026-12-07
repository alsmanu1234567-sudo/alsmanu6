import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
const myMsgs = readFileSync(new URL("../../dist/my-msgs.mjs", import.meta.url), "utf8");
const myMsgsWeb = readFileSync(new URL("../../dist/my-msgs-web.mjs", import.meta.url), "utf8");
const webApp = readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");

test("مسار Telegram في my-msgs يبدأ جلسة pairing الموحدة ولا يقرأ socket الرقم", () => {
  assert.match(myMsgs, /_deps\.startPairingSession\(userId, chatId, phone\)/);
  assert.doesNotMatch(myMsgs, /sess5\.sock\.requestPairingCode/);
  assert.doesNotMatch(myMsgs, /mymsgs_link_code[\s\S]{0,500}sess4\?\.sock/);
  assert.match(index, /_mmMod\.setDeps\(\{[^}]*startPairingSession/);
});

test("خدمة my-msgs والويب تعتمد على نفس startPairingSession", () => {
  assert.match(myMsgsWeb, /startPairingSession=null/);
  assert.match(myMsgsWeb, /await startPairingSession\(String\(uid\),String\(uid\),number\)/);
  // [NUMBER-INFO v8.67.0] أُضيفت معاملات resolveSock/getContacts بعد startPairingSession —
  // المطلوب أن يبقى تمرير startPairingSession نفسه (لا نُثبّت قائمة معاملات كاملة)
  assert.match(index, /createMyMsgsWebService\(\{getUser,inMemoryDB,metaAiImage:_myMsgsMetaImage,startPairingSession/);
  assert.match(webApp, /sessionBridge\.pairAndroid\(uid,req\.body\?\.phone\|\|['"]['"]\)/);
  assert.doesNotMatch(webApp, /myMsgsWeb\(\)\.pairing\(uid,req\.body\?\.phone/);
});

test("الويب يعيد كود الجلسة الرسمية من حالة الجلسة ولا ينشئ socket إضافياً", () => {
  const start = index.indexOf("pairAndroid: async (uid, phone) =>");
  const end = index.indexOf("pairAndroidStatus: async", start);
  assert.ok(start >= 0 && end > start);
  const bridge = index.slice(start, end);
  assert.match(bridge, /Promise\.resolve\(startPairingSession\(userId, chatId, cleanPhone\)\)/);
  assert.match(index, /code: _displayPairingCode\(current\.pairingCode\)/);
  assert.match(index, /var _pairingStartInFlight/);
  assert.match(index, /if \(_pairingStartInFlight\.has\(sessKey\)\)/);
});
