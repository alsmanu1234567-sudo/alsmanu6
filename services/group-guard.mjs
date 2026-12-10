// [GROUP-GUARD] حماية المجموعات: تحذيرات تصاعدية بكروت، مضاد الروابط والكلمات والملصقات،
// أوامر المجموعة بالنقطة، كروت الانضمام والمغادرة، وقوائم الأكواد.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sendInteractive, listButton, extractInteractiveResponseId } from "./interactive.js";
import { effectiveGuardWords, normalizePresetKeys } from "./wordlist-presets.mjs";
import { removeParticipant, kickErrorText } from "../dist/lib/wa-kick.mjs";
import * as deputy from "../dist/lib/deputy-admins.mjs";

// [ROBUST-PATHS] لا نعتمد على process.cwd() وحده: تشغيل البوت قد يكون من مجلد مختلف عن مجلد الكود
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.dirname(MODULE_DIR);
const DATA_ROOT = (() => {
  // [SMART-PATHS] أولوية للمخزن الخارجي حتى لا تُفقد سجلات الحماية عند إعادة النشر
  const externalBase = process.env.BOT_EXTERNAL_DEPS_DIR?.trim();
  const candidates = [
    externalBase ? path.join(externalBase, "bot-data") : "",
    path.join(process.cwd(), "bot-data"),
    path.join(REPO_ROOT, "bot-data"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate; } catch { }
  }
  return candidates[0] || path.join(process.cwd(), "bot-data");
})();
const DATA_DIR = path.join(DATA_ROOT, "group-guard");
const CARD_UPLOADS = path.join(DATA_ROOT, "cards");
const CARD_DIRS = [path.join(REPO_ROOT, "public", "cards"), path.join(process.cwd(), "public", "cards")];

/** يبحث عن ملف الكرت في مجلد الكود أو مجلد التشغيل */
function resolveCardFile(file, fallbackName) {
  const candidates = [];
  if (file) candidates.push(file);
  const base = fallbackName || (file ? path.basename(file) : "");
  if (base) for (const dir of CARD_DIRS) candidates.push(path.join(dir, base));
  for (const candidate of candidates) {
    try { if (candidate && fs.existsSync(candidate)) return candidate; } catch { }
  }
  return candidates[0] || "";
}

export const CARD_KINDS = ["warn1", "warn2", "warn3", "join", "welcome", "leave"];
const DEFAULT_CARDS = {
  warn1: resolveCardFile(null, "warn-1.png"),
  warn2: resolveCardFile(null, "warn-2.png"),
  warn3: resolveCardFile(null, "warn-3.png"),
  join: resolveCardFile(null, "join.png"),
  welcome: resolveCardFile(null, "welcome.png"),
  leave: resolveCardFile(null, "leave.png"),
};

const DEFAULTS = {
  // [OFF-BY-DEFAULT] الحماية لا تعمل في أي مجموعة إلا إذا فعّلها المالك بنفسه
  enabled: false,
  linkGuard: true,
  wordGuard: false,
  words: [],
  wordPresets: [],
  stickerGuard: false,
  imageGuard: false,
  // [CARD-IMAGES v8.28.0] تنبيهات التحذير/الطرد بصورة أو نص فقط
  cardImages: true,
  // [CARD-OFF v8.32.0] إيقاف بطاقة نوع معيّن فقط (الحماية تستمر)
  cardsOff: {},
  // [DELETE v8.32.0] أقصى عدد رسائل في أمر .حزف
  // [DELETE-FIX v8.97.0] رُفع إلى 300 لأن الرسائل كانت تُحذف ناقصة
  deleteMax: 300,
  audioGuard: false,
  // [BUTTON-GUARD v8.20.0] منع الأزرار وأزرار القوائم (رسائل تفاعلية/قوائم) — مطفأ افتراضياً
  buttonGuard: false,
  // [REACTION-GUARD v8.21.0] منع تفاعل بإيموجي محدد + مهلة إزالة قبل الطرد
  reactionGuard: false,
  reactionEmojis: ["\uD83D\uDD95"], // 🖕
  reactionKickSec: 30,
  stickerWarnEvery: 5,
  maxWarnings: 3,
  kickDelaySec: 30,
  kickOnLimit: true,
  // [LEVEL-7] الدرع المتقدم — كل شيء مطفأ افتراضياً
  floodGuard: false,
  floodCount: 6,
  floodWindowSec: 12,
  repeatGuard: false,
  autoReKick: false,
  whitelist: [],
  quiet: { enabled: false, from: "00:00", to: "07:00" },
  // [LEVEL-5] الحماية الذكية: دومينات + تقرير يومي
  blockedDomains: [],
  allowedDomains: [],
  dailyReport: false,
  dailyReportHour: 21,
  cards: { ...DEFAULT_CARDS },
  welcome: { enabled: false, text: "أهلاً وسهلاً @nem 👋\nنوّرت المجموعة، اقرأ القوانين وشارك باحترام.", card: true },
  goodbye: { enabled: false, text: "إلى اللقاء @nem 👋", card: true },
};

const store = new Map();
const timers = new Map();
const pendingKicks = new Map();

/** [KICK-PENDING] هل عليه عدّاد طرد جارٍ الآن؟ (يقبل كل صيغ معرّف العضو) */
export function hasPendingKick(groupJid, ...jids) {
  const group = String(groupJid || "");
  return jids.some((jid) => {
    const value = String(jid || "");
    if (!value) return false;
    return pendingKicks.has(`${group}:${value}`) || pendingKicks.has(`${group}:${jidOf(value)}`);
  });
}

function clearPendingKick(groupJid, ...jids) {
  const group = String(groupJid || "");
  for (const jid of jids) {
    const value = String(jid || "");
    if (!value) continue;
    for (const key of [`${group}:${value}`, `${group}:${jidOf(value)}`]) {
      const timer = pendingKicks.get(key);
      if (timer) { try { clearTimeout(timer); } catch { } pendingKicks.delete(key); }
    }
  }
}

/** [KICK-PENDING] طرد فوري: يلغي العدّاد ويطرد في نفس اللحظة ويسجّل السبب */
async function kickImmediately({ userId, sock, groupJid, memberJid, name, reasonText, count, notifyText }) {
  clearPendingKick(groupJid, memberJid);
  try {
    await sock.groupParticipantsUpdate(groupJid, [memberJid], "remove");
    recordKicked(userId, groupJid, { jid: memberJid, reason: reasonText, count: Number(count) || 0, name: name || "" });
    noteGuardEvent(userId, groupJid, "kicked", { jid: memberJid, name, reason: reasonText });
    if (notifyText) await sock.sendMessage(groupJid, { text: notifyText }).catch(() => { });
    return true;
  } catch (error) {
    await sock.sendMessage(groupJid, { text: `تعذر الطرد الفوري: ${String(error?.message || error).slice(0, 120)}` }).catch(() => { });
    return false;
  }
}

/** [WARN-DETAIL] تنظيف مقتطف المخالفة قبل تخزينه — نص فقط وبحد أقصى 160 حرفاً */
function cleanDetail(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.slice(0, 160);
}

// ═══════════════════════════════════════════════════════════════════════
// [LEVEL-7] الدرع المتقدم: قائمة بيضاء، ساعات هدوء، منع الإغراق والتكرار،
// إحصاءات يومية، سجل تدقيق، ومنع العودة بعد الطرد. كلها مطفأة افتراضياً.
// ═══════════════════════════════════════════════════════════════════════
const floodWindows = new Map();
const lastSeenText = new Map();

function digitsOf(jid) {
  return String(jid || "").split("@")[0].split(":")[0].replace(/[^0-9]/g, "");
}

function normalizeJidList(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const raw = String(item || "").trim();
    if (!raw) continue;
    const jid = raw.includes("@") ? raw : (/^[0-9]{6,20}$/.test(raw) ? `${raw}@s.whatsapp.net` : "");
    if (!jid) continue;
    const key = digitsOf(jid) || jid;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(jid);
  }
  return out.slice(0, 200);
}

export function normalizeDomain(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .split("?")[0]
    .split("#")[0]
    .replace(/[^a-z0-9.\-_]/g, "")
    .replace(/^\.+|\.+$/g, "");
}

export function normalizeDomainList(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : String(list || "").split(/[\s,]+/)) {
    const domain = normalizeDomain(item);
    if (!domain || domain.length < 3 || !domain.includes(".")) continue;
    if (seen.has(domain)) continue;
    seen.add(domain);
    out.push(domain);
  }
  return out.slice(0, 200);
}

/** يستخرج الدومينات من نص رسالة */
export function extractDomains(text) {
  const matches = String(text || "").match(/(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?/gi) || [];
  const out = [];
  for (const item of matches) {
    const domain = normalizeDomain(item);
    if (domain && domain.includes(".") && !out.includes(domain)) out.push(domain);
  }
  return out;
}

/** يطابق دومين مع قائمة (يدعم الدومين الفرعي: ads.example.com يطابق example.com) */
export function domainMatches(domain, list) {
  const target = normalizeDomain(domain);
  if (!target) return false;
  return (list || []).some((entry) => {
    const base = normalizeDomain(entry);
    return base && (target === base || target.endsWith(`.${base}`));
  });
}

/** [LEVEL-5] القرار: هل الرابط مخالف حسب قوائم الدومينات؟ */
export function classifyLinkDomains(domains, cfg) {
  const list = Array.isArray(domains) ? domains.filter(Boolean) : [];
  const blocked = Array.isArray(cfg?.blockedDomains) ? cfg.blockedDomains : [];
  const allowed = Array.isArray(cfg?.allowedDomains) ? cfg.allowedDomains : [];
  if (!list.length) return { violation: false, reason: "", domain: "" };
  const hitBlocked = list.find((domain) => domainMatches(domain, blocked));
  if (hitBlocked) return { violation: true, reason: "blockedDomain", domain: hitBlocked };
  if (allowed.length) {
    const ok = list.some((domain) => domainMatches(domain, allowed));
    if (!ok) return { violation: true, reason: "notAllowedDomain", domain: list[0] };
  }
  return { violation: false, reason: "", domain: "" };
}

function samePerson(a, b) {
  const da = digitsOf(a);
  const db = digitsOf(b);
  if (!da || !db) return false;
  if (da === db) return true;
  const short = Math.min(da.length, db.length, 9);
  return short >= 8 && da.slice(-short) === db.slice(-short);
}

export function isWhitelisted(cfg, ...jids) {
  const list = Array.isArray(cfg?.whitelist) ? cfg.whitelist : [];
  if (!list.length) return false;
  return list.some((entry) => jids.some((jid) => samePerson(entry, jid)));
}

/** ساعات الهدف: تعمل لو كان الوقت الحالي داخل النطاق (يدعم عبور منتصف الليل) */
export function isQuietNow(quiet) {
  if (!quiet?.enabled) return false;
  const [fh, fm] = String(quiet.from || "00:00").split(":").map(Number);
  const [th, tm] = String(quiet.to || "07:00").split(":").map(Number);
  const now = new Date();
  const minutes = now.getHours() * 60 + now.getMinutes();
  const from = (fh || 0) * 60 + (fm || 0);
  const to = (th || 0) * 60 + (tm || 0);
  if (from === to) return false;
  return from < to ? (minutes >= from && minutes < to) : (minutes >= from || minutes < to);
}

function dayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function ensureStats(state, groupJid) {
  const key = dayKey();
  const current = state.stats[groupJid];
  if (!current || current.day !== key) {
    state.stats[groupJid] = { day: key, deleted: 0, warned: 0, kicked: 0, joins: 0, leaves: 0, lastEventAt: 0, lastAction: "", byReason: {} };
  }
  return state.stats[groupJid];
}

/** [LEVEL-7] عدّاد يومي + سجل تدقيق لكل إجراء حماية */
export function noteGuardEvent(userId, groupJid, kind, info = {}) {
  const state = getState(userId);
  const stats = ensureStats(state, groupJid);
  const bucket = kind === "kicked" ? "kicked" : kind === "warned" ? "warned" : kind === "deleted" ? "deleted" : null;
  if (bucket) stats[bucket] = (Number(stats[bucket]) || 0) + 1;
  const reason = String(info.reason || "").slice(0, 60);
  if (reason) stats.byReason[reason] = (Number(stats.byReason[reason]) || 0) + 1;
  const audit = Array.isArray(state.audit[groupJid]) ? state.audit[groupJid] : (state.audit[groupJid] = []);
  audit.unshift({
    at: Date.now(),
    kind: String(kind || ""),
    jid: String(info.jid || ""),
    name: String(info.name || "").slice(0, 60),
    reason,
    text: cleanDetail(info.text),
  });
  state.audit[groupJid] = audit.slice(0, 200);
  persist(userId);
  return stats;
}

export function getGuardStats(userId, groupJid) {
  const state = getState(userId);
  const stats = ensureStats(state, groupJid);
  return { ...stats, byReason: { ...stats.byReason } };
}

export function listAudit(userId, groupJid, limit = 40) {
  const state = getState(userId);
  const rows = Array.isArray(state.audit?.[groupJid]) ? state.audit[groupJid] : [];
  return rows.slice(0, Math.max(1, Math.min(100, Number(limit) || 40)));
}

export function isInKickedLog(userId, groupJid, jid) {
  const rows = listKicked(userId, groupJid);
  return rows.some((row) => samePerson(row.jid, jid));
}

/** [LEVEL-7] نافذة الإغراق: كم رسالة أرسلها العضو خلال المدة؟ */
export function trackFlood(groupJid, memberJid, windowSec) {
  const key = `${groupJid}:${digitsOf(memberJid) || memberJid}`;
  const windowMs = Math.max(3, Number(windowSec) || 12) * 1000;
  const now = Date.now();
  const hits = (floodWindows.get(key) || []).filter((at) => now - at < windowMs);
  hits.push(now);
  floodWindows.set(key, hits.slice(-50));
  return hits.length;
}

export function clearFlood(groupJid, memberJid) {
  floodWindows.delete(`${groupJid}:${digitsOf(memberJid) || memberJid}`);
}

/** [LEVEL-7] تكرار نفس النص: نفس الرسالة مرتين خلال 5 دقائق */
export function trackRepeat(groupJid, memberJid, text) {
  const key = `${groupJid}:${digitsOf(memberJid) || memberJid}`;
  const value = String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (value.length < 6) return false;
  const previous = lastSeenText.get(key);
  lastSeenText.set(key, { text: value, at: Date.now() });
  return Boolean(previous && previous.text === value && Date.now() - previous.at < 5 * 60 * 1000);
}

function emptyState(userId) {
  return { userId: String(userId), groups: {}, warnings: {}, stickers: {}, kicked: {}, stats: {}, audit: {}, updatedAt: Date.now() };
}

function fileFor(userId) {
  return path.join(DATA_DIR, `${String(userId).replace(/[^\w.-]/g, "")}.json`);
}

// ═══ [SETTINGS-BACKUP] تصدير/استيراد إعدادات الحماية فقط (بدون أرقام أعضاء أو مخالفات) ═══
// نصدّر إعدادات المجموعات فقط: الأعلام والنصوص والقوائم — لا التحذيرات ولا قوائم الطرد
// ولا سجلات الأعضاء (تلك معلومات شخصية لا تُرفع).
const BACKUP_CONFIG_KEYS = [
  "enabled", "linkGuard", "wordGuard", "stickerGuard", "imageGuard", "cardImages", "cardsOff", "deleteMax", "audioGuard", "buttonGuard", "reactionGuard", "reactionEmojis", "reactionKickSec",
  "kickOnLimit", "floodGuard", "repeatGuard", "autoReKick", "dailyReport",
  "maxWarnings", "stickerWarnEvery", "kickDelaySec", "floodCount", "floodWindowSec",
  "dailyReportHour", "words", "blockedDomains", "allowedDomains",
  "welcome", "goodbye", "quiet", "cards",
];

export function exportGuardSettings(userId) {
  // [DEPUTY v8.32.0] تُصدَّر إعدادات النواب أيضاً (حد الطرد/الصلاحيات) بلا أرقام هواتف إضافية
  const state = getState(userId);
  const groups = {};
  for (const [groupJid, cfg] of Object.entries(state.groups || {})) {
    if (!cfg || typeof cfg !== "object") continue;
    const picked = {};
    for (const key of BACKUP_CONFIG_KEYS) {
      if (cfg[key] === undefined) continue;
      if (key === "whitelist") continue; // أرقام أعضاء = بيانات شخصية
      picked[key] = cfg[key];
    }
    try {
      const dup = deputy.getGroupSettings(userId, groupJid);
      if (dup) picked.deputySettings = { quotaEnabled: Boolean(dup.quotaEnabled), kickLimit: Number(dup.kickLimit), quotaHours: Number(dup.quotaHours) };
    } catch { }
    if (Object.keys(picked).length) groups[String(groupJid)] = picked;
  }
  return groups;
}

export function importGuardSettings(userId, groups, { replace = false } = {}) {
  if (!groups || typeof groups !== "object") throw Error("إعدادات المجموعات غير صالحة");
  const state = getState(userId);
  const allowed = new Set(Object.keys(state.groups || {}));
  let applied = 0;
  const skipped = [];
  for (const [groupJid, cfg] of Object.entries(groups)) {
    if (!/^[\w.:-]+@g\.us$/.test(String(groupJid))) { skipped.push(String(groupJid)); continue; }
    if (!replace && allowed.size && !allowed.has(String(groupJid))) {
      // مجموعة غير معروفة عند هذا المستخدم: نضيفها كإعدادات جاهزة (قد تكون مجموعة قديمة)
    }
    const patch = {};
    for (const key of BACKUP_CONFIG_KEYS) {
      if (key === "whitelist") continue;
      if (cfg[key] !== undefined) patch[key] = cfg[key];
    }
    if (Object.keys(patch).length) { updateGroupConfig(userId, String(groupJid), patch); applied++; }
    if (cfg.deputySettings) { try { deputy.setGroupSettings(userId, String(groupJid), cfg.deputySettings); } catch { } }
  }
  persist(userId);
  return { applied, skipped };
}

export function listGuardUserIds() {
  try {
    return fs.readdirSync(DATA_DIR)
      .filter((name) => name.endsWith(".json") && !name.endsWith(".tmp"))
      .map((name) => name.slice(0, -5));
  } catch {
    return [];
  }
}

export function getState(userId) {
  const key = String(userId);
  if (store.has(key)) return store.get(key);
  let state = emptyState(key);
  try {
    const raw = fs.readFileSync(fileFor(key), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") state = { ...state, ...parsed, userId: key };
  } catch { }
  state.groups = state.groups && typeof state.groups === "object" ? state.groups : {};
  state.warnings = state.warnings && typeof state.warnings === "object" ? state.warnings : {};
  state.stickers = state.stickers && typeof state.stickers === "object" ? state.stickers : {};
  state.kicked = state.kicked && typeof state.kicked === "object" ? state.kicked : {};
  state.stats = state.stats && typeof state.stats === "object" ? state.stats : {};
  state.audit = state.audit && typeof state.audit === "object" ? state.audit : {};
  store.set(key, state);
  return state;
}

export function persist(userId) {
  const key = String(userId);
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      try {
        const state = getState(key);
        state.updatedAt = Date.now();
        fs.mkdirSync(DATA_DIR, { recursive: true });
        const file = fileFor(key);
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
        fs.renameSync(tmp, file);
      } catch { }
    }, 250),
  );
}

