// services/developer/settings-backup.mjs
// ────────────────────────────────────────────────────────────────
// [SETTINGS-BACKUP] نسخة احتياطية من *إعدادات* المستخدمين فقط:
//   • الردود التلقائية
//   • قسم الرسائل (msgSettings / القوالب / الردود السريعة)
//   • الذكاء الاصطناعي (النموذج، البرومبت، الحرارة، الكلمات الممنوعة)
//   • قسم رسائلي (أوامر ومفاتيح التشغيل لكل رقم — بلا أرقام)
//   • حماية المجموعات وإعداداتها (أعلام ونصوص وقوائم فقط)
//
// ما لا يُرفع أبداً (بيانات شخصية/أسرار):
//   جلسات واتساب، creds.json، أرقام الهواتف، telegramChatId، مفاتيح الـAPI،
//   قوائم الأعضاء، التحذيرات، قوائم الطرد، سجلات الحالات والرسائل.
// كل شيء يمرّ عبر `scrub()` كطبقة ثانية حتى لو أضاف البوت حقلاً جديداً لاحقاً.
import { createHash } from "node:crypto";

export const BACKUP_FORMAT = "fw-settings-backup";
export const BACKUP_VERSION = 1;
export const MAX_SNAPSHOT_BYTES = 800 * 1024;

// [v8.87.0] توسيع التغطية: 8 أقسام ⇒ 16 (انظر backup-areas.mjs)
import { EXTRA_AREAS, buildExtraRow, countExtraRow } from "./backup-areas.mjs";

export const AREAS = Object.freeze({
  replies: "الردود التلقائية",
  messages: "قسم الرسائل",
  ai: "الذكاء الاصطناعي",
  myMsgs: "قسم رسائلي",
  groupGuard: "حماية وإعدادات المجموعات",
  forwarding: "قواعد ومصادر التحويل بين واتساب",
  autoJoin: "إعدادات الانضمام التلقائي للمجموعات",
  persons: "الأشخاص المعروفون وسياسة الأشخاص والتشغيلية",
  ...EXTRA_AREAS,
});

export const ALL_AREAS = Object.freeze(Object.keys(AREAS));

/** مفاتيح تُعدّ سرّاً أو شخصية — تُحذف دائماً */
export const SENSITIVE_KEY = /(api[_-]?key|apikey|token|secret|password|passwd|credential|creds|session|auth|otp|pin|cookie|private[_-]?key|nvidiaKey)/i;

/** حقول المستخدم المسموح تصديرها لكل قسم */
export const USER_FIELDS = Object.freeze({
  messages: ["msgSettings", "msgTemplates", "quickReplies"],
  ai: ["aiSystemPrompt", "aiTemperature", "aiMaxTokens", "aiBlacklist", "nvidiaModel"],
  autoJoin: ["waAutoJoin"],
  persons: ["knownWaPeople", "unknownPersonPolicy"],
});

/** حقول لا تُصدَّر إطلاقاً من كائن المستخدم */
export const NEVER_EXPORT = Object.freeze([
  "whatsappNumbers", "telegramChatId", "sessionId", "sessions", "waSessions",
  "profilePicture", "firstName", "lastName", "username", "phone", "phoneNumber",
  "callLog", "messageStats", "aiStats",
  "pointsLog", "referralCode",
  /* قوائم أعضاء/أرقام أو سجلات مخالفات — بيانات شخصية لا تُصدَّر */
  "whitelist", "members", "participants", "warnings", "kicked", "kickedLog",
  "ownerUid", "sourceNumber", "phoneNumber", "targetNumber", "targetNumbers", "phoneNumbers",
  "number", "numbers", "recipient", "recipients", "recipientNumber", "recipientNumbers",
  "contactNumber", "contactNumbers", "mobile", "mobiles", "waNumber", "waNumbers",
  "fromNumber", "toNumber", "sourcePhone", "destinationPhone",
  // invite codes and the daily counter are runtime state, not portable settings
  "seenCodes", "seenCodeKeys", "usedToday", "dayKey", "inviteCode", "inviteCodes", "joinCode", "joinCodes",
]);
const NEVER_EXPORT_KEYS = new Set(NEVER_EXPORT.map((key) => key.toLowerCase()));

const MAX_DEPTH = 8;

