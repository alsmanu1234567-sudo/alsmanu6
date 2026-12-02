// Native Meta assistant discovery. Native targets are real WhatsApp @bot JIDs only.
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const _here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = (() => {
  const candidates = [process.env.BOT_DATA_DIR, join(process.cwd(), "bot-data"), join(_here, "..", "..", "bot-data")].filter(Boolean);
  for (const dir of candidates) { try { if (existsSync(dir)) return dir; } catch { } }
  return join(_here, "..", "..", "bot-data");
})();
const FILE = join(DATA_DIR, "meta-assistant.json");

// Deliberately empty: never guess a phone-number target for Native Meta.
export const KNOWN_META_JIDS = [];
const ASSISTANT_NAME_RE = /(meta\s*ai|business\s*assistant|business\s*ai|meta\s*assistant|مساعد\s*ال(?:أ|ا)عمال|مساعد\s*ميتا|ذكاء\s*ميتا|ميتا\s*اي)/i;
const MAX_CANDIDATES = 12;
let _db = null;
let _flushTimer = null;

function load() {
  if (_db) return _db;
  try { const raw = JSON.parse(readFileSync(FILE, "utf8")); _db = raw && typeof raw === "object" ? raw : {}; }
  catch { _db = {}; }
  return _db;
}
function persist() {
  if (_flushTimer) return;
  _flushTimer = setTimeout(() => {
    _flushTimer = null;
    try { const db = load(); mkdirSync(DATA_DIR, { recursive: true }); const tmp = FILE + ".tmp"; writeFileSync(tmp, JSON.stringify(db)); renameSync(tmp, FILE); } catch { }
  }, 800);
  try { _flushTimer.unref?.(); } catch { }
}
export function flushMetaAssistant() {
  try { const db = load(); mkdirSync(DATA_DIR, { recursive: true }); const tmp = FILE + ".tmp"; writeFileSync(tmp, JSON.stringify(db)); renameSync(tmp, FILE); return true; }
  catch { return false; }
}
function bucket(userId) {
  const db = load();
  const key = String(userId || "0");
  if (!db[key]) db[key] = { manual: null, confirmed: null, candidates: [] };
  const b = db[key];
  if (!Array.isArray(b.candidates)) b.candidates = [];
  return b;
}

export function isNativeBotJid(jid) { return /^[^@]+@bot$/i.test(String(jid || "").trim()); }
export function looksLikeAssistant(name) { return ASSISTANT_NAME_RE.test(String(name || "")); }
export function isPrivateJid(jid) {
  // Meta assistant routing is intentionally narrower than ordinary WhatsApp routing.
  return isNativeBotJid(jid);
}