// ═══ [PRESENCE v8.66.0] «متصل دائماً» — إعداد على مستوى الحساب (لا مجموعة) ═══
// يُحفظ في جذر حالة المستخدم: presence = { alwaysOnline, refreshSec }
export function getPresenceConfig(userId) {
  const state = getState(userId);
  const saved = state.presence && typeof state.presence === "object" ? state.presence : {};
  return {
    alwaysOnline: Boolean(saved.alwaysOnline),
    refreshSec: Math.max(20, Math.min(300, Number(saved.refreshSec) || 45)),
    updatedAt: Number(saved.updatedAt) || 0,
  };
}

export function setPresenceConfig(userId, patch = {}) {
  const state = getState(userId);
  const cur = getPresenceConfig(userId);
  const next = {
    alwaysOnline: "alwaysOnline" in patch ? Boolean(patch.alwaysOnline) : cur.alwaysOnline,
    refreshSec: "refreshSec" in patch ? Math.max(20, Math.min(300, Number(patch.refreshSec) || 45)) : cur.refreshSec,
    updatedAt: Date.now(),
  };
  state.presence = next;
  persist(userId);
  return getPresenceConfig(userId);
}

export function getGroupConfig(userId, groupJid) {
  const state = getState(userId);
  const saved = state.groups[groupJid] || {};
  const cfg = { ...DEFAULTS, ...saved };
  cfg.cards = { ...DEFAULTS.cards, ...(saved.cards || {}) };
  cfg.welcome = { ...DEFAULTS.welcome, ...(saved.welcome || {}) };
  cfg.goodbye = { ...DEFAULTS.goodbye, ...(saved.goodbye || {}) };
  cfg.quiet = { ...DEFAULTS.quiet, ...(saved.quiet || {}) };
  cfg.words = Array.isArray(saved.words) ? saved.words : [];
  cfg.wordPresets = normalizePresetKeys(saved.wordPresets);
  cfg.whitelist = Array.isArray(saved.whitelist) ? saved.whitelist : [];
  cfg.blockedDomains = Array.isArray(saved.blockedDomains) ? saved.blockedDomains : [];
  cfg.allowedDomains = Array.isArray(saved.allowedDomains) ? saved.allowedDomains : [];
  for (const kind of CARD_KINDS) {
    const custom = path.join(CARD_UPLOADS, `${String(userId).replace(/[^\w.-]/g, "")}-${groupJid.replace(/[^\w.-]/g, "")}-${kind}.png`);
    if (fs.existsSync(custom)) cfg.cards[kind] = custom;
    else cfg.cards[kind] = resolveCardFile(cfg.cards[kind], path.basename(DEFAULT_CARDS[kind] || `${kind}.png`));
  }
  return cfg;
}

export function updateGroupConfig(userId, groupJid, patch = {}) {
  const state = getState(userId);
  const current = state.groups[groupJid] || {};
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "cards" || key === "welcome" || key === "goodbye" || key === "quiet") {
      const merged = { ...(current[key] || {}), ...(value || {}) };
      if (key === "quiet") {
        const okTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t));
        merged.enabled = Boolean(merged.enabled);
        merged.from = okTime(merged.from) ? String(merged.from) : DEFAULTS.quiet.from;
        merged.to = okTime(merged.to) ? String(merged.to) : DEFAULTS.quiet.to;
      }
      next[key] = merged;
    } else if (key === "words") {
      next.words = (Array.isArray(value) ? value : []).map((w) => String(w).trim()).filter(Boolean).slice(0, 400);
    } else if (key === "wordPresets") {
      next.wordPresets = normalizePresetKeys(value);
    } else if (key === "whitelist") {
      next.whitelist = normalizeJidList(value);
    } else if (key === "blockedDomains" || key === "allowedDomains") {
      next[key] = normalizeDomainList(value);
    } else if (key === "cardsOff") {
      const src = value && typeof value === "object" ? value : {};
      next.cardsOff = {};
      for (const kind of ["warn1", "warn2", "warn3", "join", "welcome", "leave", "kick"]) {
        next.cardsOff[kind] = Boolean(src[kind]);
      }
    } else if (key === "deleteMax") {
      next.deleteMax = Math.max(1, Math.min(300, Number(value) || DEFAULTS.deleteMax));
    } else if (["enabled", "linkGuard", "wordGuard", "stickerGuard", "imageGuard", "cardImages", "audioGuard", "buttonGuard", "reactionGuard", "kickOnLimit", "floodGuard", "repeatGuard", "autoReKick", "dailyReport"].includes(key)) {
      next[key] = Boolean(value);
    } else if (key === "reactionEmojis") {
      const list = (Array.isArray(value) ? value : String(value || "").split(/[,\s]+/))
        .map((x) => normalizeReactionEmoji(x))
        .filter(Boolean)
        .slice(0, 10);
      next.reactionEmojis = list.length ? list : [...DEFAULTS.reactionEmojis];
    } else if (key === "reactionKickSec") {
      next.reactionKickSec = Math.max(0, Math.min(600, Number.isFinite(Number(value)) ? Number(value) : DEFAULTS.reactionKickSec));
    } else if (["maxWarnings", "stickerWarnEvery", "kickDelaySec", "floodCount", "floodWindowSec"].includes(key)) {
      next[key] = Math.max(1, Math.min(50, Number(value) || DEFAULTS[key]));
    } else if (key === "dailyReportHour") {
      next.dailyReportHour = Math.max(0, Math.min(23, Number.isFinite(Number(value)) ? Number(value) : DEFAULTS.dailyReportHour));
    }
  }
  state.groups[groupJid] = next;
  persist(userId);
  return getGroupConfig(userId, groupJid);
}

export function saveCardImage(userId, groupJid, kind, dataUrl) {
  if (!CARD_KINDS.includes(kind)) throw new Error("نوع الكرت غير معروف");
  const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ""));
  if (!match) throw new Error("الملف يجب أن يكون صورة PNG أو JPG");
  const buf = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (buf.length < 2000) throw new Error("الصورة صغيرة جداً أو تالفة");
  if (buf.length > 8 * 1024 * 1024) throw new Error("حد الصورة 8 ميغابايت");
  fs.mkdirSync(CARD_UPLOADS, { recursive: true });
  fs.writeFileSync(path.join(CARD_UPLOADS, `${String(userId).replace(/[^\w.-]/g, "")}-${groupJid.replace(/[^\w.-]/g, "")}-${kind}.png`), buf);
  return getGroupConfig(userId, groupJid);
}

export function listWarnings(userId, groupJid) {
  const state = getState(userId);
  const map = state.warnings[groupJid] || {};
  return Object.entries(map)
    .map(([jid, info]) => ({ jid, name: info?.name || "", count: Number(info?.count) || 0, at: Number(info?.at) || 0, reasons: info?.reasons || [], details: info?.details || [] }))
    .filter((row) => row.count > 0)
    .sort((a, b) => b.at - a.at);
}

export function warningCount(userId, groupJid, memberJid) {
  const state = getState(userId);
  return Number(state.warnings[groupJid]?.[memberJid]?.count) || 0;
}

/**
 * [LEVEL-5] التراجع عن آخر تحذير لعضو — مفيد لو البوت غلط أو الإدارة سامحت.
 * يعيد العدد بعد التحذير ويسجّل الحدث في سجل التدقيق.
 */
export function undoWarning(userId, groupJid, memberJid) {
  const state = getState(userId);
  const bucket = state.warnings[groupJid];
  const entry = bucket?.[memberJid];
  if (!entry || (Number(entry.count) || 0) <= 0) return { ok: false, count: 0 };
  const count = Math.max(0, (Number(entry.count) || 0) - 1);
  entry.reasons = (entry.reasons || []).slice(0, -1);
  entry.details = (entry.details || []).slice(0, -1);
  if (count === 0) delete bucket[memberJid];
  else {
    entry.count = count;
    entry.at = Date.now();
  }
  persist(userId);
  noteGuardEvent(userId, groupJid, "undo", { jid: memberJid, name: entry?.name || "", reason: "تراجع عن تحذير" });
  return { ok: true, count };
}

export function resetWarnings(userId, groupJid, memberJid = null) {
  const state = getState(userId);
  if (!state.warnings[groupJid]) return 0;
  if (!memberJid) {
    const total = Object.values(state.warnings[groupJid]).reduce((sum, item) => sum + (Number(item?.count) || 0), 0);
    state.warnings[groupJid] = {};
    persist(userId);
    return total;
  }
  const before = Number(state.warnings[groupJid]?.[memberJid]?.count) || 0;
  delete state.warnings[groupJid][memberJid];
  persist(userId);
  return before;
}

/** [KICKED-LOG] سجل من طُردوا بسبب مخالفات — مع السبب والعدد */
export function listKicked(userId, groupJid) {
  const state = getState(userId);
  const rows = Array.isArray(state.kicked?.[groupJid]) ? state.kicked[groupJid] : [];
  return rows
    .filter((row) => row && row.jid)
    .map((row) => ({ jid: row.jid, name: row.name || "", reason: row.reason || "مخالفة القوانين", count: Number(row.count) || 0, at: Number(row.at) || 0 }))
    .sort((a, b) => b.at - a.at)
    .slice(0, 200);
}

export function recordKicked(userId, groupJid, entry = {}) {
  if (!entry.jid) return;
  const state = getState(userId);
  const bucket = (state.kicked[groupJid] = Array.isArray(state.kicked[groupJid]) ? state.kicked[groupJid] : []);
  const index = bucket.findIndex((row) => row.jid === entry.jid);
  const next = { jid: entry.jid, name: entry.name || "", reason: entry.reason || "مخالفة القوانين", count: Number(entry.count) || 0, at: Date.now() };
  if (index >= 0) bucket[index] = next;
  else bucket.unshift(next);
  state.kicked[groupJid] = bucket.slice(0, 200);
  persist(userId);
}

export function removeKicked(userId, groupJid, memberJid) {
  const state = getState(userId);
  const bucket = Array.isArray(state.kicked?.[groupJid]) ? state.kicked[groupJid] : [];
  state.kicked[groupJid] = bucket.filter((row) => row.jid !== memberJid);
  persist(userId);
  return state.kicked[groupJid];
}

export function bumpStickers(userId, groupJid, memberJid) {
  const state = getState(userId);
  const day = new Date().toISOString().slice(0, 10);
  const bucket = (state.stickers[groupJid] = state.stickers[groupJid] || {});
  const rec = bucket[memberJid];
  const next = !rec || rec.day !== day ? { day, count: 1 } : { day, count: (Number(rec.count) || 0) + 1 };
  bucket[memberJid] = next;
  persist(userId);
  return next.count;
}

export function resetStickerCounters(userId, groupJid) {
  const state = getState(userId);
  state.stickers[groupJid] = {};
  persist(userId);
}

/* ─────────────── أدوات نصية نقية (قابلة للاختبار) ─────────────── */

const LINK_PATTERNS = [
  /https?:\/\/[^\s]+/i,
  /\bwa\.me\/[^\s]+/i,
  /\bchat\.whatsapp\.com\/[^\s]+/i,
  /\b(?:t|telegram)\.me\/[^\s]+/i,
  /\bwww\.[^\s]+/i,
  /\b[a-z0-9-]+\.(?:com|net|org|info|io|me|ly|co|tv|app|dev|xyz|site|online|store|link|click|shop)\b[^\s]*/i,
];

export function detectLink(text) {
  const raw = String(text || "").replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, "");
  if (!raw) return false;
  const compact = raw.replace(/\s+/g, "");
  if (LINK_PATTERNS.some((pattern) => pattern.test(raw))) return true;
  if (compact !== raw && LINK_PATTERNS.some((pattern) => pattern.test(compact))) return true;
  // أي نطاق قصير شائع حتى لو كان ملتصقاً بكلام عربي: "شوفexample.ly"
  return /(?:^|[^\w@])(?:[a-z0-9-]{2,}\.)+(?:ly|gd|so|to|cc|ws|ru|de|fr|tr|eg|sa|ae|sd|in|pk|id|ma|dz|tn|ir|iq|jo|kw|qa|bh|om|ye|ly)(?:\/[^\s]*)?/i.test(raw);
}

