import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARKER = "// PAIRING_LIFECYCLE_PATCH_V2";

function replaceOnce(source, oldText, newText, label) {
  const count = source.split(oldText).length - 1;
  if (count !== 1) throw new Error(`[PAIRING-PATCH] ${label}: expected one match, got ${count}`);
  return source.replace(oldText, newText);
}

function upgradeMarkedIndex(source) {
  let out = source;
  const replaceIfPresent = (oldText, newText) => {
    if (out.includes(oldText) && !out.includes(newText)) out = out.replace(oldText, newText);
  };

  // A generated bundle can already contain V2's marker while still carrying
  // the pre-fix runtime. Upgrade those known fragments instead of trusting the
  // marker and silently booting the old pairing path.
  if (!out.includes("var _pairingStartInFlight")) {
    replaceIfPresent(
      'var _pendingConnect = /* @__PURE__ */ new Map(); // userId → sessKey (آخر عملية ربط جارية)',
      'var _pendingConnect = /* @__PURE__ */ new Map(); // userId → sessKey (آخر عملية ربط جارية)\nvar _pairingStartInFlight = /* @__PURE__ */ new Map(); // sessKey → unified start promise',
    );
    const oldStart = 'async function startPairingSession(userId, chatId, phoneNumber) {\n  const cleanPhone = phoneNumber.replace(/\\D/g, "");';
    if (out.includes(oldStart)) {
      const newStart = String.raw`async function startPairingSession(userId, chatId, phoneNumber) {
  const cleanPhone = String(phoneNumber || "").replace(/\D/g, "");
  const sessKey = String(userId) + "_" + cleanPhone;
  if (_pairingStartInFlight.has(sessKey)) {
    try { logger.info({ userId, sessKey }, "[PAIRING-SINGLETON] جلسة الربط الموحدة قيد التنفيذ — إعادة استخدام نفس الوعد"); } catch { }
    return _pairingStartInFlight.get(sessKey);
  }
  const run = _startPairingSessionOnce(userId, chatId, phoneNumber);
  _pairingStartInFlight.set(sessKey, run);
  try { return await run; }
  finally { if (_pairingStartInFlight.get(sessKey) === run) _pairingStartInFlight.delete(sessKey); }
}
async function _startPairingSessionOnce(userId, chatId, phoneNumber) {
  const cleanPhone = String(phoneNumber || "").replace(/\D/g, "");`;
      out = out.replace(oldStart, newStart);
    }
  }

  if (!out.includes("function preserveOfficialPairingCode")) {
    const normalizeStart = out.indexOf("function _normalizePairingCode(raw) {");
    const displayStart = out.indexOf("function _displayPairingCode(raw) {", normalizeStart);
    const displayEnd = displayStart < 0 ? -1 : out.indexOf("\n}", displayStart);
    if (normalizeStart >= 0 && displayStart > normalizeStart && displayEnd > displayStart) {
      const exactHelpers = `function preserveOfficialPairingCode(raw) {
  const code = typeof raw === "string" ? raw : String(raw ?? "");
  if (!/^[A-Za-z0-9]{8}$/.test(code)) throw new Error("WhatsApp returned an invalid pairing code");
  return code;
}
function displayOfficialPairingCode(raw) {
  return preserveOfficialPairingCode(raw);
}
function _normalizePairingCode(raw) { return preserveOfficialPairingCode(raw); }
function _displayPairingCode(raw) { return displayOfficialPairingCode(raw); }`;
      out = out.slice(0, normalizeStart) + exactHelpers + out.slice(displayEnd + 2);
    }
  }

  if (!out.includes("const requestOfficialPairingCodeSafe")) {
    const needle = "\nfunction _pairingNeedsNewCode";
    if (out.includes(needle)) out = out.replace(needle, "\nconst requestOfficialPairingCodeSafe = _requestPairingCodeSafe;" + needle);
  }

  if (!out.includes("waitForOfficialSocketOpen") && out.includes("async function _waitSocketOpen")) {
    const waitStart = out.indexOf("// [PAIRING-WAIT-OPEN]");
    const waitEnd = out.indexOf("// [PAIRING-SAME-SOCKET]", waitStart);
    if (waitStart >= 0 && waitEnd > waitStart) {
      const waitBlock = String.raw`// [PAIRING-WAIT-OPEN] لا نطلب الكود قبل أن يفتح WebSocket فعلاً.
const _pairingSocketStartedAt = new WeakMap();
function _pairingSocketStartTime(sock) {
  let startedAt = _pairingSocketStartedAt.get(sock);
  if (!startedAt) { startedAt = Date.now(); _pairingSocketStartedAt.set(sock, startedAt); }
  return startedAt;
}
function _waitPairingReadyFloor(startedAt, minimumMs = 5e3) {
  const remaining = Math.max(0, (Number(minimumMs) || 0) - (Date.now() - startedAt));
  if (!remaining) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, remaining));
}
async function waitForOfficialSocketOpen(sock, ms = 15e3) {
  if (!sock) return false;
  if (sock.ws?.isOpen === true || sock.ws?.readyState === 1) return true;
  if (typeof sock.waitForSocketOpen !== "function") return false;
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => sock.waitForSocketOpen()).then(() => true),
      new Promise((resolve) => { const timer = setTimeout(() => resolve(false), ms); timer.unref?.(); }),
    ]);
    return result !== false;
  } catch { return false; }
}
async function _waitSocketOpen(sessKey, sock, ms = 15e3) {
  if (!sock) return false;
  const startedAt = _pairingSocketStartTime(sock);
  const ready = await waitForOfficialSocketOpen(sock, ms);
  if (!ready) return false;
  if (sessions.get(sessKey)?.cancelled || _socketLifecycle.get(sock)?.cleaned) return false;
  await _waitPairingReadyFloor(startedAt, 5e3);
  return true;
}
`;
      out = out.slice(0, waitStart) + waitBlock + out.slice(waitEnd);
    }
  }

  if (!out.includes("if (!await _waitSocketOpen(sessKey, sock, 15e3))")) {
    replaceIfPresent(
      '      if (!sock || _socketLifecycle.get(sock)?.cleaned) throw new Error("pairing socket is no longer active");\n      const code = await sock.requestPairingCode(phone);',
      '      if (!sock || _socketLifecycle.get(sock)?.cleaned) throw new Error("pairing socket is no longer active");\n      const owner = [...sessions.entries()].find(([, entry]) => entry?.sock === sock);\n      const codOwner = [..._codSessions.entries()].find(([, entry]) => entry?.sock === sock);\n      const sessKey = owner?.[0] || codOwner?.[0] || "";\n      if (!await _waitSocketOpen(sessKey, sock, 15e3)) throw Object.assign(new Error("WhatsApp socket is not open"), { statusCode: 408 });\n      const code = await sock.requestPairingCode(phone);',
    );
  }

  if (!out.includes("!_socketLifecycle.get(s.sock)?.cleaned")) {
    replaceIfPresent(
      '  if (s.sock && s.sockAt && Date.now() - s.sockAt < 120e3 &&\n      (s.sock?.ws?.readyState === 0 || s.sock?.ws?.readyState === 1) &&',
      '  if (s.sock && s.sockAt && Date.now() - s.sockAt < 120e3 &&\n      !_socketLifecycle.get(s.sock)?.cleaned &&\n      (s.sock?.ws?.readyState === 0 || s.sock?.ws?.readyState === 1) &&',
    );
  }

  return applyOwnershipFixes(out);
}

