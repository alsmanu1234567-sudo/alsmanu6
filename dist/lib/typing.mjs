// dist/lib/typing.mjs — [TYPING v8.63.0] مؤشر «يكتب الآن…» في الاتجاهين
// ═══════════════════════════════════════════════════════════════════════════════
// ① صادر: عندما تكتب أنت في واتساب ويب، نُرسل presence «composing» إلى واتساب
//    فيه يرى الطرف الآخر «يكتب…». نُنهيه بـ«paused» بعد سكون قصير.
// ② وارد: presence الأعضاء يصل عبر أحداث Baileys؛ نخزّنه في ذاكرة حيّة ونعرضه
//    في الترويسة («فلان يكتب…»). ينتهي تلقائياً بعد TTL.
// كل شيء best-effort: لا يرمي أبداً ولا يعطّل أي مستمع.
// ═══════════════════════════════════════════════════════════════════════════════

export const TYPING_DEFAULTS = {
  ttlMs: 7000,        // بعدها يُعتبر المؤشر منتهياً
  refreshMs: 2500,    // إعادة إرسال composing قبل انتهاء مهلة واتساب
  idlePauseMs: 4000,  // سكون المستخدم ⇒ paused
};

// آخر إرسال لكل (uid|jid) لتجنّب إغراق واتساب
const _lastSent = new Map();
// من يكتب الآن: uid|jid => { id, name, at }
const _typing = new Map();

const keyOf = (uid, jid) => `${String(uid || "")}|${String(jid || "")}`;

function resolveSock(sock, uid, jid) {
  if (sock?.sendPresenceUpdate) return sock;
  try {
    const live = globalThis.__WA_LIVE_SOCK__;
    if (typeof live === "function") {
      const found = live(String(uid), String(jid));
      if (found?.sendPresenceUpdate) return found;
    }
  } catch { }
  try {
    const store = globalThis.__CHATLOG__;
    const found = store?.sockFor?.(String(uid), String(jid));
    if (found?.sendPresenceUpdate) return found;
  } catch { }
  return sock?.sendPresenceUpdate ? sock : null;
}

/** يُرسل حالة «يكتب» (أو paused) إلى واتساب. */
export async function sendTyping({ uid, jid, sock = null, state = "composing", force = false } = {}) {
  const chatJid = String(jid || "").trim();
  if (!chatJid) return { ok: false, error: "معرّف المحادثة مطلوب" };
  const socket = resolveSock(sock, uid, chatJid);
  if (!socket) return { ok: false, error: "واتساب غير متصل" };
  const typing = state !== "paused";
  const mapKey = keyOf(uid, chatJid);
  const now = Date.now();
  const last = _lastSent.get(mapKey) || 0;
  if (!force && typing && now - last < TYPING_DEFAULTS.refreshMs) return { ok: true, skipped: true };
  try {
    await socket.sendPresenceUpdate(typing ? "composing" : "paused", chatJid);
    _lastSent.set(mapKey, typing ? now : 0);
    return { ok: true, state: typing ? "composing" : "paused" };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160) };
  }
}

/** يسجّل «فلان يكتب» من حدث presence وارِد. */
export function notePresence({ uid, jid, participant, name = null, state = null } = {}) {
  const chatJid = String(jid || "").trim();
  if (!chatJid) return false;
  const typing = typeof state === "string"
    ? /composing|recording/i.test(state)
    : state === true;
  const mapKey = keyOf(uid, chatJid);
  const book = _typing.get(mapKey) || new Map();
  const who = String(participant || "").trim();
  if (!who) {
    if (!typing) _typing.delete(mapKey);
    return false;
  }
  if (!typing) book.delete(who);
  else book.set(who, { id: who, name: name || null, at: Date.now(), recording: /recording/i.test(String(state || "")) });
  if (book.size) _typing.set(mapKey, book); else _typing.delete(mapKey);
  return typing;
}

/** من يكتب الآن في هذه المحادثة (يُنظّف المنتهي). */
export function typingIn(uid, jid, now = Date.now()) {
  const mapKey = keyOf(uid, jid);
  const book = _typing.get(mapKey);
  if (!book || !book.size) return [];
  const list = [];
  for (const [id, row] of book) {
    if (now - Number(row.at || 0) > TYPING_DEFAULTS.ttlMs) { book.delete(id); continue; }
    list.push({ id, name: row.name || null, recording: Boolean(row.recording) });
  }
  if (!book.size) _typing.delete(mapKey);
  return list;
}

/** هل يوجد أحد يكتب؟ (للاستخدام السريع في الترويسة) */
export function anyoneTyping(uid, jid) {
  return typingIn(uid, jid).length > 0;
}

export function _resetTypingForTest() { _lastSent.clear(); _typing.clear(); }
