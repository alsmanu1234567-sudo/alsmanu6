#!/usr/bin/env node
// tests/integration/meta-ai-stream.mjs — [META-STREAM v8.95.1]
// يغطي علة «البوت يأخذ أول بدلية نص ويوقف» في ردود Meta AI.
//
// السيناريوهات محاكاة لدفق Meta الحقيقي:
//   ① مقطع أول ثم تعديل (protocolMessage.editedMessage) بعد ثانيتين ⇒ يجب أن يأخذ الكامل
//   ② تعديل عبر messages.update + messageStubType=3 بعد مقطع صغير
//   ③ نص واحد بلا تعديل ⇒ ينتظر نافذة استقرار ثم يُعيده (لا يُعيده فوراً)
//   ④ إشارة كتابة ⇒ تُمدّد المهلة بدل الإغلاق
//   ⑤ سقف صارم ⇒ لا انتظار أبدي
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const mod = await import(join(ROOT, 'services', 'ai', 'meta-response.mjs'));
const { waitForMetaResponse } = mod;

const TARGET = '111@bot';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeSock() {
  const ev = new EventEmitter();
  ev.setMaxListeners(50);
  return { ev, sendMessage: async () => ({ key: { id: 'sent-' + Math.random() } }) };
}
const textMsg = (id, text, extra = {}) => ({
  key: { remoteJid: TARGET, id, fromMe: false },
  message: extra.edited ? { protocolMessage: { editedMessage: { message: { conversation: text } } } } : { conversation: text },
  ...extra,
});

let pass = 0;
const ok = (label) => { console.log(`  ✅ ${label}`); pass++; };

// ── ① مقطع أول + تعديل كامل بعد 2000ms ─────────────────────────────────
{
  const sock = fakeSock();
  const p = waitForMetaResponse({ sock, target: TARGET, send: async () => ({}), timeoutMs: 20000, settleMs: 1200 });
  setTimeout(() => sock.ev.emit('messages.upsert', { messages: [textMsg('m1', 'أول مقطع قصير')] }), 50);
  setTimeout(() => sock.ev.emit('messages.update', [{
    key: { remoteJid: TARGET, id: 'm1', fromMe: false },
    update: { message: { protocolMessage: { editedMessage: { message: { conversation: 'الجواب الكامل الذي كتبه البوت بعد تفكير' } } } } },
  }]), 2000);
  const res = await p;
  assert.ok(res, 'يجب أن يعود برد');
  assert.equal(res.text, 'الجواب الكامل الذي كتبه البوت بعد تفكير', 'يجب أن يأخذ النسخة المكتملة لا المقطع');
  assert.equal(res.streamed, true, 'يجب أن يُعلَّم بأن الرد جاء بتدفّق/تعديل');
  ok('تعديل بعد مقطع أول ⇒ يأخذ الجواب الكامل');
}

// ── ② messageStubType = 3 (MESSAGE_EDIT) عبر upsert ────────────────────
{
  const sock = fakeSock();
  const p = waitForMetaResponse({ sock, target: TARGET, send: async () => ({}), timeoutMs: 20000, settleMs: 1000 });
  setTimeout(() => sock.ev.emit('messages.upsert', { messages: [textMsg('m2', 'بداية')] }), 30);
  setTimeout(() => sock.ev.emit('messages.upsert', {
    messages: [{ key: { remoteJid: TARGET, id: 'm2', fromMe: false }, messageStubType: 3, message: { conversation: 'خاتمة كاملة بعد التعديل' } }],
  }), 1800);
  const res = await p;
  assert.equal(res?.text, 'خاتمة كاملة بعد التعديل');
  ok('messageStubType=3 يُفهم كتعديل ويُنتظر بعده');
}

