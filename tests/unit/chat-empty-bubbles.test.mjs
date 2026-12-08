import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  _resetChatLog,
  recordMessage,
  listMessages,
} from '../../dist/lib/chat-log.mjs';

const JID = '120363000000000001@g.us';
const SOCK = { user: { id: '249960506662@s.whatsapp.net' } };
const TS = () => Math.floor(Date.now() / 1000);
let uidn = 0;
const fresh = () => { _resetChatLog(); return 'u' + (++uidn); };
const msgs = (uid) => listMessages(uid, JID, 50);

test('a message with no text is not rendered as a plain text bubble', () => {
  const uid = fresh();
  recordMessage(uid, JID, {
    key: { id: 'A1', remoteJid: JID, fromMe: true },
    message: { extendedTextMessage: { text: '' } },
    messageTimestamp: TS(),
  }, { sock: SOCK });
  const [m] = msgs(uid);
  assert.equal(m.text, '');
  assert.notEqual(m.type, 'text', 'فارغ مُصنَّف كنص ⇒ فقاعة فارغة');
  assert.equal(m.silent, true, 'يجب وسمه كحدث غير مرئي');
});

test('an ACK update never creates a second empty bubble', () => {
  const uid = fresh();
  recordMessage(uid, JID, {
    key: { id: 'B1', remoteJid: JID, fromMe: true },
    message: { conversation: 'رسالة حقيقية' },
    messageTimestamp: TS(),
  }, { sock: SOCK });
  assert.equal(msgs(uid).length, 1);
  // تحديث ACK لنفس المعرّف (كما يرسله واتساب)
  recordMessage(uid, JID, {
    key: { id: 'B1', remoteJid: JID, fromMe: true }, status: 3, messageTimestamp: TS(),
  }, { sock: SOCK });
  const after = msgs(uid);
  assert.equal(after.length, 1, 'ACK أضاف فقاعة فارغة');
  assert.equal(after[0].text, 'رسالة حقيقية');
  assert.ok(after[0].ack >= 3, 'القراءة يجب أن تُحدَّث');
});

test('a stub that arrives before the real text is upgraded in place', () => {
  const uid = fresh();
  recordMessage(uid, JID, {
    key: { id: 'C1', remoteJid: JID, fromMe: true }, status: 2, messageTimestamp: TS(),
  }, { sock: SOCK });
  recordMessage(uid, JID, {
    key: { id: 'C1', remoteJid: JID, fromMe: true },
    message: { conversation: 'النص وصل متأخراً' }, messageTimestamp: TS(),
  }, { sock: SOCK });
  const after = msgs(uid);
  assert.equal(after.length, 1);
  assert.equal(after[0].text, 'النص وصل متأخراً');
  assert.equal(after[0].silent, false, 'بعد وصول النص يجب ألا يبقى مخفياً');
});

test('protocol events (context info, sender key) are stored but silent', () => {
  const uid = fresh();
  for (const [id, message] of [
    ['D1', { messageContextInfo: { deviceListMetadata: { deviceListMetadataVersion: 2 } } }],
    ['D2', { senderKeyDistributionMessage: { groupId: JID } }],
  ]) {
    recordMessage(uid, JID, { key: { id, remoteJid: JID }, message, messageTimestamp: TS() }, { sock: SOCK });
  }
  const all = msgs(uid);
  assert.equal(all.length, 2, 'الأحداث تُحفظ (مهمة لـ«تمت المشاهدة»)');
  assert.ok(all.every((m) => m.silent === true), 'لكنها لا تُعرض كفقاعات');
});

test('real messages and media never get the silent flag', () => {
  const uid = fresh();
  recordMessage(uid, JID, {
    key: { id: 'E1', remoteJid: JID }, message: { conversation: 'مرحبا' }, messageTimestamp: TS(),
  }, { sock: SOCK });
  recordMessage(uid, JID, {
    key: { id: 'E2', remoteJid: JID },
    message: { imageMessage: { mimetype: 'image/jpeg', caption: '', fileLength: 100 } },
    messageTimestamp: TS(),
  }, { sock: SOCK });
  const all = msgs(uid);
  assert.equal(all.length, 2);
  assert.equal(all[0].silent, false);
  assert.equal(all[1].silent, false, 'صورة بلا تعليق ليست حدثاً مخفياً');
  assert.equal(all[1].hasMedia, true);
});

test('guard: UI hides silent events by default and offers a toggle', async () => {
  const fs = await import('node:fs/promises');
  const ui = await fs.readFile(new URL('../../public/group-chat-web.js', import.meta.url), 'utf8');
  assert.match(ui, /showSilent: false/, 'الحالة الافتراضية يجب أن تكون الإخفاء');
  assert.match(ui, /isSilentEvent/, 'لا يوجد فلتر للأحداث المخفية');
  assert.match(ui, /hck-showhidden/, 'لا يوجد زر لإظهار الأحداث المخفية');
  assert.match(ui, /state\.messages\.filter\(\(m\) => !isSilentEvent\(m\)\)/, 'الفلتر غير مطبَّق على القائمة');
});