export function normalizeArabic(text) {
  return String(text || "")
    .replace(/[\u064B-\u0652\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function matchWords(text, words) {
  const haystack = normalizeArabic(text);
  if (!haystack) return null;
  // نسخة «كلمات مستقلة فقط» لتفادي أخطاء مثل «كسر» و«تكنيك» و«بوكس»
  const spaced = ` ${haystack.replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/gu, " ").trim()} `;
  for (const word of Array.isArray(words) ? words : []) {
    const raw = String(word ?? "");
    const wholeWord = raw.startsWith("~");
    const needle = normalizeArabic(wholeWord ? raw.slice(1) : raw);
    if (!needle || needle.length < 2) continue;
    if (wholeWord) {
      if (spaced.includes(` ${needle} `)) return raw;
      continue;
    }
    if (haystack.includes(needle)) return raw;
  }
  return null;
}

/** يحوّل @nem أو @العضو إلى منشن واتساب حقيقي (أخضر) */
export function renderMentions(template, memberJid) {
  const tag = memberJid ? `@${String(memberJid).split("@")[0].split(":")[0]}` : "";
  return String(template || "")
    .replace(/@nem@?/gi, tag)
    .replace(/\{mention\}/gi, tag)
    .replace(/@\u0639\u0636\u0648/gi, tag);
}

/** يحوّل @nem إلى منشن لكل الأعضاء الجدد في الرسالة الواحدة */
export function renderMentionsAll(template, memberJids) {
  const list = (Array.isArray(memberJids) ? memberJids : []).filter(Boolean).slice(0, 120);
  const tags = list.map((jid) => `@${String(jid).split("@")[0].split(":")[0]}`).join(" ");
  return String(template || "")
    .replace(/@nem@?/gi, tags)
    .replace(/\{mentions\}/gi, tags)
    .replace(/@\u0639\u0636\u0648/gi, tags);
}

export function escalationFor(nextCount, maxWarnings) {
  const max = Math.max(1, Number(maxWarnings) || 3);
  if (nextCount >= max) return "final";
  return nextCount === 1 ? "first" : "second";
}

const COMMANDS = [
  // [v8.97.3] أمر تشخيص ذاتي: يخبرك مباشرة هل الأوامر تعمل ومن أنت في نظر البوت.
  // السبب: اعتمدنا على لوحة المطوّر فتبيّن أنها قد تعرض نسخة بوت أخرى (pid مختلف).
  { key: "selfcheck", aliases: ["فحص", "تشخيص", "selfcheck", "صحة"], usage: ".فحص", description: "فحص ذاتي: يعرض الإصدار وهل تُنفَّذ الأوامر ودورك في المجموعة وإحصاءات وصول الرسائل" },
  { key: "delete", aliases: ["حزف", "حذف", "حدف", "مسح", "delete"], usage: ".حزف  أو  .حزف 100", description: "بالرد على رسالة يحذفها للجميع. مع رقم: يحذف آخر N رسالة (حتى 300) من الأحدث للأقدم، ولا يعيد المحذوف سابقاً. إن رددت على شخص يحذف آخر N رسالة أرسلها هو.", adminOnly: true },
  { key: "kick", aliases: ["طرد", "كيك"], usage: ".طرد @العضو", description: "يطرد العضو فوراً مع كرت أحمر", adminOnly: true },
  { key: "kickall", aliases: ["طرد-الكل", "طرد الكل", "كيك-الكل"], usage: ".طرد الكل", description: "يطرد كل الأعضاء (غير المشرفين) في ثانية واحدة", adminOnly: true },
  { key: "add", aliases: ["اضافه", "اضافة", "add"], usage: ".اضافة 249xxxxxxxxx", description: "يضيف رقماً برمز الدولة إلى المجموعة", adminOnly: true },
  { key: "mute", aliases: ["كتم"], usage: ".كتم", description: "يغلق الدردشة فلا يكتب إلا المشرفون", adminOnly: true },
  { key: "open", aliases: ["فتح"], usage: ".فتح", description: "يفتح الدردشة للجميع", adminOnly: true },
  { key: "warn", aliases: ["تحزير", "تحذير", "warn"], usage: ".تحزير @العضو", description: "يضيف تحذيراً واحداً للعضو ويرسل الكرت الأصفر", adminOnly: true },
  { key: "admin", aliases: ["ادمن", "مشرف"], usage: ".ادمن @العضو", description: "يجعل العضو مشرفاً أو يزيل الإشراف إذا كان مشرفاً", adminOnly: true },
  // ═══ [DEPUTY-CMDS v8.97.0] كانت البنية موجودة (deputy-admins.mjs + واجهة الويب)
  // ولا يوجد أي أمر واتساب لنواب المشرفين ⇒ «جعل شخص نائباً» لم يكن ممكناً عملياً.
  { key: "deputy-add", aliases: ["نائب", "اضف نائب", "نائب-اضف"], usage: ".نائب @العضو", description: "يجعل العضو نائب مشرف بكل الصلاحيات (طرد، كتم، حذف، تحذير). بالرد على رسالته: .نائب", adminOnly: true },
  { key: "deputy-remove", aliases: ["ازل نائب", "الغاء نائب", "شيل نائب"], usage: ".ازل نائب @العضو", description: "يعيد العضو إلى عضو عادي ويلغي كل صلاحيات النيابة", adminOnly: true },
  { key: "deputy-list", aliases: ["النواب", "قائمة النواب"], usage: ".النواب", description: "يعرض كل نواب المشرفين في المجموعة وصلاحياتهم وكم طرداً تبقّى لكل واحد" }, 
  { key: "deputy-perms", aliases: ["صلاحيات النائب"], usage: ".صلاحيات النائب @العضو طرد كتم حزف", description: "يحدد صلاحيات نائب بأسمائها: طرد · كتم · فتح · اضافة · تحذير · ترك · حزف · ادمن · فلاتر. بلا أسماء = كل الصلاحيات" }, 
  { key: "deputy-quota", aliases: ["حد النائب"], usage: ".حد النائب 5 24", description: "يحدد حدّ الطرد لنواب المشرفين: 5 عمليات كل 24 ساعة (0 = بلا حد)" },
  { key: "stickers-off", aliases: ["منع-الملصقات", "منع الملصقات"], usage: ".منع الملصقات", description: "يحذف كل ملصق من غير المشرفين، وكل 5 ملصقات تحذير", adminOnly: true },
  { key: "stickers-on", aliases: ["تفعيل-الملصقات", "تفعيل الملصقات"], usage: ".تفعيل الملصقات", description: "يعيد تشغيل الملصقات ويصفّر العدّاد", adminOnly: true },
  { key: "images-off", aliases: ["منع-الصور", "منع الصور"], usage: ".منع الصور", description: "يحذف أي صورة يرسلها غير المشرفين مع تنبيه", adminOnly: true },
  { key: "images-on", aliases: ["تفعيل-الصور", "تفعيل الصور"], usage: ".تفعيل الصور", description: "يسمح بالصور من جديد", adminOnly: true },
  { key: "audio-off", aliases: ["منع-الصوت", "منع الصوت", "منع-الفويس", "منع الفويس"], usage: ".منع الصوت", description: "يحذف الرسائل الصوتية والفويس من غير المشرفين", adminOnly: true },
  { key: "audio-on", aliases: ["تفعيل-الصوت", "تفعيل الصوت", "تفعيل-الفويس", "تفعيل الفويس"], usage: ".تفعيل الصوت", description: "يسمح بالرسائل الصوتية من جديد", adminOnly: true },
  { key: "reactions-off", aliases: ["منع-التفاعل", "منع التفاعل", "منع-الايموجي", "منع الايموجي"], usage: ".منع التفاعل", description: "يمنع تفاعل 🖕: يُحذف التفاعل ويُنبَّه العضو، وإن لم يُزله خلال 30 ثانية يُطرد فوراً", adminOnly: true },
  { key: "reactions-on", aliases: ["تفعيل-التفاعل", "تفعيل التفاعل", "تفعيل-الايموجي", "تفعيل الايموجي"], usage: ".تفعيل التفاعل", description: "يسمح بالتفاعلات من جديد", adminOnly: true },
  { key: "buttons-off", aliases: ["منع-الازرار", "منع الازرار", "منع-الأزرار", "منع الأزرار", "منع-القوائم", "منع القوائم"], usage: ".منع الازرار", description: "يحذف رسائل الأزرار والقوائم من غير المشرفين ويعطي مخالفة واحدة لكل رسالة", adminOnly: true },
  { key: "buttons-on", aliases: ["تفعيل-الازرار", "تفعيل الازرار", "تفعيل-الأزرار", "تفعيل الأزرار", "تفعيل-القوائم", "تفعيل القوائم"], usage: ".تفعيل الازرار", description: "يسمح بالأزرار والقوائم من جديد", adminOnly: true },
  { key: "links-off", aliases: ["منع-الروابط", "منع الروابط"], usage: ".منع الروابط", description: "يحذف أي رابط ويرسل تحذيراً تصاعدياً", adminOnly: true },
  { key: "links-on", aliases: ["تفعيل-الروابط", "تفعيل الروابط"], usage: ".تفعيل الروابط", description: "يوقف حذف الروابط", adminOnly: true },
  { key: "reset", aliases: ["ترك"], usage: ".ترك @العضو  أو  .ترك الكل", description: "يصفر مخالفات عضو واحد أو الجميع", adminOnly: true },
  { key: "list", aliases: ["الاكواد", "الأكواد", "اوامر", "أوامر", "مساعده", "مساعدة"], usage: ".الاكواد", description: "قائمة الأكواد بأزرار قابلة للضغط", adminOnly: false },
  { key: "warnings", aliases: ["مخالفات", "مخالفه"], usage: ".مخالفات @العضو", description: "يعرض عدد مخالفات العضو", adminOnly: false },
  { key: "guard-on", aliases: ["تشغيل-الحماية", "تشغيل الحماية"], usage: ".تشغيل الحماية", description: "يفعّل نظام الحماية", adminOnly: true },
  { key: "guard-off", aliases: ["ايقاف-الحماية", "إيقاف الحماية"], usage: ".إيقاف الحماية", description: "يوقف نظام الحماية كاملاً", adminOnly: true },
  { key: "shield", aliases: ["الدرع", "درع", "الحماية"], usage: ".الدرع", description: "يعرض حالة الدرع المتقدم وإحصاءات اليوم", adminOnly: false },
  { key: "flood", aliases: ["الاغراق", "الإغراق", "اغراق", "إغراق"], usage: ".إغراق 6 12", description: "يشغّل منع الإغراق: 6 رسائل خلال 12 ثانية = تحذير", adminOnly: true },
  { key: "flood-off", aliases: ["الغاء-الاغراق", "إلغاء الإغراق", "الغاء الاغراق"], usage: ".إلغاء الإغراق", description: "يوقف منع الإغراق", adminOnly: true },
  { key: "quiet", aliases: ["ساعات-الهدوء", "ساعات الهدوء", "هدوء"], usage: ".ساعات الهدوء 00:00 07:00", description: "يوقف الحمايات في وقت محدد يومياً", adminOnly: true },
  { key: "quiet-off", aliases: ["الغاء-الهدوء", "إلغاء الهدوء", "الغاء الهدوء"], usage: ".إلغاء الهدوء", description: "يلغي ساعات الهدوء", adminOnly: true },
  { key: "white", aliases: ["قائمة-بيضاء", "قائمة بيضاء", "ابيض", "أبيض"], usage: ".قائمة بيضاء @العضو", description: "يستثني العضو من كل الحمايات", adminOnly: true },
  { key: "unwhite", aliases: ["ازالة-بيضاء", "إزالة بيضاء", "ازالة بيضاء"], usage: ".إزالة بيضاء @العضو", description: "يرجع العضو للحماية", adminOnly: true },
  { key: "kicked", aliases: ["المطرودين", "المطرودون", "سجل-الطرد"], usage: ".المطرودين", description: "يعرض سجل المطرودين بسبب المخالفات", adminOnly: false },
  { key: "welcome-on", aliases: ["تشغيل-الترحيب", "تشغيل الترحيب", "الترحيب-تشغيل"], usage: ".تشغيل الترحيب", description: "يشغّل رسالة الترحيب عند دخول أي عضو", adminOnly: true },
  { key: "welcome-off", aliases: ["ايقاف-الترحيب", "إيقاف الترحيب", "الترحيب-ايقاف"], usage: ".إيقاف الترحيب", description: "يوقف رسالة الترحيب", adminOnly: true },
  { key: "goodbye-on", aliases: ["تشغيل-المغادرة", "تشغيل المغادرة"], usage: ".تشغيل المغادرة", description: "يشغّل رسالة المغادرة عند خروج أي عضو", adminOnly: true },
  { key: "goodbye-off", aliases: ["ايقاف-المغادرة", "إيقاف المغادرة"], usage: ".إيقاف المغادرة", description: "يوقف رسالة المغادرة", adminOnly: true },
  { key: "welcome-test", aliases: ["اختبار-الترحيب", "اختبار الترحيب"], usage: ".اختبار الترحيب", description: "يرسل ترحيباً الآن للتأكد أن الترحيب يعمل", adminOnly: true },
  { key: "welcome-status", aliases: ["حالة-الترحيب", "حالة الترحيب", "الترحيب"], usage: ".حالة الترحيب", description: "يعرض حالة الترحيب والمغادرة وآخر حدث أعضاء", adminOnly: false },
  { key: "accept", aliases: ["قبول", "قبول-الكل", "قبول الكل", "قبول-الطلبات", "قبول الطلبات", "accept"], usage: ".قبول", description: "يقبل كل طلبات الانضمام المعلّقة في المجموعة دفعة واحدة", adminOnly: true },
  { key: "undo", aliases: ["تراجع", "الغاء-تحذير", "إلغاء تحذير"], usage: ".تراجع @العضو", description: "يلغي آخر تحذير لعضو (لو صار خطأ من البوت)", adminOnly: true },
  { key: "report-on", aliases: ["تشغيل-التقرير", "تشغيل التقرير"], usage: ".تشغيل التقرير 21", description: "يرسل تقرير حماية يومياً في الساعة المحددة", adminOnly: true },
  { key: "report-off", aliases: ["ايقاف-التقرير", "إيقاف التقرير"], usage: ".إيقاف التقرير", description: "يوقف التقرير اليومي", adminOnly: true },
  { key: "report-now", aliases: ["التقرير", "تقرير"], usage: ".التقرير", description: "يرسل تقرير الحماية الآن", adminOnly: false },
  { key: "block-domain", aliases: ["حظر-دومين", "حظر دومين"], usage: ".حظر دومين example.com", description: "يمنع الروابط من دومين محدد", adminOnly: true },
  { key: "unblock-domain", aliases: ["الغاء-حظر", "إلغاء حظر", "الغاء حظر"], usage: ".إلغاء حظر example.com", description: "يرفع الحظر عن دومين", adminOnly: true },
  { key: "allow-domain", aliases: ["سماح-دومين", "سماح دومين"], usage: ".سماح دومين example.com", description: "يسمح بدومين فقط ويحجب بقية الدومينات", adminOnly: true },
  { key: "domains", aliases: ["الدومينات", "دومينات"], usage: ".الدومينات", description: "يعرض الدومينات المحظورة والمسموحة", adminOnly: false },
];

export function commandsCatalog() {
  return COMMANDS.map(({ key, usage, description, adminOnly }) => ({ key, usage, description, adminOnly }));
}

export function parseCommand(text) {
  const raw = String(text || "").trim();
  if (!raw.startsWith(".")) return null;
  const body = raw.replace(/^\.+/, "").trim();
  if (!body) return null;
  const normalized = normalizeArabic(body);
  let best = null;
  for (const command of COMMANDS) {
    for (const alias of [command.key, ...command.aliases]) {
      const needle = normalizeArabic(alias);
      if (normalized === needle || normalized.startsWith(`${needle} `)) {
        if (!best || needle.length > best.matched) best = { command, matched: needle.length, rest: body.slice(alias.length).trim() };
      }
    }
  }
  if (!best) return null;
  return { key: best.command.key, rest: best.rest };
}

/* ─────────────── منطق التنفيذ ─────────────── */

function unwrapMedia(message) {
  let current = message || {};
  for (let depth = 0; depth < 6; depth += 1) {
    const wrapped = current.ephemeralMessage?.message
      || current.viewOnceMessage?.message
      || current.viewOnceMessageV2?.message
      || current.viewOnceMessageV2Extension?.message
      || current.documentWithCaptionMessage?.message;
    if (!wrapped || wrapped === current) break;
    current = wrapped;
  }
  return current;
}

/**
 * [PARTICIPANT-SHAPE] بَيليز 7 يرسل الأعضاء ككائنات {id, phoneNumber, lid, admin}
 * وليس كنصوص — بدون هذا التحويل لا يعمل الترحيب ولا المغادرة نهائياً.
 */
export function participantJid(entry) {
  if (!entry) return "";
  if (typeof entry === "string") return jidOf(entry);
  if (typeof entry === "object") {
    const raw = entry.id || entry.jid || entry.participant || entry.phoneNumber || entry.phone_number || entry.pn || entry.lid || "";
    return jidOf(raw);
  }
  return jidOf(String(entry));
}

function participantName(entry) {
  if (!entry || typeof entry !== "object") return "";
  return String(entry.name || entry.notify || entry.username || "").trim().slice(0, 60);
}

function jidOf(input) {
  const value = String(input || "").trim();
  if (!value) return "";
  if (value.includes("@")) return value;
  const digits = value.replace(/\D/g, "");
  return digits ? `${digits}@s.whatsapp.net` : "";
}

export function resolveTarget(message, rest) {
  const ctx = message?.message?.extendedTextMessage?.contextInfo || message?.message?.imageMessage?.contextInfo || {};
  const mentioned = Array.isArray(ctx.mentionedJid) ? ctx.mentionedJid : [];
  if (mentioned.length) return mentioned[0];
  const quoted = ctx.participant || ctx.remoteJidOnReply;
  const digits = String(rest || "").replace(/[^\d+]/g, "");
  if (digits && digits.replace(/\D/g, "").length >= 8) return jidOf(digits);
  if (quoted && String(quoted).endsWith("@s.whatsapp.net")) return quoted;
  return "";
}

async function sendCard(sock, groupJid, file, caption, mentions = [], options = {}) {
  // [CARD-IMAGES/CARD-OFF v8.32.0] إيقاف الصور عموماً أو إيقاف بطاقة نوع معيّن ⇒ نص فقط
  const kindOff = options?.kind && options?.cardsOff ? Boolean(options.cardsOff[options.kind]) : false;
  if ((options && options.images === false) || kindOff) {
    return sock.sendMessage(groupJid, { text: caption }, mentions.length ? { mentions } : undefined)
      .catch(() => null);
  }
  const resolved = resolveCardFile(file, file ? path.basename(file) : "");
  const payload = fs.existsSync(resolved)
    ? { image: fs.readFileSync(resolved), caption }
    : { text: caption };
  return sock.sendMessage(groupJid, payload, mentions.length ? { mentions } : undefined).catch(() =>
    sock.sendMessage(groupJid, { text: caption }).catch(() => null),
  );
}

// [LID-FIX] بعض الأعضاء معرّفهم LID وليس رقماً — عند المنشن يظهر رقم طويل أو «عضو».
// نحوّل المعرّف إلى رقم الهاتف الحقيقي من بيانات المجموعة حتى يظهر المنشن أخضر بالاسم.
const participantsCache = new Map();
// [DELETE v8.32.0] آخر رسائل كل مجموعة (مفاتيح فقط) لتنفيذ .حزف بعدد
const recentMessages = new Map();
// [DELETE-FIX v8.97.0] كان 120 ⇒ طلب حذف 100+ لا يجد ما يكفي، والحذف الثاني
// كان «يصعد» فوق المحذوف فيحذف رسائل أقدم بدل التي تليها.
const RECENT_MAX = 600;
function rememberMessage(groupJid, message) {
  try {
    const key = message?.key;
    if (!groupJid || !key?.id) return;
    const list = recentMessages.get(groupJid) || [];
    list.push({
      id: key.id,
      participant: message?.key?.participant || message?.participant || "",
      fromMe: Boolean(key.fromMe),
      at: Date.now(),
      key,
    });
    while (list.length > RECENT_MAX) list.shift();
    recentMessages.set(groupJid, list);
  } catch { }
}
// [DELETE-FIX v8.97.0] مفاتيح الرسائل التي حُذفت فعلاً في كل مجموعة.
// الهدف: أمر `.حزف 50` ثم `.حزف 50` يجب أن يحذف الـ50 التي تليها لا أن يعود
// فيحذف نفس الرسائل أو «يصعد» فوقها فيحذف الأقدم.
const deletedKeys = new Map();
function groupDeletedIds(groupJid) {
  let set = deletedKeys.get(groupJid);
  if (!set) { set = new Set(); deletedKeys.set(groupJid, set); }
  // تنظيف دوري حتى لا تنمو بلا حد
  if (set.size > 3000) { const keep = [...set].slice(-1500); set.clear(); keep.forEach((k) => set.add(k)); }
  return set;
}
export function markMessagesDeleted(groupJid, ids = []) {
  const set = groupDeletedIds(groupJid);
  for (const id of ids) if (id) set.add(String(id));
  return set.size;
}
export function recentMessagesFor(groupJid) {
  return [...(recentMessages.get(groupJid) || [])];
}
export function clearRecentMessages(groupJid) {
  recentMessages.delete(groupJid);
}

async function groupParticipants(sock, groupJid, force = false) {
  const key = `${groupJid}`;
  const cached = participantsCache.get(key);
  if (!force && cached && Date.now() - cached.at < 30_000) return cached.rows;
  let rows = [];
  try {
    const metadata = await sock.groupMetadata(groupJid);
    rows = Array.isArray(metadata?.participants) ? metadata.participants : [];
  } catch { }
  participantsCache.set(key, { at: Date.now(), rows });
  return rows;
}

function phoneJidFromRow(row) {
  const candidates = [row?.phoneNumber, row?.jid, row?.pn, row?.id];
  for (const candidate of candidates) {
    const jid = jidOf(candidate);
    if (jid && jid.endsWith("@s.whatsapp.net")) return jid;
  }
  return "";
}

/** صف العضو داخل المجموعة كما تراه واتساب (LID أو رقم) */
async function findParticipantRow(sock, groupJid, memberJid) {
  const original = jidOf(memberJid);
  if (!original) return null;
  const bare = original.split("@")[0].split(":")[0];
  const rows = await groupParticipants(sock, groupJid);
  for (const row of rows) {
    const rowId = jidOf(row?.id || row?.jid);
    const rowAlt = jidOf(row?.phoneNumber || row?.pn || row?.lid);
    const rowBare = rowId.split("@")[0].split(":")[0];
    const altBare = rowAlt.split("@")[0].split(":")[0];
    if (rowId === original || rowAlt === original || (bare && (rowBare === bare || altBare === bare))) return row;
  }
  return null;
}

/**
 * يعيد معرّف المنشن الذي يفهمه واتساب داخل هذه المجموعة.
 * [MENTION-NAME] الأهم أن يطابق المعرّف صيغة العضو في المجموعة (LID أو رقم) —
 * عندها يعرض واتساب اسم الشخص بالأخضر لا رقمه.
 */
export async function resolveMentionJid(sock, groupJid, memberJid) {
  const original = jidOf(memberJid);
  if (!original) return "";
  const row = await findParticipantRow(sock, groupJid, original);
  if (row) {
    const rowId = jidOf(row?.id || row?.jid);           // الصيغة التي تراها المجموعة
    const phone = phoneJidFromRow(row);                  // رقم الهاتف إن وُجد
    return rowId || phone || original;
  }
  const bare = original.split("@")[0].split(":")[0];
  if (/^\d{8,15}$/.test(bare)) return `${bare}@s.whatsapp.net`;
  return original;
}

/** يبني نص المنشن + قائمة المعرّفات (نمرّر الصيغتين معاً لواتساب) */
export async function mentionFor(sock, groupJid, memberJid) {
  const primary = await resolveMentionJid(sock, groupJid, memberJid);
  const row = await findParticipantRow(sock, groupJid, memberJid);
  const mentions = [];
  const push = (value) => {
    const jid = jidOf(value);
    if (jid && !mentions.includes(jid)) mentions.push(jid);
  };
  push(primary);
  if (row) { push(row?.id); push(row?.phoneNumber || row?.pn); }
  push(jidOf(memberJid));
  return { jid: primary, token: mentionText(primary), mentions };
}

/** نص المنشن الظاهر في الرسالة (يجب أن يطابق الرقم) */
export function mentionText(jid) {
  const value = String(jid || "");
  if (!value) return "";
  return `@${value.split("@")[0].split(":")[0]}`;
}

// [BARE-JID] معرّف واتساب يحمل لاحقة الجهاز (:12) — نقارن الرقم المجرد دائماً
function bareJidOf(value) {
  return jidOf(value).split("@")[0].split(":")[0];
}

async function isGroupAdmin(sock, groupJid, memberJid) {
  try {
    const metadata = await sock.groupMetadata(groupJid);
    const rows = Array.isArray(metadata?.participants) ? metadata.participants : [];
    const bare = bareJidOf(memberJid);
    if (!bare) return false;
    const row = rows.find((item) => bareJidOf(item?.id || item?.jid) === bare
      || bareJidOf(item?.phoneNumber || item?.pn || item?.lid) === bare);
    return row?.admin === "admin" || row?.admin === "superadmin";
  } catch {
    return false;
  }
}

async function botIsAdmin(sock, groupJid) {
  try {
    const metadata = await sock.groupMetadata(groupJid);
    const rows = Array.isArray(metadata?.participants) ? metadata.participants : [];
    const me = bareJidOf(sock?.user?.id || sock?.user?.jid);
    const meLid = bareJidOf(sock?.user?.lid);
    if (!me && !meLid) return false;
    const row = rows.find((item) => {
      const ids = [item?.id, item?.jid, item?.phoneNumber, item?.pn, item?.lid].map(bareJidOf);
      return ids.includes(me) || (meLid && ids.includes(meLid));
    });
    return row?.admin === "admin" || row?.admin === "superadmin";
  } catch {
    return false;
  }
}

/** يعطي تحذيراً ويعيد إرسال الكرت المناسب. kick = الطرد بعد التأخير. */
export async function issueWarning({ userId, sock, groupJid, memberJid, cfg, reason, delayKick, name, detail, silent }) {
  const state = getState(userId);
  const bucket = (state.warnings[groupJid] = state.warnings[groupJid] || {});
  const prev = Number(bucket[memberJid]?.count) || 0;
  const count = prev + 1;
  const reasons = [...(bucket[memberJid]?.reasons || []), String(reason || "").slice(0, 80)].slice(-10);
  // [WARN-NAME] نحفظ اسم العضو ليظهر في لوحة الويب بدل رقمه
  const memberName = String(name || bucket[memberJid]?.name || "").trim().slice(0, 60);
  // [WARN-DETAIL] نحفظ ماذا نشر بالضبط: نص/رابط فقط، وللصور والصوت نكتب نوعها دون تخزين الملف
  const details = [...(bucket[memberJid]?.details || []), { reason: String(reason || ""), text: cleanDetail(detail), at: Date.now() }].slice(-10);
  bucket[memberJid] = { count, at: Date.now(), reasons, details, name: memberName };
  persist(userId);
  noteGuardEvent(userId, groupJid, "warned", { jid: memberJid, name: memberName, reason, text: detail });

  const level = escalationFor(count, cfg.maxWarnings);
  const max = cfg.maxWarnings;
  const kind = level === "first" ? "warn1" : level === "second" ? "warn2" : "warn3";
  // [MENTION-NAME] منشن يفهمه واتساب فيعرض الاسم لا الرقم
  const m = await mentionFor(sock, groupJid, memberJid);
  const targetJid = m.jid;
  const mention = m.token;
  const reasonText = reason === "link" ? "نشر رابط"
    : reason === "word" ? "كلمة ممنوعة"
    : reason === "sticker" ? "نشر ملصقات ممنوعة"
    : reason === "image" ? "نشر صورة ممنوعة"
    : reason === "audio" ? "إرسال رسالة صوتية ممنوعة"
    : reason === "buttons" ? "نشر أزرار أو قوائم ممنوعة"
    : reason === "manual" ? "تحذير يدوي من الإدارة"
    : reason === "flood" ? "إغراق المجموعة بالرسائل"
    : reason === "repeat" ? "تكرار نفس الرسالة"
    : reason === "return" ? "عاد بعد طرد سابق"
    : reason === "blockedDomain" ? "رابط من دومين محظور"
    : reason === "notAllowedDomain" ? "رابط من دومين غير مسموح"
    : "مخالفة القوانين";
  let caption;
  if (level === "final") {
    caption = `🚫 *إنذار أخير* ${mention}\nالسبب: ${reasonText}\nعدد التحذيرات: ${count}/${max}\n${cfg.kickOnLimit && delayKick ? `سيتم طردك من المجموعة بعد ${cfg.kickDelaySec} ثانية بسبب تكرار المخالفة.` : "وصلت للحد الأقصى من التحذيرات."}`;
  } else {
    caption = `⚠️ *تحذير رقم ${count}* ${mention}\nالسبب: ${reasonText}\nلديك ${max - count} تحذير قبل الطرد.`;
  }

  // [WARN-SILENT] التحذيرات الصامتة (صور/صوت) تكتفي برسالة الحذف وتُظهر الكرت عند الإنذار الأخير فقط
  if (!silent || level === "final") await sendCard(sock, groupJid, cfg.cards[kind], caption, m.mentions, { images: cfg.cardImages !== false, kind, cardsOff: cfg.cardsOff || {} });

  let kicked = false;
  const pendingKey = `${groupJid}:${targetJid}`;
  const pendingKeyRaw = `${groupJid}:${memberJid}`;
  if (level === "final" && cfg.kickOnLimit) {
    // [KICK-NOW] لو في مخالفة جديدة أثناء عدّاد الـ30 ثانية: نلغي العدّاد ونطرده فوراً
    const existing = pendingKicks.get(pendingKey) || pendingKicks.get(pendingKeyRaw);
    if (existing) {
      clearTimeout(existing);
      pendingKicks.delete(pendingKey);
      pendingKicks.delete(pendingKeyRaw);
    }
    const run = async () => {
      pendingKicks.delete(pendingKey);
      pendingKicks.delete(pendingKeyRaw);
      try {
        // [WA-KICK v8.28.0] نجرّب LID ثم رقم الهاتف ونتحقق من status — كان الطرد
        // يفشل بصمت لأصحاب معرّفات LID ويكتب البوت «تم الطرد».
        const kickedResult = await removeParticipant(sock, groupJid, [memberJid, targetJid]);
        if (!kickedResult.ok) {
          await sock.sendMessage(groupJid, { text: `تعذر طرد ${mention}: ${kickErrorText(kickedResult.status)}` }).catch(() => { });
          noteGuardEvent(userId, groupJid, "kick-failed", { jid: memberJid, name: memberName, reason: reasonText, status: kickedResult.status });
          return;
        }
        kicked = true;
        recordKicked(userId, groupJid, { jid: kickedResult.jid || memberJid, reason: reasonText, count, name: memberName });
        noteGuardEvent(userId, groupJid, "kicked", { jid: kickedResult.jid || memberJid, name: memberName, reason: reasonText });
      } catch (error) {
        await sock.sendMessage(groupJid, { text: `تعذر طرد ${mention}: ${String(error?.message || error).slice(0, 120)}` }).catch(() => { });
      }
    };
    const delay = existing ? 0 : (delayKick ? Math.max(0, Number(cfg.kickDelaySec) || 0) * 1000 : 0);
    if (delay === 0) await run();
    else {
      const timer = setTimeout(() => { void run(); }, delay);
      if (typeof timer.unref === "function") timer.unref();
      pendingKicks.set(pendingKey, timer);
      if (pendingKeyRaw !== pendingKey) pendingKicks.set(pendingKeyRaw, timer);
    }
  }
  return { count, level, kicked, max };
}

// ═══ [REACTION-GUARD v8.21.0] منع التفاعل بإيموجي محدد (🖕) مع مهلة إزالة ثم طرد ═══
const reactionPending = new Map(); // `${group}:${member}:${targetMsgId}` → { timer, secs }

/** توحيد الإيموجي (إزالة مُحدِّد الشكل والمسافات). */
export function normalizeReactionEmoji(value) {
  return String(value || "").replace(/[\uFE0E\uFE0F\u200B-\u200D]/g, "").trim();
}

export function reactionEmojisOf(cfg) {
  const list = (Array.isArray(cfg?.reactionEmojis) ? cfg.reactionEmojis : [])
    .map(normalizeReactionEmoji)
    .filter(Boolean);
  return list.length ? list : ["\uD83D\uDD95"];
}

/** هل توجد مهلة جارية لهذا التفاعل؟ (للاختبار والمراقبة) */
export function hasPendingReactionKick(groupJid, memberJid, targetId) {
  return reactionPending.has(`${groupJid}:${jidOf(memberJid) || memberJid}:${targetId}`);
}

/**
 * يعالج رسالة تفاعل: إن كان الإيموجي ممنوعاً ⇒ حذف التفاعل + تحذير + مهلة،
 * وإن أُزيل التفاعل خلال المهلة ⇒ لا طرد. إن انتهت المهلة ⇒ طرد فوري بلا مقدمات.
 */
export async function handleReactionGuard({ userId, sock, message, cfg, logger }) {
  const reaction = message?.message?.reactionMessage;
  if (!reaction) return { handled: false };
  if (!cfg?.enabled || !cfg?.reactionGuard) return { handled: false };
  const groupJid = message?.key?.remoteJid;
  if (!groupJid?.endsWith("@g.us")) return { handled: false };
  const memberRaw = message?.key?.participant || message?.participant;
  const memberJid = jidOf(memberRaw);
  if (!memberJid) return { handled: false };
  const targetId = reaction?.key?.id || "";
  const emoji = normalizeReactionEmoji(reaction?.text);
  const pendingKey = `${groupJid}:${memberJid}:${targetId}`;

  // إزالة التفاعل (text فارغ) ⇒ إلغاء الطرد المعلّق
  if (!emoji) {
    const pending = reactionPending.get(pendingKey);
    if (!pending) return { handled: false };
    clearTimeout(pending.timer);
    reactionPending.delete(pendingKey);
    const mention = await mentionFor(sock, groupJid, memberJid);
    await sock.sendMessage(groupJid, {
      text: `\u2705 \u0623\u0632\u0644\u062A \u0627\u0644\u062a\u0641\u0627\u0639\u0644 \u0627\u0644\u0645\u0645\u0646\u0648\u0639 \u2014 \u0634\u0643\u0631\u0627\u064b ${mention.token}`,
    }, { mentions: mention.mentions }).catch(() => { });
    return { handled: true, action: "reaction-removed" };
  }

  if (!reactionEmojisOf(cfg).includes(emoji)) return { handled: false };
  if (await isGroupAdmin(sock, groupJid, memberJid)) return { handled: false };
  if (isWhitelisted(cfg, memberJid, memberJid)) return { handled: false };
  if (isQuietNow(cfg.quiet)) return { handled: false };

  const secs = Math.max(0, Math.min(600, Number(cfg.reactionKickSec ?? 30)));
  const memberMention = await mentionFor(sock, groupJid, memberJid);
  const memberTag = memberMention.token;

  // حذف التفاعل نفسه (قد يرفضه واتساب لغير المشرفين — نتجاهل الفشل)
  await sock.sendMessage(groupJid, { delete: message.key }).catch(() => { });
  noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "reaction", text: emoji });

  const kickNow = async () => {
    try {
      await kickImmediately({
        userId, sock, groupJid, memberJid,
        name: message?.pushName,
        reasonText: `تفاعل ممنوع ${emoji} ولم يُزله`,
        count: warningCount(userId, groupJid, memberJid),
      });
      await sock.sendMessage(groupJid, {
        text: `\u{1F6AA} \u0637\u064f\u0631\u062f ${memberTag} \u2014 \u0644\u0645 \u064a\u064f\u0632\u0644 \u0627\u0644\u062a\u0641\u0627\u0639\u0644 \u0627\u0644\u0645\u0645\u0646\u0648\u0639 ${emoji} \u062e\u0644\u0627\u0644 ${secs} \u062b\u0627\u0646\u064a\u0629.`,
      }, { mentions: memberMention.mentions }).catch(() => { });
    } catch (error) {
      try { logger?.warn?.({ err: String(error?.message || error).slice(0, 160) }, "[REACTION-GUARD] تعذر الطرد"); } catch { }
    }
  };

  const previous = reactionPending.get(pendingKey);
  if (previous) clearTimeout(previous.timer);

  if (secs === 0) {
    reactionPending.delete(pendingKey);
    await kickNow();
    return { handled: true, action: "reaction-kick-now" };
  }

  await sock.sendMessage(groupJid, {
    text: `\u{1F6AB} \u062a\u0641\u0627\u0639\u0644 \u0645\u0645\u0646\u0648\u0639 ${emoji} ${memberTag}\n\n` +
      `\u0623\u0632\u0644 \u0627\u0644\u062a\u0641\u0627\u0639\u0644 \u062e\u0644\u0627\u0644 *${secs} \u062b\u0627\u0646\u064a\u0629* \u0648\u0625\u0644\u0627 \u0633\u062a\u064f\u0637\u0631\u062f \u0641\u0648\u0631\u0627\u064b \u0628\u0644\u0627 \u0645\u0642\u062f\u0645\u0627\u062a.`,
  }, { mentions: memberMention.mentions }).catch(() => { });

  const timer = setTimeout(() => {
    reactionPending.delete(pendingKey);
    void kickNow();
  }, secs * 1000);
  timer.unref?.();
  reactionPending.set(pendingKey, { timer, secs, memberJid, emoji });
  return { handled: true, action: "reaction-warned", secs };
}

// ═══ [BUTTON-GUARD v8.20.0] كشف الرسائل التفاعلية (أزرار/قوائم/بوتّونات) ═══
// يفكّ الأغلفة ويبحث حتى عمق 4 عن أي حاوية أزرار. يعيد اسم النوع أو "" إن لم توجد.
const BUTTON_CONTAINERS = [
  "buttonsMessage",
  "templateMessage",
  "listMessage",
  "interactiveMessage",
  "highlyStructuredMessage",
  "hydratedTemplateMessage",
];
export function detectButtonContent(message, depth = 0) {
  if (!message || typeof message !== "object" || depth > 4) return "";
  for (const key of BUTTON_CONTAINERS) {
    const holder = message[key];
    if (!holder) continue;
    if (key === "interactiveMessage" && !holder.nativeFlowMessage && !holder.interactiveMessage) {
      // رسالة تفاعلية بلا أزرار فعلية (نادرة) — لا تُحتسب
      continue;
    }
    return key;
  }
  for (const key of ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension", "documentWithCaptionMessage", "editedMessage", "groupMentionedMessage", "statusMentionMessage"]) {
    const inner = message[key]?.message;
    if (inner) {
      const found = detectButtonContent(inner, depth + 1);
      if (found) return found;
    }
  }
  return "";
}

const BUTTON_REASON_LABELS = {
  buttonsMessage: "رسالة أزرار",
  templateMessage: "قالب بأزرار",
  listMessage: "قائمة خيارات",
  interactiveMessage: "أزرار تفاعلية",
  highlyStructuredMessage: "قالب تفاعلي",
  hydratedTemplateMessage: "قالب تفاعلي",
};

export async function handleModeration({ userId, sock, message, cfg }) {
  const key = message?.key || {};
  const groupJid = key.remoteJid;
  rememberMessage(groupJid, message); // [DELETE] نحتفظ بالمفاتيح لحذف آخر N رسالة
  if (!groupJid?.endsWith("@g.us") || key.fromMe) return { handled: false };
  if (!cfg?.enabled) return { handled: false };

  const memberJid = jidOf(key.participant || message?.participant);
  if (!memberJid) return { handled: false };
  if (await isGroupAdmin(sock, groupJid, memberJid)) return { handled: false };

  const msg = message.message || {};
  const text = msg.conversation || msg.extendedTextMessage?.text || msg.imageMessage?.caption || msg.videoMessage?.caption || "";
  const isSticker = Boolean(msg.stickerMessage);
  const media = unwrapMedia(msg);
  const isImage = Boolean(media.imageMessage);
  const isAudio = Boolean(media.audioMessage);
  const memberMention = await mentionFor(sock, groupJid, memberJid);
  const resolvedMember = memberMention.jid;
  const memberTag = memberMention.token;
  // [KICK-PENDING] أي مخالفة أثناء عدّاد الطرد = طرد فوري بلا انتظار
  const pendingNow = hasPendingKick(groupJid, memberJid, resolvedMember);

  // [L7-WHITELIST] عضو في القائمة البيضاء لا تُطبَّق عليه الحماية
  if (isWhitelisted(cfg, memberJid, resolvedMember)) return { handled: false };
  // [L7-QUIET] ساعات الهدوء: تتوقف كل الحمايات مؤقتاً
  if (isQuietNow(cfg.quiet)) return { handled: false };
  // [L7-REKICK] من عاد بعد طرد سابق: طرد تلقائي فوري
  if (cfg.autoReKick && isInKickedLog(userId, groupJid, memberJid)) {
    await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
    await kickImmediately({
      userId, sock, groupJid, memberJid: resolvedMember || memberJid,
      name: message?.pushName, reasonText: "عاد بعد طرد سابق",
      count: warningCount(userId, groupJid, resolvedMember || memberJid),
    });
    await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} عاد بعد طرد سابق — تم طرده تلقائياً.` }, { mentions: memberMention.mentions }).catch(() => { });
    return { handled: true, action: "auto-rekick" };
  }

  // [L7-FLOOD] منع إغراق المجموعة بالرسائل
  if (cfg.floodGuard) {
    const limit = Math.max(2, Number(cfg.floodCount) || 6);
    const hits = trackFlood(groupJid, memberJid, cfg.floodWindowSec);
    if (hits >= limit) {
      clearFlood(groupJid, memberJid);
      await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
      noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "flood", text });
      if (pendingNow) {
        await kickImmediately({ userId, sock, groupJid, memberJid: resolvedMember || memberJid, name: message?.pushName, reasonText: "إغراق أثناء مهلة الطرد", count: warningCount(userId, groupJid, resolvedMember || memberJid) });
        await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} طُرد فوراً — أرسل ${hits} رسالة بسرعة وهو في مهلة الطرد.` }, { mentions: memberMention.mentions }).catch(() => { });
        return { handled: true, action: "kick-now-flood" };
      }
      const result = await issueWarning({ userId, sock, groupJid, memberJid, cfg, reason: "flood", delayKick: true, name: message?.pushName, detail: `${hits} رسالة في ${cfg.floodWindowSec} ثانية` });
      return { handled: true, action: "flood", ...result };
    }
  }

  // [L7-REPEAT] تكرار نفس الرسالة
  if (cfg.repeatGuard && text && trackRepeat(groupJid, memberJid, text)) {
    await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
    noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "repeat", text });
    if (pendingNow) {
      await kickImmediately({ userId, sock, groupJid, memberJid: resolvedMember || memberJid, name: message?.pushName, reasonText: "تكرار أثناء مهلة الطرد", count: warningCount(userId, groupJid, resolvedMember || memberJid) });
      await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} طُرد فوراً — كرر نفس الرسالة وهو في مهلة الطرد.` }, { mentions: memberMention.mentions }).catch(() => { });
      return { handled: true, action: "kick-now-repeat" };
    }
    const result = await issueWarning({ userId, sock, groupJid, memberJid, cfg, reason: "repeat", delayKick: true, name: message?.pushName, detail: text });
    return { handled: true, action: "repeat", ...result };
  }

  // [BUTTON-GUARD] منع الأزرار وأزرار القوائم: حذف الرسالة + **مخالفة واحدة فقط**
  // (نعود مباشرةً بعد issueWarning حتى لا تُحتسب مخالفتان لنفس الرسالة).
  if (cfg.buttonGuard) {
    const buttonKind = detectButtonContent(msg);
    if (buttonKind) {
      const label = BUTTON_REASON_LABELS[buttonKind] || "رسالة أزرار";
      await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
      noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "buttons", text: label });
      if (pendingNow) {
        await kickImmediately({ userId, sock, groupJid, memberJid: resolvedMember || memberJid, name: message?.pushName, reasonText: `نشر ${label} أثناء مهلة الطرد`, count: warningCount(userId, groupJid, resolvedMember || memberJid) });
        await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} طُرد فوراً — نشر ${label} وهو في مهلة الطرد.` }, { mentions: memberMention.mentions }).catch(() => { });
        return { handled: true, action: "kick-now-buttons" };
      }
      const result = await issueWarning({ userId, sock, groupJid, memberJid, cfg, reason: "buttons", delayKick: true, name: message?.pushName, detail: label, silent: true });
      return { handled: true, action: "buttons-deleted", buttonKind, ...result };
    }
  }

  if (cfg.imageGuard && isImage) {
    await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
    noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "image", text: "صورة" });
    if (pendingNow) {
      await kickImmediately({ userId, sock, groupJid, memberJid: resolvedMember || memberJid, name: message?.pushName, reasonText: "نشر صورة أثناء مهلة الطرد", count: warningCount(userId, groupJid, resolvedMember || memberJid) });
      await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} طُرد فوراً — نشر صورة وهو في مهلة الطرد.` }, { mentions: memberMention.mentions }).catch(() => { });
      return { handled: true, action: "kick-now-image" };
    }
    await sock.sendMessage(groupJid, { text: `🖼️ الصور ممنوعة في هذه المجموعة ${memberTag} — حُذفت الصورة لحماية القروب.` }, { mentions: memberMention.mentions }).catch(() => { });
    const result = await issueWarning({ userId, sock, groupJid, memberJid, cfg, reason: "image", delayKick: true, name: message?.pushName, detail: "صورة", silent: true });
    return { handled: true, action: "image-deleted", ...result };
  }

  if (cfg.audioGuard && isAudio) {
    await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
    noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "audio", text: "رسالة صوتية" });
    if (pendingNow) {
      await kickImmediately({ userId, sock, groupJid, memberJid: resolvedMember || memberJid, name: message?.pushName, reasonText: "إرسال صوت أثناء مهلة الطرد", count: warningCount(userId, groupJid, resolvedMember || memberJid) });
      await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} طُرد فوراً — أرسل صوتاً وهو في مهلة الطرد.` }, { mentions: memberMention.mentions }).catch(() => { });
      return { handled: true, action: "kick-now-audio" };
    }
    await sock.sendMessage(groupJid, { text: `🎤 الرسائل الصوتية ممنوعة في هذه المجموعة ${memberTag} — حُذف المقطع الصوتي.` }, { mentions: memberMention.mentions }).catch(() => { });
    const result = await issueWarning({ userId, sock, groupJid, memberJid, cfg, reason: "audio", delayKick: true, name: message?.pushName, detail: "رسالة صوتية", silent: true });
    return { handled: true, action: "audio-deleted", ...result };
  }

  if (cfg.stickerGuard && isSticker) {
    if (pendingNow) {
      await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
      noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "sticker", text: "ملصق" });
      await kickImmediately({ userId, sock, groupJid, memberJid: resolvedMember || memberJid, name: message?.pushName, reasonText: "نشر ملصقاً أثناء مهلة الطرد", count: warningCount(userId, groupJid, resolvedMember || memberJid) });
      await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} طُرد فوراً — نشر ملصقاً وهو في مهلة الطرد.` }, { mentions: memberMention.mentions }).catch(() => { });
      return { handled: true, action: "kick-now-sticker" };
    }
    const count = bumpStickers(userId, groupJid, memberJid);
    await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
    noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "sticker", text: "ملصق" });
    const every = Math.max(1, Number(cfg.stickerWarnEvery) || 5);
    if (count % every === 0) {
      await issueWarning({ userId, sock, groupJid, memberJid, cfg, reason: "sticker", delayKick: true, name: message?.pushName, detail: "ملصق" });
      return { handled: true, action: "sticker-warning", count };
    }
    await sock.sendMessage(groupJid, { text: `🚫 الملصقات ممنوعة في هذه المجموعة حتى إشعار آخر — لحماية القروب من الملصقات المشبوهة.\n${memberTag} (${count}/${every})`, }, { mentions: memberMention.mentions }).catch(() => { });
    return { handled: true, action: "sticker-deleted", count };
  }

  if (cfg.linkGuard && text && detectLink(text)) {
    const linkDomains = extractDomains(text);
    const domainVerdict = classifyLinkDomains(linkDomains, cfg);
    const linkReason = domainVerdict.violation ? domainVerdict.reason : "link";
    await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
    noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: linkReason, text: text });
    const linkHit = domainVerdict.domain || (String(text).match(/https?:\/\/[^\s]+/i) || [""])[0] || String(text);
    if (pendingNow) {
      await kickImmediately({ userId, sock, groupJid, memberJid: resolvedMember || memberJid, name: message?.pushName, reasonText: "نشر رابطاً أثناء مهلة الطرد", count: warningCount(userId, groupJid, resolvedMember || memberJid) });
      await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} طُرد فوراً — نشر رابطاً وهو في مهلة الطرد.` }, { mentions: memberMention.mentions }).catch(() => { });
      return { handled: true, action: "kick-now-link" };
    }
    const result = await issueWarning({ userId, sock, groupJid, memberJid, cfg, reason: linkReason, delayKick: true, name: message?.pushName, detail: linkHit });
    return { handled: true, action: linkReason, ...result };
  }

  if (cfg.wordGuard && text && (cfg.words.length || (cfg.wordPresets || []).length)) {
    // [WORDS-PRESET] الكلمات المحفوظة + القوائم الجاهزة المختارة (شديدة وغيرها)
    const hit = matchWords(text, effectiveGuardWords(cfg));
    if (hit) {
      await sock.sendMessage(groupJid, { delete: key }).catch(() => { });
    noteGuardEvent(userId, groupJid, "deleted", { jid: memberJid, name: message?.pushName, reason: "word", text: text });
      if (pendingNow) {
        await kickImmediately({ userId, sock, groupJid, memberJid: resolvedMember || memberJid, name: message?.pushName, reasonText: "كلمة ممنوعة أثناء مهلة الطرد", count: warningCount(userId, groupJid, resolvedMember || memberJid) });
        await sock.sendMessage(groupJid, { text: `🚪 ${memberTag} طُرد فوراً — كتب كلمة ممنوعة وهو في مهلة الطرد.` }, { mentions: memberMention.mentions }).catch(() => { });
        return { handled: true, action: "kick-now-word", word: hit };
      }
      const result = await issueWarning({ userId, sock, groupJid, memberJid, cfg, reason: "word", delayKick: true, name: message?.pushName, detail: text });
      return { handled: true, action: "word", word: hit, ...result };
    }
  }
  return { handled: false };
}