// ── ③ نص واحد فقط: لا يُعاد قبل نافذة الاستقرار ────────────────────────
{
  const sock = fakeSock();
  const t0 = Date.now();
  const p = waitForMetaResponse({ sock, target: TARGET, send: async () => ({}), timeoutMs: 20000, settleMs: 900 });
  setTimeout(() => sock.ev.emit('messages.upsert', { messages: [textMsg('m3', 'رد واحد فقط')] }), 20);
  const res = await p;
  const elapsed = Date.now() - t0;
  assert.equal(res?.text, 'رد واحد فقط');
  assert.ok(elapsed >= 800, `يجب الانتظار لنافذة الاستقرار (كان ${elapsed}ms)`);
  assert.ok(elapsed < 4000, `لا يجب أن ينتظر طويلاً بلا سبب (كان ${elapsed}ms)`);
  ok('نص مفرد ينتظر نافذة الاستقرار ثم يعود');
}

// ── ④ إشارة كتابة تُمدّد، ولا تُغلق ────────────────────────────────────
{
  const sock = fakeSock();
  const p = waitForMetaResponse({ sock, target: TARGET, send: async () => ({}), timeoutMs: 1500, settleMs: 800 });
  setTimeout(() => sock.ev.emit('messages.upsert', { messages: [textMsg('m4', 'جزء')] }), 20);
  setTimeout(() => sock.ev.emit('messages.upsert', {
    messages: [{ key: { remoteJid: TARGET, id: 'pres', fromMe: false }, messageStubType: 60, messageStubParameters: ['composing'] }],
  }), 600);
  setTimeout(() => sock.ev.emit('messages.update', [{
    key: { remoteJid: TARGET, id: 'm4', fromMe: false },
    update: { message: { protocolMessage: { editedMessage: { message: { conversation: 'جزء ثم بقية بعد الكتابة' } } } } },
  }]), 1400);
  const res = await p;
  assert.equal(res?.text, 'جزء ثم بقية بعد الكتابة', 'التمديد بسبب الكتابة يجب أن يُبقي الانتظار');
  ok('إشارة الكتابة تُمدّد المهلة ولا تقطع الرد');
}

// ── ⑤ السقف الصارم: لا انتظار أبدي ────────────────────────────────────
{
  const sock = fakeSock();
  const t0 = Date.now();
  const p = waitForMetaResponse({ sock, target: TARGET, send: async () => ({}), timeoutMs: 400, settleMs: 300, hardTimeoutMs: 600 });
  const res = await p;
  const elapsed = Date.now() - t0;
  assert.equal(res, null);
  assert.ok(elapsed < 1500, `السقف الصارم يجب أن يُنهي الانتظار (كان ${elapsed}ms)`);
  ok('السقف الصارم يمنع انتظاراً أبدياً');
}

// ── ⑥ لا تسريب مستمعين بعد الإغلاق ────────────────────────────────────
{
  const sock = fakeSock();
  const p = waitForMetaResponse({ sock, target: TARGET, send: async () => ({}), timeoutMs: 5000, settleMs: 400 });
  setTimeout(() => sock.ev.emit('messages.upsert', { messages: [textMsg('m6', 'رد')] }), 20);
  await p;
  await sleep(50);
  assert.equal(sock.ev.listenerCount('messages.upsert'), 0, 'يجب إزالة المستمع بعد الإغلاق');
  assert.equal(sock.ev.listenerCount('messages.update'), 0);
  ok('إزالة المستمعين بعد كل طلب (لا تسريب)');
}

// ── ⑦ رسالتك أنت (fromMe) ليست جواباً ─────────────────────────────────
{
  const sock = fakeSock();
  const p = waitForMetaResponse({ sock, target: TARGET, send: async () => ({}), timeoutMs: 600, settleMs: 300, hardTimeoutMs: 700 });
  sock.ev.emit('messages.upsert', { messages: [{ key: { remoteJid: TARGET, id: 'x', fromMe: true }, message: { conversation: 'نص طلبك نفسه' } }] });
  const res = await p;
  assert.equal(res, null, 'نسخة طلبك ليست جواب البوت');
  ok('رسالة fromMe لا تُحسب جواباً');
}

console.log(`\n✅ ${pass}/7 اختبارات تدفّق Meta AI`);
