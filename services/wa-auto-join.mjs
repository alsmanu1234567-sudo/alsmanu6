// Automatic WhatsApp group joining: explicit opt-in plus a persistent per-user daily cap.
// This module owns policy/state only.  Transport side effects are injected by the
// caller so the same decisions can be tested without a live WhatsApp socket.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const AUTO_JOIN_DEFAULTS = Object.freeze({
  enabled: false,
  dailyLimit: 0,
  memberThreshold: 0,
  requireJoinRequest: false,
  notifyTelegram: false,
  dayKey: '',
  usedToday: 0,
  // Invite codes are local runtime state, not part of a backup/export.
  seenCodes: [],
});

const MAX_DAILY_LIMIT = 100;
const MAX_MEMBER_THRESHOLD = 100000;
const MAX_SEEN_CODES = 500;
const PROJECT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = process.env.BOT_DATA_DIR || join(process.env.BOT_BASE_DIR || PROJECT_DIR, 'bot-data');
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

function numberOrZero(value, max) {
  const n = Math.trunc(Number(value) || 0);
  return Math.max(0, Math.min(max, n));
}

export function normalizeAutoJoinSettings(raw = {}, now = Date.now()) {
  const day = todayKey(now);
  const source = raw && typeof raw === 'object' ? raw : {};
  const dailyLimit = numberOrZero(source.dailyLimit ?? source.limit ?? 0, MAX_DAILY_LIMIT);
  const memberThreshold = numberOrZero(
    source.memberThreshold ?? source.maxMembers ?? source.threshold ?? 0,
    MAX_MEMBER_THRESHOLD,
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
    memberThreshold,
    requireJoinRequest: source.requireJoinRequest === true || source.joinRequest === true,
    notifyTelegram: source.notifyTelegram === true,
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

export function inviteUrl(code) {
  const safe = String(code || '').trim();
  return safe ? `https://chat.whatsapp.com/${safe}` : '';
}

export function autoJoinDecision(settings, now = Date.now()) {
  const current = normalizeAutoJoinSettings(settings, now);
  return {
    enabled: current.enabled,
    limit: current.dailyLimit,
    used: current.usedToday,
    remaining: Math.max(0, current.dailyLimit - current.usedToday),
    memberThreshold: current.memberThreshold,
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

function metadataName(meta) {
  return String(meta?.subject || meta?.name || meta?.title || meta?.id || meta?.jid || '').trim();
}

/** Convert Baileys invite metadata into a stable, UI/notification-safe shape. */
export function normalizeInviteMetadata(metadata = {}, code = '') {
  const participants = Array.isArray(metadata?.participants) ? metadata.participants : [];
  const size = Number(metadata?.size ?? metadata?.participantsCount ?? metadata?.memberCount ?? participants.length) || 0;
  const jid = String(metadata?.id || metadata?.jid || metadata?.groupJid || '').trim() || null;
  const description = String(metadata?.desc || metadata?.description || '').trim().slice(0, 1200);
  const pictureUrl = String(metadata?.pictureUrl || metadata?.imageUrl || metadata?.picture || '').trim() || null;
  return {
    id: jid,
    jid,
    code: String(code || metadata?.code || '').toUpperCase() || null,
    subject: metadataName(metadata),
    name: metadataName(metadata),
    description,
    descriptionFull: description,
    descriptionPreview: description.length > 280 ? `${description.slice(0, 280).trimEnd()}…` : description,
    descriptionCollapsed: description.length > 280,
    pictureUrl,
    imageUrl: pictureUrl,
    size,
    members: size,
    creation: Number(metadata?.creation || 0) || null,
    owner: metadata?.owner || null,
    joinApproval: Boolean(metadata?.joinApprovalMode || metadata?.membershipApprovalMode || metadata?.joinApproval),
    raw: metadata,
  };
}

/** Best-effort invite inspection. A failed inspection is represented explicitly. */
export async function inspectInvite(sock, code) {
  if (typeof sock?.groupGetInviteInfo !== 'function') return { ok: false, error: 'groupGetInviteInfo غير متاح' };
  try {
    const raw = await sock.groupGetInviteInfo(code);
    const metadata = normalizeInviteMetadata(raw, code);
    let pictureUrl = null;
    if (metadata.jid && typeof sock.profilePictureUrl === 'function') {
      try { pictureUrl = await sock.profilePictureUrl(metadata.jid, 'image'); } catch { }
    }
    return { ok: true, metadata: { ...metadata, pictureUrl } };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 180) };
  }
}

export function joinSkipReason(settings, metadata) {
  const threshold = Number(settings?.memberThreshold) || 0;
  const members = Number(metadata?.members ?? metadata?.size ?? 0) || 0;
  if (threshold > 0 && members > threshold) {
    return { reason: 'member-threshold', threshold, members };
  }
  return null;
}

/**
 * Submit a membership request when the transport exposes an explicit helper.
 * Baileys versions that do not expose it use groupAcceptInvite: accepting an
 * invite to an approval-enabled group is the WhatsApp protocol operation that
 * creates the pending request, and the result is still reported as pending.
 */
export async function requestJoin(sock, code, metadata = {}) {
  if (typeof sock?.groupRequestJoin === 'function') return sock.groupRequestJoin(code, metadata);
  if (typeof sock?.groupRequestInvite === 'function') return sock.groupRequestInvite(code, metadata);
  if (typeof sock?.groupAcceptInvite === 'function') return sock.groupAcceptInvite(code);
  throw new Error('لا توجد دالة لطلب الانضمام إلى المجموعة');
}

/** Text/card used by a Telegram adapter or a web UI. No sending occurs here. */
export function buildGroupCard({ code, metadata = {}, status = 'joined', error = '' } = {}) {
  const info = normalizeInviteMetadata(metadata, code);
  const title = info.name || info.jid || 'مجموعة واتساب';
  const statusText = status === 'pending'
    ? '⏳ طلب الانضمام معلّق بانتظار موافقة المشرف'
    : status === 'failed'
      ? '❌ فشل الانضمام إلى مجموعة واتساب'
      : status === 'skipped'
        ? '⏭️ تم تخطي مجموعة واتساب'
        : '✅ تم الانضمام إلى مجموعة واتساب';
  const lines = [
    statusText,
    `👥 ${title}`,
    info.jid ? `🆔 ${info.jid}` : '',
    info.members ? `📊 الأعضاء: ${info.members}` : '',
    info.descriptionPreview ? `📝 ${info.descriptionPreview}` : '',
    info.descriptionCollapsed ? '↕️ الوصف طويل؛ استخدم زر الوصف الكامل لنسخه أو عرضه.' : '',
    error ? `⚠️ ${error}` : '',
    info.code ? `🔗 ${inviteUrl(info.code)}` : '',
  ].filter(Boolean);
  const buttons = [];
  if (info.code) {
    buttons.push({ text: '🔗 فتح الرابط', url: inviteUrl(info.code) });
    buttons.push({ text: '📋 نسخ رابط الدعوة', copy: inviteUrl(info.code) });
  }
  if (info.descriptionFull) {
    buttons.push({
      text: info.descriptionCollapsed ? '📝 نسخ الوصف الكامل' : '📝 نسخ الوصف',
      copy: info.descriptionFull,
    });
  }
  return {
    text: lines.join('\n'),
    caption: lines.join('\n'),
    group: info,
    photoUrl: info.pictureUrl,
    imageUrl: info.pictureUrl,
    descriptionFull: info.descriptionFull,
    buttons,
  };
}

async function joinUnlocked({ uid, sock, text, settings, save, now, inspect = inspectInvite, onResult }) {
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
  if (typeof sock?.groupAcceptInvite !== 'function' && typeof sock?.groupRequestJoin !== 'function' && typeof sock?.groupRequestInvite !== 'function') {
    const failures = codes.map((code) => ({ code, status: 'failed', error: 'دالة الانضمام أو طلب الانضمام غير متاحة' }));
    for (const failure of failures) {
      try { await onResult?.({ type: 'failure', result: failure, card: buildGroupCard({ code: failure.code, status: 'failed', error: failure.error }) }); } catch { }
    }
    return { accepted, skipped, failed: failures, settings: current };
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

    let inspected = null;
    try {
      const preview = await inspect(sock, code);
      if (preview?.ok) inspected = preview.metadata;
      if (inspected) {
        const tooLarge = joinSkipReason(current, inspected);
        if (tooLarge) {
          skipped.push({ code, ...tooLarge, metadata: inspected });
          continue;
        }
      }
    } catch (error) {
      // A stale/unsupported preview must not make a valid invite impossible to
      // join. The eventual accept call is the authoritative operation.
      inspected = null;
    }

    try {
      const needsRequest = Boolean(current.requireJoinRequest || inspected?.joinApproval);
      const joinResult = needsRequest
        ? await requestJoin(sock, code, inspected || {})
        : await sock.groupAcceptInvite(code);
      current.usedToday += 1;
      current.seenCodes = [...current.seenCodes, code].slice(-MAX_SEEN_CODES);
      const result = {
        code,
        jid: (typeof joinResult === 'string' ? joinResult : joinResult?.jid) || inspected?.jid || null,
        status: needsRequest ? 'pending' : 'joined',
        request: needsRequest,
        joinMethod: needsRequest ? 'request' : 'accept',
        metadata: inspected || normalizeInviteMetadata({ id: typeof joinResult === 'string' ? joinResult : joinResult?.jid }, code),
      };
      accepted.push(result);
      try { await onResult?.({ type: 'success', result, card: buildGroupCard({ code, metadata: result.metadata, status: result.status }) }); } catch { }
    } catch (error) {
      const failure = { code, status: 'failed', error: String(error?.message || error).slice(0, 180), metadata: inspected };
      failed.push(failure);
      try { await onResult?.({ type: 'failure', result: failure, card: buildGroupCard({ code, metadata: inspected || {}, status: 'failed', error: failure.error }) }); } catch { }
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
      inspect: options.inspect,
      onResult: options.onResult,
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
      inspect: value.inspect,
      onResult: value.onResult,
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
export const AUTO_JOIN_MAX_MEMBER_THRESHOLD = MAX_MEMBER_THRESHOLD;
export const AUTO_JOIN_FILE = FILE;