// [DEPUTY-CMDS v8.97.0] مساعدات أوامر النواب
function allDeputyPerms() {
  const out = {};
  for (const perm of deputy.PERMISSIONS) out[perm.key] = true;
  return out;
}
function replyTargetParticipantOf(ctx) {
  try { return ctx?.participant ? jidOf(ctx.participant) : ""; } catch { return ""; }
}
async function nameForJid(sock, groupJid, jid) {
  try {
    const cached = participantsCache.get(groupJid);
    const found = (cached || []).find((p) => jidOf(p.id) === jidOf(jid));
    if (found?.name || found?.notify) return String(found.name || found.notify).slice(0, 80);
    const meta = await sock.groupMetadata(groupJid);
    const list = meta?.participants || [];
    participantsCache.set(groupJid, list);
    const hit = list.find((p) => jidOf(p.id) === jidOf(jid));
    return String(hit?.name || hit?.notify || jid.split("@")[0]).slice(0, 80);
  } catch { return String(jid || "").split("@")[0]; }
}

function permissionLabel(key) {
  const found = deputy.PERMISSIONS.find((p) => p.key === key);
  return found ? found.label : String(key || "");
}

async function sendCodesList(sock, groupJid) {
  const list = COMMANDS.filter((command) => command.key !== "list");
  const toRow = (command) => ({
    title: command.usage.slice(0, 24),
    description: command.description.slice(0, 72),
    id: `gcmd:${command.key}`,
  });
  const sections = [
    { title: "أوامر الأعضاء", rows: list.filter((c) => ["kick", "kickall", "add", "warn", "reset"].includes(c.key)).map(toRow) },
    { title: "أوامر الدردشة", rows: list.filter((c) => ["mute", "open", "admin"].includes(c.key)).map(toRow) },
    { title: "نواب المشرفين", rows: list.filter((c) => c.key.startsWith("deputy-")).map(toRow) },
    { title: "الفلاتر", rows: list.filter((c) => c.key.startsWith("stickers") || c.key.startsWith("links") || c.key.startsWith("images") || c.key.startsWith("audio")).map(toRow) },
    { title: "نظام الحماية", rows: list.filter((c) => c.key.startsWith("guard") || c.key === "warnings").map(toRow) },
    { title: "الدرع المتقدم", rows: list.filter((c) => ["shield", "flood", "flood-off", "quiet", "quiet-off", "white", "unwhite", "kicked"].includes(c.key)).map(toRow) },
  ].filter((section) => section.rows.length);
  try {
    await sendInteractive(sock, groupJid, {
      headerTitle: "⚡ أكواد المجموعة",
      text: "*اضغط على أي كود* ليعرض البوت وصفه وطريقة استخدامه.\nالأكواد تتفعّل فقط عندما ترسلها أنت من رقمك.",
      footer: "أكواد المجموعة",
      buttons: [listButton("اعرض الأكواد", sections.map((section) => ({ title: section.title.slice(0, 24), rows: section.rows.slice(0, 10) })))],
    });
    return true;
  } catch (error) {
    try {
      const lines = COMMANDS.map((command) => `*${command.usage}*\n${command.description}`).join("\n\n");
      await sock.sendMessage(groupJid, { text: `*أكواد المجموعة*\n\n${lines}` });
    } catch { }
    return false;
  }
}

