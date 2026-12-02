import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const idx = readFileSync(new URL('../../dist/index.mjs', import.meta.url), 'utf8');
const seg = idx.slice(idx.indexOf('async function _connectPairing('), idx.indexOf('async function _connectPairing(') + 32000);

test('515 restartRequired بعد إدخال الكود يُعاد الاتصال به بدون كود جديد', () => {
  assert.match(seg, /\[PAIRING-515\]/);
  assert.match(seg, /if \(statusCode === 515\)/);
  assert.match(seg, /_connectPairing\(sessKey, chatId, cleanPhone, false, userId\), 2e3\)/);
});

test('لا نطلب كوداً جديداً إذا كانت الجلسة مسجّلة أو الكود ساري', () => {
  assert.match(idx, /function _pairingNeedsNewCode\(cur, authState\)/);
  assert.match(idx, /authState\?\.creds\?\.registered\) return false/);
  assert.match(seg, /_pairingNeedsNewCode\(cur, authState\), userId\), delay2\)/);
  assert.match(seg, /_pairingNeedsNewCode\(cur, authState\), userId\), delayConflict\)/);
});

test('سوكت واحد فقط أثناء الربط (منع «جاري تسجيل الدخول» الأبدي)', () => {
  assert.match(seg, /\[PAIRING-SINGLE\]/);
  assert.match(seg, /s\.sockAt = Date\.now\(\)/);
  assert.match(seg, /Date\.now\(\) - s\.sockAt < 120e3/);
});

test('الكود المنتهي يُغلق الجلسة ويطلب كوداً جديداً', () => {
  assert.match(seg, /\[PAIRING-EXPIRE\]/);
  assert.match(seg, /_PAIRING_CODE_TTL_MS \+ _PAIRING_CODE_GRACE_MS/);
  assert.match(idx, /event: "code-expired"/);
  assert.match(idx, /statusCode: 408/);
  assert.match(seg, /_expirePairingSession\(sessKey, st\)/);
});

// ── v8.16.6: إصدار WhatsApp Web + ساعة السيرفر + جلسات تالفة ──
test('يُمرَّر إصدار WhatsApp Web الحيّ من sw.js (وإلا رفض الخادم الربط بـ405)', () => {
  // المصدر: WhiskeySockets/Baileys#2679 و#2691 — الإصدار المدمج قديم وواتساب
  // يرفضه بـ405 (client_too_old) فيمنع إكمال ربط الجهاز.
  assert.match(idx, /\[WA-VERSION\]/);
  assert.match(idx, /installedBaileys\.fetchLatestWaWebVersion/);
  assert.match(idx, /web\.whatsapp\.com\/sw\.js/);
  assert.match(idx, /WA_VERSION_MODE/);
  assert.match(idx, /_invalidateWaVersion/);
  assert.match(idx, /function makeBaileysSocket\(authState, version\)/);
  assert.match(idx, /\.\.\.\(version \? \{ version \} : \{\}\)/);
  assert.match(idx, /makeBaileysSocket\(authState, _vq\)/);
});

test('فحص فرق ساعة السيرفر عن واتساب', () => {
  assert.match(idx, /\[CLOCK-SKEW\]/);
  assert.match(idx, /Math\.abs\(skew\) > 60/);
});

test('تنظيف بقايا/جلسات تالفة قبل الربط', () => {
  assert.match(idx, /\[PAIRING-CLEAN\]/);
  assert.match(idx, /\[PAIRING-CORRUPT\]/);
  assert.match(idx, /fs6\.renameSync\(authDir, bak\)/);
  assert.match(idx, /\[PAIRING-DIAG\] registered=/);
});

// ── v8.16.7: السبب الجذري — creds لم تُحفظ بعد 515 ⇒ QR بدل اكتمال الربط ──
test('saveCreds يُحدَّث مع الحالة الجديدة بعد التنظيف', () => {
  assert.match(seg, /saveCreds = _fresh\.saveCreds/);
  assert.match(seg, /saveCreds = _fresh0\.saveCreds/);
});

test('515 يُفكِّك السوكت الميت حتى لا يمنع الحرس إعادة الاتصال', () => {
  assert.match(seg, /\[PAIRING-515\] السوكت ميت فعلاً/);
  assert.match(seg, /_teardownSock\(sock\)/);
  assert.match(seg, /const _reg = !!authState\?\.creds\?\.registered/);
});

test('حرس السوكت المكرر لا يمنع إعادة الاتصال بسوكت مغلق', () => {
  assert.match(seg, /s\.sockAt && Date\.now\(\) - s\.sockAt < 120e3/);
  assert.match(seg, /!_socketLifecycle\.get\(s\.sock\)\?\.cleaned/);
});

test('الجلسة الميتة 401 تُنقل خارج مجلد الجلسات (لا حلقة في كل إقلاع)', () => {
  assert.match(idx, /\[SESSION-QUARANTINE\]/);
  assert.match(idx, /_dead_sessions/);
  assert.match(idx, /_quarantineAuth\(sessKey, "401"\)/);
});

