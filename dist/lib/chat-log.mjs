// dist/lib/chat-log.mjs — [GROUP-CHAT v8.39.0]
// سجل رسائل خفيف في الذاكرة (آخر ١٢٠ رسالة لكل محادثة) يخدم «فتح المحادثة» في الويب آب:
//   • نوع كل رسالة (نص/صورة/فيديو/صوت/ملف/ملصق/موقع/جهة اتصال/استبيان/عرض-مرة…)
//   • نص أو تعليق + مصغّرة (jpegThumbnail) للعرض السريع بلا تنزيل
//   • معرّف الرسالة المُقتبَسة (للردّ) + الرسالة الأصلية كاملة (للاقتباس عبر Baileys)
//   • الرقم الذي استقبلها (لإرسال الردّ من نفس الرقم)
//
// كل شيء best-effort: لا يرمي أبداً، وبحدود صريحة لحماية الرام.

import { EventEmitter } from "node:events";
import { unwrapViewOnce, mediaKindOf } from "./view-once.mjs";

// [v8.50.0] بثّ لحظي: كل رسالة/حالة تُنشر هنا ليصلها الويب آب عبر SSE
// بدل تحديث كل ٤ ثوانٍ (كان سبب تأخّر ظهور الرسائل).
export const chatEvents = new EventEmitter();
try { chatEvents.setMaxListeners(100); } catch {}

export const CHAT_LOG_LIMITS = {
  perChat: 60,   // [v8.48.9] 120 ⇒ 60 (نصف الذاكرة)
  chats: 40,     // [v8.48.9] 80 ⇒ 40
  thumbBytes: 24 * 1024,
  ttlMs: 12 * 60 * 60 * 1000,
};

const _chats = new Map(); // uid -> Map(jid -> { name, number, sock, msgs: [] })

// [v8.53.0] توحيد مُعرّف المستخدم — سبب «الرسائل ما تجي في الويب آب»:
// كان السجل يُكتب بمُعرّف البوت الداخلي (userId) ويُقرأ بمُعرّف تيليجرام
// (ownerUid) ⇒ مجلدان مختلفان: رسائلك تظهر (تُكتب من مسار الإرسال) ورسائل
// الناس لا. الآن كل الكتابة/القراءة تمرّ عبر مُعرّف واحد.
function canonUid(uid) {
  const raw = String(uid || "").trim();
  try {
    const f = globalThis.__UID_CANON__;
    if (typeof f === "function") {
      const out = String(f(raw) || raw).trim();
      if (out) return out;
    }
  } catch { }
  return raw;
}

// WhatsApp قد يعيد نفس المحادثة بصيغة مختلفة بين الأحداث (أو يضيف
// device suffix للـ JID). نوحّد المفتاح هنا حتى لا يصبح سجل الويب آب
// محادثتين منفصلتين، مع إبقاء group JID كما هو منطقياً.
function canonJid(jid) {
  const raw = String(jid || "").trim();
  if (!raw) return "";
  const at = raw.lastIndexOf("@");
  if (at < 1) return raw;
  let left = raw.slice(0, at).trim();
  const domain = raw.slice(at + 1).trim().toLowerCase();
  if (domain === "g.us") {
    left = left.replace(/:(?:device|\d+)$/i, "");
    return `${left}@g.us`;
  }
  if (domain === "s.whatsapp.net" || domain === "c.us") {
    left = left.replace(/:(?:device|\d+)$/i, "");
    return `${left}@s.whatsapp.net`;
  }
  // [CHATS v8.59.1] معرّفات @lid فردية حقيقية (واتساب يخفي الرقم وراءها)
  if (domain === "lid") return `${left}@lid`;
  if (domain === "newsletter") return `${left}@newsletter`;
  return raw;
}

function bucket(uid) {
  const key = canonUid(uid);
  let m = _chats.get(key);
  if (!m) { m = new Map(); _chats.set(key, m); }
  return m;
}

function prune(map) {
  const now = Date.now();
  for (const [jid, chat] of map) {
    chat.msgs = (chat.msgs || []).filter((x) => now - (x.ts || 0) <= CHAT_LOG_LIMITS.ttlMs).slice(-CHAT_LOG_LIMITS.perChat);
    if (!chat.msgs.length) map.delete(jid);
  }
  while (map.size > CHAT_LOG_LIMITS.chats) {
    let oldest = null, oldestTs = Infinity;
    for (const [jid, chat] of map) {
      const ts = chat.msgs[chat.msgs.length - 1]?.ts || 0;
      if (ts < oldestTs) { oldestTs = ts; oldest = jid; }
    }
    if (!oldest) break;
    map.delete(oldest);
  }
}

