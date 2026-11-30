// dist/lib/chat-log.mjs — text-only group chat log
// Keeps bounded text/reply metadata in RAM. Media payloads are intentionally ignored.
import { EventEmitter } from "node:events";

export const chatEvents = new EventEmitter();
try { chatEvents.setMaxListeners(100); } catch {}

export const CHAT_LOG_LIMITS = Object.freeze({
  perChat: 60,
  chats: 40,
  ttlMs: 12 * 60 * 60 * 1000,
});

const chatsByUid = new Map();

function canonUid(uid) {
  const raw = String(uid ?? "").trim();
  try {
    const fn = globalThis.__UID_CANON__;
    if (typeof fn === "function") return String(fn(raw) || raw).trim() || raw;
  } catch {}
  return raw;
}

function canonJid(jid) {
  const raw = String(jid ?? "").trim();
  if (!raw) return "";
  const at = raw.lastIndexOf("@");
  if (at < 1) return raw;
  const left = raw.slice(0, at).replace(/:(?:device|\d+)$/i, "");
  const domain = raw.slice(at + 1).toLowerCase();
  if (domain === "g.us") return `${left}@g.us`;
  if (domain === "c.us" || domain === "s.whatsapp.net") return `${left}@s.whatsapp.net`;
  if (domain === "newsletter") return `${left}@newsletter`;
  return raw;
}

function bucket(uid) {
  const key = canonUid(uid);
  let value = chatsByUid.get(key);
  if (!value) {
    value = new Map();
    chatsByUid.set(key, value);
  }
  return value;
}

function prune(map, now = Date.now()) {
  for (const [jid, chat] of map) {
    chat.messages = (chat.messages || [])
      .filter((item) => now - Number(item.ts || 0) <= CHAT_LOG_LIMITS.ttlMs)
      .slice(-CHAT_LOG_LIMITS.perChat);
    if (!chat.messages.length) map.delete(jid);
  }
  while (map.size > CHAT_LOG_LIMITS.chats) {
    let oldestJid = null;
    let oldest = Infinity;
    for (const [jid, chat] of map) {
      const ts = Number(chat.messages.at(-1)?.ts || 0);
      if (ts < oldest) { oldest = ts; oldestJid = jid; }
    }
    if (!oldestJid) break;
    map.delete(oldestJid);
  }
}

function textOf(value) {
  try {
    let node = value?.message || value || {};
    for (let depth = 0; depth < 10 && node; depth++) {
      if (typeof node.conversation === "string" && node.conversation.trim()) return node.conversation.trim();
      if (typeof node.extendedTextMessage?.text === "string" && node.extendedTextMessage.text.trim()) return node.extendedTextMessage.text.trim();
      const wrapper = [
        "ephemeralMessage", "deviceSentMessage", "editedMessage",
        "groupMentionedMessage", "statusMentionMessage",
      ].find((key) => node?.[key]?.message);
      if (!wrapper) break;
      node = node[wrapper].message;
    }
  } catch {}
  return "";
}

function contextInfoOf(value) {
  const seen = new Set();
  const visit = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 10 || seen.has(node)) return null;
    seen.add(node);
    for (const candidate of [node.contextInfo, node.messageContextInfo]) {
      if (candidate && typeof candidate === "object" && (candidate.quotedMessage || candidate.quotedMessageId || candidate.stanzaId)) return candidate;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "contextInfo" || key === "messageContextInfo" || key === "quotedMessage") continue;
      if (child && typeof child === "object") {
        const hit = visit(child, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return visit(value?.message || value);
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString("ar", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Africa/Khartoum",
    });
  } catch { return ""; }
}

function socketNumber(sock) {
  try {
    const values = [sock?.user?.pn, sock?.user?.id, sock?.user?.jid];
    for (const value of values) {
      const raw = String(value || "");
      if (!raw || raw.endsWith("@lid")) continue;
      const digits = raw.split("@")[0].split(":")[0].replace(/\D/g, "");
      if (digits) return digits;
    }
  } catch {}
  return "";
}

function wantedNumber(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits || "";
}

function socketMatches(requested, actual) {
  if (!requested || !actual) return false;
  return wantedNumber(requested) === wantedNumber(actual);
}

function minimalRaw(msg, text) {
  const key = msg?.key && typeof msg.key === "object" ? {
    id: String(msg.key.id || ""),
    remoteJid: canonJid(msg.key.remoteJid || ""),
    fromMe: Boolean(msg.key.fromMe),
    ...(msg.key.participant ? { participant: String(msg.key.participant) } : {}),
  } : { id: String(msg?.key?.id || "") };
  return { key, message: { conversation: text } };
}

function publicEntry(entry) {
  const { raw: _raw, ...publicValue } = entry;
  return { ...publicValue, time: fmtTime(publicValue.ts) };
}

function entryFor(jid, msg, text, { groupName = null, tsOverride = null } = {}) {
  const context = contextInfoOf(msg?.message || msg);
  const ts = Number(tsOverride) > 0
    ? Number(tsOverride)
    : Number(msg?.messageTimestamp) > 0 ? Number(msg.messageTimestamp) * 1000 : Date.now();
  const id = String(msg?.key?.id || "");
  return {
    id,
    jid: canonJid(jid || msg?.key?.remoteJid || ""),
    ts,
    fromMe: Boolean(msg?.key?.fromMe),
    name: String(msg?.pushName || msg?.key?.participant || jid || "").split("@")[0],
    participant: msg?.key?.participant || null,
    type: "text",
    text,
    replyTo: context?.quotedMessageId || context?.stanzaId || null,
    replyPreview: context?.quotedMessage ? (textOf(context.quotedMessage) || null) : null,
    ack: typeof msg?.status === "number" ? msg.status : msg?.key?.fromMe ? 1 : 0,
    groupName: groupName || null,
    raw: minimalRaw(msg, text),
  };
}