// [PAIRING-OWNERSHIP] إصلاحات لا بد أن تصل إلى الباندل سواء كان يُرقّع من
// الصفر أو كان يحمل marker قديماً. آمنة للتكرار (idempotent).
function applyOwnershipFixes(source) {
  let out = source;

  // [PAIRING-READY-FIX] نسخة أقدم كانت تنتظر إشارة qr أو مهلة عمياء قبل طلب
  // الكود. نستبدلها بانتظار lifecycle الـWebSocket الرسمي + أرضية خمس ثوانٍ.
  const oldReady = / {6}\/\/ \[PAIRING-READY-FIX\] كأسمانو5[\s\S]*?"\[PAIRING-READY\] إشارة جاهزية الاقتران"\);\n {8}\} catch \{ \}\n {6}\}/g;
  out = out.replace(
    oldReady,
    String.raw`      // [PAIRING-READY-FIX] لا نستخدم connecting أو مهلة عمياء كجاهزية.
      // ننتظر lifecycle الرسمي للـ WebSocket، ثم نحافظ على أرضية 5 ثوانٍ
      // محسوبة من إنشاء هذا السوكت قبل طلب الكود الرسمي.
      const socketReady = await _waitSocketOpen(sessKey, sock, 15e3);
      try { logger.info({ socketReady, registered: !!authState?.creds?.registered }, "[PAIRING-READY] جاهزية WebSocket لطلب الكود"); } catch { }
      if (!socketReady) throw Object.assign(new Error("WhatsApp socket did not become ready before pairing code request"), { statusCode: 408 });`,
  );

  // [PAIRING-UNIFIED-BOT] تيليجرام يستخدم نفس دالة الجلسة الموحدة التي يستخدمها الويب.
  // لا نشترط شكلاً محدداً لبقية الخصائص: نضيف startPairingSession إن غابت فقط.
  out = out.replace(/_mmMod\.setDeps\(\{(?![^}]*\bstartPairingSession\b)/, "_mmMod.setDeps({ startPairingSession,");

  // [PAIRING-READY-FLOOR] عتبة الجاهزية تُقرأ من البيئة (PAIRING_READY_FLOOR_MS)
  // بدل رقم مدفون في الكود، والافتراضي يبقى 5 ثوانٍ كما في النسخة الناجحة.
  if (out.includes("function _waitPairingReadyFloor(startedAt, minimumMs = 5e3) {")) {
    out = out.replace(
      "function _waitPairingReadyFloor(startedAt, minimumMs = 5e3) {",
      "const _PAIRING_READY_FLOOR_MS = (() => {\n  const raw = Number(process.env.PAIRING_READY_FLOOR_MS);\n  return Number.isFinite(raw) && raw >= 0 ? raw : 5e3;\n})();\nfunction _waitPairingReadyFloor(startedAt, minimumMs = _PAIRING_READY_FLOOR_MS) {",
    );
  }
  if (out.includes("_waitPairingReadyFloor(startedAt, 5e3)")) {
    out = out.replaceAll("_waitPairingReadyFloor(startedAt, 5e3)", "_waitPairingReadyFloor(startedAt, _PAIRING_READY_FLOOR_MS)");
  }

  // [PAIRING-UNIFIED-BOT] تيليجرام والويب يستخدمان نفس دالة الجلسة الموحدة.
  if (out.includes("myMsgsService:createMyMsgsWebService({getUser,inMemoryDB})")) {
    out = out.replace(
      "myMsgsService:createMyMsgsWebService({getUser,inMemoryDB})",
      "myMsgsService:createMyMsgsWebService({getUser,inMemoryDB,startPairingSession})",
    );
  }
  if (out.includes("metaAiImage:_myMsgsMetaImage})")) {
    out = out.replace(
      "metaAiImage:_myMsgsMetaImage})",
      "metaAiImage:_myMsgsMetaImage,startPairingSession})",
    );
  }

  return out;
}