function thumbBase64(buf) {
  try {
    if (!buf) return null;
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (!b.length) return null;
    return b.subarray(0, CHAT_LOG_LIMITS.thumbBytes).toString("base64");
  } catch { return null; }
}

/** [TRANSLATE v8.60.0] نص الرسالة كما يظهر (يُستخدم للترجمة). */
export function textOf(m) {
  try {
    let cur = m?.message || m || {};
    for (let i = 0; i < 10 && cur; i++) {
      const text = cur?.conversation
        || cur?.extendedTextMessage?.text
        || cur?.imageMessage?.caption
        || cur?.videoMessage?.caption
        || cur?.documentMessage?.caption
        || cur?.ptvMessage?.caption
        || cur?.audioMessage?.caption;
      if (text) return String(text);
      const next = [
        "viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension",
        "ephemeralMessage", "documentWithCaptionMessage", "editedMessage",
        "deviceSentMessage", "statusMentionMessage", "groupMentionedMessage",
      ].find((k) => cur?.[k]?.message);
      if (!next) break;
      cur = cur[next].message;
    }
  } catch { }
  return "";
}

const KIND_BY_KEY = {
  imageMessage: "image", videoMessage: "video", ptvMessage: "video",
  audioMessage: "audio", documentMessage: "document", stickerMessage: "sticker",
  locationMessage: "location", liveLocationMessage: "location",
  contactMessage: "contact", contactsArrayMessage: "contact",
  pollCreationMessage: "poll", pollCreationMessageV2: "poll", pollCreationMessageV3: "poll",
  reactionMessage: "reaction", eventMessage: "event",
  albumMessage: "album", productMessage: "product",
  buttonsMessage: "interactive", listMessage: "interactive",
  templateMessage: "interactive", interactiveMessage: "interactive",
  highlyStructuredMessage: "interactive", buttonsResponseMessage: "text",
  listResponseMessage: "text", templateButtonReplyMessage: "text",
  protocolMessage: "system", senderKeyDistributionMessage: "system",
  messageContextInfo: "system", keepInChatMessage: "system",
};

const WRAPPERS = ["viewOnceMessageV2", "viewOnceMessageV2Extension", "viewOnceMessage", "ephemeralMessage", "documentWithCaptionMessage", "editedMessage", "deviceSentMessage"];

/** بحث عميق (حتى ٤ طبقات) عن أي مفتاح وسائط/محتوى معروف. */
function deepFind(message, depth = 0) {
  if (!message || typeof message !== "object" || depth > 4) return null;
  for (const [key, type] of Object.entries(KIND_BY_KEY)) {
    if (message[key]) return { type, key, node: message[key] };
  }
  if (message.conversation || message.extendedTextMessage) return { type: "text", key: message.conversation ? "conversation" : "extendedTextMessage", node: message.extendedTextMessage || null };
  for (const w of WRAPPERS) {
    if (message[w]?.message) {
      const inner = deepFind(message[w].message, depth + 1);
      if (inner) return inner;
    }
  }
  // أي مفتاح ينتهي بـ Message لم نعرفه ⇒ نُعيده كما هو للتشخيص
  const unknownKey = Object.keys(message).find((k) => /Message$/.test(k) && k !== "messageContextInfo");
  if (unknownKey) return { type: "unknown", key: unknownKey, node: message[unknownKey] };
  return null;
}

/**
 * يحدّد نوع الرسالة من أي شكل: غلاف، علم viewOnce، أو عقدة مباشرة.
 * [v8.44.0] صار يبحث بعمق فلا يعطي «نوع آخر» إلا لشيء مجهول فعلاً — ويعيد اسم المفتاح.
 */
export function classifyMessage(message) {
  const info = unwrapViewOnce(message);
  if (info) {
    const kind = mediaKindOf(info.node, info.contentKey) || "media";
    return { type: kind, viewOnce: Boolean(info.viewOnce), node: info.node, contentKey: info.contentKey, inner: info };
  }
  const m = message?.message || message || {};
  const hit = deepFind(m);
  if (!hit) {
    const firstKey = Object.keys(m).find((k) => k !== "messageContextInfo") || null;
    return { type: firstKey ? "unknown" : "empty", viewOnce: false, node: null, contentKey: firstKey };
  }
  return {
    type: hit.type,
    viewOnce: Boolean(hit.node?.viewOnce) || WRAPPERS.slice(0, 3).some((w) => Boolean(m?.[w])),
    node: hit.node,
    contentKey: hit.key,
    inner: null,
  };
}

