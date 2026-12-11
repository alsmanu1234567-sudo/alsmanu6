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
      // ═══ [v8.98.9] 🔴 إصلاح: الترحيب لم يكن يُستدعى في مسار الانضمام الحقيقي ═══
      // كان sendWelcomeBurst مُستدعى في processNow (زر يدوي) فقط، بينما المسار
      // الفعلي (handleIncoming ← رسائل واردة ← كشف رابط دعوة ← انضمام) لا
      // يستدعيه إطلاقاً ⇒ «الميزة تبدو غير شغالة» رغم سلامة محرّكها.
      // الآن: بعد انضمام ناجح من المسار التلقائي يُرسل الترحيب أيضاً.
      try {
        const _cfg = engine.getAutoJoinSettings(key);
        if (_cfg.welcomeEnabled && _cfg.welcomeText) {
          const _gid = card?.jid || card?.metadata?.jid || null;
          const _gname = card?.metadata?.subject || card?.metadata?.name || card?.groupName || "";
          if (_gid && String(_gid).endsWith("@g.us") && card?.status !== "pending") {
            const _w = await engine.maybeSendWelcome({ uid: key, sock, groupId: _gid, groupName: _gname });
            process.stderr.write("[AUTOJOIN-WELCOME] " + _gid + " sent=" + (_w?.sent || 0) + " failed=" + (_w?.failed || 0) + " skip=" + (_w?.skipped ? (_w.reason || "yes") : "no") + "\n");
          } else {
            process.stderr.write("[AUTOJOIN-WELCOME] skip gid=" + String(_gid) + " status=" + String(card?.status) + "\n");
          }
        } else {
          process.stderr.write("[AUTOJOIN-WELCOME] disabled enabled=" + !!_cfg.welcomeEnabled + " hasText=" + !!_cfg.welcomeText + "\n");
        }
      } catch (e) { process.stderr.write("[AUTOJOIN-WELCOME] ERR " + String(e?.message || e).slice(0, 120) + "\n"); }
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
export async function processNow({ uid, text, sock = null, welcome = true } = {}) {
  const key = String(uid || "").trim();
  const live = sock || sockForUid(key);
  if (!live) return { ok: false, error: "واتساب غير متصل الآن — لا يوجد سوكت حيّ لهذا الحساب. أرسل رسالة من البوت أولاً ثم أعد المحاولة." };
  const settings = engine.saveAutoJoinSettings(key, { enabled: true });
  const out = await engine.autoJoinFromMessage({ uid: key, sock: live, text, settings, save: (next) => engine.saveAutoJoinSettings(key, next) });

  // ── [v8.98.8] 🎉 الترحيب المتكرر بعد الانضمام الناجح ──────────────────────
  //
  // شرط التشغيل (مهم): البوت يجب أن يكون **عضواً فعلياً** في المجموعة.
  // واتساب يرفض الإرسال قبل القبول، ولذلك:
  //   • `status === "joined"` ⇒ انضم فعلاً ⇒ نرسل فوراً.
  //   • `status === "pending"` (طلب انضمام بانتظار المشرف) ⇒ **لا إرسال**،
  //     ونُبلّغ المستخدم بالسبب بدل صمت أو فشل 50 محاولة.
  // هذا هو «التأكد» الذي طلبته: لا نُطلق الـ50 إلا بعد دخول حقيقي.
  const welcomes = [];
  if (welcome !== false && Array.isArray(out?.accepted)) {
    const cfg = engine.getAutoJoinSettings(key);
    for (const item of out.accepted) {
      const gid = item?.jid || item?.metadata?.jid || null;
      const gname = item?.metadata?.subject || item?.metadata?.name || "";
      if (!gid || !String(gid).endsWith("@g.us")) {
        welcomes.push({ jid: gid, ok: false, sent: 0, skipped: true, reason: "معرّف المجموعة غير معروف" });
        continue;
      }
      if (item.status === "pending") {
        welcomes.push({
          jid: gid, ok: false, sent: 0, skipped: true,
          reason: "الطلب بانتظار موافقة المشرف — سيُرسل الترحيب بعد القبول",
          pending: true,
        });
        continue;
      }
      if (!cfg.welcomeEnabled) {
        welcomes.push({ jid: gid, ok: false, sent: 0, skipped: true, reason: "الميزة معطّلة" });
        continue;
      }
      try {
        const r = await engine.maybeSendWelcome({ uid: key, sock: live, groupId: gid, groupName: gname });
        welcomes.push({ jid: gid, groupName: gname, ...r });
      } catch (e) {
        welcomes.push({ jid: gid, ok: false, sent: 0, error: String(e?.message || e).slice(0, 160) });
      }
    }
  }

  return { ok: true, ...out, welcomes };
}

/**
 * [v8.98.8] 🎉 إرسال ترحيب **مباشر** إلى مجموعة محددة — للاختبار وللطلبات المعلّقة
 * التي قُبلت لاحقاً. لا يمرّ بمسار الانضمام.
 */
export async function sendWelcomeNow({ uid, groupId, sock = null, count = null, text = null } = {}) {
  const key = String(uid || "").trim();
  const live = sock || sockForUid(key);
  if (!live) return { ok: false, error: "واتساب غير متصل الآن" };
  const cfg = engine.getAutoJoinSettings(key);
  const body = text != null ? String(text) : cfg.welcomeText;
  if (!String(body || "").trim()) return { ok: false, error: "اكتب رسالة الترحيب أولاً" };
  const run = await engine.sendWelcomeBurst({
    sock: live,
    groupId,
    text: body,
    count: count != null ? Number(count) : cfg.welcomeCount,
    delayMs: cfg.welcomeDelayMs,
  });
  // سجّل
  try {
    const log = Array.isArray(cfg.welcomeLog) ? cfg.welcomeLog.slice(-49) : [];
    log.push({ at: Date.now(), groupId: String(groupId || ""), groupName: "", sent: run.sent, failed: run.failed, error: run.error || null });
    engine.saveAutoJoinSettings(key, { welcomeLog: log });
  } catch { }
  return run;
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
