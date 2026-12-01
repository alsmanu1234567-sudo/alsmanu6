import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as chatLog from '../../dist/lib/chat-log.mjs';

const UID = `group-text-${Date.now()}`;
const JID = '120363000000000777@g.us';

function rawMsg(id, message, extra = {}) {
  return { key: { id, remoteJid: JID, fromMe: false, ...extra }, message };
}

test.beforeEach(() => chatLog._resetChatLog());

test('group chat records text messages and ignores media-only messages', () => {
  chatLog.recordMessage(UID, JID, rawMsg('text-1', { conversation: 'رسالة نصية' }));
  chatLog.recordMessage(UID, JID, rawMsg('image-1', { imageMessage: { mimetype: 'image/jpeg', fileLength: 12 } }));
  const list = chatLog.listMessages(UID, JID, 10);
  assert.equal(list.length, 1);
  assert.equal(list[0].type, 'text');
  assert.equal(list[0].text, 'رسالة نصية');
  assert.equal('hasMedia' in list[0], false);
  assert.equal('raw' in list[0], false);
});

test('nested text and reply context stay available without retaining the original payload', () => {
  chatLog.recordMessage(UID, JID, rawMsg('quoted', { conversation: 'النص المقتبس' }));
  chatLog.recordMessage(UID, JID, rawMsg('reply', {
    extendedTextMessage: {
      text: 'رد نصي',
      contextInfo: { stanzaId: 'quoted', quotedMessage: { conversation: 'النص المقتبس' } },
    },
  }));
  const entry = chatLog.listMessages(UID, JID, 10).find((item) => item.id === 'reply');
  assert.equal(entry.replyTo, 'quoted');
  assert.equal(entry.replyPreview, 'النص المقتبس');
  const full = chatLog.getMessage(UID, JID, 'reply');
  assert.equal(full.raw.message.conversation, 'رد نصي');
  assert.deepEqual(Object.keys(full.raw.message), ['conversation']);
});

test('acknowledgements and socket selection work for group records', () => {
  const sock = { user: { id: '249111:2@s.whatsapp.net' } };
  chatLog.recordMessage(UID, JID, rawMsg('out-1', { conversation: 'إلى المجموعة' }, { fromMe: true, status: 1 }), { sock, groupName: 'مجموعة الاختبار' });
  assert.equal(chatLog.groupInfo(UID, JID).name, 'مجموعة الاختبار');
  assert.equal(chatLog.sockFor(UID, JID, '249111'), sock);
  assert.equal(chatLog.setAck(UID, JID, 'out-1', 3), true);
  assert.equal(chatLog.listMessages(UID, JID, 10)[0].ack, 3);
});

test('group chat UI is text/reply/member only', () => {
  const src = readFileSync(new URL('../../public/group-chat-web.js', import.meta.url), 'utf8');
  assert.match(src, /api\/wa\/chat\/messages/);
  assert.match(src, /api\/wa\/chat\/send/);
  assert.match(src, /api\/wa\/chat\/member/);
  assert.doesNotMatch(src, /send-media|chat\/media|selftest|MediaRecorder|view-once|uploadFile|gcw-pic|gcw-mic/);
});

test('webapp exposes only the text chat routes and passes ChatUI its object contract', () => {
  const src = readFileSync(new URL('../../dist/webapp.mjs', import.meta.url), 'utf8');
  assert.match(src, /\/api\/wa\/chat\/messages/);
  assert.match(src, /\/api\/wa\/chat\/send/);
  assert.match(src, /ChatUI\.open\(\{[\s\S]*jid:/);
  assert.doesNotMatch(src, /ChatUI\.open\(groupId,/);
  assert.doesNotMatch(src, /\/api\/wa\/chat\/send-media|\/api\/wa\/chat\/media|\/api\/wa\/chat\/selftest/);
});