/**
 * درجة غنى الرسالة. لا نستخدم Boolean(message) هنا: linked devices قد ترسل
 * أولاً stub ثم نسخة كاملة للمعرّف نفسه، ويجب ألا يحجب الـstub النسخة الأغنى.
 */
function messageScore(message, pendingRaw) {
  try {
    if (!message || typeof message !== "object") return 0;
    const info = unwrapViewOnce(message);
    const node = info?.node || null;
    if (!node) {
      // [EMPTY-BUBBLE v8.94.1] كان النص الحقيقي يساوي stub في الدرجة (1) فيمنع
      // ترقية فقاعة فارغة إلى نص وصل لاحقاً بنفس المعرّف.
      const m = message?.message || message;
      const text = String(textOf(m) || "").trim();
      if (text) return 5;
      return Object.keys(m || {}).length ? 1 : 0;
    }
    let score = info.viewOnce ? 1 : 2;
    if (node.mediaKey) score += 8;
    if (node.url || node.directPath) score += 4;
    if (node.fileEncSha256 || node.fileSha256) score += 2;
    if (node.mimetype) score += 1;
    if (node.fileLength) score += 1;
    return score;
  } catch { return 0; }
}

function viewOnceSignal(msg) {
  try {
    const raw = msg?.message || {};
    if (msg?.key?.isViewOnce || msg?.isViewOnce) return true;
    const text = `${msg?.messageStubType || ""} ${(msg?.messageStubParameters || []).join(" ")}`;
    if (/view.?once|view_once|unavailable/i.test(text)) return true;
    const info = unwrapViewOnce(raw);
    return Boolean(info?.viewOnce);
  } catch { return false; }
}

