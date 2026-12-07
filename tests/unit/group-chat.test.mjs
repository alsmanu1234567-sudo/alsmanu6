// tests/unit/group-chat.test.mjs — [v8.55.0]
// تعاقد «فتح المحادثة» بعد استعادة الواجهة الكاملة (وسائط + بطاقة عضو + بث حيّ).
// ملاحظة تاريخية: كان هذا الملف يفرض سياسة «سجل نصّي فقط» جاءت من كوميت
// 4f9e694 «Remove retired media and status surfaces» — وقد أُلغيت بأمر صاحب
// المشروع (الواجهة القديمة تعود). لذلك صارت التوقعات هنا تطابق الكود الفعلي:
// كل الرسائل تُسجَّل، والوسائط تُعرض، والبطاقة تُفتح بالضغط على الاسم أو مطوّلاً.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as chatLog from '../../dist/lib/chat-log.mjs';

const UID = `group-text-${Date.now()}`;
const JID = '120363000000000777@g.us';
const nowSec = () => Math.floor(Date.now() / 1000);

function rawMsg(id, message, extra = {}) {
  return { key: { id, remoteJid: JID, fromMe: false, ...extra }, message, messageTimestamp: nowSec() };
}

test.beforeEach(() => chatLog._resetChatLog());

test('يسجّل النص والوسائط معاً ويحجب الحمولة الخام عن الواجهة', () => {
  chatLog.recordMessage(UID, JID, rawMsg('text-1', { conversation: 'رسالة نصية' }));
  chatLog.recordMessage(UID, JID, rawMsg('image-1', { imageMessage: { mimetype: 'image/jpeg', fileLength: 12, mediaKey: 'k' } }));
  const list = chatLog.listMessages(UID, JID, 10);
  assert.equal(list.length, 2, 'الوسائط لا تُهمَل: الواجهة المستعادة تعرضها');
  const text = list.find((item) => item.id === 'text-1');
  const image = list.find((item) => item.id === 'image-1');
  assert.equal(text.type, 'text');
  assert.equal(text.text, 'رسالة نصية');
  assert.equal(image.type, 'image');
  assert.equal(image.hasMedia, true, 'حقل الوسائط مطلوب لبطاقة الوسيط');
  assert.equal('raw' in text, false, 'لا تُرسل الحمولة الخام إلى المتصفح');
  assert.equal('raw' in image, false);
});

test('الاقتباس متاح والحمولة الأصلية محفوظة كي ينجح الردّ من واتساب', () => {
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
  // الاقتباس في Baileys يحتاج الرسالة الأصلية كما وصلت، لا نسخة مسطّحة
  assert.equal(full.raw.message.extendedTextMessage.text, 'رد نصي');
  assert.equal(full.raw.message.extendedTextMessage.contextInfo.stanzaId, 'quoted');
});

test('ack واختيار السوكت يعملان لسجل المجموعة', () => {
  const sock = { user: { id: '249111:2@s.whatsapp.net' } };
  chatLog.recordMessage(UID, JID, rawMsg('out-1', { conversation: 'إلى المجموعة' }, { fromMe: true, status: 1 }), { sock, groupName: 'مجموعة الاختبار' });
  assert.equal(chatLog.groupInfo(UID, JID).name, 'مجموعة الاختبار');
  assert.equal(chatLog.sockFor(UID, JID, '249111'), sock);
  assert.equal(chatLog.setAck(UID, JID, 'out-1', 3), true);
  assert.equal(chatLog.listMessages(UID, JID, 10)[0].ack, 3);
});

test('واجهة الدردشة: وسائط + بطاقة عضو + بثّ لا يضيع رسالة', () => {
  const src = readFileSync(new URL('../../public/group-chat-web.js', import.meta.url), 'utf8');
  // السجل والردّ والبطاقة
  assert.match(src, /api\/wa\/chat\/messages/);
  assert.match(src, /api\/wa\/chat\/send/);
  assert.match(src, /api\/wa\/chat\/member/);
  // الواجهة القديمة المستعادة: وسائط + تسجيل صوتي + فحص + إرسال لتيليجرام
  assert.match(src, /chat\/media/);
  assert.match(src, /MediaRecorder/);
  assert.match(src, /chat\/selftest/);
  assert.match(src, /chat\/to-telegram/);
  assert.match(src, /chat\/send-media/);
  // البطاقة تُفتح بالضغط على الاسم وبالضغط المطوّل
  assert.match(src, /data-member=/);
  assert.match(src, /longPress/);
  // ثلاث قنوات تسليم + مؤشر تسلسل + شبكة أمان since
  assert.match(src, /EventSource/);
  assert.match(src, /chat\/wait/);
  assert.match(src, /since/);
  assert.match(src, /catchUp/);
});

test('الخادم: تسلسل الأحداث + long-poll + since موجودة في webapp', () => {
  const src = readFileSync(new URL('../../dist/webapp.mjs', import.meta.url), 'utf8');
  assert.match(src, /app\.get\("\/api\/wa\/chat\/messages"/);
  assert.match(src, /app\.get\("\/api\/wa\/chat\/stream"/);
  assert.match(src, /app\.get\("\/api\/wa\/chat\/wait"/);
  assert.match(src, /app\.post\("\/api\/wa\/chat\/send"/);
  // عقد الفتح الكائني (سبب عطل الزر سابقاً)
  assert.match(src, /ChatUI\.open\(\{[\s\S]*jid:/);
  assert.doesNotMatch(src, /ChatUI\.open\(groupId,/);
  // لا فجوة: إعادة ما فات عبر Last-Event-ID أو since
  assert.match(src, /last-event-id/);
  assert.match(src, /liveHub/);
  assert.match(src, /sameLiveUid/);
});