export async function handleCommand({ userId, sock, message, text }) {
  const parsed = parseCommand(text);
  if (!parsed) return { handled: false };
  const groupJid = message?.key?.remoteJid;
  if (!groupJid?.endsWith("@g.us")) {
    await sock.sendMessage(groupJid || message.key.remoteJid, { text: "هذا الأمر يعمل داخل المجموعات فقط." }).catch(() => { });
    return { handled: true };
  }
  const cfg = getGroupConfig(userId, groupJid);
  const rest = parsed.rest;
  const rawTarget = resolveTarget(message, rest);
  // [LID-FIX] تحويل معرّف LID إلى رقم حقيقي حتى يظهر المنشن أخضر بالاسم
  const targetMention = rawTarget ? await mentionFor(sock, groupJid, rawTarget) : null;
  const target = targetMention ? targetMention.jid : "";
  const mention = targetMention ? targetMention.token : "";
  const targetMentions = targetMention ? targetMention.mentions : [];
  const reply = (body, mentions = []) => sock.sendMessage(groupJid, { text: body }, mentions.length ? { mentions } : undefined).catch(() => null);

  // ═══ [DEPUTY v8.32.0] بوابة الصلاحيات: مالك/مشرف، وإلا نائب مشرف بصلاحية، وإلا رفض ═══
  // [DEPUTY-CMDS v8.97.0] سياق الردّ متاح لكل الحالات (كان محصوراً في حالة الحذف)
  const ctx = message?.message?.extendedTextMessage?.contextInfo
    || message?.message?.imageMessage?.contextInfo
    || message?.message?.videoMessage?.contextInfo
    || {};
  // [v8.97.2] ⚠️ سبب «البوت ما ردّ» في المجموعات:
  // (أ) رسائل fromMe قد تحمل participant فارغاً أو معرّف LID ⇒ senderJid غير رقمي
  //     ⇒ isGroupAdmin ترجع false ⇒ authorize ترفض.
  // (ب) حتى لو كان المرسل مشرفاً، لا نتحقق من مشرفي المجموعة الحقيقيين،
  //     فإن فشل الاستخراج لا يوجد مسار مالك.
  // الحل: نطهّر المرسل، وإن فشل نستعمل رقم البوت نفسه (المرسل = صاحب السوكت).
  let _senderRaw = message?.key?.participant || message?.participant || "";
  if (!_senderRaw && message?.key?.fromMe) _senderRaw = sock?.user?.id || "";
  const senderJid = jidOf(_senderRaw);
  const _isOwnerNumber = (() => {
    // [v8.97.2] `fromMe: true` يعني **دائماً** أن الرسالة صادرة من الحساب المتصل
    // = صاحب البوت. لا حاجة لمقارنة أرقام: معرّف LID أو participant فارغ
    // كانا يُفشلان المقارنة فيُرفض الأمر رغم أنه من المالك نفسه.
    if (message?.key?.fromMe) return true;
    try {
      // مقارنة الأرقام (تتجاهل :12 والصيغ المختلفة) لرسائل غير fromMe
      const _digits = (v) => String(v || "").split("@")[0].split(":")[0].replace(/\D/g, "");
      const meNum = _digits(sock?.user?.id || "");
      return Boolean(meNum) && _digits(senderJid) === meNum;
    } catch { return false; }
  })();
  let senderIsAdmin = false;
  if (_isOwnerNumber) {
    senderIsAdmin = true;   // صاحب الرقم المتصل = مالك المجموعة عملياً
  } else if (senderJid) {
    senderIsAdmin = await isGroupAdmin(sock, groupJid, senderJid);
  }
  const verdict = deputy.authorize({
    userId, groupJid, senderJid,
    senderIsAdmin,
    // [v8.97.2] كان `false` ثابتاً دائماً ⇒ مسار المالك معطّل تماماً بالكود.
    // صاحب رقم السوكت المتصل = مالك البوت = يُقبل بلا سؤال في أي مجموعة.
    senderIsOwner: _isOwnerNumber,
    commandKey: parsed.key,
  });
  if (!verdict.allowed) {
    if (verdict.reason === "quota") {
      const mins = Math.max(1, Math.ceil((verdict.quota?.resetInSec || 0) / 60));
      await reply(`⛔ *انتهى حدّ الطرد الخاص بك*\nالحد: ${verdict.quota?.limit} عملية كل ${deputy.getGroupSettings(userId, groupJid).quotaHours} ساعة.\nإعادة الضبط بعد ~${mins} دقيقة.`);
      return { handled: true, denied: "quota" };
    }
    if (verdict.reason === "missing-permission") {
      await reply(`⛔ لا تملك صلاحية «${permissionLabel(verdict.permission)}» في هذه المجموعة.\nراجع مالك البوت لمنحك الصلاحية.`);
      return { handled: true, denied: verdict.permission };
    }
    if (verdict.reason === "unknown-command") {
      await reply("⛔ هذا الأمر للمشرفين فقط.");
      return { handled: true, denied: "admin-only" };
    }
    // عضو عادي جرّب أمراً إدارياً
    await reply("⛔ هذا الأمر إداري — للمشرفين أو نواب المشرفين المصرّح لهم فقط.");
    return { handled: true, denied: verdict.reason || "not-allowed" };
  }

  switch (parsed.key) {
    case "list": {
      await sendCodesList(sock, groupJid);
      return { handled: true };
    }
    case "warnings": {
      const rawWho = target || jidOf(message?.key?.participant);
      if (!rawWho) {
        await reply("حدد العضو: `.مخالفات @العضو` أو بالرد على رسالته.");
        return { handled: true };
      }
      const who = await resolveMentionJid(sock, groupJid, rawWho);
      const count = warningCount(userId, groupJid, who) || warningCount(userId, groupJid, rawWho);
      const whoMention = await mentionFor(sock, groupJid, who);
      await reply(`📊 عدد مخالفات ${whoMention.token}: *${count}/${cfg.maxWarnings}*`, whoMention.mentions);
      return { handled: true };
    }
    case "reset": {
      const all = normalizeArabic(rest).startsWith("الكل") || normalizeArabic(rest) === "all";
      if (all) {
        const total = resetWarnings(userId, groupJid, null);
        resetStickerCounters(userId, groupJid);
        await reply(`✅ تم تصفير مخالفات جميع الأعضاء (${total} مخالفة).\n⚠️ تنبيه للجميع: لا تكرروا أخطاءكم، المخالفة القادمة تبدأ من جديد وقد تؤدي إلى الطرد.`);
        return { handled: true };
      }
      if (!target) {
        await reply("حدد العضو: `.ترك @العضو` أو `.ترك الكل`");
        return { handled: true };
      }
      const before = resetWarnings(userId, groupJid, target);
      await reply(`✅ تم تصفير مخالفات ${mention} (كانت ${before}). لا تكرر المخالفة.`, targetMentions);
      return { handled: true };
    }
    case "warn": {
      if (!target) { await reply("حدد العضو: `.تحزير @العضو`"); return { handled: true }; }
      const result = await issueWarning({ userId, sock, groupJid, memberJid: target, cfg, reason: "manual", delayKick: false });
      return { handled: true, ...result };
    }
    case "delete": {
      // [DELETE v8.32.0] حذف للجميع عبر revoke (يشترط أن يكون البوت مشرفاً且在 حدود واتساب)
      const quotedKey = ctx?.stanzaId ? { remoteJid: groupJid, id: ctx.stanzaId, fromMe: false, participant: ctx.participant } : null;
      const digits = String(rest || "").replace(/\D/g, "");
      const requested = digits ? Number(digits) : 0;
      const max = Math.max(1, Number(cfg.deleteMax) || DEFAULTS.deleteMax);
      const replyTargetParticipant = ctx?.participant ? jidOf(ctx.participant) : "";

      const deleteKey = async (key) => {
        try {
          await sock.sendMessage(groupJid, { delete: key });
          noteGuardEvent(userId, groupJid, "deleted", { jid: key?.participant || "", reason: "manual-delete" });
          return true;
        } catch { return false; }
      };

      if (!requested) {
        if (!quotedKey) {
          await reply(`🗑️ ردّ على الرسالة التي تريد حذفها ثم أرسل .حزف\nأو استخدم .حزف 100 لحذف آخر 100 رسالة (الحد 300).`);
          return { handled: true };
        }
        const ok = await deleteKey(quotedKey);
        await reply(ok ? "🗑️ حُذفت الرسالة للجميع." : "⚠️ تعذّر الحذف — تأكد أن البوت مشرف وأن الرسالة قابلة للحذف.");
        return { handled: true, deleted: ok ? 1 : 0 };
      }

      const target = Math.min(requested, max);
      const pool = recentMessagesFor(groupJid);
      const filtered = (replyTargetParticipant ? pool.filter((m) => jidOf(m.participant) === replyTargetParticipant) : pool)
        .filter((m) => !quotedKey || m.id !== quotedKey.id);
      if (!filtered.length) {
        await reply(`⚠️ لا توجد رسائل محفوظة${replyTargetParticipant ? " لهذا العضو" : ""} في الذاكرة. البوت يحفظ آخر ${RECENT_MAX} رسالة فقط.`);
        return { handled: true, deleted: 0 };
      }
      // [DELETE-FIX v8.97.0] ⚠️ كان يعيد حذف نفس الرسائل لأن القائمة تُقرأ من
      // الذاكرة بلا تعلّم ما حُذف. الآن: نتذكّر المحذوف ونستبعده، ونحذف من
      // الأحدث إلى الأقدم، ويُحذف الجديد فقط في المرة التالية.
      const deletedIds = groupDeletedIds(groupJid);
      const remaining = filtered.filter((m) => !deletedIds.has(m.id));
      if (!remaining.length) {
        const total = filtered.length;
        await reply(
          `⚠️ كل الرسائل المحفوظة${replyTargetParticipant ? " لهذا العضو" : ""} (${total}) محذوفة سابقاً.\n` +
          `انتظر رسائل جديدة ثم أعد الأمر. الحد الأقصى للحذف في المرة: ${max}.`
        );
        return { handled: true, deleted: 0, alreadyDeleted: total };
      }
      const take2 = remaining.slice(-target).reverse();
      let done = 0;
      for (const item of take2) {
        if (await deleteKey(item.key)) { done++; deletedIds.add(item.id); }
        await new Promise((r) => setTimeout(r, 120));
      }
      const take = take2;
      const who = replyTargetParticipant ? (await mentionFor(sock, groupJid, replyTargetParticipant)).token : "المجموعة";
      const notes = [];
      if (requested > target) notes.push(`الحد الأقصى ${max} — طُلب ${requested}.`);
      if (done < take.length) notes.push(`تعذّر حذف ${take.length - done} (قديمة أو غير قابلة للحذف).`);
      await reply(`🗑️ حُذفت *${done}* من *${take.length}* رسالة لـ ${who}.${notes.length ? "\n" + notes.join("\n") : ""}`);
      return { handled: true, deleted: done, attempted: take.length };
    }
    case "kick": {
      if (!target) { await reply("حدد العضو: `.طرد @العضو`"); return { handled: true }; }
      // [DEPUTY] احتساب عملية الطرد على نائب المشرف (يُحفظ على القرص)
      if (verdict.role === "deputy") {
        const spent = deputy.consumeKick(userId, groupJid, senderJid);
        if (!spent.ok) {
          const mins = Math.max(1, Math.ceil((spent.resetInSec || 0) / 60));
          await reply(`⛔ انتهى حدّ الطرد (${deputy.getGroupSettings(userId, groupJid).kickLimit}) — إعادة الضبط بعد ~${mins} دقيقة.`);
          return { handled: true, denied: "quota" };
        }
      }
      await sendCard(sock, groupJid, cfg.cards.warn3, `🚫 تم طرد ${mention} من المجموعة بسبب مخالفة القوانين.`, targetMentions);
      try {
        await sock.groupParticipantsUpdate(groupJid, [target], "remove");
      } catch (error) {
        await reply(`تعذر الطرد: ${String(error?.message || error).slice(0, 140)}`);
      }
      recordKicked(userId, groupJid, { jid: target, reason: "طرد يدوي بأمر .طرد", count: warningCount(userId, groupJid, target) });
      resetWarnings(userId, groupJid, target);
      return { handled: true };
    }
    case "kickall": {
      // [KICK-ALL] دفعة واحدة متوازية: كل الأعضاء غير المشرفين في أقل من ثانية
      let meta = null;
      try { meta = await sock.groupMetadata(groupJid); } catch { }
      const botJid = jidOf(sock?.user?.id || sock?.user?.jid || "");
      const botNumber = botJid.split("@")[0].split(":")[0];
      const rows = Array.isArray(meta?.participants) ? meta.participants : [];
      const targets = rows
        .filter((row) => {
          const jid = jidOf(row?.id || row?.jid);
          if (!jid) return false;
          if (row?.admin === "admin" || row?.admin === "superadmin") return false;
          if (jid === botJid || jid.split("@")[0].split(":")[0] === botNumber) return false;
          return true;
        })
        .map((row) => jidOf(row?.id || row?.jid));
      if (!targets.length) {
        await reply("لا يوجد أعضاء غير مشرفين لطردهم.");
        return { handled: true };
      }
      const chunks = [];
      for (let index = 0; index < targets.length; index += 50) chunks.push(targets.slice(index, index + 50));
      const started = Date.now();
      const results = await Promise.allSettled(chunks.map((chunk) => sock.groupParticipantsUpdate(groupJid, chunk, "remove")));
      const failed = results.filter((item) => item.status === "rejected").length;
      const elapsed = ((Date.now() - started) / 1000).toFixed(2);
      await sendCard(sock, groupJid, cfg.cards.warn3, `🚫 *تم طرد الأعضاء*
عدد المطرودين: *${targets.length}*
المدة: ${elapsed} ثانية${failed ? `
دفعات فشلت: ${failed}` : ""}`, []);
      return { handled: true, kicked: targets.length, failed, elapsed };
    }
    case "add": {
      const number = String(rest || "").replace(/\D/g, "");
      if (number.length < 8) { await reply("اكتب الرقم مع رمز الدولة: `.اضافة 249xxxxxxxxx`"); return { handled: true }; }
      try {
        const result = await sock.groupParticipantsUpdate(groupJid, [`${number}@s.whatsapp.net`], "add");
        const status = String(result?.[0]?.status || "");
        await reply(status === "200" ? `✅ تمت إضافة +${number}` : `⚠️ واتساب رفض الإضافة (رمز ${status || "غير معروف"}). قد يكون الرقم يمنع الإضافة.`);
      } catch (error) {
        await reply(`تعذر الإضافة: ${String(error?.message || error).slice(0, 140)}`);
      }
      return { handled: true };
    }
    case "mute":
    case "open": {
      try {
        await sock.groupSettingUpdate(groupJid, parsed.key === "mute" ? "announcement" : "not_announcement");
        await reply(parsed.key === "mute" ? "🔇 تم كتم المجموعة: الرسائل للمشرفين فقط." : "🔊 تم فتح المجموعة للجميع.");
      } catch (error) {
        await reply(`تعذر التغيير: ${String(error?.message || error).slice(0, 140)}`);
      }
      return { handled: true };
    }
    case "admin": {
      if (!target) { await reply("حدد العضو: `.ادمن @العضو`"); return { handled: true }; }
      const already = await isGroupAdmin(sock, groupJid, target);
      try {
        await sock.groupParticipantsUpdate(groupJid, [target], already ? "demote" : "promote");
        await reply(already ? `⬇️ تم إزالة الإشراف عن ${mention}` : `⬆️ تم تعيين ${mention} مشرفاً`, targetMentions);
      } catch (error) {
        await reply(`تعذر التغيير: ${String(error?.message || error).slice(0, 140)}`);
      }
      return { handled: true };
    }
    // ═══ [DEPUTY-CMDS v8.97.0] تنفيذ أوامر نواب المشرفين ═══
    case "deputy-add": {
      const depTarget = target || replyTargetParticipantOf(ctx);
      if (!depTarget) { await reply("حدد العضو: `.نائب @العضو` — أو رُدّ على رسالته واكتب `.نائب`"); return { handled: true }; }
      try {
        const name = await nameForJid(sock, groupJid, depTarget);
        deputy.addDeputy(userId, groupJid, depTarget, { name, addedBy: senderJid });
        deputy.setDeputyPerms(userId, groupJid, depTarget, allDeputyPerms());
        const who = await mentionFor(sock, groupJid, depTarget);
        await reply(`🛡️ *${who.token} صار نائب مشرف*\nالصلاحيات: كل شيء (طرد · كتم · فتح · إضافة · تحذير · تصفير · حذف · ترقية · فلاتر)\nحدّ الطرد: ${deputy.getGroupSettings(userId, groupJid).kickLimit} عملية كل ${deputy.getGroupSettings(userId, groupJid).quotaHours} ساعة.\nلتقليل صلاحياته: \`.صلاحيات النائب @العضو كتم حزف\``, { ...who, parse_mode: "Markdown" });
      } catch (error) {
        await reply(`⚠️ تعذّر تعيينه نائباً: ${String(error?.message || error).slice(0, 140)}`);
      }
      return { handled: true };
    }
    case "deputy-remove": {
      const depTarget = target || replyTargetParticipantOf(ctx);
      if (!depTarget) { await reply("حدد العضو: `.ازل نائب @العضو`"); return { handled: true }; }
      const removed = deputy.removeDeputy(userId, groupJid, depTarget);
      const who = await mentionFor(sock, groupJid, depTarget);
      await reply(removed ? `⬇️ عاد ${who.token} عضواً عادياً — أُلغيت نيابته.` : `⚠️ هذا العضو ليس نائباً أصلاً.`, removed ? who : undefined);
      return { handled: true };
    }
    case "selfcheck": {
      // [v8.97.3] التشخيص من داخل واتساب — لا يعتمد على أي لوحة
      const _gVer = (() => { try { return globalThis.__BOT_VERSION__ || "?"; } catch { return "?"; } })();
      const _me = String(sock?.user?.id || "").split(":")[0].split("@")[0] || "?";
      const _senderDigits = String(senderJid || "").split("@")[0].replace(/\D/g, "");
      const _role = verdict?.role === "owner" ? "مالك (من fromMe)" : verdict?.role === "admin" ? "مشرف المجموعة" : "عضو عادي";
      let _isBotAdmin = false;
      try { _isBotAdmin = await isGroupAdmin(sock, groupJid, `${_me}@s.whatsapp.net`); } catch { }
      const _cfg = getGroupConfig(userId, groupJid);
      const lines = [
        "🩺 *فحص ذاتي*",
        "",
        `✅ الأمر وصل ونُفِّذ — النظام يعمل`,
        `• دورك: *${_role}*`,
        `• معرّفك: ${_senderDigits || "?"}`,
        `• رقم البوت: ${_me}`,
        `• البوت مشرف هنا: ${_isBotAdmin ? "✅ نعم" : "❌ لا (بعض الأوامر تحتاجه)"}`,
        `• الحماية مفعّلة: ${_cfg.enabled === false ? "❌ معطّلة" : "✅ مفعّلة"}`,
        `• الحظر/التحذيرات: ${_cfg.warnLimit || "—"}`,
        "",
        `_إن قرأت هذه الرسالة فمشكلة «البوت لا يردّ» ليست في الأوامر._`,
        `_إن لم تصل رسائل لمجموعة معيّنة فواتساب لم يسلّمها لهذه الجلسة._`
      ];
      await reply(lines.join("\n"));
      return { handled: true };
    }
    case "deputy-list": {
      const list = deputy.listDeputies(userId, groupJid);
      if (!list.length) {
        await reply("لا يوجد نواب مشرفين في هذه المجموعة.\nاجعل أحدهم نائباً: `.نائب @العضو`");
        return { handled: true };
      }
      const lines = list.map((d, i) => {
        const perms = deputy.PERMISSIONS.filter((perm) => d.perms?.[perm.key]).map((perm) => perm.label).join(" · ") || "بلا صلاحيات";
        const quota = d.kickLeft === null ? "بلا حد" : `بقي ${d.kickLeft} طرد`;
        return `${i + 1}. *${d.name || d.jid.split("@")[0]}*\n   ${perms}\n   ${quota}`;
      });
      await reply(`🛡️ *نواب المشرفين (${list.length})*\n\n${lines.join("\n")}`, { parse_mode: "Markdown" });
      return { handled: true };
    }
    case "deputy-perms": {
      const depTarget = target || replyTargetParticipantOf(ctx);
      if (!depTarget) { await reply("حدد النائب: `.صلاحيات النائب @العضو طرد كتم حزف`"); return { handled: true }; }
      if (!deputy.isDeputy(userId, groupJid, depTarget)) {
        await reply("⚠️ هذا العضو ليس نائباً — عيّنه أولاً بالأمر `.نائب @العضو`");
        return { handled: true };
      }
      const words = String(rest || "").split(/[\s,،]+/).filter(Boolean);
      const wanted = words.filter((w) => !/^@/.test(w) && !/^\d+$/.test(w));
      const perms = {};
      if (!wanted.length) {
        Object.assign(perms, allDeputyPerms());
      } else {
        for (const word of wanted) {
          const norm = normalizeArabic(word);
          const found = deputy.PERMISSIONS.find((perm) =>
            normalizeArabic(perm.key) === norm || normalizeArabic(perm.label).includes(norm));
          if (found) perms[found.key] = true;
        }
        if (!Object.keys(perms).length) {
          await reply(`⚠️ لم أفهم الصلاحيات. الأسماء المتاحة:\n${deputy.PERMISSIONS.map((p) => `• ${p.label} (${p.key})`).join("\n")}`);
          return { handled: true };
        }
      }
      deputy.setDeputyPerms(userId, groupJid, depTarget, perms);
      const labels = deputy.PERMISSIONS.filter((p) => perms[p.key]).map((p) => p.label).join(" · ") || "لا شيء";
      const who = await mentionFor(sock, groupJid, depTarget);
      await reply(`✅ *صلاحيات ${who.token}*\n${labels}`, who);
      return { handled: true };
    }
    case "deputy-quota": {
      const nums = String(rest || "").match(/\d+/g) || [];
      const limit = nums.length ? Math.max(0, Math.min(50, Number(nums[0]))) : 5;
      const hours = nums.length > 1 ? Math.max(1, Math.min(168, Number(nums[1]))) : 24;
      deputy.setGroupSettings(userId, groupJid, { quotaEnabled: limit > 0, kickLimit: limit || 5, quotaHours: hours });
      await reply(limit > 0
        ? `✅ حدّ الطرد للنواب: *${limit}* عملية كل *${hours}* ساعة.`
        : `✅ أُلغي حدّ الطرد — النواب يطردون بلا حد.`, { parse_mode: "Markdown" });
      return { handled: true };
    }
    case "stickers-off":
    case "stickers-on": {
      const on = parsed.key === "stickers-off";
      updateGroupConfig(userId, groupJid, on ? { stickerGuard: true, enabled: true } : { stickerGuard: false });
      if (!on) resetStickerCounters(userId, groupJid);
      await reply(on ? "🚫 تم منع الملصقات. كل 5 ملصقات = تحذير." : "✅ تم تفعيل الملصقات وبدأ العدّاد من جديد.");
      return { handled: true };
    }
    case "images-off":
    case "images-on": {
      const on = parsed.key === "images-off";
      updateGroupConfig(userId, groupJid, on ? { imageGuard: true, enabled: true } : { imageGuard: false });
      await reply(on ? "🖼️ تم منع الصور: أي صورة من غير المشرفين تُحذف." : "✅ تم السماح بالصور.");
      return { handled: true };
    }
    case "reactions-off":
    case "reactions-on": {
      const on = parsed.key === "reactions-off";
      updateGroupConfig(userId, groupJid, on ? { reactionGuard: true, enabled: true } : { reactionGuard: false });
      const emojis = reactionEmojisOf(getGroupConfig(userId, groupJid)).join(" ");
      await reply(on
        ? `🚫 تم منع التفاعل ${emojis}: يُحذف التفاعل ويُنبَّه العضو، وإن لم يُزله خلال ${getGroupConfig(userId, groupJid).reactionKickSec} ثانية يُطرد فوراً.`
        : "✅ تم السماح بالتفاعلات من جديد.");
      return { handled: true };
    }
    case "buttons-off":
    case "buttons-on": {
      const on = parsed.key === "buttons-off";
      updateGroupConfig(userId, groupJid, on ? { buttonGuard: true, enabled: true } : { buttonGuard: false });
      await reply(on
        ? "🔘 تم منع الأزرار والقوائم: أي رسالة أزرار من غير المشرفين تُحذف وتُحتسب **مخالفة واحدة** لكل رسالة."
        : "✅ تم السماح بالأزرار والقوائم من جديد.");
      return { handled: true };
    }
    case "audio-off":
    case "audio-on": {
      const on = parsed.key === "audio-off";
      updateGroupConfig(userId, groupJid, on ? { audioGuard: true, enabled: true } : { audioGuard: false });
      await reply(on ? "🎤 تم منع الصوت: أي رسالة صوتية من غير المشرفين تُحذف." : "✅ تم السماح بالرسائل الصوتية.");
      return { handled: true };
    }
    case "links-off":
    case "links-on": {
      const on = parsed.key === "links-off";
      updateGroupConfig(userId, groupJid, on ? { linkGuard: true, enabled: true } : { linkGuard: false });
      await reply(on ? "🚫 تم منع الروابط في هذه المجموعة." : "✅ تم السماح بالروابط.");
      return { handled: true };
    }
    case "guard-on":
    case "guard-off": {
      const on = parsed.key === "guard-on";
      updateGroupConfig(userId, groupJid, { enabled: on });
      await reply(on ? "🛡️ تم تشغيل نظام الحماية." : "⏸️ تم إيقاف نظام الحماية.");
      return { handled: true };
    }
    // ═══ [LEVEL-7] أوامر الدرع المتقدم ═══
    case "shield": {
      const stats = getGuardStats(userId, groupJid);
      const yes = (value) => (value ? "✅" : "⛔");
      const lines = [
        "🛡️ *حالة الدرع المتقدم*",
        `${yes(cfg.enabled)} الحماية العامة · ${yes(cfg.linkGuard)} روابط · ${yes(cfg.wordGuard)} كلمات · ${yes(cfg.stickerGuard)} ملصقات · ${yes(cfg.imageGuard)} صور · ${yes(cfg.audioGuard)} صوت · ${yes(cfg.buttonGuard)} أزرار وقوائم · ${yes(cfg.reactionGuard)} تفاعل ممنوع (${(cfg.reactionEmojis || []).join(" ") || "🖕"} · ${cfg.reactionKickSec ?? 30}ث)`,
        `${yes(cfg.floodGuard)} منع الإغراق (${cfg.floodCount}/${cfg.floodWindowSec}ث) · ${yes(cfg.repeatGuard)} تكرار الرسالة · ${yes(cfg.autoReKick)} منع العودة بعد الطرد`,
        `${yes(cfg.quiet?.enabled)} ساعات هدوء (${cfg.quiet?.from} → ${cfg.quiet?.to}) · 🤍 القائمة البيضاء: ${(cfg.whitelist || []).length}`,
        "",
        `📊 اليوم: حذف ${stats.deleted || 0} · تحذير ${stats.warned || 0} · طرد ${stats.kicked || 0}`,
        `⚙️ الحد ${cfg.maxWarnings} تحذيرات · الطرد بعد ${cfg.kickDelaySec} ثانية`,
      ];
      await reply(lines.join("\n"));
      return { handled: true };
    }
    case "flood":
    case "flood-off": {
      if (parsed.key === "flood-off") {
        updateGroupConfig(userId, groupJid, { floodGuard: false });
        await reply("✅ تم إيقاف منع الإغراق.");
        return { handled: true };
      }
      const nums = String(rest || "").match(/[0-9]+/g) || [];
      const count = Math.max(2, Math.min(50, Number(nums[0]) || cfg.floodCount || 6));
      const seconds = Math.max(3, Math.min(50, Number(nums[1]) || cfg.floodWindowSec || 12));
      updateGroupConfig(userId, groupJid, { floodGuard: true, enabled: true, floodCount: count, floodWindowSec: seconds });
      await reply(`🌊 تم تشغيل منع الإغراق: *${count}* رسائل خلال *${seconds}* ثانية = حذف + تحذير.`);
      return { handled: true };
    }
    case "quiet":
    case "quiet-off": {
      if (parsed.key === "quiet-off") {
        updateGroupConfig(userId, groupJid, { quiet: { enabled: false } });
        await reply("✅ تم إلغاء ساعات الهدوء.");
        return { handled: true };
      }
      const times = String(rest || "").match(/([01]?\d|2[0-3]):([0-5]\d)/g) || [];
      if (times.length < 2) { await reply("اكتب الوقت بهذا الشكل: `.ساعات الهدوء 00:00 07:00`"); return { handled: true }; }
      updateGroupConfig(userId, groupJid, { quiet: { enabled: true, from: times[0].padStart(5, "0"), to: times[1].padStart(5, "0") } });
      await reply(`🌙 ساعات الهدوء: من *${times[0]}* إلى *${times[1]}* — الحمايات متوقفة في هذا الوقت.`);
      return { handled: true };
    }
    case "white":
    case "unwhite": {
      const who = target || rawTarget;
      if (!who) { await reply("حدد العضو: `.قائمة بيضاء @العضو`"); return { handled: true }; }
      const list = Array.isArray(cfg.whitelist) ? cfg.whitelist : [];
      if (parsed.key === "unwhite") {
        const next = list.filter((item) => !samePerson(item, who));
        updateGroupConfig(userId, groupJid, { whitelist: next });
        await reply(`✅ ${mention || "العضو"} رجع تحت الحماية.`);
        return { handled: true };
      }
      updateGroupConfig(userId, groupJid, { whitelist: [...list, who] });
      await reply(`🤍 ${mention || "العضو"} في القائمة البيضاء — الحمايات لا تُطبَّق عليه.`, targetMentions);
      return { handled: true };
    }
    // ═══ [ACCEPT-REQUESTS] قبول كل طلبات الانضمام المعلّقة ═══
    case "accept": {
      if (!(await botIsAdmin(sock, groupJid))) {
        await reply("👑 لازم أكون *مشرفاً* في المجموعة حتى أقدر أقبل طلبات الانضمام.");
        return { handled: true };
      }
      if (typeof sock.groupRequestParticipantsList !== "function") {
        await reply("⚠️ نسخة واتساب الحالية لا تدعم قراءة طلبات الانضمام.");
        return { handled: true };
      }
      let requests = [];
      try {
        requests = await sock.groupRequestParticipantsList(groupJid);
      } catch (error) {
        await reply(`⚠️ تعذر جلب طلبات الانضمام: ${String(error?.message || error).slice(0, 120)}`);
        return { handled: true };
      }
      const jids = [...new Set((Array.isArray(requests) ? requests : [])
        .map((row) => (typeof row === "string" ? row : row?.jid || row?.id || row?.phone_number || row?.pn))
        .filter(Boolean))];
      if (!jids.length) {
        await reply("👍 لا توجد طلبات انضمام معلّقة الآن.");
        return { handled: true };
      }
      let approved = 0;
      let failed = 0;
      for (let index = 0; index < jids.length; index += 20) {
        const batch = jids.slice(index, index + 20);
        try {
          const result = await sock.groupRequestParticipantsUpdate(groupJid, batch, "approve");
          const rows = Array.isArray(result) ? result : [];
          if (!rows.length) { approved += batch.length; continue; }
          for (const row of rows) {
            if (String(row?.status || "200") === "200") approved++;
            else failed++;
          }
        } catch {
          failed += batch.length;
        }
      }
      noteGuardEvent(userId, groupJid, "approved", { reason: "طلبات انضمام", text: `${approved}/${jids.length}` });
      const extras = [failed ? `· تعذر ${failed}` : "", jids.length > approved + failed ? `· الإجمالي ${jids.length}` : ""].filter(Boolean).join(" ");
      await reply(`✅ تم قبول *${approved}* طلب انضمام${extras ? ` ${extras}` : ""}.`);
      return { handled: true };
    }
    case "welcome-on":
    case "welcome-off":
    case "goodbye-on":
    case "goodbye-off": {
      const isWelcome = parsed.key.startsWith("welcome");
      const on = parsed.key.endsWith("-on");
      updateGroupConfig(userId, groupJid, isWelcome ? { welcome: { enabled: on } } : { goodbye: { enabled: on } });
      const label = isWelcome ? "الترحيب" : "المغادرة";
      await reply(on ? `✅ تم تشغيل رسالة ${label} — ستُرسل تلقائياً من الآن.` : `⏸️ تم إيقاف رسالة ${label}.`);
      return { handled: true };
    }
    case "welcome-test": {
      const me = String(sock?.user?.id || "").split(":")[0];
      const sample = [target || (me ? `${me}@s.whatsapp.net` : "")].filter(Boolean);
      updateGroupConfig(userId, groupJid, { welcome: { enabled: true } });
      const result = await sendWelcomePreview({ userId, sock, groupJid, memberJids: sample, logger: null });
      await reply(result?.sent ? "🧪 تم إرسال ترحيب تجريبي الآن — شوف الرسالة." : "❌ تعذر إرسال الترحيب — تأكد أن البوت مشرف في المجموعة.");
      return { handled: true };
    }
    case "welcome-status": {
      const stats = getGuardStats(userId, groupJid);
      const last = Number(stats.lastEventAt) || 0;
      await reply([
        "👋 *حالة الترحيب والمغادرة*",
        `${cfg.welcome?.enabled ? "✅" : "⛔"} رسالة الترحيب · ${cfg.welcome?.card ? "🖼️ مع الكرت" : "بدون كرت"}`,
        `${cfg.goodbye?.enabled ? "✅" : "⛔"} رسالة المغادرة · ${cfg.goodbye?.card ? "🖼️ مع الكرت" : "بدون كرت"}`,
        "",
        `📥 دخول اليوم: ${stats.joins || 0} · 📤 خروج اليوم: ${stats.leaves || 0}`,
        `🕐 آخر حدث أعضاء: ${last ? new Date(last).toLocaleTimeString("ar-EG") : "لا يوجد بعد"}`,
        "",
        "التشغيل: `.تشغيل الترحيب` · `.تشغيل المغادرة` · التجربة: `.اختبار الترحيب`",
      ].join("\n"));
      return { handled: true };
    }
    // ═══ [LEVEL-5] التراجع والتقرير والدومينات ═══
    case "undo": {
      const who = target || rawTarget;
      if (!who) { await reply("حدد العضو: `.تراجع @العضو`"); return { handled: true }; }
      const resolved = (await mentionFor(sock, groupJid, who)).jid || who;
      const result = undoWarning(userId, groupJid, resolved)
        || undoWarning(userId, groupJid, jidOf(who));
      const out = result?.ok ? `↩️ تم التراجع عن تحذير ${mention || "العضو"} — المتبقي ${result.count}.` : "لا يوجد تحذير مسجّل لهذا العضو.";
      await reply(out, targetMentions);
      return { handled: true };
    }
    case "report-on":
    case "report-off": {
      if (parsed.key === "report-off") {
        updateGroupConfig(userId, groupJid, { dailyReport: false });
        await reply("⏸️ تم إيقاف التقرير اليومي.");
        return { handled: true };
      }
      const hourMatch = String(rest || "").match(/([01]?\d|2[0-3])/);
      const hour = hourMatch ? Math.max(0, Math.min(23, Number(hourMatch[1]))) : (cfg.dailyReportHour ?? 21);
      updateGroupConfig(userId, groupJid, { dailyReport: true, dailyReportHour: hour });
      await reply(`📊 تم تشغيل التقرير اليومي الساعة *${String(hour).padStart(2, "0")}:00*.`);
      return { handled: true };
    }
    case "report-now": {
      const stats = getGuardStats(userId, groupJid);
      await reply(buildDailyReportText(stats, cfg));
      return { handled: true };
    }
    case "block-domain":
    case "unblock-domain":
    case "allow-domain": {
      const domain = normalizeDomain(String(rest || "").split(/\s+/)[0] || "");
      if (!domain || !domain.includes(".")) { await reply("اكتب الدومين بشكل صحيح، مثال: `.حظر دومين example.com`"); return { handled: true }; }
      if (parsed.key === "block-domain") {
        updateGroupConfig(userId, groupJid, { blockedDomains: [...(cfg.blockedDomains || []), domain], linkGuard: true, enabled: true });
        await reply(`🚫 حُظر الدومين: *${domain}* — أي رابط منه يُحذف ويُحذّر صاحبه.`);
      } else if (parsed.key === "unblock-domain") {
        updateGroupConfig(userId, groupJid, { blockedDomains: (cfg.blockedDomains || []).filter((item) => item !== domain) });
        await reply(`✅ رُفع الحظر عن: *${domain}*`);
      } else {
        updateGroupConfig(userId, groupJid, { allowedDomains: [...(cfg.allowedDomains || []), domain], linkGuard: true, enabled: true });
        await reply(`🤍 أُضيف للدومينات المسموحة: *${domain}* — بعدها أي دومين آخر يُعتبر مخالفة.`);
      }
      return { handled: true };
    }
    case "domains": {
      await reply([
        "🌐 *دومينات الحماية*",
        `🚫 محظورة: ${(cfg.blockedDomains || []).length ? cfg.blockedDomains.join(" · ") : "لا يوجد"}`,
        `🤍 مسموحة: ${(cfg.allowedDomains || []).length ? cfg.allowedDomains.join(" · ") : "لا يوجد (كل الروابط ممنوعة بحسب منع الروابط)"}`,
      ].join("\n"));
      return { handled: true };
    }
    case "kicked": {
      const rows = listKicked(userId, groupJid).slice(0, 15);
      if (!rows.length) { await reply("🚪 سجل المطرودين فاضي."); return { handled: true }; }
      const body = rows.map((row, index) => `${index + 1}. ${row.name || mentionText(row.jid)} — ${row.reason}${row.count ? ` (${row.count} تحذير)` : ""}`).join("\n");
      await reply(`🚪 *آخر المطرودين*\n\n${body}`);
      return { handled: true };
    }
    default:
      return { handled: false };
  }
}

