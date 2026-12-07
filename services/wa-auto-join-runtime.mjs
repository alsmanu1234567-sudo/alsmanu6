// services/wa-auto-join-runtime.mjs — [AUTO-JOIN v8.56.0]
// ═══════════════════════════════════════════════════════════════════════════════
// الجسر بين محرّك الانضمام (wa-auto-join.mjs) وبين البوت/الويب آب.
// المحرّك يعرف السياسة والقرار فقط؛ هذا الملف يعرف «من أين تأتي الرسالة» و«أين
// نجد السوكت» و«كيف نُبلغ المالك». فصله عن المحرّك يُبقي المحرّك قابلاً للاختبار
// بلا واتساب حقيقي، وهو سبب وجوده أصلاً.
// ═══════════════════════════════════════════════════════════════════════════════
import * as engine from "./wa-auto-join.mjs";

// آخر سوكت حيّ لكل مستخدم — يصل من مسار الرسائل في البوت، ويستخدمه الويب آب
// عندما يطلب «انضم الآن» يدوياً (لا يملك الويب آب سوكتاً في يده).
const liveSocks = new Map();

export function rememberSock(uid, sock) {
  const key = String(uid || "").trim();
  if (!key || !sock || typeof sock !== "object") return false;
  liveSocks.set(key, sock);
  return true;
}

export function sockForUid(uid) {
  return liveSocks.get(String(uid || "").trim()) || null;
}

/** نص الرسالة كما يراه مستخدم واتساب — نفس الحقول التي يفهمها المحرّك. */
export function textOfMessage(message) {
  const m = message?.message || message || {};
  const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || {};
  return String(
    m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.videoMessage?.caption
    || m.documentMessage?.caption
    || inner.conversation
    || inner.extendedTextMessage?.text
    || "",
  );
}

async function notifyOwner(uid, card) {
  if (!card) return false;
  try {
    const mod = await import("../dist/lib/tg-send.mjs");
    await mod.sendText(uid, card);
    return true;
  } catch { return false; }
}

/**
 * يعالج نصاً واردا (من واتساب أو من الويب آب) ويُنفّذ سياسة الانضمام.
 * لا يرمي أبداً: رسالة واحدة لا يجوز أن تُسقِط مستمع الرسائل.
 */
export async function handleText({ uid, sock, text, source = "whatsapp" } = {}) {
  const key = String(uid || "").trim();
  if (!key || !sock) return { ok: false, error: "لا يوجد سوكت أو مستخدم" };
  const body = String(text || "");
  if (!engine.extractInviteCodes(body).length) return { ok: true, ignored: true, accepted: [], skipped: [], failed: [] };

  const settings = engine.getAutoJoinSettings(key);
  if (!settings.enabled) {
    // نسجّل السبب في السجل حتى يظهر في الواجهة لماذا لم ينضم
    const skipped = engine.extractInviteCodes(body).map((code) => {
      const row = { code, status: "skipped", reasonCode: "disabled" };
      try { engine.recordAutoJoinResult(key, row); } catch { }
      return row;
    });
    return { ok: true, disabled: true, accepted: [], skipped, failed: [], source };
  }

  rememberSock(key, sock);
  const out = await engine.autoJoinFromMessage({
    uid: key,
    sock,
    text: body,
    settings,
    save: (next) => engine.saveAutoJoinSettings(key, next),
    onResult: async ({ card }) => {
      try { if (engine.getAutoJoinSettings(key).notifyTelegram) await notifyOwner(key, card?.text || card); } catch { }
    },
  });
  return { ok: true, source, ...out };
}

/** يستقبل رسالة Baileys كاملة (upsert) ويعالج روابط الدعوة فيها. */
export async function handleIncoming({ uid, sock, msg, notify = true } = {}) {
  try {
    const key = String(uid || "").trim();
    if (!key) return { ok: false, error: "uid مفقود" };
    if (!sock) return { ok: false, error: "sock مفقود" };
    if (!msg?.message || msg?.key?.fromMe) return { ok: true, ignored: true };
    // لا انضمام من الحالات أو النشرات: ليست رسائل محادثة حقيقية
    const remote = String(msg?.key?.remoteJid || "").toLowerCase();
    if (remote === "status@broadcast" || remote.endsWith("@newsletter") || remote.endsWith("@broadcast")) {
      return { ok: true, ignored: true };
    }
    rememberSock(key, sock);
    const text = textOfMessage(msg);
    if (!text) return { ok: true, ignored: true };
    const result = await handleText({ uid: key, sock, text, source: "whatsapp" });
    if (notify && result.accepted?.length) {
      try { if (engine.getAutoJoinSettings(key).notifyTelegram) await notifyOwner(key, result.accepted.map((item) => engine.buildGroupCard({ code: item.code, metadata: item.metadata || {}, status: item.status })).join("\n\n")); } catch { }
    }
    return result;
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

/** «انضم الآن» يدوياً من الويب آب: نحتاج سوكتاً حياً لنفس المستخدم. */
export async function processNow({ uid, text, sock = null } = {}) {
  const key = String(uid || "").trim();
  const live = sock || sockForUid(key);
  if (!live) return { ok: false, error: "واتساب غير متصل الآن — لا يوجد سوكت حيّ لهذا الحساب. أرسل رسالة من البوت أولاً ثم أعد المحاولة." };
  const settings = engine.saveAutoJoinSettings(key, { enabled: true });
  const out = await engine.autoJoinFromMessage({ uid: key, sock: live, text, settings, save: (next) => engine.saveAutoJoinSettings(key, next) });
  return { ok: true, ...out };
}

export function counts(uid, rows = []) {
  const out = { joined: 0, pending: 0, skipped: 0, failed: 0 };
  for (const row of rows) if (out[row.status] !== undefined) out[row.status] += 1;
  return out;
}

export function snapshot(uid) {
  const key = String(uid || "").trim();
  const settings = engine.getAutoJoinSettings(key);
  const rows = engine.getAutoJoinHistory(key, { limit: 200 });
  return {
    settings: { ...settings, seenCodes: settings.seenCodes.slice(-10) },
    decision: engine.autoJoinDecision(settings),
    counts: counts(key, rows),
    history: rows,
    hasLiveSocket: Boolean(sockForUid(key)),
    limits: {
      daily: engine.AUTO_JOIN_MAX_DAILY_LIMIT,
      members: engine.AUTO_JOIN_MAX_MEMBER_THRESHOLD,
      history: engine.AUTO_JOIN_MAX_HISTORY,
    },
  };
}

export { engine };