/** Return the text classification without exposing media metadata. */
export function classifyMessage(message) {
  const text = textOf(message);
  return text
    ? { type: "text", viewOnce: false, node: null, contentKey: "conversation", text }
    : { type: "empty", viewOnce: false, node: null, contentKey: null, text: "" };
}

/** Record one text message. Media-only messages are deliberately ignored. */
export function recordMessage(uid, jid, msg, { sock = null, groupName = null } = {}) {
  try {
    const chatJid = canonJid(jid || msg?.key?.remoteJid || "");
    const id = String(msg?.key?.id || "");
    const text = textOf(msg);
    if (!uid || !chatJid || !id || !text) return false;

    const map = bucket(uid);
    let chat = map.get(chatJid);
    if (!chat) {
      chat = { name: groupName || null, latestSock: null, latestNumber: "", sockets: new Map(), messages: [] };
      map.set(chatJid, chat);
    }
    if (groupName) chat.name = groupName;
    if (sock) {
      const number = socketNumber(sock);
      chat.latestSock = sock;
      chat.latestNumber = number || chat.latestNumber;
      if (number) chat.sockets.set(number, sock);
    }

    const existing = chat.messages.find((item) => item.id === id);
    if (existing) {
      const previousText = existing.text;
      const next = entryFor(chatJid, msg, text, { groupName: groupName || chat.name, tsOverride: existing.ts });
      Object.assign(existing, next, { raw: minimalRaw(msg, text), ts: existing.ts || next.ts });
      if (previousText !== text) {
        try { chatEvents.emit("entry", { uid: canonUid(uid), jid: chatJid, entry: { ...publicEntry(existing), updated: true } }); } catch {}
      }
      return true;
    }

    const entry = entryFor(chatJid, msg, text, { groupName, tsOverride: null });
    chat.messages.push(entry);
    if (chat.messages.length > CHAT_LOG_LIMITS.perChat) chat.messages.splice(0, chat.messages.length - CHAT_LOG_LIMITS.perChat);
    prune(map);
    try { chatEvents.emit("entry", { uid: canonUid(uid), jid: chatJid, entry: publicEntry(entry) }); } catch {}
    return true;
  } catch { return false; }
}

export function listMessages(uid, jid, limit = 80) {
  try {
    const chat = bucket(uid).get(canonJid(jid));
    if (!chat) return [];
    return chat.messages.slice(-Math.max(1, Number(limit) || 1)).map(publicEntry);
  } catch { return []; }
}

export function setAck(uid, jid, id, ack) {
  try {
    const chat = bucket(uid).get(canonJid(jid));
    const entry = chat?.messages.find((item) => item.id === String(id));
    if (!entry) return false;
    const value = Number(ack) || 0;
    if (value <= (Number(entry.ack) || 0)) return false;
    entry.ack = value;
    try { chatEvents.emit("ack", { uid: canonUid(uid), jid: canonJid(jid), id: entry.id, ack: value }); } catch {}
    return true;
  } catch { return false; }
}

export function chatsOf(uid) {
  try { return [...bucket(uid).keys()]; } catch { return []; }
}

/** Full entry for reply quoting. The raw payload contains text only. */
export function getMessage(uid, jid, id) {
  try { return bucket(uid).get(canonJid(jid))?.messages.find((item) => item.id === String(id)) || null; } catch { return null; }
}

export function groupInfo(uid, jid) {
  try {
    const chatJid = canonJid(jid);
    const chat = bucket(uid).get(chatJid);
    if (!chat) return { jid: chatJid, name: null, phoneNumber: null, count: 0, sock: null };
    return {
      jid: chatJid,
      name: chat.name,
      phoneNumber: chat.latestNumber || null,
      count: chat.messages.length,
      sock: chat.latestSock || null,
    };
  } catch { return { jid: canonJid(jid), name: null, phoneNumber: null, count: 0, sock: null }; }
}

export function sockFor(uid, jid, phoneNumber = "") {
  try {
    const chat = bucket(uid).get(canonJid(jid));
    if (!chat) return null;
    const wanted = wantedNumber(phoneNumber);
    if (wanted) {
      for (const [number, sock] of chat.sockets || []) if (socketMatches(wanted, number)) return sock;
    }
    return chat.latestSock || null;
  } catch { return null; }
}

export function listChats(uid) {
  try {
    return [...bucket(uid).entries()].map(([jid, chat]) => ({
      jid,
      name: chat.name,
      phoneNumber: chat.latestNumber || null,
      count: chat.messages.length,
      lastTs: chat.messages.at(-1)?.ts || 0,
    })).sort((a, b) => b.lastTs - a.lastTs).slice(0, 80);
  } catch { return []; }
}

export function listUids() {
  try {
    return [...chatsByUid].filter(([, map]) => [...map.values()].some((chat) => chat.messages.length)).map(([uid]) => uid);
  } catch { return []; }
}

export function detachSocket(sock) {
  if (!sock) return 0;
  let count = 0;
  for (const map of chatsByUid.values()) for (const chat of map.values()) {
    if (chat.latestSock === sock) { chat.latestSock = null; count++; }
    for (const [number, value] of chat.sockets || []) if (value === sock) chat.sockets.delete(number);
  }
  return count;
}

export function _resetChatLog() { chatsByUid.clear(); }