// ═══ [WELCOME-BATCH] ترحيب واحد لكل الأعضاء الجدد: انتظار 10 ثوانٍ + 5 ثوانٍ لكل موجة جديدة ═══
const WELCOME_FIRST_DELAY_MS = 10_000;
const WELCOME_EXTRA_DELAY_MS = 5_000;
const welcomeQueue = new Map();

function welcomeKey(userId, groupJid) {
  return `${userId}:${groupJid}`;
}

function armWelcomeTimer(entry, delay) {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    void flushWelcome(entry).catch(() => { });
  }, delay);
  if (typeof entry.timer.unref === "function") entry.timer.unref();
}

function enqueueWelcome({ userId, sock, groupJid, memberJid, logger }) {
  const key = welcomeKey(userId, groupJid);
  let entry = welcomeQueue.get(key);
  if (!entry) {
    entry = { userId, sock, groupJid, members: new Set(), seen: 0, timer: null, logger };
    welcomeQueue.set(key, entry);
    entry.seen = 0;
  }
  entry.sock = sock;
  entry.members.add(memberJid);
  // أول عضو يبدأ العدّاد 10 ثوانٍ، وأي عضو جديد أثناء الانتظار يمدّد 5 ثوانٍ إضافية
  armWelcomeTimer(entry, entry.members.size === 1 ? WELCOME_FIRST_DELAY_MS : WELCOME_EXTRA_DELAY_MS);
  try { logger?.info?.({ groupJid, pending: entry.members.size }, "[GROUP-GUARD] عضو جديد في قائمة انتظار الترحيب"); } catch { }
}

