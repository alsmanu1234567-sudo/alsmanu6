// [CHAT-INTERACT v8.59.0] التفاعل بإيموجي + «حُذفت» + بروفايل المجموعة.
// يحرس الأعراض التي شكا منها المستخدم:
//   ① أي تفاعل كان يظهر كرسالة فارغة ⇒ يجب أن يُطبَّق على الرسالة الأصلية.
//   ② حذف صاحب الرسالة كان يُسجَّل فارغاً ⇒ يجب أن يبقى مكانها بكلمة «حُذفت».
//   ③ دائرة البروفايل بجانب الرسالة + بروفايل المجموعة فوق «الهيك».
//   ④ الرسائل تصل أسرع (تحديث فوري بدل انتظار 30 ثانية).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const ROOT = new URL("../../", import.meta.url);
const webapp = readFileSync(new URL("dist/webapp.mjs", ROOT), "utf8");
const groupUi = readFileSync(new URL("public/group-chat-web.js", ROOT), "utf8");
const chatsUi = readFileSync(new URL("public/chats-web.js", ROOT), "utf8");
const index = readFileSync(new URL("dist/index.mjs", ROOT), "utf8");

const load = (rel) => import(pathToFileURL(join(process.cwd(), rel)).href);
const ChatLog = await load("dist/lib/chat-log.mjs");
const Interact = await load("dist/lib/chat-interact.mjs");
const GroupProfile = await load("dist/lib/group-profile.mjs");
// نفس ما يفعله الباندل في dist/index.mjs سطر 68 — بدونه تعمل chat-interact
// على نسخة سجل مختلفة فلا ترى الرسائل (وهو خطأ اختبار لا خطأ إنتاج).
globalThis.__CHATLOG__ = ChatLog;

const UID = "u-interact";
const GROUP = "120363000000000001@g.us";
const DM = "249912345678@s.whatsapp.net";

function seed(jid = GROUP, id = "MSG1", text = "السلام عليكم") {
  ChatLog._resetChatLog();
  ChatLog.recordMessage(UID, jid, {
    key: { id, remoteJid: jid, fromMe: false, participant: "249900000001@s.whatsapp.net" },
    message: { conversation: text },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: "محمد",
  });
}

/* ───────────── ١) التفاعل: لا رسالة فارغة، بل تفاعل على الأصل ───────────── */
test("رسالة التفاعل لا تُنشئ فقاعة جديدة وتُطبَّق على الرسالة الأصلية", () => {
  seed();
  const consumed = Interact.applyIncomingMessage(UID, GROUP, {
    key: { id: "REACT1", remoteJid: GROUP, fromMe: false, participant: "249900000002@s.whatsapp.net" },
    message: { reactionMessage: { key: { id: "MSG1", remoteJid: GROUP, fromMe: false }, text: "❤️" } },
    pushName: "سارة",
  });
  assert.equal(consumed, true, "التفاعل يجب أن يُستهلَك فلا يُسجَّل كرسالة");
  const list = ChatLog.listMessages(UID, GROUP, 10);
  assert.equal(list.length, 1, "لا فقاعة فارغة إضافية");
  assert.equal(list[0].id, "MSG1");
  assert.equal(list[0].reactions.length, 1);
  assert.equal(list[0].reactions[0].emoji, "❤️");
  assert.equal(list[0].reactions[0].name, "سارة");
});

test("نفس الشخص لا يتراكم تفاعله، وإزالة التفاعل تعمل", () => {
  seed();
  const sender = "249900000002@s.whatsapp.net";
  for (const emoji of ["❤️", "👍", "😂"]) {
    Interact.applyIncomingMessage(UID, GROUP, {
      key: { id: "R-" + emoji, remoteJid: GROUP, participant: sender },
      message: { reactionMessage: { key: { id: "MSG1" }, text: emoji } },
    });
  }
  let entry = ChatLog.getMessage(UID, GROUP, "MSG1");
  assert.equal(entry.reactions.length, 1, "لكل شخص تفاعل واحد فقط");
  assert.equal(entry.reactions[0].emoji, "😂");

  Interact.applyIncomingMessage(UID, GROUP, {
    key: { id: "R-remove", remoteJid: GROUP, participant: sender },
    message: { reactionMessage: { key: { id: "MSG1" }, text: "" } },
  });
  entry = ChatLog.getMessage(UID, GROUP, "MSG1");
  assert.equal(entry.reactions.length, 0, "النص الفارغ = إزالة التفاعل");
});

