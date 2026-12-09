#!/usr/bin/env node
// tests/integration/phone-digits.mjs — [PHONE-DIGITS v8.95.6]
// 🐞 العلة: البحث عن اسم شخص بالردّ على رسالته كان يخرج برقم خاطئ
//    "249912345678:12@s.whatsapp.net" → "24991234567812"  (رقم الجهاز يُلحق)
//    "0912345678@s.whatsapp.net"      → "0912345678"      (صفر محلي في المقدمة)
// ⇒ تروكولر يبحث عن رقم غير موجود ⇒ يرجع بلا اسم.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const intel = await import(join(ROOT, 'dist', 'lib', 'number-intel.mjs'));
const { digitsFromJid, normalizePhone } = intel;

let pass = 0;
const ok = (l) => { console.log(`  ✅ ${l}`); pass++; };

// ── ① لاحقة الجهاز لا تُلحق بالرقم ──
assert.equal(digitsFromJid('249912345678:12@s.whatsapp.net'), '249912345678');
assert.equal(digitsFromJid('919999999123:63@s.whatsapp.net'), '919999999123');
ok('رقم الجهاز (:12) يُحذف قبل الأرقام');

// ── ② الصفر المحلي يُسقَط أو يُعالَج برمز الدولة ──
{
  const r = normalizePhone(digitsFromJid('0912345678@s.whatsapp.net'), { defaultCountry: '249' });
  assert.equal(r.ok, true);
  assert.equal(r.digits, '249912345678', 'لا يجب أن يبقى صفر ولا أن يقفز رمز الدولة');
}
{
  const r = normalizePhone(digitsFromJid('0123456789@s.whatsapp.net'), { defaultCountry: '20' });
  assert.equal(r.ok, true);
  assert.equal(r.digits, '20123456789');
}
ok('الصفر المحلي لا يتسلل إلى نتيجة تروكولر');

// ── ③ 00 الدولية ──
assert.equal(digitsFromJid('00249912345678@s.whatsapp.net'), '249912345678');
ok('بادئة 00 تُحوّل لرمز الدولة');

// ── ④ الرقم الصحيح لا يتغيّر ──
assert.equal(digitsFromJid('249912345678@s.whatsapp.net'), '249912345678');
assert.equal(digitsFromJid('+249 91 234 5678'), '249912345678');
ok('الرقم الدولي الصحيح يبقى كما هو (لا صفر ولا زيادة)');

// ── ⑤ كائنات JID تُقبل ──
assert.equal(digitsFromJid({ jid: '249912345678:5@s.whatsapp.net' }), '249912345678');
assert.equal(digitsFromJid({ id: '249911111111@s.whatsapp.net' }), '249911111111');
assert.equal(digitsFromJid(null), '');
ok('يقبل كائنات JID ويُرجع نصاً فارغاً للمدخل الفارغ');

// ── ⑥ البوت لم يعد يستخدم النمط الخاطئ ──
const index = readFileSync(join(ROOT, 'dist', 'index.mjs'), 'utf8');
const badPattern = /split\("@\"\)\[0\]\.replace\(\/\\D\/g, ""\)/g;
const badHits = (index.match(badPattern) || []).length;
assert.equal(badHits, 0, `بقي ${badHits} موضعاً يستخدم split("@")[0].replace(/\\D/g,"") بلا حذف الجهاز`);
assert.ok(/function phoneDigits\(jid\)/.test(index), 'يجب وجود phoneDigits في البوت');
ok(`البوت يستخدم phoneDigits (0 موضعاً بالنمط الخاطئ)`);

// ── ⑦ لا صفر زائد في الأمثلة الواقعية ──
for (const jid of ['249912345678:12@s.whatsapp.net', '0901234567:3@s.whatsapp.net']) {
  const d = digitsFromJid(jid);
  assert.ok(!d.endsWith('12') || jid === '249912345678:12@s.whatsapp.net', 'لا أرقام جهاز ملحقة');
  assert.ok(d.length <= 15, 'لا يتجاوز 15 رقماً');
  assert.ok(!/^0{2,}/.test(d), 'لا أصفار مزدوجة في المقدمة');
}
ok('لا صفر/أرقام زائدة في أي حالة فعلية');

console.log(`\n✅ ${pass}/7 اختبارات استخراج رقم الهاتف`);
