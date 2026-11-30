/**
 * Native WhatsApp Meta AI client.
 *
 * Meta AI is a first-party native bot, not a phone contact.  Targets are
 * discovered from real WhatsApp events and must be JIDs ending in @bot.
 * There is deliberately no legacy phone-number fallback here.
 */
import { recordBotMessage } from "./meta-bot-store.mjs";
import { inspectMetaResponse, textFromMessage, waitForMetaResponse } from "./meta-response.mjs";

// Kept as exports for callers that imported the old names; there is no default
// target. A target is accepted only after a real @bot JID is discovered/passed.
export const META_AI_JID = null;
export const META_AI_JID_BOT = null;

export function isNativeBotJid(jid) {
  const s = String(jid || "").trim().toLowerCase();
  return Boolean(s && /^[^@]+@bot$/.test(s));
}

/** Meta AI/native bot recognition is domain based, never a phone-number guess. */
export function isMetaAiJid(jid) {
  return isNativeBotJid(jid);
}

/** Compare chat identities without collapsing a bot into a linked-device @lid. */
export function sameChat(a, b) {
  const x = String(a || "").trim().toLowerCase();
  const y = String(b || "").trim().toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  // Normalize the two ordinary WhatsApp spellings only. Native bot JIDs must
  // remain exact: `123@bot` and `123@lid` are different conversations.
  const normal = (value) => value.replace(/@c\.us$/, "@s.whatsapp.net").replace(/:\d+@/, "@");
  return normal(x) === normal(y) && !isNativeBotJid(x) && !isNativeBotJid(y);
}

export function extractReplyText(msg) {
  return textFromMessage(msg);
}

export function inspectReply(msg) {
  return inspectMetaResponse(msg);
}

/**
 * Builds the user prompt while keeping the bot's own conversation memory in the
 * application. The WhatsApp target itself remains one native bot chat.
 */
export function buildMetaPrompt({ system, history, senderName, text, maxTurns = 6 } = {}) {
  const lines = [];
  const sys = String(system || "").trim();
  if (sys) lines.push(sys);
  const turns = Array.isArray(history) ? history.slice(-Math.max(2, maxTurns * 2)) : [];
  if (turns.length) {
    lines.push("");
    lines.push("— سياق المحادثة السابقة (لا تتجاهله) —");
    for (const t of turns) {
      const who = t.role === "assistant" ? "أنت" : "العميل";
      const body = String(t.content || "").replace(/\s+/g, " ").slice(0, 400);
      if (body) lines.push(`${who}: ${body}`);
    }
    lines.push("— نهاية السياق —");
  }
  lines.push("");
  const who = String(senderName || "").trim();
  lines.push(who && who !== "user" ? `${who}: ${String(text || "").trim()}` : String(text || "").trim());
  return lines.join("\n").slice(0, 3500);
}

/**
 * Create a serialized client for a single Baileys socket. `jids` must be the
 * actual bot JIDs found in events or explicitly selected by the operator.
 */
export function createMetaAiClient({
  sock,
  jid = null,
  jids = null,
  userId = "",
  logger,
  timeoutMs = 25000,
  perChatTimeoutMs,
  onHit,
  onSent,
} = {}) {
  if (!sock || typeof sock.sendMessage !== "function") throw Error("لا توجد جلسة واتساب متصلة");
  const targets = (() => {
    const list = [jid, ...(Array.isArray(jids) ? jids : [])]
      .filter(isNativeBotJid)
      .map((x) => String(x).trim());
    const seen = [];
    for (const t of list) if (!seen.some((x) => sameChat(x, t))) seen.push(t);
    return seen;
  })();
  let chain = Promise.resolve();

  async function askOnce(prompt, target, budget) {
    const text = String(prompt || "").trim();
    if (!text || !isNativeBotJid(target)) return null;
    const response = await waitForMetaResponse({
      sock,
      target,
      timeoutMs: budget,
      logger,
      needMedia: false,
      send: () => sock.sendMessage(target, { text }),
      onSent: (sent) => {
        try { recordBotMessage(userId, sent, target); } catch { }
        try { onSent?.(sent, target); } catch { }
      },
    });
    const reply = String(response?.text || "").trim();
    if (reply) {
      try { onHit?.(target, reply, response); } catch { }
      return reply;
    }
    return null;
  }

  return {
    jid: targets[0] || null,
    jids: targets,
    ask(prompt, opts = {}) {
      const run = async () => {
        const requested = opts?.only ? String(opts.only).trim() : "";
        const list = requested
          ? targets.filter((target) => sameChat(target, requested))
          : targets;
        const budget = opts?.perChatTimeoutMs || perChatTimeoutMs || timeoutMs;
        for (const target of list) {
          if (!isNativeBotJid(target)) continue;
          const reply = await askOnce(prompt, target, budget);
          if (reply) return reply;
        }
        return null;
      };
      chain = chain.then(run, run);
      return chain;
    },
    async probe({ text = "مرحبا", perChatTimeoutMs: budget = 6000 } = {}) {
      for (const target of targets) {
        const reply = await askOnce(text, target, budget).catch(() => null);
        if (reply) return { jid: target, reply };
      }
      return null;
    },
  };
}

export function sockReady(sock) {
  const r = sock?.ws?.readyState;
  return r === 1 || (r === undefined && typeof sock?.sendMessage === "function");
}