test("حتى لو مرّ التفاعل عبر سجل الرسائل نفسه لا يصبح فقاعة", () => {
  seed();
  // نفس المسار القديم (recordMessage) كان يُنشئ فقاعة فارغة
  ChatLog.recordMessage(UID, GROUP, {
    key: { id: "REACT-VIA-LOG", remoteJid: GROUP, participant: "249900000003@s.whatsapp.net" },
    message: { reactionMessage: { key: { id: "MSG1" }, text: "🔥" } },
  });
  const list = ChatLog.listMessages(UID, GROUP, 10);
  assert.equal(list.length, 1);
  assert.equal(list[0].reactions[0].emoji, "🔥");
});

/* ───────────── ٢) الحذف: مكان الرسالة يبقى وكلمة «حُذفت» ───────────── */
test("حذف صاحب الرسالة يترك مكانها بعلامة «حُذفت» بلا نص", () => {
  seed(GROUP, "MSG2", "رسالة سأحذفها");
  const consumed = Interact.applyIncomingMessage(UID, GROUP, {
    key: { id: "REVOKE1", remoteJid: GROUP, participant: "249900000001@s.whatsapp.net" },
    message: { protocolMessage: { type: 0, key: { id: "MSG2", remoteJid: GROUP }, timestamp: Math.floor(Date.now() / 1000) } },
  });
  assert.equal(consumed, true);
  const list = ChatLog.listMessages(UID, GROUP, 10);
  assert.equal(list.length, 1, "الرسالة لم تُمسح من السجل");
  assert.equal(list[0].id, "MSG2");
  assert.equal(list[0].revoked, true);
  // [REVOKE v8.59.1] بطلب المالك: المحتوى يبقى كما هو + سطر «حُذفت» فقط
  assert.equal(list[0].text, "رسالة سأحذفها", "نص الرسالة يبقى في مكانه");
  assert.equal(list[0].name, "محمد", "صاحب الرسالة يبقى معروفاً");
});

test("حذف رسالة وسائط لا يمسح الصورة — تبقى مع علامة حُذفت", () => {
  ChatLog._resetChatLog();
  ChatLog.recordMessage(UID, GROUP, {
    key: { id: "IMG1", remoteJid: GROUP, fromMe: false, participant: "249900000001@s.whatsapp.net" },
    message: { imageMessage: { caption: "صورة", mimetype: "image/jpeg", fileLength: 2048, mediaKey: "k" } },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: "محمد",
  });
  Interact.applyIncomingMessage(UID, GROUP, {
    key: { id: "RV-IMG", remoteJid: GROUP },
    message: { protocolMessage: { type: 0, key: { id: "IMG1" }, timestamp: Math.floor(Date.now() / 1000) } },
  });
  const entry = ChatLog.getMessage(UID, GROUP, "IMG1");
  assert.equal(entry.revoked, true);
  assert.equal(entry.type, "image", "نوع الوسائط يبقى");
  assert.equal(entry.hasMedia, true, "الوسائط تبقى قابلة للعرض");
  assert.equal(entry.text, "صورة", "التعليق يبقى");
});

/* ───────────── ٢ب) التعديل: الجديد فوق والقديم تحته ───────────── */
test("تعديل رسالة يحفظ النص القديم ويضع الجديد مكانه", () => {
  seed(GROUP, "EDIT1", "النص القديم");
  const consumed = Interact.applyIncomingMessage(UID, GROUP, {
    key: { id: "EDIT-EVT", remoteJid: GROUP, participant: "249900000001@s.whatsapp.net" },
    message: {
      editedMessage: {
        message: { protocolMessage: { key: { id: "EDIT1" }, type: 14, editedMessage: { conversation: "النص الجديد" } } },
        conversation: "النص الجديد",
      },
    },
  });
  assert.equal(consumed, true, "التعديل لا يُنشئ رسالة جديدة");
  const list = ChatLog.listMessages(UID, GROUP, 10);
  assert.equal(list.length, 1, "لا فقاعة ثانية للتعديل");
  assert.equal(list[0].text, "النص الجديد");
  assert.equal(list[0].originalText, "النص القديم", "النص القديم محفوظ للعرض تحته");
  assert.equal(list[0].edited, true);
});

