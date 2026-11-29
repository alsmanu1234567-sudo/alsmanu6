// Regression tests for the web group's socket resolver and JID normalization.
import test from "node:test";
import assert from "node:assert/strict";
import {
  userGroups,
  registerForwardSock,
  unregisterForwardSock,
  webResolveGroupSocket,
  webSendGroupMessage,
} from "../../dist/forward.mjs";
import * as chatLog from "../../dist/lib/chat-log.mjs";

const UID = "7428421245";
const group = userGroups(UID)[0];
const GROUP = group?.id || "120363411592523039@g.us";
const PHONE = String(group?.phoneNumber || "249114375739").replace(/\D/g, "") || "249114375739";

function fakeSocket() {
  const sent = [];
  return {
    sent,
    user: { id: `${PHONE}:7@s.whatsapp.net` },
    ws: { readyState: 1 },
    groupMetadata: async (jid) => ({ id: jid, participants: [] }),
    sendMessage: async (jid, payload) => {
      sent.push({ jid, payload });
      return { key: { id: `web-${sent.length}` } };
    },
  };
}

test("web group resolver chooses the saved group's live socket even without a phone in legacy data", async () => {
  const sock = fakeSocket();
  registerForwardSock(`+${PHONE}`, sock, UID);
  try {
    const selected = await webResolveGroupSocket(UID, GROUP);
    assert.equal(selected.sock, sock);
    assert.equal(selected.phoneNumber, PHONE);
  } finally {
    unregisterForwardSock(`+${PHONE}`, UID);
  }
});

test("web group send does not require an empty phoneNumber match", async () => {
  const sock = fakeSocket();
  registerForwardSock(`+${PHONE}`, sock, UID);
  try {
    const out = await webSendGroupMessage(UID, GROUP, "رسالة اختبار من دردشة المجموعة", "", { chat: true });
    assert.equal(out.sent, true);
    assert.equal(out.sock, sock);
    assert.equal(sock.sent[0].jid, GROUP);
  } finally {
    unregisterForwardSock(`+${PHONE}`, UID);
  }
});

test("chat log joins equivalent group JIDs and marks outgoing media metadata", () => {
  chatLog._resetChatLog();
  const jid = GROUP.toUpperCase();
  chatLog.recordMessage(UID, jid, {
    key: { id: "jid-1", remoteJid: jid, fromMe: true },
    message: { imageMessage: { mimetype: "image/jpeg", fileLength: 12 } },
  });
  const list = chatLog.listMessages(UID, GROUP, 5);
  assert.equal(list.length, 1);
  assert.equal(list[0].jid, GROUP);
  assert.equal(list[0].hasMedia, true);
});
