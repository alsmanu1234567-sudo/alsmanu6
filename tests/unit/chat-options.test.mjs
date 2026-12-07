// اختبارات v8.60.0: إعدادات الترجمة لكل محادثة + السبام + مسارات الويب آب
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opts-"));
process.env.BOT_DATA_DIR = dir;
process.env.BOT_BASE_DIR = dir;

const ChatOptions = await import("../../dist/lib/chat-options.mjs");
const Translate = await import("../../dist/lib/translate.mjs");

const UID = "user-1";
const DM = "249123456789@s.whatsapp.net";
const GROUP = "120363000000000000@g.us";
const LID = "99887766554433@lid";

test("اللغة الافتراضية غير مفعّلة ولا لغة محددة", () => {
  const o = ChatOptions.getOptions(UID, DM);
  assert.equal(o.incoming.enabled, false);
  assert.equal(o.incoming.lang, null);
  assert.deepEqual(o.outgoing.langs, []);
});

test("ترجمة الواردة: تفعيل بلغة صحيحة يُحفظ ويُقرأ", () => {
  const o = ChatOptions.patchOptions(UID, DM, { incoming: { enabled: true, lang: "en" } });
  assert.equal(o.incoming.enabled, true);
  assert.equal(o.incoming.lang, "en");
  assert.equal(ChatOptions.incomingLanguage(UID, DM), "en");
});

test("لغة غير مدعومة تُرفض برسالة عربية", () => {
  assert.throws(() => ChatOptions.patchOptions(UID, DM, { incoming: { enabled: true, lang: "xx" } }), /لغة ترجمة صحيحة/);
});

test("ترجمة الصادرة: عدة لغات حتى أربع", () => {
  const o = ChatOptions.patchOptions(UID, GROUP, { outgoing: { enabled: true, langs: ["en", "fr", "tr"] } });
  assert.deepEqual(o.outgoing.langs, ["en", "fr", "tr"]);
  const many = ChatOptions.patchOptions(UID, GROUP, { outgoing: { enabled: true, langs: ["en", "fr", "tr", "de", "es", "ru"] } });
  assert.equal(many.outgoing.langs.length, 4);
  assert.deepEqual(ChatOptions.outgoingLanguages(UID, GROUP), many.outgoing.langs);
});

test("تفعيل الصادرة بلا لغة يُرفض", () => {
  assert.throws(() => ChatOptions.patchOptions(UID, GROUP, { outgoing: { enabled: true, langs: [] } }), /لغة واحدة على الأقل/);
});

test("التعطيل يُبقي اللغة لكنه يوقف الترجمة", () => {
  ChatOptions.patchOptions(UID, LID, { incoming: { enabled: true, lang: "ar" } });
  const off = ChatOptions.patchOptions(UID, LID, { incoming: { enabled: false, lang: "ar" } });
  assert.equal(off.incoming.lang, "ar");
  assert.equal(ChatOptions.incomingLanguage(UID, LID), null);
});

test("الإعدادات لكل محادثة منفصلة ولا تتسرّب", () => {
  ChatOptions.patchOptions(UID, DM, { incoming: { enabled: true, lang: "en" } });
  assert.equal(ChatOptions.incomingLanguage(UID, GROUP), null);
});

test("معرّف محادثة فارغ يُرفض", () => {
  assert.throws(() => ChatOptions.patchOptions(UID, "", { incoming: { enabled: true, lang: "en" } }), /معرّف المحادثة/);
});

test("guessLanguage يميّز العربية عن اللاتينية", () => {
  assert.equal(Translate.guessLanguage("السلام عليكم"), "ar");
  assert.equal(Translate.guessLanguage("hello there"), "latin");
  assert.equal(Translate.guessLanguage("123 😀"), "und");
});

test("قائمة اللغات تحتوي 20 لغة وفيها en/ar", () => {
  assert.equal(Translate.LANGUAGES.length, 20);
  const codes = Translate.LANGUAGES.map((l) => l.code);
  assert.ok(codes.includes("en") && codes.includes("ar"));
  assert.equal(Translate.isLanguage("EN"), true);
  assert.equal(Translate.isLanguage("zz"), false);
});

