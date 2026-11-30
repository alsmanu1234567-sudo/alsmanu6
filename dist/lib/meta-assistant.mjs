// Native Meta Bot discovery and confirmation store.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.BOT_DATA_DIR || join(HERE, "..", "..", "bot-data");
const FILE = join(DATA_DIR, "meta-assistant.json");
const ASSISTANT_NAME_RE = /(meta\s*ai|business\s*assistant|business\s*ai|meta\s*assistant|مساعد\s*ال(?:أ|ا)عمال|مساعد\s*ميتا|ذكاء\s*ميتا|ميتا\s*اي)/i;
const MAX_CANDIDATES = 24;
let _db = null;
let _flushTimer = null;

export const KNOWN_META_JIDS = [];
export const META_AI_JID = null;
export const META_AI_JID_BOT = null;

export function isNativeBotJid(jid) {
  return /^[^@\s]+@bot$/i.test(String(jid || "").trim());
}
export function looksLikeAssistant(name) {
  return ASSISTANT_NAME_RE.test(String(name || ""));
}
export function isPrivateJid(jid) {
  const s = String(jid || "").trim().toLowerCase();
  return Boolean(s && !s.endsWith("@g.us") && !s.endsWith("@newsletter") && !s.endsWith("@broadcast"));
}
export function normalizeJid(input) {
  const s = String(input || "").trim();
  if (!s || /^https?:\/\//i.test(s) || !s.includes("@")) return null;
  const at = s.lastIndexOf("@");
  const left = s.slice(0, at).trim();
  const domain = s.slice(at + 1).trim().toLowerCase();
  if (!left || !domain) return null;
  return `${left}@${domain}`;
}
function allowed(jid) { return isNativeBotJid(jid); }
function load() {
  if (_db) return _db;
  try {
    const value = JSON.parse(readFileSync(FILE, "utf8"));
    _db = value && typeof value === "object" ? value : {};
  } catch { _db = {}; }
  return _db;
}
function persist() {
  if (_flushTimer) return;
  _flushTimer = setTimeout(() => { _flushTimer = null; flushMetaAssistant(); }, 300);
  _flushTimer.unref?.();
}
export function flushMetaAssistant() {
  try {
    mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
    renameSync(tmp, FILE);
    return true;
  } catch { return false; }
}
function bucket(userId) {
  const db = load();
  const key = String(userId || "0");
  if (!db[key] || typeof db[key] !== "object") db[key] = { manual: null, confirmed: null, candidates: [] };
  const b = db[key];
  if (!Array.isArray(b.candidates)) b.candidates = [];
  return b;
}
function addCandidate(userId, jid, name = "", source = "discovered") {
  const norm = normalizeJid(jid);
  if (!allowed(norm)) return false;
  const b = bucket(userId);
  if (b.candidates.some((x) => x?.jid === norm)) return true;
  b.candidates.push({ jid: norm, name: String(name || "").slice(0, 100), source, at: Date.now() });
  while (b.candidates.length > MAX_CANDIDATES) b.candidates.shift();
  persist();
  return true;
}
export function noteCandidate(userId, jid, name = "", { force = false } = {}) {
  if (!force && name && !looksLikeAssistant(name)) return false;
  return addCandidate(userId, jid, name, "discovered");
}
export function noteBotJid(userId, jid, name = "", source = "message-event") {
  const ok = addCandidate(userId, jid, name, source);
  if (ok) confirmAssistant(userId, jid, name);
  return ok;
}
export function confirmAssistant(userId, jid, name = "") {
  const norm = normalizeJid(jid);
  if (!allowed(norm)) return null;
  const b = bucket(userId);
  b.confirmed = { jid: norm, name: String(name || "").slice(0, 100), at: Date.now() };
  persist();
  return b.confirmed;
}
export function setManualAssistant(userId, input) {
  const norm = normalizeJid(input);
  if (!allowed(norm)) return { ok: false, reason: "native-bot-jid-required" };
  const b = bucket(userId);
  b.manual = norm;
  addCandidate(userId, norm, "", "manual");
  persist();
  return { ok: true, jid: norm };
}
export function resetAssistant(userId) {
  try {
    const b = bucket(userId); b.confirmed = null; b.candidates = []; persist(); return { ok: true };
  } catch { return { ok: false }; }
}
export function assistantCandidates(userId) {
  const out = [];
  const push = (jid, source) => {
    const norm = normalizeJid(jid);
    if (!allowed(norm) || out.some((x) => x.jid === norm)) return;
    out.push({ jid: norm, source });
  };
  const b = bucket(userId);
  push(b.manual, "manual");
  push(b.confirmed?.jid, "confirmed");
  const env = process.env.META_AI_JID;
  if (allowed(env)) push(env, "env");
  for (const c of b.candidates || []) push(c?.jid, c?.source || "discovered");
  return out;
}
export function confirmedAssistant(userId) {
  const b = bucket(userId);
  if (allowed(b.confirmed?.jid)) return b.confirmed.jid;
  if (allowed(b.manual)) return b.manual;
  return allowed(process.env.META_AI_JID) ? normalizeJid(process.env.META_AI_JID) : null;
}
export function assistantStatus(userId) {
  const b = bucket(userId);
  return {
    confirmed: b.confirmed?.jid || null,
    confirmedName: b.confirmed?.name || null,
    confirmedAt: b.confirmed?.at || null,
    manual: b.manual || null,
    discovered: (b.candidates || []).filter((c) => allowed(c?.jid)).map((c) => ({ jid: c.jid, name: c.name || null })),
    candidates: assistantCandidates(userId).map((c) => c.jid),
    env: allowed(process.env.META_AI_JID) ? process.env.META_AI_JID : null,
    file: FILE,
  };
}
export function noteFromContacts(userId, contacts = []) {
  let added = 0;
  for (const c of Array.isArray(contacts) ? contacts : []) {
    const jid = c?.id || c?.jid;
    const name = c?.name || c?.notify || c?.verifiedName || "";
    if (allowed(jid) && (looksLikeAssistant(name) || !name) && noteCandidate(userId, jid, name, { force: true })) added++;
  }
  return added;
}
export function noteFromChats(userId, chats = []) {
  let added = 0;
  for (const c of Array.isArray(chats) ? chats : []) {
    const jid = c?.id || c?.jid;
    const name = c?.name || c?.subject || "";
    if (allowed(jid) && (looksLikeAssistant(name) || !name) && noteCandidate(userId, jid, name, { force: true })) added++;
  }
  return added;
}
export function _resetMetaAssistantCache() {
  _db = null;
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
}
