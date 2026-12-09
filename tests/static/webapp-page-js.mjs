#!/usr/bin/env node
// tests/static/webapp-page-js.mjs — [WEBAPP-PAGE v8.95.2]
// ═══════════════════════════════════════════════════════════════════
// 🐞 كان يمكن أن يُدفع كود يجعل صفحة الويب آب تبقى «جارٍ التحميل» للأبد:
//    أي `\n` داخل قالب HTML_PAGE يصبح سطراً حقيقياً عند الخدمة، فيكسر
//    نص JS المُرسَل للمتصفح (Unterminated string literal) — و`node --check`
//    على dist/webapp.mjs **لا يكشفه** لأنه سليم في المصدر.
//
// هذا الاختبار يفعل ما يفعله المتصفح: يستخرج القالب، **يقيّمه كما هو**،
// ثم يتحقق من صحة كل سكربت داخلي + أن دوال صفحة القنوات موجودة.
// ═══════════════════════════════════════════════════════════════════
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const src = readFileSync(join(ROOT, 'dist', 'webapp.mjs'), 'utf8');

// ① استخراج القالب وتقييمه (هذا ما يفعله Node عند الخدمة)
const start = src.indexOf('const HTML_PAGE = `');
assert.ok(start > 0, 'تعذّر العثور على قالب HTML_PAGE');
const rest = src.slice(start);
const end = rest.indexOf('`;', 10);
assert.ok(end > 0, 'تعذّر تحديد نهاية القالب');
const expr = rest.slice(0, end + 2).replace('const HTML_PAGE = ', '');
// eslint-disable-next-line no-eval
const page = eval(expr);
assert.ok(page.includes('<html'), 'القالب المُقيَّم لا يحتوي صفحة');

// ② كل سكربت داخلي يجب أن يكون JS صالحاً كما يراه المتصفح
const inline = [...page.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.ok(inline.length >= 1, 'لا سكربت داخلي في الصفحة');
const dir = mkdtempSync(join(tmpdir(), 'pagejs-'));
inline.forEach((code, i) => {
  const file = join(dir, `inline-${i}.js`);
  writeFileSync(file, code);
  try {
    execFileSync('node', ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    const msg = String(e?.stderr || e?.message || '').split('\n').slice(0, 4).join(' | ');
    throw new Error(`السكربت الداخلي #${i} غير صالح في المتصفح — الصفحة ستعلق على «جارٍ التحميل». ${msg}`);
  }
});

// ③ لا أسطر حقيقية داخل نص JS (كل \n داخل الـtemplate يجب أن يكون مهرّباً)
const unterminated = page.match(/\.join\("\n"\)/g) || [];
assert.equal(unterminated.length, 0, 'يوجد `\\n` غير مهرّب داخل القالب ⇒ يكسر السكربت');

// ④ دوال صفحة القنوات يجب أن تكون معرّفة داخل الصفحة نفسها
const pageJs = inline.join('\n');
for (const fn of ['renderChannels', 'chSearch', 'chAddFromSearch', 'chExport', 'chDoImport', 'chRepair']) {
  assert.ok(new RegExp(`function ${fn}\\b`).test(pageJs), `الدالة ${fn} مفقودة من صفحة الويب آب`);
}

// ⑤ كل onclick في الصفحة يجب أن يشير إلى دالة موجودة فعلاً
const calls = [...page.matchAll(/onclick="([A-Za-z_][A-Za-z0-9_]*)\(/g)].map((m) => m[1]);
const missing = [...new Set(calls)].filter(
  (name) => !new RegExp(`function ${name}\\b`).test(pageJs) && !new RegExp(`(const|let|var)\\s+${name}\\b`).test(pageJs),
);
assert.deepEqual(missing, [], `onclick يشير لدوال غير معرّفة: ${missing.join(', ')}`);

console.log(`  ✅ ${inline.length} سكربت داخلي صالح كما يراه المتصفح`);
console.log(`  ✅ لا \`\\n\` غير مهرّب داخل القالب`);
console.log(`  ✅ ${new Set(calls).size} دالة onclick كلها معرّفة`);
console.log('\n✅ 5/5 اختبارات سلامة صفحة الويب آب');