// ── v8.19.0: 515 غير مسجّل = جلسة ميتة، لا QR فوق نفس المفاتيح ──
test('515 بلا تسجيل يحجر الجلسة ويطلب محاولة pairing جديدة', () => {
  assert.match(seg, /\[PAIRING-515-UNREGISTERED\]/);
  assert.match(seg, /_failPairingSession\(sessKey, cur, \{ statusCode: 515/);
  assert.doesNotMatch(seg, /\[PAIRING-FALLBACK-QR\]/);
});

test('سجل تشخيص الربط يُكتب على القرص', () => {
  assert.match(idx, /function _writePairDiag\(entry\)/);
  assert.match(idx, /wa-pairing-diag\.json/);
  assert.match(idx, /event: "close515", statusCode: 515, registered: _reg/);
});

// ── v8.16.9: «الكود خطأ» — انتظار فتح السوكت + نفس السوكت + هدوء المشرف ──
test('لا نطلب الكود قبل إشارة الجاهزية (أول حدث qr) ولا نعد connecting جاهزية', () => {
  // المصدر: baileys.wiki/authentication/pairing-code + WhiskeySockets/Baileys#2590
  assert.match(idx, /\[PAIRING-QR-TRIGGER\]/);
  assert.match(seg, /handshake-signal/);
  assert.match(seg, /_pairReady/);
  assert.match(seg, /PAIRING_QR_TRIGGER_MS/);
  assert.match(idx, /waitForOfficialSocketOpen/);
  assert.doesNotMatch(seg, /connection === "connecting".*socketReady/);
});

test('كود واحد لكل سوكت: لا سلّم إعادة محاولة يطيل الزمن', () => {
  assert.match(idx, /async function _requestPairingCodeSafe\(sock, phone, tries = 1, gapMs = 3000\)/);
  assert.match(seg, /await _requestPairingCodeSafe\(sock, cleanPhone, 1, 0\)/);
  assert.match(idx, /__pairingCodeRequested/);
  assert.match(idx, /\[PAIRING-CODE-TRY\]/);
  assert.match(seg, /\[PAIRING-SAME-SOCKET\]/);
  assert.doesNotMatch(seg, /retrying with fresh socket/);
});

test('المشرف يحمي الكود الساري وينهي الكود المنتهي دون إعادة استخدامه', () => {
  assert.match(idx, /\[PAIRING-GRACE\]/);
  assert.match(idx, /_PAIRING_CODE_TTL_MS = 60e3/);
  assert.match(idx, /_expirePairingSession\(key, st0\)/);
});

// ── v8.19.0: منع الكود القديم وإظهار سبب الرفض ──
test('لا يُعاد استخدام كود منتهي أو جلسة pairing قديمة', () => {
  assert.match(idx, /\[PAIRING-CODE-LIFETIME\]/);
  assert.match(idx, /return !cur\?\.pairingCode \|\| _pairingCodeExpired\(cur\);/);
  assert.match(idx, /\[PAIRING-STALE-GUARD\]/);
});

test('QR يُرسل فقط عند الطلب الصريح (مش تلقائياً عند الإقلاع)', () => {
  assert.match(idx, /\[QR-ON-DEMAND\]/);
  assert.match(idx, /if \(!session\.qrRequested\) \{/);
  assert.match(idx, /qrRequested: true, \/\/ \[QR-ON-DEMAND\]/);
});

test('الكود الرسمي يُحفظ ويُعرض كما أعادته WhatsApp دون توليد أو تنسيق من التطبيق', () => {
  assert.match(idx, /function _normalizePairingCode\(raw\)/);
  assert.match(idx, /function _displayPairingCode\(raw\)/);
  assert.match(idx, /preserveOfficialPairingCode/);
  assert.match(idx, /displayOfficialPairingCode/);
  assert.match(idx, /requestOfficialPairingCodeSafe/);
  assert.match(idx, /preserveOfficialPairingCode/);
  assert.doesNotMatch(idx, /requestPairingCode\(phone, custom\)/);
});

// ── v8.18.0: دروس بوت STEAM ──
test('كود الربط يُطلب بعد إشارة الـqr لا بتأخير أعمى', () => {
  assert.match(idx, /\[PAIRING-QR-TRIGGER\]/);
  assert.match(seg, /_qrSignal/);
  assert.match(idx, /waitForSocketOpen/);
});

test('مخزن مفاتيح قابل للتخزين المؤقت (makeCacheableSignalKeyStore)', () => {
  assert.match(idx, /installedBaileys\.makeCacheableSignalKeyStore\(authState\.keys, baileysLogger\)/);
});

test('لا إغراق بأكواد متتابعة (كود حديث < 20 ثانية)', () => {
  assert.match(seg, /Date\.now\(\) - \(_c\.codeAt \|\| 0\) < 20e3/);
});

test('هوية pairing في runtime هي Web نفسها التي تعمل في alsmanu5', () => {
  assert.match(idx, /browser: installedBaileys\.Browsers\.ubuntu\("Chrome"\)/);
  assert.doesNotMatch(idx, /installedBaileys\.Browsers\.android\("Chrome"\)/);
});
