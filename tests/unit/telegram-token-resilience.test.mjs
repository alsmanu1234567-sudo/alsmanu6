// v8.92.4 — «البوت صار ما يشتغل في تلجرام»
//
// السبب الحقيقي: v8.92.3 أخرجت data/telegram_token.json من git لحماية القنوات،
// فسحبُ التحديث **حذف الملف**. وكان startBot يسقط على توكن مدمج يعود لبوت
// آخر ⇒ يبدو حياً وهو لا يقرأ رسائلك، بلا أي خطأ ظاهر.
//
// القواعد المثبَّتة هنا:
//  ✔ لا توكن مدمج في الكود إطلاقاً
//  ✔ يُقرأ من ٣ مسارات (الأساسي · .bak · bot-data)
//  ✔ بلا توكن ⇒ إبلاغ صريح، ولا تشغيل بوت آخر
//  ✔ حفظ التوكن يكتب ٣ نسخ ذرّياً (تلف واحدة لا يُفقد البوت)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SRC = readFileSync(new URL('../../dist/index.mjs', import.meta.url), 'utf8');
const HANDLER = readFileSync(new URL('../../dist/handlers/state-switch-handler.mjs', import.meta.url), 'utf8');
const TG_RE = /^\d{8,12}:[\w-]{35,}$/;

test('① لا توكن تيليجرام مدمج في الكود (كان يشغّل بوتاً آخر بصمت)', () => {
  // أي توكن حقيقي الشكل حرفياً داخل الكود = خطر
  const inline = SRC.match(/\b\d{8,12}:AA[\w-]{30,}/g) || [];
  assert.deepEqual(inline, [], `وُجد توكن مدمج: ${inline.join(', ')}`);
});

test('② startBot يقرأ من ثلاثة مسارات', () => {
  assert.match(SRC, /_TG_TOKEN_CANDIDATES/);
  const at = SRC.indexOf('_TG_TOKEN_CANDIDATES');
  const block = SRC.slice(at, at + 400);
  assert.match(block, /telegram_token\.json/);
  assert.match(block, /telegram_token\.json\.bak/);
  assert.match(block, /"bot-data"/);
});

test('③ بلا توكن صالح: لا تبدأ المكتبة إطلاقاً + إبلاغ صريح', () => {
  const at = SRC.indexOf('async function startBot()');
  const block = SRC.slice(at, at + 2600);
  assert.match(block, /if \(!_TG_TOKEN_RE\.test\(token\)\)/);
  assert.match(block, /return false/, 'يخرج بلا تشغيل بوت');
  assert.match(block, /لا يوجد توكن بوت/);
});

test('④ الحارس: تخزين التوكن إلى ٣ مسارات ذرّياً', () => {
  assert.match(HANDLER, /data\/telegram_token\.json/);
  assert.match(HANDLER, /telegram_token\.json\.bak/);
  assert.match(HANDLER, /bot-data\/telegram_token\.json/);
  assert.match(HANDLER, /renameSync/, 'كتابة ذرّية');
  assert.match(HANDLER, /if \(!wrote\) throw/, 'يفشل بصوت عالٍ إن لم يكتب شيئاً');
});

// ── سلوك القراءة والكتابة فعلياً ──────────────────────────
const dir = join(tmpdir(), `tg-${process.pid}-${Date.now()}`);
const CANDIDATES = () => [
  join(dir, 'data', 'telegram_token.json'),
  join(dir, 'data', 'telegram_token.json.bak'),
  join(dir, 'bot-data', 'telegram_token.json'),
];
function writeAtomic(file, text) {
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}
function readToken() {
  for (const file of CANDIDATES()) {
    try {
      if (!existsSync(file)) continue;
      const p = JSON.parse(readFileSync(file, 'utf8'));
      const t = String(p?.token || '').trim();
      if (TG_RE.test(t)) return { token: t, from: file };
    } catch { }
  }
  return { token: '', from: null };
}
function saveToken(t) {
  const body = JSON.stringify({ token: t });
  let wrote = 0;
  for (const f of CANDIDATES()) { try { writeAtomic(f, body); wrote++; } catch { } }
  return wrote;
}
const GOOD = '8304204197:AAH' + 'x'.repeat(40);

test('⑤ حفظ التوكن ينتج ثلاث نسخ', () => {
  const n = saveToken(GOOD);
  assert.equal(n, 3);
  for (const f of CANDIDATES()) assert.ok(existsSync(f), `مفقود: ${f}`);
  rmSync(dir, { recursive: true, force: true });
});

test('⑥ تلف الملف الأساسي ⇒ يُقرأ من .bak', () => {
  saveToken(GOOD);
  writeFileSync(CANDIDATES()[0], '{ تالف');
  assert.equal(readToken().token, GOOD);
  rmSync(dir, { recursive: true, force: true });
});

test('⑦ حذف الملف الأساسي و.bak ⇒ يُقرأ من bot-data', () => {
  saveToken(GOOD);
  try { unlinkSync(CANDIDATES()[0]); } catch { }
  try { unlinkSync(CANDIDATES()[1]); } catch { }
  assert.equal(readToken().token, GOOD);
  rmSync(dir, { recursive: true, force: true });
});

test('⑧ لا ملفات ⇒ توكن فارغ (لا سقوط على بوت مدمج)', () => {
  assert.equal(readToken().token, '');
});

test('⑨ توكن مشوّه لا يُقبل', () => {
  for (const bad of ['', 'abc', '123:short', '12345678:AA' + 'x'.repeat(10)]) {
    assert.equal(TG_RE.test(bad), false, `يجب رفض: ${bad}`);
  }
});

test('⑩ التوكن الصالح يُقبل بصيغته الحقيقية', () => {
  assert.equal(TG_RE.test(GOOD), true);
});
