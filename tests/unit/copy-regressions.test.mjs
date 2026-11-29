import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { copyToSameChat, replyContextOf, _resetReactCopyState } from "../../dist/react-copy.mjs";
import { recordMessage, getMessage as getChatMessage } from "../../dist/lib/chat-log.mjs";
import { unwrapViewOnce } from "../../dist/lib/view-once.mjs";

const JID = `120363-copy-regression-${Date.now()}@g.us`;
const UID = `copy-regression-${Date.now()}`;
const MID = `VO-STUB-${Date.now()}`;
const indexSource = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");

function fullViewOnceImage() {
  return {
    deviceSentMessage: {
      message: {
        viewOnceMessageV2: {
          message: {
            imageMessage: {
              mimetype: "image/jpeg",
              mediaKey: Buffer.alloc(32, 9),
              url: "https://mmg.whatsapp.net/full-copy-regression",
              fileLength: 1024,
            },
          },
        },
      },
    },
  };
}

test.beforeEach(() => {
  _resetReactCopyState();
});

test("replyContextOf: يجد الرد داخل غلاف الأمر ولا يضيع /copy g", () => {
  const quoted = { conversation: "الرسالة المستهدفة" };
  const command = {
    ephemeralMessage: {
      message: {
        extendedTextMessage: {
          text: "/copy g",
          contextInfo: {
            stanzaId: "quoted-1",
            participant: "249111@s.whatsapp.net",
            quotedMessage: quoted,
          },
        },
      },
    },
  };

  const ctx = replyContextOf(command);
  assert.equal(ctx?.stanzaId, "quoted-1");
  assert.equal(ctx?.quotedMessage, quoted);
});

test("/peek: يعيد جلب raw من chat-log بدلاً من الاعتماد على القائمة العامة", () => {
  assert.match(indexSource, /const full = _chatLogMod\.getMessage\(userId, g\.jid, m\.id\)/);
  assert.match(indexSource, /message: full\?\.raw\?\.message \|\| \{\}/);
});

test("/copy: يستبدل quotedMessage المصغّرة بنسخة chat-log الكاملة ويرسلها مفتوحة", async () => {
  const full = fullViewOnceImage();
  recordMessage(UID, JID, {
    key: { remoteJid: JID, id: MID, fromMe: false },
    message: full,
  });

  // هذا هو الشكل الذي يصل عادة داخل اقتباس view-once: نوع الوسيط والغلاف فقط،
  // بلا mediaKey ولا url؛ تمريره مباشرة إلى relay/download لا يمكن أن ينجح.
  const stub = {
    viewOnceMessageV2: {
      message: {
        imageMessage: { mimetype: "image/jpeg" },
      },
    },
  };
  const relayed = [];
  const sock = {
    user: { id: "249111@s.whatsapp.net" },
    relayMessage: async (jid, message, options) => {
      relayed.push({ jid, message, options });
    },
    sendMessage: async () => {
      throw new Error("يجب استخدام relay للنسخة الكاملة، لا sendMessage احتياطي");
    },
  };
  const baileys = {
    generateWAMessageFromContent: async (jid, message) => ({
      key: { remoteJid: jid, id: "relayed-copy" },
      message,
    }),
  };

  const result = await copyToSameChat({
    sock,
    baileys,
    jid: JID,
    quoted: stub,
    quotedKey: { remoteJid: JID, id: MID },
    userId: UID,
  });

  assert.equal(result.ok, true);
  assert.equal(result.wasViewOnce, true);
  assert.equal(result.usedRelay, true);
  assert.equal(relayed.length, 1);
  const content = relayed[0].message;
  assert.ok(content.imageMessage, "أُرسلت كصورة عادية");
  assert.equal(content.imageMessage.viewOnce, undefined);
  assert.ok(content.imageMessage.mediaKey, "استُخدمت النسخة الكاملة لا الـstub");
  assert.equal(content.viewOnceMessageV2, undefined, "لا يوجد غلاف viewOnce في الإرسال");

  // بعض الردود لا تحمل quotedMessage inline، لكنها تحمل stanzaId فقط.
  const idOnly = await copyToSameChat({
    sock,
    baileys,
    jid: JID,
    quoted: null,
    quotedKey: { remoteJid: JID, id: MID },
    userId: UID,
  });
  assert.equal(idOnly.ok, true, "المعرّف وحده يكفي مع وجود الرسالة في السجل");
  assert.equal(relayed.length, 2);
});