function patchIndex(source) {
  if (source.includes(MARKER)) {
    const upgraded = upgradeMarkedIndex(source);
    return { source: upgraded, changed: upgraded !== source };
  }
  let out = source;

  out = replaceOnce(
    out,
    'var _pairingCodeInFlight = /* @__PURE__ */ new Set(); // [FIX-DUP-CODE] منع طلب كودين لنفس الرقم',
    'var _pairingCodeInFlight = /* @__PURE__ */ new Map(); // [FIX-DUP-CODE] sessKey → socket',
    "in-flight lock"
  );

  // [PAIRING-SINGLETON] Telegram and Web must share one start promise per user/phone.
  out = replaceOnce(
    out,
    'var _pendingConnect = /* @__PURE__ */ new Map(); // userId → sessKey (آخر عملية ربط جارية)',
    'var _pendingConnect = /* @__PURE__ */ new Map(); // userId → sessKey (آخر عملية ربط جارية)\nvar _pairingStartInFlight = /* @__PURE__ */ new Map(); // sessKey → unified start promise',
    "unified pairing start lock"
  );
  out = replaceOnce(
    out,
    'async function startPairingSession(userId, chatId, phoneNumber) {\n  const cleanPhone = phoneNumber.replace(/\\D/g, "");',
    String.raw`async function startPairingSession(userId, chatId, phoneNumber) {
  const cleanPhone = String(phoneNumber || "").replace(/\D/g, "");
  const sessKey = String(userId) + "_" + cleanPhone;
  if (_pairingStartInFlight.has(sessKey)) {
    try { logger.info({ userId, sessKey }, "[PAIRING-SINGLETON] جلسة الربط الموحدة قيد التنفيذ — إعادة استخدام نفس الوعد"); } catch { }
    return _pairingStartInFlight.get(sessKey);
  }
  const run = _startPairingSessionOnce(userId, chatId, phoneNumber);
  _pairingStartInFlight.set(sessKey, run);
  try { return await run; }
  finally { if (_pairingStartInFlight.get(sessKey) === run) _pairingStartInFlight.delete(sessKey); }
}
async function _startPairingSessionOnce(userId, chatId, phoneNumber) {
  const cleanPhone = String(phoneNumber || "").replace(/\D/g, "");`,
    "unified startPairingSession wrapper"
  );

  out = replaceOnce(
    out,
    'if (_isCancelledKey(sessKey)) { _teardownSock(sock, { userId, sessKey, reason: "cancelled-key" }); return; }',
    'if (_isCancelledKey(sessKey)) { try { sock.ws?.close?.(); } catch { } return; }',
    "stale cancelled socket guard"
  );

  out = replaceOnce(
    out,
    String.raw`          // كود حديث (أقل من 45 ثانية) → تجاهل الـQR تماماً وانتظر إدخال الكود
          const _codeAge = cur.codeAt ? (Date.now() - cur.codeAt) : Infinity;
          if (cur.pairingCode && _codeAge < 45e3) {
            try { logger.info({ userId, sessKey, ageMs: _codeAge }, "[WA] تجاهل QR: كود ربط حديث سارٍ"); } catch { }
            return;
          }
          cur.codeReq = (cur.codeReq || 0) + 1;`,
    String.raw`          // كود ساري → تجاهل الـQR تماماً وانتظر إدخال الكود؛ لا نبدّل السوكت
          // ولا نطلب كوداً آخر أثناء مهلة الكود الرسمي.
          if (cur.pairingCode && !_pairingCodeExpired(cur)) {
            try { logger.info({ userId, sessKey, ageMs: _pairingCodeAge(cur) }, "[WA] تجاهل QR: كود ربط سارٍ"); } catch { }
            return;
          }
          if (cur.pairingCode && _pairingCodeExpired(cur)) {
            _expirePairingSession(sessKey, cur);
            return;
          }
          cur.codeReq = (cur.codeReq || 0) + 1;`,
    "QR pairing TTL guard"
  );

  out = replaceOnce(
    out,
    '  const sessKey = `${userId}_${cleanPhone}`;\n  _clearCancelledKey(sessKey);',
    '  const sessKey = `${userId}_${cleanPhone}`;\n  _clearPairingFailure(sessKey);\n  _pairingCodeInFlight.delete(sessKey);\n  _clearCancelledKey(sessKey);',
    "new pairing resets failure state"
  );

  const helperBlock = String.raw`// [PAIRING-CODE-LIFETIME] كود واتساب قصير العمر. لا نعرضه بعد انتهاء المهلة
// ولا نعيد فتح جلسة تحمل creds.me/pairingCode قديمين؛ إعادة المحاولة تكون بطلب صريح
// من المستخدم، على جلسة جديدة ومفاتيح جديدة.
const _PAIRING_CODE_TTL_MS = 60e3;
const _PAIRING_CODE_GRACE_MS = 2e3;
const _pairingFailures = new Map();

function preserveOfficialPairingCode(raw) {
  // [PAIRING-CODE-EXACT] WhatsApp/Baileys يحددان القيمة الرسمية؛ لا نغيّرها.
  const code = typeof raw === "string" ? raw : String(raw ?? "");
  if (!/^[A-Za-z0-9]{8}$/.test(code)) throw new Error("WhatsApp returned an invalid pairing code");
  return code;
}
function displayOfficialPairingCode(raw) {
  // [PAIRING-CODE-EXACT] العرض مطابق للقيمة الرسمية، بلا uppercase أو شرطة.
  return preserveOfficialPairingCode(raw);
}
function _normalizePairingCode(raw) { return preserveOfficialPairingCode(raw); }
function _displayPairingCode(raw) { return displayOfficialPairingCode(raw); }
function _pairingCodeAge(session) {
  return session?.codeAt ? Math.max(0, Date.now() - Number(session.codeAt)) : Infinity;
}
function _pairingCodeExpired(session) {
  return !!session?.pairingCode && _pairingCodeAge(session) >= _PAIRING_CODE_TTL_MS;
}
function _pairingFailureText(statusCode, raw, fallback) {
  const code = Number(statusCode || 0);
  const detail = String(raw?.message || raw || "").replace(/\s+/g, " ").trim().slice(0, 220);
  const suffix = detail && !/^connection (closed|terminated|failure)$/i.test(detail)
    ? \` — \${detail}\` : "";
  return \`\${fallback}\${code ? \` (status \${code})\` : ""}\${suffix}\`;
}
function _recordPairingFailure(sessKey, details = {}) {
  const key = String(sessKey || "");
  if (!key) return;
  const statusCode = Number(details.statusCode || 0) || null;
  const error = _pairingFailureText(statusCode, details.raw || details.error, details.fallback || "تعذر إكمال ربط واتساب");
  _pairingFailures.set(key, {
    at: Date.now(), statusCode, error,
    reason: String(details.reason || "pairing-failed").slice(0, 80),
    phone: details.phone ? String(details.phone).replace(/\D/g, "").slice(0, 15) : null
  });
  for (const [oldKey, value] of _pairingFailures) {
    if (Date.now() - Number(value?.at || 0) > 10 * 60e3) _pairingFailures.delete(oldKey);
  }
  while (_pairingFailures.size > 200) _pairingFailures.delete(_pairingFailures.keys().next().value);
  return _pairingFailures.get(key);
}
function _getPairingFailure(sessKey) {
  const key = String(sessKey || "");
  const value = _pairingFailures.get(key);
  if (!value) return null;
  if (Date.now() - Number(value.at || 0) > 10 * 60e3) { _pairingFailures.delete(key); return null; }
  return value;
}
function _clearPairingFailure(sessKey) { _pairingFailures.delete(String(sessKey || "")); }
function _failPairingSession(sessKey, session, details = {}) {
  const cur = session || sessions.get(sessKey);
  _recordPairingFailure(sessKey, details);
  if (!cur) return;
  const sock = cur.sock;
  cur.cancelled = true;
  cur.state = "failed";
  cur.failureAt = Date.now();
  cur.failureReason = _getPairingFailure(sessKey)?.error || "تعذر إكمال ربط واتساب";
  cur.connState = "close";
  delete cur.pairingCode;
  delete cur.codeDisplay;
  delete cur.codeAt;
  _markCancelled(sessKey);
  try { if (sock) _teardownSock(sock, { userId: cur.userId, sessKey, reason: details.reason || "pairing-failed" }); } catch { }
  try { _quarantineAuth(sessKey, details.reason || "pairing-failed"); } catch { }
  cur.sock = null;
  sessions.set(sessKey, cur);
}
function _expirePairingSession(sessKey, session, reason = "انتهت صلاحية كود الربط؛ اطلب كوداً جديداً") {
  _writePairDiag({ sessKey, event: "code-expired", ageMs: _pairingCodeAge(session), statusCode: 408 });
  _failPairingSession(sessKey, session, {
    statusCode: 408, reason: "code-expired", fallback: reason,
    phone: String(session?.phoneNumber || "").replace(/\D/g, "")
  });
}
function _expireCodSession(key, entry, reason = "انتهت صلاحية كود الربط؛ استخدم /cod مرة أخرى") {
  const cur = _codSessions.get(key);
  if (!cur || (entry && cur !== entry) || cur.cancelled || cur.wasEverConnected) return;
  cur.cancelled = true;
  delete cur.pairingCode;
  delete cur.codeAt;
  _codSessions.delete(key);
  _markCancelled(key);
  _writePairDiag({ sessKey: key, event: "code-expired", statusCode: 408, phone: cur.phone || null });
  try { _teardownSock(cur.sock, { userId: cur.userId, sessKey: key, reason: "cod-code-expired" }); } catch { }
  try { _quarantineAuth(key, "cod-code-expired"); } catch { }
  try { cur.reply?.(reason); } catch { }
}

`;
  const helperBlockCode = helperBlock.replaceAll("\\`", "`").replaceAll("\\${", "${");

  out = replaceOnce(
    out,
    '// [PAIRING-NO-NEW-CODE] لا نطلب كوداً جديداً إذا كانت الجلسة قد سُجّلت (creds.registered)\n// أو إذا كان الكود الحالي ما زال صالحاً — طلب كود جديد يُلغي الكود الذي يدخله المستخدم\n// ويترك هاتفه عالقاً على «جاري تسجيل الدخول».\n',
    helperBlockCode,
    "pairing lifecycle helpers"
  );

  const requestNew = String.raw`// [PAIRING-SAME-SOCKET] إعادة المحاولة على **نفس** السوكت فقط أثناء مهلة الطلب؛
// لا نولّد كوداً مخصصاً من التطبيق. Baileys/WhatsApp يولّدان الكود الرسمي معاً.
// أرضية الخمس ثوانٍ مهمة كما في alsmanu5: ليست بديلاً عن جاهزية WS، بل
// تمنح مصافحة Noise/companion وقتاً للاستقرار وتقاس مرة واحدة لكل سوكت.
const _pairingSocketStartedAt = new WeakMap();
function _pairingSocketStartTime(sock) {
  let startedAt = _pairingSocketStartedAt.get(sock);
  if (!startedAt) { startedAt = Date.now(); _pairingSocketStartedAt.set(sock, startedAt); }
  return startedAt;
}
function _waitPairingReadyFloor(startedAt, minimumMs = 5e3) {
  const remaining = Math.max(0, (Number(minimumMs) || 0) - (Date.now() - startedAt));
  if (!remaining) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, remaining));
}
async function _waitPairingSocketOpen(sock, ms = 15e3, minimumMs = 5e3) {
  if (!sock) return false;
  const startedAt = _pairingSocketStartTime(sock);
  let ready = false;
  if (sock.ws?.isOpen === true || sock.ws?.readyState === 1) ready = true;
  else if (typeof sock.waitForSocketOpen !== "function") return false;
  else {
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => sock.waitForSocketOpen()).then(() => true),
        new Promise((resolve) => { const timer = setTimeout(() => resolve(false), ms); timer.unref?.(); }),
      ]);
      ready = result !== false;
    } catch { return false; }
  }
  if (!ready) return false;
  await _waitPairingReadyFloor(startedAt, minimumMs);
  return true;
}
async function _requestPairingCodeSafe(sock, phone, tries = 8, gapMs = 3000) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      if (!sock || _socketLifecycle.get(sock)?.cleaned) throw new Error("pairing socket is no longer active");
      const pairOwner = [...sessions.values()].find((entry) => entry?.sock === sock);
      const codOwner = [..._codSessions.values()].find((entry) => entry?.sock === sock);
      if ((!pairOwner && !codOwner) || pairOwner?.cancelled || codOwner?.cancelled) throw new Error("pairing socket is no longer the active session");
      if (!await _waitPairingSocketOpen(sock, 15e3)) throw Object.assign(new Error("WhatsApp socket is not open"), { statusCode: 408 });
      const code = await sock.requestPairingCode(phone);
      const normalized = _normalizePairingCode(code);
      try { logger.info({ attempt: i + 1, code: normalized }, "[PAIRING-CODE-TRY] تم إصدار كود WhatsApp الرسمي كما أعادته المكتبة"); } catch { }
      return normalized;
    } catch (e) {
      lastErr = e;
      const statusCode = Number(e?.output?.statusCode || e?.statusCode || 0) || null;
      try { logger.warn({ attempt: i + 1, statusCode, err: String(e?.message || e).slice(0, 160) }, "[PAIRING-CODE-TRY] فشل — إعادة المحاولة على نفس السوكت"); } catch { }
      if ([401, 403, 515].includes(statusCode)) break;
      if (i + 1 < tries) await new Promise((r) => setTimeout(r, gapMs));
    }
  }
  throw lastErr || new Error("requestPairingCode failed");
}
const requestOfficialPairingCodeSafe = _requestPairingCodeSafe;
`;
  const requestStart = out.indexOf("// [PAIRING-SAME-SOCKET]");
  const requestEnd = out.indexOf("function _pairingNeedsNewCode", requestStart);
  if (requestStart < 0 || requestEnd < 0) throw new Error("[PAIRING-PATCH] old pairing helper not found");
  out = out.slice(0, requestStart) + requestNew + out.slice(requestEnd);

  out = replaceOnce(
    out,
    String.raw`  // [PAIRING-LEARN-ALSMANU5] في المشروع القديم (alsmanu5) كان يُعاد الاتصال دائماً
  // بـ isFirstTime=false أي **بدون إلغاء كود المستخدم** — وهذا سبب نجاح الربط هناك.
  // الكود لا يُلغى بمرور الوقت؛ يُلغى فقط إذا لم يكن هناك كود أصلاً.
  return !cur?.pairingCode;`,
    String.raw`  // [PAIRING-CODE-LIFETIME] لا نعيد استخدام كود منتهي أو جلسة تحمل creds.me قديمة؛
  // بـ isFirstTime=false فقط عندما يكون الكود ما زال سارياً.
  return !cur?.pairingCode || _pairingCodeExpired(cur);`,
    "pairing needs new code"
  );

  out = replaceOnce(
    out,
    '        cur.retries = 0;\n        cur.conflicts = 0;\n        sessions.set(sessKey, cur);',
    '        cur.retries = 0;\n        cur.conflicts = 0;\n        delete cur.pairingCode;\n        delete cur.codeDisplay;\n        delete cur.codeAt;\n        _pairingCodeInFlight.delete(sessKey);\n        sessions.set(sessKey, cur);',
    "QR connected code cleanup"
  );

  const pairingStart = out.indexOf('async function _connectPairing(');
  if (pairingStart < 0) throw new Error("[PAIRING-PATCH] _connectPairing not found");
  let beforePairing = out.slice(0, pairingStart);
  let pairing = out.slice(pairingStart);

  // [PAIRING-READY-FIX] استبدال انتظار connecting/QR القديم بانتظار WebSocket
  // الفعلي. requestPairingCode لا يُستدعى قبل waitForSocketOpen في Baileys.
  const readyStart = pairing.indexOf('    if (isFirstTime && !authState.creds.registered) {');
  const readyLock = pairing.indexOf('      // [FIX-DUP-CODE]', readyStart);
  if (readyStart < 0 || readyLock < 0) throw new Error("[PAIRING-PATCH] old pairing ready block not found");
  const readyReplacement = String.raw`    if (isFirstTime && !authState.creds.registered) {
      const socketReady = await _waitPairingSocketOpen(sock, 15e3);
      try { logger.info({ socketReady, registered: !!authState?.creds?.registered }, "[PAIRING-READY] جاهزية WebSocket لطلب الكود"); } catch { }
      if (!socketReady) throw Object.assign(new Error("WhatsApp socket did not become ready before pairing code request"), { statusCode: 408 });
      if (sessions.get(sessKey)?.cancelled) return;
`;
  pairing = pairing.slice(0, readyStart) + readyReplacement + pairing.slice(readyLock);

  pairing = replaceOnce(pairing, 'if (statusCode === DR.loggedOut || statusCode === 401) {', 'if (statusCode === DR.loggedOut || statusCode === 401 || statusCode === 403) {', "pairing 401/403 branch");
  pairing = replaceOnce(
    pairing,
    '        logger.warn({ userId, sessKey, statusCode, wasEverConnected: cur.wasEverConnected }, "Pairing connection closed");\n',
    String.raw`        logger.warn({ userId, sessKey, statusCode, wasEverConnected: cur.wasEverConnected }, "Pairing connection closed");
        if (statusCode === 401 || statusCode === 403) {
          const _pairRejectStatus = Number(statusCode || 401);
          const _pairRejectRaw = String(lastDisconnect?.error?.message || "").slice(0, 180);
          const _pairRejectText = _pairingFailureText(_pairRejectStatus, _pairRejectRaw, "واتساب رفض طلب ربط هذا الرقم");
          _recordPairingFailure(sessKey, { statusCode: _pairRejectStatus, raw: _pairRejectRaw, reason: "whatsapp-rejected", fallback: "واتساب رفض طلب ربط هذا الرقم", phone: cleanPhone });
          _writePairDiag({ sessKey, event: "disconnect-rejected", statusCode: _pairRejectStatus, error: _pairRejectText, phone: cleanPhone });
        }
`,
    "pairing disconnect diagnostics"
  );

  const fallbackStart = pairing.indexOf('          if (!_reg) {\n            // [PAIRING-FALLBACK-QR]');
  if (fallbackStart < 0) throw new Error("[PAIRING-PATCH] old 515 QR fallback not found");
  const fallbackEnd = pairing.indexOf('          sessions.set(sessKey, cur);\n          try { logger.info', fallbackStart);
  if (fallbackEnd < 0) throw new Error("[PAIRING-PATCH] old 515 block end not found");
  const replacement515 = String.raw`          if (_reg) {
            // بعد نجاح pairing لا يجوز عرض الكود القديم أو إعادة طلبه.
            delete cur.pairingCode;
            delete cur.codeDisplay;
            delete cur.codeAt;
            cur.state = "reconnecting";
          }
          if (!_reg) {
            // [PAIRING-515-UNREGISTERED] لا نحوّل جلسة كود ميتة إلى QR فوق creds.me قديمة.
            const _pair515Raw = String(lastDisconnect?.error?.message || "").slice(0, 180);
            const _pair515Text = _pairingFailureText(515, _pair515Raw, "لم يثبت واتساب تسجيل الجهاز");
            _writePairDiag({ sessKey, event: "pairing-not-registered", statusCode: 515, error: _pair515Text });
            _failPairingSession(sessKey, cur, { statusCode: 515, raw: _pair515Raw, reason: "pairing-515-unregistered", fallback: "لم يثبت واتساب تسجيل الجهاز", phone: cleanPhone });
            try { logger.error({ userId, sessKey, statusCode: 515, error: _pair515Raw || null }, "[PAIRING-REJECT] 515 بدون تسجيل — أُغلقت الجلسة القديمة"); } catch { }
            if (botRef) await botRef.sendMessage(Number(chatId), "❌ *لم يكتمل ربط واتساب*\n\n" + _pair515Text + "\n\nاطلب كوداً جديداً لاحقاً؛ لن نعيد استخدام الكود السابق.", { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "🔢 كود جديد", callback_data: "connect_pairing" }], [{ text: "📷 ربط QR", callback_data: "connect_qr" }]] } }).catch(() => { });
            return;
          }
`;
  pairing = pairing.slice(0, fallbackStart) + replacement515 + pairing.slice(fallbackEnd);

  pairing = replaceOnce(
    pairing,
    String.raw`      // [FIX-DUP-CODE] لا تطلب كودين في نفس الوقت لنفس الرقم، ولا كوداً جديداً وكود سارٍ لم يمضِ 45ث
      {
        const _cur0 = sessions.get(sessKey);
        if (_pairingCodeInFlight.has(sessKey)) { try { logger.info({ sessKey }, "[PAIRING] طلب كود قيد التنفيذ — تجاهل الطلب المكرر"); } catch { } return; }
        if (_cur0?.pairingCode && Date.now() - (_cur0.codeAt || 0) < 45e3) { try { logger.info({ sessKey }, "[PAIRING] كود سارٍ موجود — لا نرسل ثانياً"); } catch { } return; }
        _pairingCodeInFlight.add(sessKey);
      }`,
    String.raw`      // [FIX-DUP-CODE] لا تطلب كودين في نفس الوقت لنفس الرقم، ولا كوداً جديداً أثناء TTL.
      {
        const _cur0 = sessions.get(sessKey);
        if (_pairingCodeInFlight.has(sessKey)) { try { logger.info({ sessKey }, "[PAIRING] طلب كود قيد التنفيذ — تجاهل الطلب المكرر"); } catch { } return; }
        if (_cur0?.pairingCode && !_pairingCodeExpired(_cur0)) { try { logger.info({ sessKey }, "[PAIRING] كود سارٍ موجود — لا نرسل ثانياً"); } catch { } return; }
        _pairingCodeInFlight.set(sessKey, sock);
      }`,
    "pairing request lock"
  );

  pairing = replaceOnce(
    pairing,
    '        const formatted = String(code);\n        const cur = sessions.get(sessKey);\n        if (cur) {\n          cur.pairingCode = formatted;\n          cur.codeAt = Date.now(); // [FIX-CODE-LOOP] عمر الكود لتفادي حلقة طلب أكواد\n          sessions.set(sessKey, cur);\n          _pairingCodeInFlight.delete(sessKey);',
    String.raw`        const formatted = _normalizePairingCode(code);
        const displayCode = _displayPairingCode(formatted);
        const cur = sessions.get(sessKey);
        if (!cur || cur.cancelled || cur.sock !== sock || _socketLifecycle.get(sock)?.cleaned) {
          // [PAIRING-STALE-GUARD] stale socket results never touch a newer pairing session.
          if (_pairingCodeInFlight.get(sessKey) === sock) _pairingCodeInFlight.delete(sessKey);
          return;
        }
        cur.pairingCode = formatted;
        cur.codeDisplay = displayCode;
        cur.codeAt = Date.now(); // [FIX-CODE-LOOP] عمر الكود لتفادي حلقة طلب أكواد
        sessions.set(sessKey, cur);
        _pairingCodeInFlight.delete(sessKey);`,
    "pairing code normalization and ownership"
  );

  pairing = replaceOnce(
    pairing,
    '          try { logger.info({ userId, sessKey }, "[PAIRING] تم تسليم كود الربط"); } catch { }\n        }\n        // [PAIRING-PHONE]',
    '        try { logger.info({ userId, sessKey }, "[PAIRING] تم تسليم كود الربط"); } catch { }\n        // [PAIRING-PHONE]',
    "remove old pairing if wrapper"
  );

  pairing = replaceOnce(pairing, '_writePairDiag({ sessKey, event: "code-issued", code: formatted, jid: _jid, phone: cleanPhone });', '_writePairDiag({ sessKey, event: "code-issued", code: formatted, displayCode, jid: _jid, phone: cleanPhone });', "pairing diagnostic display code");
  pairing = replaceOnce(pairing, '${formatted}\n\\`\\`\\`', '${displayCode}\n\\`\\`\\`', "pairing Telegram display code");

  const stuckStart = pairing.indexOf('        // [PAIRING-STUCK]');
  const stuckEnd = pairing.indexOf('        if (botRef) {\n          await botRef.sendMessage(', stuckStart);
  if (stuckStart < 0 || stuckEnd < 0) throw new Error("[PAIRING-PATCH] pairing stuck timer not found");
  const expiryTimer = String.raw`        // [PAIRING-EXPIRE] الكود الرسمي صالح 60 ثانية فقط، ثم تُغلق الجلسة وتُحجر.
        _socketTimeout(sock, async () => {
          const st = sessions.get(sessKey);
          if (!st || st.cancelled || st.wasEverConnected || st.connState === "open") return;
          if (!_pairingCodeExpired(st)) return;
          _expirePairingSession(sessKey, st);
          if (botRef) botRef.sendMessage(Number(chatId), "⌛ انتهت صلاحية كود الربط بعد 60 ثانية. اطلب كوداً جديداً.", { reply_markup: { inline_keyboard: [[{ text: "🔢 كود جديد", callback_data: "connect_pairing" }]] } }).catch(() => { });
        }, _PAIRING_CODE_TTL_MS + _PAIRING_CODE_GRACE_MS);
`;
  pairing = pairing.slice(0, stuckStart) + expiryTimer + pairing.slice(stuckEnd);

  const catchStart = pairing.indexOf('      } catch (pairingErr) {');
  if (catchStart < 0) throw new Error("[PAIRING-PATCH] pairing catch not found");
  let pBeforeCatch = pairing.slice(0, catchStart);
  let pCatch = pairing.slice(catchStart);
  pCatch = replaceOnce(
    pCatch,
    '        _pairingCodeInFlight.delete(sessKey);\n        logger.error({ pairingErr, userId, sessKey }, "requestPairingCode failed");\n        const cur = sessions.get(sessKey);\n        if (!cur || cur.cancelled) return;',
    String.raw`        logger.error({ pairingErr, userId, sessKey }, "requestPairingCode failed");
        const cur = sessions.get(sessKey);
        // لا تسمح لخطأ من سوكت قديم بقتل جلسة جديدة لنفس الرقم.
        if (!cur || cur.cancelled || cur.sock !== sock || _socketLifecycle.get(sock)?.cleaned) {
          if (_pairingCodeInFlight.get(sessKey) === sock) _pairingCodeInFlight.delete(sessKey);
          return;
        }
        _pairingCodeInFlight.delete(sessKey);`,
    "pairing catch stale guard"
  );
  pCatch = replaceOnce(
    pCatch,
    '        const isTimeoutErr = errMsg.includes("timed out") || errMsg.includes("408") || errMsg.includes("timeout")',
    '        const isTimeoutErr = [408, 428, 500, 503].includes(Number(pairingErr?.output?.statusCode || pairingErr?.statusCode || 0))\n          || errMsg.includes("timed out") || errMsg.includes("408") || errMsg.includes("timeout")',
    "pairing retry status codes"
  );
  pCatch = replaceOnce(pCatch, '              const f2 = String(code2);', '              const f2 = _normalizePairingCode(code2);\n              const d2 = _displayPairingCode(f2);', "retry normalization");
  pCatch = replaceOnce(
    pCatch,
    '              const c2 = sessions.get(sessKey);\n              if (c2) { c2.pairingCode = f2; c2.codeAt = Date.now(); sessions.set(sessKey, c2); }',
    String.raw`              const c2 = sessions.get(sessKey);
              if (!c2 || c2.cancelled || c2.sock !== sock || _socketLifecycle.get(sock)?.cleaned) return;
              c2.pairingCode = f2;
              c2.codeDisplay = d2;
              c2.codeAt = Date.now();
              sessions.set(sessKey, c2);`,
    "retry code ownership"
  );
  pCatch = replaceOnce(pCatch, ' + f2 + "\\n```\\n\\n" +', ' + d2 + "\\n```\\n\\n" +', "retry Telegram display code");
  const oldFallback = String.raw`            } catch (e2) {
              // [PAIRING-FALLBACK-QR] فشل متكرر ⇒ QR (لا يعتمد على النفق)
              try { logger.warn({ err: String(e2?.message || e2).slice(0, 120) }, "[PAIRING-FALLBACK-QR] تعذر إصدار الكود — تحويل إلى QR"); } catch { }
              try { const cc = sessions.get(sessKey); if (cc) { delete cc.phoneNumber; sessions.set(sessKey, cc); } } catch { }
              setTimeout(() => { _connectQr(sessKey, chatId, userId).catch(() => { }); }, 1200);
            }`;
  const newFallback = String.raw`            } catch (e2) {
              // [PAIRING-RETRY-FAILED] لا نحوّل جلسة كود ميتة إلى QR فوق نفس creds.me.
              const retrySession = sessions.get(sessKey);
              if (!retrySession || retrySession.cancelled || retrySession.sock !== sock || _socketLifecycle.get(sock)?.cleaned) return;
              const retryStatus = Number(e2?.output?.statusCode || e2?.statusCode || 0) || null;
              const retryText = _pairingFailureText(retryStatus, e2, "تعذر إصدار كود ربط واتساب بعد إعادة المحاولة");
              _writePairDiag({ sessKey, event: "retry-failed", statusCode: retryStatus, error: retryText });
              _failPairingSession(sessKey, retrySession, { statusCode: retryStatus, raw: e2, reason: "retry-failed", fallback: "تعذر إصدار كود ربط واتساب بعد إعادة المحاولة", phone: cleanPhone });
              if (botRef) botRef.sendMessage(Number(chatId), "❌ تعذر إصدار كود الربط\n\n" + retryText + "\n\nاطلب كوداً جديداً لاحقاً؛ لن نعيد استخدام الكود السابق.", { reply_markup: { inline_keyboard: [[{ text: "🔢 كود جديد", callback_data: "connect_pairing" }]] } }).catch(() => { });
            }`;
  pCatch = replaceOnce(pCatch, oldFallback, newFallback, "remove retry QR fallback");
  pCatch = replaceOnce(
    pCatch,
    '        cur.cancelled = true;\n        sessions.delete(sessKey);\n        clearAuthDir(sessKey);\n        workerManager.setWorkerStatus(userId, "stopped");\n        _teardownSock(sock, { userId, sessKey, reason: "pairing-failure" });',
    String.raw`        const pairingStatus = Number(pairingErr?.output?.statusCode || pairingErr?.statusCode || 0) || null;
        const pairingFailureText = _pairingFailureText(pairingStatus, pairingErr, "تعذر إصدار كود ربط واتساب");
        _recordPairingFailure(sessKey, { statusCode: pairingStatus, raw: pairingErr, reason: "request-code-failed", fallback: "تعذر إصدار كود ربط واتساب", phone: cleanPhone });
        _writePairDiag({ sessKey, event: "request-failed", statusCode: pairingStatus, error: pairingFailureText, phone: cleanPhone });
        _failPairingSession(sessKey, cur, { statusCode: pairingStatus, raw: pairingErr, reason: "request-code-failed", fallback: "تعذر إصدار كود ربط واتساب", phone: cleanPhone });
        workerManager.setWorkerStatus(userId, "stopped");`,
    "pairing request failure quarantine"
  );
  pCatch = replaceOnce(pCatch, '${errMsg}', '${pairingFailureText}', "pairing failure message");
  pairing = pBeforeCatch + pCatch;

  pairing = replaceOnce(
    pairing,
    '      setTimeout(() => _connectPairing(sessKey, chatId, cleanPhone, !cur.pairingCode || (Date.now() - (cur.codeAt || 0) > 45e3), userId), 5e3);',
    String.raw`      if (_pairingCodeExpired(cur)) {
        _expirePairingSession(sessKey, cur, "انتهت صلاحية كود الربط بعد خطأ في الجلسة؛ اطلب كوداً جديداً");
        return;
      }
      const keepPairingCode = !!cur.pairingCode;
      setTimeout(() => _connectPairing(sessKey, chatId, cleanPhone, !keepPairingCode, userId), 5e3);`,
    "outer pairing retry TTL"
  );

  out = beforePairing + pairing;

  const supervisorOld = String.raw`    // [PAIRING-GRACE] أثناء إدخال المستخدم لكود الربط لا نلمس السوكت إطلاقاً —
    // إنهاؤه يلغي الكود ويُظهر «تحقق من صحة الرقم أو الكود خطأ».
    if (st0.pairingCode && Date.now() - (st0.codeAt || 0) < 150e3) { _waSup.delete(key); continue; }`;
  const supervisorNew = String.raw`    // [PAIRING-GRACE] أثناء إدخال المستخدم لكود الربط لا نلمس السوكت إطلاقاً.
    // بعد 60 ثانية + grace ننهيه ونحذف الكود؛ لا يجوز للمشرف إعادة استخدام كود ميت.
    if (st0.pairingCode && !st0.wasEverConnected) {
      if (!_pairingCodeExpired(st0) || _pairingCodeAge(st0) < _PAIRING_CODE_TTL_MS + _PAIRING_CODE_GRACE_MS) {
        _waSup.delete(key);
        continue;
      }
      _expirePairingSession(key, st0);
      continue;
    }`;
  out = replaceOnce(out, supervisorOld, supervisorNew, "supervisor pairing TTL");

  // Web status must expose the same failure map and must never report an expired
  // code as usable. The exact snippets are intentionally simple for old bundles.
  out = out.replace('        const failure = _webPairFailures.get(key);', '        const failure = _getPairingFailure(key) || _webPairFailures.get(key);');
  out = out.replace('return { ok: false, state: "failed", phone, sessKey: key, error: failure.error };', 'return { ok: false, state: "failed", phone, sessKey: key, error: failure.error, statusCode: failure.statusCode || null };');
  out = out.replace('        const current = sessions.get(key);', '        const current = sessions.get(key);\n        if (current?.state === "failed" || current?.failureReason) return { ok: false, state: "failed", phone, sessKey: key, error: current.failureReason || "فشل ربط واتساب" };');
  out = out.replace('        if (current.pairingCode) {\n          return { ok: true, state: "code", platform: "android", phone, sessKey: key, code: current.pairingCode, codeAt: current.codeAt || null, connection: current.connState || "connecting" };\n        }', String.raw`        if (_pairingCodeExpired(current)) {
          _expirePairingSession(key, current);
          const expired = _getPairingFailure(key);
          return { ok: false, state: "failed", phone, sessKey: key, error: expired?.error || "انتهت صلاحية كود الربط؛ اطلب كوداً جديداً", statusCode: 408 };
        }
        if (current.pairingCode) {
          return { ok: true, state: "code", platform: "android", phone, sessKey: key, code: _displayPairingCode(current.pairingCode), codeAt: current.codeAt || null, connection: current.connState || "connecting" };
        }`);

  out = replaceOnce(
    out,
    '  const key = userId + "_" + cleanPhone;\n  const existing = _codSessions.get(key);',
    '  const key = userId + "_" + cleanPhone;\n  _clearCancelledKey(key);\n  const existing = _codSessions.get(key);',
    "COD tombstone reset"
  );
  out = replaceOnce(
    out,
    '  const sd = { sock: null, cancelled: false, retries: 0, authDir: authDir2 };',
    '  const sd = { sock: null, cancelled: false, retries: 0, authDir: authDir2, userId, phone: cleanPhone, wasEverConnected: false };',
    "COD lifecycle state"
  );
  out = replaceOnce(
    out,
    '      if (!cur || cur.cancelled) { _teardownSock(tmpSock, { userId, sessKey: key, reason: "stale-cod-event" }); return; }',
    '      if (!cur || cur.cancelled || cur.sock !== tmpSock || _socketLifecycle.get(tmpSock)?.cleaned) { _teardownSock(tmpSock, { userId, sessKey: key, reason: "stale-cod-event" }); return; }',
    "COD stale socket guard"
  );
  out = replaceOnce(
    out,
    '        _codSessions.delete(key);\n        const numFull = "+" + (tmpSock.user?.id?.split(":")[0] || cleanPhone);',
    '        cur.wasEverConnected = true;\n        delete cur.pairingCode; delete cur.codeAt;\n        _codSessions.delete(key);\n        const numFull = "+" + (tmpSock.user?.id?.split(":")[0] || cleanPhone);',
    "COD open cleanup"
  );
  out = replaceOnce(
    out,
    '        const pairCode = await tmpSock.requestPairingCode(cleanPhone);\n        const formatted = String(pairCode);\n        try { await waSock.sendMessage(waJid, { text: formatted }); } catch {}',
    '        const pairCode = await _requestPairingCodeSafe(tmpSock, cleanPhone, 8, 3000);\n        const formatted = _normalizePairingCode(pairCode);\n        const displayCode = _displayPairingCode(formatted);\n        const liveCod = _codSessions.get(key);\n        if (!liveCod || liveCod.cancelled || liveCod.sock !== tmpSock || _socketLifecycle.get(tmpSock)?.cleaned) return;\n        liveCod.pairingCode = formatted; liveCod.codeDisplay = displayCode; liveCod.codeAt = Date.now();\n        _writePairDiag({ sessKey: key, event: "code-issued", code: formatted, displayCode, phone: cleanPhone });\n        _socketTimeout(tmpSock, async () => { _expireCodSession(key, liveCod); }, _PAIRING_CODE_TTL_MS + _PAIRING_CODE_GRACE_MS);\n        try { await waSock.sendMessage(waJid, { text: displayCode }); } catch {}',
    "COD official pairing request"
  );
  // Base bundle used the compact code variable in the bot message; update it to displayCode.
  out = out.replace(' + formatted + "\\n```"', ' + displayCode + "\\n```"');
  out = out.replace('        if (statusCode === 401 || statusCode === 403) {\n          _codSessions.delete(key);\n          try { fs6.rmSync(sd.authDir, { recursive: true, force: true }); } catch {}', '        if (statusCode === 515 && !cur.wasEverConnected && !authState2?.creds?.registered) {\n          const cod515 = _pairingFailureText(515, ld2?.error, "لم يثبت واتساب تسجيل الجهاز");\n          _writePairDiag({ sessKey: key, event: "pairing-not-registered", statusCode: 515, error: cod515 });\n          _codSessions.delete(key); cur.cancelled = true; _markCancelled(key);\n          try { _quarantineAuth(key, "cod-pairing-515-unregistered"); } catch {}\n          try { await waSock.sendMessage(waJid, { text: "❌ " + cod515 + "\\nاطلب /cod مرة أخرى بكود جديد." }); } catch {}\n          return;\n        }\n        if (statusCode === 401 || statusCode === 403) {\n          _codSessions.delete(key);\n          try { _quarantineAuth(key, String(statusCode)); } catch {}')
  out = out.replace('        const isTimeout = pe.message?.includes("timed out") || pe.message?.includes("408") || pe.message?.includes("timeout");', '        const codStatus = Number(pe?.output?.statusCode || pe?.statusCode || 0) || null;\n        const codFailure = _pairingFailureText(codStatus, pe, "تعذر إصدار كود ربط واتساب");\n        _writePairDiag({ sessKey: key, event: "request-failed", statusCode: codStatus, error: codFailure, phone: cleanPhone });\n        const isTimeout = ![401, 403, 515].includes(codStatus) && (pe.message?.includes("timed out") || pe.message?.includes("408") || pe.message?.includes("timeout"));')
  const myMsgsMetaImageHelper = String.raw`  const _myMsgsMetaImage = async ({ uid, phone, prompt, to }) => {
    const clean = String(phone || '').replace(/\D/g, '');
    const pick = (value) => {
      const sock = value?.sock || value;
      return sock && typeof sock.sendMessage === 'function' ? sock : null;
    };
    const sock = pick(inMemoryDB.sessions.get(String(uid) + '_+' + clean))
      || pick(inMemoryDB.sessions.get(String(uid) + '_' + clean))
      || _metaAiSock(String(uid));
    if (!sock) throw Error('لا يوجد رقم واتساب متصل الآن. اربط رقماً أولاً.');
    const download = async (message) => {
      try {
        const { downloadMediaMessage } = await Promise.resolve().then(() => (init_lib6(), lib_exports4));
        return await downloadMediaMessage(message, 'buffer', {}, { logger: baileysLogger, reuploadRequest: sock.updateMediaMessage });
      } catch { return null; }
    };
    const result = await _metaImagineImage(sock, prompt, download, null, String(uid));
    if (!result?.buffer?.length) throw Error('لم تُرجع Meta AI bytes صورة فعلية');
    await sock.sendMessage(to, { image: result.buffer, caption: '🎨 ' + prompt + '\nعبر Meta AI', mimetype: result.mimetype || 'image/jpeg' });
    return result;
  };
`;
  out = out.replace('  registerWebApp(app, { sessionBridge: {', myMsgsMetaImageHelper + '  registerWebApp(app, { sessionBridge: {');
  out = out.replace(
    '_mmMod.setDeps({ getUser, saveUser, cancelKeyboard, inMemoryDB, init_state, state_exports, DEVELOPER_ID, requestPairingCode: (sock, phone) => _requestPairingCodeSafe(sock, phone, 8, 3000) });',
    '_mmMod.setDeps({ getUser, saveUser, cancelKeyboard, inMemoryDB, init_state, state_exports, DEVELOPER_ID, startPairingSession });',
  );
  out = out.replace(
    '_mmMod.setDeps({ getUser, saveUser, cancelKeyboard, inMemoryDB, init_state, state_exports, DEVELOPER_ID, requestPairingCode:',
    '_mmMod.setDeps({ getUser, saveUser, cancelKeyboard, inMemoryDB, init_state, state_exports, DEVELOPER_ID, startPairingSession, requestPairingCode:',
  );
  out = out.replace('myMsgsService:createMyMsgsWebService({getUser,inMemoryDB})', 'myMsgsService:createMyMsgsWebService({getUser,inMemoryDB,metaAiImage:_myMsgsMetaImage,startPairingSession})');
  out = out.replace('myMsgsService:createMyMsgsWebService({getUser,inMemoryDB,metaAiImage:_myMsgsMetaImage})', 'myMsgsService:createMyMsgsWebService({getUser,inMemoryDB,metaAiImage:_myMsgsMetaImage,startPairingSession})');
  out = out.replace("  app.post('/api/my-msgs/pair',parseJson,guard(async(uid,req)=>myMsgsWeb().pairing(uid,req.body?.phone)));", "  app.post('/api/my-msgs/pair',parseJson,guard(async(uid,req)=>{if(typeof sessionBridge?.pairAndroid!=='function')throw Error('ربط Android غير متاح في هذه النسخة');return await sessionBridge.pairAndroid(uid,req.body?.phone||'')}));");
  out = out.replace('        _codSessions.delete(key);\n        try { fs6.rmSync(sd.authDir, { recursive: true, force: true }); } catch {}\n        try { await waSock.sendMessage(waJid, { text: "\\u274C \\u062A\\u0639\\u0630\\u0651\\u0631 \\u0627\\u0644\\u062D\\u0635\\u0648\\u0644 \\u0639\\u0644\\u0649 \\u0643\\u0648\\u062F \\u0627\\u0644\\u0631\\u0628\\u0637: " + pe.message }); } catch {}', '        _codSessions.delete(key); cur.cancelled = true; _markCancelled(key);\n        try { _quarantineAuth(key, codStatus ? String(codStatus) : "cod-request-failed"); } catch {}\n        try { await waSock.sendMessage(waJid, { text: "\\u274C " + codFailure }); } catch {}')
  out = out.replace('  try {\n    const { useMultiFileAuthState: umfa2 } = await Promise.resolve().then(() => (init_lib6(), lib_exports4));', '  try {\n    if (isFirstTime) {\n      try { if (fs6.existsSync(sd.authDir)) fs6.renameSync(sd.authDir, sd.authDir + ".stale-" + Date.now()); } catch { try { fs6.rmSync(sd.authDir, { recursive: true, force: true }); } catch {} }\n    }\n    const { useMultiFileAuthState: umfa2 } = await Promise.resolve().then(() => (init_lib6(), lib_exports4));');
  out = applyOwnershipFixes(out);
  out += `\n${MARKER}\n`;
  return { source: out, changed: true };
}

