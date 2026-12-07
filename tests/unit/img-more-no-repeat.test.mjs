// v8.92.0 — «المزيد» يجب أن يجيب صوراً جديدة مختلفة، لا يعيد نفس الثلاث.
// الدرس: تعليم كل نتائج البحث (150) كـ«مرئي» كان يستنزف البركة فتكون كل
// ضغطة لاحقة بلا جديد. الحل: علّم المُرسَل فقط، وأبقِ الباقي في بركة الجلسة.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as IB from '../../services/img-buttons.mjs';

// يحاكي منطق dist/index.mjs بعد الإصلاح
function makeRunner(found) {
  const session = IB.openSession({ jid: 'g@g.us', senderJid: '@owner', query: 'cat' });
  session.pool = found.filter((u) => !session.seen.has(u));
  const sent = [];
  const send = (n) => {
    const fresh = session.pool.filter((u) => !session.seen.has(u));
    const out = fresh.slice(0, n);
    for (const u of out) { session.seen.add(u); sent.push(u); }
    session.pool = session.pool.filter((u) => !session.seen.has(u));
    return out;
  };
  return { session, sent, send };
}

const POOL = Array.from({ length: 60 }, (_, i) => `https://img.example/${i}.jpg`);

test('تعليم المُرسَل فقط يترك بقية البركة متاحة', () => {
  const { session, send } = makeRunner(POOL);
  assert.equal(session.pool.length, 60, 'البركة تبدأ كاملة');
  send(3);
  assert.equal(session.seen.size, 3, '٣ فقط عُلِّمت كمرئية لا ٦٠');
  assert.equal(session.pool.length, 57, '٥٧ باقية لـ«المزيد»');
});

test('٦ ضغطات متتالية: ١٨ صورة كلها فريدة', () => {
  const { sent, send } = makeRunner(POOL);
  send(3);
  for (let i = 0; i < 5; i++) send(3);
  assert.equal(sent.length, 18);
  assert.equal(new Set(sent).size, 18, 'لا تكرار إطلاقاً');
});

test('«المزيد» لا يعيد الثلاث الأولى أبداً', () => {
  const { sent, send } = makeRunner(POOL);
  const first = send(3);
  const second = send(3);
  for (const u of second) assert.ok(!first.includes(u), `تكرار: ${u}`);
  assert.equal(new Set(sent).size, 6);
});

test('كل دفعة جديدة كلها صور لم تُرسل قبلها', () => {
  const { sent, send } = makeRunner(POOL);
  for (let i = 0; i < 8; i++) {
    const before = new Set(sent);
    const batch = send(3);
    for (const u of batch) assert.ok(!before.has(u), `صورة قديمة عادت: ${u}`);
  }
  assert.equal(new Set(sent).size, sent.length);
});

test('عند نفاد البركة يبحث من جديد ويضيف للبركة لا يستبدلها', () => {
  const { session, send } = makeRunner(POOL.slice(0, 3));
  send(3);
  assert.equal(session.pool.length, 0, 'البركة استُنفدت');
  // محاكاة البحث الجديد: يُضاف إلى البركة
  const more = ['https://new.example/a.jpg', 'https://new.example/b.jpg'];
  session.pool = [...session.pool, ...more];
  const out = send(2);
  assert.deepEqual(out, more, 'جاء بصور جديدة من البحث');
});

test('البركة تنقص بمقدار المُرسل فقط', () => {
  const { session, send } = makeRunner(POOL);
  let prev = session.pool.length;
  for (let i = 0; i < 4; i++) {
    const out = send(3);
    assert.equal(session.pool.length, prev - out.length);
    prev = session.pool.length;
  }
});
