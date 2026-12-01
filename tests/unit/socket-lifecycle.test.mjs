import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setupMsgPipeline, teardownSocket } from "../../engine/msg-pipeline.mjs";

function socket() {
  return { ev: new EventEmitter(), ws: { readyState: 1 } };
}

function message(id) {
  return {
    key: { id, remoteJid: `${id}@s.whatsapp.net`, fromMe: false },
    message: { conversation: "lifecycle" },
    messageTimestamp: Math.floor(Date.now() / 1000),
  };
}

test("teardownSocket clears only queued work belonging to the disconnected socket", async () => {
  const userId = `socket-lifecycle-${Date.now()}`;
  const first = socket();
  const second = socket();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let firstHandled = 0;
  let secondHandled = 0;

  const setup = (sock) => setupMsgPipeline(
    sock,
    userId,
    async () => {},
    async (_msg, _uid, guardedSock) => {
      if (guardedSock?.ev === first.ev) {
        firstHandled++;
        await gate;
      } else if (guardedSock?.ev === second.ev) {
        secondHandled++;
      }
    },
    { onSocketSilent() {} },
  );

  setup(first);
  setup(second);
  for (let i = 0; i < 6; i++) first.ev.emit("messages.upsert", { type: "notify", messages: [message(`a-${i}`)] });
  second.ev.emit("messages.upsert", { type: "notify", messages: [message("b-1")] });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(firstHandled, 5, "the first socket fills the five notify workers");
  assert.equal(secondHandled, 0, "the second socket is still queued behind them");

  assert.equal(teardownSocket(first, userId), 1);
  assert.equal(first.ev.listenerCount("messages.upsert"), 0);
  assert.equal(first.ev.listenerCount("connection.update"), 0);
  assert.equal(second.ev.listenerCount("messages.upsert"), 1);

  release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(firstHandled, 5, "the sixth queued message from the first socket was cancelled");
  assert.equal(secondHandled, 1, "the second socket's queued message survived");

  assert.equal(teardownSocket(second, userId), 1);
  assert.equal(second.ev.listenerCount("connection.update"), 0);
});