/** ابحث عن contextInfo في أي غلاف، دون النزول إلى quotedMessage نفسه. */
function contextInfoOf(message) {
  const seen = new Set();
  const visit = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 10 || seen.has(node)) return null;
    seen.add(node);
    for (const value of [node.contextInfo, node.messageContextInfo]) {
      if (value && typeof value === "object" && (value.quotedMessage || value.quotedMessageId || value.stanzaId)) return value;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "contextInfo" || key === "messageContextInfo" || key === "quotedMessage") continue;
      if (value && typeof value === "object") {
        const hit = visit(value, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return visit(message?.message || message);
}

// ═══════════════════════════════════════════════════════════════════════════
// [CHAT-INTERACT v8.59.0] لماذا كانت تصل «رسالة فارغة» عند أي تفاعل أو حذف؟
// لأن reactionMessage وprotocolMessage كانا يُسجَّلان كرسائل مستقلة بلا نص.
// الآن: التفاعل يُطبَّق على الرسالة الأصلية، و«حذف-لدي» يترك علامة داخل رسالة
// صاحبها بدل أن يمسحها، وأي مسار آخر يبقى نظامياً صريحاً لا فقاعة فارغة.
// ═══════════════════════════════════════════════════════════════════════════
const MAX_REACTIONS = 12;

/** يستخرج عقدة التفاعل من أي غلاف (ephemeral/viewOnce/deviceSent…). */
export function reactionNodeOf(message, depth = 0) {
  try {
    if (!message || typeof message !== "object" || depth > 4) return null;
    const node = message.reactionMessage;
    if (node && typeof node === "object" && node.key && node.text !== undefined) return node;
    for (const w of WRAPPERS) {
      if (message[w]?.message) {
        const hit = reactionNodeOf(message[w].message, depth + 1);
        if (hit) return hit;
      }
    }
  } catch { }
  return null;
}

/** يستخرج «حذف-لدي» (REVOKE) من أي غلاف. type=0 في بروتوكول واتساب. */
export function revocationOf(message, depth = 0) {
  try {
    if (!message || typeof message !== "object" || depth > 4) return null;
    const p = message.protocolMessage;
    if (p && p.key?.id && (p.type === 0 || p.type === "REVOKE" || p.type === "revoke")) {
      return { targetId: String(p.key.id), at: Number(p.timestamp) > 0 ? Number(p.timestamp) * 1000 : Date.now() };
    }
    for (const w of WRAPPERS) {
      if (message[w]?.message) {
        const hit = revocationOf(message[w].message, depth + 1);
        if (hit) return hit;
      }
    }
  } catch { }
  return null;
}

/** يضيف/يحدّث تفاعلاً لصاحب واحد (كل شخص تفاعل واحد لكل رسالة، كواتساب). */
function applyReaction(chat, targetId, { emoji, sender, name, fromMe, at }) {
  const entry = (chat.msgs || []).find((x) => x.id === String(targetId));
  if (!entry) return false;
  const who = String(sender || (fromMe ? "me" : ""));
  const list = Array.isArray(entry.reactions) ? entry.reactions.filter((r) => String(r.sender || "") !== who) : [];
  const text = String(emoji || "").trim();
  if (text) list.push({ emoji: text.slice(0, 8), sender: who, name: name || null, fromMe: Boolean(fromMe), at: at || Date.now() });
  entry.reactions = list.slice(-MAX_REACTIONS);
  entry.reactionsAt = Date.now();
  return true;
}

/** حذف-لدي: نُبقي الرسالة في مكانها ونضع علامة «حُذفت» داخل فقاعة صاحبها. */
function applyRevocation(chat, targetId, at) {
  const entry = (chat.msgs || []).find((x) => x.id === String(targetId));
  if (!entry) return false;
  entry.revoked = true;
  entry.revokedAt = Number(at) || Date.now();
  // [REVOKE v8.59.1] بطلب المالك: الرسالة تبقى كما هي (نص/صورة/وسائط) ونضيف
  // فقط سطر «حُذفت» تحتها. سابقاً كنّا نمحو المحتوى (سلوك واتساب) وكان هذا
  // يخالف المطلوب: «الرسالة تكون في مكانها... بس في كلمة حُذفت فقط».
  return true;
}

/** [EDIT v8.59.1] هل هذه الرسالة تعديلٌ لرسالة سابقة؟ يعيد { targetId, text }. */
export function editNodeOf(message, depth = 0) {
  try {
    if (!message || typeof message !== "object" || depth > 4) return null;
    const wrapper = message.editedMessage;
    if (wrapper?.message) {
      const inner = wrapper.message;
      const text = inner.conversation
        || inner.extendedTextMessage?.text
        || inner.imageMessage?.caption
        || inner.videoMessage?.caption
        || inner.documentMessage?.caption
        || "";
      const proto = wrapper.protocolMessage || wrapper.message?.protocolMessage || {};
      const targetId = String(proto?.key?.id || message.protocolMessage?.key?.id || "");
      if (targetId) return { targetId, text: String(text || "") };
    }
    for (const w of WRAPPERS) {
      if (message[w]?.message) {
        const hit = editNodeOf(message[w].message, depth + 1);
        if (hit) return hit;
      }
    }
  } catch { }
  return null;
}

/** [EDIT v8.59.1] تُطبَّق الرسالة المعدّلة على الأصل وتُحفظ النسخة القديمة. */
function applyEdit(chat, targetId, text, at) {
  const entry = (chat.msgs || []).find((x) => x.id === String(targetId));
  if (!entry) return false;
  const next = String(text || "");
  if (!next) return false;
  // النسخة القديمة تُحفظ مرة واحدة فقط (لو عُدّلت مرتين لا نضيّع الأصل)
  if (!entry.edited) entry.originalText = entry.text || null;
  entry.text = next;
  entry.edited = true;
  entry.editedAt = Number(at) || Date.now();
  return true;
}

/** يطبّق عقدة بروتوكول (تفاعل/حذف) على سجل محادثة واحد. */
function applyProtocolNode(chat, node) {
  if (!chat) return null;
  try {
    const edit = editNodeOf(node);
    if (edit) {
      const applied = applyEdit(chat, edit.targetId, edit.text, Date.now());
      return applied ? { kind: "edit", id: edit.targetId } : null;
    }
    const reaction = reactionNodeOf(node);
    if (reaction) {
      const key = reaction.key || {};
      const applied = applyReaction(chat, String(key.id || ""), {
        emoji: typeof reaction.text === "string" ? reaction.text : "",
        sender: key.participant || key.remoteJid || "",
        name: null,
        fromMe: Boolean(key.fromMe),
        at: Date.now(),
      });
      return applied ? { kind: "reaction", id: String(key.id) } : null;
    }
    const revoke = revocationOf(node);
    if (revoke) {
      const applied = applyRevocation(chat, revoke.targetId, revoke.at);
      return applied ? { kind: "revoke", id: revoke.targetId } : null;
    }
  } catch { }
  return null;
}

function emitEntryUpdate(uid, jid, entry) {
  try {
    const { raw: _r, ...pub } = entry;
    chatEvents.emit("entry", { uid: canonUid(uid), jid, entry: { ...pub, time: fmtTime(pub.ts || 0), updated: true } });
  } catch { }
}

function entryFor(jid, msg, { sock = null, groupName = null, tsOverride = null } = {}) {
  const id = String(msg?.key?.id || "");
  const chatJid = canonJid(jid || msg?.key?.remoteJid || "");
  const rawMessage = msg?.message || {};
  const cls = classifyMessage(rawMessage);
  const node = cls.node || {};
  const ctx = contextInfoOf(rawMessage);
  const ts = Number.isFinite(Number(tsOverride)) && Number(tsOverride) > 0
    ? Number(tsOverride)
    : Number(msg?.messageTimestamp) > 0 ? Number(msg.messageTimestamp) * 1000 : Date.now();
  const isVo = Boolean(cls.viewOnce || viewOnceSignal(msg));
  return {
    id,
    jid: chatJid,
    // [CHAT-INTERACT v8.59.0] مفتاح صاحب الرسالة = ما يُستخدم لدائرة البروفايل
    // والمحادثة الفردية. كان فارغاً فيعضّ على مفتاح الردّ فيبدو الاسم ميتاً.
    senderKey: msg?.key?.participant || chatJid,
    rawKeys: Object.keys(rawMessage || {}).slice(0, 6),
    ts,
    fromMe: Boolean(msg?.key?.fromMe),
    name: msg?.pushName || String(msg?.key?.participant || jid).split("@")[0],
    participant: msg?.key?.participant || null,
    // [EMPTY-BUBBLE v8.94.1] رسالة بلا أي نص/media كانت تُصنَّف "text" فتُعرض فقاعة فارغة.
    type: cls.type === "empty" && isVo ? "view-once"
      : (cls.type === "text" && !textOf(rawMessage) ? "unicode-suppressed" : (cls.type || (isVo ? "view-once" : "unknown"))),
    viewOnce: isVo,
    text: textOf(rawMessage) || "",
    // [EMPTY-BUBBLE v8.94.1] أحداث بروتوكول/ACK/نص مقموع: تُحفظ (لأجل «تمت المشاهدة»)
    // لكن لا تُعرض كفقاعة فارغة في الشات.
    silent: !(textOf(rawMessage) || "").trim()
      && !node?.mediaKey && !node?.url && !node?.mimetype && !node?.fileName
      && ["empty", "system", "unknown", "unicode-suppressed", "text"].includes(
        cls.type === "text" && !textOf(rawMessage) ? "unicode-suppressed" : (cls.type || "unknown")),
    fileName: node?.fileName || null,
    mimetype: node?.mimetype || null,
    fileLength: node?.fileLength ? Number(node.fileLength) : null,
    seconds: node?.seconds ? Number(node.seconds) : null,
    thumb: cls.type === "image" || cls.type === "video" || cls.type === "sticker" ? thumbBase64(node?.jpegThumbnail) : null,
    // الرسائل الصادرة من الويب آب لا تحمل mediaKey/URL من Baileys بعد
    // التسجيل؛ mimetype/fileLength دليل كافٍ لعرض البطاقة واستخدام voRam.
    hasMedia: Boolean(
      node?.mediaKey || node?.url || node?.directPath ||
      (["image", "video", "audio", "ptt", "sticker", "document"].includes(cls.type) &&
        (node?.mimetype || node?.fileLength || node?.fileName))
    ),
    reactions: [],
    revoked: false,
    revokedAt: null,
    // [EDIT v8.59.1] الرسالة المعدّلة تُظهر الجديد فوق والقديم تحته في نفس الفقاعة
    edited: false,
    editedAt: null,
    originalText: null,
    translated: null,
    translatedAt: null,
    replyTo: ctx?.quotedMessageId || ctx?.stanzaId || null,
    replyPreview: ctx?.quotedMessage ? (textOf(ctx.quotedMessage) || classifyMessage(ctx.quotedMessage).type) : null,
    // 0 لا شيء · 1 أُرسلت · 2 وصلت · 3 قُرئت · 4 شُغّلت
    ack: typeof msg?.status === "number" ? msg.status : msg?.key?.fromMe ? 1 : 0,
    raw: msg,
  };
}

/**
 * يسجّل رسالة واردة/صادرة في سجل المحادثة.
 * يقبل أيضاً event stub بلا `message` إذا كان لديه key.id؛ فهذا دليل أن البوت
 * رأى الرسالة، ويمنع /copy_g من تحويل «stub مُستلم» إلى «not-seen» كاذب.
 */
export function recordMessage(uid, jid, msg, { sock = null, groupName = null } = {}) {
  try {
    const chatJid = canonJid(jid || msg?.key?.remoteJid || "");
    if (!uid || !chatJid || !msg?.key?.id) return false;
    const map = bucket(uid);
    let chat = map.get(chatJid);
    // [CHAT-INTERACT v8.59.0] التفاعل والحذف-لدي ليسا رسائل جديدة: يُطبَّقان على
    // رسالة صاحبها داخل المحادثة نفسها. قبل هذا كان كل تفاعل/حذف يُنشئ فقاعة
    // فارغة («رسالة بلا نص») لأن السجل يسجّل كل ما يصل من واتساب.
    const rawMessage = msg?.message || {};
    const protocol = applyProtocolNode(chat, rawMessage);
    if (protocol) {
      const target = (chat.msgs || []).find((x) => x.id === protocol.id);
      if (target) emitEntryUpdate(uid, chatJid, target);
      return true;
    }
    if (!chat && (reactionNodeOf(rawMessage) || revocationOf(rawMessage))) return false;
    if (!chat) {
      chat = { name: groupName || null, number: null, sock, socks: new Map(), msgs: [] };
      map.set(chatJid, chat);
    }
    if (groupName) chat.name = groupName;
    if (sock) {
      chat.sock = sock;
      // [CHATS v8.59.0] تعدد الأرقام: كل رقم يبقى محفوظاً بسوكته الخاص حتى
      // يردّ على المجموعة/الشخص من نفس الرقم الذي وصلت منه الرسالة.
      try {
        const sid = sock?.user?.id || "";
        const num = String(sid).split(":")[0].split("@")[0];
        if (num) {
          chat.number = num;
          if (!(chat.socks instanceof Map)) chat.socks = new Map();
          chat.socks.set(num, sock);
          if (chat.socks.size > 5) chat.socks.delete(chat.socks.keys().next().value);
        }
      } catch { }
    }
    const id = String(msg.key.id);
    const existing = chat.msgs.find((x) => x.id === id);
    // [ACK-MERGE v8.94.1] كان ACK/التحديث يمرّ كـ entryFor جديد ⇒ فقاعة فارغة
    // إضافية. الآن: رسالة موجودة ⇒ نحدّث ack فقط ولا نضيف شيئاً.
    if (existing && msg?.status !== undefined && !msg?.message) {
      const next = Number(msg.status) || 0;
      if (next > (Number(existing.ack) || 0)) {
        existing.ack = next;
        emitEntryUpdate(uid, chatJid, existing);
      }
      return true;
    }
    if (existing) {
      const oldScore = messageScore(existing.raw);
      const nextScore = messageScore(msg, msg?.message);
      const upgraded = existing.type === "unicode-suppressed" && nextScore >= 2;
      // merge updates/stubs instead of returning early on the first delivery
      if (upgraded || nextScore > oldScore || (!existing.raw?.message && msg.message)) {
        const rebuilt = entryFor(chatJid, msg, { sock: sock || chat.sock, groupName: groupName || chat.name, tsOverride: existing.ts });
        Object.assign(existing, rebuilt, { ts: existing.ts || rebuilt.ts });
        try {
          const { raw: _r, ...pub } = existing;
          chatEvents.emit("entry", { uid: canonUid(uid), jid: chatJid, entry: { ...pub, time: fmtTime(pub.ts), updated: true } });
        } catch { }
      }
      return true;
    }

    const entry = entryFor(chatJid, msg, { sock, groupName });
    chat.msgs.push(entry);
    if (chat.msgs.length > CHAT_LOG_LIMITS.perChat) chat.msgs.splice(0, chat.msgs.length - CHAT_LOG_LIMITS.perChat);
    prune(map);
    try {
      const { raw: _r, ...pub } = entry;
      chatEvents.emit("entry", { uid: canonUid(uid), jid: chatJid, entry: { ...pub, time: fmtTime(pub.ts) } });
    } catch { }
    return true;
  } catch { return false; }
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Khartoum" });
  } catch { return ""; }
}

