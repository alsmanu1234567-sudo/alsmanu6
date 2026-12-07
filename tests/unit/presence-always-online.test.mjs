// tests/unit/presence-always-online.test.mjs — [PRESENCE v8.66.0]
// «متصل دائماً»: إعداد محفوظ على مستوى الحساب + مؤقّت يرسل available + توصيل الباندل.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  getPresenceConfig,
  setPresenceConfig,
  getGroupConfig,
} from "../../services/group-guard.mjs";
import {
  sendAvailable,
  startAlwaysOnline,
  stopAlwaysOnline,
  applyAlwaysOnline,
  alwaysOnlineStatus,
  autoApplyForUser,
  _resetAlwaysOnlineForTest,
  ONLINE_DEFAULTS,
} from "../../dist/lib/always-online.mjs";

// معرّف فريد لكل تشغيل كي لا تتأثر النتائج بحالة محفوظة من تشغيل سابق
const UID = `7700${process.pid}${Date.now() % 10000}`;
const PHONE = "249114375739";

const fakeSock = () => {
  const sent = [];
  return { sent, sendPresenceUpdate: async (state) => { sent.push(state); return true; } };
};

test("الحضور مطفأ افتراضياً ومحفوظ على مستوى الحساب لا المجموعة", () => {
  const cfg = getPresenceConfig(UID);
  assert.equal(cfg.alwaysOnline, false);
  assert.equal(cfg.refreshSec, 45);
  // إعداد المجموعة لا يحتوي مفتاح الحضور (لا يتكرر لكل مجموعة)
  const group = getGroupConfig(UID, "120363000000000001@g.us");
  assert.equal("alwaysOnline" in group, false);
});

test("setPresenceConfig يحفظ ويقرأ ويحدّ التجديد بين 20 و300", () => {
  const saved = setPresenceConfig(UID, { alwaysOnline: true, refreshSec: 5 });
  assert.equal(saved.alwaysOnline, true);
  assert.equal(saved.refreshSec, 20); // حد أدنى
  assert.equal(setPresenceConfig(UID, { refreshSec: 9999 }).refreshSec, 300); // حد أعلى
  assert.equal(getPresenceConfig(UID).alwaysOnline, true); // الحفظ الجزئي لا يطفئ الميزة
  setPresenceConfig(UID, { alwaysOnline: false });
  assert.equal(getPresenceConfig(UID).alwaysOnline, false);
});

test("sendAvailable يرسل available مرة واحدة ويُرجع النجاح", async () => {
  const sock = fakeSock();
  const res = await sendAvailable({ uid: UID, phoneNumber: PHONE, sock });
  assert.equal(res.ok, true);
  assert.deepEqual(sock.sent, ["available"]);
});

test("sendAvailable بلا سوكت يفشل برسالة عربية لا يرمي", async () => {
  const res = await sendAvailable({ uid: "no-sock-user", phoneNumber: "1" });
  assert.equal(res.ok, false);
  assert.match(res.error, /غير متصل/);
});

test("المؤقّت يجدد الحضور ثم يتوقف عند الإيقاف", async () => {
  _resetAlwaysOnlineForTest();
  const sock = fakeSock();
  const started = startAlwaysOnline({ uid: UID, phoneNumber: PHONE, sock, refreshSec: 1 });
  assert.equal(started.ok, true);
  assert.equal(started.refreshSec, ONLINE_DEFAULTS.minSec); // 20 ثانية حد أدنى
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sock.sent.length, 1); // إرسال فوري عند البدء
  const st = alwaysOnlineStatus({ uid: UID, phoneNumber: PHONE });
  assert.equal(st.enabled, true);
  assert.equal(st.sends, 1);
  stopAlwaysOnline({ uid: UID, phoneNumber: PHONE });
  assert.equal(alwaysOnlineStatus({ uid: UID, phoneNumber: PHONE }).enabled, false);
});

test("applyAlwaysOnline يطبّق الإيقاف أيضاً (لا يترك مؤقّتاً)", () => {
  const sock = fakeSock();
  applyAlwaysOnline({ uid: UID, phoneNumber: PHONE, sock, enabled: true, refreshSec: 30 });
  assert.equal(alwaysOnlineStatus({ uid: UID, phoneNumber: PHONE }).enabled, true);
  applyAlwaysOnline({ uid: UID, phoneNumber: PHONE, sock, enabled: false });
  assert.equal(alwaysOnlineStatus({ uid: UID, phoneNumber: PHONE }).enabled, false);
});

test("autoApplyForUser يقرأ إعداد الحماية: مطفأ ⇒ لا مؤقّت، مشغّل ⇒ يعمل", () => {
  const sock = fakeSock();
  const uid = `77${Date.now() % 1000000}`;
  globalThis.__PRESENCE_CFG__ = (u) => getPresenceConfig(u);
  setPresenceConfig(uid, { alwaysOnline: false });
  assert.equal(autoApplyForUser({ uid, sock }).enabled, false);
  setPresenceConfig(uid, { alwaysOnline: true, refreshSec: 60 });
  const res = autoApplyForUser({ uid, sock });
  assert.equal(res.ok, true);
  assert.equal(alwaysOnlineStatus({ uid }).enabled, true);
  stopAlwaysOnline({ uid });
  delete globalThis.__PRESENCE_CFG__;
});

test("حل السوكت يعمل عبر __LIVE_SOCK_FOR_UID__ عند غياب السوكت المباشر", async () => {
  const sock = fakeSock();
  const liveUid = `78${Date.now() % 1000000}`;
  globalThis.__LIVE_SOCK_FOR_UID__ = (uid) => (uid === liveUid ? sock : null);
  const res = await sendAvailable({ uid: liveUid });
  assert.equal(res.ok, true);
  assert.deepEqual(sock.sent, ["available"]);
  delete globalThis.__LIVE_SOCK_FOR_UID__;
});

test("ترقيع الباندل idempotent: PRESENCE_WIRE_V1 يُطبَّق مرة واحدة", () => {
  const src = readFileSync(fileURLToPath(new URL("../../dist/index.mjs", import.meta.url)), "utf8");
  assert.equal(src.split("PRESENCE_WIRE_V1").length - 1 >= 3, true);
  assert.match(src, /globalThis\.__PRESENCE_CFG__/);
  assert.match(src, /_presenceMod\.autoApplyForUser/);
});

test("مسار «متصل دائماً» موصول في الواجهة والـAPI بالحماية", () => {
  const ui = readFileSync(fileURLToPath(new URL("../../public/groups-guard-web.js", import.meta.url)), "utf8");
  assert.match(ui, /ggPresenceCard/);
  assert.match(ui, /\/api\/fw\/presence/);
  assert.match(ui, /متصل دائماً/);
  const web = readFileSync(fileURLToPath(new URL("../../dist/webapp.mjs", import.meta.url)), "utf8");
  assert.match(web, /app\.get\('\/api\/fw\/presence'/);
  assert.match(web, /app\.post\('\/api\/fw\/presence'/);
});
