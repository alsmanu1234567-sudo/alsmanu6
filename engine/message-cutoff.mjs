// A clean restart drops queued and replayed messages without touching WhatsApp chats.
const cutoffs = new Map();
const pausedUsers = new Set();
export function setMessageProcessingPaused(userId, paused) {
  const key = String(userId);
  if (paused) pausedUsers.add(key); else pausedUsers.delete(key);
}
export function isMessageProcessingPaused(userId) { return pausedUsers.has(String(userId)); }
/**
 * يضبط نقطة القطع.
 * @param {object} [opts]
 * @param {boolean} [opts.force=false] — إن كان true يُستبدل القطع القديم بدل Math.max
 *
 * ═══ [v8.98.9] 🔴 لماذا force؟ ═══
 * كان Math.max دائماً ⇒ إن حُفظ قطع قديم (مثلاً قبل 20 ساعة) فإن أي قطع
 * أحدث **لا يستطيع تجاوزه**، فتبقى نقطة القطع في الماضي البعيد ويُسقط كل
 * رسالة جديدة عمرها أكبر من فرق بسيط. الإصلاح: من يريد تصفير/تحديثاً
 * قاطعاً يمرّر { force: true }.
 */
export function setMessageCutoff(userId, at = Date.now(), opts = {}) {
  const key = String(userId);
  const v = Number(at) || 0;
  const cutoff = opts && opts.force ? v : Math.max(cutoffs.get(key) || 0, v);
  cutoffs.set(key, cutoff);
  return cutoff;
}
// A new cleanup must invalidate in-flight work even if two happen in the same millisecond.
export function advanceMessageCutoff(userId, at = Date.now()) {
  const old = getMessageCutoff(userId);
  return setMessageCutoff(userId, Math.max(Number(at) || 0, old + 1));
}
export function getMessageCutoff(userId) { return cutoffs.get(String(userId)) || 0; }
export function clearMessageCutoff(userId) { cutoffs.delete(String(userId)); }
// Lightweight diagnostics: why messages are being ignored (no message content kept).
const diagnostics = new Map();
function diag(userId) {
  const key = String(userId);
  let d = diagnostics.get(key);
  if (!d) { d = { pausedDrops: 0, staleDrops: 0, lastDropAt: 0, lastIncomingAt: 0, incoming: 0 }; diagnostics.set(key, d); }
  return d;
}
export function noteIncoming(userId, at = Date.now()) {
  const d = diag(userId);
  d.incoming++;
  d.lastIncomingAt = at;
}
export function noteDropped(userId, reason) {
  const d = diag(userId);
  if (reason === 'paused') d.pausedDrops++; else d.staleDrops++;
  d.lastDropAt = Date.now();
}
export function getProcessingDiagnostics(userId) {
  const d = diag(userId);
  return { ...d, paused: isMessageProcessingPaused(userId), cutoffAgeMs: getMessageCutoff(userId) ? Date.now() - getMessageCutoff(userId) : 0, cutoff: getMessageCutoff(userId) };
}
export function isMessageAfterCutoff(userId, message) {
  if (isMessageProcessingPaused(userId)) { noteDropped(userId, 'paused'); return false; }
  const cutoff = getMessageCutoff(userId);
  if (!cutoff) return true;
  const seconds = Number(message?.messageTimestamp);
  // Timestamp precision is seconds: discard the boundary second conservatively.
  const fresh = Number.isFinite(seconds) && seconds > Math.floor(cutoff / 1000);
  if (!fresh) noteDropped(userId, 'cutoff');
  return fresh;
}
// Best-effort fence against side effects from handlers that began before cleanup.
// Calls already sent to WhatsApp cannot be recalled.
const MUTATING_SOCKET_METHODS = new Set([
  'sendMessage', 'relayMessage', 'groupParticipantsUpdate', 'groupUpdateSubject',
  'groupUpdateDescription', 'groupSettingUpdate', 'groupToggleEphemeral',
  'groupRevokeInvite', 'groupAcceptInvite', 'groupLeave',
  'updateBlockStatus', 'updateProfilePicture', 'removeProfilePicture',
  'updateProfileName', 'updateProfileStatus', 'chatModify', 'sendPresenceUpdate',
  'readMessages', 'sendReceipt', 'sendReceipts',
]);
export function guardMessageSocket(sock, userId, message, generation) {
  return new Proxy(sock, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (MUTATING_SOCKET_METHODS.has(prop)) {
        return (...args) => {
          if (getMessageCutoff(userId) !== generation || !isMessageAfterCutoff(userId, message)) return Promise.resolve(undefined);
          return value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}
