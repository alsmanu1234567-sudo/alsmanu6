// Native-only free AI paths. The old HTTP/keyless provider has its own legacy tests.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMetaAiClient } from "../../services/ai/meta-ai-provider.mjs";
import { imagine, edit } from "../../services/ai/meta-media.mjs";
import { askCodeAI } from "../../services/developer/code-ai.mjs";
import { createAiWebService } from "../../dist/ai-web.mjs";
import { noteBotJid, _resetMetaAssistantCache } from "../../dist/lib/meta-assistant.mjs";

const BOT = "867051314767696@bot";

function nativeSock({ reply = "رد Native", image = false, fromMe = false, ackOnly = false } = {}) {
  const ev = new EventEmitter();
  const sent = [];
  let n = 0;
  const sock = {
    ev,
    sent,
    sendMessage: async (jid, payload) => {
      sent.push({ jid, payload });
      const id = `native-${++n}`;
      setTimeout(() => {
        if (ackOnly) {
          ev.emit("messages.update", [{ key: { remoteJid: jid, id: `ack-${id}` }, update: { status: 2 } }]);
          ev.emit("messages.upsert", { messages: [{ key: { remoteJid: jid, id: `me-${id}`, fromMe: true }, message: { conversation: "نسخة صادرة" } }] });
          return;
        }
        ev.emit("messages.upsert", {
          messages: [{
            key: { remoteJid: jid, id, fromMe },
            message: image ? { botForwardedMessage: { message: { imageMessage: { mimetype: "image/png" } } } } : { conversation: reply },
          }],
        });
      }, 5);
      return { key: { remoteJid: jid, id: `prompt-${id}`, fromMe: true }, message: { messageContextInfo: { messageSecret: Buffer.alloc(32, 3) } } };
    },
  };
  return sock;
}

test("Native client refuses phone JIDs and returns only a decrypted bot message", async () => {
  const sock = nativeSock({ reply: "تم" });
  const client = createMetaAiClient({ sock, jids: ["123456789@s.whatsapp.net"], timeoutMs: 100 });
  assert.equal(await client.ask("سؤال"), null);
  assert.equal(sock.sent.length, 0);
  const valid = createMetaAiClient({ sock, jids: [BOT], timeoutMs: 1000 });
  assert.equal(await valid.ask("سؤال"), "تم");

  const ackSock = nativeSock({ ackOnly: true });
  assert.equal(await createMetaAiClient({ sock: ackSock, jids: [BOT], timeoutMs: 120 }).ask("سؤال"), null);
});

test("Native media creation and editing return real non-empty bytes only", async () => {
  const createdSock = nativeSock({ image: true });
  const created = await imagine({ sock: createdSock, jids: [BOT], prompt: "قط أسود", timeoutMs: 1000, download: async () => Buffer.from("IMG") });
  assert.equal(created.buffer.toString(), "IMG");
  assert.equal(created.bytes, 3);
  assert.equal(createdSock.sent[0].jid, BOT);
  assert.equal(createdSock.sent[0].payload.text, "قط أسود");

  const editedSock = nativeSock({ image: true });
  const edited = await edit({ sock: editedSock, jids: [BOT], buffer: Buffer.from("SRC"), instruction: "اجعل الخلفية ليلاً", timeoutMs: 1000, download: async () => Buffer.from("EDITED") });
  assert.equal(edited.buffer.toString(), "EDITED");
  assert.equal(editedSock.sent[0].payload.image.toString(), "SRC");
  assert.equal(editedSock.sent[0].payload.caption, "اجعل الخلفية ليلاً");

  const emptySock = nativeSock({ image: true });
  assert.equal(await imagine({ sock: emptySock, jids: [BOT], prompt: "صورة", timeoutMs: 120, download: async () => Buffer.alloc(0) }), null);
  assert.equal(await imagine({ sock: nativeSock({ image: true }), jids: [], prompt: "صورة", timeoutMs: 100 }), null);
});

test("Developer code assistant uses Native Bot without NVIDIA and never falls back when NVIDIA fails", async () => {
  const nativeCalls = [];
  const native = async (text) => { nativeCalls.push(text); return "حل Native"; };
  const out = await askCodeAI({ apiKey: null, model: null, question: "كيف؟", native });
  assert.equal(out.reply, "حل Native");
  assert.equal(out.via, "native-bot");
  assert.equal(nativeCalls.length, 1);
  await assert.rejects(() => askCodeAI({ apiKey: null, question: "س" }), /Native Bot/);

  let called = false;
  await assert.rejects(() => askCodeAI({ apiKey: "nvapi-test", model: "m", question: "س", native: async () => { called = true; return "fallback"; }, fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "down" }) }), /503/);
  assert.equal(called, false, "فشل NVIDIA مستقل ولا يمر إلى HTTP/Native fallback");
});

test("Web Native test exposes the real @bot JID and rejects ACK-only responses", async () => {
  const oldDir = process.env.BOT_DATA_DIR;
  process.env.BOT_DATA_DIR = mkdtempSync(join(tmpdir(), "web-native-"));
  _resetMetaAssistantCache();
  const uid = "web-native";
  noteBotJid(uid, BOT);
  const users = { [uid]: {} };
  const sock = nativeSock({ reply: "اختبار الويب نجح" });
  const sessions = new Map([[uid, sock]]);
  const service = createAiWebService({
    getUser: (u) => users[u],
    saveUser: (u, patch) => Object.assign(users[u], patch),
    getUserNumbers: () => [],
    updateNumber: () => false,
    ai: { getNvidiaKey: () => "", getUserSelectedModel: () => "" },
    clearMemory: () => 0,
    inMemoryDB: { sessions },
  });
  const out = await service.metaAiTest(uid);
  assert.equal(out.ok, true);
  assert.equal(out.jid, BOT);
  assert.equal(out.via, "native-bot");
  assert.equal(out.reply, "اختبار الويب نجح");
  if (oldDir === undefined) delete process.env.BOT_DATA_DIR; else process.env.BOT_DATA_DIR = oldDir;
});

test("runtime has no HTTP/Pollinations image fallback and uses Native-only wiring", () => {
  const index = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  assert.match(index, /const _out = await _metaImagineImage\(activeSock, prompt, _dlMedia, null, userId\)/);
  assert.doesNotMatch(index, /generateAIImage2|image\.pollinations\.ai/);
  assert.match(index, /if \(!_out\?\.buffer\?\.length\) throw new Error\("no image"\)/);
  assert.match(index, /native: \(prompt\) => _freeAiReply/);
  assert.doesNotMatch(index, /import\("\.\.\/services\/ai\/keyless-provider\.mjs"\)/);
  const webapp = readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(webapp, /api\/ai\/keyless/);
});
