// tests/integration/v897-features.mjs
// ═══════════════════════════════════════════════════════════════════
// [v8.97.0] اختبارات الطلبات الخمسة:
//  ① إيقاف الرد التلقائي لشخص/مجموعة (قائمة + علامة + بحث)
//  ② !sp فوري حتى 100 رسالة في ثوانٍ
//  ③ دليل الأوامر في المجموعات (بحث/تصفية/نسخ) + أوامر النواب المفقودة
//  ④ .حزف 100+ بترتيب بلا تكرار
//  ⑤ الانضمام التلقائي: حدّ أدنى للأعضاء + زر المسح أعلى السجل
// ═══════════════════════════════════════════════════════════════════
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(new URL('../..', import.meta.url).pathname);
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};
const read = (p) => readFile(path.join(root, p), 'utf8');

console.log('\n═══ v8.97.0 ═══');

// ─────────── ① إيقاف الرد التلقائي ───────────
{
  console.log('\n① إيقاف الرد التلقائي لشخص/مجموعة');
  const routing = await read('services/auto-reply-routing.mjs');
  const { isBlockedConversation } = await import(path.join(root, 'services/auto-reply-routing.mjs'));
  const index = await read('dist/index.mjs');
  const ar = await read('dist/auto-reply.mjs');

  ok('دالة isBlockedConversation موجودة', typeof isBlockedConversation === 'function');
  ok('مركَّبة في مسار الرد الحقيقي', index.includes('isBlockedConversation(reply, msg)'));
  ok('مركَّبة في matchesAutoReplyRule', routing.includes('if (isBlockedConversation(rule, msg)) return false;'));

  const rule = { blockedChats: ['120363012345678901@g.us'] };
  ok('يحجب مجموعة مطابقة', isBlockedConversation(rule, { key: { remoteJid: '120363012345678901@g.us' } }) === true);
  ok('لا يحجب مجموعة أخرى', isBlockedConversation(rule, { key: { remoteJid: '999@g.us' } }) === false);
  ok('يحجب شخصاً بالرقم مع لاحقة الجهاز', isBlockedConversation({ blockedChats: ['249912345678'] },
    { key: { remoteJid: '249912345678:12@s.whatsapp.net' } }) === true);
  ok('يحجب شخصاً بصيغة JID كاملة', isBlockedConversation({ blockedChats: ['249912345678@s.whatsapp.net'] },
    { key: { remoteJid: '249912345678@s.whatsapp.net' } }) === true);
  ok('لا يحجب حين القائمة فارغة', isBlockedConversation({ blockedChats: [] }, { key: { remoteJid: 'x@g.us' } }) === false);

  ok('القائمة تقرأ blockedChats', ar.includes('reply?.blockedChats'));
  ok('علامة ✅/🚫 على كل عنصر', ar.includes('"🚫 موقوف"') && ar.includes('"✅ يعمل"'));
  ok('ترقيم الصفحات محفوظ بعد الاختيار', ar.includes('page') && ar.includes('_advPicker(userId, updated, page, "")'));
  ok('JID يُرمَّز كاملاً (لا اقتطاع 40 حرفاً)', ar.includes('_jidCode') && !ar.includes('encodeURIComponent(g.id).slice(0, 40)'));
  ok('البحث بالاسم موجود', ar.includes('awaiting_reply_exclude_search'));
  ok('زر «تفعيل الكل» يمسح القائمتين', ar.includes('{ blockedChats: [], excludeGroups: [] }'));
}

// ─────────── ② !sp الفوري ───────────
{
  console.log('\n② !sp فوري حتى 100');
  const index = await read('dist/index.mjs');
  const myMsgs = await read('dist/my-msgs.mjs');
  ok('الحد 100', index.includes('Math.min(parseInt(spParts[0], 10) || 1, 100)'));
  ok('لا انتظار 280ms بين الرسائل', !index.includes('setTimeout(r, 280)'));
  ok('إرسال متوازٍ بدفعات', index.includes('CONCURRENCY') && index.includes('Promise.all(jobs)'));
  ok('تقرير بعدد المُرسل والزمن', index.includes('أرسلت') && index.includes('toFixed(2)'));
  ok('الشرح في رسائلي محدّث', myMsgs.includes('100 رسالة'));
}