/** تنظيف عميق: يحذف المفاتيح الحساسة، يمنع prototype pollution، ويحدّ العمق والأحجام */
export function scrub(value, depth = 0) {
  if (depth > MAX_DEPTH) return undefined;
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > 8000 ? value.slice(0, 8000) : value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 500).map((item) => scrub(item, depth + 1)).filter((item) => item !== undefined);
  }
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (SENSITIVE_KEY.test(key)) continue;
      if (NEVER_EXPORT_KEYS.has(String(key).toLowerCase())) continue;
      const clean = scrub(item, depth + 1);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  return undefined;
}

function pick(source, fields) {
  const out = {};
  if (!source || typeof source !== "object") return out;
  for (const field of fields) {
    if (source[field] === undefined) continue;
    const clean = scrub(source[field]);
    if (clean !== undefined) out[field] = clean;
  }
  return out;
}

function portableAutoJoin(value) {
  const clean = scrub(value);
  if (!clean || typeof clean !== "object" || Array.isArray(clean)) return null;
  const out = {};
  if (typeof clean.enabled === "boolean") out.enabled = clean.enabled;
  if (clean.dailyLimit !== undefined) {
    const limit = Math.max(0, Math.min(100, Math.trunc(Number(clean.dailyLimit) || 0)));
    out.dailyLimit = limit;
  }
  if (clean.memberThreshold !== undefined) {
    out.memberThreshold = Math.max(0, Math.min(100000, Math.trunc(Number(clean.memberThreshold) || 0)));
  }
  for (const key of ["requireJoinRequest", "notifyTelegram"]) {
    if (typeof clean[key] === "boolean") out[key] = clean[key];
  }
  // dayKey, usedToday and invite-code state are deliberately omitted: they
  // are runtime counters/state and must never cross a backup boundary.
  return Object.keys(out).length ? out : null;
}

/** الأشخاص: نُصدّر JID/الاسم وسياسة الرد فقط، لا جلسات ولا رسائل ولا عدادات. */
function portablePersons(value) {
  const source = Array.isArray(value) ? { people: value } : value;
  const clean = scrub(source);
  if (!clean || typeof clean !== "object" || Array.isArray(clean)) return null;
  const rawPeople = Array.isArray(clean.people) ? clean.people : Array.isArray(clean.knownWaPeople) ? clean.knownWaPeople : [];
  const people = rawPeople.map((person) => {
    const jid = String(person?.jid || person?.id || "").trim();
    if (!/@(?:s\.whatsapp\.net|lid)$/i.test(jid)) return null;
    const row = { jid };
    if (person?.name) row.name = String(person.name).slice(0, 160);
    return row;
  }).filter(Boolean).slice(0, 1000);
  const policySource = clean.policy || clean.unknownPersonPolicy;
  const policy = {};
  if (policySource && typeof policySource === "object") {
    for (const key of ["blockUnknownAutoReplies", "blockUnknownWaToTelegram", "unknownReplyTarget"]) {
      if (policySource[key] !== undefined) policy[key] = policySource[key];
    }
  }
  const operational = portableOperational(source?.operational);
  if (!people.length && !Object.keys(policy).length && !operational) return null;
  return {
    people,
    ...(Object.keys(policy).length ? { policy } : {}),
    ...(operational ? { operational } : {}),
  };
}

function portablePrivateJid(value) {
  const jid = String(value || '').trim();
  return /@(s\.whatsapp\.net|lid)$/i.test(jid) ? jid.slice(0, 180) : '';
}

/**
 * التشغيلية ليست سجلاً للرسائل: نحتفظ فقط بتفضيلات الشخص وعدادات الردود
 * وتعريفات الـrelay التي تشير إلى JID واتساب. القوائم المخصصة المعتمدة على
 * أرقام الهاتف لا تُنقل، لأنها ليست قابلة للنقل بأمان بين الحسابات.
 * الجلسات، الرسائل المؤقتة، والكاش الحي لا تدخل هذا القسم حتى لو مرّرها
 * مستدعٍ جديد بالخطأ.
 */
