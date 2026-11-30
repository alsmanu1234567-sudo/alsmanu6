// Automatic WhatsApp group joining: explicit opt-in plus a persistent per-user daily cap.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const AUTO_JOIN_DEFAULTS = Object.freeze({
  enabled: false,
  dailyLimit: 0,
  dayKey: '',
  usedToday: 0,
  // Invite codes are local runtime state, not part of a backup/export.
  seenCodes: [],
});

const MAX_DAILY_LIMIT = 100;
const MAX_SEEN_CODES = 500;
const DATA_DIR = process.env.BOT_DATA_DIR || join(process.env.BOT_BASE_DIR || process.cwd(), 'bot-data');
const FILE = join(DATA_DIR, 'wa-auto-join.json');
let state = null;
const locks = new Map();

function todayKey(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Khartoum' }).format(new Date(now));
}

function emptyState() { return Object.create(null); }
function uidKey(uid) { return String(uid ?? '').trim(); }

function loadState() {
  if (state) return state;
  try {
    const parsed = JSON.parse(readFileSync(FILE, 'utf8'));
    state = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : emptyState();
  } catch {
    state = emptyState();
  }
  return state;
}

function persist() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE, JSON.stringify(state || {}, null, 2), 'utf8');
  } catch { }
}

export function normalizeAutoJoinSettings(raw = {}, now = Date.now()) {
  const day = todayKey(now);
  const source = raw && typeof raw === 'object' ? raw : {};
  const dailyLimit = Math.max(
    0,
    Math.min(MAX_DAILY_LIMIT, Math.trunc(Number(source.dailyLimit ?? source.limit ?? 0) || 0)),
  );
  const sameDay = String(source.dayKey || '') === day;
  const usedToday = sameDay
    ? Math.max(0, Math.min(dailyLimit || MAX_DAILY_LIMIT, Math.trunc(Number(source.usedToday) || 0)))
    : 0;
  const seenCodes = Array.isArray(source.seenCodes)
    ? [...new Set(source.seenCodes
      .map((x) => String(x).trim().toUpperCase())
      .filter((x) => /^[A-Z0-9_-]{8,80}$/.test(x)))].slice(-MAX_SEEN_CODES)
    : [];
  return {
    enabled: source.enabled === true,
    dailyLimit,
    dayKey: day,
    usedToday,
    seenCodes,
  };
}

export function getAutoJoinSettings(uid, now = Date.now()) {
  const key = uidKey(uid);
  const current = loadState()[key] || AUTO_JOIN_DEFAULTS;
  const next = normalizeAutoJoinSettings(current, now);
  if (JSON.stringify(current) !== JSON.stringify(next)) {
    loadState()[key] = next;
    persist();
  }
  return { ...next, seenCodes: [...next.seenCodes] };
}

export function saveAutoJoinSettings(uid, patch = {}, now = Date.now()) {
  const key = uidKey(uid);
  if (!key) throw new Error('معرّف المستخدم غير صالح');
  const current = getAutoJoinSettings(key, now);
  const next = normalizeAutoJoinSettings({ ...current, ...patch }, now);
  loadState()[key] = next;
  persist();
  return { ...next, seenCodes: [...next.seenCodes] };
}

export function extractInviteCodes(text) {
  const raw = String(text || '');
  const codes = [];
  const re = /(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{8,80})/gi;
  let match;
  while ((match = re.exec(raw))) {
    const code = String(match[1]).toUpperCase();
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

export function autoJoinDecision(settings, now = Date.now()) {
  const current = normalizeAutoJoinSettings(settings, now);
  return {
    enabled: current.enabled,
    limit: current.dailyLimit,
    used: current.usedToday,
    remaining: Math.max(0, current.dailyLimit - current.usedToday),
    canJoin: current.enabled && current.dailyLimit > current.usedToday,
    settings: current,
  };
}

function textFromMessage(message) {
  const m = message?.message || message || {};
  return m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.videoMessage?.caption
    || m.documentMessage?.caption
    || m.ephemeralMessage?.message?.conversation
    || m.ephemeralMessage?.message?.extendedTextMessage?.text
    || '';
}

async function joinUnlocked({ uid, sock, text, settings, save, now }) {
  const codes = extractInviteCodes(text);
  let current = normalizeAutoJoinSettings(settings, now);
  const accepted = [];
  const skipped = [];
  const failed = [];
  const persistSettings = typeof save === 'function'
    ? save
    : uid
      ? (next) => saveAutoJoinSettings(uid, next, now)
      : null;

  if (!codes.length) return { accepted, skipped, failed, settings: current };
  if (!current.enabled || current.dailyLimit <= 0) {
    return {
      accepted,
      skipped: codes.map((code) => ({ code, reason: 'disabled' })),
      failed,
      settings: current,
    };
  }
  if (typeof sock?.groupAcceptInvite !== 'function') {
    return {
      accepted,
      skipped,
      failed: codes.map((code) => ({ code, error: 'groupAcceptInvite غير متاح' })),
      settings: current,
    };
  }

  for (const code of codes) {
    if (current.seenCodes.includes(code)) {
      skipped.push({ code, reason: 'already-seen' });
      continue;
    }
    if (current.usedToday >= current.dailyLimit) {
      skipped.push({ code, reason: 'daily-limit' });
      continue;
    }
    try {
      const jid = await sock.groupAcceptInvite(code);
      current.usedToday += 1;
      current.seenCodes = [...current.seenCodes, code].slice(-MAX_SEEN_CODES);
      accepted.push({ code, jid: jid || null });
    } catch (error) {
      failed.push({ code, error: String(error?.message || error).slice(0, 180) });
    }
  }

  if (typeof persistSettings === 'function') {
    try { await persistSettings(current); } catch { }
  }
  return { accepted, skipped, failed, settings: current };
}

/**
 * Accept invite links found in a WhatsApp message. It supports the object form:
 *   autoJoinFromMessage({ uid, sock, text, settings, save })
 * and the old positional form for callers from older bundles.
 */
export function autoJoinFromMessage(input = {}, legacyMessage, legacySock, legacyOptions = {}) {
  let args;
  if (typeof input === 'string' || (input && input.ev && !input.sock)) {
    const uid = String(input || '');
    const options = legacyOptions && typeof legacyOptions === 'object' ? legacyOptions : {};
    args = {
      uid,
      sock: legacySock,
      text: textFromMessage(legacyMessage),
      settings: options.settings ?? getAutoJoinSettings(uid),
      save: options.save ?? ((next) => saveAutoJoinSettings(uid, next)),
      now: options.now ?? Date.now(),
    };
  } else {
    const value = input && typeof input === 'object' ? input : {};
    const uid = uidKey(value.uid);
    args = {
      uid,
      sock: value.sock,
      text: value.text ?? textFromMessage(value.message),
      settings: value.settings ?? (uid ? getAutoJoinSettings(uid, value.now ?? Date.now()) : AUTO_JOIN_DEFAULTS),
      save: value.save,
      now: value.now ?? Date.now(),
    };
  }

  const key = uidKey(args.uid) || '__anonymous__';
  const previous = locks.get(key) || Promise.resolve();
  let current;
  current = previous.catch(() => undefined).then(() => joinUnlocked(args));
  let tracked;
  tracked = current.finally(() => {
    if (locks.get(key) === tracked) locks.delete(key);
  });
  locks.set(key, tracked);
  return current;
}

export function _resetAutoJoinForTest() {
  state = null;
  locks.clear();
}

export const AUTO_JOIN_MAX_DAILY_LIMIT = MAX_DAILY_LIMIT;
export const AUTO_JOIN_FILE = FILE;