function patchMyMsgs(source) {
  if (!source.includes("./lib/pairing-code.mjs")) {
    source = source.replace(
      "import { keepaliveStats } from './lib/panel-keepalive.mjs';",
      "import { keepaliveStats } from './lib/panel-keepalive.mjs';\nimport { preserveOfficialPairingCode, displayOfficialPairingCode } from './lib/pairing-code.mjs';",
    );
  }
  if (!source.includes("function normalizeWhatsAppPairingCode")) {
    const helper = [
      "",
      "// WhatsApp/Baileys owns the official pairing value; every surface preserves it.",
      "export function normalizeWhatsAppPairingCode(raw) { return preserveOfficialPairingCode(raw); }",
      "export function displayWhatsAppPairingCode(raw) { return displayOfficialPairingCode(raw); }",
      "",
    ].join("\n");
    source = source.replace('export function setDeps(d) { _deps = d; }', 'export function setDeps(d) { _deps = d; }' + helper);
  } else {
    source = source.replace(
      // [PAIRING-CODE-EXACT] لا نعيد كتابة الدالة إلا إذا كانت بصيغة متعددة الأسطر
      // (\{\n ... \n\}). الصيغة القديمة [\s\S]*?\n\} كانت تبتلع الدالة التالية
      // عند تكرار التشغيل فتحذف saveMyMsgsSettingsForNumber.
      /export function normalizeWhatsAppPairingCode\(raw\) \{\n[\s\S]*?\n\}/,
      'export function normalizeWhatsAppPairingCode(raw) { return preserveOfficialPairingCode(raw); }',
    );
    source = source.replace(
      /export function displayWhatsAppPairingCode\(raw\) \{\n[\s\S]*?\n\}/,
      'export function displayWhatsAppPairingCode(raw) { return displayOfficialPairingCode(raw); }',
    );
  }

  const callbackStart = source.indexOf('  if (data === "mymsgs_link_code") {');
  const callbackEnd = source.indexOf('  // PATCH_NEW_FEATURES_v1_APPLIED', callbackStart);
  if (callbackStart >= 0 && callbackEnd > callbackStart) {
    const callback = [
      '  if (data === "mymsgs_link_code") {',
      '    // [PAIRING-UNIFIED-BOT] ابدأ جلسة pairing الجديدة نفسها التي يستخدمها الويب.',
      '    const { setState: setState3 } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));',
      '    setState3(userId, "awaiting_link_phone");',
      '    await bot2.sendMessage(chatId, "🔗 *رمز ربط رقم جديد*\\n\\nأرسل رقم الهاتف المراد ربطه (مع كود الدولة):\\nمثال: `966501234567`", { parse_mode: "Markdown", reply_markup: _deps.cancelKeyboard() });',
      '    return;',
      '  }',
    ].join("\n");
    source = source.slice(0, callbackStart) + callback + source.slice(callbackEnd);
  }

  const textStart = source.indexOf('  if (state.state === "awaiting_link_phone") {');
  const textEnd = source.indexOf('  if (state.state === "mymsgs_rc_input") {', textStart);
  if (textStart >= 0 && textEnd > textStart) {
    const textBlock = [
      '  if (state.state === "awaiting_link_phone") {',
      '    const phone = text.replace(/\\D/g, "");',
      '    if (!phone || phone.length < 7 || phone.length > 15) {',
      '      await bot2.sendMessage(chatId, "❌ رقم غير صحيح", { reply_markup: _deps.cancelKeyboard() });',
      '      return true;',
      '    }',
      '    const { clearState: clearStateLink } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));',
      '    clearStateLink(userId);',
      '    try {',
      '      if (typeof _deps.startPairingSession !== "function") throw Error("مسار ربط واتساب غير متاح حالياً");',
      '      await _deps.startPairingSession(userId, chatId, phone);',
      '    } catch (e) {',
      '      await bot2.sendMessage(chatId, `❌ خطأ في بدء جلسة الربط: ${e.message}`);',
      '    }',
      '    return true;',
      '  }',
    ].join("\n");
    source = source.slice(0, textStart) + textBlock + source.slice(textEnd);
  }
  return source;
}

