#!/usr/bin/env node
// tests/integration/status-contacts-verify.mjs — [STATUS-CONTACTS v8.95.5]
// ① مصدر واحد لجهات الاتصال: ما تراه في الواجهة = ما يُطبَّق فعلاً
// ② تحقق فعلي من النشر (ack من واتساب) لا مجرد ردّ محلي
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const { createStatusService } = await import(join(ROOT, 'services', 'status-service.mjs'));

let pass = 0;
const ok = (l) => { console.log(`  ✅ ${l}`); pass++; };

function harness({ chatContacts = [], phoneContacts = {}, eventsContacts = [] } = {}) {
  const sent = [];
  const ev = new EventEmitter(); ev.setMaxListeners(50);
  const sock = {
    user: { id: '249900000000:12@s.whatsapp.net' },
    contacts: phoneContacts,
    __statusContacts: eventsContacts,
    ev,
    sendMessage: async (jid, content, opts) => { sent.push({ jid, content, opts }); return { key: { id: 'MID-1' } }; },
    fetchPrivacySettings: async () => ({ status: 'contacts' }),
    updateStatusPrivacy: async () => {},
    query: async () => ({}),
  };
  const user = { statusHistory: [], statusAudience: null };
  const svc = createStatusService({
    getUser: () => user,
    saveUser: (u, p) => Object.assign(user, p),
    inMemoryDB: { sessions: new Map([['u1', sock]]) },
    getContacts: () => chatContacts,
    getBot: () => null,
    downloadStatus: null,
  });
  return { svc, sent, ev, user, sock };
}

// ── ① دفتر الهاتف + المحادثات + الأحداث تندمج في قائمة واحدة ──
{
  const { svc } = harness({
    phoneContacts: {
      '249911111111@s.whatsapp.net': { name: 'أحمد', notify: 'Ahmed' },
      '249922222222@s.whatsapp.net': { name: 'سارة' },
    },
    chatContacts: [{ jid: '249933333333@s.whatsapp.net', name: 'خالد (راسل البوت)' }],
    eventsContacts: ['249944444444@s.whatsapp.net'],
  });
  const ov = svc.overview('u1');
  const jids = ov.contacts.map((c) => c.jid.split('@')[0]).sort();
  assert.deepEqual(jids, ['249911111111', '249922222222', '249933333333', '249944444444']);
  assert.equal(ov.contacts.find((c) => c.jid.includes('249911111111')).name, 'أحمد');
  assert.equal(ov.contactsMeta.total, 4);
  assert.equal(ov.contactsMeta.phone, 2);
  assert.equal(ov.contactsMeta.chat, 1);   // خالد من المحادثات
  assert.equal(ov.contactsMeta.events, 1); // من أحداث واتساب
  ok('جهات الاتصال تُجمع من الهاتف + المحادثات + الأحداث في قائمة واحدة');
}

// ── ② نفس المصدر للنشر: لا فرق بين ما تراه وما يُطبَّق ──
{
  const { svc, sent } = harness({
    phoneContacts: { '249911111111@s.whatsapp.net': { name: 'أحمد' } },
    chatContacts: [{ jid: '249933333333@s.whatsapp.net', name: 'خالد' }],
  });
  const ov = svc.overview('u1');
  await svc.publish('u1', { type: 'text', text: 'اختبار' });
  assert.ok(sent.length === 1);
  assert.equal(ov.contacts.length, 2, 'الواجهة تعرض مصدرين مدمجين');
  ok('قائمة الواجهة هي نفسها قائمة النشر (لا مصدرين متعارضين)');
}

// ── ③ المجموعات لا تدخل قائمة الحالات ──
{
  const { svc } = harness({
    phoneContacts: { '120363000000000001@g.us': { name: 'مجموعة' }, '249911111111@s.whatsapp.net': { name: 'أحمد' } },
  });
  const ov = svc.overview('u1');
  assert.equal(ov.contacts.length, 1);
  assert.equal(ov.contacts[0].name, 'أحمد');
  ok('تُستثنى المجموعات من قائمة جهات الحالة');
}

// ── ④ التحقق: ack >= 2 يعني واتساب استلم ──
{
  const h = harness();
  const p2 = h.svc.verifyPublish('u1', 'MID-1', { waitMs: 900 });
  setTimeout(() => h.ev.emit('messages.update', [
    { key: { remoteJid: 'status@broadcast', id: 'MID-1' }, update: { status: 2 } },
  ]), 120);
  const v = await p2;
  assert.equal(v.accepted, true);
  assert.equal(v.ack, 2);
  assert.equal(v.delivered, true);
  ok('التحقق يقرأ ack من واتساب (2 = استلم الخادم)');
}

// ── ⑤ لا ack خلال النافذة ⇒ لا ندّعي النجاح ──
{
  const { svc } = harness();
  const v = await svc.verifyPublish('u1', 'MID-2', { waitMs: 300 });
  assert.equal(v.accepted, true);
  assert.equal(v.delivered, false);
  assert.equal(v.ack, null);
  ok('بلا تأكيد: delivered=false (لا ادّعاء كاذب)');
}

// ── ⑥ publishWeb يرفق التحقق تلقائياً ──
{
  const h = harness({ phoneContacts: { '249911111111@s.whatsapp.net': { name: 'أحمد' } } });
  const p = h.svc.publishWeb('u1', { type: 'text', text: 'مرحبا', verifyWaitMs: 900 });
  setTimeout(() => h.ev.emit('messages.update', [
    { key: { remoteJid: 'status@broadcast', id: 'MID-1' }, update: { status: 3 } },
  ]), 150);
  const r = await p;
  assert.ok(r.verification, 'يجب إرجاع حقل verification');
  assert.equal(r.verification.ack, 3);
  assert.equal(r.verification.delivered, true);
  assert.equal(r.messageId, 'MID-1');
  ok('publishWeb يعيد نتيجة تحقق حقيقية مع messageId');
}

// ── ⑦ verify:false يتخطى التحقق (للنشر السريع) ──
{
  const h = harness({ phoneContacts: { '249911111111@s.whatsapp.net': { name: 'أحمد' } } });
  const r = await h.svc.publishWeb('u1', { type: 'text', text: 'سريع', verify: false });
  assert.equal(r.verification, null);
  assert.equal(h.sent.length, 1);
  ok('يمكن تعطيل التحقق عند الحاجة (لا تعليق للنشر)');
}

console.log(`\n✅ ${pass}/7 اختبارات جهات الاتصال والتحقق من النشر`);
