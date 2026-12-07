// tests/unit/wa-auto-join-wiring.test.mjs — [AUTO-JOIN v8.56.0]
// يثبت أن الانضمام التلقائي صار **موصولاً فعلاً** لا مجرد كود مكتوب:
//   ① البوت يستدعي الجسر في مستمع الرسائل، وللرسائل الجديدة فقط (notify)
//   ② الجسر ينفّذ سياسة المحرّك (متوقف/مفعّل/تكرار/حد يومي/طلب انضمام)
//   ③ الويب آب يعرض قسماً حقيقياً بمسارات إعدادات ومعالجة وسجل
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'alsmanu6-auto-join-wiring-'));
process.env.BOT_DATA_DIR = dataDir;
const rt = await import('../../services/wa-auto-join-runtime.mjs?wiring-test=1');
const { patchIndex } = await import('../../bootstrap/auto-join.mjs?wiring-test=1');

test.after(() => rmSync(dataDir, { recursive: true, force: true }));

const OFFER = '120000000000123@g.us';
function fakeSock({ size = 5, approval = false } = {}) {
  const calls = [];
  return {
    calls,
    async groupGetInviteInfo(code) { calls.push(['inspect', code]); return { id: OFFER, subject: 'مجموعة الدعوة', size, joinApproval: approval }; },
    async groupAcceptInvite(code) { calls.push(['join', code]); return OFFER; },
  };
}
const incoming = (text, extra = {}) => ({ key: { id: 'm' + Math.random(), remoteJid: '1@s.whatsapp.net', fromMe: false, ...extra }, message: { conversation: text } });

test.beforeEach(() => { rt.engine._resetAutoJoinForTest(); rt.rememberSock('u-wire', null); });

test('البوت يستدعي الجسر: الاستيراد + الخطّاف داخل مستمع الرسائل', () => {
  const index = readFileSync(new URL('../../dist/index.mjs', import.meta.url), 'utf8');
  assert.match(index, /import \* as _autoJoinRT from "\.\.\/services\/wa-auto-join-runtime\.mjs";/);
  assert.match(index, /_autoJoinRT\.handleIncoming\(\{ uid: userId, sock, msg: m \}\)/);
  // لا انضمام من مزامنة التاريخ: لا بد من شرط notify
  assert.match(index, /if \(type === "notify" && !m\?\.key\?\.fromMe && m\?\.message\)/);
});

test('الترقيع idempotent: تشغيله مرتين لا يضاعف الخطّاف', () => {
  const sample = [
    "import * as _chatLogMod from './lib/chat-log.mjs';   // تعليق قديم",
    '          // ① سجل المحادثة: كل رسالة — بما فيها placeholder/stub',
    '          try { _chatLogMod.recordMessage(userId, jid, m, { sock, groupName: _voGroupSubject(userId, jid) }); } catch { }',
  ].join('\n');
  const first = patchIndex(sample);
  assert.equal(first.changed, true);
  assert.match(first.source, /AUTO_JOIN_PATCH_V1/);
  assert.equal((first.source.match(/_autoJoinRT\.handleIncoming/g) || []).length, 1);
  const second = patchIndex(first.source);
  assert.equal(second.changed, false, 'التشغيل الثاني يجب ألا يغيّر شيئاً');
  assert.equal(second.source, first.source);
});

test('متوقف ⇒ يُسجَّل تخطّي بسبب disabled ولا ينضم', async () => {
  const sock = fakeSock();
  const out = await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('انضموا chat.whatsapp.com/Off111aaa') });
  assert.equal(out.disabled, true);
  assert.equal(out.skipped[0].reasonCode, 'disabled');
  assert.equal(sock.calls.length, 0);
  assert.equal(rt.snapshot('u-wire').counts.skipped, 1);
});

test('مفعّل ⇒ ينضم للرابط مرة واحدة، والتكرار يُتخطّى', async () => {
  rt.engine.saveAutoJoinSettings('u-wire', { enabled: true, dailyLimit: 3 });
  const sock = fakeSock({ size: 7 });
  const out = await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('chat.whatsapp.com/Off111aaa') });
  assert.equal(out.accepted.length, 1);
  assert.equal(out.accepted[0].status, 'joined');
  assert.equal(out.accepted[0].jid, OFFER);
  assert.equal(rt.snapshot('u-wire').hasLiveSocket, true, 'الجسر يحتفظ بالسوكت الحيّ للويب آب');

  const again = await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('chat.whatsapp.com/off111AAA') });
  assert.equal(again.skipped[0].reasonCode, 'alreadySeen');
  assert.deepEqual(sock.calls, [['inspect', 'Off111aaa'], ['join', 'Off111aaa']]);
});