function patchMyMsgsWeb(source) {
  source = source.replace("normalizeMyMsgsCommandCode,displayWhatsAppPairingCode} from './my-msgs.mjs';", "normalizeMyMsgsCommandCode} from './my-msgs.mjs';");
  // [PAIRING-UNIFIED-BOT] التوقيع يختلف بين النسخ (pairingCode/metaAiImage)، فنضيف
  // ما ينقص بدل الاعتماد على تطابق نصي كامل.
  source = source.replace(
    /export function createMyMsgsWebService\(\{([^}]*)\}\)\{/,
    (_m, params) => {
      const parts = String(params).split(',').map((p) => p.trim()).filter(Boolean);
      const has = (name) => parts.some((p) => p === name || p.startsWith(name + '=') || p.startsWith(name + ':'));
      if (!has('metaAiImage')) parts.push('metaAiImage=null');
      if (!has('startPairingSession')) parts.push('startPairingSession=null');
      return 'export function createMyMsgsWebService({' + parts.join(',') + '}){';
    },
  );
  const pairingStart = source.indexOf(' async function pairing(uid,phone)');
  const pairingEnd = source.indexOf(' function reactCopy', pairingStart);
  if (pairingStart >= 0 && pairingEnd > pairingStart) {
    const pairing = " async function pairing(uid,phone){const number=String(phone||'').replace(/\\D/g,'');if(number.length<7||number.length>15)throw Error('أدخل رقم الهاتف مع رمز الدولة');if(typeof startPairingSession!=='function')throw Error('مسار جلسة الربط الموحد غير متاح لهذا الحساب');const result=await startPairingSession(String(uid),String(uid),number);return result&&typeof result==='object'?result:{ok:true,state:'starting',platform:'android',phone:'+'+number,sessKey:String(uid)+'_'+number}}";
    source = source.slice(0, pairingStart) + pairing + source.slice(pairingEnd);
  }
  if (!source.includes('async function aiImage(')) {
    const aiBlock = [
      ' async function aiImage(uid,phone,input={}){',
      "  const number=String(phone||'').trim();",
      '  settings(uid,number);',
      "  const prompt=String(input.prompt||'').trim();",
      "  if(!prompt||prompt.length>2000)throw Error('أدخل وصفاً صالحاً للصورة');",
      "  const to=String(input.to||number+'@s.whatsapp.net').trim();",
      "  if(!/^[A-Za-z0-9._:-]{1,128}@(g\\.us|s\\.whatsapp\\.net|c\\.us|lid)$/i.test(to))throw Error('وجهة الإرسال غير صالحة');",
      "  if(typeof metaAiImage!=='function')throw Error('خدمة Native Bot للصور غير جاهزة');",
      '  const result=await metaAiImage({uid:String(uid),phone:number,prompt,to});',
      '  const buffer=result?.buffer;',
      "  if(!buffer||(!Buffer.isBuffer(buffer)&&!(buffer instanceof Uint8Array))||buffer.length<1)throw Error('لم تصل bytes صورة فعلية من Native Bot');",
      "  return {ok:true,via:'Meta AI',bytes:buffer.length,to};",
      ' }'
    ].join("\n");
    source = source.replace(' const user=u=>getUser(String(u));', ' const user=u=>getUser(String(u));' + aiBlock);
    source = source.replace('return {overview,feature,custom,remove,group,pairing,reactCopy,reactCopyDiag,groups};', 'return {overview,feature,custom,remove,group,pairing,reactCopy,reactCopyDiag,groups,aiImage};');
  }
  return source;
}

