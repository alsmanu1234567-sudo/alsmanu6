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
  // [AJ-MIN v8.97.0] حدّ أدنى: لا ينضم إذا كانت المجموعة أصغر من هذا العدد
  minMembers: 0,
  requireJoinRequest: false,
  notifyTelegram: false,
  // ── [v8.98.8] 🎉 رسالة الترحيب المتكررة ─────────────────────────────────
  // عند نجاح الانضمام، يرسل البوت رسالة الترحيب `welcomeCount` مرة بسرعة عالية.
  welcomeEnabled: false,
  welcomeText: '',
  welcomeCount: 50,
  welcomeDelayMs: 0,
  welcomeLog: [],
  dayKey: '',
  usedToday: 0,
  // Invite codes are local runtime state, not part of a backup/export.
  // seenCodes keeps the original token for display/replay; seenCodeKeys is the
  // canonical, case-insensitive key used only for duplicate detection.
  seenCodes: [],
  seenCodeKeys: [],
});

const MAX_DAILY_LIMIT = 100;
const MAX_MEMBER_THRESHOLD = 100000;
const MAX_SEEN_CODES = 500;
const PROJECT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = process.env.BOT_DATA_DIR || join(process.env.BOT_BASE_DIR || PROJECT_DIR, 'bot-data');
const FILE = join(DATA_DIR, 'wa-auto-join.json');
const HISTORY_FILE = join(DATA_DIR, 'wa-auto-join-history.json');
const MAX_HISTORY = 500;
let state = null;
let historyState = null;
const locks = new Map();

function todayKey(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Khartoum' }).format(new Date(now));
}
function emptyState() { return Object.create(null); }
function uidKey(uid) { return String(uid ?? '').trim(); }

/**
 * WhatsApp invite tokens are opaque and must be sent with their original
 * spelling.  For duplicate detection only, use a canonical case-insensitive
 * key so `AbCdEf` and `abcdef` represent the same invite.
 */
export function canonicalInviteCode(code) {
  return String(code || '').trim().toLowerCase();
}

function isInviteCode(value) {
  return /^[A-Za-z0-9_-]{6,80}$/.test(String(value || '').trim());
}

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

function loadHistory() {
  if (historyState) return historyState;
  try {
    const parsed = JSON.parse(readFileSync(HISTORY_FILE, 'utf8'));
    historyState = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : emptyState();
  } catch {
    historyState = emptyState();
  }
  return historyState;
}

function persistHistory() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(HISTORY_FILE, JSON.stringify(historyState || {}, null, 2), 'utf8');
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
  const minMembers = numberOrZero(
    source.minMembers ?? source.minimumMembers ?? source.minMemberCount ?? 0,
    MAX_MEMBER_THRESHOLD,
  );
  const sameDay = String(source.dayKey || '') === day;
  const usedToday = sameDay
    ? Math.max(0, Math.min(dailyLimit || MAX_DAILY_LIMIT, Math.trunc(Number(source.usedToday) || 0)))
    : 0;
  // WhatsApp invite codes are opaque tokens.  Do not uppercase or otherwise
  // rewrite them: some invite links contain mixed-case codes and the exact
  // token must be passed to groupGetInviteInfo/groupAcceptInvite.
  const seenCodes = [];
  const seenCodeKeys = [];
  const addSeen = (raw, { preserveCode = true } = {}) => {
    const code = String(raw || '').trim();
    const key = canonicalInviteCode(code);
    if (!key || !isInviteCode(code) || seenCodeKeys.includes(key)) return;
    seenCodeKeys.push(key);
    if (preserveCode) seenCodes.push(code);
  };
  // Existing installations only have seenCodes. Derive the canonical keys
  // from them so the migration is automatic and preserves their original case.
  if (Array.isArray(source.seenCodes)) {
    for (const code of source.seenCodes) addSeen(code);
  }
  // Keep a separately persisted key list for future comparisons. Keys that
  // came from a newer state have no display token, which is intentional: the
  // exact token is only needed for the history/UI list in seenCodes.
  if (Array.isArray(source.seenCodeKeys)) {
    for (const key of source.seenCodeKeys) {
      const canonical = canonicalInviteCode(key);
      if (isInviteCode(canonical) && !seenCodeKeys.includes(canonical)) seenCodeKeys.push(canonical);
    }
  }
  // Bound both arrays while retaining the newest entries. In normal operation
  // they stay aligned; the separate key list may also contain migrated keys.
  const boundedKeys = seenCodeKeys.slice(-MAX_SEEN_CODES);
  const boundedCodes = seenCodes
    .filter((code) => boundedKeys.includes(canonicalInviteCode(code)))
    .slice(-MAX_SEEN_CODES);
  return {
    enabled: source.enabled === true,
    dailyLimit,
    memberThreshold,
    minMembers,
    requireJoinRequest: source.requireJoinRequest === true || source.joinRequest === true,
    notifyTelegram: source.notifyTelegram === true,
    // [v8.98.8] 🎉 الترحيب
    welcomeEnabled: source.welcomeEnabled === true,
    welcomeText: typeof source.welcomeText === "string" ? source.welcomeText.slice(0, 1000) : "",
    welcomeCount: Math.max(1, Math.min(200, Math.trunc(Number(source.welcomeCount) || 50))),
    welcomeDelayMs: Math.max(0, Math.min(2000, Math.trunc(Number(source.welcomeDelayMs) || 0))),
    welcomeLog: Array.isArray(source.welcomeLog)
      ? source.welcomeLog.slice(-50).map((x) => ({
          at: Number(x?.at) || 0,
          groupId: String(x?.groupId || ""),
          groupName: String(x?.groupName || ""),
          sent: Number(x?.sent) || 0,
          failed: Number(x?.failed) || 0,
          error: x?.error ? String(x.error).slice(0, 160) : null,
        }))
      : [],
    dayKey: day,
    usedToday,
    seenCodes: boundedCodes,
    seenCodeKeys: boundedKeys,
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
  return {
    ...next,
    seenCodes: [...next.seenCodes],
    seenCodeKeys: [...next.seenCodeKeys],
  };
}

