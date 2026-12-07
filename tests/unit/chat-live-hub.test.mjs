// tests/unit/chat-live-hub.test.mjs — [LIVE-HUB v8.55.0]
// يثبت الخصائص الثلاث التي تمنع «الرسالة ما تجي فوراً»:
//   ① تسلسل + مخزن حلقي ⇒ إعادة ما فات بلا فجوة (Last-Event-ID / since)
//   ② مطابقة بمجموعة أسماء ⇒ لا تُسقَط رسالة بسبب اختلاف مُعرّف المستخدم
//   ③ long-poll يُرجع فور وصول الحدث ولا يحجب عند المهلة
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveHub, makeSameBucket } from '../../dist/lib/chat-live.mjs';

const JID = '120363430195644002@g.us';
const entry = (id, text) => ({ id, jid: JID, type: 'text', text, ts: Date.now() });

test('كل حدث يأخذ تسلسلاً متزايداً ويُحفظ في المخزن الحلقي', () => {
  const hub = createLiveHub({ max: 50 });
  const a = hub.push({ kind: 'message', uid: '1', jid: JID, message: entry('m1', 'أولى') });
  const b = hub.push({ kind: 'message', uid: '1', jid: JID, message: entry('m2', 'ثانية') });
  assert.equal(a.seq, 1);
  assert.equal(b.seq, 2);
  assert.equal(hub.seq, 2);
  assert.equal(hub.since(0).length, 2);
  assert.equal(hub.since(1).length, 1, 'since يقتطع ما رآه العميل');
  assert.equal(hub.since(1)[0].message.id, 'm2');
});

test('إعادة الاتصال بـsince تعيد ما فات بالترتيب وبلا تكرار', () => {
  const hub = createLiveHub();
  for (let i = 1; i <= 5; i += 1) hub.push({ kind: 'message', uid: 'u', jid: JID, message: entry('m' + i, 'ن' + i) });
  const missed = hub.since(2).map((event) => event.message.id);
  assert.deepEqual(missed, ['m3', 'm4', 'm5']);
  // تشغيل الإعادة مرتين لا يضاعف: المخزن للقراءة فقط، والتسلسل هو الفاصل
  assert.deepEqual(hub.since(3).map((event) => event.seq), [4, 5]);
});

test('المخزن الحلقي يحترم الحد الأقصى فلا تتضخم الرام', () => {
  const hub = createLiveHub({ max: 50 });
  for (let i = 0; i < 120; i += 1) hub.push({ kind: 'message', uid: 'u', jid: JID, message: entry('m' + i, 'نص') });
  const snap = hub.snapshot();
  assert.equal(snap.size, 50);
  assert.equal(snap.seq, 120, 'التسلسل لا يعود للصفر');
  assert.equal(hub.since(70).length, 50);
  assert.equal(hub.since(70)[0].seq, 71);
});

test('long-poll يُرجع فوراً عند وصول الرسالة (لا ينتظر المهلة)', async () => {
  const hub = createLiveHub();
  const started = Date.now();
  const pending = hub.wait({ after: 0, match: (event) => event.jid === JID, timeoutMs: 5000 });
  setTimeout(() => hub.push({ kind: 'message', uid: 'u', jid: JID, message: entry('late', 'وصلت') }), 40);
  const out = await pending;
  assert.equal(out.timedOut, false);
  assert.equal(out.events.length, 1);
  assert.equal(out.events[0].message.id, 'late');
  assert.ok(Date.now() - started < 1000, 'يجب أن يعود عند وصول الحدث لا عند المهلة');
});

test('long-poll لا يعلّق بلا نهاية: يعود timedOut عند انتهاء المهلة', async () => {
  const hub = createLiveHub();
  const out = await hub.wait({ after: 0, match: () => true, timeoutMs: 1000 });
  assert.equal(out.timedOut, true);
  assert.deepEqual(out.events, []);
  assert.equal(hub.snapshot().timedOut, 1);
});

test('long-poll يُرجع ما فات مباشرة إذا كان التسلسل قد مضى', async () => {
  const hub = createLiveHub();
  hub.push({ kind: 'message', uid: 'u', jid: JID, message: entry('x1', 'أ') });
  hub.push({ kind: 'message', uid: 'u', jid: JID, message: entry('x2', 'ب') });
  const out = await hub.wait({ after: 1, match: () => true, timeoutMs: 3000 });
  assert.equal(out.timedOut, false);
  assert.deepEqual(out.events.map((event) => event.message.id), ['x2']);
});

test('الاشتراك الحي يوصل المطابق فقط ويُلغى بنظافة', () => {
  const hub = createLiveHub();
  const got = [];
  const sub = hub.subscribe((event) => event.jid === JID, (event) => got.push(event.message.id));
  hub.push({ kind: 'message', uid: 'u', jid: JID, message: entry('in', 'داخل') });
  hub.push({ kind: 'message', uid: 'u', jid: '121212121212121212@g.us', message: entry('other', 'خارج') });
  assert.deepEqual(got, ['in']);
  sub.unsubscribe();
  hub.push({ kind: 'message', uid: 'u', jid: JID, message: entry('after', 'بعد') });
  assert.deepEqual(got, ['in'], 'بعد الإلغاء لا تُسلَّم أحداث');
});

test('مطابقة المُعرّف تتحمّل اختلاف مُعرّف البوت ومُعرّف تيليجرام', () => {
  // الوضع الحقيقي: البوت يكتب بـuserId داخلي، والويب يقرأ بمُعرّف المالك
  const canon = (uid) => (String(uid).startsWith('7428421245') ? '7428421245' : String(uid));
  const same = makeSameBucket(canon, ['7428421245']);

  assert.equal(same('7428421245', '7428421245'), true);
  assert.equal(same('7428421245:12@s.whatsapp.net', '7428421245'), true, 'مُعرّف سوكت يُوحَّد إلى المالك');
  assert.equal(same(7428421245, '7428421245'), true, 'number مقابل string');
  assert.equal(same('999', '7428421245'), true, 'كلاهما ينتمي لبكت المالك الواحد في هذا البوت');

  const strict = makeSameBucket((uid) => String(uid), []);
  assert.equal(strict('111', '222'), false, 'بلا مُعرّف مالك لا تُخلط الحسابات');
  assert.equal(strict('111', '111'), true);
});

test('حدث لرسالة عضو يُسلَّم للمشترك رغم اختلاف شكل المُعرّف', async () => {
  const hub = createLiveHub();
  const canon = (uid) => (String(uid).includes('@') ? '7428421245' : String(uid));
  const same = makeSameBucket(canon, ['7428421245']);
  const subscriberUid = '7428421245';
  const match = (event) => event.jid === JID && same(event.uid, subscriberUid);

  const pending = hub.wait({ after: 0, match, timeoutMs: 3000 });
  // البوت سجّل الرسالة بمُعرّف السوكت، والويب مشترك بمُعرّف تيليجرام
  setTimeout(() => hub.push({ kind: 'message', uid: '7428421245:9@s.whatsapp.net', jid: JID, message: entry('member', 'رسالة عضو') }), 20);
  const out = await pending;
  assert.equal(out.timedOut, false, 'كانت هذه هي الحالة التي تُسقِط رسائل الأعضاء بصمت');
  assert.equal(out.events[0].message.text, 'رسالة عضو');
});
