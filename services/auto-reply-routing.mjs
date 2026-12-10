import { randomBytes } from 'node:crypto';

// Keep our own replies out of the fromMe trigger path, even if WhatsApp
// subsequently emits them as notify events. Entries expire to bound memory.
const generated = new Map();
const TTL = 10 * 60 * 1000;
export function isGeneratedAutoReply(id, now = Date.now()) {
  for (const [key, expires] of generated) if (expires <= now) generated.delete(key);
  return !!id && generated.has(id);
}
export function protectAutoReplySocket(sock) {
  return new Proxy(sock, {
    get(target, prop) {
      if (prop === 'relayMessage') return async (jid, content, options = {}) => {
        if (options.messageId) { isGeneratedAutoReply(null); generated.set(options.messageId, Date.now() + TTL); }
        return target.relayMessage(jid, content, options);
      };
      if (prop === 'sendMessage') return async (jid, content, options = {}) => {
        const id = options.messageId || randomBytes(10).toString('hex').toUpperCase();
        isGeneratedAutoReply(null);
        generated.set(id, Date.now() + TTL);
        return target.sendMessage(jid, content, { ...options, messageId: id });
      };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
export function isPrivateMessage(msg) {
  // The remote JID is the chat scope. In a group, `participant` is a private
  // JID, but the message is still a group message and must not match unknown-person.
  const remote = msg?.key?.remoteJid || '';
  if (/@g\.us$/i.test(String(remote))) return false;
  const jid = remote || msg?.key?.participantAlt || msg?.key?.participant || '';
  return !/@(?:g\.us|newsletter|broadcast)$/i.test(String(jid))
    && /@(s\.whatsapp\.net|c\.us|lid)$/i.test(String(jid));
}

export function isKnownPersonMessage(msg) {
  // The dispatcher annotates the message before adding it to the chat log.
  // Tests/integrations can provide either spelling without importing storage.
  return msg?.isKnownPerson === true
    || msg?.knownPerson === true
    || msg?.__knownPersonBefore === true
    || msg?.knownPersonBefore === true
    || msg?.key?.isKnownPerson === true;
}

export function isUnknownReplyTarget(rule) {
  const target = String(rule?.target || 'all').trim().toLowerCase();
  return target === 'unknown' || target === 'unknown-person' || target === 'unknown_person';
}

/** Match only the trigger portion of a rule.  This is shared by the live
 * dispatcher and diagnostics/tests so an empty unknown-person trigger keeps
 * the same wildcard meaning everywhere. */
export function matchesReplyTrigger(rule, text = '') {
  const unknown = isUnknownReplyTarget(rule);
  const raw = String(rule?.trigger || '');
  if (unknown && !raw.trim()) return true;
  if (!raw.trim() && !String(text || '')) return false;
  const caseSensitive = unknown ? false : rule?.caseSensitive === true;
  const trigger = caseSensitive ? raw : raw.toLowerCase();
  const value = String(text || '');
  const candidate = caseSensitive ? value : value.toLowerCase();
  switch (String(rule?.triggerType || 'exact')) {
    case 'contains': return candidate.includes(trigger);
    case 'starts': return candidate.startsWith(trigger);
    case 'ends': return candidate.endsWith(trigger);
    case 'regex':
      try { return new RegExp(raw, caseSensitive ? '' : 'i').test(value); } catch { return false; }
    case 'exact':
    default: return candidate === trigger;
  }
}

/** Complete target/scope/trigger match used by a message ingress path. */
export function matchesAutoReplyRule(rule, msg, text = '', { isGroup = null } = {}) {
  if (!rule || rule.isActive === false || !matchesReplyTarget(rule, msg)) return false;
  if (isBlockedConversation(rule, msg)) return false;
  const group = isGroup == null ? /@g\.us$/i.test(String(msg?.key?.remoteJid || '')) : Boolean(isGroup);
  const scope = String(rule.scope || 'both').toLowerCase();
  if (scope === 'private' && group) return false;
  if ((scope === 'groups' || scope === 'group') && !group) return false;
  return matchesReplyTrigger(rule, text);
}

/** [BLOCK-TARGETS v8.97.0] هل هذه المحادثة (شخص أو مجموعة) موقوفة لهذا الرد؟
 *  يقبل مواصفات متعددة للـJID (رقم كامل / رقم بلا رمز / مجموعة) ويقارن
 *  بالأرقام فقط حتى لا تفشل المقارنة بسبب `:12` أو اختلاف الصيغة. */
export function isBlockedConversation(rule, msg) {
  const blocked = Array.isArray(rule?.blockedChats) ? rule.blockedChats : [];
  if (!blocked.length) return false;
  const key = msg?.key || {};
  const chats = [key.remoteJid, key.participantAlt, key.participant, key.remoteJidAlt]
    .filter(Boolean).map(String);
  if (!chats.length) return false;
  const digitsOf = (v) => String(v).split('@')[0].split(':')[0].replace(/\D/g, '');
  const targets = new Set();
  for (const raw of chats) targets.add(String(raw));
  for (const raw of chats) {
    const d = digitsOf(raw);
    if (d) targets.add(d);
  }
  return blocked.some((b) => {
    const item = String(b || '');
    if (!item) return false;
    if (targets.has(item)) return true;
    const bd = digitsOf(item);
    return !!bd && targets.has(bd);
  });
}

export function matchesReplyTarget(rule, msg) {
  const target = String(rule?.target || 'all').toLowerCase();
  // «الجميع» يعني كل الرسائل التي تمر في مسار الرد، بما فيها رسائل صاحب
  // الرقم نفسه. منع الحلقة يتم عبر isGeneratedAutoReply لا عبر استثناء fromMe.
  if (target === 'all') return true;
  if (target === 'unknown' || target === 'unknown-person' || target === 'unknown_person') {
    if (msg?.unknownPersonPolicy?.blockUnknownAutoReplies === true) return false;
    return !msg?.key?.fromMe && isPrivateMessage(msg) && !isKnownPersonMessage(msg);
  }
  if (msg?.key?.fromMe) return target === 'self';
  if (target === 'self') return false;
  if (target === 'specific' || target === 'multiple') {
    const key = msg?.key || {};
    const jid = key.participantAlt || key.participant || key.remoteJid || '';
    const number = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
    const configured = Array.isArray(rule.targetNumbers)
      ? rule.targetNumbers
      : String(rule.targetNumbers || '').split(/[\s,،]+/);
    return !!number && configured.some(n => String(n).replace(/\D/g, '') === number);
  }
  return false;
}