/** قائمة رسائل محادثة (بلا `raw` — للعرض في الويب). */
export function listMessages(uid, jid, limit = 80) {
  try {
    const chat = bucket(canonUid(uid)).get(canonJid(jid));
    if (!chat) return [];
    return chat.msgs.slice(-Math.max(1, limit)).map(({ raw, ...rest }) => ({ ...rest, time: fmtTime(rest.ts) }));
  } catch { return []; }
}

/** [v8.50.0] تحديث مؤشر القراءة لرسالة (✓ ✓✓ باللون الأزرق). */
export function setAck(uid, jid, id, ack) {
  try {
    const chatJid = canonJid(jid);
    const chat = bucket(uid).get(chatJid);
    if (!chat) return false;
    const e = chat.msgs.find((x) => x.id === String(id));
    if (!e) return false;
    const n = Number(ack) || 0;
    if (n <= (Number(e.ack) || 0)) return false;
    e.ack = n;
    try { chatEvents.emit("ack", { uid: canonUid(uid), jid: chatJid, id: e.id, ack: n }); } catch {}
    return true;
  } catch { return false; }
}

/** [CHAT-INTERACT v8.59.0] تفاعل مباشر على رسالة (يُطبَّق فوراً على السجل). */
export function setReaction(uid, jid, targetId, { emoji = "", sender = "", name = null, fromMe = false } = {}) {
  try {
    const chatJid = canonJid(jid);
    const chat = bucket(uid).get(chatJid);
    if (!chat || !targetId) return false;
    if (!applyReaction(chat, String(targetId), { emoji, sender, name, fromMe, at: Date.now() })) return false;
    const entry = chat.msgs.find((x) => x.id === String(targetId));
    if (entry) emitEntryUpdate(uid, chatJid, entry);
    return true;
  } catch { return false; }
}