function portableOperational(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};

  const settings = {};
  const rawSettings = value.personSettings && typeof value.personSettings === 'object' ? value.personSettings : {};
  for (const [rawJid, raw] of Object.entries(rawSettings).slice(0, 1000)) {
    const jid = portablePrivateJid(rawJid);
    if (!jid || !raw || typeof raw !== 'object') continue;
    const next = {};
    for (const key of ['autoReply', 'autoEmoji', 'blocked', 'notify']) {
      if (typeof raw[key] === 'boolean') next[key] = raw[key];
    }
    for (const key of ['autoReplyText', 'emojiChar']) {
      if (raw[key] !== undefined) next[key] = String(raw[key]).slice(0, 2000);
    }
    if (raw.forwardTo !== undefined && raw.forwardTo !== null) {
      // Bare phone numbers are intentionally dropped. A private JID may be
      // retained as an opaque WhatsApp routing identifier.
      const target = portablePrivateJid(raw.forwardTo);
      if (target) next.forwardTo = target;
    }
    if (Object.keys(next).length) settings[jid] = next;
  }
  if (Object.keys(settings).length) out.personSettings = settings;

  const stats = {};
  const rawStats = value.replyStats && typeof value.replyStats === 'object' ? value.replyStats : {};
  for (const [replyId, count] of Object.entries(rawStats).slice(0, 5000)) {
    const n = Math.max(0, Math.min(1000000000, Math.trunc(Number(count) || 0)));
    if (replyId && n) stats[String(replyId).slice(0, 200)] = n;
  }
  if (Object.keys(stats).length) out.replyStats = stats;

  const relays = [];
  for (const raw of Array.isArray(value.bridgeRelays) ? value.bridgeRelays.slice(0, 200) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const relay = {};
    if (['gg', 'gp', 'pg'].includes(String(raw.type))) relay.type = String(raw.type);
    for (const key of ['src', 'dst']) {
      const safe = portableChatId(raw[key]);
      if (safe) relay[key] = safe;
    }
    if (Array.isArray(raw.targets)) relay.targets = raw.targets
      .map((target) => portablePrivateJid(target))
      .filter(Boolean)
      .slice(0, 100);
    if (typeof raw.active === 'boolean') relay.active = raw.active;
    if (relay.type && relay.src && (relay.dst || relay.targets?.length)) relays.push(relay);
  }
  if (relays.length) out.bridgeRelays = relays;

  // customContactLists are bare recipient phone numbers in the live store.
  // Do not copy or reconstruct them in a portable backup.

  const bulk = value.bulkStats && typeof value.bulkStats === 'object' ? value.bulkStats : null;
  if (bulk) {
    const cleanBulk = {};
    for (const key of ['sent', 'failed', 'total']) {
      const n = Math.max(0, Math.min(1000000000, Math.trunc(Number(bulk[key]) || 0)));
      if (n) cleanBulk[key] = n;
    }
    if (Object.keys(cleanBulk).length) out.bulkStats = cleanBulk;
  }
  return Object.keys(out).length ? out : null;
}

function portableChatId(value, kind = 'any') {
  const jid = String(value || '').trim();
  const patterns = {
    any: /@(g\.us|newsletter|s\.whatsapp\.net|lid)$/i,
    group: /@g\.us$/i,
    channel: /@newsletter$/i,
  };
  return patterns[kind].test(jid) ? jid.slice(0, 180) : '';
}

