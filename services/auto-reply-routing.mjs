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
    const jid = msg.key?.participantAlt || msg.key?.participant || msg.key?.remoteJid || '';
    const number = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
    return !!number && (rule.targetNumbers || []).some(n => String(n).replace(/\D/g, '') === number);
  }
  return false;
}