test("تعديل مرتين لا يضيّع الأصل، والتعديل المحلي يعمل أيضاً", () => {
  seed(GROUP, "EDIT2", "الأول");
  Interact.applyIncomingMessage(UID, GROUP, {
    key: { id: "E1", remoteJid: GROUP },
    message: { editedMessage: { message: { conversation: "الثاني" }, protocolMessage: { key: { id: "EDIT2" } } } },
  });
  Interact.applyIncomingMessage(UID, GROUP, {
    key: { id: "E2", remoteJid: GROUP },
    message: { editedMessage: { message: { conversation: "الثالث" }, protocolMessage: { key: { id: "EDIT2" } } } },
  });
  const entry = ChatLog.getMessage(UID, GROUP, "EDIT2");
  assert.equal(entry.text, "الثالث");
  assert.equal(entry.originalText, "الأول", "الأصل يبقى أول نص لا آخر نص");
  assert.equal(ChatLog.setEdited(UID, GROUP, "EDIT2", "الرابع"), true);
  assert.equal(ChatLog.getMessage(UID, GROUP, "EDIT2").text, "الرابع");
});

test("الواجهة تعرض الجديد فوق والقديم تحته + زر تعديل لرسائلي", () => {
  assert.match(groupUi, /class="hck-orig"/);
  assert.match(groupUi, /قبل التعديل/);
  assert.match(groupUi, /data-editbtn=/);
  assert.match(groupUi, /api\('\/api\/wa\/chat\/edit'/);
  assert.match(webapp, /"\/api\/wa\/chat\/edit"/);
  assert.match(webapp, /DmSend\.editMessage/);
});

test("تحديث حذف يصل عبر messages.update أيضاً (update.message)", () => {
  seed(DM, "DM1", "نص فردي");
  const ok = Interact.applyIncomingUpdate(UID, DM, {
    key: { id: "DM1", remoteJid: DM },
    update: { message: { protocolMessage: { type: "REVOKE", key: { id: "DM1" } } } },
  });
  assert.equal(ok, true);
  assert.equal(ChatLog.getMessage(UID, DM, "DM1").revoked, true);
});

test("isInteractionOnly يميّز التفاعل والحذف عن الرسائل العادية", () => {
  assert.equal(Interact.isInteractionOnly({ reactionMessage: { key: { id: "x" }, text: "❤️" } }), true);
  assert.equal(Interact.isInteractionOnly({ protocolMessage: { type: 0, key: { id: "x" } } }), true);
  assert.equal(Interact.isInteractionOnly({ conversation: "عادي" }), false);
  assert.equal(Interact.isInteractionOnly({ ephemeralMessage: { message: { reactionMessage: { key: { id: "y" }, text: "👍" } } } }), true);
});

/* ───────────── ٣) الباندل: الترقيع موصول فعلاً ───────────── */
test("الباندل يطبّق التفاعل والحذف (bootstrap/chats-wire)", async () => {
  const { patchIndexChats } = await import("../../bootstrap/chats-wire.mjs");
  const sample = [
    'import * as _chatLogMod from "./lib/chat-log.mjs";',
    'import * as _receiptsMod from "./lib/receipts.mjs"; // RECEIPTS_WIRE_V1',
    'function wire() {',
    '  try {',
    '      on("messages.update", (updates = []) => {',
    '        for (const u of updates || []) {',
    '          const id = u?.key?.id, jid = u?.key?.remoteJid, st = u?.update?.status;',
    '          if (!id || !jid || typeof st !== "number") continue;',
    '          try { _chatLogMod.setAck(String(userId), jid, id, st); } catch {}',
    '        }',
    '      });',
    '    try { _receiptsMod.attachReceipts(sock, String(userId)); } catch { }',
    '  } catch {}',
    '  on("messages.upsert", ({ messages }) => {',
    '    for (const m of messages) {',
    '          try { _chatLogMod.recordMessage(userId, jid, m, { sock, groupName: _voGroupSubject(userId, jid) }); } catch { }',
    '    }',
    '  });',
    '}',
  ].join("\n");
  const first = patchIndexChats(sample);
  assert.equal(first.changed, true);
  assert.match(first.source, /CHAT_INTERACT_V1/);
  assert.match(first.source, /_chatInteractMod\.applyIncomingUpdate/);
  assert.match(first.source, /_chatInteractMod\.applyIncomingMessage/);
  assert.match(first.source, /import \* as _chatInteractMod from "\.\/lib\/chat-interact\.mjs"/);
  const second = patchIndexChats(first.source);
  assert.equal(second.changed, false, "الترقيع idempotent");

  assert.match(index, /CHAT_INTERACT_V1/, "الباندل الحالي يحمل الترقيع");
  assert.match(index, /_chatInteractMod\.applyIncomingUpdate/);
  assert.match(index, /_chatInteractMod\.applyIncomingMessage/);
});

/* ───────────── ٤) الخادم: مسارات التفاعل وبروفايل المجموعة ───────────── */
test("مسارات التفاعل وبروفايل المجموعة موجودة", () => {
  for (const route of [
    '"/api/wa/chat/react"',
    '"/api/wa/chat/group/profile"',
    '"/api/wa/chat/group/pic"',
    '"/api/wa/chat/group/action"',
  ]) assert.ok(webapp.includes(route), "مسار ناقص: " + route);
  assert.match(webapp, /sock\.sendMessage\(jid, \{ react: \{ text: emoji, key \} \}\)/);
  assert.match(webapp, /DmSend\.sendReaction/);
  assert.match(webapp, /GroupProfile\.groupProfile/);
  assert.match(webapp, /GroupProfile\.groupAction/);
});

test("الحذف والتفاعل يصلان فوراً عبر البث (نوع update)", () => {
  assert.match(webapp, /payload\.entry\?\.updated \? "update" : "message"/);
  assert.match(webapp, /if \(event\.kind === "update"\) return \{ type: "update"/);
  assert.match(groupUi, /data\.type === 'update'\) onIncoming/);
  assert.match(groupUi, /item\.type === 'update'\) onIncoming/);
});

