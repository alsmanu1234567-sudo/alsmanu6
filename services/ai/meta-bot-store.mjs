// Native WhatsApp Bot message-secret store.
//
// Baileys needs the messageSecret from the exact outgoing prompt when a native
// bot sends an `msmsg` reply.  Keep the original message in memory for the
// lifetime of the socket and persist only the secret locally so a short restart
// cannot turn a valid bot reply into an undecryptable ciphertext.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DATA_DIR = (() => {
  const configured = String(process.env.BOT_DATA_DIR || "").trim();
  if (configured) return configured;
  const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  return join(projectRoot, "bot-data");
})();
const FILE = join(DATA_DIR, "meta-bot-secrets.json");
const TTL_MS = 72 * 60 * 60 * 1000;
const MAX_PER_USER = 256; // disk recovery window; the in-memory copy is smaller
const MAX_MEMORY_PER_USER = 32;
const MAX_MEMORY_TOTAL = 512;

const memory = new Map(); // `${uid}|${jid}|${id}` -> { message, key, ts }
let disk = null;
let flushTimer = null;

function canonicalJid(jid) {
  const raw = String(jid || "").trim();
  if (!raw) return "";
  const at = raw.lastIndexOf("@");
  if (at < 1) return raw;
  let user = raw.slice(0, at);
  const server = raw.slice(at + 1).toLowerCase();
  if (server === "bot") return `${user}@bot`;
  if (server === "c.us" || server === "s.whatsapp.net") {
    user = user.replace(/:\d+$/, "");
    return `${user}@s.whatsapp.net`;
  }
  return `${user}@${server}`;
}

function keyOf(uid, jid, id) {
  return `${String(uid || "")}|${canonicalJid(jid)}|${String(id || "")}`;
}

function secretBytes(value) {
  try {
    if (!value) return null;
    const out = Buffer.isBuffer(value) ? value : Buffer.from(value);
    return out.length ? out : null;
  } catch {
    return null;
  }
}

function loadDisk() {
  if (disk) return disk;
  disk = {};
  try {
    const raw = JSON.parse(readFileSync(FILE, "utf8"));
    if (raw && typeof raw === "object") disk = raw;
  } catch { }
  return disk;
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    try {
      mkdirSync(dirname(FILE), { recursive: true });
      const tmp = `${FILE}.tmp`;
      writeFileSync(tmp, JSON.stringify(disk || {}));
      renameSync(tmp, FILE);
    } catch { }
  }, 700);
  try { flushTimer.unref?.(); } catch { }
}

function pruneUser(uid) {
  const now = Date.now();
  const prefix = `${String(uid || "")}|`;
  const own = [];
  for (const [key, value] of memory) {
    if (!key.startsWith(prefix)) continue;
    if (now - Number(value?.ts || 0) > TTL_MS) memory.delete(key);
    else own.push([key, Number(value?.ts || 0)]);
  }
  own.sort((a, b) => a[1] - b[1]);
  for (const [key] of own.slice(0, Math.max(0, own.length - MAX_MEMORY_PER_USER))) memory.delete(key);

  // The exact message object is needed only while a response can still be
  // decrypted. Keep the persisted secret window larger, but never retain a
  // full prompt object for every historical request in RAM.
  while (memory.size > MAX_MEMORY_TOTAL) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }

  const bucket = loadDisk()[String(uid || "")];
  if (!bucket || typeof bucket !== "object") return;
  for (const [key, value] of Object.entries(bucket)) {
    if (now - Number(value?.ts || 0) > TTL_MS) delete bucket[key];
  }
  const ids = Object.entries(bucket).sort((a, b) => Number(a[1]?.ts || 0) - Number(b[1]?.ts || 0));
  for (const [key] of ids.slice(0, Math.max(0, ids.length - MAX_PER_USER))) delete bucket[key];
}

/**
 * Record the result returned by sock.sendMessage for a native @bot target.
 * The generated WebMessageInfo contains messageContextInfo.messageSecret after
 * Baileys' prepareMessageForBot() has run.
 */
export function recordBotMessage(userId, sent, targetJid = null) {
  try {
    const uid = String(userId || "");
    const message = sent?.message || (sent?.messageContextInfo ? sent : null);
    const key = sent?.key || {};
    const jid = canonicalJid(targetJid || key.remoteJid);
    const id = String(key.id || "");
    if (!uid || !jid.endsWith("@bot") || !id || !message) return false;
    const secret = secretBytes(message?.messageContextInfo?.messageSecret);
    if (!secret?.length) return false;
    const memKey = keyOf(uid, jid, id);
    memory.set(memKey, { message, key: { ...key, remoteJid: jid }, ts: Date.now() });
    const root = loadDisk();
    const bucket = root[uid] || (root[uid] = {});
    bucket[`${jid}|${id}`] = { jid, id, secret: secret.toString("base64"), ts: Date.now() };
    pruneUser(uid);
    scheduleFlush();
    return true;
  } catch {
    return false;
  }
}

/** Return the original IMessage-shaped object expected by Baileys getMessage. */
export function getBotMessage(userId, key = {}) {
  try {
    const uid = String(userId || "");
    const jid = canonicalJid(key?.remoteJid);
    const id = String(key?.id || "");
    if (!uid || !jid || !id) return null;
    const hit = memory.get(keyOf(uid, jid, id));
    if (hit?.message?.messageContextInfo?.messageSecret?.length) return hit.message;
    const item = loadDisk()?.[uid]?.[`${jid}|${id}`];
    const secret = secretBytes(item?.secret ? Buffer.from(item.secret, "base64") : null);
    if (!secret?.length) return null;
    const message = { messageContextInfo: { messageSecret: secret } };
    memory.set(keyOf(uid, jid, id), { message, key: { ...key, remoteJid: jid }, ts: Number(item.ts) || Date.now() });
    pruneUser(uid);
    return message;
  } catch {
    return null;
  }
}

export function botSecretStatus(userId, key = {}) {
  const message = getBotMessage(userId, key);
  const secret = message?.messageContextInfo?.messageSecret;
  return { found: Boolean(secret?.length), bytes: secret?.length || 0 };
}

export function flushBotMessageSecrets() {
  try {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    mkdirSync(dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(loadDisk()));
    renameSync(tmp, FILE);
    return true;
  } catch { return false; }
}

export function _resetBotMessageStore() {
  memory.clear();
  disk = null;
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
}

export const META_BOT_STORE_FILE = FILE;
