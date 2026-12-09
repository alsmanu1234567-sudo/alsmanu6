import { hasBuiltInProfanity } from "../../services/profanity-filter.mjs";
import {rememberGroupMessageName,resolveGroupMemberName} from '../../services/group-member-names.mjs';
import { prepareArticleWithAi } from "../../services/ai/article-ai.mjs";
import { getMessageCutoff, isMessageAfterCutoff, guardMessageSocket } from "../../engine/message-cutoff.mjs";
// dist/handlers/groups-handler.mjs
// Domain: Groups — /groups + callbacks
import { randomUUID } from "node:crypto";
import { webappUrlFor } from "../webapp-auth.mjs";
import {
  fetchMawdoo3ArticleContent,
  findNextMawdoo3Article,
} from "../services/groups/mawdoo3-feed-service.mjs";
import { groupWorldDayKey, groupWorldWeekKey } from "../services/groups/group-world-service.mjs";
import {
  groupWorldService,
  handleGroupWorldMessage,
  handleGroupWorldParticipants,
  sameWhatsAppIdentity,
  setGroupWorldDeps,
} from "./group-world-handler.mjs";

export const pluginManifest = {
  name: 'groups',
  version: '1.0.0',
  type: 'handler',
  description: 'إدارة المجموعات: /groups + callbacks',
  textOrder: 6,
  cbOrder: 5,
  enabled: true,
};

let _deps = null;
const _listeners = new WeakSet();
const _listenerRefs = new WeakMap(); // sock -> Map(userId -> [[event, listener]])
const _groupWorldMessageListeners = new WeakSet();
const _groupWorldParticipantListeners = new WeakSet();
const _groupWorldListenerRefs = new WeakMap(); // sock -> Map(userId -> [[event, listener]])
const _warningTimes = new Map();
const _inviteCache = new Map();
let _listenerRecoveryTimer = null;
let _autoPostTimer = null;
let _groupWorldRewardsTimer = null;
let _groupLockScheduleTimer = null;
let _groupReminderTimer = null;
let _autoPostSweepInFlight = false;
let _groupWorldRewardsSweepInFlight = false;
let _groupLockScheduleSweepInFlight = false;
let _groupReminderSweepInFlight = false;
let _hasActiveGroupWorld = false;
let _groupWorldScanAt = 0;
let _groupWorldScanInFlight = false;
const _autoPostInFlight = new Set();
const AUTO_POST_TIME_ZONE = "Africa/Khartoum";
const MAX_AUTO_POSTS_PER_USER = 40;
const MAX_AUTO_POST_TIMES = 8;
const MAX_AUTO_POST_SEEN_URLS_PER_GROUP = 5_000;
const MAX_GROUP_REMINDERS_PER_USER = 40;
const KHARTOUM_WEEKDAYS = Object.freeze({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 });
const DEFAULT_GROUP_MESSAGE_SETTINGS = Object.freeze({
  antiLinkWarningMessage: "",
  bannedWordsEnabled: false,
  bannedWords: [],
  bannedWordWarningMessage: "",
  welcomeEnabled: false,
  welcomeMessage: "أهلاً _nem! نورت _nemgrob.\nالوقت: _time",
  goodbyeEnabled: false,
  goodbyeMessage: "مع السلامة _nem من _nemgrob.\nالوقت: _time",
});
const DEFAULT_GROUP_LOCK_SCHEDULE = Object.freeze({
  enabled: false,
  closeTime: "22:00",
  openTime: "07:00",
  lastError: "",
});

export function setDeps(d) {
  _deps = { ...(_deps || {}), ...d };
  setGroupWorldDeps(_deps);
  if (!_listenerRecoveryTimer) {
    _listenerRecoveryTimer = setInterval(recoverGroupListeners, 10_000);
    _listenerRecoveryTimer.unref?.();
    recoverGroupListeners();
  }
  if (!_autoPostTimer) {
    _autoPostTimer = setInterval(runScheduledGroupAutoPosts, 30_000);
    _autoPostTimer.unref?.();
  }
  if (!_groupWorldRewardsTimer) {
    _groupWorldRewardsTimer = setInterval(runScheduledGroupWorldRewards, 30_000);
    _groupWorldRewardsTimer.unref?.();
  }
  if (!_groupLockScheduleTimer) {
    _groupLockScheduleTimer = setInterval(runScheduledGroupLockSchedules, 30_000);
    _groupLockScheduleTimer.unref?.();
  }
  if (!_groupReminderTimer) {
    _groupReminderTimer = setInterval(runScheduledGroupReminders, 30_000);
    _groupReminderTimer.unref?.();
  }
}

function autoPostItems(user) {
  return Array.isArray(user?.groupAutoPosts) ? user.groupAutoPosts : [];
}

function groupReminderItems(user) {
  return Array.isArray(user?.groupReminders) ? user.groupReminders : [];
}

function groupReminderFor(user, groupId, reminderId) {
  return groupReminderItems(user).find((item) =>
    item?.groupId === groupId && String(item.id) === String(reminderId)
  );
}