async function flushWelcome(entry) {
  const members = [...entry.members];
  // لو وصل أعضاء جدد بعد آخر فحص: لا ترسل الآن، انتظر 5 ثوانٍ أخرى
  if (members.length > entry.seen) {
    entry.seen = members.length;
    armWelcomeTimer(entry, WELCOME_EXTRA_DELAY_MS);
    return;
  }
  welcomeQueue.delete(welcomeKey(entry.userId, entry.groupJid));
  if (!members.length) return;
  await sendWelcomeMessage({ userId: entry.userId, sock: entry.sock, groupJid: entry.groupJid, members, logger: entry.logger });
}

export async function sendWelcomeMessage({ userId, sock, groupJid, members, logger }) {
  const cfg = getGroupConfig(userId, groupJid);
  const raw = (members || []).filter(Boolean);
  const list = [];
  for (const jid of raw) {
    const resolved = await resolveMentionJid(sock, groupJid, jid).catch(() => jid);
    if (resolved && !list.includes(resolved)) list.push(resolved);
  }
  if (!list.length) return { sent: false };
  const caption = renderMentionsAll(cfg.welcome?.text || "أهلاً وسهلاً @nem", list);
  const cardFile = cfg.cards.welcome || cfg.cards.join;
  try {
    if (cfg.welcome?.card) await sendCard(sock, groupJid, cardFile, caption, list);
    else await sock.sendMessage(groupJid, { text: caption }, { mentions: list });
    try { logger?.info?.({ groupJid, count: list.length }, "[GROUP-GUARD] أُرسل ترحيب واحد للمجموعة"); } catch { }
    return { sent: true, count: list.length };
  } catch (error) {
    try { logger?.warn?.({ err: String(error?.message || error).slice(0, 160) }, "[GROUP-GUARD] فشل إرسال الترحيب"); } catch { }
    return { sent: false, error: String(error?.message || error) };
  }
}

