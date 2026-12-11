/**
 * [v8.98.9] اختبار انحدار لعطلَي ㉞
 *
 *  ① ⚡ 50 رسالة ترحيب في ≤ 2500ms (كانت 12.5s تتابعياً)
 *  ② 🔁 البوت لا يتوقف ولا تُحذف جلسته بعد إعادة التشغيل
 *
 * التشغيل:  node tests/integration/v8989-restart-resilience.mjs
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};

const read = (p) => readFileSync(join(ROOT, p), 'utf8');

console.log('\n══════ ① ⚡ سرعة دفعة الترحيب (≤2500ms) ══════');

const { sendWelcomeBurst } = await import(join(ROOT, 'services', 'wa-auto-join.mjs'));
const GID = '120363000000000000@g.us';

// سوكت يحاكي RTT واتساب الحقيقي: 250ms لكل إرسال
const makeSock = (rtt) => {
  let n = 0;
  return {
    get count() { return n; },
    sendMessage: () => new Promise((res) => {
      const i = n++;
      setTimeout(() => res({ key: { id: 'm' + i } }), rtt);
    }),
  };
};

// 1. 50 رسالة بزمن ≤ 2500ms مع RTT 250ms
{
  const sock = makeSock(250);
  const t0 = Date.now();
  const r = await sendWelcomeBurst({ sock, groupId: GID, text: 'السلام عليكم 🎉', count: 50 });
  const ms = Date.now() - t0;
  ok(r.sent === 50, 'أُرسلت 50 رسالة كاملة', `sent=${r.sent}`);
  ok(ms <= 2500, 'الزمن داخل الميزانية 2500ms', `${ms}ms`);
  ok(r.concurrency >= 5, 'نافذة التزامن فُعّلت', `concurrency=${r.concurrency}`);
  ok(sock.count === 50, 'لا رسائل زائدة ولا مكررة', `${sock.count} استدعاء`);
}

// 2. RTT أسوأ (400ms) — يجب ألا ينفجر الزمن
{
  const sock = makeSock(400);
  const t0 = Date.now();
  const r = await sendWelcomeBurst({ sock, groupId: GID, text: 'x', count: 50 });
  const ms = Date.now() - t0;
  ok(r.sent === 50, 'RTT 400ms: أُرسلت 50/50', `sent=${r.sent}`);
  ok(ms <= 2500, 'RTT 400ms: ما زال ≤2500ms', `${ms}ms`);
}

// 3. الشروط الأمنية لم تُكسر
{
  const sock = makeSock(0);
  const r1 = await sendWelcomeBurst({ sock, groupId: '123@s.whatsapp.net', text: 'x', count: 50 });
  ok(!r1.ok && /@g\.us/.test(r1.error || ''), 'يرفض معرّفاً ليس مجموعة');

  const r2 = await sendWelcomeBurst({ sock, groupId: GID, text: '   ', count: 50 });
  ok(!r2.ok && r2.sent === 0, 'يرفض نصاً فارغاً');

  const r3 = await sendWelcomeBurst({ sock, groupId: GID, text: 'x', count: 9999 });
  ok(r3.launched <= 200, 'سقف 200 محفوظ', `launched=${r3.launched}`);

  let n = 0;
  const failSock = { sendMessage: () => { n++; return Promise.reject(new Error('رُفض')); } };
  const r4 = await sendWelcomeBurst({ sock: failSock, groupId: GID, text: 'x', count: 50 });
  ok(r4.stoppedEarly && r4.failed === 3, 'إيقاف بعد 3 فشل متتالٍ', `failed=${r4.failed}, calls=${n}`);
}

console.log('\n══════ ② 🔁 الصمود بعد إعادة التشغيل ══════');

const idx = read('dist/index.mjs');
const pipe = read('engine/msg-pipeline.mjs');

// 1. لا حذف نهائي للجلسة في مسار إعادة الاتصال
{
  // الكتلة القديمة كانت: retries>=15 ⇒ sessions.delete(sessKey) بلا إعادة
  const badPattern = /^\s*if \(cur\.retries < 15\) \{/m;
  ok(!badPattern.test(idx), 'لا توقف عددي نهائي عند 15 محاولة');
  ok(/firstFailAt/.test(idx), 'نافذة زمنية firstFailAt مُضافة');
  ok(/_(maxRetries|giveUpWindowMs)/.test(idx), 'سقف زمني 30 دقيقة');
}

// 2. catch الخارجي لا يحذف الجلسة
{
  const m = idx.match(/Error in _connectQr[\s\S]{0,1400}/);
  const block = m ? m[0] : '';
  ok(!!block, 'وُجد معالج catch الخارجي');
  ok(!/sessions\.delete\(sessKey\);\s*\n\s*if \(botRef\)/.test(block),
    'catch الخارجي لا يحذف الجلسة عند الفشل');
  ok(/إعادة محاولة \(لا حذف\)|لا حذف/.test(block), 'إعادة محاولة غير محدودة');
  ok(/SESSIONS-REPAIR|_ensureDirSafe/.test(block), 'إصلاح مجلد الجلسة عند تلف creds');
}

// 3. resetRetries يطابق بالسوكت لا بالمفتاح الخاطئ
{
  ok(!/resetRetries: \(\) => \{\s*\n\s*const _curS = sessions\.get\(userId\);/.test(idx),
    'resetRetries لا يستخدم المفتاح الخاطئ userId');
  ok(/_s\.sock !== sock/.test(idx), 'resetRetries يطابق بالسوكت');
}

// 4. مراقب الصمت يُصلح لا يُعلن فقط
{
  ok(/WA-SILENT-FIX/.test(pipe), 'مراقب الصمت يتدخل (WA-SILENT-FIX)');
  ok(/onSocketSilent\(\)/.test(pipe), 'يستدعي onSocketSilent فعلياً');
  // المراحل الثلاث
  ok(/_mins > 5/.test(pipe) && /_mins > 12/.test(pipe) && /_mins > 25/.test(pipe),
    'ثلاث مراحل: ping ⇒ طلب ⇒ إعادة قسرية');
  ok(/sendPresenceUpdate/.test(pipe), 'نبضة presence في المرحلة الأولى');
}

// 5. لا يزال هناك مسار إعادة استعادة للجلسة
{
  ok(/restoreAllSessions/.test(idx), 'restoreAllSessions موجودة');
  ok(/_waSupervisorTick/.test(idx), 'المشرف التلقائي موجود');
  ok(/connState === "open"/.test(idx), 'المشرف يحترم connState=open');
}

console.log('\n══════════════════════════════════════');
console.log(`النتيجة: ${pass}/${pass + fail} ${fail === 0 ? '✅' : '❌'}`);
process.exit(fail === 0 ? 0 : 1);
