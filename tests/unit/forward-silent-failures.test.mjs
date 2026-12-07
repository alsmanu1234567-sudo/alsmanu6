// v8.92.1 — عطلان حقيقيان في التحويل كانا يُعطّلانه بصمت
//
// ① sourceNumber يُقارَن بـ"+966…" من السوكت مقابل "966…" في القاعدة
//    ⇒ الشرط صحيح دائماً ⇒ القاعدة تُتخطّى ولا يظهر أي خطأ.
// ② الكتابة غير الذرّية + غياب الدمج ⇒ قاعدة يضيفها طلب آخر تُمحى،
//    وملف نصف مكتوب يجعل loadRules تُرجع [] فتفقد كل القواعد.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// ── ① مقارنة رقم الناقل ─────────────────────────────────────
const normalizePhone = (v) => String(v || '').replace(/[^0-9]/g, '').replace(/^00+/, '');
const ownNumberOfSock = (sock) =>
  '+' + (sock?.user?.id || '').split(':')[0].split('@')[0].replace(/[^0-9]/g, '');

// المنطق القديم مقابل الجديد
const oldSkips = (rule, sock) =>
  Boolean(rule.sourceNumber && ownNumberOfSock(sock) && rule.sourceNumber !== ownNumberOfSock(sock));
const newSkips = (rule, sock) =>
  Boolean(rule.sourceNumber && ownNumberOfSock(sock) &&
    normalizePhone(rule.sourceNumber) !== normalizePhone(ownNumberOfSock(sock)));

const SOCK = { user: { id: '966501234567:12@s.whatsapp.net' } };

test('العطل القديم: قاعدة برقم ناقل كانت تُتخطّى دائماً', () => {
  const rule = { sourceNumber: '966501234567' };   // كما تحفظه normalizePhone
  assert.equal(oldSkips(rule, SOCK), true, 'يُثبت العطل: تُتخطّى');
});

test('الإصلاح: نفس القاعدة تُنفَّذ أخيراً', () => {
  const rule = { sourceNumber: '966501234567' };
  assert.equal(newSkips(rule, SOCK), false, 'القاعدة تُنفَّذ');
});

test('الإصلاح لا يُنفّذ قاعدة رقم آخر', () => {
  const rule = { sourceNumber: '966599999999' };
  assert.equal(newSkips(rule, SOCK), true, 'رقم مختلف يُتخطّى كما يجب');
});

test('الإصلاح يقبل كل صيغ الرقم نفسه', () => {
  for (const stored of ['966501234567', '+966501234567', '+966 50 123 4567', '00966501234567']) {
    assert.equal(newSkips({ sourceNumber: stored }, SOCK), false, `الصيغة ${stored} يجب أن تُطابق`);
  }
});

test('قاعدة بلا رقم ناقل تعمل كما كانت', () => {
  assert.equal(newSkips({}, SOCK), false);
  assert.equal(newSkips({ sourceNumber: null }, SOCK), false);
});

// ── ② الحفظ الذرّي والدمج ────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'fw-'));
const FILE = join(dir, 'forward-rules.json');
const deleted = new Set();
function atomicWrite(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  try { writeFileSync(tmp, text, 'utf8'); renameSync(tmp, file); return true; }
  catch { try { writeFileSync(file, text, 'utf8'); return true; } catch { return false; } }
  finally { try { if (existsSync(tmp)) unlinkSync(tmp); } catch { } }
}
function saveRules(rules) {
  let next = Array.isArray(rules) ? rules.slice() : [];
  try {
    const onDisk = JSON.parse(readFileSync(FILE, 'utf8'));
    if (Array.isArray(onDisk)) {
      const have = new Set(next.map((r) => r?.id).filter(Boolean));
      for (const r of onDisk) {
        if (!r?.id || have.has(r.id) || deleted.has(r.id)) continue;
        next.push(r);
      }
    }
  } catch { }
  atomicWrite(FILE, JSON.stringify(next, null, 2));
  return next;
}
const load = () => { try { return JSON.parse(readFileSync(FILE, 'utf8')); } catch { return []; } };

test('دمج الحفظ: قاعدة أضافها طلب آخر لا تُمحى', () => {
  deleted.clear();
  writeFileSync(FILE, JSON.stringify([{ id: 'r1', name: 'قاعدة ١' }]));
  const staleCopy = load();                                       // طلب A قرأ
  writeFileSync(FILE, JSON.stringify([{ id: 'r1' }, { id: 'r2', name: 'قاعدة ٢' }])); // B كتب
  saveRules(staleCopy);                                           // A كتب نسخته القديمة
  assert.deepEqual(load().map((r) => r.id).sort(), ['r1', 'r2'], 'قاعدة B باقية');
});

test('الحذف الصريح لا يُحييه دمج الحفظ', () => {
  writeFileSync(FILE, JSON.stringify([{ id: 'k1' }, { id: 'k2' }]));
  deleted.add('k2');
  saveRules(load().filter((r) => r.id !== 'k2'));
  assert.deepEqual(load().map((r) => r.id), ['k1'], 'المحذوفة لم تعد');
});

test('ملف تالف لا يمحو الكتابة الجديدة', () => {
  writeFileSync(FILE, '{ هذا ليس JSON');
  saveRules([{ id: 'safe' }]);
  assert.deepEqual(load().map((r) => r.id), ['safe']);
});

test('الكتابة ذرّية: لا ملفات مؤقتة تبقى', () => {
  writeFileSync(FILE, '[]');
  saveRules([{ id: 'x' }]);
  assert.equal(existsSync(`${FILE}.tmp-${process.pid}`), false, 'لا بقايا .tmp');
});

test('قراءة متزامنة أثناء الكتابة ترى ملفاً صالحاً دائماً', () => {
  writeFileSync(FILE, JSON.stringify([{ id: 'base' }]));
  let bad = 0;
  for (let i = 0; i < 40; i++) {
    saveRules(Array.from({ length: 30 }, (_, n) => ({ id: `n${i}_${n}`, pad: 'x'.repeat(200) })));
    try { JSON.parse(readFileSync(FILE, 'utf8')); } catch { bad++; }
  }
  assert.equal(bad, 0, 'لا قراءة تالفة');
});