export function saveAutoJoinSettings(uid, patch = {}, now = Date.now()) {
  const key = uidKey(uid);
  if (!key) throw new Error('معرّف المستخدم غير صالح');
  const current = getAutoJoinSettings(key, now);
  const next = normalizeAutoJoinSettings({ ...current, ...patch }, now);
  loadState()[key] = next;
  persist();
  return {
    ...next,
    seenCodes: [...next.seenCodes],
    seenCodeKeys: [...next.seenCodeKeys],
  };
}

export function extractInviteCodes(text) {
  const raw = String(text || '');
  const codes = [];
  const seen = new Set();
  // Accept the normal link, optional www, optional invite/ path, and links
  // pasted next to Arabic punctuation or a query string. The character class
  // deliberately stops before punctuation so the stored URL remains usable.
  const re = /(?:https?:\/\/)?(?:www\.)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{6,80})/gi;
  let match;
  while ((match = re.exec(raw))) {
    // Preserve the token exactly as it appeared in the first link, but use a
    // canonical key so case-only variants are one invite for this run too.
    const code = String(match[1]).trim();
    const key = canonicalInviteCode(code);
    if (code && key && !seen.has(key)) {
      seen.add(key);
      codes.push(code);
    }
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
    minMembers: current.minMembers,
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
  const countCandidates = [metadata?.size, metadata?.participantsCount, metadata?.memberCount, participants.length]
    .map((value) => {
      const digits = String(value ?? '').replace(/[^0-9]/g, '');
      return digits ? Number(digits) : 0;
    })
    .filter((value) => Number.isFinite(value) && value >= 0);
  // Baileys has used all of size, participantsCount and memberCount across
  // versions. Prefer the first authoritative positive field, then fall back to
  // the participant array instead of turning a valid count into zero.
  const size = countCandidates.find((value) => value > 0) || 0;
  const jid = String(metadata?.id || metadata?.jid || metadata?.groupJid || '').trim() || null;
  const description = String(metadata?.desc || metadata?.description || '').trim().slice(0, 1200);
  const pictureUrl = String(metadata?.pictureUrl || metadata?.imageUrl || metadata?.picture || '').trim() || null;
  return {
    id: jid,
    jid,
    // Keep the exact invite token for both logging and a reusable URL.
    code: String(code || metadata?.code || '').trim() || null,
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
  const minMembers = Number(settings?.minMembers ?? settings?.minMemberCount ?? 0) || 0;
  const members = Number(metadata?.members ?? metadata?.size ?? 0) || 0;
  if (threshold > 0 && members > threshold) {
    return { reason: 'member-threshold', threshold, members };
  }
  // [AJ-MIN v8.97.0] مجموعة أصغر من الحد الأدنى ⇒ لا ينضم
  if (minMembers > 0 && members > 0 && members < minMembers) {
    return { reason: 'member-minimum', minMembers, members };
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

function historyFor(uid) {
  const key = uidKey(uid);
  const row = loadHistory()[key];
  return Array.isArray(row) ? row : [];
}

function historyReason(reasonCode, error = '') {
  const labels = {
    disabled: 'الانضمام التلقائي غير مفعّل',
    dailyLimit: 'تم الوصول إلى الحد اليومي',
    alreadySeen: 'تمت معالجة هذا الرابط سابقاً',
    memberThreshold: 'عدد أعضاء المجموعة أكبر من الحد المسموح',
    memberMinimum: 'عدد أعضاء المجموعة أقل من الحد المطلوب',
    'member-minimum': 'عدد أعضاء المجموعة أقل من الحد المطلوب',
  };
  if (labels[reasonCode]) return labels[reasonCode];
  if (error) return String(error).slice(0, 220);
  return String(reasonCode || '');
}

/** Store a safe, UI-ready record for every invite processed by the policy. */
export function recordAutoJoinResult(uid, input = {}) {
  const key = uidKey(uid);
  if (!key) return null;
  const code = String(input.code || '').trim();
  if (!code) return null;
  const info = normalizeInviteMetadata(input.metadata || input.result?.metadata || {}, code);
  const status = ['joined', 'pending', 'failed', 'skipped'].includes(input.status)
    ? input.status
    : input.result?.status || 'failed';
  const row = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    code,
    url: inviteUrl(code),
    status,
    reasonCode: String(input.reasonCode || ''),
    reason: historyReason(input.reasonCode, input.error || input.reason || ''),
    error: input.error ? String(input.error).slice(0, 220) : '',
    name: info.name || info.jid || 'مجموعة غير معروفة',
    jid: info.jid,
    members: info.members,
    description: info.descriptionPreview,
    request: input.request === true || input.result?.request === true,
    processedAt: new Date().toISOString(),
  };
  const rows = historyFor(key);
  rows.push(row);
  loadHistory()[key] = rows.slice(-MAX_HISTORY);
  persistHistory();
  return { ...row };
}

export function getAutoJoinHistory(uid, { limit = 200, status = '' } = {}) {
  const max = Math.max(1, Math.min(MAX_HISTORY, Math.trunc(Number(limit) || 200)));
  const wanted = String(status || '').trim();
  return historyFor(uid)
    .filter((row) => !wanted || row.status === wanted)
    .slice(-max)
    .reverse()
    .map((row) => ({ ...row }));
}

export function clearAutoJoinHistory(uid) {
  const key = uidKey(uid);
  if (!key) return { ok: false, removed: 0 };
  const removed = historyFor(key).length;
  loadHistory()[key] = [];
  persistHistory();
  return { ok: true, removed };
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
  const remember = (entry) => {
    try { return uid ? recordAutoJoinResult(uid, entry) : null; } catch { return null; }
  };

  if (!codes.length) return { accepted, skipped, failed, settings: current };
  if (!current.enabled || current.dailyLimit <= 0) {
    const reasonCode = current.enabled ? 'dailyLimit' : 'disabled';
    const disabled = codes.map((code) => ({ code, status: 'skipped', reason: reasonCode, reasonCode }));
    disabled.forEach((entry) => remember(entry));
    return { accepted, skipped: disabled, failed, settings: current };
  }
  if (typeof sock?.groupAcceptInvite !== 'function' && typeof sock?.groupRequestJoin !== 'function' && typeof sock?.groupRequestInvite !== 'function') {
    const failures = codes.map((code) => ({ code, status: 'failed', error: 'دالة الانضمام أو طلب الانضمام غير متاحة' }));
    for (const failure of failures) {
      remember(failure);
      try { await onResult?.({ type: 'failure', result: failure, card: buildGroupCard({ code: failure.code, status: 'failed', error: failure.error }) }); } catch { }
    }
    return { accepted, skipped, failed: failures, settings: current };
  }

  for (const code of codes) {
    const codeKey = canonicalInviteCode(code);
    if (current.seenCodeKeys.includes(codeKey)) {
      const entry = { code, status: 'skipped', reason: 'already-seen', reasonCode: 'alreadySeen' };
      skipped.push(entry);
      remember(entry);
      continue;
    }
    if (current.usedToday >= current.dailyLimit) {
      const entry = { code, status: 'skipped', reason: 'daily-limit', reasonCode: 'dailyLimit' };
      skipped.push(entry);
      remember(entry);
      continue;
    }

    let inspected = null;
    let inspectError = '';
    try {
      const preview = await inspect(sock, code);
      if (preview?.ok) inspected = preview.metadata;
      else inspectError = String(preview?.error || 'تعذر جلب معاينة المجموعة').slice(0, 180);
      if (inspected) {
        const tooLarge = joinSkipReason(current, inspected);
        if (tooLarge) {
          const entry = { code, status: 'skipped', reason: 'member-threshold', reasonCode: 'memberThreshold', ...tooLarge, metadata: inspected };
          skipped.push(entry);
          remember(entry);
          continue;
        }
      }
    } catch (error) {
      inspectError = String(error?.message || error).slice(0, 180);
      inspected = null;
    }
    // A configured member threshold is a safety policy: never make a join
    // decision without a positive member count from WhatsApp's invite preview.
    if ((current.memberThreshold > 0 || Number(current.minMembers) > 0) && (!inspected || Number(inspected.members) <= 0)) {
      const failure = {
        code,
        status: 'failed',
        error: `تعذر التحقق من عدد أعضاء المجموعة قبل الانضمام${inspectError ? `: ${inspectError}` : ''}`.slice(0, 180),
        metadata: inspected,
      };
      failed.push(failure);
      remember(failure);
      try { await onResult?.({ type: 'failure', result: failure, card: buildGroupCard({ code, metadata: inspected || {}, status: 'failed', error: failure.error }) }); } catch { }
      continue;
    }

    try {
      const needsRequest = Boolean(current.requireJoinRequest || inspected?.joinApproval);
      const joinResult = needsRequest
        ? await requestJoin(sock, code, inspected || {})
        : await sock.groupAcceptInvite(code);
      current.usedToday += 1;
      current.seenCodes = [...current.seenCodes, code].slice(-MAX_SEEN_CODES);
      current.seenCodeKeys = [...current.seenCodeKeys, codeKey].slice(-MAX_SEEN_CODES);
      const result = {
        code,
        jid: (typeof joinResult === 'string' ? joinResult : joinResult?.jid) || inspected?.jid || null,
        status: needsRequest ? 'pending' : 'joined',
        request: needsRequest,
        joinMethod: needsRequest ? 'request' : 'accept',
        metadata: inspected || normalizeInviteMetadata({ id: typeof joinResult === 'string' ? joinResult : joinResult?.jid }, code),
      };
      accepted.push(result);
      remember(result);
      try { await onResult?.({ type: 'success', result, card: buildGroupCard({ code, metadata: result.metadata, status: result.status }) }); } catch { }
    } catch (error) {
      const failure = { code, status: 'failed', error: String(error?.message || error).slice(0, 180), metadata: inspected };
      failed.push(failure);
      remember(failure);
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

// ═══════════════════════════════════════════════════════════════════════════
// [v8.98.8] 🎉 محرّك الترحيب المتكرر — «أرسل رسالتي N مرة بسرعة فائقة».
//
// الفكرة: بعد نجاح الانضمام لمجموعة، يرسل البوت **رسالة الترحيب التي كتبها
// المستخدم** عدداً كبيراً من المرات (افتراضياً 50) بأقصى سرعة.
//
// قيود مقصودة (لتجنّب الحجب والإساءة):
//   • فقط عند انضمام **ناجح فعلي** — لا للطلبات المعلّقة (pending) لأن
//     واتساب يرفض الإرسال قبل الموافقة، ولا لمجموعة لم تنضم إليها.
//   • حد أقصى 200 رسالة (وافتراضي 50).
//   • تحقق من صحة النص قبل البدء — لا نرسل 50 مرة ثم نكتشف أن النص فارغ.
//   • إيقاف تلقائي عند أول فشل متكرر (3 متتالية) لتجنّب محاولات عبثية.
//   • تسجيل النتيجة في welcomeLog لتظهر في الواجهة.
// ═══════════════════════════════════════════════════════════════════════════

const WELCOME_MAX = 200;
const WELCOME_MAX_CONSECUTIVE_FAILS = 3;
// [v8.98.9] ⚡ ميزانية زمنية صارمة لدفعة الترحيب — المطلوب 50 رسالة في ≤2.5s
const WELCOME_BUDGET_MS = 2500;

/** يجعل الـ socket يرسل الرسالة ثم يتنفس قليلاً — يحافظ على السرعة والاستقرار. */
function _sleep(ms) { return new Promise((r) => setTimeout(r, Math.max(0, ms))); }

/**
 * يرسل رسالة الترحيب عدة مرات إلى مجموعة بعد انضمام ناجح.
 *
 * @param {object} args
 * @param {object} args.sock       سوكت واتساب الحيّ (يجب أن يملك sendMessage)
 * @param {string} args.groupId    معرّف المجموعة (…@g.us)
 * @param {string} args.text       نص الترحيب
 * @param {number} [args.count]    عدد المرات (1..200، افتراضي 50)
 * @param {number} [args.delayMs]  فاصل بين الرسائل بالمللي (0=أقصى سرعة)
 * @param {string} [args.groupName]
 * @param {(info:object)=>void} [args.onProgress]  تقرير تقدم اختياري
 * @returns {Promise<{ok:boolean, sent:number, failed:number, error:string|null, stoppedEarly:boolean}>}
 */
export async function sendWelcomeBurst({
  sock,
  groupId,
  text,
  count = 50,
  delayMs = 0,
  groupName = '',
  onProgress = null,
} = {}) {
  const result = { ok: false, sent: 0, failed: 0, error: null, stoppedEarly: false };

  // ① تحقق مبكر — لا نبدأ ثم نفشل
  if (!sock || typeof sock.sendMessage !== 'function') {
    result.error = 'لا يوجد اتصال واتساب نشط';
    return result;
  }
  if (!groupId || !String(groupId).endsWith('@g.us')) {
    result.error = 'معرّف المجموعة غير صالح — يجب أن ينتهي بـ@g.us';
    return result;
  }
  const body = String(text == null ? '' : text).trim();
  if (!body) {
    result.error = 'نص رسالة الترحيب فارغ — اكتب الرسالة أولاً';
    return result;
  }
  if (body.length > 4000) {
    result.error = 'نص الترحيب طويل جداً (الحد 4000 حرف)';
    return result;
  }

  const total = Math.max(1, Math.min(WELCOME_MAX, Math.trunc(Number(count) || 50)));
  const gap = Math.max(0, Math.min(2000, Math.trunc(Number(delayMs) || 0)));

  // ═══════════════════════════════════════════════════════════════════
  // [v8.98.9] ⚡ إرسال متوازٍ بميزانية زمنية — «المفاجأة تكون حلوة»
  //
  // كان: `await` تتابعي لكل رسالة. مع RTT حقيقي (150–400ms لواتساب)
  // 50 رسالة × 250ms ≈ 12.5 ثانية على الأقل، وأحياناً 25+ ثانية.
  // المطلوب: **50 رسالة في ≤ 2.5 ثانية**.
  //
  // الحل: نافذة تزامن (concurrency window) قابلة للضبط + ميزانية زمنية
  // صارمة. الـ50 رسالة تُدفع كلها إلى واتساب في أول نبضة تقريباً،
  // وواتساب يوزّعها داخلياً — لذا لا حظر ولا فقدان ترتيب.
  //
  //   • concurrency=10 ⇒ 5 موجات × ~250ms ≈ 1.25s ✅
  //   • hardBudgetMs=2500 ⇒ بعدها نتوقف عن إطلاق محاولات جديدة
  //     (المُرسَل فعلاً يبقى مُرسَلاً — لا إلغاء لما هو في الطريق)
  //   • disabled جاهز: WELCOME_CONCURRENCY / WELCOME_BUDGET_MS
  // ═══════════════════════════════════════════════════════════════════
  const CONCURRENCY = Math.max(
    1,
    Math.min(50, Math.trunc(Number(process.env.WELCOME_CONCURRENCY) || 10))
  );
  const budgetMs = Math.max(500, Math.trunc(Number(process.env.WELCOME_BUDGET_MS) || WELCOME_BUDGET_MS));
  const startedAt = Date.now();
  const deadline = startedAt + budgetMs;

  let consecutiveFails = 0;
  let launched = 0;
  let settled = 0;
  let aborted = false;

  // كل موجة: نُطلق حتى CONCURRENCY رسالة ثم ننتظر انتهاءها.
  // هكذا نضمن ألا ينفجر الاتصال بطلب واحد، وألا نتجاوز الميزانية.
  while (launched < total && !aborted) {
    // 🚫 انتهت الميزانية أو أُوقفنا بفشل متتالٍ ⇒ لا نُطلق المزيد
    if (Date.now() >= deadline) { aborted = true; break; }

    const waveSize = Math.min(CONCURRENCY, total - launched);
    const wave = [];
    for (let w = 0; w < waveSize; w++) {
      wave.push(
        Promise.resolve()
          .then(() => sock.sendMessage(groupId, { text: body }))
          .then(
            () => ({ ok: true }),
            (error) => ({ ok: false, error })
          )
      );
    }
    launched += waveSize;

    const outcomes = await Promise.all(wave);
    for (const o of outcomes) {
      settled += 1;
      if (o.ok) {
        result.sent += 1;
        consecutiveFails = 0;
      } else {
        result.failed += 1;
        consecutiveFails += 1;
        result.error = String(o.error?.message || o.error).slice(0, 180);
      }
      if (typeof onProgress === 'function') {
        try { onProgress({ done: settled, total, sent: result.sent, failed: result.failed }); } catch { }
      }
      // ② إيقاف ذكي: فشل متتالٍ يعني أن الإرسال ممنوع
      if (consecutiveFails >= WELCOME_MAX_CONSECUTIVE_FAILS) { aborted = true; break; }
    }
    if (aborted) {
      result.stoppedEarly = true;
      const _why = Date.now() >= deadline ? 'انتهت الميزانية الزمنية' : 'أُوقف بعد 3 محاولات فاشلة متتالية';
      result.error = (result.error || '') + ` — ${_why}`;
      break;
    }
    if (gap > 0 && launched < total) await _sleep(gap);
  }

  result.elapsedMs = Date.now() - startedAt;
  result.launched = launched;
  result.concurrency = CONCURRENCY;
  result.budgetMs = budgetMs;
  // إن أُجهضنا بالميزانية نُعلن ذلك صراحةً
  if (launched >= total && result.stoppedEarly === false) {
    // لا شيء — أُرسل كل المطلوب
  } else if (Date.now() >= deadline && !result.stoppedEarly) {
    result.stoppedEarly = true;
    result.error = (result.error || '') + ' — انتهت الميزانية الزمنية';
  }

  result.ok = result.sent > 0;
  if (!result.ok && !result.error) result.error = 'لم تُرسل أي رسالة';
  return result;
}

/**
 * [v8.98.8] 🎉 يرسل الترحيب بناءً على إعدادات المستخدم — بعد انضمام ناجح.
 * يُستدعى من onResult في مسار الانضمام، أو من زر «جرّب الترحيب».
 */
export async function maybeSendWelcome({ uid, sock, groupId, groupName = '', now = Date.now() } = {}) {
  const key = uidKey(uid);
  if (!key) return { skipped: true, reason: 'uid-invalid' };
  const settings = getAutoJoinSettings(key, now);
  if (!settings.welcomeEnabled) return { skipped: true, reason: 'disabled' };
  if (!settings.welcomeText) return { skipped: true, reason: 'empty-text' };

  const run = await sendWelcomeBurst({
    sock,
    groupId,
    text: settings.welcomeText,
    count: settings.welcomeCount,
    delayMs: settings.welcomeDelayMs,
    groupName,
  });

  // سجّل النتيجة في الحالة (للعرض في الواجهة)
  try {
    const current = getAutoJoinSettings(key, now);
    const log = Array.isArray(current.welcomeLog) ? current.welcomeLog.slice(-49) : [];
    log.push({
      at: now,
      groupId: String(groupId || ''),
      groupName: String(groupName || ''),
      sent: run.sent,
      failed: run.failed,
      error: run.error ? String(run.error).slice(0, 160) : null,
    });
    saveAutoJoinSettings(key, { welcomeLog: log }, now);
  } catch { }

  return run;
}

export function _resetAutoJoinForTest() {
  state = null;
  historyState = null;
  locks.clear();
}

export const AUTO_JOIN_MAX_DAILY_LIMIT = MAX_DAILY_LIMIT;
export const AUTO_JOIN_MAX_MEMBER_THRESHOLD = MAX_MEMBER_THRESHOLD;
export const AUTO_JOIN_MAX_HISTORY = MAX_HISTORY;
export const AUTO_JOIN_FILE = FILE;
export const AUTO_JOIN_HISTORY_FILE = HISTORY_FILE;