/** مصادر التحويل: نسمح فقط ببيانات route metadata، لا owner/session/runtime. */
function portableForwarding(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rules = [];
  for (const raw of Array.isArray(value.rules) ? value.rules.slice(0, 1000) : []) {
    const routeText = `${raw?.transport || ''} ${raw?.platform || ''} ${raw?.destinationType || ''} ${raw?.destination || ''}`.toLowerCase();
    if (/(telegram|(^|:)tg(?::|$)|@tg(?:$|\b))/.test(routeText)) continue;
    const sources = Array.isArray(raw?.sources) ? raw.sources.map((id) => portableChatId(id)).filter(Boolean).slice(0, 100) : [];
    // [FIX-BACKUP v8.92.2] 🐞 الكود الحقيقي يكتب **`destinations`** (مصفوفة،
    // v8.85.0 متعدد الوجهات) ويكتب `destination` كحقل توافق فقط. هنا كان
    // يُقرأ `destination` وحده ⇒ أي قاعدة متعددة الوجهات أو مكتوبة بالشكل
    // الحديث تُسقَط بصمت من **كل** نسخة احتياطية. نقرأ الاثنين.
    const destList = (Array.isArray(raw?.destinations) && raw.destinations.length
      ? raw.destinations
      : (raw?.destination ? [raw.destination] : []))
      .map((id) => portableChatId(id)).filter(Boolean).slice(0, 50);
    const destination = destList[0];
    if (!sources.length || !destination) continue;
    const needsNumberBinding = raw?.needsNumberBinding === true
      || Boolean(String(raw?.sourceNumber || '').trim());
    const rule = {
      name: String(raw?.name || '').slice(0, 200), sources, destination,
      ...(destList.length > 1 ? { destinations: destList } : {}),
      blockLinks: !!raw?.blockLinks, blockImages: !!raw?.blockImages,
      blockVideos: !!raw?.blockVideos, blockAudios: !!raw?.blockAudios,
      noForward: !!raw?.noForward,
      // A rule that was tied to a WhatsApp number is restored disabled. The
      // owner must bind it to a live number in the forwarding UI; otherwise a
      // multi-number restore could route through the wrong account.
      enabled: needsNumberBinding ? false : raw?.enabled !== false,
      ...(needsNumberBinding ? { needsNumberBinding: true } : {}),
    };
    rules.push(rule);
  }
  const groups = (Array.isArray(value.groups) ? value.groups : []).slice(0, 2000).map((raw) => {
    const needsNumberBinding = raw?.needsNumberBinding === true
      || Boolean(String(raw?.phoneNumber || '').trim());
    return {
      id: portableChatId(raw?.id, 'group'),
      name: String(raw?.name || raw?.subject || '').slice(0, 200),
      members: Math.max(0, Math.min(1000000, Math.trunc(Number(raw?.members) || 0))),
      ...(needsNumberBinding ? { needsNumberBinding: true } : {}),
    };
  }).filter((row) => row.id);
  const channels = (Array.isArray(value.channels) ? value.channels : []).slice(0, 2000).map((raw) => {
    const needsNumberBinding = raw?.needsNumberBinding === true
      || Boolean(String(raw?.phoneNumber || '').trim());
    return {
      id: portableChatId(raw?.id, 'channel'),
      name: String(raw?.name || '').slice(0, 200),
      jid: portableChatId(raw?.jid || raw?.id, 'channel'),
      ...(needsNumberBinding ? { needsNumberBinding: true } : {}),
      description: String(raw?.description || '').slice(0, 500),
    };
  }).filter((row) => row.id);
  if (!rules.length && !groups.length && !channels.length) return null;
  return { ...(rules.length ? { rules } : {}), ...(groups.length ? { groups } : {}), ...(channels.length ? { channels } : {}) };
}

/** إعدادات «قسم رسائلي» لكل رقم — بلا أرقام: نأخذ الشرائح بترتيبها فقط */
export function myMsgsSlots(user) {
  const numbers = Array.isArray(user?.whatsappNumbers) ? user.whatsappNumbers : [];
  return numbers.map((entry, slot) => ({
    slot,
    settings: entry?.settings && typeof entry.settings === "object" ? scrub(entry.settings) : null,
  })).filter((row) => row.settings);
}

/** إحصاء عدد العناصر في النسخة */
export function countSnapshot(snapshot) {
  const users = Object.keys(snapshot?.users || {});
  let replies = 0, groups = 0, slots = 0, forwarding = 0, autoJoin = 0, persons = 0;
  let channels = 0, personSettings = 0, relays = 0, customContacts = 0;
  for (const row of Object.values(snapshot?.users || {})) {
    replies += Array.isArray(row?.replies) ? row.replies.length : 0;
    groups += row?.groupGuard ? Object.keys(row.groupGuard).length : 0;
    groups += Number(row?.forwarding?.groups?.length || 0);
    slots += Array.isArray(row?.myMsgs) ? row.myMsgs.length : 0;
    forwarding += Number(row?.forwarding?.rules?.length || 0);
    channels += Number(row?.forwarding?.channels?.length || 0);
    autoJoin += row?.autoJoin ? 1 : 0;
    persons += Array.isArray(row?.persons?.people) ? row.persons.people.length : 0;
    const operational = row?.operational || row?.persons?.operational;
    personSettings += operational?.personSettings ? Object.keys(operational.personSettings).length : 0;
    relays += Number(operational?.bridgeRelays?.length || 0);
    customContacts += Number(operational?.customContactLists?.length || 0);
  }
  const result = { users: users.length, replies, groups, myMsgsProfiles: slots };
  if (forwarding || channels || Object.values(snapshot?.users || {}).some((row) => row?.forwarding !== undefined)) result.forwardingRules = forwarding;
  if (channels || Object.values(snapshot?.users || {}).some((row) => row?.forwarding?.channels !== undefined)) result.forwardingChannels = channels;
  if (autoJoin || Object.values(snapshot?.users || {}).some((row) => row?.autoJoin !== undefined)) result.autoJoinUsers = autoJoin;
  if (persons || Object.values(snapshot?.users || {}).some((row) => row?.persons !== undefined)) result.knownPeople = persons;
  if (personSettings || relays || customContacts || Object.values(snapshot?.users || {}).some((row) => row?.operational !== undefined || row?.persons?.operational !== undefined)) {
    result.personSettings = personSettings;
    result.bridgeRelays = relays;
    result.customContacts = customContacts;
  }
  return result;
}

