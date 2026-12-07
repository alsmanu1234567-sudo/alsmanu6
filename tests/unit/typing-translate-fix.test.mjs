// اختبارات v8.63.0: مؤشر الكتابة (صادر/وارد) + الترجمة للغة الهدف فقط + توحيد المعرّف
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "typing-"));
process.env.BOT_DATA_DIR = dir;
process.env.BOT_BASE_DIR = dir;

const ROOT = new URL("../../", import.meta.url).pathname;
const Typing = await import("../../dist/lib/typing.mjs");
const Options = await import("../../dist/lib/chat-options.mjs");
const DmSend = await import("../../dist/lib/dm-send.mjs");
const UI = readFileSync(ROOT + "public/group-chat-web.js", "utf8");
const WEBAPP = readFileSync(ROOT + "dist/webapp.mjs", "utf8");
const INDEX = readFileSync(ROOT + "dist/index.mjs", "utf8");

test("إرسال «يكتب الآن» إلى واتساب ثم paused", async () => {
  Typing._resetTypingForTest();
  const sent = [];
  const sock = { sendPresenceUpdate: async (state, jid) => { sent.push([state, jid]); return true; } };
  const on = await Typing.sendTyping({ uid: "u1", jid: "1@g.us", sock });
  assert.equal(on.ok, true);
  assert.equal(on.state, "composing");
  const off = await Typing.sendTyping({ uid: "u1", jid: "1@g.us", sock, state: "paused" });
  assert.equal(off.state, "paused");
  assert.deepEqual(sent, [["composing", "1@g.us"], ["paused", "1@g.us"]]);
});

test("الإرسال المُكرر خلال 2.5 ثانية لا يُغرق واتساب", async () => {
  Typing._resetTypingForTest();
  let calls = 0;
  const sock = { sendPresenceUpdate: async () => { calls += 1; return true; } };
  await Typing.sendTyping({ uid: "u2", jid: "1@g.us", sock });
  await Typing.sendTyping({ uid: "u2", jid: "1@g.us", sock });
  await Typing.sendTyping({ uid: "u2", jid: "1@g.us", sock });
  assert.equal(calls, 1);
});

test("حالة مفقودة أو سوكت غير متاح لا ترمي", async () => {
  const bad = await Typing.sendTyping({ uid: "u3", jid: "", sock: null });
  assert.equal(bad.ok, false);
  const noSock = await Typing.sendTyping({ uid: "u3", jid: "2@s.whatsapp.net", sock: null });
  assert.equal(noSock.ok, false);
});

test("استقبال «فلان يكتب» ثم زواله بـ paused", () => {
  Typing._resetTypingForTest();
  Typing.notePresence({ uid: "u4", jid: "9@g.us", participant: "2@s.whatsapp.net", name: "محمد", state: "composing" });
  const list = Typing.typingIn("u4", "9@g.us");
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "محمد");
  Typing.notePresence({ uid: "u4", jid: "9@g.us", participant: "2@s.whatsapp.net", state: "paused" });
  assert.deepEqual(Typing.typingIn("u4", "9@g.us"), []);
});

test("المؤشر الوارد ينتهي تلقائياً بعد المهلة", () => {
  Typing._resetTypingForTest();
  Typing.notePresence({ uid: "u5", jid: "9@g.us", participant: "3@s.whatsapp.net", state: "composing" });
  const later = Date.now() + Typing.TYPING_DEFAULTS.ttlMs + 1000;
  assert.deepEqual(Typing.typingIn("u5", "9@g.us", later), []);
});

test("الواجهة ترسل typing أثناء الكتابة وتعرض الوارد في الترويسة", () => {
  assert.match(UI, /notifyTyping\(String\(node\.value \|\| ''\)\.trim\(\)\.length > 0\)/);
  assert.match(UI, /\/api\/wa\/chat\/typing/);
  assert.match(UI, /state: 'paused'/);
  assert.match(UI, /function setIncomingTyping/);
  assert.match(UI, /يكتب الآن/);
  assert.match(UI, /data\.type === 'typing'\) setIncomingTyping/);
  assert.match(UI, /item\.type === 'typing'\) setIncomingTyping/);
});

test("المسارات والمستمع الخارجي موجودان", () => {
  assert.match(WEBAPP, /app\.post\("\/api\/wa\/chat\/typing"/);
  assert.match(WEBAPP, /app\.get\("\/api\/wa\/chat\/typing"/);
  assert.match(INDEX, /on\("presence\.update"/);
  assert.match(WEBAPP, /kind: "typing"/);
});

test("الترجمة الصادرة تخرج بالترجمة فقط بلا نص أصلي", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const q = decodeURIComponent((String(url).match(/[?&]q=([^&]*)/) || [])[1] || "");
    if (String(url).includes("translate.googleapis.com")) return { ok: true, json: async () => [[["HELLO " + q, q]]] };
    throw new Error("no net");
  };
  try {
    Options.patchOptions("u6", "5@s.whatsapp.net", { outgoing: { enabled: true, langs: ["en"] } });
    const out = await DmSend.localizeOutgoing("u6", "5@s.whatsapp.net", "السلام عليكم");
    assert.equal(out.text, "HELLO السلام عليكم");
    assert.doesNotMatch(out.text, /^السلام عليكم/);
    assert.equal(out.original, "السلام عليكم");
    assert.equal(out.translated, true);
  } finally { globalThis.fetch = realFetch; }
});

test("الواجهة لا تعرض نصاً أصلياً فوق الترجمة", () => {
  assert.doesNotMatch(UI, /data-origbtn/);
  // عند وجود ترجمة لا يُعاد نص m.text الأصلي
  // [TRANSLATE v8.64.0] الفرع الآن مبني على hasTranslation وليس m.translated مباشرة
  assert.match(UI, /const text = hasTranslation/);
});

test("إعدادات الترجمة تُقرأ بالمُعرّف الموحّد (__UID_CANON__)", async () => {
  globalThis.__UID_CANON__ = (u) => (String(u) === "bot-internal" ? "owner-77" : String(u));
  try {
    Options.patchOptions("owner-77", "7@s.whatsapp.net", { incoming: { enabled: true, lang: "en" } });
    assert.equal(Options.incomingLanguage("bot-internal", "7@s.whatsapp.net"), "en");
    assert.equal(Options.incomingLanguage("owner-77", "7@s.whatsapp.net"), "en");
  } finally { delete globalThis.__UID_CANON__; }
});

test("الباندل يحفظ ويقرأ الإعدادات بالمفتاح نفسه", () => {
  const opt = readFileSync(ROOT + "dist/lib/chat-options.mjs", "utf8");
  assert.match(opt, /globalThis\.__UID_CANON__/);
  assert.match(opt, /const key = \(uid\) => canonKey\(uid\)/);
});