/** [TRANSLATE v8.60.0] نضع الترجمة مكان النص ونحفظ الأصل (يُعرض تحتها).
 *  لا يُطبَّق إن كانت الرسالة محذوفة، ويحترم التعديل: الأصل هنا هو نص الترجمة. */
export function setTranslated(uid, jid, targetId, { text = "", lang = null, detected = null, source = null } = {}) {
  try {
    const chatJid = canonJid(jid);
    const chat = bucket(uid).get(chatJid);
    if (!chat || !targetId || !text) return false;
    const entry = chat.msgs.find((x) => x.id === String(targetId));
    if (!entry || entry.revoked) return false;
    entry.translated = { lang, detected, text: String(text), source: source || entry.text || null };
    if (!entry.edited) entry.originalText = entry.translated.source;
    entry.text = String(text);
    entry.translatedAt = Date.now();
    emitEntryUpdate(uid, chatJid, entry);
    return true;
  } catch { return false; }
}

/** [EDIT v8.59.1] تعديل رسالة من البوت/الويب (يُطبَّق على السجل فوراً). */
export function setEdited(uid, jid, targetId, text, at = Date.now()) {
  try {
    const chatJid = canonJid(jid);
    const chat = bucket(uid).get(chatJid);
    if (!chat || !targetId) return false;
    if (!applyEdit(chat, String(targetId), text, at)) return false;
    const entry = chat.msgs.find((x) => x.id === String(targetId));
    if (entry) emitEntryUpdate(uid, chatJid, entry);
    return true;
  } catch { return false; }
}

