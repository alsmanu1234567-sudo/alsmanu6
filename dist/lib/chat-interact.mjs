// dist/lib/chat-interact.mjs — [CHAT-INTERACT v8.59.0] التفاعل و«حذف-لدي» من واتساب
// ═══════════════════════════════════════════════════════════════════════════════
// المشكلتان الحقيقيتان في واجهة المحادثة:
//   ① أي تفاعل بإيموجي كان يظهر كرسالة فارغة (كان يُسجَّل كرسالة مستقلة).
//   ② أي حذف من صاحب الرسالة كان يُسجَّل فارغاً أيضاً بدل أن يترك «حُذفت».
// هنا نقرأ الحدثين من واتساب ونطبّقهما على الرسالة الأصلية في سجل المحادثة.
// كل شيء best-effort: لا يرمي أبداً ولا يعطّل مستمع الرسائل.
// ═══════════════════════════════════════════════════════════════════════════════
const CL = () => {
  try { return globalThis.__CHATLOG__ || null; } catch { return null; }
};

const WRAPPERS = ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension", "deviceSentMessage", "documentWithCaptionMessage", "editedMessage", "groupMentionedMessage", "statusMentionMessage"];

function unwrap(message, depth = 0) {
  if (!message || typeof message !== "object" || depth > 4) return message || {};
  for (const key of WRAPPERS) {
    if (message[key]?.message) return unwrap(message[key].message, depth + 1);
  }
  return message;
}

/** عقدة التفاعل: { key, text, senderTimestampMs } */
export function reactionOf(message) {
  try {
    const node = unwrap(message)?.reactionMessage;
    if (node && typeof node === "object" && node.key && node.text !== undefined) return node;
  } catch { }
  return null;
}

/** حذف-لدي: protocolMessage.type === 0 ومعها مفتاح الرسالة المحذوفة. */
export function revokeOf(message) {
  try {
    const node = unwrap(message)?.protocolMessage;
    if (node && node.key?.id && (node.type === 0 || node.type === "REVOKE" || node.type === "revoke")) {
      return { targetId: String(node.key.id), at: Number(node.timestamp) > 0 ? Number(node.timestamp) * 1000 : Date.now() };
    }
  } catch { }
  return null;
}

/** هل هذه الرسالة تفاعل أو حذف (أي ليست رسالة تُعرض كفقاعة)؟ */
export function isInteractionOnly(message) {
  return Boolean(reactionOf(message) || revokeOf(message));
}

/** رسالة واردة/صادرة من messages.upsert — يُرجع true إذا استُهلكت. */
export function applyIncomingMessage(uid, jid, msg) {
  try {
    const store = CL();
    const message = msg?.message;
    const reaction = reactionOf(message);
    if (reaction) {
      const targetId = String(reaction.key?.id || "");
      if (!targetId) return true;
      const who = String(reaction.key?.participant || msg?.key?.participant || msg?.key?.remoteJid || "");
      store?.setReaction?.(uid, jid, targetId, {
        emoji: typeof reaction.text === "string" ? reaction.text : "",
        sender: who,
        name: msg?.pushName || null,
        fromMe: Boolean(reaction.key?.fromMe || msg?.key?.fromMe),
      });
      return true;
    }
    const revoke = revokeOf(message);
    if (revoke) {
      store?.noteRevoked?.(uid, jid, revoke.targetId, revoke.at);
      return true;
    }
  } catch { }
  return false;
}

/** تحديث من messages.update: { key, update: { message, messageStubType, status } } */
export function applyIncomingUpdate(uid, jid, update) {
  try {
    const store = CL();
    const message = update?.update?.message;
    if (!message) return false;
    const reaction = reactionOf(message);
    if (reaction) {
      const targetId = String(reaction.key?.id || update?.key?.id || "");
      if (!targetId) return false;
      const who = String(reaction.key?.participant || update?.key?.participant || update?.key?.remoteJid || "");
      store?.setReaction?.(uid, jid, targetId, {
        emoji: typeof reaction.text === "string" ? reaction.text : "",
        sender: who,
        name: null,
        fromMe: Boolean(reaction.key?.fromMe || update?.key?.fromMe),
      });
      return true;
    }
    const revoke = revokeOf(message);
    if (revoke) {
      store?.noteRevoked?.(uid, jid, revoke.targetId, revoke.at);
      return true;
    }
  } catch { }
  return false;
}
