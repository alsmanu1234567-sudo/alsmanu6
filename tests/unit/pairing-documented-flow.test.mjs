// [PAIRING-DOCUMENTED] اختبارات تثبّت الطريقة الموثّقة رسمياً لربط الكود:
//   * baileys.wiki/authentication/pairing-code — «حقل qr يُطلق أيضاً في وضع
//     الكود؛ استخدمه كمُشغّل بدل الطلب فور إنشاء السوكت».
//   * WhiskeySockets/Baileys#2590 — الطلب فور فتح السوكت ⇒ إغلاق 428/408.
//   * WhiskeySockets/Baileys#2679 — الإصدار المدمج قديم ⇒ 405 يمنع الربط،
//     والحل fetchLatestWaWebVersion() (يقرأ web.whatsapp.com/sw.js).
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { waitForHandshakeSignal, requestPairingCodeSafe } from "../../dist/lib/pairing-code.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const bundle = readFileSync(join(repo, "dist", "index.mjs"), "utf8");

function fakeSock(overrides = {}) {
  const ev = new EventEmitter();
  return { ev, ws: { readyState: 1, isOpen: true }, requestPairingCode: async () => "aB12cD34", ...overrides };
}

test("إشارة الجاهزية هي أول حدث qr — وليس connecting", async () => {
  const sock = fakeSock({ ws: { readyState: null }, ev: new EventEmitter() });
  const pending = waitForHandshakeSignal(sock, { timeoutMs: 200 });
  sock.ev.emit("connection.update", { connection: "connecting" });
  const early = await Promise.race([pending, new Promise((r) => setTimeout(() => r("still-waiting"), 20))]);
  assert.equal(early, "still-waiting", "connecting يجب ألا يُعتبر إشارة جاهزية");
  sock.ev.emit("connection.update", { qr: "server-issued" });
  assert.equal(await pending, "qr");
});

test("مهلة إشارة الجاهزية تعيد null بدل انتظار أبدي", async () => {
  const sock = fakeSock({ ws: { readyState: null } });
  const signal = await waitForHandshakeSignal(sock, { timeoutMs: 30 });
  assert.equal(signal, null);
});

test("كود واحد فقط لكل سوكت: الطلب الثاني يُرفض بـ409", async () => {
  const sock = fakeSock();
  assert.equal(await requestPairingCodeSafe(sock, "249960506662"), "aB12cD34");
  await assert.rejects(() => requestPairingCodeSafe(sock, "249960506662"), (error) => Number(error.statusCode) === 409);
});

test("المحاولة الافتراضية واحدة — لا سلّم إعادة محاولة يطيل الزمن", async () => {
  let attempts = 0;
  const ev = new EventEmitter();
  const sock = { ev, ws: { readyState: 1 }, requestPairingCode: async () => { attempts += 1; throw Object.assign(new Error("boom"), { statusCode: 500 }); } };
  await assert.rejects(() => requestPairingCodeSafe(sock, "249960506662", { sleep: async () => {} }));
  assert.equal(attempts, 1, "لا يجب تكرار الطلب على نفس السوكت");
});

test("الباندل يستخدم الإصدار الحيّ من web.whatsapp.com لا المدمج", () => {
  assert.ok(bundle.includes("fetchLatestWaWebVersion"), "يجب استعمال fetchLatestWaWebVersion");
  assert.ok(bundle.includes("WA_VERSION_MODE"), "يجب وجود مفتاح للعودة إلى المدمج");
  assert.ok(bundle.includes("_invalidateWaVersion"), "إسقاط الكاش بعد 405 غير موجود");
  assert.ok(bundle.includes("web.whatsapp.com/sw.js"), "لا يوجد تعليق يوثّق مصدر الإصدار");
});

test("الباندل يطلب الكود بعد إشارة الـqr ومرة واحدة", () => {
  assert.ok(bundle.includes("PAIRING_QR_TRIGGER_MS"), "مهلة إشارة الـqr غير مضبوطة");
  assert.ok(bundle.includes('_pairingTiming(sessKey, "handshake-signal"'), "لا يوجد قياس لإشارة الـqr");
  assert.ok(bundle.includes("__pairingCodeRequested"), "حارس الكود الواحد لكل سوكت غير موجود");
  assert.ok(bundle.includes("_requestPairingCodeSafe(sock, cleanPhone, 1, 0)"), "محاولة واحدة مطلوبة");
  assert.ok(!bundle.includes("_requestPairingCodeSafe(sock, cleanPhone, 8, 3000)"), "بقاء سلّم 8 محاولات × 3 ثوانٍ");
  assert.ok(!bundle.includes("_requestPairingCodeSafe(tmpSock, cleanPhone, 8, 3000)"), "بقاء سلّم إعادة المحاولة في مسار /cod");
});

test("أرضية الجاهزية الافتراضية صفر (الانتظار الحقيقي هو إشارة الـqr)", () => {
  assert.match(bundle, /PAIRING_READY_FLOOR_MS\);\s*\n\s*return Number\.isFinite\(raw\) && raw >= 0 \? raw : 0;/);
});
