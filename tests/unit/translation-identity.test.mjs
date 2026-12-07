// اختبارات v8.64.0: وصول الرسائل الواردة + الترجمة مع اختلاف مُعرّف الباندل والويب آب
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "ident-"));
process.env.BOT_DATA_DIR = dir;
process.env.BOT_BASE_DIR = dir;

const ROOT = new URL("../../", import.meta.url).pathname;
const WEB_OWNER = "7428421245";
const BOT_UID = "98765";
const JID = "249900000002@s.whatsapp.net";

globalThis.__OWNER_UID__ = WEB_OWNER;
globalThis.__UID_CANON__ = () => WEB_OWNER;

const CL = await import("../../dist/lib/chat-log.mjs");
globalThis.__CHATLOG__ = CL;
const Options = await import("../../dist/lib/chat-options.mjs");
const Interact = await import("../../dist/lib/chat-interact.mjs");

test("القراءة موحّدة: الباندل يكتب والويب آب يقرأ", () => {
  CL.recordMessage(BOT_UID, JID, {
    key: { id: "u-1", remoteJid: JID, fromMe: false },
    message: { conversation: "رسالة من شخص" },
    pushName: "سارة",
  });
  const list = CL.listMessages(WEB_OWNER, JID, 10);
  assert.equal(list.length, 1);
  assert.equal(list[0].text, "رسالة من شخص");
  assert.equal(CL.getMessage(WEB_OWNER, JID, "u-1")?.text, "رسالة من شخص");
  assert.equal(CL.groupInfo(WEB_OWNER, JID).count, 1);
  assert.equal(CL.chatExists(WEB_OWNER, JID), true);
  assert.equal(CL.chatExists(BOT_UID, JID), true);
});

test("إعدادات الترجمة تُقرأ من كلا المُعرّفين", () => {
  Options.patchOptions(WEB_OWNER, JID, { incoming: { enabled: true, lang: "en" } });
  assert.equal(Options.incomingLanguage(BOT_UID, JID), "en");
  assert.equal(Options.incomingLanguage(WEB_OWNER, JID), "en");
});

test("الرسالة الواردة تُترجم فعلياً بمزوّد مزيّف وتُحفظ", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const q = decodeURIComponent((String(url).match(/[?&]q=([^&]*)/) || [])[1] || "");
    if (String(url).includes("translate.googleapis.com")) return { ok: true, json: async () => [[["HELLO " + q, q]]] };
    throw new Error("no net");
  };
  try {
    const msg = { key: { id: "u-2", remoteJid: JID, fromMe: false }, message: { conversation: "السلام عليكم" } };
    CL.recordMessage(BOT_UID, JID, msg);
    const ok = await Interact.translateIncoming(BOT_UID, JID, msg);
    assert.equal(ok, true);
    const entry = CL.getMessage(WEB_OWNER, JID, "u-2");
    assert.match(entry.text, /^HELLO /);
    assert.equal(entry.translated.lang, "en");
    assert.equal(entry.translated.source, "السلام عليكم");
  } finally { globalThis.fetch = realFetch; }
});

test("الترجمة معطّلة ⇒ لا ترجمة ولا اختفاء للنص", async () => {
  Options.patchOptions(WEB_OWNER, JID, { incoming: { enabled: false, lang: "en" } });
  const msg = { key: { id: "u-3", remoteJid: JID, fromMe: false }, message: { conversation: "كيف حالك" } };
  CL.recordMessage(BOT_UID, JID, msg);
  assert.equal(await Interact.translateIncoming(BOT_UID, JID, msg), false);
  assert.equal(CL.getMessage(WEB_OWNER, JID, "u-3").text, "كيف حالك");
});

test("الواجهة: لا فقاعة فارغة عند تفعيل الترجمة", () => {
  const UI = readFileSync(ROOT + "public/group-chat-web.js", "utf8");
  assert.match(UI, /const translatedText = String\(m\.translated\?\.text \|\| ''\)\.trim\(\)/);
  assert.match(UI, /const hasTranslation = Boolean/);
  // لا يوجد فرع يعيد نصاً فارغاً بلا بديل
  assert.doesNotMatch(UI, /const text = m\.translated\s*\n\s*\? ''\s*\n/);
  assert.match(UI, /esc\(translatedText \|\| m\.text \|\| ''\)/);
});

test("مسارات التشخيص والترجمة موجودة", () => {
  const WEBAPP = readFileSync(ROOT + "dist/webapp.mjs", "utf8");
  assert.match(WEBAPP, /app\.get\("\/api\/wa\/chat\/diag"/);
  assert.match(WEBAPP, /chatExists: exists/);
  assert.match(WEBAPP, /incomingLanguage: ChatOptions\.incomingLanguage\(uid, jid\)/);
});

test("الباندل يثبّت المالك من webapp-auth", () => {
  const INDEX = readFileSync(ROOT + "dist/index.mjs", "utf8");
  assert.match(INDEX, /import\("\.\/webapp-auth\.mjs"\)\.then/);
  assert.match(INDEX, /globalThis\.__OWNER_UID__ = owner/);
});

test("كل دوال قراءة السجل تستخدم المُعرّف الموحّد", () => {
  const LOG = readFileSync(ROOT + "dist/lib/chat-log.mjs", "utf8");
  for (const fn of ["listMessages", "groupInfo", "sockFor", "listChats", "getMessage"]) {
    assert.ok(LOG.includes("export function " + fn), fn + " مفقودة");
  }
  const reads = LOG.match(/bucket\(canonUid\(uid\)\)/g) || [];
  assert.ok(reads.length >= 5, "عدد القراءات الموحّدة " + reads.length);
});