/** [CHAT-INTERACT v8.59.0] «حُذفت» تبقى مكان الرسالة عند صاحبها بدل مسحها. */
export function noteRevoked(uid, jid, targetId, at = Date.now()) {
  try {
    const chatJid = canonJid(jid);
    const chat = bucket(uid).get(chatJid);
    if (!chat || !targetId) return false;
    if (!applyRevocation(chat, String(targetId), at)) return false;
    const entry = chat.msgs.find((x) => x.id === String(targetId));
    if (entry) emitEntryUpdate(uid, chatJid, entry);
    return true;
  } catch { return false; }
}

/** آخر تفاعل لكل شخص على رسالة (للاختبار والعرض المختصر). */
export function reactionsOf(entry) {
  return Array.isArray(entry?.reactions) ? entry.reactions : [];
}

/** كل محادثات مستخدم (للبثّ الاختياري). */
export function chatsOf(uid) {
  try { return [...bucket(uid).keys()]; } catch { return []; }
}

/** رسالة كاملة (مع raw) — للاقتباس أو تنزيل الوسائط. */
export function getMessage(uid, jid, id) {
  try {
    const chat = bucket(canonUid(uid)).get(canonJid(jid));
    if (!chat) return null;
    return chat.msgs.find((x) => x.id === String(id)) || null;
  } catch { return null; }
}

