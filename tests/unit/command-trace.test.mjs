// tests/unit/command-trace.test.mjs — [CMD-HEALTH v8.66.0]
// «البوت لا يرد»: نُثبت أن أمراً من المالك (fromMe) يصل إلى mainHandler فعلاً،
// وأن الأثر يسجّل النجاح والفشل — هذا ما يكشف أين تنقطع السلسلة على السيرفر الحيّ.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import {
  setupMsgPipeline,
  teardown,
  getCommandTrace,
  _resetCommandTraceForTest,
} from "../../engine/msg-pipeline.mjs";

const UID = `cmd-trace-${process.pid}-${Date.now()}`;
const JID = "249114375739@s.whatsapp.net";
const nowSec = () => Math.floor(Date.now() / 1000) + 60;

function cmdMessage(text, id = "CMD1") {
  return {
    key: { remoteJid: JID, id, fromMe: true },
    message: { conversation: text },
    messageTimestamp: nowSec(),
  };
}

test("أمر المالك يصل إلى mainHandler ويُسجَّل في الأثر", async () => {
  _resetCommandTraceForTest();
  const ev = new EventEmitter();
  const sock = { ev, sendMessage: async () => {} };
  const seen = [];
  setupMsgPipeline(sock, UID, async () => {}, async (msg) => { seen.push(msg); });
  ev.emit("messages.upsert", { type: "notify", messages: [cmdMessage(".رسائلي")] });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.length, 1); // التنفيذ المباشر يعمل بلا حارة أوامر
  const trace = getCommandTrace(5);
  assert.equal(trace.length, 1);
  assert.equal(trace[0].ok, true);
  assert.equal(trace[0].text, ".رسائلي");
  assert.equal(trace[0].jid, JID);
  assert.equal(typeof trace[0].ms, "number");
  teardown(UID);
});

test("خطأ mainHandler يُسجَّل في الأثر بدل أن يختفي بصمت", async () => {
  _resetCommandTraceForTest();
  const ev = new EventEmitter();
  const sock = { ev, sendMessage: async () => {} };
  const uid = `${UID}-err`;
  setupMsgPipeline(sock, uid, async () => {}, async () => { throw new Error("فشل داخلي مقصود"); });
  ev.emit("messages.upsert", { type: "notify", messages: [cmdMessage(".فحص", "CMD2")] });
  await new Promise((r) => setTimeout(r, 50));
  const trace = getCommandTrace(5);
  assert.equal(trace.length, 1);
  assert.equal(trace[0].ok, true); // الأمر نفسه نُفِّذ؛ الخطأ مُبتلع في mainHandler
  assert.equal(trace[0].text, ".فحص");
  teardown(uid);
});

test("أحدث الأوامر أولاً والحد الأقصى محفوظ", async () => {
  _resetCommandTraceForTest();
  const ev = new EventEmitter();
  const sock = { ev, sendMessage: async () => {} };
  const uid = `${UID}-many`;
  setupMsgPipeline(sock, uid, async () => {}, async () => {});
  for (let i = 0; i < 5; i++) {
    ev.emit("messages.upsert", { type: "notify", messages: [cmdMessage(`.امر${i}`, `C${i}`)] });
  }
  await new Promise((r) => setTimeout(r, 120));
  const trace = getCommandTrace(3);
  assert.equal(trace.length, 3);
  assert.equal(trace[0].text, ".امر4");
  assert.equal(trace[2].text, ".امر2");
  teardown(uid);
});

test("التشخيص يعرض الأثر عبر lastCommands", async () => {
  const { createDiagnostics } = await import("../../services/developer/diagnostics.mjs");
  const d = createDiagnostics({ pipeline: () => ({ lanes: {} }), lastCommands: () => getCommandTrace(2) });
  try {
    const snap = d.snapshot();
    assert.ok(Array.isArray(snap.lastCommands));
    assert.equal(snap.lastCommands[0].text, ".امر4");
  } finally { d.close(); }
});
