#!/usr/bin/env node
// tests/integration/status-privacy.mjs — [STATUS-PRIVACY v8.95.4]
// يتحقق من تصحيح منطق النشر: واتساب لا يسمح باختيار أفراد لكل حالة،
// و`statusJidList` يُضيف ولا يقيّد ⇒ لا يُرسل إلا كقائمة استثناء (deny).
import assert from 'node:assert/strict';

const ROOT = join(import.meta.dirname, '..', '..');
const { createStatusService } = await import(join(ROOT, 'services', 'status-service.mjs'));
import { join } from 'node:path';

let pass = 0;
const ok = (l) => { console.log(`  ✅ ${l}`); pass++; };

function makeHarness({ statusPrivacy = 'contacts' } = {}) {
  const sent = [];
  const iq = [];
  const user = { statusAudience: null, statusHistory: [] };
  const sock = {
    user: { id: '249900000000:12@s.whatsapp.net' },
    __statusContacts: ['249911111111@s.whatsapp.net', '249922222222@s.whatsapp.net'],
    contacts: {},
    sendMessage: async (jid, content, opts) => { sent.push({ jid, content, opts }); return { key: { id: 'msg1' } }; },
    fetchPrivacySettings: async () => ({ status: statusPrivacy }),
    updateStatusPrivacy: async (v) => { iq.push({ kind: 'helper', value: v }); },
    query: async (node) => { iq.push({ kind: 'iq', node }); return {}; },
  };
  const svc = createStatusService({
    getUser: () => user,
    saveUser: (uid, patch) => Object.assign(user, patch),
    inMemoryDB: { sessions: new Map([['u1', sock]]) },
    getContacts: () => [],
    getBot: () => null,
    downloadStatus: null,
  });
  return { svc, sent, iq, user, sock };
}

// ① قراءة الخصوصية الحقيقية
{
  const { svc } = makeHarness({ statusPrivacy: 'contacts' });
  const pv = await svc.privacy('u1');
  assert.equal(pv.connected, true);
  assert.equal(pv.mode, 'contacts');
  assert.equal(pv.label, 'جهات الاتصال');
  assert.ok(pv.modes.length >= 4, 'يجب عرض الأوضاع الأربعة الحقيقية');
  assert.equal(pv.modes.some((m) => m.mode === 'contact_blacklist'), true);
  ok('يقرأ وضع خصوصية الحالة من واتساب (لا «جمهور» وهمي)');
}

// ② تغيير الوضع البسيط يستخدم مساعد Baileys
{
  const { svc, iq } = makeHarness();
  const r = await svc.setPrivacy('u1', { mode: 'all' });
  assert.equal(r.ok, true);
  assert.deepEqual(iq[0], { kind: 'helper', value: 'all' });
  ok('وضع «الجميع» يُطبَّق على الحساب فعلياً');
}

// ③ قائمة الاستثناء تُرسل كـ deny في IQ خصوصية
{
  const { svc, iq, user } = makeHarness();
  const r = await svc.setPrivacy('u1', { mode: 'contact_blacklist', excludeJids: ['249911111111@s.whatsapp.net'] });
  assert.equal(r.excluded, 1);
  const node = iq[0].node;
  assert.equal(node.attrs.xmlns, 'privacy');
  assert.equal(node.attrs.type, 'set');
  const cat = node.content[0].content[0];
  assert.equal(cat.attrs.name, 'status');
  assert.equal(cat.attrs.value, 'contact_blacklist');
  assert.deepEqual(cat.content, [{ tag: 'user', attrs: { jid: '249911111111@s.whatsapp.net', action: 'deny' } }]);
  assert.equal(user.statusAudience.jids.length, 1, 'تُحفظ القائمة محلياً للعرض');
  ok('الاستثناءات تُرسل كـ action=deny داخل IQ الخصوصية');
}

// ④ لا استثناءات محفوظة ⇒ statusJidList لا يُرسل (لا توسيع للنشر)
{
  const { svc, sent, user } = makeHarness();
  await svc.publish('u1', { type: 'text', text: 'مرحباً' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, 'status@broadcast');
  assert.equal(sent[0].opts.statusJidList, undefined, 'بدون قائمة استثناء لا نضيف مستلمين');
  assert.equal(sent[0].opts.broadcast, true);
  assert.equal(user.statusHistory[0].excluded, false);
  ok('بلا استثناءات: لا statusJidList (الحالة تتبع الخصوصية فقط)');
}

// ⑤ مع استثناءات ⇒ تُرسل كقائمة والعلم يوضّح أنها استثناء لا جمهور
{
  const { svc, sent, user } = makeHarness();
  user.statusAudience = { account: '249900000000', jids: ['249922222222@s.whatsapp.net'] };
  const r = await svc.publish('u1', { type: 'text', text: 'خاص' });
  assert.deepEqual(sent[0].opts.statusJidList, ['249922222222@s.whatsapp.net']);
  assert.equal(r.excluded, true);
  assert.equal(r.recipients, 1);
  assert.match(String(r.scope), /خصوصية/);
  ok('مع استثناءات: تُرسل كقائمة استثناء ويُبلَّغ بالحقيقة');
}

// ⑥ وضع غير صالح يُرفض
{
  const { svc } = makeHarness();
  await assert.rejects(() => svc.setPrivacy('u1', { mode: 'friends' }), /وضع خصوصية صالح/);
  ok('يرفض وضعاً غير موجود بدل تمريره أعمى');
}

// ⑦ فشل شبكة في الاستثناءات ⇒ رسالة توجيه واضحة
{
  const { svc, sock } = makeHarness();
  sock.query = async () => { throw Error('network'); };
  await assert.rejects(
    () => svc.setPrivacy('u1', { mode: 'contact_blacklist', excludeJids: ['249911111111@s.whatsapp.net'] }),
    /الخصوصية ← الحالة/,
  );
  ok('فشل القائمة يشرح البديل اليدوي في واتساب');
}

console.log(`\n✅ ${pass}/7 اختبارات خصوصية الحالة`);