test("sendSpam يرسل بالعدد المطلوب فقط ويحترم الحد الأعلى", async () => {
  const DmSend = await import("../../dist/lib/dm-send.mjs");
  const sent = [];
  const sock = { sendMessage: async (jid, payload) => { sent.push(payload.text); return { key: { id: "x" + sent.length } }; } };
  const out = await DmSend.sendSpam({ uid: UID, jid: GROUP, text: "تجربة", count: 3, delayMs: 250, sock });
  assert.equal(out.sent, 3);
  assert.equal(out.requested, 3);
  assert.equal(sent.length, 3);
  assert.deepEqual(new Set(sent), new Set(["تجربة"]));
  const capped = await DmSend.sendSpam({ uid: UID, jid: GROUP, text: "س", count: 999, delayMs: 250, sock });
  assert.equal(capped.requested, 50);
});

test("sendSpam يرفض نصاً فارغاً وسوكت مفقوداً", async () => {
  const DmSend = await import("../../dist/lib/dm-send.mjs");
  await assert.rejects(() => DmSend.sendSpam({ uid: UID, jid: GROUP, text: "  ", count: 2 }), /اكتب الرسالة/);
  await assert.rejects(() => DmSend.sendSpam({ uid: UID, jid: GROUP, text: "س", count: 2, sock: null }), /غير متصل|سوكت/);
});

test("localizeOutgoing بلا لغات يُبقي النص كما هو", async () => {
  const DmSend = await import("../../dist/lib/dm-send.mjs");
  const out = await DmSend.localizeOutgoing(UID, "120363111111111111@g.us", "نص عادي");
  assert.equal(out.text, "نص عادي");
  assert.deepEqual(out.translations, []);
});

test("الحذف في المجموعة يُبقي الوسائط والنص", async () => {
  const CL = await import("../../dist/lib/chat-log.mjs");
  globalThis.__CHATLOG__ = CL;
  CL.recordMessage(UID, GROUP, {
    key: { id: "img-1", remoteJid: GROUP, fromMe: false, participant: "1@s.whatsapp.net" },
    message: { imageMessage: { mimetype: "image/jpeg", caption: "صورة العائلة" } },
    pushName: "أحمد",
  });
  CL.noteRevoked(UID, GROUP, "img-1", Date.now());
  const entry = CL.getMessage(UID, GROUP, "img-1");
  assert.equal(entry.revoked, true);
  assert.equal(entry.hasMedia, true);
  assert.equal(entry.text, "صورة العائلة");
});

test("setTranslated يحفظ الأصل ويضع الترجمة مكان النص", async () => {
  const CL = await import("../../dist/lib/chat-log.mjs");
  globalThis.__CHATLOG__ = CL;
  CL.recordMessage(UID, DM, {
    key: { id: "tr-1", remoteJid: DM, fromMe: false },
    message: { conversation: "hello world" },
  });
  const ok = CL.setTranslated(UID, DM, "tr-1", { text: "مرحبا بالعالم", lang: "ar", detected: "latin", source: "hello world" });
  assert.equal(ok, true);
  const entry = CL.getMessage(UID, DM, "tr-1");
  assert.equal(entry.text, "مرحبا بالعالم");
  assert.equal(entry.translated.text, "مرحبا بالعالم");
  assert.equal(entry.translated.source, "hello world");
  assert.equal(entry.originalText, "hello world");
});

test("setTranslated لا يعمل على رسالة محذوفة", async () => {
  const CL = await import("../../dist/lib/chat-log.mjs");
  globalThis.__CHATLOG__ = CL;
  CL.recordMessage(UID, DM, { key: { id: "tr-2", remoteJid: DM }, message: { conversation: "bye" } });
  CL.noteRevoked(UID, DM, "tr-2", Date.now());
  assert.equal(CL.setTranslated(UID, DM, "tr-2", { text: "وداعاً", lang: "ar" }), false);
  assert.equal(CL.getMessage(UID, DM, "tr-2").text, "bye");
});