function publicGroupReminder(item) {
  return {
    id: String(item?.id || ""),
    message: String(item?.message || ""),
    time: /^\d{2}:\d{2}$/u.test(String(item?.time || "")) ? item.time : "09:00",
    days: Array.isArray(item?.days)
      ? [...new Set(item.days.map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort()
      : [],
    enabled: item?.enabled === true,
    lastSentAt: item?.lastSentAt || null,
    lastError: item?.lastError ? String(item.lastError).slice(0, 220) : null,
  };
}

function saveGroupReminderList(userId, reminders) {
  if (typeof _deps?.saveUser !== "function") throw new Error("تعذّر حفظ تذكيرات المجموعة");
  _deps.saveUser(String(userId), { groupReminders: reminders });
}

function saveGroupReminderResult(userId, reminderId, patch) {
  const user = _deps?.getUser?.(String(userId));
  if (!user) return;
  const reminders = groupReminderItems(user).map((item) =>
    String(item.id) === String(reminderId) ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item
  );
  saveGroupReminderList(userId, reminders);
}

function groupMessageSettingsFor(user, groupId) {
  const saved = Array.isArray(user?.groupMessageSettings)
    ? user.groupMessageSettings.find((item) => item?.groupId === groupId)
    : null;
  const settings = { ...DEFAULT_GROUP_MESSAGE_SETTINGS, ...(saved || {}), groupId };
  settings.bannedWords = Array.isArray(settings.bannedWords)
    ? settings.bannedWords.filter((word) => typeof word === "string")
    : [];
  return settings;
}

function groupLockScheduleItems(user) {
  return Array.isArray(user?.groupLockSchedules) ? user.groupLockSchedules : [];
}

function groupLockScheduleFor(user, groupId) {
  const saved = groupLockScheduleItems(user).find((item) => item?.groupId === groupId);
  return { ...DEFAULT_GROUP_LOCK_SCHEDULE, ...(saved || {}), groupId };
}

function publicGroupLockSchedule(schedule) {
  return {
    enabled: schedule?.enabled === true,
    closeTime: String(schedule?.closeTime || DEFAULT_GROUP_LOCK_SCHEDULE.closeTime),
    openTime: String(schedule?.openTime || DEFAULT_GROUP_LOCK_SCHEDULE.openTime),
    lastError: String(schedule?.lastError || ""),
  };
}

function saveGroupLockScheduleRecord(userId, groupId, patch) {
  const user = _deps?.getUser?.(String(userId));
  if (!user || typeof _deps?.saveUser !== "function") {
    throw new Error("تعذّر الوصول إلى إعدادات جدولة المجموعة");
  }
  const current = groupLockScheduleFor(user, groupId);
  const next = { ...current, ...patch, groupId, updatedAt: new Date().toISOString() };
  const entries = groupLockScheduleItems(user).filter((item) => item?.groupId !== groupId);
  _deps.saveUser(String(userId), { groupLockSchedules: [...entries, next] });
  return next;
}

async function findGroupLockScheduleAccess(userId, groupId, phoneNumber) {
  for (const sock of findSockets(String(userId))) {
    if (!socketMatchesPhone(sock, phoneNumber) || typeof sock.groupMetadata !== "function") continue;
    try {
      const metadata = await sock.groupMetadata(groupId);
      if (metadata?.id === groupId || Array.isArray(metadata?.participants)) {
        return { sock, metadata };
      }
    } catch {}
  }
  return null;
}

function shouldGroupBeLocked(time, closeTime, openTime) {
  if (closeTime < openTime) return time >= closeTime && time < openTime;
  return time >= closeTime || time < openTime;
}

function saveGroupMessageSettings(userId, groupId, patch) {
  const user = _deps?.getUser?.(String(userId));
  if (!user || typeof _deps?.saveUser !== "function") {
    throw new Error("تعذّر الوصول إلى إعدادات المجموعة");
  }
  const current = groupMessageSettingsFor(user, groupId);
  const next = { ...current, ...patch, groupId, updatedAt: new Date().toISOString() };
  const entries = Array.isArray(user.groupMessageSettings) ? user.groupMessageSettings : [];
  _deps.saveUser(String(userId), {
    groupMessageSettings: [
      ...entries.filter((item) => item?.groupId !== groupId),
      next,
    ],
  });
  return next;
}

function normalizeGroupFilterTerm(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("ar")
    .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed]/gu, "")
    .replace(/ـ/gu, "")
    .replace(/[أإآٱ]/gu, "ا")
    .replace(/ى/gu, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function findBannedWordMatch(text, bannedWords) {
  const normalizedText = ` ${normalizeGroupFilterTerm(text)} `;
  if (!normalizedText.trim()) return null;
  for (const word of Array.isArray(bannedWords) ? bannedWords : []) {
    const normalizedWord = normalizeGroupFilterTerm(word);
    if (normalizedWord && normalizedText.includes(` ${normalizedWord} `)) return word;
  }
  return null;
}

async function sendModerationWarning(userId, sock, groupId, message, category, customText, fallbackText) {
  const key = message?.key || {};
  const sender = String(key.participant || message?.participant || "");
  const warningKey = `${userId}:${groupId}:${category}:${sender}`;
  const lastWarning = _warningTimes.get(warningKey) || 0;
  if (Date.now() - lastWarning < 10_000) return false;

  _warningTimes.set(warningKey, Date.now());
  if (_warningTimes.size > 500) _warningTimes.delete(_warningTimes.keys().next().value);
  const warning = String(customText || "").trim() || fallbackText;
  const mentionTag = sender
    .split("@")[0]
    .split(":")[0]
    .replace(/[^A-Za-z0-9]/gu, "");
  const payload = {
    text: mentionTag ? `${warning}\n\n@${mentionTag}` : warning,
  };
  if (sender) payload.mentions = [sender];
  try {
    await sock.sendMessage(groupId, payload);
    return true;
  } catch {
    return false;
  }
}

function hasGroupEventFeatures(user) {
  return (user?.antiLinkGroups?.length || user?.inspectInviteGroups?.length) ||
    (Array.isArray(user?.groupMessageSettings) && user.groupMessageSettings.some((item) =>
      item?.bannedWordsEnabled === true ||
      item?.welcomeEnabled === true ||
      item?.goodbyeEnabled === true
    ));
}

function publicAutoPost(item) {
  return {
    id: String(item.id || ""),
    topic: String(item.topic || ""),
    excerptLength: Number.isInteger(item.excerptLength) ? item.excerptLength : 500,
    excerptMode: ["ai", "full"].includes(item.excerptMode) ? item.excerptMode : "length",
    aiPrompt: String(item.aiPrompt || ""),
    times: Array.isArray(item.times) ? item.times.filter((time) => /^\d{2}:\d{2}$/.test(time)) : [],
    enabled: item.enabled === true,
    lastSentAt: item.lastSentAt || null,
    lastError: item.lastError ? String(item.lastError).slice(0, 220) : null,
  };
}

function parseAutoPostTimes(value) {
  const values = Array.isArray(value)
    ? value
    : String(value || "").split(/[,\s،؛]+/);
  const times = [...new Set(values.map((time) => String(time).trim()).filter(Boolean))];
  if (!times.length || times.length > MAX_AUTO_POST_TIMES) {
    throw new Error(`اختر وقتاً واحداً إلى ${MAX_AUTO_POST_TIMES} أوقات لكل إعداد`);
  }
  if (times.some((time) => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw new Error("اكتب الأوقات بصيغة 24 ساعة مثل 08:30 أو 20:15");
  }
  return times.sort();
}

function assertAutoPostAdmin(sock, metadata) {
  if (ownAccountIsAdmin(sock, metadata) !== true) {
    throw new Error("إدارة النشر التلقائي متاحة عندما يكون رقم واتساب المرتبط مشرفاً في المجموعة");
  }
}

async function getAutoPostGroupAccess(userId, groupId, phoneNumber) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  if (!phoneNumber) throw new Error("اختر رقم واتساب المرتبط بالمجموعة");
  const sock = await findSocketForGroup(userId, groupId, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  const metadata = await sock.groupMetadata(groupId);
  if (!metadata || (metadata.id && metadata.id !== groupId)) {
    throw new Error("تعذّر جلب تفاصيل هذه المجموعة");
  }
  assertAutoPostAdmin(sock, metadata);
  return { userId, groupId, phoneNumber: String(phoneNumber), sock, metadata };
}

function findAutoPost(user, groupId, autoPostId) {
  return autoPostItems(user).find((item) =>
    item?.groupId === groupId && String(item.id) === String(autoPostId)
  );
}

function seenAutoPostUrls(user, groupId) {
  const urls = new Set();
  for (const history of Array.isArray(user?.groupAutoPostHistory) ? user.groupAutoPostHistory : []) {
    if (history?.groupId !== groupId || !Array.isArray(history.urls)) continue;
    for (const url of history.urls) urls.add(String(url));
  }
  for (const item of autoPostItems(user)) {
    if (item?.groupId !== groupId || !Array.isArray(item.seenUrls)) continue;
    for (const url of item.seenUrls) urls.add(String(url));
  }
  return [...urls];
}

function reserveAutoPostUrl(userId, groupId, url) {
  const user = _deps?.getUser?.(String(userId));
  if (!user) throw new Error("تعذّر الوصول إلى سجل منع التكرار");
  const urls = seenAutoPostUrls(user, groupId);
  if (urls.includes(url)) throw new Error("هذا الرابط سبق نشره في المجموعة");
  if (urls.length >= MAX_AUTO_POST_SEEN_URLS_PER_GROUP) {
    throw new Error("وصل سجل منع التكرار إلى الحد الآمن؛ لم يُرسل محتوى جديد");
  }
  const histories = Array.isArray(user.groupAutoPostHistory) ? user.groupAutoPostHistory : [];
  const current = histories.find((entry) => entry?.groupId === groupId);
  const updatedHistory = current
    ? histories.map((entry) => entry === current ? { ...entry, urls: [...urls, url] } : entry)
    : [...histories, { groupId, urls: [...urls, url] }];
  if (typeof _deps?.saveUser !== "function") throw new Error("تعذّر حفظ سجل منع التكرار");
  _deps.saveUser(String(userId), { groupAutoPostHistory: updatedHistory });
}

function saveAutoPostList(userId, items) {
  if (typeof _deps?.saveUser !== "function") throw new Error("تعذّر حفظ إعدادات النشر التلقائي");
  _deps.saveUser(String(userId), { groupAutoPosts: items });
}

function saveAutoPostResult(userId, groupId, autoPostId, patch) {
  const user = _deps?.getUser?.(String(userId));
  if (!user) return;
  const items = autoPostItems(user);
  const updated = items.map((item) => {
    if (item?.groupId !== groupId || String(item.id) !== String(autoPostId)) return item;
    return { ...item, ...patch };
  });
  saveAutoPostList(userId, updated);
}

export function articleExcerpt(content, length = 500) {
  const cleaned = String(content || "")
    .split(/\n+/u)
    .filter(line => !/^\s*(?:تمت الكتابة بواسطة|كتابة|بقلم|الكاتب|المؤلف|المراجع|المصدر|آخر تحديث|آخر تعديل|تاريخ النشر)\s*[:：]?/u.test(line))
    .join("\n\n")
    .replace(/https?:\/\/\S+|www\.\S+/giu, "")
    .trim();
  const limit = Number.isInteger(length) && length >= 50 && length <= 12000 ? length : 500;
  if (cleaned.length <= limit) return cleaned;
  let excerpt = cleaned.slice(0, limit - 1).trimEnd();
  const boundary = excerpt.lastIndexOf(" ");
  if (boundary > limit * 0.7) excerpt = excerpt.slice(0, boundary).trimEnd();
  return `${excerpt}…`;
}
function postTextForArticle(article, length) {
  const content = String(article?.content || "").trim();
  if (content.length < 40) throw new Error("لم يتوفر نص المقال؛ لم تُرسل رسالة تحتوي الرابط فقط");
  return `📖 ${article.title}\n\n${articleExcerpt(content, length)}`;
}

/**
 * [AUTO-POST-AI-ALL v8.92.6] كان موضوع «قصص/حكايات/روايات» يتجاوز الذكاء الاصطناعي
 * وينشر المصدر حرفياً (groups-handler.mjs:411 القديم)، فيظن المستخدم أن ذكاء ميتا
 * لم يُستدعَ إطلاقاً. صار القرار للمستخدم عبر خيار «قصص: ينشرها الذكاء» في الواجهة،
 * والافتراضي بلا تغيير (حرفي) لمن لم يطلب.
 */
export function isStoryTopic(topic) {
  const normalized = String(topic || '').normalize('NFKC').replace(/[\u064b-\u065f\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه');
  return /(?:^|\s)(?:ال)?(?:قصه|قصص|حكايه|حكايات|روايه|روايات)(?:\s|$)/u.test(normalized);
}

/** يُصيَّر من المحرّك: (uid, systemPrompt, text) => رد ميتا أو null */
const META_POST_DEFAULT_SYSTEM =
  'أنت محرّر محتوى عربي. حوّل النص التالي إلى منشور جاهز للنشر كما هو مطلوب منك، بلا مقدمات ولا تعليق ولا ذكر للمصدر أو الكاتب.';
// نص المنشور الكامل + تعليمات المحرّر. مهلة رد ميتا 12 ثانية والقص عند 6000 حرف
// كان يُبتر آخر القصة ⇒ صار السقف هنا فقط لتفادي رسالة واتساب الضخمة.
export const MAX_META_POST_INPUT = 12000;

function metaPostSystemPrompt(item) {
  const base = String(item?.aiPrompt || '').trim() || META_POST_DEFAULT_SYSTEM;
  return `${base}\n\nقواعد ثابتة: أعد صياغة/تلخيص النص المرفق فقط، ولا تُسقط النهاية أو الخاتمة، ولا تضف أي كلام من عندك خارج النص، ولا تضع روابط أو اسم مصدر أو كاتب.`;
}

async function preparePostWithMeta(userId, article, item) {
  if (typeof _deps?.metaAiReply !== 'function') return null;
  const user = _deps?.getUser?.(String(userId)) || {};
  if (user.metaAiEnabled === false) return null;
  const body = `العنوان: ${article?.title || ''}\n\nالنص:\n${String(article?.content || '').slice(0, MAX_META_POST_INPUT)}`;
  const reply = await _deps.metaAiReply(String(userId), metaPostSystemPrompt(item), body);
  const text = String(reply || '').trim();
  return text || null;
}
export function cleanFullArticle(content) {
  return String(content || '').split(/\n/u)
    .filter(line => !/^\s*(?:تمت الكتابة بواسطة|كتابة|بقلم|الكاتب|المؤلف|المراجع|المصدر|آخر تحديث|آخر تعديل|تاريخ النشر)\s*[:：]?/u.test(line))
    .join('\n').replace(/https?:\/\/\S+|www\.\S+/giu, '').trim();
}
// [AUTO-POST-AI-ALL v8.92.6] سياسة واحدة صريحة بدل التفرّع الخفي على «نوع الموضوع»:
//   full                 → النص كما هو، بلا أي ذكاء
//   ai-meta / ai (هدفه ميتا) → **ميتا دائماً**، مهما كان الموضوع أو طول المقال، ولو في مفتاح NVIDIA
//   ai-nvidia            → NVIDIA مع الرجوع لميتا عند الفشل
// النوع (قصص/غيرها) لم يبقَ له أي أثر على القرار — كان هذا سبب «بينشر فوراً بلا ذكاء».
export function resolveAutoPostEngine(item = {}) {
  const mode = String(item?.excerptMode || 'length');
  if (mode === 'full') return 'full';
  if (mode === 'ai-meta') return 'meta';
  if (mode === 'ai-nvidia') return 'nvidia';
  if (mode === 'ai') return isStoryTopic(item?.topic) ? 'nvidia' : 'auto';
  return 'length';
}

async function preparePostArticle(userId, article, item) {
  const engine = resolveAutoPostEngine(item);
  const full = () => {
    const text = cleanFullArticle(article.content);
    if (!text) throw new Error('تعذر استخراج المقال كاملاً');
    return text;
  };
  if (engine === 'full') return full();
  if (engine === 'length') return articleExcerpt(article.content, item.excerptLength);

  const user = _deps?.getUser?.(String(userId)) || {};
  const key = user.nvidiaKey || process.env.NVIDIA_API_KEY || null;

  if (engine === 'meta') {
    const meta = await preparePostWithMeta(userId, article, item);
    if (meta) return meta;
    const why = user.metaAiEnabled === false
      ? 'ذكاء ميتا معطّل من قسم الذكاء الاصطناعي؛ فعّله ثم أعد المحاولة'
      : 'ذكاء ميتا لم يرد خلال المهلة (12 ثانية). أعد المحاولة أو فعّل مفتاح NVIDIA واستخدم «NVIDIA مع الرجوع لميتا»';
    throw new Error(`اخترت النشر عبر ميتا، لكن ${why}. لم يُنشر شيء — حرصاً على ألا يصدر المنشور ناقصاً.`);
  }

  if (!key) {
    const meta = await preparePostWithMeta(userId, article, item);
    if (meta) return meta;
    throw new Error('لا يوجد مفتاح NVIDIA، وذكاء ميتا لم يرد. أضف مفتاحاً أو فعّل ذكاء ميتا من قسم الذكاء الاصطناعي.');
  }
  try {
    return await prepareArticleWithAi({
      key,
      model: user.nvidiaModel || 'meta/llama-3.1-8b-instruct',
      title: article.title, content: article.content, prompt: item.aiPrompt || '',
    });
  } catch (error) {
    if (engine === 'auto') {
      const meta = await preparePostWithMeta(userId, article, item);
      if (meta) return meta;
    }
    throw error;
  }
}
export function splitArticleForWhatsApp(title, content, maxLength = 3500) {
  const text = `📖 ${title}\n\n${content}`;
  if (text.length <= maxLength) return [text];
  const parts = []; let rest = text;
  const bodyLimit = maxLength - 32;
  while (rest.length > bodyLimit) {
    let cut = rest.lastIndexOf('\n', bodyLimit);
    if (cut < bodyLimit / 2) cut = rest.lastIndexOf(' ', bodyLimit);
    if (cut < bodyLimit / 2) cut = bodyLimit;
    else cut += 1;
    if (/[\uD800-\uDBFF]/u.test(rest[cut - 1])) cut--;
    parts.push(rest.slice(0, cut)); rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts.map((part, i) => `(${i + 1}/${parts.length})\n${part}`);
}
async function sendArticleInParts(sock, groupId, title, content) {
  const parts = splitArticleForWhatsApp(title, content);
  for (let i = 0; i < parts.length; i++) {
    try { await sock.sendMessage(groupId, {text:parts[i]}); }
    catch { throw new Error(`تعذر إرسال الجزء ${i + 1} من ${parts.length}؛ أُرسل ${i} جزء قبل الخطأ، ولن تتكرر تلقائياً`); }
  }
}

export function getKhartoumClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: AUTO_POST_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`,
    weekday: new Intl.DateTimeFormat("en-US", {
      timeZone: AUTO_POST_TIME_ZONE,
      weekday: "short",
    }).format(date),
  };
}

export async function runScheduledGroupReminders(now = new Date()) {
  if (_groupReminderSweepInFlight || !_deps) return;
  const users = _deps.inMemoryDB?.users;
  if (!(users instanceof Map)) return;
  _groupReminderSweepInFlight = true;
  const clock = getKhartoumClock(now);
  const weekday = KHARTOUM_WEEKDAYS[clock.weekday];

  try {
    for (const [userIdValue, user] of users.entries()) {
      const userId = String(userIdValue);
      for (const configured of groupReminderItems(user)) {
        const groupId = String(configured?.groupId || "");
        if (!configured?.enabled || !groupId.endsWith("@g.us")) continue;
        const days = Array.isArray(configured.days) ? configured.days : [];
        if (!days.includes(weekday) || configured.time !== clock.time) continue;
        if (configured.lastAttemptDate === clock.date) continue;

        try {
          const sock = await findSocketForGroup(userId, groupId, configured.phoneNumber);
          if (!sock) throw new Error("المجموعة غير متاحة على رقم واتساب المختار");
          const currentUser = _deps?.getUser?.(userId) || user;
          const current = groupReminderFor(currentUser, groupId, configured.id);
          if (!current?.enabled || current.lastAttemptDate === clock.date) continue;

          saveGroupReminderResult(userId, current.id, {
            lastAttemptDate: clock.date,
            lastAttemptAt: new Date(now).toISOString(),
            lastError: null,
          });
          await sock.sendMessage(groupId, { text: current.message });
          saveGroupReminderResult(userId, current.id, {
            lastSentAt: new Date(now).toISOString(),
            lastError: null,
          });
        } catch (error) {
          const message = String(error?.message || "تعذّر إرسال التذكير").slice(0, 220);
          try {
            saveGroupReminderResult(userId, configured.id, {
              lastAttemptDate: clock.date,
              lastAttemptAt: new Date(now).toISOString(),
              lastError: message,
            });
          } catch {}
          _deps?.logger?.warn?.(
            { err: message, groupId, userId, reminderId: configured.id },
            "Scheduled group reminder could not be sent",
          );
        }
      }
    }
  } catch (error) {
    _deps?.logger?.warn?.(
      { err: String(error?.message || error) },
      "Scheduled group reminder sweep failed",
    );
  } finally {
    _groupReminderSweepInFlight = false;
  }
}

export async function runScheduledGroupLockSchedules(now = new Date()) {
  if (_groupLockScheduleSweepInFlight || !_deps) return;
  const users = _deps.inMemoryDB?.users;
  if (!(users instanceof Map)) return;
  _groupLockScheduleSweepInFlight = true;
  const clock = getKhartoumClock(now);
  const nowMs = new Date(now).getTime();

  try {
    for (const [userIdValue, user] of users.entries()) {
      const userId = String(userIdValue);
      for (const configured of groupLockScheduleItems(user)) {
        const groupId = String(configured?.groupId || "");
        if (!configured?.enabled || !groupId.endsWith("@g.us")) continue;

        const currentUser = _deps?.getUser?.(userId) || user;
        const schedule = groupLockScheduleFor(currentUser, groupId);
        if (!schedule.enabled) continue;
        const previousErrorAt = Date.parse(schedule.lastErrorAt || "");
        if (
          schedule.lastError &&
          Number.isFinite(previousErrorAt) &&
          nowMs >= previousErrorAt &&
          nowMs - previousErrorAt < 60_000
        ) continue;

        const shouldLock = shouldGroupBeLocked(clock.time, schedule.closeTime, schedule.openTime);
        try {
          const access = await findGroupLockScheduleAccess(
            userId,
            groupId,
            schedule.phoneNumber,
          );
          if (!access) throw new Error("المجموعة غير متاحة على رقم واتساب المختار");
          if ((access.metadata.announce === true) !== shouldLock) {
            if (ownAccountIsAdmin(access.sock, access.metadata) !== true) {
              throw new Error("يجب أن يكون البوت مشرفاً لتغيير أوقات فتح وإغلاق المجموعة");
            }
            if (typeof access.sock.groupSettingUpdate !== "function") {
              throw new Error("تغيير صلاحية الإرسال غير متاح حالياً");
            }
            await access.sock.groupSettingUpdate(
              groupId,
              shouldLock ? "announcement" : "not_announcement",
            );
          }
          if (schedule.lastError || schedule.lastAppliedLocked !== shouldLock) {
            saveGroupLockScheduleRecord(userId, groupId, {
              lastError: "",
              lastErrorAt: null,
              lastActionAt: new Date(now).toISOString(),
              lastAppliedLocked: shouldLock,
            });
          }
        } catch (error) {
          const message = String(error?.message || "تعذّر تطبيق جدول المجموعة").slice(0, 240);
          try {
            saveGroupLockScheduleRecord(userId, groupId, {
              lastError: message,
              lastErrorAt: new Date(now).toISOString(),
            });
          } catch {}
          _deps?.logger?.warn?.(
            { err: message, groupId, userId },
            "Scheduled group lock update failed",
          );
        }
      }
    }
  } catch (error) {
    _deps?.logger?.warn?.(
      { err: String(error?.message || error) },
      "Scheduled group lock sweep failed",
    );
  } finally {
    _groupLockScheduleSweepInFlight = false;
  }
}

function automaticRewardReportText(report) {
  const label = report.type === "weekly" ? "الأسبوعية" : "اليومية";
  const name = (member) => member?.name || member?.memberId?.split("@")[0] || "لا يوجد";
  const lines = [
    `🌅 تقرير مكافآت ${label}`,
    `الفترة: ${report.periodKey}`,
    `تم توزيع ${Number(report.totalDistributed || 0).toLocaleString("ar")} نقطة على ${Number(report.beneficiaries || 0).toLocaleString("ar")} عضو.`,
    `👑 أكبر زيادة: ${name(report.biggestIncrease)} (+${Number(report.biggestIncrease?.credited || 0).toLocaleString("ar")})`,
    `💎 أعلى رصيد: ${name(report.highestBalance)} (${Number(report.highestBalance?.balance || 0).toLocaleString("ar")} نقطة)`,
    `🚀 الأكثر تطوراً: ${name(report.mostDeveloped)} (+${Number(report.mostDeveloped?.xpEarned || 0).toLocaleString("ar")} XP)`,
    `🔥 أكبر تقدم في الترتيب: ${name(report.biggestRankJump)}${report.biggestRankJump ? ` (${Number(report.biggestRankJump.jump).toLocaleString("ar")} مركز)` : ""}`,
    `🏆 الأكثر نشاطاً: ${name(report.mostActive)} (${Number(report.mostActive?.messages || 0).toLocaleString("ar")} رسالة)`,
    "أفضل 10 أعضاء:",
    ...(report.topTen || []).map((member, index) => `${index + 1}. ${name(member)} — ${Number(member.balance || 0).toLocaleString("ar")} نقطة`),
  ];
  if (report.previousComparison) {
    const previousLabel = report.type === "weekly" ? "الأسبوع السابق" : "اليوم السابق";
    lines.push(
      `مقارنة ${previousLabel}: ${report.previousComparison.changeDistributed >= 0 ? "+" : ""}${Number(report.previousComparison.changeDistributed).toLocaleString("ar")} نقطة · ${report.previousComparison.changeBeneficiaries >= 0 ? "+" : ""}${Number(report.previousComparison.changeBeneficiaries).toLocaleString("ar")} مستفيد`,
    );
  }
  return lines.join("\n");
}

export async function runScheduledGroupWorldRewards() {
  if (_groupWorldRewardsSweepInFlight || !_deps) return;
  _groupWorldRewardsSweepInFlight = true;
  try {
    const clock = getKhartoumClock();
    const weekdayIndex = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[clock.weekday];
    const groups = await groupWorldService.listGroups();
    for (const group of groups) {
      if (!group.enabled || !group.ownerId || !String(group.groupId || "").endsWith("@g.us")) continue;
      await groupWorldService.expireMemberChallenges(group.groupId).catch((error) => {
        _deps?.logger?.warn?.({ err: String(error), groupId: group.groupId }, "Could not expire Group World challenges");
      });
      const schedule = group.settings?.scheduledRewards || {};
      const due = [];
      if (schedule.dailyEnabled !== false && schedule.dailyTime === clock.time) due.push("daily");
      if (
        schedule.weeklyEnabled !== false &&
        Number(schedule.weeklyDay) === weekdayIndex &&
        schedule.weeklyTime === clock.time
      ) due.push("weekly");
      const pending = (group.rewardReports || []).filter((report) => !report.reportSentAt);
      const reportIds = new Set(pending.map((report) => report.id));
      for (const type of due) {
        const periodKey = type === "daily"
          ? groupWorldDayKey(new Date())
          : groupWorldWeekKey(new Date());
        const result = await groupWorldService.distributeScheduledReward(group.groupId, type, periodKey);
        if (result?.id) reportIds.add(result.id);
      }
      if (!reportIds.size) continue;
      const sock = await findSocketForGroup(group.ownerId, group.groupId, group.ownerPhoneNumber);
      if (!sock) continue;
      for (const reportId of reportIds) {
        const report = await groupWorldService.claimRewardReportForDelivery(group.groupId, reportId);
        if (!report) continue;
        try {
          await sock.sendMessage(group.groupId, { text: automaticRewardReportText(report) });
        } catch (error) {
          _deps?.logger?.warn?.({ err: String(error), groupId: group.groupId, reportId }, "Automatic Group World reward report could not be sent");
        }
      }
    }
  } catch (error) {
    _deps?.logger?.warn?.({ err: String(error) }, "Automatic Group World reward sweep failed");
  } finally {
    _groupWorldRewardsSweepInFlight = false;
  }
}

async function publishScheduledItem(userId, item, day, time) {
  const groupId = String(item.groupId || "");
  const lock = `${userId}:${groupId}`;
  if (_autoPostInFlight.has(lock)) return;
  _autoPostInFlight.add(lock);
  try {
    const user = _deps?.getUser?.(String(userId));
    const current = findAutoPost(user, groupId, item.id);
    if (!current?.enabled) return;
    const attemptDates = {
      ...(current.attemptDates && typeof current.attemptDates === "object" ? current.attemptDates : {}),
      [time]: day,
    };
    saveAutoPostResult(userId, groupId, item.id, {
      attemptDates,
      lastAttemptAt: new Date().toISOString(),
      lastError: null,
    });

    const access = await getAutoPostGroupAccess(userId, groupId, current.phoneNumber);
    const latestUser = _deps?.getUser?.(String(userId)) || user;
    const article = await findNextMawdoo3Article(current.topic, {
      seenUrls: seenAutoPostUrls(latestUser, groupId),
    });
    article.content = await fetchMawdoo3ArticleContent(article.url);
    const prepared = await preparePostArticle(userId, article, current);
    reserveAutoPostUrl(userId, groupId, article.url);
    await sendArticleInParts(access.sock, groupId, article.title, prepared);
    saveAutoPostResult(userId, groupId, item.id, {
      lastSentAt: new Date().toISOString(),
      lastError: null,
    });
  } catch (error) {
    saveAutoPostResult(userId, groupId, item.id, {
      lastError: String(error?.message || "تعذّر النشر").slice(0, 220),
      lastFailedAt: new Date().toISOString(),
    });
  } finally {
    _autoPostInFlight.delete(lock);
  }
}

export async function runScheduledGroupAutoPosts() {
  if (_autoPostSweepInFlight || !_deps) return;
  _autoPostSweepInFlight = true;
  try {
    const users = _deps?.inMemoryDB?.users;
    if (!(users instanceof Map)) return;
    const now = getKhartoumClock();
    for (const [userId, user] of users.entries()) {
      for (const item of autoPostItems(user)) {
        if (item?.enabled !== true || !String(item.groupId || "").endsWith("@g.us")) continue;
        const times = Array.isArray(item.times) ? item.times : [];
        for (const time of times) {
          if (time !== now.time || item.attemptDates?.[time] === now.date) continue;
          await publishScheduledItem(String(userId), item, now.date, time);
        }
      }
    }
  } catch {
    // A failed user's schedule must not stop the next scheduler sweep.
  } finally {
    _autoPostSweepInFlight = false;
  }
}

export async function saveWebGroupAutoPost(userId, groupId, phoneNumber, input = {}) {
  const access = await getAutoPostGroupAccess(userId, groupId, phoneNumber);
  const user = _deps?.getUser?.(access.userId);
  if (!user) throw new Error("تعذّر الوصول إلى إعدادات المستخدم");
  const topic = String(input.topic || "").trim().replace(/\s+/g, " ");
  if (topic.length < 2 || topic.length > 60) throw new Error("اكتب موضوعاً من حرفين إلى 60 حرفاً");
  const times = parseAutoPostTimes(input.times);
  const excerptMode = input.excerptMode == null ? "length" : String(input.excerptMode);
  if (!["length", "ai", "ai-meta", "ai-nvidia", "full"].includes(excerptMode)) throw new Error("طريقة إعداد المقتطف غير صالحة");
  const aiPrompt = String(input.aiPrompt || "").trim();
  if (aiPrompt.length > 2000) throw new Error("البرومبت يتجاوز 2000 حرف");
  if (excerptMode !== "length" && excerptMode !== "full"
      && !(user.metaAiEnabled !== false && typeof _deps?.metaAiReply === 'function')
      && !(user.nvidiaKey || process.env.NVIDIA_API_KEY)) {
    throw new Error("أضف مفتاح NVIDIA في قسم الذكاء الاصطناعي أولاً، أو فعّل ذكاء ميتا (بلا مفتاح)");
  }
  const excerptLength = input.excerptLength == null || input.excerptLength === "" ? 500 : Number(input.excerptLength);
  if (!Number.isInteger(excerptLength) || excerptLength < 50 || excerptLength > 12000) throw new Error("حدد طول المقتطف بين 50 و12000 حرف");
  const items = autoPostItems(user);
  let existing = null;
  if (input.id) {
    existing = findAutoPost(user, access.groupId, input.id);
    if (!existing) throw new Error("إعداد النشر التلقائي غير موجود في هذه المجموعة");
    if (existing.enabled) {
      const article = await findNextMawdoo3Article(topic, {
        seenUrls: seenAutoPostUrls(user, access.groupId),
      });
      // [AUTO-POST-SILENT-CUT v8.92.6] كان هذا السطر يجيب مقالاً ويهمل محتواه، فلا يُكتشف
      // فشل الجلب عند الحفظ ويظهر «لا يوجد نص» بعد يوم كامل. صار نفس شرط النشر الفعلي.
      const content = await fetchMawdoo3ArticleContent(article.url);
      if (String(content || "").trim().length < 40) {
        throw new Error("لم يتوفر نص المقال لهذا الموضوع الآن؛ لم يُحفظ الإعداد. جرّب موضوعاً آخر.");
      }
    }
  } else if (items.length >= MAX_AUTO_POSTS_PER_USER) {
    throw new Error(`الحد الأقصى ${MAX_AUTO_POSTS_PER_USER} إعداد نشر تلقائي`);
  }
  const next = {
    ...(existing || {}),
    id: existing?.id || randomUUID(),
    groupId: access.groupId,
    phoneNumber: access.phoneNumber,
    topic,
    times,
    excerptLength,
    excerptMode,
    aiPrompt,
    enabled: existing?.enabled === true,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const updated = existing
    ? items.map((item) => item.id === existing.id ? next : item)
    : [...items, next];
  saveAutoPostList(access.userId, updated);
  return publicAutoPost(next);
}

export async function setWebGroupAutoPostEnabled(userId, groupId, phoneNumber, autoPostId, enabled) {
  const access = await getAutoPostGroupAccess(userId, groupId, phoneNumber);
  if (typeof enabled !== "boolean") throw new Error("حالة النشر غير صالحة");
  const user = _deps?.getUser?.(access.userId);
  const item = findAutoPost(user, access.groupId, autoPostId);
  if (!item) throw new Error("إعداد النشر التلقائي غير موجود");
  if (enabled) {
    const article = await findNextMawdoo3Article(item.topic, { seenUrls: seenAutoPostUrls(user, access.groupId) });
    const content = await fetchMawdoo3ArticleContent(article.url);
    if (String(content || "").trim().length < 40) {
      throw new Error("لم يتوفر نص المقال لهذا الموضوع الآن؛ لم يُفعّل الجدول. جرّب موضوعاً آخر.");
    }
  }
  const updated = autoPostItems(user).map((entry) =>
    entry.id === item.id ? { ...entry, enabled, updatedAt: new Date().toISOString(), lastError: null } : entry
  );
  saveAutoPostList(access.userId, updated);
  return publicAutoPost({ ...item, enabled });
}

export async function deleteWebGroupAutoPost(userId, groupId, phoneNumber, autoPostId) {
  const access = await getAutoPostGroupAccess(userId, groupId, phoneNumber);
  const user = _deps?.getUser?.(access.userId);
  const item = findAutoPost(user, access.groupId, autoPostId);
  if (!item) throw new Error("إعداد النشر التلقائي غير موجود");
  saveAutoPostList(access.userId, autoPostItems(user).filter((entry) => entry.id !== item.id));
  return { ok: true };
}

export async function previewWebGroupAutoPost(userId, groupId, phoneNumber, autoPostId) {
  const access = await getAutoPostGroupAccess(userId, groupId, phoneNumber);
  const user = _deps?.getUser?.(access.userId);
  const item = findAutoPost(user, access.groupId, autoPostId);
  if (!item) throw new Error("إعداد النشر التلقائي غير موجود");
  const article = await findNextMawdoo3Article(item.topic, {
    seenUrls: seenAutoPostUrls(user, access.groupId),
  });
  const content = await fetchMawdoo3ArticleContent(article.url);
  return { ...article, content: await preparePostArticle(userId, { ...article, content }, item) };
}

export async function publishWebGroupAutoPostNow(userId, groupId, phoneNumber, autoPostId) {
  const access = await getAutoPostGroupAccess(userId, groupId, phoneNumber);
  const lock = `${access.userId}:${access.groupId}`;
  if (_autoPostInFlight.has(lock)) throw new Error("هناك عملية نشر جارية لهذه المجموعة؛ انتظر قليلاً");
  _autoPostInFlight.add(lock);
  try {
    const user = _deps?.getUser?.(access.userId);
    const item = findAutoPost(user, access.groupId, autoPostId);
    if (!item) throw new Error("إعداد النشر التلقائي غير موجود");
    const article = await findNextMawdoo3Article(item.topic, {
      seenUrls: seenAutoPostUrls(user, access.groupId),
    });
    article.content = await fetchMawdoo3ArticleContent(article.url);
    const prepared = await preparePostArticle(access.userId, article, item);
    reserveAutoPostUrl(access.userId, access.groupId, article.url);
    await sendArticleInParts(access.sock, access.groupId, article.title, prepared);
    saveAutoPostResult(access.userId, access.groupId, item.id, {
      lastSentAt: new Date().toISOString(),
      lastError: null,
    });
    return { ok: true, title: article.title, url: article.url };
  } catch (error) {
    const currentUser = _deps?.getUser?.(access.userId);
    const currentItem = findAutoPost(currentUser, access.groupId, autoPostId);
    if (currentItem) {
      saveAutoPostResult(access.userId, access.groupId, autoPostId, {
        lastError: String(error?.message || "تعذّر النشر").slice(0, 220),
      });
    }
    throw error;
  } finally {
    _autoPostInFlight.delete(lock);
  }
}

function findSockets(userId) {
  const sessions = _deps?.inMemoryDB?.sessions;
  if (!sessions) return [];
  const sockets = [];
  const add = (value) => {
    const sock = value?.sock || value;
    if (sock?.sendMessage && !sockets.includes(sock)) sockets.push(sock);
  };
  add(sessions.get(String(userId)));
  add(sessions.get(`sess_${userId}`));
  for (const [key, value] of sessions.entries()) {
    const sessionKey = String(key);
    if (
      sessionKey === String(userId) ||
      sessionKey === `sess_${userId}` ||
      sessionKey.startsWith(`${userId}_`) ||
      sessionKey.startsWith(`sess_${userId}_`)
    ) add(value);
  }
  return sockets;
}

function findSocket(userId) {
  return findSockets(userId)[0] || null;
}

function phoneDigitsFromAddress(value, allowBare = false) {
  const address = String(value || "").trim().toLowerCase();
  const separator = address.lastIndexOf("@");
  if (separator < 0) {
    return allowBare && /^\+?[\d\s()-]+$/.test(address) ? address.replace(/\D/g, "") : "";
  }
  const domain = address.slice(separator + 1);
  if (!["s.whatsapp.net", "c.us"].includes(domain)) return "";
  const user = address.slice(0, separator).replace(/:\d+$/, "");
  return /^\+?\d+$/.test(user) ? user.replace(/\D/g, "") : "";
}

function socketMatchesPhone(sock, phoneNumber) {
  const wanted = String(phoneNumber || "").replace(/\D/g, "");
  if (!wanted) return true;
  const user = sock?.user || {};
  const actual = [
    phoneDigitsFromAddress(user.pn, true),
    phoneDigitsFromAddress(user.phoneNumber, true),
    phoneDigitsFromAddress(user.jid),
    phoneDigitsFromAddress(user.id),
  ].filter(Boolean);
  return actual.includes(wanted);
}

async function findSocketForGroup(userId, groupId, phoneNumber = null) {
  for (const sock of findSockets(userId)) {
    if (!socketMatchesPhone(sock, phoneNumber)) continue;
    if (typeof sock.groupMetadata !== "function") continue;
    try {
      const metadata = await sock.groupMetadata(groupId);
      if (metadata?.id === groupId || Array.isArray(metadata?.participants)) return sock;
    } catch {}
  }
  return null;
}

function connectedSocketPhone(sock) {
  const user = sock?.user || {};
  return [
    phoneDigitsFromAddress(user.pn, true),
    phoneDigitsFromAddress(user.phoneNumber, true),
    phoneDigitsFromAddress(user.jid),
    phoneDigitsFromAddress(user.id),
  ].find(Boolean) || "";
}

function ensureGroupWorldListeners(userId, sock) {
  if (!sock?.ev?.on) return;
  const listeners = [];
  const on = (event, listener) => {
    sock.ev.on(event, listener);
    listeners.push([event, listener]);
  };
  if (!_groupWorldMessageListeners.has(sock)) {
    on("messages.upsert", (event) => {
      for (const message of event?.messages || []) {
        if (!isMessageAfterCutoff(userId, message)) continue;
        const guarded = guardMessageSocket(sock, userId, message, getMessageCutoff(userId));
        void handleGroupWorldMessage(String(userId), guarded, message, event?.type || "").catch((error) => {
          _deps?.logger?.warn?.(
            { err: String(error?.message || error) },
            "Group World message handling failed",
          );
        });
      }
    });
    _groupWorldMessageListeners.add(sock);
  }
  if (!_groupWorldParticipantListeners.has(sock)) {
    on("group-participants.update", (event) => {
      void handleGroupWorldParticipants(String(userId), sock, event).catch(() => {});
    });
    _groupWorldParticipantListeners.add(sock);
  }
  if (listeners.length) {
    const byUser = _groupWorldListenerRefs.get(sock) || new Map();
    byUser.set(String(userId), listeners);
    _groupWorldListenerRefs.set(sock, byUser);
  }
}

async function refreshGroupWorldListeners(force = false) {
  if (_groupWorldScanInFlight) return;
  if (!force && Date.now() - _groupWorldScanAt < 60_000) return;
  _groupWorldScanAt = Date.now();
  _groupWorldScanInFlight = true;
  try {
    const groups = await groupWorldService.listGroups();
    if (groups.some((group) => group.enabled)) _hasActiveGroupWorld = true;
    const users = _deps?.inMemoryDB?.users;
    if (!(users instanceof Map)) return;
    for (const userId of users.keys()) {
      for (const sock of findSockets(String(userId))) {
        ensureGroupWorldListeners(String(userId), sock);
      }
    }
  } catch (error) {
    _deps?.logger?.warn?.({ err: String(error) }, "Could not recover Group World listeners");
  } finally {
    _groupWorldScanInFlight = false;
  }
}

export async function getGroupWorldConnection(userId, groupId, phoneNumber = null, requireBotAdmin = false) {
  const uid = String(userId || "");
  const id = String(groupId || "").trim();
  if (!/^[A-Za-z0-9._:-]{3,128}@g\.us$/.test(id)) throw new Error("معرّف المجموعة غير صالح");
  const sock = await findSocketForGroup(uid, id, phoneNumber);
  if (!sock) throw new Error("المجموعة غير متاحة على رقم واتساب المختار");
  const metadata = await sock.groupMetadata(id);
  if (!metadata || (metadata.id && metadata.id !== id)) throw new Error("تعذّر جلب تفاصيل المجموعة");
  if (requireBotAdmin && ownAccountIsAdmin(sock, metadata) !== true) {
    throw new Error("يجب أن يكون رقم واتساب المرتبط مشرفاً في المجموعة");
  }
  return { sock, metadata, phoneNumber: connectedSocketPhone(sock) };
}

export async function activateGroupWorldForWeb(userId, groupId, phoneNumber) {
  const uid = String(userId);
  const { sock, metadata, phoneNumber: ownerPhoneNumber } =
    await getGroupWorldConnection(uid, groupId, phoneNumber, false);
  const members = (metadata.participants || []).map((participant) => ({
    memberId: participant.id || participant.jid || participant.pn || participant.lid,
    name: participant.notify || participant.name || "",
  })).filter((participant) => participant.memberId);
  const result = await groupWorldService.activateGroup({
    groupId,
    ownerId: uid,
    ownerPhoneNumber,
    members,
    actor: uid,
  });
  _hasActiveGroupWorld = true;
  _groupWorldScanAt = Date.now();
  ensureGroupWorldListeners(uid, sock);
  return {
    ...result,
    groupId,
    groupName: String(metadata.subject || metadata.name || groupId),
    memberCount: members.length,
    phoneNumber: ownerPhoneNumber,
  };
}

export async function getGroupWorldLiveInfo(userId, groupId, phoneNumber) {
  const { sock, metadata, phoneNumber: selectedPhone } =
    await getGroupWorldConnection(userId, groupId, phoneNumber, false);
  return {
    groupId,
    groupName: String(metadata.subject || metadata.name || groupId),
    memberCount: Array.isArray(metadata.participants) ? metadata.participants.length : Number(metadata.size) || 0,
    botIsAdmin: ownAccountIsAdmin(sock, metadata) === true,
    phoneNumber: selectedPhone,
  };
}

export async function refreshGroupWorldSlotsForWeb(userId, groupId, phoneNumber) {
  const uid = String(userId);
  const { metadata } = await getGroupWorldConnection(uid, groupId, phoneNumber, false);
  const members = (metadata.participants || []).map((participant) => ({
    memberId: participant.id || participant.jid || participant.pn || participant.lid,
    name: participant.notify || participant.name || "",
  })).filter((participant) => participant.memberId);
  return groupWorldService.refreshSlots(groupId, members, uid);
}

export async function sendGroupWorldAnnouncement(userId, groupId, phoneNumber, text) {
  const message = String(text || "").trim();
  if (!message || message.length > 3_500) throw new Error("اكتب إعلانًا من 1 إلى 3500 حرف");
  const { sock } = await getGroupWorldConnection(userId, groupId, phoneNumber, false);
  if (typeof sock.sendMessage !== "function") throw new Error("إرسال الرسائل غير متاح على هذا الاتصال");
  await sock.sendMessage(groupId, { text: message });
  await groupWorldService.audit(groupId, String(userId), "event_publish", groupId, "نشر إعلان في المجموعة", {
    characters: message.length,
  });
  return { ok: true, sent: true };
}

export async function adjustGroupWorldSlotForWeb(userId, groupId, phoneNumber, slotNumber, amount, reason) {
  const uid = String(userId);
  const { metadata } = await getGroupWorldConnection(uid, groupId, phoneNumber, false);
  const target = await groupWorldService.getSlotMember(groupId, slotNumber);
  const comparableId = (value) => {
    const canonical = String(value || "").split(":")[0].toLowerCase();
    return {
      canonical,
      digits: canonical.split("@")[0].split(":")[0].replace(/\D/g, ""),
    };
  };
  const targetKey = comparableId(target.memberId);
  const stillMember = (metadata.participants || []).some((participant) =>
    [participant.id, participant.jid, participant.pn, participant.phoneNumber, participant.lid]
      .some((value) => {
        const candidate = comparableId(value);
        return candidate.canonical === targetKey.canonical ||
          (candidate.digits && targetKey.digits && candidate.digits === targetKey.digits);
      })
  );
  if (!stillMember) {
    await groupWorldService.markMemberLeft(groupId, target.memberId);
    throw new Error("الخانة أصبحت فارغة لأن صاحبها غادر المجموعة");
  }
  return groupWorldService.adjustSlot(groupId, slotNumber, amount, uid, reason);
}

export function resolveGroupWorldAdminUser(phoneNumber) {
  const wanted = String(phoneNumber || "").replace(/\D/g, "");
  const users = _deps?.inMemoryDB?.users;
  if (!wanted || !(users instanceof Map)) return null;
  for (const userId of users.keys()) {
    if (findSockets(String(userId)).some((sock) => connectedSocketPhone(sock) === wanted)) {
      return String(userId);
    }
  }
  return null;
}

function getGroupMessageText(message) {
  let content = message?.message || {};
  for (let i = 0; i < 4; i++) {
    const wrapped = content.ephemeralMessage?.message || content.viewOnceMessage?.message ||
      content.viewOnceMessageV2?.message || content.documentWithCaptionMessage?.message;
    if (!wrapped) break;
    content = wrapped;
  }
  return [
    content.conversation,
    content.extendedTextMessage?.text,
    content.imageMessage?.caption,
    content.videoMessage?.caption,
    content.documentMessage?.caption,
    content.buttonsResponseMessage?.selectedDisplayText,
    content.listResponseMessage?.title
  ].filter(Boolean).join("\n");
}

export function hasAnyUrl(text) {
  return /(?:https?:\/\/|www\.)\S+|(?:^|\s)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?|\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[/?#]\S*)?/iu.test(String(text || ""));
}

export function extractWhatsAppGroupInviteCode(text) {
  return String(text || "").match(/\b(?:https?:\/\/)?(?:www\.)?chat\.whatsapp\.com\/([A-Za-z0-9_-]{8,})/i)?.[1] || null;
}

export function formatGroupInviteReport(metadata = {}) {
  const participants = Array.isArray(metadata.participants) ? metadata.participants : null;
  const memberCount = metadata.size != null && metadata.size !== "" && Number.isFinite(Number(metadata.size))
    ? Number(metadata.size) : participants?.length;
  const adminCount = participants
    ? participants.filter((p) => p?.admin === "admin" || p?.admin === "superadmin" || p?.isAdmin === true).length
    : null;
  const createdAt = Number(metadata.creation);
  const createdText = Number.isFinite(createdAt) && createdAt > 0
    ? new Date(createdAt < 1e12 ? createdAt * 1000 : createdAt).toLocaleDateString("ar")
    : "غير متاح من معاينة الرابط";
  return [
    "🔎 معلومات متاحة من معاينة رابط مجموعة واتساب",
    `👥 الاسم: ${metadata.subject || metadata.name || "غير متاح"}`,
    `👤 الأعضاء: ${memberCount ?? "غير متاح من معاينة الرابط"}`,
    `🛡️ المشرفون: ${adminCount ?? "غير متاح من معاينة الرابط"}`,
    `📝 الوصف: ${metadata.desc || "غير متاح من معاينة الرابط"}`,
    `📅 تاريخ الإنشاء: ${createdText}`,
    "ℹ️ لم ينضم البوت إلى المجموعة؛ التفاصيل التي لا تعرضها واتساب في المعاينة تبقى غير متاحة."
  ].join("\n");
}

function messageHasLink(text) {
  return hasAnyUrl(text);
}

function asciiDigits(value) {
  return String(value).replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function ownAccountIsAdmin(sock, metadata) {
  const ownValues = [sock?.user?.id, sock?.user?.jid, sock?.user?.lid, sock?.user?.pn]
    .filter(Boolean).map(String);
  const participants = metadata?.participants;
  if (!ownValues.length || !Array.isArray(participants)) return null;
  const matched = participants.find((participant) => {
    const values = [participant?.id, participant?.jid, participant?.pn, participant?.phoneNumber, participant?.lid]
      .filter(Boolean).map(String);
    return values.some((value) => ownValues.some((own) => sameWhatsAppIdentity(value, own)));
  });
  if (!matched) return null;
  return matched.admin === "admin" || matched.admin === "superadmin" || matched.isAdmin === true;
}

async function fetchInvitePhoto(sock, groupJid) {
  if (!groupJid || typeof sock?.profilePictureUrl !== "function") return null;
  try {
    const url = await sock.profilePictureUrl(groupJid, "image");
    if (!url) return null;
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return null;
    const length = Number(response.headers.get("content-length") || 0);
    if (length > 5 * 1024 * 1024) return null;
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body || []) {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) return null;
      chunks.push(chunk);
    }
    return size > 0 ? Buffer.concat(chunks, size) : null;
  } catch {
    return null;
  }
}

async function inspectInviteLink(sock, groupJid, code) {
  const now = Date.now();
  let cached = _inviteCache.get(code);
  if (!cached || cached.expiresAt <= now) {
    if (typeof sock.groupGetInviteInfo !== "function") {
      await sock.sendMessage(groupJid, { text: "تعذر فحص الرابط: مكتبة واتساب الحالية لا توفر معاينة معلومات الدعوة." });
      return;
    }
    const metadata = await sock.groupGetInviteInfo(code);
    cached = { metadata, expiresAt: now + 10 * 60_000 };
    _inviteCache.set(code, cached);
    if (_inviteCache.size > 200) _inviteCache.delete(_inviteCache.keys().next().value);
  }
  const metadata = cached.metadata || {};
  const report = formatGroupInviteReport(metadata);
  const picture = await fetchInvitePhoto(sock, metadata.id || metadata.jid);
  if (picture) await sock.sendMessage(groupJid, { image: picture, caption: report });
  else await sock.sendMessage(groupJid, { text: report });
}

async function handleModeratedMessage(userId, sock, message) {
  const key = message?.key;
  const groupJid = key?.remoteJid;
  if (!groupJid?.endsWith("@g.us") || key.fromMe) return;
  const text = getGroupMessageText(message);
  if (!text) return;
  const user = _deps.getUser(userId);
  const antiLinkEnabled = (user.antiLinkGroups || []).includes(groupJid);
  const inspectEnabled = (user.inspectInviteGroups || []).includes(groupJid);
  const settings = groupMessageSettingsFor(user, groupJid);
  const bannedWordsEnabled = settings.bannedWordsEnabled === true;
  if (!antiLinkEnabled && !inspectEnabled && !bannedWordsEnabled) return;

  const inviteCode = extractWhatsAppGroupInviteCode(text);
  if (inspectEnabled && inviteCode) {
    try { await inspectInviteLink(sock, groupJid, inviteCode); } catch {
      await sock.sendMessage(groupJid, { text: "تعذر جلب معاينة الرابط. قد يكون الرابط منتهياً أو غير صالح." }).catch(() => {});
    }
  }

  if (antiLinkEnabled && messageHasLink(text)) {
    let admin = null;
    try {
      if (typeof sock.groupMetadata === "function") {
        const metadata = await sock.groupMetadata(groupJid);
        admin = ownAccountIsAdmin(sock, metadata);
      }
    } catch {}
    if (admin !== true) {
      await sendModerationWarning(
        userId,
        sock,
        groupJid,
        message,
        "antiLink",
        settings.antiLinkWarningMessage,
        "⚠️ يمنع إرسال الروابط في هذه المجموعة. الرجاء حذف الرابط.",
      );
      return;
    }
    try {
      await sock.sendMessage(groupJid, { delete: key });
    } catch {
      await sendModerationWarning(
        userId,
        sock,
        groupJid,
        message,
        "antiLink",
        settings.antiLinkWarningMessage,
        "⚠️ تعذر حذف الرابط. تحقق من صلاحيات المشرف لحساب واتساب المرتبط.",
      );
    }
    return;
  }

  if (!bannedWordsEnabled || !(hasBuiltInProfanity(text) || findBannedWordMatch(text, settings.bannedWords))) return;
  let admin = null;
  try {
    if (typeof sock.groupMetadata === "function") {
      const metadata = await sock.groupMetadata(groupJid);
      admin = ownAccountIsAdmin(sock, metadata);
    }
  } catch {}

  if (admin === true) {
    try {
      await sock.sendMessage(groupJid, { delete: key });
      return;
    } catch {}
  }
  await sendModerationWarning(
    userId,
    sock,
    groupJid,
    message,
    "bannedWord",
    settings.bannedWordWarningMessage,
    "⚠️ هذه الكلمة ممنوعة في المجموعة. الرجاء عدم تكرارها.",
  );
}

function groupParticipantAddress(participant) {
  if (typeof participant === "string") return participant;
  return String(
    participant?.id ||
    participant?.jid ||
    participant?.phoneNumber ||
    participant?.lid ||
    ""
  );
}

function groupParticipantName(participant, address) {
  if (participant && typeof participant === "object") {
    const displayName = participant.notify || participant.name || participant.pushName;
    if (displayName) return String(displayName);
  }
  return String(address || "").split("@")[0].split(":")[0] || "عضو جديد";
}

async function handleGroupParticipantUpdate(userId, sock, event) {
  const groupId = String(event?.id || event?.jid || "");
  const action = String(event?.action || "").toLowerCase();
  if (!groupId.endsWith("@g.us") || !["add", "remove"].includes(action)) return;

  const user = _deps?.getUser?.(String(userId));
  const settings = groupMessageSettingsFor(user, groupId);
  const enabled = action === "add" ? settings.welcomeEnabled : settings.goodbyeEnabled;
  const template = action === "add" ? settings.welcomeMessage : settings.goodbyeMessage;
  if (enabled !== true || !String(template || "").trim()) return;

  let groupName = String(event?.subject || groupId);
  let metadata;
  try {
    metadata = await sock.groupMetadata?.(groupId);
    groupName = String(metadata?.subject || metadata?.name || groupName);
  } catch {}

  const participants = Array.isArray(event?.participants) ? event.participants : [];
  for (const participant of participants) {
    const address = groupParticipantAddress(participant);
    if (!address) continue;
    const ownIdentities = [sock?.user?.id, sock?.user?.jid, sock?.user?.lid, sock?.user?.pn].filter(Boolean);
    if (ownIdentities.some((own) => sameWhatsAppIdentity(address, String(own)))) continue;

    const name = resolveGroupMemberName(sock, participant, metadata);
    const time = new Intl.DateTimeFormat("ar", {
      timeZone: AUTO_POST_TIME_ZONE,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date());
    const text = String(template)
      .replaceAll("_nemgrob", groupName)
      .replaceAll("_time", time)
      .replaceAll("_nem", name)
      .slice(0, 4_000);
    if (!text.trim()) continue;
    try {
      await sock.sendMessage(groupId, { text });
    } catch (error) {
      _deps?.logger?.warn?.(
        { err: String(error?.message || error), groupId, action },
        "Could not send group join/leave message"
      );
    }
  }
}

function ensureModerationListener(userId, sock = findSocket(userId)) {
  if (!sock?.ev?.on || _listeners.has(sock)) return;
  const listener = (event) => {
    if (event?.type && event.type !== "notify") return;
    for (const message of event?.messages || []) {
      rememberGroupMessageName(sock, message);
      if (!isMessageAfterCutoff(userId, message)) continue;
      const guarded = guardMessageSocket(sock, userId, message, getMessageCutoff(userId));
      void handleModeratedMessage(String(userId), guarded, message).catch(() => {});
    }
  };
  const participantListener = (event) => {
    void handleGroupParticipantUpdate(String(userId), sock, event).catch((error) => {
      _deps?.logger?.warn?.(
        { err: String(error?.message || error), groupId: event?.id },
        "Could not process group participant update"
      );
    });
  };
  sock.ev.on("messages.upsert", listener);
  sock.ev.on("group-participants.update", participantListener);
  _listenerRefs.set(sock, new Map([[String(userId), [["messages.upsert", listener], ["group-participants.update", participantListener]]]]));
  _listeners.add(sock);
}

function maskedGroupMember(participant) {
  const raw = participant?.id || participant?.jid || participant?.phoneNumber || "";
  const digits = String(raw).split("@")[0].split(":")[0].replace(/\D/g, "").replace(/^0+/, "");
  const role = participant?.admin === "superadmin"
    ? "المؤسس"
    : participant?.admin === "admin" || participant?.isAdmin === true
      ? "مشرف"
      : "عضو";
  return {
    label: digits ? `••••${digits.slice(-4)}` : "عضو",
    role,
  };
}

/** [GROUP-PROFILE v8.59.0] سوكت المجموعة لبقية أقسام الويب (كان داخلياً فقط).
 *  بروفايل المجموعة في المحادثة يحتاجه ليقرأ metadata من نفس الرقم. */
export async function findGroupSocket(userId, groupId, phoneNumber = null) {
  return await findSocketForGroup(String(userId), String(groupId || "").trim(), phoneNumber || null);
}

export async function getWebGroupDetails(userId, groupId, phoneNumber) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  // المجموعات القديمة قد لا تحمل phoneNumber؛ في هذه الحالة نفحص كل
  // سوكتات المالك ونختار السوكت الذي يملك metadata للمجموعة.
  const sock = await findSocketForGroup(userId, groupId, phoneNumber || null);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  const metadata = await sock.groupMetadata(groupId);
  if (!metadata || (metadata.id && metadata.id !== groupId)) {
    throw new Error("تعذّر جلب تفاصيل هذه المجموعة");
  }

  const participants = Array.isArray(metadata.participants) ? metadata.participants : [];
  const user = _deps?.getUser?.(userId) || {};
  const creation = Number(metadata.creation);
  const createdAt = Number.isFinite(creation) && creation > 0
    ? new Date(creation < 1e12 ? creation * 1000 : creation).toISOString()
    : null;

  return {
    id: groupId,
    name: String(metadata.subject || metadata.name || groupId),
    description: String(metadata.desc || ""),
    memberCount: Number(metadata.size) || participants.length,
    adminCount: participants.filter((participant) =>
      participant?.admin === "admin" || participant?.admin === "superadmin" || participant?.isAdmin === true
    ).length,
    createdAt,
    isAdmin: ownAccountIsAdmin(sock, metadata) === true,
    locked: metadata.announce === true,
    members: participants.slice(0, 500).map(maskedGroupMember),
    membersTruncated: participants.length > 500,
    antiLinkEnabled: (user.antiLinkGroups || []).includes(groupId),
    inspectInviteEnabled: (user.inspectInviteGroups || []).includes(groupId),
    groupMessages: groupMessageSettingsFor(user, groupId),
    lockSchedule: publicGroupLockSchedule(groupLockScheduleFor(user, groupId)),
    reminders: groupReminderItems(user)
      .filter((item) => item?.groupId === groupId)
      .map(publicGroupReminder),
    autoPosts: autoPostItems(user)
      .filter((item) => item?.groupId === groupId)
      .map(publicAutoPost),
  };
}

export async function getWebGroupInvite(userId, groupId, phoneNumber) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  const sock = await findSocketForGroup(userId, groupId, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  const metadata = await sock.groupMetadata(groupId);
  if (ownAccountIsAdmin(sock, metadata) !== true) {
    throw new Error("رابط الدعوة متاح فقط عندما يكون رقم واتساب مشرفاً");
  }
  const code = await sock.groupInviteCode?.(groupId);
  if (!code) throw new Error("تعذّر جلب رابط الدعوة");
  return { link: `https://chat.whatsapp.com/${code}` };
}

/** [GUARD] إعادة عضو مطروح إلى المجموعة */
export async function webGuardReAdd(userId, groupId, memberJid, phoneNumber = null) {
  const id = String(groupId || "").trim();
  const jid = String(memberJid || "").trim();
  if (!id.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  if (!jid || !jid.includes("@")) throw new Error("معرّف العضو غير صالح");
  const sock = await findSocketForGroup(String(userId), id, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  let status = "";
  try {
    const result = await sock.groupParticipantsUpdate(id, [jid], "add");
    status = String(Array.isArray(result) ? (result[0]?.status || "") : "");
  } catch (error) {
    throw new Error(String(error?.message || error).slice(0, 160));
  }
  if (status && status !== "200") throw new Error(`واتساب رفض الإضافة (رمز ${status}) — قد يكون العضو مانعاً للإضافة`);
  const guard = await import("../../services/group-guard.mjs");
  guard.removeKicked(String(userId), id, jid);
  return { ok: true, jid, status: status || "200" };
}

/** [GUARD] طرد عضو من لوحة الحماية فوراً + تسجيله في سجل المطرودين */
export async function webGuardKick(userId, groupId, memberJid, phoneNumber = null, reason = "") {
  const id = String(groupId || "").trim();
  const jid = String(memberJid || "").trim();
  if (!id.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  if (!jid || !jid.includes("@")) throw new Error("معرّف العضو غير صالح");
  const sock = await findSocketForGroup(String(userId), id, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  // [WA-KICK v8.28.0] تحقق حقيقي: واتساب يرجع {status:'403'} بدل رمي خطأ
  const { removeParticipant, kickErrorText } = await import("../../dist/lib/wa-kick.mjs");
  const kick = await removeParticipant(sock, id, [jid]);
  if (!kick.ok) throw new Error(`تعذّر الطرد: ${kickErrorText(kick.status)}`);
  const guard = await import("../../services/group-guard.mjs");
  const info = guard.listWarnings(String(userId), id).find((row) => row.jid === (kick.jid || jid)) || {};
  guard.recordKicked(String(userId), id, {
    jid,
    name: info.name || "",
    reason: String(reason || "").trim() || "طرد يدوي من لوحة الحماية",
    count: Number(info.count) || 0,
  });
  return { ok: true, jid, kicked: guard.listKicked(String(userId), id) };
}

/** [LEVEL-7] طرد كل المخالفين الحاليين (الذين عليهم تحذيرات) بضغطة واحدة من اللوحة */
export async function webGuardKickOffenders(userId, groupId, phoneNumber = null) {
  const id = String(groupId || "").trim();
  if (!id.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  const sock = await findSocketForGroup(String(userId), id, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  const guard = await import("../../services/group-guard.mjs");
  const rows = guard.listWarnings(String(userId), id);
  const done = [];
  const failed = [];
  const kickLib = await import("../../dist/lib/wa-kick.mjs");
  for (const row of rows) {
    try {
      const attempt = await kickLib.removeParticipant(sock, id, [row.jid]);
      if (!attempt.ok) {
        failed.push({ jid: row.jid, error: kickLib.kickErrorText(attempt.status) });
        continue;
      }
      guard.recordKicked(String(userId), id, {
        jid: row.jid,
        name: row.name || "",
        reason: "طرد جماعي للمخالفين من لوحة الحماية",
        count: Number(row.count) || 0,
      });
      done.push(row.jid);
    } catch (error) {
      failed.push({ jid: row.jid, error: String(error?.message || error).slice(0, 120) });
    }
  }
  return { ok: true, kicked: done, failed, kickedList: guard.listKicked(String(userId), id) };
}

/** [MEMBERS-VIEW] دليل أعضاء المجموعة: الاسم + الرقم الحقيقي الكامل + عدد الرسائل */
export async function webResolveActiveSocket(userId, phoneNumber = null) {
  for (const sock of findSockets(String(userId))) {
    if (!socketMatchesPhone(sock, phoneNumber)) continue;
    if (sock?.user?.id && typeof sock.sendMessage === "function") return sock;
  }
  return null;
}

export async function webGuardDirectory(userId, groupId, phoneNumber = null, options = {}) {
  const id = String(groupId || "").trim();
  if (!id.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  const sock = await findSocketForGroup(String(userId), id, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  const metadata = await sock.groupMetadata(id).catch(() => null);
  const participants = Array.isArray(metadata?.participants) ? metadata.participants : [];
  if (!participants.length) throw new Error("تعذّر تحميل أعضاء المجموعة من واتساب");
  const { resolvePhoneMap, buildGroupDirectory } = await import("../../services/group-directory.mjs");
  const { getGroupMessageCounts, describeActivity } = await import("../../services/group-activity.mjs");
  const phoneMap = await resolvePhoneMap(sock, participants).catch(() => new Map());
  const counts = getGroupMessageCounts(String(userId), id);
  const directory = buildGroupDirectory({
    participants,
    phoneMap,
    counts,
    nameFor: (participant) => resolveGroupMemberName(sock, participant, metadata),
    selfJid: sock.user?.id || "",
  });
  const search = String(options.search || "").trim().toLowerCase().slice(0, 100);
  const filtered = search
    ? directory.members.filter((member) =>
      member.name.toLowerCase().includes(search) ||
      (member.phone || "").includes(search) ||
      member.jid.includes(search))
    : directory.members;
  const limit = Math.min(Math.max(Number(options.limit) || 400, 1), 2000);
  return {
    groupId: id,
    subject: String(metadata?.subject || "").slice(0, 120),
    members: filtered.slice(0, limit),
    totals: directory.totals,
    activity: describeActivity(counts),
    truncated: filtered.length > limit,
    generatedAt: new Date().toISOString(),
  };
}

/** [MEMBERS-ACTIONS] إدارة عضو من داخل قائمة الأعضاء: ترقية/تنزيل مشرف، إزالة، إضافة. */
export async function webGuardMemberAction(userId, groupId, phoneNumber = null, input = {}) {
  const id = String(groupId || "").trim();
  if (!id.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  const action = String(input.action || "").trim();
  if (!["promote", "demote", "remove", "add"].includes(action)) throw new Error("إجراء غير معروف");
  const sock = await findSocketForGroup(String(userId), id, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  if (typeof sock.groupParticipantsUpdate !== "function") throw new Error("جلسة واتساب لا تدعم إدارة الأعضاء");
  const metadata = await sock.groupMetadata(id).catch(() => null);
  if (!metadata?.participants) throw new Error("تعذّر تحميل أعضاء المجموعة");

  const selfDigits = phoneDigitsFromAddress(sock.user?.id) || phoneDigitsFromAddress(sock.user?.pn);
  const selfEntry = (metadata.participants || []).find((p) => {
    const digits = phoneDigitsFromAddress(p.id) || phoneDigitsFromAddress(p.pn) || phoneDigitsFromAddress(p.phoneNumber);
    return digits && selfDigits && digits === selfDigits;
  });
  const isAdmin = selfEntry && ["admin", "superadmin"].includes(String(selfEntry.admin || "").toLowerCase());
  if (!isAdmin) throw new Error("البوت ليس مشرفاً في هذه المجموعة — رقِّه مشرفاً أولاً");

  let jid = String(input.jid || "").trim();
  if (action === "add") {
    const digits = String(input.phone || "").replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) throw new Error("اكتب رقم العضو بالدولة كاملاً");
    jid = `${digits}@s.whatsapp.net`;
  } else {
    if (!jid) throw new Error("اختر عضواً أولاً");
    const exists = (metadata.participants || []).some((p) => [p.id, p.jid, p.lid, p.pn].filter(Boolean).map((x) => String(x).replace(/:\d+(?=@)/, "")).includes(jid.replace(/:\d+(?=@)/, "")));
    if (!exists) throw new Error("هذا العضو ليس في المجموعة");
    if (action !== "promote" && action === "remove") {
      const digits = phoneDigitsFromAddress(jid);
      const role = String((metadata.participants || []).find((p) => String(p.id || "").replace(/:\d+(?=@)/, "") === jid.replace(/:\d+(?=@)/, ""))?.admin || "").toLowerCase();
      if (role === "superadmin") throw new Error("لا يمكن إزالة مالك المجموعة");
      if (digits && selfDigits && digits === selfDigits) throw new Error("لا يمكن للبوت إزالة نفسه");
    }
  }

  const result = await sock.groupParticipantsUpdate(id, [jid], action);
  const row = Array.isArray(result) ? result[0] : null;
  const status = String(row?.status || "").toLowerCase();
  const failed = /40[13]|403|409/.test(status) || (row?.status && !["200", "ok"].includes(status) && status !== "");
  if (failed) {
    const reason = "403" === status ? "واتساب رفض العملية (صلاحيات أو إعدادات الخصوصية)" : "تعذّر تنفيذ الإجراء";
    throw new Error(reason);
  }
  const labels = { promote: "تمت الترقية إلى مشرف", demote: "تم تنزيل المشرف إلى عضو", remove: "تمت إزالة العضو", add: "تمت إضافة العضو" };
  return { ok: true, action, jid, message: labels[action] };
}

/** [GUARD] إرسال ترحيب تجريبي للمجموعة للتأكد أن نظام الترحيب يعمل */
export async function webGuardTestWelcome(userId, groupId, phoneNumber = null, sampleJids = []) {
  const id = String(groupId || "").trim();
  if (!id.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  const sock = await findSocketForGroup(String(userId), id, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  const guard = await import("../../services/group-guard.mjs");
  const me = String(sock?.user?.id || "").split(":")[0];
  const members = Array.isArray(sampleJids) && sampleJids.length ? sampleJids.filter((jid) => String(jid).endsWith("@s.whatsapp.net") || String(jid).endsWith("@lid")) : (me ? [`${me}@s.whatsapp.net`] : []);
  const result = await guard.sendWelcomeMessage({ userId: String(userId), sock, groupJid: id, members, logger: _deps?.logger });
  if (!result?.sent) throw new Error(result?.error || "تعذر إرسال الترحيب — تأكد أن البوت مشرف في المجموعة");
  return { ok: true, count: result.count || members.length };
}

export async function setWebGroupSetting(userId, groupId, phoneNumber, setting, enabled) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  if (!["antiLink", "inspectInvite"].includes(setting)) throw new Error("إعداد المجموعة غير صالح");
  if (typeof enabled !== "boolean") throw new Error("حالة الإعداد غير صالحة");

  const sock = await findSocketForGroup(userId, groupId, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");

  const user = _deps?.getUser?.(userId);
  if (!user || typeof _deps?.saveUser !== "function") {
    throw new Error("تعذّر الوصول إلى إعدادات المستخدم");
  }
  const key = setting === "antiLink" ? "antiLinkGroups" : "inspectInviteGroups";
  const current = Array.isArray(user[key]) ? user[key] : [];
  const updated = enabled
    ? (current.includes(groupId) ? current : [...current, groupId])
    : current.filter((id) => id !== groupId);
  _deps.saveUser(userId, { [key]: updated });
  ensureModerationListener(userId, sock);

  return {
    antiLinkEnabled: setting === "antiLink" ? enabled : updated.includes(groupId),
    inspectInviteEnabled: setting === "inspectInvite" ? enabled : (user.inspectInviteGroups || []).includes(groupId),
  };
}

export async function saveWebGroupLinkWarningMessage(userId, groupId, phoneNumber, message) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  const sock = await findSocketForGroup(userId, groupId, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  const text = String(message ?? "");
  if (text.length > 1_000) throw new Error("رسالة التحذير تتجاوز 1000 حرف");
  const settings = saveGroupMessageSettings(userId, groupId, {
    antiLinkWarningMessage: text.trim(),
  });
  return { antiLinkWarningMessage: settings.antiLinkWarningMessage };
}

export async function saveWebGroupWordFilterSettings(userId, groupId, phoneNumber, input = {}) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  if (typeof input.enabled !== "boolean") throw new Error("حالة فلتر الكلمات غير صالحة");

  const sock = await findSocketForGroup(userId, groupId, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  if (typeof input.words !== "string") throw new Error("أدخل الكلمات الممنوعة كسطور منفصلة");
  if (input.words.length > 20_000) throw new Error("قائمة الكلمات تتجاوز 20000 حرف");

  const words = [];
  const seen = new Set();
  for (const rawWord of input.words.split(/\r?\n/u)) {
    const word = rawWord.trim();
    const normalized = normalizeGroupFilterTerm(word);
    if (!normalized || seen.has(normalized)) continue;
    if (word.length > 80) throw new Error("كل كلمة أو عبارة يجب ألا تتجاوز 80 حرفاً");
    seen.add(normalized);
    words.push(word);
  }
  if (words.length > 50) throw new Error("يمكن إضافة 50 كلمة أو عبارة كحد أقصى");

  const warningMessage = String(input.warningMessage ?? "").trim();
  if (warningMessage.length > 1_000) throw new Error("رسالة التنبيه تتجاوز 1000 حرف");
  const settings = saveGroupMessageSettings(userId, groupId, {
    bannedWordsEnabled: input.enabled,
    bannedWords: words,
    bannedWordWarningMessage: warningMessage,
  });
  ensureModerationListener(userId, sock);
  return {
    bannedWordsEnabled: settings.bannedWordsEnabled,
    bannedWords: settings.bannedWords,
    bannedWordWarningMessage: settings.bannedWordWarningMessage,
  };
}

export async function saveWebGroupMessageSettings(userId, groupId, phoneNumber, input = {}) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  const sock = await findSocketForGroup(userId, groupId, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  if (typeof input.welcomeEnabled !== "boolean" || typeof input.goodbyeEnabled !== "boolean") {
    throw new Error("حالة رسائل الترحيب والوداع غير صالحة");
  }
  const welcomeMessage = String(input.welcomeMessage ?? "").trim();
  const goodbyeMessage = String(input.goodbyeMessage ?? "").trim();
  if (welcomeMessage.length > 1_000 || goodbyeMessage.length > 1_000) {
    throw new Error("كل رسالة يجب ألا تتجاوز 1000 حرف");
  }
  if (input.welcomeEnabled && !welcomeMessage) {
    throw new Error("اكتب رسالة الترحيب أو أوقف تفعيلها");
  }
  if (input.goodbyeEnabled && !goodbyeMessage) {
    throw new Error("اكتب رسالة الوداع أو أوقف تفعيلها");
  }
  const settings = saveGroupMessageSettings(userId, groupId, {
    welcomeEnabled: input.welcomeEnabled,
    welcomeMessage,
    goodbyeEnabled: input.goodbyeEnabled,
    goodbyeMessage,
  });
  ensureModerationListener(userId, sock);
  return {
    welcomeEnabled: settings.welcomeEnabled,
    welcomeMessage: settings.welcomeMessage,
    goodbyeEnabled: settings.goodbyeEnabled,
    goodbyeMessage: settings.goodbyeMessage,
  };
}

export async function saveWebGroupLockSchedule(userId, groupId, phoneNumber, input = {}) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  if (typeof input.enabled !== "boolean") throw new Error("حالة الجدولة غير صالحة");

  const closeTime = String(input.closeTime || "").trim();
  const openTime = String(input.openTime || "").trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/u.test(closeTime) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/u.test(openTime)) {
    throw new Error("أدخل وقتي الفتح والإغلاق بصيغة 24 ساعة");
  }
  if (closeTime === openTime) {
    throw new Error("يجب أن يختلف وقت الفتح عن وقت الإغلاق");
  }

  let selectedPhone = String(phoneNumber || "").trim();
  if (input.enabled) {
    const access = await findGroupLockScheduleAccess(userId, groupId, phoneNumber);
    if (!access) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
    if (ownAccountIsAdmin(access.sock, access.metadata) !== true) {
      throw new Error("يجب أن يكون البوت مشرفاً لتفعيل جدولة فتح وإغلاق المجموعة");
    }
    if (typeof access.sock.groupSettingUpdate !== "function") {
      throw new Error("تغيير صلاحية الإرسال غير متاح حالياً");
    }
    selectedPhone = connectedSocketPhone(access.sock) || selectedPhone;
  }

  const saved = saveGroupLockScheduleRecord(userId, groupId, {
    enabled: input.enabled,
    closeTime,
    openTime,
    phoneNumber: selectedPhone,
    lastError: "",
    lastErrorAt: null,
  });
  return publicGroupLockSchedule(saved);
}

export async function saveWebGroupReminder(userId, groupId, phoneNumber, input = {}) {
  const access = await getAutoPostGroupAccess(userId, groupId, phoneNumber);
  const message = String(input.message || "").trim();
  if (!message || message.length > 1_000) {
    throw new Error("اكتب رسالة تذكير من حرف واحد إلى 1000 حرف");
  }
  const time = String(input.time || "").trim();
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time)) {
    throw new Error("اختر وقتاً صحيحاً بصيغة 24 ساعة");
  }
  if (!Array.isArray(input.days) || !input.days.length || input.days.length > 7 ||
      input.days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw new Error("اختر يوماً واحداً على الأقل من أيام الأسبوع");
  }
  const days = [...new Set(input.days)].sort((a, b) => a - b);
  const user = _deps?.getUser?.(access.userId);
  if (!user) throw new Error("تعذّر الوصول إلى إعدادات المستخدم");
  const items = groupReminderItems(user);
  const existing = input.reminderId
    ? groupReminderFor(user, access.groupId, input.reminderId)
    : null;
  if (input.reminderId && !existing) throw new Error("التذكير غير موجود في هذه المجموعة");
  if (!existing && items.length >= MAX_GROUP_REMINDERS_PER_USER) {
    throw new Error(`الحد الأقصى ${MAX_GROUP_REMINDERS_PER_USER} تذكيراً`);
  }
  const next = {
    ...(existing || {}),
    id: existing?.id || randomUUID(),
    groupId: access.groupId,
    phoneNumber: connectedSocketPhone(access.sock) || access.phoneNumber,
    message,
    time,
    days,
    enabled: existing ? existing.enabled === true : true,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastError: null,
  };
  const updated = existing
    ? items.map((item) => item.id === existing.id ? next : item)
    : [...items, next];
  saveGroupReminderList(access.userId, updated);
  return publicGroupReminder(next);
}

export async function setWebGroupReminderEnabled(userId, groupId, phoneNumber, reminderId, enabled) {
  const access = await getAutoPostGroupAccess(userId, groupId, phoneNumber);
  if (typeof enabled !== "boolean") throw new Error("حالة التذكير غير صالحة");
  const user = _deps?.getUser?.(access.userId);
  const reminder = groupReminderFor(user, access.groupId, reminderId);
  if (!reminder) throw new Error("التذكير غير موجود");
  const updated = groupReminderItems(user).map((item) =>
    item.id === reminder.id ? { ...item, enabled, updatedAt: new Date().toISOString(), lastError: null } : item
  );
  saveGroupReminderList(access.userId, updated);
  return publicGroupReminder({ ...reminder, enabled });
}

export async function deleteWebGroupReminder(userId, groupId, phoneNumber, reminderId) {
  const access = await getAutoPostGroupAccess(userId, groupId, phoneNumber);
  const user = _deps?.getUser?.(access.userId);
  const reminder = groupReminderFor(user, access.groupId, reminderId);
  if (!reminder) throw new Error("التذكير غير موجود");
  saveGroupReminderList(
    access.userId,
    groupReminderItems(user).filter((item) => item.id !== reminder.id),
  );
  return { ok: true };
}

export async function applyWebGroupAction(userId, groupId, phoneNumber, action, value) {
  userId = String(userId);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  if (!["rename", "description", "lock", "unlock"].includes(action)) {
    throw new Error("إجراء المجموعة غير صالح");
  }

  const sock = await findSocketForGroup(userId, groupId, phoneNumber);
  if (!sock) throw new Error("هذه المجموعة غير متاحة على رقم واتساب المختار");
  const metadata = await sock.groupMetadata(groupId);
  if (ownAccountIsAdmin(sock, metadata) !== true) {
    throw new Error("يجب أن يكون رقم واتساب مشرفاً لتعديل المجموعة");
  }

  if (action === "rename") {
    const subject = String(value || "").trim();
    if (!subject || subject.length > 25) throw new Error("اسم المجموعة مطلوب وبحد أقصى 25 حرفاً");
    if (typeof sock.groupUpdateSubject !== "function") throw new Error("تغيير اسم المجموعة غير متاح حالياً");
    await sock.groupUpdateSubject(groupId, subject);
  } else if (action === "description") {
    const description = String(value || "").trim();
    if (description.length > 512) throw new Error("الوصف يتجاوز الحد المسموح");
    if (typeof sock.groupUpdateDescription !== "function") throw new Error("تغيير وصف المجموعة غير متاح حالياً");
    await sock.groupUpdateDescription(groupId, description);
  } else {
    if (typeof sock.groupSettingUpdate !== "function") throw new Error("تغيير صلاحية الإرسال غير متاح حالياً");
    await sock.groupSettingUpdate(groupId, action === "lock" ? "announcement" : "not_announcement");
  }

  return { ok: true };
}

function attachConfiguredListeners(userId) {
  const user = _deps?.getUser?.(String(userId));
  if (hasGroupEventFeatures(user) && userId) {
    for (const sock of findSockets(String(userId))) {
      ensureModerationListener(String(userId), sock);
    }
  }
}

function recoverGroupListeners() {
  void refreshGroupWorldListeners();
  const users = _deps?.inMemoryDB?.users;
  if (!(users instanceof Map)) return;
  for (const [userId, user] of users.entries()) {
      if (hasGroupEventFeatures(user)) {
        for (const sock of findSockets(String(userId))) {
          ensureModerationListener(String(userId), sock);
        }
    }
  }
}

export function stopModerationListenerRecovery() {
  if (_listenerRecoveryTimer) clearInterval(_listenerRecoveryTimer);
  _listenerRecoveryTimer = null;
  if (_autoPostTimer) clearInterval(_autoPostTimer);
  _autoPostTimer = null;
  if (_groupWorldRewardsTimer) clearInterval(_groupWorldRewardsTimer);
  _groupWorldRewardsTimer = null;
  if (_groupLockScheduleTimer) clearInterval(_groupLockScheduleTimer);
  _groupLockScheduleTimer = null;
  if (_groupReminderTimer) clearInterval(_groupReminderTimer);
  _groupReminderTimer = null;
  _autoPostInFlight.clear();
  _autoPostSweepInFlight = false;
  _groupWorldRewardsSweepInFlight = false;
  _groupLockScheduleSweepInFlight = false;
  _groupReminderSweepInFlight = false;
}

/** يفصل كل مستمعات إدارة المجموعات المرتبطة بسوكت منتهي العمر. */
export function detachSocket({ userId, sock } = {}) {
  if (!sock) return 0;
  const wanted = userId == null ? null : String(userId);
  let removed = 0;
  const removeMap = (map) => {
    const byUser = map.get(sock);
    if (!byUser) return;
    for (const [uid, refs] of [...byUser.entries()]) {
      if (wanted != null && uid !== wanted) continue;
      for (const [event, listener] of refs || []) {
        try { sock.ev?.off?.(event, listener); } catch { }
        removed++;
      }
      byUser.delete(uid);
    }
    if (!byUser.size) map.delete(sock);
  };
  removeMap(_listenerRefs);
  removeMap(_groupWorldListenerRefs);
  _listeners.delete(sock);
  _groupWorldMessageListeners.delete(sock);
  _groupWorldParticipantListeners.delete(sock);
  return removed;
}

function controlsKeyboard(userId, groupId) {
  const user = _deps.getUser(userId);
  const links = (user.antiLinkGroups || []).includes(groupId);
  const inspect = (user.inspectInviteGroups || []).includes(groupId);
  return {
    inline_keyboard: [
      [{ text: "📨 إرسال رسالة للمجموعة", callback_data: `grp_custom_send_${groupId}` }],
      [{ text: "🔁 إرسال مكرر (حد أقصى 5)", callback_data: `grp_custom_repeat_${groupId}` }],
      [{ text: `${links ? "🟢" : "⚪"} حذف الروابط: ${links ? "مفعّل" : "متوقف"}`, callback_data: `grp_custom_links_${groupId}` }],
      [{ text: `${inspect ? "🟢" : "⚪"} فحص روابط الدعوة: ${inspect ? "مفعّل" : "متوقف"}`, callback_data: `grp_custom_inspect_${groupId}` }]
    ]
  };
}

function groupsWebAppMarkup(markup, chatId, userId) {
  if (String(chatId) !== String(userId)) return markup;
  const baseUrl = webappUrlFor(userId);
  if (!baseUrl) return markup;
  const url = `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}section=groups`;
  const rows = Array.isArray(markup?.inline_keyboard) ? markup.inline_keyboard.map((row) => [...row]) : [];
  rows.push([{ text: "🌐 فتح واجهة المجموعات", web_app: { url } }]);
  return { ...markup, inline_keyboard: rows };
}

async function sendGroupsWebApp(bot, chatId, userId) {
  if (String(chatId) !== String(userId)) {
    await bot.sendMessage(chatId, "افتح المحادثة الخاصة مع البوت واكتب /wep g لفتح واجهة المجموعات.");
    return;
  }
  const baseUrl = webappUrlFor(userId);
  if (!baseUrl) {
    await bot.sendMessage(chatId, "رابط الواجهة غير جاهز حالياً. جرّب مرة أخرى بعد تشغيل رابط الموقع.");
    return;
  }
  const url = `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}section=groups`;
  await bot.sendMessage(chatId, "افتح واجهة إدارة المجموعات:", {
    reply_markup: {
      inline_keyboard: [[{ text: "🌐 فتح واجهة المجموعات", web_app: { url } }]]
    }
  });
}

async function sendRepeatedGroupMessage(bot, chatId, sock, groupId, message, count) {
  for (let i = 0; i < count; i++) {
    try { await bot.sendChatAction?.(chatId, "typing"); } catch {}
    await sock.sendMessage(groupId, { text: message });
    if (i + 1 < count) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

export async function handleText(bot, msg) {
  if (!msg.text) return false;
  const text = msg.text;
  const chatId = msg.chat.id;
  const userId = String(msg.from?.id || "");
  attachConfiguredListeners(userId);

  if (/^\/(?:wep|web)(?:@\w+)?\s+g$/i.test(text.trim())) {
    const pending = _deps.getState?.(userId);
    if (["awaiting_custom_group_message", "awaiting_custom_group_repeat_message", "awaiting_custom_group_repeat_count"].includes(pending?.state)) {
      _deps.clearState?.(userId);
    }
    await sendGroupsWebApp(bot, chatId, userId);
    return true;
  }

  if (text === "إلغاء" || text === "/cancel") {
    const state = _deps.getState?.(userId);
    if (["awaiting_custom_group_message", "awaiting_custom_group_repeat_message", "awaiting_custom_group_repeat_count"].includes(state?.state)) {
      _deps.clearState?.(userId);
      await bot.sendMessage(chatId, "✅ تم الإلغاء.");
      return true;
    }
  }

  const state = _deps.getState?.(userId);
  if (state?.state === "awaiting_custom_group_message") {
    const groupId = String(state.data?.groupId || "");
    const sock = await findSocketForGroup(userId, groupId);
    if (!sock || !groupId.endsWith("@g.us")) {
      _deps.clearState?.(userId);
      await bot.sendMessage(chatId, "❌ تعذر الإرسال: لم أجد اتصال واتساب عضواً في هذه المجموعة.");
      return true;
    }
    if (!text.trim() || text.length > 3500) {
      await bot.sendMessage(chatId, "❌ أرسل رسالة غير فارغة وبحد أقصى 3500 حرف.");
      return true;
    }
    try {
      await sock.sendMessage(groupId, { text });
      _deps.clearState?.(userId);
      await bot.sendMessage(chatId, "✅ تم إرسال الرسالة إلى المجموعة.");
    } catch (error) {
      _deps.clearState?.(userId);
      const reason = String(error?.message || "خطأ غير معروف").slice(0, 240);
      await bot.sendMessage(chatId, `❌ فشل الإرسال: ${reason}`);
    }
    return true;
  }

  if (state?.state === "awaiting_custom_group_repeat_message") {
    if (!text.trim() || text.length > 3500) {
      await bot.sendMessage(chatId, "❌ أرسل رسالة غير فارغة وبحد أقصى 3500 حرف.");
      return true;
    }
    const trailingCount = text.match(/^(.+?)\s+([1-5٠-٥۰-۵])$/u);
    if (trailingCount) {
      const groupId = String(state.data?.groupId || "");
      const sock = await findSocketForGroup(userId, groupId);
      if (!sock || !groupId.endsWith("@g.us")) {
        _deps.clearState?.(userId);
        await bot.sendMessage(chatId, "❌ تعذر الإرسال: لم أجد اتصال واتساب عضواً في هذه المجموعة.");
        return true;
      }
      _deps.clearState?.(userId);
      try {
        await sendRepeatedGroupMessage(bot, chatId, sock, groupId, trailingCount[1].trim(), Number(asciiDigits(trailingCount[2])));
        await bot.sendMessage(chatId, `✅ اكتمل الإرسال: ${trailingCount[2]} رسالة.`);
      } catch {
        await bot.sendMessage(chatId, "⚠️ توقف الإرسال عند أول خطأ من واتساب؛ لم أعد إرسال الرسالة تلقائياً.");
      }
      return true;
    }
    _deps.setState(userId, "awaiting_custom_group_repeat_count", {
      ...(state.data || {}),
      message: text
    });
    await bot.sendMessage(chatId, "كم مرة؟ أرسل رقماً من 1 إلى 5. ويمكنك بدلاً من ذلك كتابة الرسالة والعدد معاً، مثل: `هلا 5`.");
    return true;
  }

  if (state?.state === "awaiting_custom_group_repeat_count") {
    const count = Number(asciiDigits(text));
    const groupId = String(state.data?.groupId || "");
    const message = String(state.data?.message || "");
    const sock = await findSocketForGroup(userId, groupId);
    if (!Number.isInteger(count) || count < 1 || count > 5) {
      await bot.sendMessage(chatId, "❌ العدد المسموح من 1 إلى 5 فقط.");
      return true;
    }
    if (!sock || !groupId.endsWith("@g.us") || !message) {
      _deps.clearState?.(userId);
      await bot.sendMessage(chatId, "❌ تعذر الإرسال: لا يوجد اتصال واتساب مؤكد لهذه المجموعة أو بيانات الرسالة غير متاحة.");
      return true;
    }
    _deps.clearState?.(userId);
    try {
      await sendRepeatedGroupMessage(bot, chatId, sock, groupId, message, count);
      await bot.sendMessage(chatId, `✅ اكتمل الإرسال: ${count} رسالة. تم الإرسال بفاصل زمني لتقليل التكرار المزعج.`);
    } catch {
      await bot.sendMessage(chatId, "⚠️ توقف الإرسال عند أول خطأ من واتساب؛ لم أعد إرسال الرسالة تلقائياً.");
    }
    return true;
  }

  if (text === '/groups') {
    attachConfiguredListeners(userId);
    const { groupsMenuKeyboardV2 } = await _deps._mod_groups_handler();
    await bot.sendMessage(chatId, '\u{1F465} \u0625\u062F\u0627\u0631\u0629 \u0627\u0644\u0645\u062C\u0645\u0648\u0639\u0627\u062A', {
      reply_markup: groupsWebAppMarkup(groupsMenuKeyboardV2(), chatId, userId)
    });
    return true;
  }
  return false;
}

export async function handleCallback(bot, query) {
  const data = query.data || '';
  const chatId = query.message?.chat.id;
  const userId = String(query.from.id);
  attachConfiguredListeners(userId);

  if (data === "menu_groups" || data.startsWith("grpv2_") || data.startsWith("grp_custom_") || data.startsWith("grp_") || data.startsWith("groups_")) {
    try { await bot.answerCallbackQuery?.(query.id); } catch {}
  }

  if (data.startsWith("grp_custom_")) {
    const match = data.match(/^grp_custom_(send|repeat|links|inspect)_(.+)$/);
    if (!match) return false;
    const [, action, groupId] = match;
    if (!groupId.endsWith("@g.us")) {
      await bot.sendMessage(chatId, "❌ معرّف المجموعة غير صالح.");
      return true;
    }
    const sock = action === "send" || action === "repeat"
      ? await findSocketForGroup(userId, groupId)
      : findSocket(userId);
    if (!sock) {
      await bot.sendMessage(chatId, action === "send" || action === "repeat"
        ? "❌ لم أجد اتصال واتساب عضواً في هذه المجموعة."
        : "❌ اربط واتساب أولاً.");
      return true;
    }
    if (action === "send") {
      _deps.setState(userId, "awaiting_custom_group_message", { groupId });
      await bot.sendMessage(chatId, "اكتب الرسالة التي تريد إرسالها للمجموعة:", { reply_markup: _deps.cancelKeyboard?.() });
      return true;
    }
    if (action === "repeat") {
      _deps.setState(userId, "awaiting_custom_group_repeat_message", { groupId });
      await bot.sendMessage(chatId, "اكتب الرسالة. بعد ذلك اختر عدد الإرسالات من 1 إلى 5:", { reply_markup: _deps.cancelKeyboard?.() });
      return true;
    }
    const user = _deps.getUser(userId);
    const key = action === "links" ? "antiLinkGroups" : "inspectInviteGroups";
    const existing = Array.isArray(user[key]) ? user[key] : [];
    const enabled = !existing.includes(groupId);
    const updated = enabled ? [...existing, groupId] : existing.filter((id) => id !== groupId);
    _deps.saveUser(userId, { [key]: updated });
    ensureModerationListener(userId, sock);
    const label = action === "links" ? "حذف الروابط" : "فحص روابط الدعوة";
    await bot.sendMessage(chatId, `${enabled ? "✅ تم التفعيل" : "⏸️ تم الإيقاف"}: ${label}.\n${action === "links" ? "الحذف يحتاج أن يكون رقم واتساب المرتبط مشرفاً وله صلاحية حذف الرسائل." : "يفحص روابط دعوة واتساب فقط، ولا ينضم إلى المجموعات."}`, {
      reply_markup: controlsKeyboard(userId, groupId)
    });
    return true;
  }

  if (data === 'menu_groups' || data.startsWith('grpv2_')) {
    try {
      await _deps.handleGroupsV2(bot, chatId, userId, data);
      if (data === "menu_groups") await sendGroupsWebApp(bot, chatId, userId);
      if (data.startsWith("grpv2_info_")) {
        const groupId = data.slice("grpv2_info_".length);
        if (groupId.endsWith("@g.us")) {
          await bot.sendMessage(chatId, "إجراءات إضافية للمجموعة:", { reply_markup: controlsKeyboard(userId, groupId) });
        }
      }
    } catch (error) {
      await bot.sendMessage(chatId, `تعذر فتح قسم المجموعات: ${error?.message || 'خطأ غير معروف'}`);
    }
    return true;
  }

  if (data.startsWith('grp_') || data.startsWith('groups_')) {
    try {
      const handled = await _deps.handleGroupsCallback(bot, chatId, userId, data);
      if (!handled) await _deps.handleGroupsV2(bot, chatId, userId, data);
    } catch (error) {
      await bot.sendMessage(chatId, `تعذر تنفيذ عملية المجموعات: ${error?.message || 'خطأ غير معروف'}`);
    }
    return true;
  }

  if (
    data.startsWith('group_') ||
    data.startsWith('groupinfo_') ||
    data.startsWith('expfmt_') ||
    data.startsWith('kickall_confirm_')
  ) {
    await _deps.handleGroupsV2(bot, chatId, userId, data);
    return true;
  }

  return false;
}