// [v8.55.0] الرسالة تصل بعد تشغيل البوت أولاً كـstub ثم تصل نسخة أغنى لنفس
// المعرّف. يجب أن يبقى هذا دليلاً على الاستلام وأن يغلب الـstub في /copy.
test("ingestion: يدمج stub view-once مع النسخة الأغنى قبل تنفيذ /copy", async () => {
  const jid = `120363-copy-ingest-${Date.now()}@g.us`;
  const uid = `copy-ingest-${Date.now()}`;
  const id = `INGEST-${Date.now()}`;
  const stubEvent = { key: { remoteJid: jid, id, fromMe: false, isViewOnce: true }, messageStubType: "CIPHERTEXT", messageStubParameters: ["view_once"] };
  const fullMessage = { viewOnceMessageV2Extension: { message: { imageMessage: {
    mimetype: "image/jpeg", mediaKey: Buffer.alloc(32, 4), url: "https://mmg.whatsapp.net/ingest", fileLength: 777,
  } } } };
  recordMessage(uid, jid, stubEvent);
  const before = getChatMessage(uid, jid, id);
  assert.ok(before, "الـstub نفسه دليل وصول");
  assert.equal(before.viewOnce, true);
  recordMessage(uid, jid, { key: { ...stubEvent.key }, message: fullMessage });
  const after = getChatMessage(uid, jid, id);
  assert.ok(after?.raw?.message?.viewOnceMessageV2Extension, "استُبدلت النسخة الفقيرة بالنسخة الأغنى");

  const relayed = [];
  const sock = {
    relayMessage: async (to, message, options) => relayed.push({ to, message, options }),
    sendMessage: async () => { throw new Error("send fallback غير متوقع"); },
  };
  const res = await copyToSameChat({
    sock,
    baileys: { generateWAMessageFromContent: async (to, message) => ({ key: { id: "INGEST-OUT" }, message }) },
    jid,
    quoted: { viewOnceMessageV2: { message: { imageMessage: { mimetype: "image/jpeg" } } } },
    quotedKey: { remoteJid: jid, id },
    userId: uid,
  });
  assert.equal(res.ok, true);
  assert.equal(res.usedRelay, true);
  assert.ok(relayed[0].message.imageMessage.mediaKey);
});

test("/copy: يطلب sender-copy بالـparticipant عند بقاء الاقتباس stripped", async () => {
  const jid = `120363-copy-resend-${Date.now()}@g.us`;
  const uid = `copy-resend-${Date.now()}`;
  const id = `RESEND-${Date.now()}`;
  const participant = "249111999999@s.whatsapp.net";
  const handlers = {};
  const relayed = [];
  const full = { viewOnceMessage: { message: { imageMessage: {
    mimetype: "image/jpeg", mediaKey: Buffer.alloc(32, 5), url: "https://mmg.whatsapp.net/resend", fileLength: 888,
  } } } };
  let requested = null;
  const sock = {
    ev: { on: (name, fn) => { (handlers[name] ||= []).push(fn); }, off: () => { } },
    requestPlaceholderResend: async (key) => {
      requested = key;
      for (const fn of handlers["messages.upsert"] || []) fn({ messages: [{ key: { remoteJid: jid, id, participant }, message: full }] });
    },
    relayMessage: async (to, message, options) => relayed.push({ to, message, options }),
    sendMessage: async () => { throw new Error("لا نحتاج sendMessage"); },
  };
  const res = await copyToSameChat({
    sock,
    baileys: { generateWAMessageFromContent: async (to, message) => ({ key: { id: "RESEND-OUT" }, message }) },
    jid,
    quoted: { viewOnceMessageV2: { message: { imageMessage: { mimetype: "image/jpeg" } } } },
    quotedKey: { remoteJid: jid, id, participant },
    userId: uid,
  });
  assert.equal(requested?.participant, participant);
  assert.equal(res.ok, true);
  assert.equal(res.usedRelay, true);
  assert.equal(relayed.length, 1);
});

test("unwrap/copy: يدعم كل أغلفة view-once المطلوبة", async () => {
  const node = { mimetype: "image/jpeg", mediaKey: Buffer.alloc(32, 6), url: "https://mmg.whatsapp.net/wrappers", fileLength: 99 };
  const messages = [
    { viewOnceMessage: { message: { imageMessage: node } } },
    { viewOnceMessageV2: { message: { imageMessage: node } } },
    { viewOnceMessageV2Extension: { message: { imageMessage: node } } },
    { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: node } } } } },
    { documentWithCaptionMessage: { message: { documentMessage: { ...node, mimetype: "application/pdf" } } } },
  ];
  const sock = {
    relayed: [],
    relayMessage: async (jid, message, options) => sock.relayed.push({ jid, message, options }),
    sendMessage: async () => { throw new Error("relay expected"); },
  };
  const baileys = { generateWAMessageFromContent: async (jid, message) => ({ key: { id: `W-${sock.relayed.length}` }, message }) };
  for (const [index, message] of messages.entries()) {
    const info = unwrapViewOnce(message);
    assert.ok(info, `wrapper ${index} should unwrap`);
    assert.ok(info.node.mediaKey);
    const result = await copyToSameChat({ sock, baileys, jid: JID, quoted: message, quotedKey: { id: `WRAP-${index}` } });
    assert.equal(result.ok, true, `wrapper ${index} should copy`);
  }
  assert.equal(sock.relayed.length, messages.length);
});
