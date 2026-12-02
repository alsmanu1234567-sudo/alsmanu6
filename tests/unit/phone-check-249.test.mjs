import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const idx = readFileSync(new URL('../../dist/index.mjs', import.meta.url), 'utf8');

test('فحص شكل الرقم السوداني قبل بدء الربط', () => {
  assert.match(idx, /\[NUMBER-CHECK\]/);
  assert.match(idx, /function _checkPhoneShape\(digits\)/);
  assert.match(idx, /الجوالات السودانية تبدأ بـ 9 أو 1 بعد 249/);
  assert.match(idx, /\/\^\[91\]\//);
  assert.match(idx, /nat\.length !== 9/);
});

test('رفض فوري 401 بعد إصدار الكود = اقتران مرفوض (رسالة واضحة)', () => {
  assert.match(idx, /\[PAIRING-401\]/);
  assert.match(idx, /event: "401-rejected"/);
  assert.match(idx, /واتساب رفض اقتران هذا الرقم/);
});

// ── v8.19.0: تقييد واتساب لمحاولات الربط المتكررة (تقييد IP) ──
test('تهدئة محاولات الربط بعد فشلين 401 في 15 دقيقة', () => {
  assert.match(idx, /\[PAIRING-COOLDOWN\]/);
  assert.match(idx, /pairing-401\.json/);
  assert.match(idx, /_st\.fails >= 2\) _st\.until = Date\.now\(\) \+ 30 \* 60e3/);
  assert.match(idx, /واتساب يقيّد محاولات الربط الآن/);
});

// ── الافتراضي = إصدار WhatsApp Web الحيّ (إصلاح 405)، والمدمج متاح بمتغير بيئة ──
// المصدر: WhiskeySockets/Baileys#2679 — الإصدار المدمج يُرفض بـ405 فيمنع الربط.
test('الافتراضي إصدار حيّ من sw.js مع إمكانية WA_VERSION_MODE=bundled', () => {
  assert.match(idx, /\[WA-VERSION-LIVE\]/);
  assert.match(idx, /WA_VERSION_MODE \|\| ""\)\.toLowerCase\(\) === "bundled"/);
  assert.match(idx, /installedBaileys\.fetchLatestWaWebVersion/);
  assert.match(idx, /WA_VERSION_TIMEOUT_MS/);
});

// ── طلب الكود لا يحدث أثناء connecting؛ الإشارة هي أول حدث qr ──
test('لا طلب كود أثناء connecting؛ الإشارة أول حدث qr ثم احتياط WebSocket', () => {
  assert.match(idx, /\[PAIRING-QR-TRIGGER\]/);
  assert.match(idx, /waitForOfficialSocketOpen/);
  assert.match(idx, /const _qrSignal = await Promise\.race\(\[/);
  assert.match(idx, /if \(!_qrSignal\) \{[\s\S]*?_waitSocketOpen\(sessKey, sock, 5e3\)/);
  assert.ok(!/connection === "connecting" \|\| update\?\.qr \) && !authState/.test(idx));
  assert.doesNotMatch(idx, /connection === "connecting".*socketReady/);
});

test('حرس تسمّم creds.me بلا تسجيل', () => {
  assert.match(idx, /\[PAIRING-POISON v8\.19\.2\]/);
  assert.match(idx, /!authState\?\.creds\?\.registered && authState\?\.creds\?\.me/);
});
