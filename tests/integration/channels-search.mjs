#!/usr/bin/env node
// tests/integration/channels-search.mjs — [CH-SEARCH v8.95.0]
// يغطي: بحث whatschan (بمحاكاة fetch) · حفظ صورة القناة · تصدير/استرجاع JSON
// · إصلاح مسار ذكاء ميتا بلا مفتاح · حذف نسخة GitHub بلا sha.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.chdir(mkdtempSync(join(tmpdir(), 'chsearch-')));
mkdirSync('data', { recursive: true });

const ROOT = join(import.meta.dirname, '..', '..');
let pass = 0;
const ok = (label) => { console.log(`  ✅ ${label}`); pass++; };

// ── ① بحث whatschan بمحاكاة الشبكة (لا نلمس النت في الاختبار) ────────────
const search = await import(join(ROOT, 'services', 'channel-search.mjs'));
const fakeHtml = '<a data-stat-click="channel-card" href="/channel/maqha-al-adab-al-arabi/" class="tile">'
  + '<img src="/_image/?href=https%3A%2F%2Fwhatschan.com%2Favatars%2F48.jpg&amp;w=128" class="ava">'
  + '<div class="tile-name">مقهى الأدب العربي</div><div class="tile-meta">58K followers</div></a>';
const fakeFetch = async () => ({ ok: true, text: async () => fakeHtml });
const results = await search.searchChannels('مقهى', { fetchImpl: fakeFetch });
assert.equal(results.length, 1);
assert.equal(results[0].followers, 58000);
assert.equal(results[0].imageUrl, 'https://whatschan.com/avatars/48.jpg');
ok('بحث whatschan يعيد الاسم وعدد المتابعين والصورة');

// ── ② حفظ صورة القناة كملف حقيقي (لا رابط مؤقت) ─────────────────────────
const png = Buffer.from('89504e470d0a1a0a' + '00'.repeat(20), 'hex');
const imgFetch = async () => ({ ok: true, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) });
const savedName = await search.cacheChannelImage({ slug: '0029Va1YYir30LKPcNkbH50D', imageUrl: 'https://x/y.jpg', fetchImpl: imgFetch });
assert.match(String(savedName), /^[a-zA-Z0-9_-]+\.img$/);
assert.ok(existsSync(join('data', 'channel-images', savedName)), 'ملف الصورة يجب أن يوجد على القرص');
const read = await search.readChannelImage(savedName);
assert.equal(read.mime, 'image/png');
ok('صورة القناة تُحفظ على القرص وتُقرأ بنوعها الصحيح');

// ── ③ console: زر حذف النسخة يستخدم btn لا b ─────────────────────────────
const consoleJs = readFileSync(join(ROOT, 'public', 'developer-console.js'), 'utf8');
assert.ok(/data-del\]'\)\.forEach\(btn=>btn\.onclick/.test(consoleJs), 'يجب أن يستخدم btn');
assert.ok(!/forEach\(b=>b\.onclick=e=>action\(e\.currentTarget/.test(consoleJs), 'لا `b` في نطاق غير صحيح');
ok('زر حذف نسخة GitHub مربوط بمتغيّر صحيح');

// ── ④ حذف نسخة GitHub بلا sha: السيرفر يجلبه بنفسه ────────────────────────
const gh = await import(join(ROOT, 'services', 'developer', 'github-backup.mjs'));
const calls = [];
const fakeGithub = {
  fetch: async (path, opts = {}) => {
    calls.push({ path, method: opts.method || 'GET' });
    if (!opts.method) return { sha: 'a'.repeat(40) };
    return { content: null };
  },
};
const del = await gh.deleteBackup({ github: fakeGithub, repo: 'me/repo', path: 'backups/x.json' });
assert.equal(del.ok, true);
assert.equal(calls.length, 2, 'طلب جلب sha ثم طلب حذف');
assert.equal(calls[1].method, 'DELETE');
ok('حذف النسخة يعمل بلا sha من الواجهة');

// ── ⑤ مساعد الكود يستخدم ذكاء ميتا عند غياب المفتاح ──────────────────────
const codeAi = await import(join(ROOT, 'services', 'developer', 'code-ai.mjs'));
const viaNative = await codeAi.askCodeAI({ apiKey: null, question: 'كيف أصلح خطأ؟', native: async () => 'الحل: أعد المحاولة' });
assert.equal(viaNative.via, 'native-bot');
assert.equal(viaNative.model, 'native-bot');
const viaKeyless = await codeAi.askCodeAI({ apiKey: '', question: 'سؤال', keyless: async () => 'رد ميتا' });
assert.equal(viaKeyless.via, 'native-bot', 'الاسم القديم keyless يجب أن يعمل أيضاً');
await assert.rejects(() => codeAi.askCodeAI({ apiKey: null, question: 'س' }), /مفتاح NVIDIA|Native/);
ok('مساعد الكود يستخدم ذكاء ميتا بلا مفتاح (native + keyless)');

// ── ⑥ .gitignore يحمي صور الردود وصور القنوات ───────────────────────────
const gi = readFileSync(join(ROOT, '.gitignore'), 'utf8');
assert.ok(/^data\/auto-reply-media\/?$/m.test(gi), 'صور الردود يجب أن تكون متجاهلة');
assert.ok(/^data\/channel-images\/?$/m.test(gi), 'صور القنوات يجب أن تكون متجاهلة');
ok('صور الردود والقنوات مستبعدة من git');

console.log(`\n✅ ${pass}/6 اختبارات قسم القنوات`);