/** يُستخدم من زر «ترحيب تجريبي» في الواجهة */
export async function sendWelcomePreview({ userId, sock, groupJid, memberJids, logger }) {
  return sendWelcomeMessage({ userId, sock, groupJid, members: memberJids, logger });
}

export async function handleParticipants({ userId, sock, event, logger }) {
  const groupJid = event?.id || event?.jid || event?.chatId || event?.groupId;
  if (!String(groupJid || "").endsWith("@g.us")) return { handled: false };
  const cfg = getGroupConfig(userId, groupJid);
  const action = String(event?.action || event?.type || "").toLowerCase();
  const participants = Array.isArray(event?.participants)
    ? event.participants
    : (event?.participant ? [event.participant] : []);
  // [PARTICIPANT-SHAPE] الأعضاء قد يكونون كائنات أو نصوصاً — نوحّدها هنا
  const normalized = participants.map((entry) => ({ jid: participantJid(entry), name: participantName(entry) })).filter((row) => row.jid);
  const state = getState(userId);
  const stats = ensureStats(state, groupJid);
  stats.lastEventAt = Date.now();
  stats.lastAction = action;
  persist(userId);
  try {
    logger?.info?.({ groupJid, action, count: normalized.length, sample: normalized[0]?.jid }, "[GROUP-GUARD] حدث أعضاء المجموعة");
  } catch { }
  if (!normalized.length) return { handled: false };

  const isAdd = ["add", "invite", "joined", "link_join", "linked_group_join", "accept"].includes(action);
  const isRemove = ["remove", "leave", "left", "kick", "kicked"].includes(action);
  if (!isAdd && !isRemove) return { handled: true, action };

  let welcomed = 0;
  let farewell = 0;

  for (const row of normalized) {
    try {
      const memberMention = await mentionFor(sock, groupJid, row.jid);
      const resolvedJid = memberMention.jid || row.jid;
      if (isAdd) {
        stats.joins = (Number(stats.joins) || 0) + 1;
        // [WARN-PERSIST] المخالفات تبقى محفوظة حتى لو خرج وعاد — لا تُصفَّر تلقائياً
        const previous = warningCount(userId, groupJid, resolvedJid) || warningCount(userId, groupJid, jidOf(row.jid));
        if (previous > 0) {
          await sock.sendMessage(groupJid, {
            text: `⚠️ ${memberMention.token} لاحظنا عودتك للمجموعة ولديك *${previous}* مخالفة سابقة مسجّلة (الحد ${cfg.maxWarnings}).\nالمخالفات محفوظة ولا تُصفَّر إلا بإدارة المجموعة — تجنّب تكرار المخالفة حتى لا يتم طردك.`,
          }, { mentions: memberMention.mentions }).catch(() => { });
          continue; // لا نرسل رسالة ترحيب لمن لديه مخالفات سابقة
        }
        if (!cfg.welcome?.enabled) continue;
        enqueueWelcome({ userId, sock, groupJid, memberJid: resolvedJid, logger });
        welcomed++;
      } else {
        stats.leaves = (Number(stats.leaves) || 0) + 1;
        // [WARN-PERSIST] لا نمسح المخالفات عند الخروج
        if (!cfg.goodbye?.enabled) continue;
        const caption = renderMentions(cfg.goodbye.text || "إلى اللقاء @nem", resolvedJid);
        if (cfg.goodbye?.card) await sendCard(sock, groupJid, cfg.cards.leave, caption, memberMention.mentions);
        else await sock.sendMessage(groupJid, { text: caption }, { mentions: memberMention.mentions }).catch(() => { });
        farewell++;
      }
    } catch (error) {
      try { logger?.warn?.({ err: String(error?.message || error).slice(0, 160), groupJid }, "[GROUP-GUARD] تعذر معالجة عضو في حدث المجموعة"); } catch { }
    }
  }
  persist(userId);
  return { handled: true, action, welcomed, farewell, total: normalized.length };
}

/** [WELCOME-QUEUE] عدد المنتظرين في قائمة الترحيب — للاختبار والتشخيص */
export function welcomeQueueSize(userId, groupJid) {
  const entry = welcomeQueue.get(welcomeKey(userId, groupJid));
  return entry ? entry.members.size : 0;
}

export function clearWelcomeQueue(userId, groupJid) {
  const key = welcomeKey(userId, groupJid);
  const entry = welcomeQueue.get(key);
  if (entry) { try { clearTimeout(entry.timer); } catch { } welcomeQueue.delete(key); }
}

// ═══ [MEMORY-HYGIENE] تنظيف ذاكرة الحماية: خرائط النشاط والتخزين المؤقت ═══
const GUARD_LIMITS = { floods: 4000, texts: 4000, participants: 300, socketsPerUser: 6 };

export function pruneGuardMemory(now = Date.now()) {
  let removed = 0;
  for (const [key, hits] of floodWindows) {
    const fresh = Array.isArray(hits) ? hits.filter((at) => now - at < 120_000) : [];
    if (!fresh.length) { floodWindows.delete(key); removed++; }
    else floodWindows.set(key, fresh);
  }
  while (floodWindows.size > GUARD_LIMITS.floods) { floodWindows.delete(floodWindows.keys().next().value); removed++; }

  for (const [key, row] of lastSeenText) {
    if (!row || now - (Number(row.at) || 0) > 30 * 60_000) { lastSeenText.delete(key); removed++; }
  }
  while (lastSeenText.size > GUARD_LIMITS.texts) { lastSeenText.delete(lastSeenText.keys().next().value); removed++; }

  for (const [key, row] of participantsCache) {
    if (!row || now - (Number(row.at) || 0) > 5 * 60_000) { participantsCache.delete(key); removed++; }
  }
  while (participantsCache.size > GUARD_LIMITS.participants) { participantsCache.delete(participantsCache.keys().next().value); removed++; }

  for (const [userId, set] of guardSockets) {
    for (const sock of set) {
      const state = sock?.ws?.readyState;
      if (!sock || state === 2 || state === 3) { set.delete(sock); removed++; }
    }
    while (set.size > GUARD_LIMITS.socketsPerUser) { set.delete(set.values().next().value); removed++; }
    if (!set.size) guardSockets.delete(userId);
  }
  return removed;
}

export function guardMemoryStats() {
  return {
    usersInMemory: store.size,
    floodWindows: floodWindows.size,
    lastTexts: lastSeenText.size,
    participantsCaches: participantsCache.size,
    pendingKicks: pendingKicks.size,
    welcomeQueues: welcomeQueue.size,
    sockets: [...guardSockets.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

let memoryHygieneTimer = null;
function startMemoryHygiene() {
  if (memoryHygieneTimer) return;
  memoryHygieneTimer = setInterval(() => {
    try {
      const removed = pruneGuardMemory();
      if (removed > 0) {
        try { console.info?.(`[GROUP-GUARD] [MEMORY-HYGIENE] حُذف ${removed} عنصراً من ذاكرة الحماية`); } catch { }
      }
    } catch { }
  }, 5 * 60_000);
  if (typeof memoryHygieneTimer.unref === "function") memoryHygieneTimer.unref();
}

// ═══ [LEVEL-5] التقرير اليومي التلقائي ═══
const guardSockets = new Map(); // userId -> Set(sock)
let dailyReportTimer = null;

function registerGuardSocket(userId, sock) {
  const key = String(userId);
  const set = guardSockets.get(key) || new Set();
  set.add(sock);
  guardSockets.set(key, set);
  startMemoryHygiene();
  if (!dailyReportTimer) {
    dailyReportTimer = setInterval(() => { void runDailyReports(); }, 60_000);
    if (typeof dailyReportTimer.unref === "function") dailyReportTimer.unref();
  }
}

/** إزالة سوكت مفصول من قائمة التقارير اليومية حتى لا يبقى مرجع قوي له. */
export function detachGroupGuard({ userId, sock } = {}) {
  if (!sock) return false;
  let removed = false;
  const wanted = userId == null ? null : String(userId);
  const keys = wanted == null ? [...guardSockets.keys()] : [wanted];
  for (const key of keys) {
    const set = guardSockets.get(key);
    if (!set) continue;
    if (set.delete(sock)) removed = true;
    if (!set.size) guardSockets.delete(key);
  }
  const byUser = guardListeners.get(sock);
  if (byUser) {
    for (const [key, listeners] of [...byUser.entries()]) {
      if (wanted != null && key !== wanted) continue;
      for (const [event, listener] of listeners || []) {
        try { sock.ev?.off?.(event, listener); } catch { }
      }
      byUser.delete(key);
      const set = attached.get(sock);
      if (set) {
        set.delete(key);
        if (!set.size) attached.delete(sock);
      }
      removed = true;
    }
    if (!byUser.size) guardListeners.delete(sock);
  } else if (wanted != null) {
    const set = attached.get(sock);
    if (set?.delete(wanted)) removed = true;
    if (set && !set.size) attached.delete(sock);
  }
  if (!guardSockets.size && dailyReportTimer) {
    try { clearInterval(dailyReportTimer); } catch { }
    dailyReportTimer = null;
  }
  return removed;
}

/** قرار الإرسال: مفعّل + الساعة الآن + لم يُرسل اليوم */
export function shouldSendDailyReport(cfg, now = new Date(), lastReportDay = "") {
  if (!cfg?.dailyReport) return false;
  const hour = Math.max(0, Math.min(23, Number(cfg.dailyReportHour) || 0));
  if (now.getHours() !== hour) return false;
  return String(lastReportDay || "") !== dayKey();
}

export function buildDailyReportText(stats, cfg) {
  const top = Object.entries(stats?.byReason || {})
    .map(([reason, count]) => ({ reason, count: Number(count) || 0 }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);
  const labels = {
    link: "روابط", word: "كلمات ممنوعة", sticker: "ملصقات", image: "صور", audio: "صوت",
    flood: "إغراق", repeat: "تكرار", bannerBlocked: "دومين محظور", blockedDomain: "دومين محظور",
    notAllowedDomain: "دومين غير مسموح", manual: "تحذير يدوي",
  };
  const lines = [
    "📊 *تقرير الحماية اليومي*",
    `🗑 حذف: ${Number(stats?.deleted) || 0} · ⚠️ تحذير: ${Number(stats?.warned) || 0} · 🚪 طرد: ${Number(stats?.kicked) || 0}`,
    `📥 دخول: ${Number(stats?.joins) || 0} · 📤 خروج: ${Number(stats?.leaves) || 0}`,
  ];
  if (top.length) lines.push("", "🔥 أكثر المخالفات:", ...top.map((row, index) => `${index + 1}. ${labels[row.reason] || row.reason} — ${row.count}`));
  lines.push("", `⚙️ الحد ${cfg?.maxWarnings || 3} تحذيرات · الطرد بعد ${cfg?.kickDelaySec ?? 30} ثانية`);
  return lines.join("\n");
}

async function runDailyReports() {
  const now = new Date();
  for (const [userId, sockets] of guardSockets.entries()) {
    let state;
    try { state = getState(userId); } catch { continue; }
    const groupIds = Object.keys(state.groups || {});
    if (!groupIds.length) continue;
    const sock = [...sockets].at(-1);
    if (!sock) continue;
    for (const groupJid of groupIds) {
      let cfg;
      try { cfg = getGroupConfig(userId, groupJid); } catch { continue; }
      const stats = ensureStats(state, groupJid);
      if (!shouldSendDailyReport(cfg, now, stats.reportDay)) continue;
      try {
        await sock.sendMessage(groupJid, { text: buildDailyReportText(stats, cfg) });
        stats.reportDay = dayKey();
        persist(userId);
      } catch { }
    }
  }
}

const attached = new WeakMap();
const guardListeners = new WeakMap(); // sock -> Map(userId -> [[event, listener]])

/** [v8.97.7] ذاكرة أوامر نُفِّذت حديثاً — منع التكرار عند إعادة إرسال الأحداث */
const _recentCommands = new Map();

export function attachGroupGuard({ userId, sock, logger }) {
  if (!sock?.ev?.on) return;
  const existing = attached.get(sock) || new Set();
  if (existing.has(String(userId))) return;
  existing.add(String(userId));
  attached.set(sock, existing);
  registerGuardSocket(userId, sock);
  const listeners = [];
  const on = (event, listener) => {
    sock.ev.on(event, listener);
    listeners.push([event, listener]);
  };
  const byUser = guardListeners.get(sock) || new Map();
  byUser.set(String(userId), listeners);
  guardListeners.set(sock, byUser);

  // [v8.97.7] ⚠️ تصحيح مهم — كنتُ مخطئاً في v8.97.3:
  // كتبت هنا «أوامر المالك دائماً notify» ورفضت كل `append`. هذا غير صحيح:
  // واتساب يوسم رسائل المالك الجديدة (خصوصاً بعد إعادة الربط أو من الجهاز
  // المرتبط) بـ `append` أيضاً. والنتيجة كانت **أسوأ** من الأصل:
  //   • msg-pipeline (بعد v8.97.6) صار يوجّه أوامر المالك (commands=71 ✅)
  //   • group-guard هنا يرفضها (`append`) ⇒ لا ردّ ولا تنفيذ ⇒ «البوت يرسل ولا يستلم»
  // القاعدة الصحيحة: `notify` (كل الرسائل) + `append` **بشرط fromMe** فقط.
  // هذا يمنع المعالجة الثقيلة لتاريخ المحادثات القديم، ويُبقي أوامرك تعمل.
  on("messages.upsert", (event) => {
    const _evType = event?.type || "notify";
    const _msgs = event?.messages || [];
    const _hasOwn = _msgs.some((m) => m?.key?.fromMe === true);
    if (_evType !== "notify" && !_hasOwn) return;
    for (const message of _msgs) {
      // في دفعات append نقبل ما صدر من حساب البوت فقط
      if (_evType !== "notify" && message?.key?.fromMe !== true) continue;
      const groupJid = message?.key?.remoteJid;
      if (!groupJid?.endsWith("@g.us")) continue;
      const msg = message.message || {};
      const text = msg.conversation || msg.extendedTextMessage?.text || msg.imageMessage?.caption || msg.videoMessage?.caption || "";
      let selectedCode = "";
      try { selectedCode = extractInteractiveResponseId(message) || ""; } catch { }
      if (!selectedCode) {
        selectedCode = msg.listResponseMessage?.singleSelectReply?.selectedRowId
          || msg.buttonsResponseMessage?.selectedButtonId
          || msg.templateButtonReplyMessage?.selectedId
          || "";
      }
      void (async () => {
        try {
          // [GROUP-GUARD] ضغط زر من قائمة الأكواد يرسل وصف الأمر وطريقة استخدامه
          if (String(selectedCode).startsWith("gcmd:")) {
            const key = String(selectedCode).slice(5);
            const command = COMMANDS.find((item) => item.key === key);
            if (command) {
              await sock.sendMessage(groupJid, {
                text: `*${command.usage}*\n\n${command.description}\n\n${command.adminOnly ? "🔒 يحتاج أن يكون البوت مشرفاً في المجموعة." : "✅ متاح للجميع، لكنه يعمل بأمرك أنت فقط."}`,
              }).catch(() => { });
            }
            return;
          }
          if (message.key?.fromMe && text.startsWith(".")) {
            // [v8.97.7] 🛡️ منع التنفيذ المزدوج: واتساب يعيد إرسال نفس الحدث بعد
            // إعادة الربط (رأينا commands تتجاوز received بـ 131%). بلا حماية
            // يُنفَّذ الأمر مرتين ⇒ حذف مضاعف/طرد مكرر. مفتاح = معرّف الرسالة.
            const _cmdKey = `${userId}|${groupJid}|${message.key?.id || ""}`;
            const _now = Date.now();
            const _seen = _recentCommands.get(_cmdKey);
            if (_seen && _now - _seen < 10 * 60 * 1000) {
              return; // نُفِّذ خلال آخر 10 دقائق — تجاهل التكرار
            }
            _recentCommands.set(_cmdKey, _now);
            if (_recentCommands.size > 500) {
              const _cut = _now - 10 * 60 * 1000;
              for (const [k, t] of _recentCommands) if (t < _cut) _recentCommands.delete(k);
              if (_recentCommands.size > 800) _recentCommands.clear();
            }
            await handleCommand({ userId, sock, message, text });
            return;
          }
          const cfg = getGroupConfig(userId, groupJid);
          // [REACTION-GUARD v8.21.0] التفاعل يُعالج قبل بقية الحمايات
          try {
            const rg = await handleReactionGuard({ userId, sock, message, cfg, logger });
            if (rg?.handled) return;
          } catch (error) {
            try { logger?.warn?.({ err: String(error?.message || error).slice(0, 160) }, "[REACTION-GUARD] فشل المعالجة"); } catch { }
          }
          await handleModeration({ userId, sock, message, cfg });
        } catch (error) {
          logger?.warn?.({ err: String(error?.message || error).slice(0, 200) }, "[GROUP-GUARD] فشل تنفيذ الحماية");
        }
      })();
    }
  });

  on("group-participants.update", (event) => {
    void handleParticipants({ userId, sock, event, logger }).catch((error) => {
      try { logger?.warn?.({ err: String(error?.message || error).slice(0, 160) }, "[GROUP-GUARD] فشل معالجة حدث الأعضاء"); } catch { }
    });
  });
}
