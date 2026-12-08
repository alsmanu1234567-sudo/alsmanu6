// v8.92.2 — الدورة الكاملة: قاعدة تحويل ← نسخة احتياطية ← استعادة
//
// العطل الحقيقي: `portableForwarding` كان يقرأ `raw.destination` فقط،
// والكود الحقيقي يكتب **`destinations[]`** (v8.85.0 متعدد الوجهات) ويكتب
// `destination` كحقل توافق. النتيجة: كل قاعدة حديثة تُسقَط بصمت من **كل**
// نسخة احتياطية ⇒ القسم يبدو «محذوفاً» عند الاستعادة.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, restoreSnapshot, ALL_AREAS } from '../../services/developer/settings-backup.mjs';

const UID = '7428421245';
const G1 = '120363198765432100@g.us';
const G2 = '120363198765432200@g.us';

const makeSnap = (rules, groups = []) => buildSnapshot({
  userIds: [UID],
  areas: ALL_AREAS,
  getUser: () => ({ ownerUid: UID }),
  getReplies: () => [],
  getGuard: () => null,
  getForwarding: () => ({ rules, groups, channels: [] }),
});

test('① قاعدة بالشكل الحديث (destinations[]) تُحفظ في النسخة', () => {
  const snap = makeSnap([{ id: 'r1', name: 'قناتي ← مجموعتي', sources: ['1@newsletter'], destinations: [G1] }]);
  const f = snap.users[UID]?.forwarding;
  assert.ok(f, 'قسم التحويلات يجب أن يوجد');
  assert.equal(f.rules.length, 1);
});

test('② قاعدة متعددة الوجهات تحفظ كل الوجهات لا الأولى فقط', () => {
  const snap = makeSnap([{ id: 'r2', sources: ['1@newsletter'], destinations: [G1, G2], destination: G1 }]);
  const rule = snap.users[UID].forwarding.rules[0];
  assert.deepEqual(rule.destinations, [G1, G2]);
});

test('③ الحقل القديم destination وحده ما زال يعمل', () => {
  const snap = makeSnap([{ id: 'r3', sources: [G1], destination: G2 }]);
  assert.equal(snap.users[UID].forwarding.rules.length, 1);
});

test('④ مصدر مجموعة @g.us ومصدر قناة @newsletter — كلاهما مقبول', () => {
  for (const src of [G1, '12036399@newsletter', '966501234567@s.whatsapp.net']) {
    const snap = makeSnap([{ sources: [src], destinations: [G1] }]);
    assert.equal(snap.users[UID]?.forwarding?.rules?.length, 1, `المصدر ${src} يجب أن يُقبل`);
  }
});

test('⑤ قاعدة بلا وجهة صالحة تُرفض (لا قاعدة مشوّهة)', () => {
  const snap = makeSnap([{ sources: [G1], destinations: ['غير-صالح'] }]);
  assert.equal(snap.users[UID]?.forwarding, undefined, 'لا قسم تحويلات أصلاً');
});

test('⑥ الاستعادة تصل إلى importForwarding بالقواعد والمجموعات', () => {
  const snap = makeSnap([{ id: 'r4', sources: ['1@newsletter'], destinations: [G1] }], [{ id: G1, name: 'مجموعتي' }]);
  let got = null;
  const report = restoreSnapshot(snap, {
    getUser: () => ({ ownerUid: UID }),
    saveUser: () => {},
    getReplies: () => [],
    setReplies: () => {},
    getGuard: () => null,
    importForwarding: (uid, data, opts) => { got = { uid, data, opts }; return { rules: data.rules?.length || 0, groups: data.groups?.length || 0, channels: 0 }; },
    areas: ALL_AREAS,
    mode: 'merge',
    onlyExistingUsers: false,
  });
  assert.ok(got, 'importForwarding يجب أن تُستدعى');
  assert.equal(got.uid, UID);
  assert.equal(got.data.rules.length, 1);
  assert.equal(got.data.groups.length, 1);
  assert.equal(report.forwarding, 1, 'التقرير يعترف بالقاعدة المستعادة');
});

test('⑦ دورة كاملة: نسخة ثم استعادة تُبقي الوجهتين', () => {
  const snap = makeSnap([{ id: 'r5', sources: ['1@newsletter'], destinations: [G1, G2], destination: G1 }]);
  let restored = null;
  restoreSnapshot(snap, {
    getUser: () => ({ ownerUid: UID }), saveUser: () => {}, getReplies: () => [], setReplies: () => {},
    getGuard: () => null,
    importForwarding: (uid, data) => { restored = data; return { rules: data.rules.length }; },
    areas: ALL_AREAS, mode: 'merge', onlyExistingUsers: false,
  });
  const r = restored.rules[0];
  assert.deepEqual(r.destinations, [G1, G2]);
});

test('⑧ بلا تحويلات ⇒ لا قسم فارغ يُثقل النسخة', () => {
  const snap = makeSnap([]);
  assert.equal(snap.users[UID]?.forwarding, undefined);
});

test('⑨ لا تُصدَّر الملكية ولا أرقام الجلسات مع القواعد', () => {
  const snap = makeSnap([{ id: 'r6', sources: ['1@newsletter'], destinations: [G1], ownerUid: UID, sessionId: 'secret-session' }]);
  const rule = snap.users[UID].forwarding.rules[0];
  assert.equal(rule.ownerUid, undefined, 'ownerUid لا يُصدَّر');
  assert.equal(rule.sessionId, undefined, 'sessionId لا يُصدَّر');
});