function patchWebApp(source) {
  const oldPair = "app.post('/api/my-msgs/pair',parseJson,guard(async(uid,req)=>myMsgsWeb().pairing(uid,req.body?.phone)));";
  const newPair = "app.post('/api/my-msgs/pair',parseJson,guard(async(uid,req)=>{if(typeof sessionBridge?.pairAndroid!=='function')throw Error('ربط Android غير متاح في هذه النسخة');return await sessionBridge.pairAndroid(uid,req.body?.phone||'')}));";
  source = source.replace(oldPair, newPair);
  if (!source.includes("'/api/my-msgs/ai-image'")) {
    const route = "\n  app.post('/api/my-msgs/ai-image',parseJson,guard(async(uid,req)=>myMsgsWeb().aiImage(uid,req.body?.phone,req.body||{})));";
    source = source.replace(newPair, newPair + route);
  }
  return source;
}

function patchPublicMyMsgs(source) {
  if (source.includes('/api/session/pair-android/status?key=')) return source;
  const old = "el('mm-pair').onclick=()=>act(async()=>{const result=await api('/api/my-msgs/pair',{phone:value('mm-pair-phone')});el('mm-pair-result').textContent='رمز الربط: '+result.code});";
  const newer = "el('mm-pair').onclick=()=>act(async()=>{const resultEl=el('mm-pair-result');try{const started=await api('/api/my-msgs/pair',{phone:value('mm-pair-phone')});const key=started.sessKey;if(!key)throw Error('لم تُنشأ جلسة ربط آمنة');resultEl.textContent='⏳ جارٍ إنشاء جلسة Android…';const poll=async(attempt=0)=>{try{const state=await api('/api/session/pair-android/status?key='+encodeURIComponent(key));if(state.state==='code')resultEl.textContent='🔑 رمز الربط: '+state.code;else if(state.state==='connected'){resultEl.textContent='✅ تم الربط بنجاح';return}else if(state.state==='failed'||state.state==='cancelled'){resultEl.textContent=(state.state==='failed'?'❌ ':'⛔ ')+(state.error||'انتهت جلسة الربط');return}else if(attempt===0)resultEl.textContent='⏳ انتظر ظهور كود واتساب…';if(attempt<180)setTimeout(()=>poll(attempt+1),1000);else resultEl.textContent='⌛ لم يظهر الكود خلال المهلة؛ أعد المحاولة بجلسة جديدة.'}catch(error){resultEl.textContent='❌ تعذر قراءة حالة الربط: '+error.message}};poll()}catch(error){resultEl.textContent='❌ '+error.message}});";
  return source.replace(old, newer);
}