/**
 * يبني النسخة.
 * @param {{userIds:string[], getUser:Function, getReplies:Function, getGuard:Function, getForwarding?:Function, getAutoJoin?:Function, getPersons?:Function, getOperational?:Function, areas?:string[]}} input
 */
export function buildSnapshot({ userIds = [], getUser, getReplies, getGuard, getForwarding, getAutoJoin, getPersons, getOperational, areas = ALL_AREAS } = {}) {
  const selected = new Set(areas.filter((area) => ALL_AREAS.includes(area)));
  const users = {};
  for (const rawId of userIds) {
    const userId = String(rawId);
    if (!userId) continue;
    const user = typeof getUser === "function" ? getUser(userId) || {} : {};
    const row = {};

    if (selected.has("replies")) {
      const replies = typeof getReplies === "function" ? getReplies(userId) : [];
      const clean = Array.isArray(replies) ? scrub(replies) : [];
      if (clean.length) row.replies = clean;
    }
    if (selected.has("messages")) {
      const messages = pick(user, USER_FIELDS.messages);
      if (Object.keys(messages).length) row.messages = messages;
    }
    if (selected.has("ai")) {
      const ai = pick(user, USER_FIELDS.ai);
      if (Object.keys(ai).length) row.ai = ai;
    }
    if (selected.has("myMsgs")) {
      const slots = myMsgsSlots(user);
      if (slots.length) row.myMsgs = slots;
    }
    if (selected.has("groupGuard")) {
      const guard = typeof getGuard === "function" ? getGuard(userId) : null;
      if (guard && typeof guard === "object" && Object.keys(guard).length) row.groupGuard = scrub(guard);
    }
    if (selected.has("forwarding")) {
      const configured = typeof getForwarding === "function" ? getForwarding(userId) : null;
      const portable = portableForwarding(configured);
      if (portable) row.forwarding = portable;
    }
    if (selected.has("autoJoin")) {
      const configured = typeof getAutoJoin === "function" ? getAutoJoin(userId) : user.waAutoJoin;
      const portable = portableAutoJoin(configured);
      if (portable) row.autoJoin = portable;
    }
    if (selected.has("persons")) {
      const configured = typeof getPersons === "function" ? getPersons(userId) : {
        people: user.knownWaPeople,
        policy: user.unknownPersonPolicy,
      };
      const operational = typeof getOperational === "function" ? getOperational(userId) : {
        personSettings: user.personSettings,
        bulkStats: user.bulkStats,
      };
      const portable = portablePersons({ ...configured, operational });
      if (portable) row.persons = portable;
    }
    // [v8.87.0] الأقسام الجديدة: مجدولة · أسعار · جهات اتصال · منشورات
    // تلقائية · صور · بحث · كلمات محظورة · قوائم حماية
    const _extraWanted = ["scheduled", "prices", "contacts", "autopost", "imageTools", "search", "profanity", "guardLists"]
      .filter((a) => selected.has(a));
    if (_extraWanted.length) {
      const extra = buildExtraRow(user);
      for (const area of _extraWanted) {
        if (extra[area] != null) row[area] = extra[area];
      }
    }
    if (Object.keys(row).length) users[userId] = row;
  }
  const snapshot = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    areas: [...selected],
    counts: { users: Object.keys(users).length },
    users,
  };
  snapshot.counts = countSnapshot(snapshot);
  snapshot.checksum = checksum(snapshot);
  return snapshot;
}

