// Known WhatsApp people are deliberately limited to explicitly saved people and
// contacts synchronized from WhatsApp's address-book map.
// Group participants are not contacts merely because they appear in a group.
// The small store below is portable policy state; it does not contain sessions or
// message bodies. Automatic promotion is intentionally sourced from sock.contacts
// / contacts.upsert only; message history and group participants are not inputs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = process.env.BOT_DATA_DIR || join(process.env.BOT_BASE_DIR || PROJECT_DIR, 'bot-data');
const FILE = join(DATA_DIR, 'known-wa-people.json');
const MAX_PEOPLE = 1000;
const MAX_NAME = 160;
let stored = null;

function state() {
  if (stored) return stored;
  try {
    const parsed = JSON.parse(readFileSync(FILE, 'utf8'));
    stored = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : Object.create(null);
  } catch {
    stored = Object.create(null);
  }
  return stored;
}
function persist() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE, JSON.stringify(stored || {}, null, 2), 'utf8');
  } catch { }
}
function uidKey(uid) { return String(uid ?? '').trim(); }

export function normalizeWaJid(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const at = raw.lastIndexOf('@');
  if (at < 1) return raw;
  const left = raw.slice(0, at).replace(/:(?:device|\d+)$/i, '');
  const domain = raw.slice(at + 1).toLowerCase();
  if (domain === 'c.us' || domain === 's.whatsapp.net') return `${left}@s.whatsapp.net`;
  if (domain === 'lid') return `${left}@lid`;
  return raw;
}

export function isPrivateWaJid(value) {
  const jid = normalizeWaJid(value);
  return /@(s\.whatsapp\.net|lid)$/i.test(jid);
}

function numberKey(value) {
  const jid = normalizeWaJid(value);
  return jid.split('@')[0].split(':')[0].replace(/\D/g, '').replace(/^0+/, '') || jid;
}

function add(map, item, source) {
  const raw = typeof item === 'string' ? { jid: item } : item || {};
  const jid = normalizeWaJid(raw.jid || raw.id || raw.key?.remoteJid);
  if (!isPrivateWaJid(jid)) return;
  // A row in Baileys' cache is not automatically an address-book contact.
  // Explicit negative flags must win over a name or a recent message.
  if (raw.isContact === false || raw.isUser === false) return;
  const key = numberKey(jid) || jid;
  const current = map.get(key) || { jid, name: '', msgCount: 0, lastSeen: null, sources: [] };
  const candidateName = String(raw.name || raw.notify || raw.pushName || raw.verifiedName || raw.subject || '').trim().slice(0, MAX_NAME);
  if (candidateName && (!current.name || current.name === key || current.name === current.jid.split('@')[0])) current.name = candidateName;
  const count = Number(raw.msgCount ?? raw.count ?? 0);
  if (Number.isFinite(count) && count > current.msgCount) current.msgCount = count;
  if (raw.lastSeen && (!current.lastSeen || String(raw.lastSeen) > String(current.lastSeen))) current.lastSeen = raw.lastSeen;
  if (source && !current.sources.includes(source)) current.sources.push(source);
  map.set(key, current);
}

/** Merge explicitly saved people with synced sock.contacts; never emits groups,
 * channels, status entries, message senders, or bots. */
export function buildKnownWaPeople({ contacts = [], storedPeople = [] } = {}) {
  const map = new Map();
  for (const item of Array.isArray(storedPeople) ? storedPeople : []) add(map, item, 'saved');
  for (const item of Array.isArray(contacts) ? contacts : []) add(map, item, 'contact');
  return [...map.values()]
    .map((item) => ({
      ...item,
      jid: normalizeWaJid(item.jid),
      name: item.name || item.jid.split('@')[0],
      sources: [...item.sources],
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'));
}

export function knownWaJidSet({ contacts = [], storedPeople = [] } = {}) {
  return new Set(buildKnownWaPeople({ contacts, storedPeople }).map((person) => normalizeWaJid(person.jid)));
}

export function isKnownWaPerson(jid, { contacts = [], storedPeople = [], knownJids = null } = {}) {
  const normalized = normalizeWaJid(jid);
  if (!isPrivateWaJid(normalized)) return false;
  if (knownJids) return knownJids.has(normalized) || knownJids.has(normalized.split('@')[0]);
  return knownWaJidSet({ contacts, storedPeople }).has(normalized);
}

/** A stable snapshot used before recording a newly received message. */
export function knownWaPeopleSnapshot({ contacts = [], storedPeople = [] } = {}) {
  const people = buildKnownWaPeople({ contacts, storedPeople });
  return { people, jids: new Set(people.map((person) => normalizeWaJid(person.jid))) };
}

function storedFor(uid) {
  const key = uidKey(uid);
  const row = state()[key];
  return Array.isArray(row) ? row : [];
}

/** Read explicitly synced/approved people for one Telegram owner. */
export function getStoredKnownWaPeople(uid) {
  return buildKnownWaPeople({ storedPeople: storedFor(uid) });
}

/** Persist a normalized list; group JIDs and arbitrary keys are discarded. */
export function saveStoredKnownWaPeople(uid, people = []) {
  const key = uidKey(uid);
  if (!key) throw new Error('معرّف المستخدم غير صالح');
  const normalized = buildKnownWaPeople({ storedPeople: people }).map((person) => ({
    jid: person.jid,
    name: String(person.name || '').slice(0, MAX_NAME),
    lastSeen: person.lastSeen || null,
    msgCount: Math.max(0, Math.min(1000000, Number(person.msgCount) || 0)),
  })).slice(0, MAX_PEOPLE);
  state()[key] = normalized;
  persist();
  return normalized;
}

/** Upsert one person from a trusted WhatsApp contacts/history event. */
export function rememberKnownWaPerson(uid, item, source = 'sync') {
  const current = storedFor(uid);
  const next = buildKnownWaPeople({ storedPeople: [...current, { ...(item || {}), source }] });
  saveStoredKnownWaPeople(uid, next);
  return next.find((person) => normalizeWaJid(person.jid) === normalizeWaJid(item?.jid || item?.id || item?.key?.remoteJid)) || null;
}

export function forgetKnownWaPerson(uid, jid) {
  const target = normalizeWaJid(jid);
  const next = storedFor(uid).filter((person) => normalizeWaJid(person?.jid) !== target);
  saveStoredKnownWaPeople(uid, next);
  return next;
}

export function resetKnownWaPeopleForTest() {
  stored = null;
}

export const KNOWN_WA_PEOPLE_FILE = FILE;
export const MAX_KNOWN_WA_PEOPLE = MAX_PEOPLE;
