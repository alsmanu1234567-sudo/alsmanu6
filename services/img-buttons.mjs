// services/img-buttons.mjs — [v8.89.0]
// ═══════════════════════════════════════════════════════════════════
// أزرار تحت صور /img:
//   • «المزيد»  — يجيب 3 صور مختلفة من **نفس النوع/الاستعلام**
//   • «إيقاف»   — يوقف جلب المزيد لهذه الجلسة
//
// طلب المستخدم: «زر ميزيد ما يتغلق إلا مني أنا بس» — لا يوقف جلب المزيد
// إلا صاحب الجلسة (من أرسل الأمر)، لا أي عضو آخر يضغط الزر.
//
// لماذا وحدة مستقلة؟ منطق الجلسات والأزرار قابل للاختبار بلا واتساب.
// ═══════════════════════════════════════════════════════════════════

/** كم صورة يجيب زر «المزيد» في كل ضغطة */
export const MORE_COUNT = 3;
/** أقصى عدد ضغطات «المزيد» لكل جلسة — حماية من حلقة لا نهائية */
export const MAX_MORE_PRESSES = 20;
/** مدة حياة الجلسة (ms) — بعدها تنتهي تلقائياً وتُحرَّر الذاكرة */
export const SESSION_TTL_MS = 30 * 60 * 1000;
/** أقصى عدد جلسات في الرام */
export const MAX_SESSIONS = 500;

const sessions = new Map(); // key → session

/** مفتاح الجلسة: محادثة + مستخدم + رقم الإرسال */
export function sessionKey(jid, senderJid, phone = "") {
  return `${String(jid || "")}|${String(senderJid || "")}|${String(phone || "")}`;
}

/** ينشئ/يحدّث جلسة جلب صور لاستعلام معيّن. */
export function openSession({ jid, senderJid, phone = "", query, seenUrls = [], label = "" } = {}) {
  const key = sessionKey(jid, senderJid, phone);
  const urlSet = new Set(Array.isArray(seenUrls) ? seenUrls : []);
  const session = {
    key,
    jid: String(jid || ""),
    senderJid: String(senderJid || ""),
    phone: String(phone || ""),
    query: String(query || "").trim().slice(0, 300),
    label: String(label || "").slice(0, 120),
    seen: urlSet,
    sent: urlSet.size,
    presses: 0,
    stopped: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  sessions.set(key, session);
  _evictOldest();
  return session;
}

export function getSession(opts = {}) {
  const key = sessionKey(opts.jid, opts.senderJid, opts.phone);
  const s = sessions.get(key);
  if (!s) return null;
  if (Date.now() - s.updatedAt > SESSION_TTL_MS) {
    sessions.delete(key);
    return null;
  }
  return s;
}

/** يُسجّل صوراً أُرسلت للتو في الجلسة. */
export function addSeen(session, urls = []) {
  if (!session) return 0;
  let added = 0;
  for (const u of urls) {
    if (u && !session.seen.has(u)) {
      session.seen.add(u);
      added++;
    }
  }
  session.sent = session.seen.size;
  session.updatedAt = Date.now();
  return added;
}

/** هل هذا الضاغط هو صاحب الجلسة؟ — القاعدة الحاكمة لكل الأزرار. */
export function isOwnerOf(session, senderJid) {
  if (!session) return false;
  const a = String(session.senderJid || "");
  const b = String(senderJid || "");
  if (!a || !b) return false;
  return a === b;
}

/**
 * ماذا يفعل زر «المزيد»؟
 * @returns {{action:'send'|'stopped'|'exhausted'|'not-owner'|'unknown', reason:string, count:number}}
 */
export function planMore(session, senderJid) {
  if (!session) return { action: "unknown", reason: "لا توجد جلسة بحث سارية — أرسل الأمر من جديد", count: 0 };
  if (session.stopped) return { action: "stopped", reason: "أوقفت جلب المزيد لهذه الصور", count: 0 };
  if (!isOwnerOf(session, senderJid)) {
    return { action: "not-owner", reason: "زر «المزيد» لصاحب الأمر فقط — أرسل الأمر بنفسك لتحصل على صورك", count: 0 };
  }
  if (session.presses >= MAX_MORE_PRESSES) {
    return { action: "exhausted", reason: `وصلت الحد الأقصى (${MAX_MORE_PRESSES} ضغطة) — أرسل الأمر من جديد`, count: 0 };
  }
  return { action: "send", reason: "", count: MORE_COUNT };
}

/**
 * ماذا يفعل زر «إيقاف»؟
 * @returns {{action:'stop'|'already'|'not-owner'|'unknown', reason:string}}
 */
export function planStop(session, senderJid) {
  if (!session) return { action: "unknown", reason: "لا توجد جلسة سارية" };
  if (!isOwnerOf(session, senderJid)) {
    return { action: "not-owner", reason: "زر الإيقاف لك وحدك — لا يستطيع غيرك إيقافه" };
  }
  if (session.stopped) return { action: "already", reason: "موقوف أصلاً" };
  return { action: "stop", reason: "" };
}

/** ينفّذ الإيقاف فعلياً. */
export function stopSession(session) {
  if (!session) return false;
  session.stopped = true;
  session.updatedAt = Date.now();
  return true;
}

/** بعد إرسال صور «المزيد»: حدّث العدّاد. */
export function registerMorePress(session) {
  if (!session) return;
  session.presses += 1;
  session.updatedAt = Date.now();
}

/** ينظّف الجلسات المنتهية — يُنادى دورياً. */
export function pruneSessions(now = Date.now()) {
  let removed = 0;
  for (const [key, s] of sessions.entries()) {
    if (now - s.updatedAt > SESSION_TTL_MS) {
      sessions.delete(key);
      removed++;
    }
  }
  return removed;
}

function _evictOldest() {
  if (sessions.size <= MAX_SESSIONS) return;
  const sorted = [...sessions.entries()].sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0));
  const drop = sessions.size - MAX_SESSIONS;
  for (let i = 0; i < drop; i++) sessions.delete(sorted[i][0]);
}

