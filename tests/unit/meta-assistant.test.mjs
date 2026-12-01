// Native Meta assistant discovery and wiring tests.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "meta-native-"));
process.env.BOT_DATA_DIR = DIR;
const asst = await import("../../dist/lib/meta-assistant.mjs");
const provider = await import("../../services/ai/meta-ai-provider.mjs");
const media = await import("../../services/ai/meta-media.mjs");

const UID = "5566";
const BOT = "867051314767696@bot";
const BOT2 = "867051314767697@bot";

function fakeSock({ answer = "أهلاً من Native Bot", image = false, stream = false } = {}) {
  const ev = new EventEmitter();
  const sent = [];
  let n = 0;
  return {
    ev,
    sent,
    sendMessage: async (jid, payload) => {
      sent.push({ jid, payload });
      const id = `reply-${++n}`;
      setTimeout(() => {
        ev.emit("messages.upsert", { messages: [{ key: { remoteJid: jid, id, fromMe: false }, message: image ? { imageMessage: { mimetype: "image/png" } } : { conversation: stream ? "جزء" : answer } }] });
        if (stream) setTimeout(() => ev.emit("messages.update", [{ key: { remoteJid: jid, id, fromMe: false }, update: { message: { richResponseMessage: { submessages: [{ messageText: answer }] } } } }]), 15);
      }, 5);
      return { key: { remoteJid: jid, id: `prompt-${n}`, fromMe: true }, message: { messageContextInfo: { messageSecret: Buffer.alloc(32) } } };
    },
  };
}

test("only native @bot JIDs are accepted", () => {
  assert.equal(asst.isNativeBotJid(BOT), true);
  assert.equal(asst.normalizeJid(BOT), BOT);
  assert.equal(asst.normalizeJid("867051314767696@lid"), "867051314767696@lid");
  assert.equal(asst.normalizeJid("123456789"), null);
  assert.equal(asst.normalizeJid("123456789@s.whatsapp.net"), "123456789@s.whatsapp.net");
  assert.equal(asst.setManualAssistant(UID, "123456789" ).ok, false);
  assert.equal(asst.setManualAssistant(UID, "123456789@s.whatsapp.net").ok, false);
  assert.deepEqual(asst.setManualAssistant(UID, BOT), { ok: true, jid: BOT });
});

test("discovery records only @bot candidates from real events", () => {
  asst._resetMetaAssistantCache();
  asst.resetAssistant("discover");
  assert.equal(asst.noteCandidate("discover", "123@g.us", "Meta AI"), false);
  assert.equal(asst.noteCandidate("discover", "123@s.whatsapp.net", "Meta AI"), false);
  assert.equal(asst.noteBotJid("discover", BOT, "", "message-event"), true);
  asst.noteFromContacts("discover", [{ id: BOT2, name: "Meta AI" }, { id: "123@s.whatsapp.net", name: "Meta AI" }]);
  asst.noteFromChats("discover", [{ id: "chat@bot", name: "مساعد الأعمال" }]);
  const state = asst.assistantStatus("discover");
  assert.deepEqual(state.candidates, [BOT, BOT2, "chat@bot"]);
  assert.ok(state.discovered.every((x) => x.jid.endsWith("@bot")));
});

test("manual and confirmed native JIDs persist without phone defaults", () => {
  asst._resetMetaAssistantCache();
  asst.resetAssistant("persist");
  asst.confirmAssistant("persist", BOT, "Meta AI");
  assert.equal(asst.flushMetaAssistant(), true);
  asst._resetMetaAssistantCache();
  assert.equal(asst.confirmedAssistant("persist"), BOT);
  const state = asst.assistantStatus("persist");
  assert.equal(state.confirmed, BOT);
  assert.ok(!state.candidates.some((x) => x.includes("s.whatsapp.net")));
});

test("normal native client rejects other chat and accepts streamed bot response", async () => {
  const sock = fakeSock({ answer: "النص النهائي", stream: true });
  const hits = [];
  const client = provider.createMetaAiClient({ sock, jids: [BOT], userId: UID, timeoutMs: 1200, onHit: (jid) => hits.push(jid) });
  assert.equal(await client.ask("اكتب جملة", { only: BOT }), "النص النهائي");
  assert.deepEqual(hits, [BOT]);
  assert.equal(sock.sent[0].jid, BOT);

  const other = fakeSock();
  const c2 = provider.createMetaAiClient({ sock: other, jids: [BOT], timeoutMs: 120 });
  assert.equal(await c2.ask("لا ترسل", { only: BOT2 }), null);
  assert.equal(other.sent.length, 0);
});

test("native media creation uses a @bot JID and real downloaded bytes", async () => {
  const sock = fakeSock({ image: true });
  const result = await media.imagine({ sock, jids: [BOT], userId: UID, prompt: "قطة سوداء", timeoutMs: 1200, download: async () => Buffer.from("IMG") });
  assert.equal(result.buffer.toString(), "IMG");
  assert.equal(sock.sent[0].jid, BOT);
  assert.equal(sock.sent.length, 1);
});

test("runtime wiring is native-only and contains no fixed phone target", () => {
  const index = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  assert.match(index, /function _ensureAssistantChat/);
  assert.match(index, /allowProbe: false/);
  assert.match(index, /userId: String\(userId\)/);
  assert.match(index, /noteFromContacts/);
  assert.match(index, /noteFromChats/);
  const assistantBlock = index.slice(index.indexOf("function _metaAssistantJids"), index.indexOf("async function _metaAiReply"));
  assert.doesNotMatch(assistantBlock, /@s\.whatsapp\.net|@c\.us|@lid|\d{7,}/);
  assert.doesNotMatch(index, /keyless-provider\.mjs/);
  const ai = readFileSync(new URL("../../dist/ai.mjs", import.meta.url), "utf8");
  assert.match(ai, /ai_metaai_test/);
  assert.match(ai, /Native Bot/);
});