/* ───────────── ٥) بروفايل المجموعة: الوحدة ───────────── */
test("groupAction يرفض الإجراء المجهول ويشرح غياب الاتصال", async () => {
  await assert.rejects(() => GroupProfile.groupAction({ uid: UID, jid: GROUP, action: "nuke", sock: { sendMessage() { } } }), /غير معروف/);
  await assert.rejects(() => GroupProfile.groupAction({ uid: UID, jid: GROUP, action: "settings", sock: null }), /غير متصل/);
  await assert.rejects(() => GroupProfile.groupAction({ uid: UID, jid: DM, action: "settings", sock: {} }), /معرّف المجموعة/);
});

test("groupAction يطبّق خيارات واتساب الحقيقية على السوكت", async () => {
  const calls = [];
  const sock = {
    groupSettingUpdate: async (jid, value) => { calls.push({ jid, value }); },
    updateSubject: async (jid, subject) => { calls.push({ jid, subject }); },
  };
  const out = await GroupProfile.groupAction({
    uid: UID, jid: GROUP, action: "settings", sock,
    payload: { announcement: true, locked: true, approvalMode: true },
  });
  assert.equal(out.ok, true);
  assert.deepEqual(calls.map((c) => c.value), ["announcement", "locked", "admin_add"]);
  await GroupProfile.groupAction({ uid: UID, jid: GROUP, action: "subject", sock, payload: { subject: "اسم جديد" } });
  assert.equal(calls.at(-1).subject, "اسم جديد");
});

