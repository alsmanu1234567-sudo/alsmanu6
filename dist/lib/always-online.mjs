// dist/lib/always-online.mjs — [PRESENCE v8.66.0] «متصل دائماً» في واتساب
// ═══════════════════════════════════════════════════════════════════════════════
// يبقي حالة الرقم «متاح» (available) فلا يرى الناس «آخر ظهور…» ولا «غير متصل».
// ملاحظات صادقة:
//   • واتساب لا يسمح بإخفاء «متصل الآن» مع إظهار «آخر ظهور» — الحالتان مربوطتان.
//     لذلك الاسم الدقيق للميزة: «إظهار متصل دائماً».
//   • لا تُرسل أي رسالة ولا يكشف أنك تقرأ أو تكتب؛ مجرد حالة اتصال.
//   • timers.unref حتى لا تعطّل إيقاف العملية.
// ═══════════════════════════════════════════════════════════════════════════════

export const ONLINE_DEFAULTS = { refreshSec: 45, minSec: 20 };

const _timers = new Map();   // uid|phone => { timer, sock, sends, lastAt, error }
const _state = new Map();    // uid|phone => { enabled, refreshSec, updatedAt }

const keyOf = (uid, phoneNumber) => `${String(uid || "")}|${String(phoneNumber || "")}`;

function resolveSock(uid, phoneNumber, sock) {
  if (sock?.sendPresenceUpdate) return sock;
  try {
    const live = globalThis.__WA_LIVE_SOCK__;
    if (typeof live === "function") {
      const found = live(String(uid), null, String(phoneNumber || ""));
      if (found?.sendPresenceUpdate) return found;
    }
  } catch { }
  try {
    const found = globalThis.__WA_SOCK_BY_NUMBER__?.(String(uid), String(phoneNumber || ""));
    if (found?.sendPresenceUpdate) return found;
  } catch { }
  // [PRESENCE v8.66.0] آخر حل: سجل السوكت الحيّ (live-socks) — يُسجَّل عند كل اتصال
  try {
    const found = globalThis.__LIVE_SOCK_FOR_UID__?.(String(uid));
    if (found?.sendPresenceUpdate) return found;
  } catch { }
  return null;
}

/** يطبّق تلقائياً إعداد الحضور المحفوظ لمستخدم (عند الإقلاع/الاتصال). */
export function autoApplyForUser({ uid, phoneNumber = "", sock = null } = {}) {
  try {
    const cfg = typeof globalThis.__PRESENCE_CFG__ === "function" ? globalThis.__PRESENCE_CFG__(String(uid)) : null;
    if (!cfg?.alwaysOnline) { stopAlwaysOnline({ uid, phoneNumber }); return { ok: true, enabled: false }; }
    return startAlwaysOnline({ uid, phoneNumber, sock, refreshSec: cfg.refreshSec });
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160) };
  }
}

/** يُرسل «available» مرة واحدة. */
export async function sendAvailable({ uid, phoneNumber = "", sock = null } = {}) {
  const socket = resolveSock(uid, phoneNumber, sock);
  if (!socket) return { ok: false, error: "واتساب غير متصل — لا سوكت حيّ" };
  try {
    await socket.sendPresenceUpdate("available");
    const row = _timers.get(keyOf(uid, phoneNumber)) || { sends: 0 };
    _timers.set(keyOf(uid, phoneNumber), { ...row, sock: socket, sends: (row.sends || 0) + 1, lastAt: Date.now(), error: null });
    return { ok: true, at: Date.now() };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 160);
    const row = _timers.get(keyOf(uid, phoneNumber)) || {};
    _timers.set(keyOf(uid, phoneNumber), { ...row, error: message, lastAt: Date.now() });
    return { ok: false, error: message };
  }
}

/** يبدأ (أو يحدّث) المؤقّت الدوري. */
export function startAlwaysOnline({ uid, phoneNumber = "", sock = null, refreshSec = ONLINE_DEFAULTS.refreshSec } = {}) {
  const key = keyOf(uid, phoneNumber);
  stopAlwaysOnline({ uid, phoneNumber });
  const gap = Math.max(ONLINE_DEFAULTS.minSec, Math.min(300, Number(refreshSec) || ONLINE_DEFAULTS.refreshSec));
  _state.set(key, { enabled: true, refreshSec: gap, updatedAt: Date.now() });
  const tick = () => { sendAvailable({ uid, phoneNumber, sock }).catch(() => { }); };
  tick();
  const timer = setInterval(tick, gap * 1000);
  try { timer.unref?.(); } catch { }
  _timers.set(key, { ...(_timers.get(key) || {}), timer, sock, refreshSec: gap });
  return { ok: true, refreshSec: gap };
}

/** يوقف المؤقّت (الميزة مطفأة). */
export function stopAlwaysOnline({ uid, phoneNumber = "" } = {}) {
  const key = keyOf(uid, phoneNumber);
  const row = _timers.get(key);
  if (row?.timer) { try { clearInterval(row.timer); } catch { } }
  _timers.set(key, { ...(row || {}), timer: null });
  const prev = _state.get(key) || {};
  _state.set(key, { ...prev, enabled: false, updatedAt: Date.now() });
  return { ok: true };
}

/** يطبّق الإعداد (من الحماية) — يُستدعى عند الحفظ وعند الإقلاع. */
export function applyAlwaysOnline({ uid, phoneNumber = "", sock = null, enabled = false, refreshSec = ONLINE_DEFAULTS.refreshSec } = {}) {
  return enabled
    ? startAlwaysOnline({ uid, phoneNumber, sock, refreshSec })
    : stopAlwaysOnline({ uid, phoneNumber });
}

/** حالة الميزة (للتشخيص والواجهة). */
export function alwaysOnlineStatus({ uid, phoneNumber = "" } = {}) {
  const key = keyOf(uid, phoneNumber);
  const row = _timers.get(key) || {};
  const st = _state.get(key) || {};
  return {
    enabled: Boolean(row.timer) && st.enabled !== false,
    refreshSec: row.refreshSec || st.refreshSec || ONLINE_DEFAULTS.refreshSec,
    sends: row.sends || 0,
    lastAt: row.lastAt || null,
    error: row.error || null,
  };
}

export function _resetAlwaysOnlineForTest() {
  for (const row of _timers.values()) { if (row?.timer) { try { clearInterval(row.timer); } catch { } } }
  _timers.clear(); _state.clear();
}