/** Normalize an explicitly supplied JID without silently inventing a target. */
export function normalizeJid(input) {
  const s = String(input || "").trim();
  if (!s || /^https?:\/\//i.test(s)) return null;
  if (!s.includes("@")) return null;
  const at = s.lastIndexOf("@");
  const userPart = s.slice(0, at).split(":")[0];
  const domain = s.slice(at + 1).toLowerCase();
  if (!userPart || !domain || !/^[a-z0-9.]+$/i.test(domain)) return null;
  if (!/^[a-z0-9._:-]+$/i.test(userPart)) return null;
  return `${userPart}@${domain}`;
}
function sameJid(a, b) { return String(a || "").toLowerCase() === String(b || "").toLowerCase(); }

/** Register a discovered @bot JID from an actual message/contact event. */
export function noteBotJid(userId, jid, name = "", source = "event") {
  const norm = normalizeJid(jid);
  if (!isNativeBotJid(norm)) return false;
  return noteCandidate(userId, norm, name, { force: true, source });
}
export function noteCandidate(userId, jid, name = "", { force = false } = {}) {
  try {
    const norm = normalizeJid(jid);
    if (!isNativeBotJid(norm)) return false;
    if (!force && name && !looksLikeAssistant(name)) return false;
    const b = bucket(userId);
    if (b.manual && sameJid(b.manual, norm)) return true;
    if (b.confirmed && sameJid(b.confirmed.jid, norm)) return true;
    if (b.candidates.some((c) => sameJid(c.jid, norm))) return true;
    b.candidates.push({ jid: norm, name: String(name || "").slice(0, 80), source: String(arguments[3]?.source || "event").slice(0, 40), at: Date.now() });
    while (b.candidates.length > MAX_CANDIDATES) b.candidates.shift();
    persist();
    return true;
  } catch { return false; }
}
export function confirmAssistant(userId, jid, name = "") {
  try {
    const norm = normalizeJid(jid);
    if (!isNativeBotJid(norm)) return null;
    const b = bucket(userId);
    b.confirmed = { jid: norm, name: String(name || "").slice(0, 80), at: Date.now() };
    persist();
    return b.confirmed;
  } catch { return null; }
}
export function setManualAssistant(userId, input) {
  const norm = normalizeJid(input);
  if (!isNativeBotJid(norm)) return { ok: false, reason: "native-bot-jid-required" };
  const b = bucket(userId);
  b.manual = norm;
  persist();
  return { ok: true, jid: norm };
}
export function resetAssistant(userId) {
  try { const b = bucket(userId); b.confirmed = null; b.candidates = []; persist(); return { ok: true }; }
  catch { return { ok: false }; }
}

export function assistantCandidates(userId) {
  const out = [];
  const push = (jid, source) => {
    const norm = normalizeJid(jid);
    if (!isNativeBotJid(norm) || out.some((x) => sameJid(x.jid, norm))) return;
    out.push({ jid: norm, source });
  };
  try {
    const b = bucket(userId);
    if (b.manual) push(b.manual, "manual");
    if (b.confirmed) push(b.confirmed.jid, "confirmed");
    for (const jid of KNOWN_META_JIDS) push(jid, "known");
    for (const c of b.candidates || []) push(c.jid, "discovered");
  } catch { }
  return out;
}
export function confirmedAssistant(userId) {
  try { const b = bucket(userId); if (b.confirmed?.jid && isNativeBotJid(b.confirmed.jid)) return b.confirmed.jid; if (isNativeBotJid(b.manual)) return b.manual; }
  catch { }
  const env = normalizeJid(process.env.META_AI_JID);
  return isNativeBotJid(env) ? env : null;
}
export function assistantStatus(userId) {
  const b = (() => { try { return bucket(userId); } catch { return { candidates: [], confirmed: null, manual: null }; } })();
  return {
    confirmed: b.confirmed?.jid || null,
    confirmedName: b.confirmed?.name || null,
    confirmedAt: b.confirmed?.at || null,
    manual: b.manual || null,
    discovered: (b.candidates || []).filter((c) => isNativeBotJid(c.jid)).map((c) => ({ jid: c.jid, name: c.name || null })),
    candidates: assistantCandidates(userId).map((c) => c.jid),
    env: isNativeBotJid(normalizeJid(process.env.META_AI_JID)) ? normalizeJid(process.env.META_AI_JID) : null,
    file: FILE,
  };
}
export function noteFromContacts(userId, contacts = []) {
  let added = 0;
  for (const c of Array.isArray(contacts) ? contacts : []) {
    const name = c?.name || c?.notify || c?.verifiedName || "";
    if (isNativeBotJid(c?.id) && (looksLikeAssistant(name) || !name) && noteBotJid(userId, c.id, name, "contacts")) added++;
  }
  return added;
}
export function noteFromChats(userId, chats = []) {
  let added = 0;
  for (const c of Array.isArray(chats) ? chats : []) {
    const name = c?.name || c?.subject || "";
    if (isNativeBotJid(c?.id) && (looksLikeAssistant(name) || !name) && noteBotJid(userId, c.id, name, "chats")) added++;
  }
  return added;
}
export function _resetMetaAssistantCache() {
  _db = null;
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
}
