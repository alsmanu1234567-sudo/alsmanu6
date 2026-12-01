import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { waitForMetaResponse } from "../../services/ai/meta-response.mjs";

function socket() {
  return {
    ev: new EventEmitter(),
    sendMessage: async () => ({ key: { id: "prompt" } }),
  };
}

function reply(id = "reply") {
  return {
    key: { id, remoteJid: "meta@bot", fromMe: false },
    message: { conversation: "native reply" },
  };
}

test("native Meta response waiters share one upsert/update listener per socket", async () => {
  const sock = socket();
  const waits = Array.from({ length: 24 }, () => waitForMetaResponse({
    sock,
    target: "meta@bot",
    timeoutMs: 2_000,
    send: async () => ({ key: { id: "prompt" } }),
  }));

  assert.equal(sock.ev.listenerCount("messages.upsert"), 1);
  assert.equal(sock.ev.listenerCount("messages.update"), 1);

  sock.ev.emit("messages.upsert", { messages: [reply()] });
  const results = await Promise.all(waits);
  assert.equal(results.length, 24);
  assert.ok(results.every((result) => result?.text === "native reply"));
  assert.equal(sock.ev.listenerCount("messages.upsert"), 0);
  assert.equal(sock.ev.listenerCount("messages.update"), 0);
});

test("a failed native Meta send releases the shared listeners", async () => {
  const sock = socket();
  const result = await waitForMetaResponse({
    sock,
    target: "meta@bot",
    timeoutMs: 500,
    send: async () => { throw new Error("send failed"); },
  });
  assert.equal(result, null);
  assert.equal(sock.ev.listenerCount("messages.upsert"), 0);
  assert.equal(sock.ev.listenerCount("messages.update"), 0);
});