/* ───────────── ٦) الواجهة ───────────── */
test("الواجهة: نافذة إيموجيات أولها القلب + زر تفاعل لكل رسالة", () => {
  assert.match(groupUi, /const REACTIONS = \['❤️'/);
  assert.match(groupUi, /القلب — الأكثر استخداماً/);
  assert.match(groupUi, /data-reactbtn=/);
  assert.match(groupUi, /openReactionSheet/);
  assert.match(groupUi, /api\('\/api\/wa\/chat\/react'/);
});

test("الواجهة: كلمة «حُذفت» تبقى داخل رسالة صاحبها بلا محو المحتوى", () => {
  assert.match(groupUi, /revoked: Boolean\(message\.revoked \?\? current\.revoked\)/);
  assert.match(groupUi, /حُذفت هذه الرسالة/);
  assert.match(groupUi, /hck-msg\.revoked/);
  // النص والوسائط تُرسم للرسالة المحذوفة (لا يبقى سطر الحذف وحده)
  assert.match(groupUi, /\$\{text\}\$\{translated\}\$\{fallbackText\}\$\{deletedLine\}\$\{mediaBlock\(m\)\}/);
});

test("الواجهة: دائرة بروفايل بجانب الرسالة تفتح بطاقة العضو", () => {
  assert.match(groupUi, /class="hck-pf"/);
  assert.match(groupUi, /data-pf="\$\{esc\(m\.id\)\}"/);
  assert.match(groupUi, /node\.querySelectorAll\('\[data-pf\]'\)/);
});

test("الواجهة: بروفايل المجموعة فوق «الهيك» يفتح الخيارات", () => {
  assert.match(groupUi, /openGroupProfile/);
  assert.match(groupUi, /api\/wa\/chat\/group\/profile/);
  assert.match(groupUi, /paintAvatar/);
  assert.match(groupUi, /api\/wa\/chat\/group\/pic\?jid=/);
  assert.match(groupUi, /toggleRow\('announcement'/);
  assert.match(groupUi, /toggleRow\('guard\.reactionGuard'/);
  assert.match(groupUi, /data-act="leave"/);
});

test("الواجهة: الوصول أسرع — تحديث فوري ومراقب أسرع", () => {
  assert.match(groupUi, /pokeChatsList/);
  assert.match(groupUi, /if \(open && idle < 7000\) return;/);
  assert.match(chatsUi, /startAutoRefresh/);
  assert.match(chatsUi, /}, 12000\);/);
});

/* ───────────── ٧) قسم الشات: @lid + الإضافة برقم ───────────── */
test("قسم الشات يقبل معرّفات @lid (المرسلون الذين لا يظهرون)", async () => {
  const Contacts = await load("dist/lib/contacts.mjs");
  assert.equal(Contacts.isLidJid("123456789012345@lid"), true);
  assert.equal(Contacts.isLidJid("249912345678@s.whatsapp.net"), false);
  assert.equal(Contacts.isChatJid("123456789012345@lid"), true, "@lid محادثة فردية صالحة");
  assert.equal(Contacts.displayNumber("123456789012345@lid"), "123456789012345");
  // القائمة كانت تستبعد @lid نهائياً
  assert.match(webapp, /@lid\$\/i\.test\(jid\)\) continue/);
  assert.match(webapp, /Contacts\.displayNumber\(jid\)/);
  assert.match(groupUi, /@lid\$\/i\.test\(rawJid\)/);
});

test("الإضافة برقم تتحقق من واتساب وتُطبّع الرقم", () => {
  const block = webapp.slice(webapp.indexOf('app.post("/api/wa/chats/add"'), webapp.indexOf('app.post("/api/wa/chats/name"'));
  assert.match(block, /onWhatsApp/, "يجب التحقق من وجود الرقم قبل الإضافة");
  assert.match(block, /verified/, "النتيجة تُبلغ الواجهة هل الرقم مؤكَّد");
  assert.match(block, /Contacts\.normalizePhone/);
});

test("نافذة الإضافة تقرأ الحقول من مكانها الصحيح (سبب «لا يصير شي»)", () => {
  // el() كان يبحث داخل جذر التبويب فقط، والنافذة تُلحق بـbody ⇒ الحقول فارغة
  assert.match(chatsUi, /document\.getElementById\('ch-sheet'\)/);
  assert.match(chatsUi, /sheet\.querySelector\('#' \+ id\)/);
  assert.match(chatsUi, /ch-save-add/);
});