// ─────────── ③ دليل الأوامر + النواب ───────────
{
  console.log('\n③ دليل الأوامر + نواب المشرفين');
  const gg = await read('public/groups-guard-web.js');
  const cw = await read('public/commands-web.js');
  const guard = await read('services/group-guard.mjs');
  const deputy = await import(path.join(root, 'dist/lib/deputy-admins.mjs'));
  const { parseCommand } = await import(path.join(root, 'services/group-guard.mjs'));

  ok('العنوان «دليل أوامر المجموعات»', gg.includes('دليل أوامر المجموعات'));
  ok('حقل بحث داخل الدليل', gg.includes('ggCmdSearch'));
  ok('تصفية مشرف/عضو', gg.includes('data-ggcmdcat'));
  ok('زر نسخ لكل أمر', gg.includes('data-ggcopy'));
  ok('زر الدليل الشامل', gg.includes('openAllCommands'));
  ok('لا استبدال صامت لدليل المجموعات', !cw.includes('GroupGuardUI.docs = () => open()'));

  ok('أمر .نائب موجود', guard.includes('".نائب @العضو"'));
  ok('أمر إزالة النائب', guard.includes('".ازل نائب @العضو"'));
  ok('أمر قائمة النواب', guard.includes('".النواب"'));
  ok('أمر الصلاحيات', guard.includes('".صلاحيات النائب @العضو'));
  ok('أمر حد الطرد', guard.includes('".حد النائب 5 24"'));
  ok('.نائب يُفسَّر', parseCommand('.نائب @249912345678')?.key === 'deputy-add');
  ok('.النواب يُفسَّر', parseCommand('.النواب')?.key === 'deputy-list');
  ok('.صلاحيات النائب يُفسَّر', parseCommand('.صلاحيات النائب @x كتم')?.key === 'deputy-perms');
  ok('النواب في قائمة الأكواد', guard.includes('نواب المشرفين'));
  ok('عضو عادي لا يعيّن نائباً', deputy.authorize({ userId: 'u', groupJid: 'g', senderJid: 's', commandKey: 'deputy-add' }).allowed === false);
  ok('نائب لا يعيّن نواباً', deputy.authorize({ userId: 'u', groupJid: 'g', senderJid: 's', commandKey: 'deputy-remove' }).allowed === false);
  ok('قائمة النواب متاحة للجميع', deputy.authorize({ userId: 'u', groupJid: 'g', senderJid: 's', commandKey: 'deputy-list' }).allowed === true);
  ok('المشرف يعيّن نائباً', deputy.authorize({ userId: 'u', groupJid: 'g', senderJid: 's', senderIsAdmin: true, commandKey: 'deputy-add' }).allowed === true);
}

// ─────────── ④ .حزف 100+ ───────────
{
  console.log('\n④ .حزف أكثر من 100 بترتيب بلا تكرار');
  const guard = await read('services/group-guard.mjs');
  ok('الحد الأقصى 300', guard.includes('deleteMax: 300'));
  ok('السقف في التعديل 300', guard.includes('Math.min(300, Number(value)'));
  ok('الذاكرة تستوعب 600', guard.includes('RECENT_MAX = 600'));
  ok('يتذكّر المحذوف (لا تكرار)', guard.includes('groupDeletedIds') && guard.includes('deletedIds.add(item.id)'));
  ok('يستبعد المحذوف من الطلب التالي', guard.includes('filtered.filter((m) => !deletedIds.has(m.id))'));
  ok('رسالة واضحة لو الكل محذوف', guard.includes('كل الرسائل المحفوظة'));
  ok('ينتقل بلا انتظار طويل', guard.includes('setTimeout(r, 120)'));
  ok('الوصف يذكر 300', guard.includes('حتى 300'));
}

// ─────────── ⑤ الانضمام التلقائي ───────────
{
  console.log('\n⑤ الانضمام التلقائي: حدّ أدنى + زر المسح');
  const join = await read('services/wa-auto-join.mjs');
  const web = await read('public/auto-join-web.js');
  const { joinSkipReason } = await import(path.join(root, 'services/wa-auto-join.mjs'));

  ok('إعداد minMembers موجود', join.includes('minMembers: 0'));
  ok('يُقرأ من الحفظ', join.includes('source.minMembers'));
  ok('يرفض المجموعة الصغيرة', joinSkipReason({ minMembers: 50 }, { members: 20 })?.reason === 'member-minimum');
  ok('يقبل المجموعة الكبيرة', joinSkipReason({ minMembers: 50 }, { members: 500 }) === null);
  ok('صفر = بلا حد أدنى', joinSkipReason({ minMembers: 0 }, { members: 3 }) === null);
  ok('السبب بالعربية', join.includes('عدد أعضاء المجموعة أقل من الحد المطلوب'));
  ok('حقل في الواجهة', web.includes('aj-min-members'));
  ok('الحفظ يرسل القيمة', web.includes("minMembers: Number(val('aj-min-members')) || 0"));
  ok('زر مسح السجل أعلى الجدول', web.includes('aj-head-row') && web.includes('🗑️ مسح السجل</button></div>'));
  ok('لا زر أسفل الجدول', !web.includes('</table></div>\n      <div class="aj-actions"><button class="aj-btn danger" id="aj-clear"'));
}

console.log(`\nالنتيجة: ${pass}/${pass + fail}`);
if (fail) { console.log('❌ فشل'); process.exit(1); }
console.log('✅ نجح');