test('الحد اليومي يوقف الانضمام بعد استهلاكه', async () => {
  rt.engine.saveAutoJoinSettings('u-wire', { enabled: true, dailyLimit: 1 });
  const sock = fakeSock();
  await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('chat.whatsapp.com/First1111') });
  const second = await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('chat.whatsapp.com/Second222') });
  assert.equal(second.skipped[0].reasonCode, 'dailyLimit');
  assert.equal(rt.engine.getAutoJoinSettings('u-wire').usedToday, 1);
});

test('حد الأعضاء يمنع الانضمام لمجموعة كبيرة', async () => {
  rt.engine.saveAutoJoinSettings('u-wire', { enabled: true, dailyLimit: 3, memberThreshold: 4 });
  const sock = fakeSock({ size: 50 });
  const out = await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('chat.whatsapp.com/Big333333') });
  assert.equal(out.skipped[0].reasonCode, 'memberThreshold');
  assert.equal(sock.calls.some(([kind]) => kind === 'join'), false, 'لا انضمام فوق الحد');
});

test('طلب انضمام ⇒ الحالة pending لا joined', async () => {
  rt.engine.saveAutoJoinSettings('u-wire', { enabled: true, dailyLimit: 3, memberThreshold: 0, requireJoinRequest: true });
  const sock = fakeSock({ approval: true });
  const out = await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('chat.whatsapp.com/Pend44444') });
  assert.equal(out.accepted[0].status, 'pending');
  assert.equal(rt.snapshot('u-wire').counts.pending, 1);
});

test('رسالتي أنا ورسالة بلا رابط تُتجاهل بلا أي إجراء', async () => {
  rt.engine.saveAutoJoinSettings('u-wire', { enabled: true, dailyLimit: 3, memberThreshold: 0, requireJoinRequest: false });
  const sock = fakeSock();
  const mine = await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('chat.whatsapp.com/Self555555', { fromMe: true }) });
  const plain = await rt.handleIncoming({ uid: 'u-wire', sock, msg: incoming('كيف حالكم جميعاً؟') });
  assert.equal(mine.ignored, true);
  assert.equal(plain.ignored, true);
  assert.equal(sock.calls.length, 0);
});

test('الحالات والنشرات لا تُفعّل الانضمام', async () => {
  rt.engine.saveAutoJoinSettings('u-wire', { enabled: true, dailyLimit: 3, memberThreshold: 0 });
  const sock = fakeSock();
  for (const remote of ['status@broadcast', '120363000000000999@newsletter']) {
    const out = await rt.handleIncoming({ uid: 'u-wire', sock, msg: { key: { id: 'x' + remote, remoteJid: remote, fromMe: false }, message: { conversation: 'chat.whatsapp.com/News11111' } } });
    assert.equal(out.ignored, true, 'يجب تجاهل: ' + remote);
  }
  assert.equal(sock.calls.length, 0);
});

test('«انضم الآن» بلا سوكت حيّ يعطي سبباً واضحاً بدل فشل صامت', async () => {
  rt.engine.saveAutoJoinSettings('u-other', { enabled: true, dailyLimit: 2 });
  const out = await rt.processNow({ uid: 'u-other', text: 'chat.whatsapp.com/Solo666666' });
  assert.equal(out.ok, false);
  assert.match(out.error, /واتساب غير متصل/);
});

test('الويب آب: قسم حقيقي + مساراته + ملف واجهة يستهلكها', () => {
  const web = readFileSync(new URL('../../dist/webapp.mjs', import.meta.url), 'utf8');
  assert.match(web, /data-tab="autoJoin"/);
  assert.match(web, /app\.get\("\/auto-join-web\.js"/);
  for (const route of ['/api/wa/auto-join/settings', '/api/wa/auto-join/process', '/api/wa/auto-join/history', '/api/wa/auto-join/preview']) {
    assert.match(web, new RegExp(route.replace(/[/\\]/g, '\\$&')), 'المسار مفقود: ' + route);
  }
  // التبويب يجب أن يكون في قائمة الأقسام المسموحة وإلا لن يُفتح أبداً
  assert.equal((web.match(/"autoJoin"/g) || []).length >= 3, true, 'أضف autoJoin إلى قوائم TAB');
  const ui = readFileSync(new URL('../../public/auto-join-web.js', import.meta.url), 'utf8');
  assert.match(ui, /window\.AutoJoinUI/);
  assert.match(ui, /\/api\/wa\/auto-join\/settings/);
  assert.match(ui, /\/api\/wa\/auto-join\/process/);
  assert.match(ui, /\/api\/wa\/auto-join\/history/);
});