/** بصمة للتحقق من سلامة الملف */
export function checksum(snapshot) {
  const clone = { ...snapshot };
  delete clone.checksum;
  return createHash("sha256").update(JSON.stringify(clone)).digest("hex").slice(0, 32);
}

/** يتحقق من صحة النسخة قبل الاستعادة */
export function validateSnapshot(raw) {
  const errors = [];
  let snapshot = raw;
  if (typeof raw === "string") {
    try { snapshot = JSON.parse(raw); } catch { return { ok: false, errors: ["الملف ليس JSON صالحاً"], snapshot: null }; }
  }
  if (!snapshot || typeof snapshot !== "object") return { ok: false, errors: ["النسخة فارغة أو غير صالحة"], snapshot: null };
  if (snapshot.format !== BACKUP_FORMAT) errors.push("الملف ليس نسخة إعدادات من هذا البوت");
  if (Number(snapshot.version) !== BACKUP_VERSION) errors.push(`إصدار النسخة غير مدعوم (${snapshot.version})`);
  if (!snapshot.users || typeof snapshot.users !== "object" || Array.isArray(snapshot.users)) errors.push("لا توجد بيانات مستخدمين");
  const bytes = Buffer.byteLength(JSON.stringify(snapshot));
  if (bytes > MAX_SNAPSHOT_BYTES * 4) errors.push("حجم النسخة كبير جداً");
  const requested = Array.isArray(snapshot.areas) ? snapshot.areas.filter((a) => ALL_AREAS.includes(a)) : [];
  if (!requested.length) errors.push("لا توجد أقسام صالحة في النسخة");
  if (errors.length) return { ok: false, errors, snapshot: null };
  return { ok: true, errors: [], snapshot, areas: requested, counts: countSnapshot(snapshot) };
}

/** يختار الأقسام المطلوبة من نسخة صالحة */
export function filterAreas(snapshot, areas) {
  const wanted = new Set((areas && areas.length ? areas : snapshot.areas || ALL_AREAS).filter((a) => ALL_AREAS.includes(a)));
  const users = {};
  for (const [userId, row] of Object.entries(snapshot.users || {})) {
    const picked = {};
    if (wanted.has("replies") && row?.replies) picked.replies = row.replies;
    if (wanted.has("messages") && row?.messages) picked.messages = row.messages;
    if (wanted.has("ai") && row?.ai) picked.ai = row.ai;
    if (wanted.has("myMsgs") && row?.myMsgs) picked.myMsgs = row.myMsgs;
    if (wanted.has("groupGuard") && row?.groupGuard) picked.groupGuard = row.groupGuard;
    if (wanted.has("forwarding") && row?.forwarding) picked.forwarding = row.forwarding;
    if (wanted.has("autoJoin") && row?.autoJoin) picked.autoJoin = row.autoJoin;
    if (wanted.has("persons") && row?.persons) picked.persons = row.persons;
    // [v8.87.0] الأقسام الجديدة — لا تُسقَط عند اختيار أقسام محددة.
    // قبلها كانت filterAreas تحتفظ بثمانية أقسام فقط، فأي قسم جديد يُمحى
    // بصمت بين الرفع والاستعادة (النسخة تُنشأ كاملة ثم تُفرَّغ).
    for (const area of ["scheduled", "prices", "contacts", "autopost", "imageTools", "search", "profanity", "guardLists"]) {
      if (wanted.has(area) && row?.[area]) picked[area] = row[area];
    }
    if (Object.keys(picked).length) users[userId] = picked;
  }
  return { ...snapshot, areas: [...wanted], users };
}

/**
 * يستعيد النسخة على البوت.
 * @param {object} snapshot
 * @param {{getUser:Function, saveUser:Function, setReplies?:Function, importGuard?:Function,
 *          importForwarding?:Function, saveAutoJoin?:Function, savePersons?:Function,
 *          saveOperational?:Function, areas?:string[], mode?:'merge'|'replace', onlyExistingUsers?:boolean}} deps
 */
