// dist/lib/dm-send.mjs — [CHATS v8.58.0] إرسال مباشر إلى شخص (محادثة فردية)
// ═══════════════════════════════════════════════════════════════════════════════
// مسار الإرسال القديم (webSendGroupMessage) يرفض أي معرّف ليس @g.us، فلم يكن
// ممكناً الرد على شخص يراسلك. هنا مسار مستقل ومحدود: رسالة واحدة كل 700ms لكل
// محادثة، مع اختيار السوكت الحيّ (سجل المحادثة أولاً ثم سجل السوكتات)، وتسجيل
// الرسالة في السجل فوراً كي تظهر في القسم الجديد.
// ═══════════════════════════════════════════════════════════════════════════════
import { sockForUid as liveSockForUid } from "./live-socks.mjs";

const COOLDOWN_MS = 700;
const lastSend = new Map(); // `${uid}|${jid}` → ts

const chatLog = () => {
  try { return globalThis.__CHATLOG__ || null; } catch { return null; }
};

async function chatLogModule() {
  const bundled = chatLog();
  if (bundled) return bundled;
  try { return await import("./chat-log.mjs"); } catch { return null; }
}

export function isDirectJid(jid) {
  return /@s\.whatsapp\.net$/i.test(String(jid || ""));
}

/** يحلّ سوكت الإرسال لمحادثة فردية: سجل المحادثة أولاً، ثم آخر سوكت حيّ. */
export function resolveDirectSock(uid, jid) {
  try {
    const store = chatLog();
    const fromLog = store?.sockFor?.(uid, jid);
    if (fromLog) return fromLog;
  } catch { }
  return liveSockForUid(uid);
}

function guardCooldown(uid, jid) {
  const key = `${uid}|${jid}`;
  const now = Date.now();
  const last = lastSend.get(key) || 0;
  if (now - last < COOLDOWN_MS) throw new Error("تمهّل لحظة قبل الرسالة التالية");
  lastSend.set(key, now);
  if (lastSend.size > 2000) {
    for (const [k, at] of lastSend) if (now - at > 60_000) lastSend.delete(k);
  }
  return key;
}

async function record(uid, jid, sent, payload, sock) {
  try {
    const store = await chatLogModule();
    store?.recordMessage?.(uid, jid, {
      key: sent?.key || { id: `local-${Date.now()}`, remoteJid: jid, fromMe: true },
      message: payload,
      messageTimestamp: Math.floor(Date.now() / 1000),
      pushName: "أنت",
    }, { sock, groupName: null });
  } catch { }
}

export async function sendDirectText({ uid, jid, text, quoted = null, sock = null } = {}) {
  const chatJid = String(jid || "").trim();
  const body = String(text || "").trim();
  if (!isDirectJid(chatJid)) throw new Error("المحادثة ليست فردية — استخدم دردشة المجموعة");
  if (!body) throw new Error("اكتب رسالة أولاً");
  if (body.length > 3500) throw new Error("الرسالة أطول من 3500 حرف");
  const socket = sock || resolveDirectSock(uid, chatJid);
  if (!socket?.sendMessage) throw new Error("واتساب غير متصل — لا يوجد سوكت حيّ لهذا الحساب");
  const key = guardCooldown(uid, chatJid);
  const payload = { text: body };
  try {
    const sent = await socket.sendMessage(chatJid, payload, quoted ? { quoted } : undefined);
    await record(uid, chatJid, sent, payload, socket);
    return { ok: true, jid: chatJid, key: sent?.key || null, id: sent?.key?.id || null };
  } catch (error) {
    lastSend.delete(key);
    const message = String(error?.message || error || "فشل الإرسال").slice(0, 200);
    throw new Error(/not connected|closed|logged out|connection|socket/i.test(message)
      ? "انقطع اتصال واتساب أثناء الإرسال — أعد الربط ثم حاول"
      : "واتساب رفض الإرسال: " + message);
  }
}

function mediaPayload({ buffer, kind = "image", caption = "", fileName = "", mime = "" }) {
  const isVoice = kind === "ptt" || kind === "voice" || String(mime).startsWith("audio/");
  const isVideo = kind === "video" || String(mime).startsWith("video/");
  const isImage = kind === "image" || String(mime).startsWith("image/");
  if (isVoice) return { audio: buffer, mimetype: mime || "audio/ogg; codecs=opus", ptt: true, caption: caption || undefined };
  if (isVideo) return { video: buffer, mimetype: mime || "video/mp4", caption: caption || undefined };
  if (isImage) return { image: buffer, mimetype: mime || "image/jpeg", caption: caption || undefined };
  return { document: buffer, mimetype: mime || "application/octet-stream", fileName: fileName || "ملف", caption: caption || undefined };
}

export async function sendDirectMedia({ uid, jid, buffer, kind, caption, fileName, mime, sock = null } = {}) {
  const chatJid = String(jid || "").trim();
  if (!isDirectJid(chatJid)) throw new Error("المحادثة ليست فردية");
  if (!buffer?.length) throw new Error("لم يُرسل أي ملف");
  if (buffer.length > 16 * 1024 * 1024) throw new Error("الحجم أكبر من 16 ميجابايت");
  const socket = sock || resolveDirectSock(uid, chatJid);
  if (!socket?.sendMessage) throw new Error("واتساب غير متصل — لا يوجد سوكت حيّ لهذا الحساب");
  const payload = mediaPayload({ buffer, kind, caption, fileName, mime });
  const key = guardCooldown(uid, chatJid);
  try {
    const sent = await socket.sendMessage(chatJid, payload);
    await record(uid, chatJid, sent, payload, socket);
    return { ok: true, jid: chatJid, id: sent?.key?.id || null };
  } catch (error) {
    lastSend.delete(key);
    throw new Error("واتساب رفض إرسال الوسيط: " + String(error?.message || error).slice(0, 180));
  }
}

export function _resetDmSendForTest() { lastSend.clear(); }