export function _resetImgButtonsForTest() {
  sessions.clear();
}
export function _sessionCount() {
  return sessions.size;
}

/**
 * بناء أزرار الصورة بأسماء متوافقة مع ID أزرار واتساب.
 * الأسماء ثابتة ويستعملها المُوجّه في index.mjs.
 */
export const IMG_BTN = {
  more: "img_more",      // 3 صور جديدة من نفس نوع الاستعلام
  similar: "img_similar", // بحث Google عن صورة شبيهة (Lens) ⇒ 3 نتائج
  stop: "img_stop",
};

/** كم صورة يجيب زر «صورة شبيهة» */
export const SIMILAR_COUNT = 3;

/**
 * [v8.90.0] ماذا يفعل زر «صورة شبيهة»؟
 * يحتاج رابط الصورة التي ضُغط زرها — يُخزَّن في الجلسة لكل صورة.
 */
export function planSimilar(session, senderJid, imageUrl) {
  if (!session) return { action: "unknown", reason: "لا توجد جلسة — أرسل الأمر من جديد", count: 0 };
  if (session.stopped) return { action: "stopped", reason: "أوقفت جلب الصور لهذه الجلسة", count: 0 };
  if (!isOwnerOf(session, senderJid)) {
    return { action: "not-owner", reason: "الأزرار لصاحب الأمر فقط — أرسل الأمر بنفسك", count: 0 };
  }
  if (!imageUrl) return { action: "no-image", reason: "لم أجد رابط الصورة لبحث مشابه", count: 0 };
  return { action: "send", reason: "", count: SIMILAR_COUNT };
}

/**
 * [v8.90.0] يسجّل رابط كل صورة أُرسلت مع رقمها، ليستطيع زر «صورة شبيهة»
 * معرفة أي صورة ضُغطت. المفتاح: `رفع الزر` = معرّف الصورة داخل الجلسة.
 */
export function registerImage(session, imageUrl) {
  if (!session || !imageUrl) return null;
  if (!session.images) session.images = new Map();
  const id = "img_" + (session.images.size + 1) + "_" + Math.random().toString(36).slice(2, 6);
  session.images.set(id, String(imageUrl));
  session.updatedAt = Date.now();
  return id;
}

/** يقرأ رابط الصورة من معرّف الزر. */
export function imageUrlOf(session, buttonId) {
  if (!session || !buttonId) return "";
  const raw = String(buttonId);
  const id = raw.startsWith("img_similar__") ? raw.slice("img_similar__".length) : "";
  return (session.images && session.images.get(id)) || "";
}

/**
 * يقرأ معرّف الزر من رسالة ضغط (quick reply) أو من نص مرسل.
 * يقبل الصيغتين: id كامل أو بادئة.
 */
export function buttonIdOf(message) {
  const m = message || {};
  const inner = m.ephemeralMessage?.message
    || m.viewOnceMessage?.message
    || m.viewOnceMessageV2?.message
    || m;
  const id = inner?.buttonsResponseMessage?.selectedButtonId
    || inner?.templateButtonReplyMessage?.selectedId
    || inner?.listResponseMessage?.singleSelectReply?.selectedRowId
    || inner?.interactiveResponseMessage?.nativeFlowResponseMessage?.name
    || "";
  return String(id || "");
}
