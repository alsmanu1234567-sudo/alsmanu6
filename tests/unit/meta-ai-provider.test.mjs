// Native Meta AI provider tests: only observed/assigned @bot JIDs are valid.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  META_AI_JID,
  isNativeBotJid,
  isMetaAiJid,
  extractReplyText,
  buildMetaPrompt,
  createMetaAiClient,
  sockReady,
} from "../../services/ai/meta-ai-provider.mjs";

const BOT = "867051314767696@bot";
const OTHER_BOT = "867051314767697@bot";

function fakeSock({ reply = "رد من ميتا", delayMs = 0, fromJid = BOT, fromMe = false, silent = false, stream = false } = {}) {
  const ev = new EventEmitter();
  const sent = [];
  let n = 0;
  const emit = (payload) => ev.emit("messages.upsert", payload);
  return {
    sent,
    ev,
    ws: { readyState: 1 },
    sendMessage: async (target, content) => {
      sent.push({ target, content });
      const id = `reply-${++n}`;
      if (!silent) {
        setTimeout(() => {
          emit({ messages: [{ key: { remoteJid: fromJid, id, fromMe }, message: { conversation: stream ? "جزء أول" : reply } }] });
          if (stream && !fromMe) {
            setTimeout(() => ev.emit("messages.update", [{
              key: { remoteJid: fromJid, id, fromMe: false },
              update: { message: { botForwardedMessage: { message: { richResponseMessage: { submessages: [{ messageText: reply }] } } } } },
            }]), 20);
          }
        }, delayMs);
      }
      return {
        key: { remoteJid: target, id: `prompt-${n}`, fromMe: true },
        message: { messageContextInfo: { messageSecret: Buffer.alloc(32, 7) }, extendedTextMessage: { text: content?.text || "" } },
      };
    },
  };
}

test("Native Meta uses no fixed phone JID", () => {
  assert.equal(META_AI_JID, null);
  assert.equal(isNativeBotJid(BOT), true);
  assert.equal(isMetaAiJid(BOT), true);
  assert.equal(isMetaAiJid("123456789@s.whatsapp.net"), false);
  assert.equal(isMetaAiJid("123@lid"), false);
  assert.equal(isNativeBotJid(""), false);
});

test("extracts ordinary, wrapped, rich, and edited response text", () => {
  assert.equal(extractReplyText({ message: { conversation: " مرحبا " } }), "مرحبا");
  assert.equal(extractReplyText({ message: { extendedTextMessage: { text: "نص" } } }), "نص");
  assert.equal(extractReplyText({ message: { ephemeralMessage: { message: { conversation: "مؤقت" } } } }), "مؤقت");
  assert.equal(extractReplyText({ message: { botForwardedMessage: { message: { richResponseMessage: { submessages: [{ messageText: "غلاف أصلي" }, { messageText: "إجابة" }] } } } } }), "غلاف أصلي\nإجابة");
  assert.equal(extractReplyText({}), "");
});

test("builds a bounded prompt with history", () => {
  const prompt = buildMetaPrompt({ system: "أنت مساعد", history: [{ role: "user", content: "اسمي أحمد" }, { role: "assistant", content: "أهلاً أحمد" }], senderName: "أحمد", text: "ما اسمي؟" });
  assert.match(prompt, /أنت مساعد/);
  assert.match(prompt, /العميل: اسمي أحمد/);
  assert.match(prompt, /أنت: أهلاً أحمد/);
  assert.match(prompt, /أحمد: ما اسمي؟/);
  assert.ok(prompt.length <= 3500);
});

test("sends to the configured native bot and accepts its decrypted reply", async () => {
  const sock = fakeSock({ reply: "أهلاً بك" });
  const client = createMetaAiClient({ sock, jids: [BOT], timeoutMs: 1200 });
  const reply = await client.ask("سلام");
  assert.equal(reply, "أهلاً بك");
  assert.equal(sock.sent[0].target, BOT);
  assert.equal(sock.sent[0].content.text, "سلام");
});

test("accepts streamed/edit response wrappers and returns the final text", async () => {
  const sock = fakeSock({ reply: "النص النهائي", stream: true });
  const client = createMetaAiClient({ sock, jids: [BOT], timeoutMs: 1500 });
  assert.equal(await client.ask("سؤال"), "النص النهائي");
});

test("ACK, fromMe, and another chat never count as success", async () => {
  const ack = new EventEmitter();
  const sent = [];
  const sock = {
    ev: ack,
    sendMessage: async (jid, content) => {
      sent.push({ jid, content });
      setTimeout(() => {
        ack.emit("messages.update", [{ key: { remoteJid: BOT, id: "ack" }, update: { status: 2 } }]);
        ack.emit("messages.upsert", { messages: [{ key: { remoteJid: BOT, id: "mine", fromMe: true }, message: { conversation: "نسختي" } }] });
        ack.emit("messages.upsert", { messages: [{ key: { remoteJid: "other@bot", id: "other", fromMe: false }, message: { conversation: "جهة أخرى" } }] });
      }, 5);
      return { key: { remoteJid: jid, id: "prompt", fromMe: true } };
    },
  };
  const client = createMetaAiClient({ sock, jids: [BOT], timeoutMs: 120 });
  assert.equal(await client.ask("لا تحسب ACK"), null);
  assert.equal(sent.length, 1);
});

test("only cannot escape the configured discovered/assigned candidates", async () => {
  const sock = fakeSock({ reply: "لا ينبغي" });
  const client = createMetaAiClient({ sock, jids: [BOT], timeoutMs: 120 });
  assert.equal(await client.ask("سؤال", { only: OTHER_BOT }), null);
  assert.equal(sock.sent.length, 0);
});

test("serializes requests on one socket", async () => {
  const sock = fakeSock({ reply: "رد", delayMs: 10 });
  const client = createMetaAiClient({ sock, jids: [BOT], timeoutMs: 1200 });
  const [a, b] = await Promise.all([client.ask("س1"), client.ask("س2")]);
  assert.equal(a, "رد");
  assert.equal(b, "رد");
  assert.deepEqual(sock.sent.map((x) => x.content.text), ["س1", "س2"]);
});

test("invalid socket and empty prompt are rejected safely", async () => {
  assert.throws(() => createMetaAiClient({ sock: null }), /لا توجد جلسة واتساب/);
  assert.equal(sockReady({ ws: { readyState: 1 } }), true);
  assert.equal(sockReady({ ws: { readyState: 3 } }), false);
  const sock = fakeSock();
  const client = createMetaAiClient({ sock, jids: [BOT], timeoutMs: 100 });
  assert.equal(await client.ask("   "), null);
  assert.equal(sock.sent.length, 0);
});