// [TRANSLATE v8.64.0] توحيد المُعرّف في كل دوال القراءة — تعليق سابق في الأعلى
// يقول إن هذا تمّ لكن listMessages/groupInfo/sockFor كانت لا تزال تستخدم
// bucket(uid) الخام ⇒ فرق بين الكتابة (userId) والقراءة (ownerUid) يعطي «لا رسائل».
const selfUid = (fn) => {
  const original = fn;
  return function patched(uid, ...rest) {
    const a = canonUid(uid);
    return original.call(this, a, ...rest);
  };
};

/** [TRANSLATE v8.64.0] هل يوجد أي سجل تحت أي مُعرّف مطابق؟ */
export function chatExists(uid, jid) {
  try {
    const chatJid = canonJid(jid);
    for (const candidate of [canonUid(uid), String(uid || "")].filter(Boolean)) {
      if (bucket(candidate).get(chatJid)) return true;
    }
    return false;
  } catch { return false; }
}

/** معلومات المحادثة: الاسم، الرقم المستقبِل، السوكت. */
export function groupInfo(uid, jid) {
  try {
    const chatJid = canonJid(jid);
    const chat = bucket(canonUid(uid)).get(chatJid);
    if (!chat) return { jid: chatJid, name: null, phoneNumber: null, count: 0 };
    return { jid: chatJid, name: chat.name, phoneNumber: chat.number, count: chat.msgs.length, sock: chat.sock || null };
  } catch { return { jid: canonJid(jid), name: null, phoneNumber: null, count: 0, sock: null }; }
}

/** السوكت الذي استقبل رسائل هذه المجموعة (لتنزيل الوسائط).
 *  [CHATS v8.59.0] يقبل رقم واتساب اختيارياً: عند تعدد الأرقام نُرجع سوكت
 *  الرقم المطلوب بدل «آخر سوكت» (وإلا وصل الردّ من رقم آخر). */
export function sockFor(uid, jid, phoneNumber = null) {
  try {
    const chat = bucket(canonUid(uid)).get(canonJid(jid));
    if (!chat) return null;
    const wanted = String(phoneNumber || "").replace(/[^0-9]/g, "");
    if (wanted && chat.socks instanceof Map) {
      for (const [num, sock] of chat.socks.entries()) {
        if (String(num).replace(/[^0-9]/g, "") === wanted) return sock;
      }
      return null;
    }
    return chat.sock || null;
  } catch { return null; }
}

/** كل المحادثات المسجّلة (للاختيار السريع). */
export function listChats(uid) {  try {
    return [...bucket(canonUid(uid)).entries()].map(([jid, chat]) => ({
      jid,
      name: chat.name,
      phoneNumber: chat.number,
      count: chat.msgs.length,
      lastTs: chat.msgs[chat.msgs.length - 1]?.ts || 0,
    })).sort((a, b) => b.lastTs - a.lastTs).slice(0, 80);
  } catch { return []; }
}

/** كل معرّفات المستخدمين التي عندها رسائل مسجّلة — تستخدمها لوحة المطوّر. */
export function listUids() {
  try {
    const out = [];
    for (const [uid, map] of _chats) {
      let n = 0;
      for (const [, chat] of map) n += (chat.msgs || []).length;
      if (n > 0) out.push(uid);
    }
    return out;
  } catch { return []; }
}

/** يفصل مرجع السوكت عن كل السجلات عند انتهاء عمره؛ الرسائل النصية تبقى متاحة. */
export function detachSocket(sock) {
  if (!sock) return 0;
  let detached = 0;
  for (const map of _chats.values()) {
    for (const chat of map.values()) {
      if (chat?.sock === sock) { chat.sock = null; detached++; }
    }
  }
  return detached;
}

/** لأغراض الاختبارات. */
export function _resetChatLog() { _chats.clear(); }
