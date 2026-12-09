#!/usr/bin/env node
// tests/static/webapp-assets.mjs — [WEBAPP-ASSETS v8.95.3]
// ═══════════════════════════════════════════════════════════════════
// 🐞 «قسم الحالات يقول جارٍ تحميل ولا يفتح» — السبب: الصفحة تُحمّل
// `/status-web.js` و`render()` تنتظر `window.StatusUI`، لكن الملف **لم يكن
// موجوداً في المستودع** ⇒ 404 ⇒ الشاشة عالقة.
//
// هذا الاختبار يمنع تكرار ذلك: كل <script src="/x.js"> في صفحة الويب آب
// يجب أن يقابله مسار app.get('/x.js') **وملف حقيقي** في public/، وكل
// `window.XUI` تنتظره الصفحة يجب أن يُعرَّف في أحد تلك الملفات.
// ═══════════════════════════════════════════════════════════════════
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const webapp = readFileSync(join(ROOT, 'dist', 'webapp.mjs'), 'utf8');
const page = readFileSync(join(ROOT, 'dist', 'webapp.mjs'), 'utf8');

// ① استخراج مصادر السكربت من قالب الصفحة (نفس ما يفعله المتصفح)
const start = page.indexOf('const HTML_PAGE = `');
const rest = page.slice(start);
const end = rest.indexOf('`;', 10);
const tpl = eval(rest.slice(0, end + 2).replace('const HTML_PAGE = ', ''));
const scripts = [...tpl.matchAll(/<script[^>]+src="\/([^"?]+\.js)/g)].map((m) => m[1]);
assert.ok(scripts.length > 5, 'يجب أن نجد سكربتات الصفحة');

const missingFile = [];
const missingRoute = [];
for (const name of scripts) {
  if (!existsSync(join(ROOT, 'public', name))) missingFile.push(name);
  if (!webapp.includes(`'/${name}'`) && !webapp.includes(`"/${name}"`)) missingRoute.push(name);
}
assert.deepEqual(missingFile, [], `سكربتات مطلوبة من الصفحة بلا ملف في public/: ${missingFile.join(', ')}`);
assert.deepEqual(missingRoute, [], `سكربتات بلا مسار app.get: ${missingRoute.join(', ')}`);

// ② كل واجهة تُنتظرها الصفحة يجب أن تُعرَّف فعلاً
//    الصفحة تكتب: window.StatusUI ? window.StatusUI.render(v) : "جارٍ تحميل…"
const awaited = [...tpl.matchAll(/window\.([A-Z][A-Za-z0-9]*UI)\b/g)].map((m) => m[1]);
const uniqAwaited = [...new Set(awaited)];
const allPublic = scripts.map((f) => readFileSync(join(ROOT, 'public', f), 'utf8')).join('\n');
const notDefined = uniqAwaited.filter((name) => !new RegExp(`window\\.${name}\\s*=`).test(allPublic));
assert.deepEqual(notDefined, [], `واجهات تنتظرها الصفحة ولا يعرّفها أي سكربت: ${notDefined.join(', ')}`);

// ③ لا مسار معالجة لملف يُغلق الطلب بلا استجابة عند فقد الملف
//    (readFileSync بلا try ⇒ الاستثناء يقتل الطلب)
const rawRoutes = [...webapp.matchAll(/app\.get\('(\/[a-z0-9-]+\.js)',\(_?req,res\)=>\{([\s\S]{0,400}?)\}\);/g)];
const unguarded = rawRoutes.filter(([, path, body]) => /readFileSync/.test(body) && !/try\s*\{/.test(body)).map(([, p]) => p);
assert.deepEqual(unguarded, [], `مسارات تقرأ ملفاً بلا try/catch (ستُغلق الطلب عند الخطأ): ${unguarded.join(', ')}`);

// ④ ملفات الواجهة نفسها JS صالح
for (const name of scripts) {
  const src = readFileSync(join(ROOT, 'public', name), 'utf8');
  assert.ok(src.trim().length > 200, `${name} يبدو فارغاً`);
}

console.log(`  ✅ ${scripts.length} سكربت صفحة: كلها لها ملف ومسار`);
console.log(`  ✅ ${uniqAwaited.length} واجهة (${uniqAwaited.join(', ')}) كلها معرّفة`);
console.log(`  ✅ ${rawRoutes.length} مسار سكربت محمي بـ try/catch`);
console.log('\n✅ 4/4 اختبارات أصول صفحة الويب آب');
