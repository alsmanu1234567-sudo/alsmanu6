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

/** [EDIT v8.59.1] عقدة تعديل: { targetId, text } */
export function editOf(message, depth = 0) {
  try {
    if (!message || typeof message !== "object" || depth > 4) return null;
    // الشكل الحقيقي: editedMessage.protocolMessage.type=14 والمفتاح داخل
    // protocolMessage.key.id، والنص في editedMessage.message
    const wrapper = message.editedMessage;
    if (wrapper) {
      const inner = wrapper.message || {};
      const proto = wrapper.protocolMessage || wrapper.message?.protocolMessage || {};
      const text = inner.conversation
        || inner.extendedTextMessage?.text
        || inner.imageMessage?.caption
        || inner.videoMessage?.caption
        || inner.documentMessage?.caption
        || proto.editedMessage?.conversation
        || proto.editedMessage?.extendedTextMessage?.text
        || "";
      const targetId = String(proto?.key?.id || message.protocolMessage?.key?.id || "");
      if (targetId && text) return { targetId, text: String(text) };
    }
    for (const key of WRAPPERS) {
      if (message[key]?.message) {
        const hit = editOf(message[key].message, depth + 1);
        if (hit) return hit;
      }
    }
  } catch { }
  return null;
}

/** هل هذه الرسالة تفاعل أو حذف (أي ليست رسالة تُعرض كفقاعة)؟ */
export function isInteractionOnly(message) {
  // التعديل يُطبَّق على الأصل فلا يصبح فقاعة ثانية (وهو في نفس الوقت يحمل
  // protocolMessage.type=14 فيبدو كحذف لبقية المسارات)
  return Boolean(reactionOf(message) || revokeOf(message) || editOf(message));
}

// [TRANSLATE v8.60.0] ترجمة واردة: إن كان للمحادثة لغة هدف مفعّلة، تُترجم
// الرسالة بعد تسجيلها فتُستبدل في السجل قبل أن تُقرأ في الواجهة، مع حفظ
// الأصل. تعمل هنا لأن هذه النقطة تمرّ منها كل رسالة واردة.
export async function translateIncoming(uid, jid, msg) {
  try {
    const store = CL();
    const id = String(msg?.key?.id || "");
    if (!id || msg?.key?.fromMe) return false;
    const message = msg?.message;
    if (!message || reactionOf(message) || revokeOf(message) || editOf(message)) return false;
    const { incomingLanguage } = await import("./chat-options.mjs");
    // [TRANSLATE v8.63.0] بعض الأحداث لا تحمل userId صالحاً ⇒ نستخدم المالك
    const uidForSettings = String(uid || "").trim() || String(globalThis.__OWNER_UID__ || "").trim();
    const lang = incomingLanguage(uidForSettings, jid);
    if (!lang) return false;
    const { textOf } = await import("./chat-log.mjs");
    const original = textOf(message);
    if (!original || !original.trim()) return false;
    const { translateIfNeeded } = await import("./translate.mjs");
    const out = await translateIfNeeded(original, lang);
    if (!out?.ok || !out.translated || !out.text) return false;
    store?.setTranslated?.(uid, jid, id, { text: out.text, lang, detected: out.detected, source: original });
    return true;
  } catch { return false; }
}

/** [TRANSLATE v8.60.0] نسخة غير متزامنة: تُسجّل ثم تُترجم (تستخدمها الاختبارات). */
export async function applyIncomingMessageAsync(uid, jid, msg) {
  const consumed = applyIncomingMessage(uid, jid, msg);
  if (!consumed) await translateIncoming(uid, jid, msg);
  return consumed;
}

/** رسالة واردة/صادرة من messages.upsert — يُرجع true إذا استُهلكت. */
export function applyIncomingMessage(uid, jid, msg) {
  try {
    const store = CL();
    const message = msg?.message;
    // [EDIT v8.59.1] التعديل أولاً: الرسالة تحمل editedMessage وقد تحمل
    // protocolMessage أيضاً فيجب ألا يُفسَّر كحذف.
    const edit = editOf(message);
    if (edit) {
      store?.setEdited?.(uid, jid, edit.targetId, edit.text);
      return true;
    }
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
      const edit = editOf(message);
      if (edit) { store?.setEdited?.(uid, jid, edit.targetId, edit.text); return true; }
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
    const edit = editOf(message);
    if (edit) {
      store?.setEdited?.(uid, jid, edit.targetId, edit.text);
      return true;
    }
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
      const edit = editOf(message);
      if (edit) { store?.setEdited?.(uid, jid, edit.targetId, edit.text); return true; }
      store?.noteRevoked?.(uid, jid, revoke.targetId, revoke.at);
      return true;
    }
  } catch { }
  return false;
}