export function applyPairingLifecyclePatch(baseDir) {
  const indexPath = join(baseDir, "dist", "index.mjs");
  if (!existsSync(indexPath)) throw new Error("dist/index.mjs غير موجود");
  const index = readFileSync(indexPath, "utf8");
  const indexResult = patchIndex(index);
  if (indexResult.changed) writeFileSync(indexPath, indexResult.source);

  const myMsgsPath = join(baseDir, "dist", "my-msgs.mjs");
  if (existsSync(myMsgsPath)) writeFileSync(myMsgsPath, patchMyMsgs(readFileSync(myMsgsPath, "utf8")));
  const myMsgsWebPath = join(baseDir, "dist", "my-msgs-web.mjs");
  if (existsSync(myMsgsWebPath)) writeFileSync(myMsgsWebPath, patchMyMsgsWeb(readFileSync(myMsgsWebPath, "utf8")));
  const webAppPath = join(baseDir, "dist", "webapp.mjs");
  if (existsSync(webAppPath)) writeFileSync(webAppPath, patchWebApp(readFileSync(webAppPath, "utf8")));
  const publicMyMsgsPath = join(baseDir, "public", "my-msgs-web.js");
  if (existsSync(publicMyMsgsPath)) writeFileSync(publicMyMsgsPath, patchPublicMyMsgs(readFileSync(publicMyMsgsPath, "utf8")));
  return { changed: indexResult.changed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const baseDir = process.argv[2] || process.cwd();
  const result = applyPairingLifecyclePatch(baseDir);
  process.stdout.write(`[PAIRING-PATCH] ${result.changed ? "applied" : "already applied"}\n`);
}
