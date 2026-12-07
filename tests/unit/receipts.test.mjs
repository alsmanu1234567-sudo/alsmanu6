// tests/unit/receipts.test.mjs — [RECEIPTS v8.57.0]
// علامات الصح كانت تُعرض من قيمة `ack` الابتدائية فقط ⇒ تبقى ✓ مهما حدث.
// هذه الاختبارات تثبت أن الحالة صارت من دليل واتساب: رسالة واحدة لكل عضو
// (message-receipt.update) + الحالة المجمّعة (messages.update)، بلا نزول للأسفل.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import * as Receipts from '../../dist/lib/receipts.mjs';

const UID = 'u-receipts';
const JID = '120363430195644002@g.us';

function withChatEvents() {
  const events = new EventEmitter();
  const seen = [];
  events.on('receipt', (payload) => seen.push(payload));
  globalThis.__CHATLOG__ = { chatEvents: events };
  return seen;
}

test.beforeEach(() => { Receipts._resetReceiptsForTest(); delete globalThis.__CHATLOG__; });

test('الحالة المجمّعة تتقدّم ولا تنزل أبداً', () => {
  const seen = withChatEvents();
  assert.equal(Receipts.noteStatus({ uid: UID, jid: JID, id: 'A1', status: 2 }).label, 'delivered');
  assert.equal(Receipts.noteStatus({ uid: UID, jid: JID, id: 'A1', status: 3 }).label, 'read');
  // إشعار متأخر بحالة أقدم يجب ألا يُنزل «قُرئت» إلى «وصلت»
  assert.equal(Receipts.noteStatus({ uid: UID, jid: JID, id: 'A1', status: 2 }).ack, 3);
  assert.equal(Receipts.receiptFor(UID, JID, 'A1').ack, 3);
  assert.ok(seen.length >= 3);
  assert.equal(seen[0].id, 'A1');
});

test('إيصالات الأعضاء تُجمع: وصل وقرأ وشغّل لكل عضو على حدة', () => {
  withChatEvents();
  Receipts.noteReceipt({ uid: UID, jid: JID, id: 'G1', receipt: { userJid: '111@s.whatsapp.net', receiptTimestamp: Date.now() } });
  let state = Receipts.receiptFor(UID, JID, 'G1');
  assert.equal(state.delivered, 1);
  assert.equal(state.read, 0);
  assert.equal(state.ack, 2);

  Receipts.noteReceipt({ uid: UID, jid: JID, id: 'G1', receipt: { userJid: '222@s.whatsapp.net', readTimestamp: Date.now() } });
  state = Receipts.receiptFor(UID, JID, 'G1');
  assert.equal(state.delivered, 2);
  assert.equal(state.read, 1, 'قرأه عضو واحد فقط — وهذا ما تعرضه الواجهة');
  assert.equal(state.label, 'read');

  Receipts.noteReceipt({ uid: UID, jid: JID, id: 'G1', receipt: { userJid: '222@s.whatsapp.net', playedTimestamp: Date.now() } });
  state = Receipts.receiptFor(UID, JID, 'G1');
  assert.equal(state.played, 1);
  assert.equal(state.label, 'played');
  // نفس العضو لا يُحسب مرتين
  assert.equal(state.delivered, 2);
});

test('snapshot يُرجع إيصالات الرسائل المطلوبة فقط', () => {
  withChatEvents();
  Receipts.noteStatus({ uid: UID, jid: JID, id: 'X', status: 3 });
  const out = Receipts.snapshot(UID, JID, ['X', 'missing']);
  assert.deepEqual(Object.keys(out), ['X']);
  assert.equal(out.X.label, 'read');
});

test('attachReceipts يوصّل المستمعين مرة واحدة ويستقبل الحدثين', () => {
  const ev = new EventEmitter();
  const sock = { ev };
  assert.equal(Receipts.attachReceipts(sock, UID), true);
  assert.equal(Receipts.attachReceipts(sock, UID), false, 'لا يتكرر المستمع عند إعادة الربط');
  ev.emit('messages.update', [{ key: { id: 'S1', remoteJid: JID }, update: { status: 2 } }]);
  ev.emit('message-receipt.update', [{ key: { id: 'S1', remoteJid: JID }, receipt: { userJid: '333@s.whatsapp.net', readTimestamp: 1 } }]);
  const state = Receipts.receiptFor(UID, JID, 'S1');
  assert.equal(state.ack, 3);
  assert.equal(state.read, 1);
  const stats = Receipts.stats_();
  assert.equal(stats.statusUpdates, 1);
  assert.equal(stats.receipts, 1);
});

test('إدخال ناقص لا يرمي ولا يسجّل شيئاً', () => {
  assert.equal(Receipts.noteStatus({ id: 'x' }), null);
  assert.equal(Receipts.noteReceipt({ uid: UID, jid: JID, id: 'y' }), null);
  assert.equal(Receipts.receiptFor(UID, JID, 'x'), null);
  assert.deepEqual(Receipts.snapshot(UID, JID, []), {});
});

test('البوت يسمع message-receipt.update فعلاً (توصيل في الباندل)', () => {
  const index = readFileSync(new URL('../../dist/index.mjs', import.meta.url), 'utf8');
  assert.match(index, /import \* as _receiptsMod from "\.\/lib\/receipts\.mjs";/);
  assert.match(index, /_receiptsMod\.attachReceipts\(sock, String\(userId\)\)/);
  const module = readFileSync(new URL('../../dist/lib/receipts.mjs', import.meta.url), 'utf8');
  assert.match(module, /message-receipt\.update/);
  assert.match(module, /messages\.update/);
});

test('الويب آب يبثّ الإيصال لحظياً ويُرفقه بالسجل', () => {
  const web = readFileSync(new URL('../../dist/webapp.mjs', import.meta.url), 'utf8');
  assert.match(web, /events\.on\("receipt"/);
  assert.match(web, /type: "receipt"/);
  assert.match(web, /Receipts\.snapshot\(uid, jid/);
  assert.match(web, /app\.get\("\/hacker-bg\.jpg"/);
});

test('الواجهة: طابع هاكر + علامات صح من الإيصالات + بطاقة تملأ الشاشة', () => {
  const ui = readFileSync(new URL('../../public/group-chat-web.js', import.meta.url), 'utf8');
  // خلفية هكر وألوان
  assert.match(ui, /\/hacker-bg\.jpg/);
  assert.match(ui, /--blood:#ff2038/);
  assert.match(ui, /--acid:#8bff3d/);
  // علامات الصح من الإيصالات لا من قيمة ثابتة
  assert.match(ui, /state\.receipts/);
  assert.match(ui, /ack >= 3 \? 'read'/);
  assert.match(ui, /قرأ '/);
  // البطاقة تملأ الشاشة
  // [GROUP-PROFILE v8.59.0] صار للبطاقة عنصر ثانٍ (بروفايل المجموعة) بنفس الثيم
  assert.match(ui, /#hck-member,#hck-group,#hck-chatopts\{position:fixed;inset:0/);
  // البطاقة تُفتح بالاسم وبالضغط المطوّل
  assert.match(ui, /data-member=/);
  assert.match(ui, /longPress/);
});
