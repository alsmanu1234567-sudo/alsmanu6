/**
 * [v8.98.9] اختبار انحدار لعطل «الويب آب عالق على جارٍ التحميل»
 *
 * 🔴 السبب الجذري:
 *   صفحة /webapp مبنية على **قالب نصي (template literal)**. أي إفلات داخل
 *   القالب يُستهلك عند بناء الصفحة، فيصل للمتصفح مشوّهاً:
 *
 *     في الملف        ⇒  المتصفح يرى     ⇒  النتيجة
 *     ─────────────────────────────────────────────────────────
 *     \/              ⇒  /              ⇒  Regex تنتهي مبكراً
 *     \.              ⇒  .              ⇒  نقطة برية
 *     \'              ⇒  '              ⇒  اقتباس ينكسر
 *     \\x2F           ⇒  \x2F (= "/")    ⇒  Regex تنتهي مبكراً
 *
 *   النتيجة: `SyntaxError` واحد يمنع تنفيذ **السكربت كله**، فلا تُربط أي
 *   أزرار ولا يُستدعى render() ⇒ تبقى الشاشة «جارٍ التحميل» للأبد.
 *
 * التشغيل: node tests/integration/v8989-webapp-syntax.mjs
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const src = readFileSync(join(ROOT, 'dist', 'webapp.mjs'), 'utf8');

let pass = 0, fail = 0;
const ok = (c, n, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ❌ ${n}${extra ? ' — ' + extra : ''}`); }
};

console.log('\n══════ 🔍 فحص صفحة /webapp كما يستقبلها المتصفح ══════');

// ① نستخرج القالب ونُقيّمه كما يفعل Node عند بناء الصفحة
const i = src.indexOf('const HTML_PAGE = `');
const j = src.indexOf('</html>`;', i);
ok(i > 0 && j > i, 'نجد HTML_PAGE كاملاً');
const tplSrc = src.slice(i + 'const HTML_PAGE = '.length, j + '</html>'.length + 1);
const page = eval(tplSrc);   // نفس ما يرسله السيرفر

// ② نستخرج كل السكربتات المضمّنة ونتحقق من صحتها
const scripts = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
  .map(m => m[1]).filter(b => b.trim().length > 60);
ok(scripts.length >= 1, 'السكربت الرئيسي موجود', `${scripts.length} سكربت`);

const main = scripts.sort((a, b) => b.length - a.length)[0];
let syntaxError = null;
try {
  new Function(main);   // نفس تحليل المتصفح
} catch (e) { syntaxError = e.message; }
ok(!syntaxError, 'السكربت الرئيسي يُحلَّل بلا أخطاء', syntaxError || 'ok');

// ③ فحوص البايتات الخطرة داخل الصفحة النهائية
{
  const BS = String.fromCharCode(92);

  // مائلة مُفلتة متبقية ⇒ تُنهي regex
  const escSlash = (page.match(new RegExp(BS + BS + '/', 'g')) || []).length;
  ok(escSlash === 0, 'لا مائلة مُفلتة \\/ في الصفحة', `${escSlash} موضع`);

  // \x2F بعد التقليل يصبح مائلة ⇒ ينهي regex
  const hexSlash = page.includes(BS + 'x2F');
  ok(!hexSlash, 'لا \\x2F في الصفحة (يتحول لمائلة)');

  // \u002F في regex غير مدعوم
  const uniSlash = /\\u002[fF]/.test(page);
  ok(!uniSlash, 'لا \\u002F داخل الصفحة');
}

// ④ كل الـregexes في السكربت يجب أن تكون صالحة عند البناء
{
  // نبحث عن كل `new RegExp("...")` ونتحقق من صحتها
  const regs = [...main.matchAll(/new RegExp\(\s*"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  let bad = 0;
  for (const r of regs) {
    try { new RegExp(r.replace(/\\(.)/g, '$1')); } catch { bad++; }
  }
  ok(bad === 0, `كل new RegExp صالح (${regs.length} نمطاً)`);
}

// ⑤ لا اقتباسات مُفلتة \$&#39; تكسر onclick
{
  const brokenOnclick = /onclick="[^"]*'[a-zA-Z]+'[^"]*"[^>]*>/.test(page);
  // وجودها ليس خطأ بذاته؛ الخطأ هو '...' داخل onclick=\" مع اقتباس مفرد غير مُرمّز
  const rawQuote = /onclick=\\"[^"]*\\'/.test(page);
  ok(!rawQuote, 'لا اقتباس مفرد خام داخل onclick');
}

// ⑥ الشروط الأساسية للواجهة موجودة
{
  ok(page.includes('id="view"'), 'عنصر #view موجود');
  ok(page.includes('id="subTitle"'), 'عنصر #subTitle موجود');
  ok(/function\s+render\s*\(/.test(main), 'دالة render() موجودة');
  ok(/async function load\s*\(/.test(main), 'دالة load() موجودة');
  ok(/JAVASCRIPT/.test(main) === false, 'السكربت ليس قالباً حرفياً');
  ok(main.includes('AutoJoinUI'), 'قسم الانضمام التلقائي مربوط');
}

// ⑦ التطبيق لا يعتمد على مورد خارجي قد يفشل
{
  const externalCritical = [...page.matchAll(/<script[^>]+src="(https?:[^"]+)"/g)].map(m => m[1]);
  ok(externalCritical.every(u => /telegram\.org/.test(u)),
     'لا موارد خارجية حرجة عدا تيليجرام', externalCritical.join(',') || 'لا شيء');
}

console.log('\n══════════════════════════════════════');
console.log(`النتيجة: ${pass}/${pass + fail} ${fail === 0 ? '✅' : '❌'}`);
process.exit(fail === 0 ? 0 : 1);
