// dist/lib/chat-sockets.mjs — [CHATS v8.59.0] حلّ سوكت واحد لكل استخدام
// ═══════════════════════════════════════════════════════════════════════════════
// ليش؟ لأن السوكت كان يُحلّ بثلاث طرق مختلفة:
//   • سجل المحادثة (chat-log) — أسرع لكنه موجود فقط إن وصلت رسالة بعد التشغيل
//   • سجل السوكت الحيّ (live-socks) — مكتوب ولم يكن موصولاً قبل v8.58.0
//   • سجل أرقام التحويل (_numberSocks) في forward.mjs — المصدر الحقيقي
// أي مسار يعتمد على واحد فقط يفشل بعد إعادة التشغيل أو لمن لم يراسلك بعد،
// فترى «واتساب غير متصل» أو بطاقة/بروفايل لا يفتح. هنا ترتيب صريح واحد.
// ═══════════════════════════════════════════════════════════════════════════════
import { sockForUid as liveSockForUid } from "./live-socks.mjs";

const CL = () => {
  try { return globalThis.__CHATLOG__ || null; } catch { return null; }
};

/** هل السوكت صالح للإرسال الآن؟ (نفس اختبار forward.mjs) */
export function socketUsable(sock) {
  if (!sock?.sendMessage) return false;
  const state = sock?.ws?.readyState;
  return typeof state !== "number" || state === 1;
}

/** رقم السوكت نفسه (+249… كما يسجّله forward.mjs). */
export function phoneOfSock(sock) {
  try {
    const user = sock?.user || {};
    const raw = user.pn || user.phoneNumber || user.id || user.jid || "";
    const digits = String(raw).split(":")[0].split("@")[0].replace(/[^0-9]/g, "");
    return digits ? "+" + digits : "";
  } catch { return ""; }
}

/** قائمة السوكتات الحيّة لهذا المستخدم كما يعرفها forward.mjs. */
export async function forwardSockets(uid) {
  try {
    const mod = await import("../forward.mjs");
    const numbers = (() => { try { return mod.getConnectedForwardNumbers(String(uid)) || []; } catch { return []; } })();
    const out = [];
    for (const number of numbers) {
      let sock = null;
      try { sock = mod.sockForNumber ? mod.sockForNumber(String(uid), number) : null; } catch { sock = null; }
      if (sock) out.push({ number, sock });
    }
    return out;
  } catch { return []; }
}

/**
 * سوكت الإرسال لمحادثة معيّنة.
 * الترتيب: سجل المحادثة ⇒ الرقم المفضّل (forward) ⇒ السوكتات الحيّة المؤكدة.
 */
export async function resolveChatSock(uid, jid, { phoneNumber = null } = {}) {
  const key = String(uid || "");
  const chatJid = String(jid || "").trim();
  if (!key) return null;
  if (chatJid) {
    try {
      const fromLog = CL()?.sockFor?.(key, chatJid);
      if (socketUsable(fromLog)) return fromLog;
    } catch { }
  }
  const wanted = String(phoneNumber || "").replace(/[^0-9]/g, "");
  const live = await forwardSockets(key);
  if (wanted) {
    const exact = live.find((entry) => String(entry.number).replace(/[^0-9]/g, "") === wanted);
    if (socketUsable(exact?.sock)) return exact.sock;
  }
  const usable = live.find((entry) => socketUsable(entry.sock));
  if (usable) return usable.sock;
  const fallback = liveSockForUid(key);
  return socketUsable(fallback) ? fallback : null;
}

/** نسخة متزامنة للعرض السريع في القوائم (بلا انتظار استيراد). */
export function resolveChatSockSync(uid, jid) {
  const key = String(uid || "");
  if (!key) return null;
  try {
    const fromLog = CL()?.sockFor?.(key, String(jid || "").trim());
    if (socketUsable(fromLog)) return fromLog;
  } catch { }
  const fallback = liveSockForUid(key);
  return socketUsable(fallback) ? fallback : null;
}