export function restoreSnapshot(snapshot, {
  getUser,
  saveUser,
  getReplies,
  setReplies,
  importGuard,
  importForwarding,
  saveAutoJoin,
  savePersons,
  saveOperational,
  areas,
  mode = "merge",
  onlyExistingUsers = true,
} = {}) {
  const valid = validateSnapshot(snapshot);
  if (!valid.ok) throw Error(valid.errors.join(" · "));
  const scoped = filterAreas(valid.snapshot, areas);
  const report = { users: 0, replies: 0, messages: 0, ai: 0, myMsgs: 0, groups: 0, forwarding: 0, autoJoin: 0, persons: 0, operational: 0, skippedUsers: [], errors: [] };

  for (const [userId, row] of Object.entries(scoped.users || {})) {
    const user = typeof getUser === "function" ? getUser(userId) : null;
    if (!user || typeof user !== "object") {
      if (onlyExistingUsers) { report.skippedUsers.push(userId); continue; }
    }
    try {
      if (Array.isArray(row.replies) && typeof setReplies === "function") {
        const replies = scrub(row.replies);
        if (mode === "replace") setReplies(userId, replies);
        else {
          const current = typeof getReplies === "function" ? getReplies(userId) : [];
          setReplies(userId, mergeReplies(Array.isArray(current) ? current : [], replies));
        }
        report.replies += replies.length;
      }
      if (row.messages && typeof saveUser === "function") {
        const patch = {};
        for (const field of USER_FIELDS.messages) if (row.messages[field] !== undefined) patch[field] = row.messages[field];
        if (Object.keys(patch).length) { saveUser(userId, patch); report.messages++; }
      }
      if (row.ai && typeof saveUser === "function") {
        const patch = {};
        for (const field of USER_FIELDS.ai) if (row.ai[field] !== undefined) patch[field] = row.ai[field];
        if (Object.keys(patch).length) { saveUser(userId, patch); report.ai++; }
      }
      if (Array.isArray(row.myMsgs) && typeof saveUser === "function" && user) {
        const numbers = Array.isArray(user.whatsappNumbers) ? user.whatsappNumbers.map((n) => ({ ...n })) : [];
        let changed = 0;
        for (const slot of row.myMsgs) {
          const index = Number(slot?.slot);
          if (!Number.isInteger(index) || !numbers[index] || !slot.settings) continue;
          numbers[index] = { ...numbers[index], settings: { ...(numbers[index].settings || {}), ...scrub(slot.settings) } };
          changed++;
        }
        if (changed) { saveUser(userId, { whatsappNumbers: numbers }); report.myMsgs += changed; }
      }
      if (row.groupGuard && typeof importGuard === "function") {
        const result = importGuard(userId, row.groupGuard, { replace: mode === "replace" });
        report.groups += Number(result?.applied) || 0;
      }
      if (row.forwarding && typeof importForwarding === "function") {
        const result = importForwarding(userId, scrub(row.forwarding), { replace: mode === "replace" });
        report.forwarding += Number(result?.rules || result?.applied || 0);
      }
      if (row.autoJoin) {
        const portable = portableAutoJoin(row.autoJoin);
        if (portable && typeof saveAutoJoin === "function") {
          saveAutoJoin(userId, portable);
          report.autoJoin++;
        } else if (portable && typeof saveUser === "function") {
          saveUser(userId, { waAutoJoin: portable });
          report.autoJoin++;
        }
      }
      if (row.persons) {
        const portable = portablePersons(row.persons);
        if (portable && typeof savePersons === "function") {
          savePersons(userId, portable, { replace: mode === "replace" });
          report.persons += portable.people?.length || 0;
          if (portable.policy && typeof saveUser === "function") saveUser(userId, { unknownPersonPolicy: portable.policy });
          if (portable.operational && typeof saveOperational === "function") {
            saveOperational(userId, portable.operational, { replace: mode === "replace" });
            report.operational += Object.keys(portable.operational.personSettings || {}).length;
            report.operational += (portable.operational.bridgeRelays || []).length;
            report.operational += (portable.operational.customContactLists || []).length;
          }
        } else if (portable && typeof saveUser === "function") {
          saveUser(userId, {
            knownWaPeople: portable.people || [],
            ...(portable.policy ? { unknownPersonPolicy: portable.policy } : {}),
            ...(portable.operational ? { personSettings: portable.operational.personSettings || {} } : {}),
          });
          report.persons += portable.people?.length || 0;
          report.operational += Object.keys(portable.operational?.personSettings || {}).length;
          report.operational += (portable.operational?.bridgeRelays || []).length;
          report.operational += (portable.operational?.customContactLists || []).length;
        }
      }
      if (row.operational) {
        const portable = portableOperational(row.operational);
        if (portable && typeof saveOperational === "function") {
          saveOperational(userId, portable, { replace: mode === "replace" });
          report.operational += Object.keys(portable.personSettings || {}).length;
          report.operational += (portable.bridgeRelays || []).length;
          report.operational += (portable.customContactLists || []).length;
        } else if (portable && typeof saveUser === "function") {
          // Legacy fallback keeps only non-sensitive, user-owned operational
          // settings. It never writes sessions, pending messages, or caches.
          saveUser(userId, {
            personSettings: portable.personSettings || {},
            ...(portable.bulkStats ? { bulkStats: portable.bulkStats } : {}),
          });
          report.operational += Object.keys(portable.personSettings || {}).length;
        }
      }
      // [v8.87.0] استعادة الأقسام الجديدة — نفس نمط الدمج/الاستبدال
      // لا تُكتب أرقام ولا مستلمون: الاستعادة تحفظ الإعداد فقط.
      if (typeof saveUser === "function") {
        const _extraPatch = {};
        // [v8.87.0] الدمج: **الموجود يفوز** — لا نفقد إعداداً حالياً.
        // كان الترتيب معكوساً فتغلب قيمة النسخة على قيمة المستخدم.
        const _mergeMap = (cur, inc) => ({ ...inc, ...(cur && typeof cur === "object" ? cur : {}) });
        const _mergeArr = (cur, inc) => {
          const base = Array.isArray(cur) ? cur : [];
          const key = (x) => JSON.stringify(x);
          const seen = new Set(base.map(key));
          return [...base, ...inc.filter((x) => !seen.has(key(x)))];
        };
        if (Array.isArray(row.scheduled)) {
          _extraPatch.scheduledMessages = mode === "replace"
            ? row.scheduled
            : _mergeArr(user?.scheduledMessages, row.scheduled);
          report.scheduled = (report.scheduled || 0) + row.scheduled.length;
        }
        if (row.prices && typeof row.prices === "object") {
          _extraPatch.dynamicPrices = mode === "replace"
            ? { ...row.prices }
            : _mergeMap(user?.dynamicPrices, row.prices);
          report.prices = (report.prices || 0) + Object.keys(row.prices).length;
        }
        if (row.contacts && typeof row.contacts === "object") {
          _extraPatch.customContactLists = mode === "replace"
            ? row.contacts
            : _mergeMap(user?.customContactLists, row.contacts);
          report.contacts = (report.contacts || 0) + Object.keys(row.contacts).length;
        }
        if (Array.isArray(row.autopost)) {
          _extraPatch.autopost = mode === "replace"
            ? row.autopost
            : _mergeArr(user?.autopost, row.autopost);
          report.autopost = (report.autopost || 0) + row.autopost.length;
        }
        for (const area of ["imageTools", "search", "profanity", "guardLists"]) {
          if (row[area] && typeof row[area] === "object") {
            Object.assign(_extraPatch, row[area]);
            report[area] = (report[area] || 0) + Object.keys(row[area]).length;
          }
        }
        if (Object.keys(_extraPatch).length) saveUser(userId, _extraPatch);
      }
      report.users++;
    } catch (error) {
      report.errors.push(`${userId}: ${String(error?.message || error)}`);
    }
  }
  return report;
}

/** دمج الردود بلا تكرار (نفس المفتاح/النص) */
export function mergeReplies(current = [], incoming = []) {
  const seen = new Set();
  const key = (reply) => String(reply?.id || reply?.trigger || reply?.keyword || reply?.text || "").trim().toLowerCase();
  for (const reply of current) seen.add(key(reply));
  const merged = [...current];
  for (const reply of incoming) {
    const k = key(reply);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    merged.push(reply);
  }
  return merged.slice(0, 500);
}

/** اسم ملف افتراضي للنسخة */
export function backupFileName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `settings-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.json`;
}
