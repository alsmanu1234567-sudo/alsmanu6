// ═══════════════════════════════════════════════════════════════════
// forward.mjs — قسم التحويل الشامل (نسخة معزولة لكل مستخدم)
// [FIX-PER-USER] كل مستخدم يرى قنواته وقواعده ومجموعاته فقط
// تحويل الرسائل بين القنوات والمجموعات والأشخاص تلقائياً
// ═══════════════════════════════════════════════════════════════════
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "crypto";

// [PIPELINE-FIX] كاش في الذاكرة — يقضي على readFileSync لكل رسالة
import {
  getRules      as _cacheGetRules,
  getChats      as _cacheGetChats,
  invalidate    as _cacheInvalidate,
  initRulesCache,
} from "../engine/rules-cache.mjs";

import { webappUrlFor } from "./webapp-auth.mjs";
import { destinationsOf, sourcesOf, normalizeTargetList, buildDestinations, checkTargetLimits, findSelfLoop, TARGET_LIMITS, normalizePhone } from "../services/forward-targets.mjs";
// [ANY-TYPE v8.86.0] تصنيف كل أنواع الرسائل — لا نوع يُسقَط
import { classifyMessage, buildPayload, textOf, describeKind, isRewritable } from "../services/forward-types.mjs";
import { sortGroups } from "./lib/group-sort.mjs";
import { listPins, togglePin } from "./lib/group-pins.mjs";

/** [GROUP-SORT] ترتيب مجموعات اللوحة بنفس منطق البوت (المثبَّتة أولاً ثم أبجدياً). */
function _sortGroupsFor(uid, groups) {
  try {
    return sortGroups(
      (Array.isArray(groups) ? groups : []).map((g) => ({ ...g, id: g.id || g.jid, subject: g.subject || g.name })),
      listPins(uid)
    );
  } catch { return Array.isArray(groups) ? groups : []; }
}
function _pinnedFor(uid) {
  try { return listPins(uid); } catch { return []; }
}
/** تبديل تثبيت مجموعة من لوحة الويب. */
export function webToggleGroupPin(uid, groupId) {
  const pins = togglePin(String(uid), String(groupId || ""));
  return { ok: true, pinned: pins };
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "..", "data");
const RULES_FILE = join(DATA_DIR, "forward-rules.json");
const CHATS_FILE = join(DATA_DIR, "forward-chats.json");

if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });

// تهيئة الكاش فوراً عند تحميل الوحدة
initRulesCache(RULES_FILE, CHATS_FILE);

// ─── مرجع البوت والسوكت ────────────────────────────────────────────
let _bot = null;
let _sock = null;
const DEV_ID = "7428421245";

// [FIX-PER-USER] سوكتات كل رقم واتساب مربوط: phone → { sock, ownerUid }
const _socksByNumber = new Map();

export function initForward(bot) { _bot = bot; }
export function setForwardSock(sock) { _sock = sock; }

// يُستدعى من index.mjs عند كل اتصال ناجح لرقم — يسجّل سوكته مع مالكه
export function registerForwardSock(phoneNumber, sock, ownerUid) {
  if (!phoneNumber || !sock) return;
  const prev = _socksByNumber.get(phoneNumber);
  _socksByNumber.set(phoneNumber, {
    sock,
    ownerUid: ownerUid != null ? String(ownerUid) : (prev?.ownerUid || null),
  });
}
export function unregisterForwardSock(phoneNumber, ownerUid) {
  if (!phoneNumber) return;
  const entry = _socksByNumber.get(phoneNumber);
  if (ownerUid != null && entry?.ownerUid && entry.ownerUid !== String(ownerUid)) return;
  _socksByNumber.delete(phoneNumber);
  if (entry?.sock && entry.sock === _sock) {
    const next = _socksByNumber.values().next().value;
    _sock = next ? next.sock : null;
  }
}

function _normalizePhone(value) {
  // [FIX-PHONE v8.92.1] بادئة الاتصال الدولي 00 ليست جزءاً من الرقم —
  // إبقاؤها يجعل "00966…" لا يطابق "966…" فتُتخطّى القاعدة بصمت.
  return String(value || "").replace(/[^0-9]/g, "").replace(/^00+/, "");
}
function _samePhone(a, b) {
  const x = _normalizePhone(a), y = _normalizePhone(b);
  return !!x && !!y && x === y;
}
// [FIX-PER-USER] مع uid: أرقام هذا المستخدم فقط. بدون uid: الكل (توافق عكسي)
export function getConnectedForwardNumbers(uid) {
  const out = [];
  for (const [phone, entry] of _socksByNumber.entries()) {
    if (uid != null && entry.ownerUid && entry.ownerUid !== String(uid)) continue;
    if (uid != null && !entry.ownerUid) continue; // رقم بلا مالك معروف لا يُعرض لأحد غير مالكه
    out.push(phone);
  }
  // توافق عكسي: استدعاء بدون uid يرجع كل الأرقام
  if (uid == null) {
    return Array.from(_socksByNumber.keys());
  }
  return out;
}
function _sockForNumber(phoneNumber) {
  // [USER-ISOLATION] لا fallback لسوكت عام — الرقم المطلوب فقط.
  // مفاتيح التسجيل قد تحتوي + أو مسافات بينما الويب آب يرسل صيغة أخرى.
  const wanted = _normalizePhone(phoneNumber);
  if (!wanted) return null;
  for (const [key, entry] of _socksByNumber.entries()) {
    if (_normalizePhone(key) === wanted) return entry?.sock || null;
  }
  return null;
}

function _socketIsUsable(sock) {
  if (!sock?.sendMessage) return false;
  const state = sock?.ws?.readyState;
  return typeof state !== "number" || state === 1;
}

function _socketPhone(sock) {
  try {
    const user = sock?.user || {};
    const raw = user.pn || user.phoneNumber || user.id || user.jid || "";
    return _normalizePhone(String(raw).split(":")[0].split("@")[0]);
  } catch { return ""; }
}

function _ownedEntryForPhone(uid, phoneNumber) {
  const wanted = _normalizePhone(phoneNumber);
  if (!wanted) return null;
  for (const [key, entry] of _socksByNumber.entries()) {
    if (String(entry?.ownerUid) !== String(uid)) continue;
    if (_normalizePhone(key) === wanted) return { key, ...entry };
  }
  return null;
}
/** [CHATS v8.59.0] سوكت رقم يملكه هذا المستخدم (للويب آب وقسم الشات).
 *  كان محجوباً داخلياً فتفشل بطاقة المجموعة وبروفايل الشخص بعد إعادة التشغيل. */
export function sockForNumber(uid, phoneNumber) {
  const entry = _ownedEntryForPhone(uid, phoneNumber);
  return _socketIsUsable(entry?.sock) ? entry.sock : null;
}

// [SESSION-RESOLVER] مُحلّل احتياطي يُحقن من index.mjs — يبحث في مخزن جلسات
// البوت الرئيسي (inMemoryDB.sessions) بنفس طريقة بقية أقسام البوت.
// هذا يضمن أن قسم التحويلات والـ WebApp يجدان الجلسة حتى لو لم يُسجَّل
// السوكت في السجل المحلي (مثلاً بعد استعادة جلسة عند إعادة التشغيل).
let _sessionResolver = null;
export function setForwardSessionResolver(fn) { _sessionResolver = fn; }

// أفضل سوكت متاح لمستخدم معيّن (أول رقم يملكه)
function _sockForUser(uid) {
  uid = String(uid);
  for (const entry of _socksByNumber.values()) {
    if (entry.ownerUid === uid && entry.sock) return entry.sock;
  }
  // احتياطي: مخزن الجلسات الرئيسي للبوت (خاص بهذا المستخدم فقط)
  if (_sessionResolver) {
    try { return _sessionResolver(uid) || null; } catch { return null; }
  }
  return null;
}
function _ownerOfSock(sock) {
  for (const entry of _socksByNumber.values()) {
    if (entry.sock === sock) return entry.ownerUid;
  }
  return null;
}
function _ownNumberOfSock(sock) {
  try {
    return "+" + (sock?.user?.id || "").split(":")[0].split("@")[0].replace(/[^0-9]/g, "");
  } catch { return null; }
}

// [LOG] إشعارات تيليجرام معطّلة بطلب المستخدم
function _fwLog(_text) { /* disabled */ }

// ─── إدارة البيانات (معزولة لكل مستخدم) ────────────────────────────
function loadRules() {
  try { return JSON.parse(readFileSync(RULES_FILE, "utf8")); }
  catch { return []; }
}
// [SAFE-WRITE v8.92.1] كتابة ذرّية (ملف مؤقت ثم إعادة تسمية). الكتابة المباشرة
// كانت تُعرّض القراءة المتزامنة لملف نصف مكتوب ⇒ JSON غير صالح ⇒ loadRules
// تُرجع [] ⇒ كل قواعد التحويل تختفي بصمت.
function _atomicWrite(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, text, "utf8");
    renameSync(tmp, file);
    return true;
  } catch {
    try { writeFileSync(file, text, "utf8"); return true; } catch { return false; }
  } finally {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { }
  }
}
// معرّفات حُذفت صراحةً — تمنع دمج الحفظ من إحيائها
const _deletedRuleIds = new Set();

function saveRules(rules) {
  // [SAFE-WRITE v8.92.1] دمج قبل الكتابة: قاعدة أضافها طلب آخر بين قراءتنا
  // وكتابتنا كانت تُمحى. نُبقي كل قاعدة على القرص لم تُحذف صراحةً.
  let next = Array.isArray(rules) ? rules.slice() : [];
  try {
    const onDisk = JSON.parse(readFileSync(RULES_FILE, "utf8"));
    if (Array.isArray(onDisk)) {
      const have = new Set(next.map((r) => r?.id).filter(Boolean));
      for (const r of onDisk) {
        if (!r?.id || have.has(r.id) || _deletedRuleIds.has(r.id)) continue;
        next.push(r);
      }
    }
  } catch { }
  _atomicWrite(RULES_FILE, JSON.stringify(next, null, 2));
  _cacheInvalidate();
}
function loadChats() {
  const main = _readChatsFile(CHATS_FILE);
  if (main) return main;
  // [KEEP-CHANNELS] الملف تالف أو مفقود ⇒ لا نُرجع قائمة فارغة فوراً (هذا
  // كان يمحو القنوات نهائياً عند أول كتابة بعد تلف الملف).
  const bak = _readChatsFile(_chatsBackupFile());
  if (bak) {
    try { console.warn("[FORWARD] ملف القنوات/المجموعات تالف — استُعيد من النسخة الاحتياطية"); } catch { }
    return bak;
  }
  return { groups: [], channels: [] };
}
function saveChats(chats) {
  const text = JSON.stringify(chats, null, 2);
  _atomicWrite(CHATS_FILE, text);
  // نسخة احتياطية دائماً ⇒ تلف الملف لم يعد يعني فقدان القنوات
  try { _atomicWrite(_chatsBackupFile(), text); } catch { }
  _cacheInvalidate();
}

// [FIX-PER-USER] ترحيل البيانات القديمة (بلا ownerUid) إلى المطوّر — مرة واحدة
(function _migrateLegacy() {
  try {
    let dirty = false;
    const chats = loadChats();
    for (const g of chats.groups)   { if (!g.ownerUid) { g.ownerUid = DEV_ID; dirty = true; } }
    for (const c of chats.channels) { if (!c.ownerUid) { c.ownerUid = DEV_ID; dirty = true; } }
    if (dirty) saveChats(chats);
    let rdirty = false;
    const rules = loadRules();
    for (const r of rules) { if (!r.ownerUid) { r.ownerUid = DEV_ID; rdirty = true; } }
    if (rdirty) saveRules(rules);
  } catch {}
})();

// [CH-SEARCH v8.95.0] 🔎 بحث القنوات العامة + تخزين صورها
import {
  searchChannels as _chSearch,
  searchChannelsDeep as _chSearchDeep,   // [v8.98.7] بحث موسّع
  getChannelPage as _chPage,
  cacheChannelImage as _chCacheImage,
  readChannelImage as _chReadImage,
  ChannelSearchError as _ChSearchError,
} from "../services/channel-search.mjs";

// ─── وصول معزول لكل مستخدم ─────────────────────────────────────────
export function userRules(uid) {
  uid = String(uid);
  return loadRules().filter((r) => String(r.ownerUid) === uid);
}
export function userChannels(uid) {
  uid = String(uid);
  return loadChats().channels.filter((c) => String(c.ownerUid) === uid);
}
export function userGroups(uid, phoneNumber = null) {
  uid = String(uid);
  return loadChats().groups.filter((g) =>
    String(g.ownerUid) === uid &&
    (phoneNumber == null || _samePhone(g.phoneNumber, phoneNumber) || !g.phoneNumber)
  );
}
/**
 * [CH-PICTURE v8.95.0] 🐛 كانت الصورة تُحسب في webPreviewChannel ثم **تُهمَل**
 * هنا (كان يُحفظ {id, name, phoneNumber} فقط) ⇒ كل قناة مضافة تظهر بلا صورة
 * مهما أُعيد التشغيل. الآن نحفظ picture + subscribers + description + inviteCode.
 */
const _CHANNEL_KEEP = ["id", "name", "phoneNumber", "picture", "pictureFile", "subscribers", "description", "inviteCode", "slug", "followers", "channelKey"];
function _pickChannelFields(ch, keepIdAsName) {
  const out = {};
  for (const k of _CHANNEL_KEEP) if (ch[k] !== undefined && ch[k] !== null) out[k] = ch[k];
  if (keepIdAsName) out.name = ch.id;
  return out;
}
function addUserChannel(uid, ch) {
  uid = String(uid);
  const chats = loadChats();
  const clean = _pickChannelFields(ch, !!ch.keepIdAsName);
  const existing = chats.channels.find((c) => c.id === ch.id && String(c.ownerUid) === uid);
  if (existing) {
    // [CH-PICTURE v8.95.0] موجودة مسبقاً لكن بلا صورة؟ نُكمل الناقص بدل رفض الإضافة
    let touched = false;
    // [v8.98.6] ⑦ 🔴 قائمة «إكمال الناقص» كانت بلا `name` وبلا `pictureFile`.
    //    النتيجة: قناة محفوظة سابقاً بلا اسم تبقى بلا اسم **للأبد**، حتى لو
    //    أعدت إضافتها بعنوان صحيح — لأن الفرع يعود false قبل أي تحديث للاسم.
    //    الآن: الاسم يُستبدل إن كان القديم رقماً، والصورة تُكمل إن نقصت.
    for (const k of ["picture", "pictureFile", "subscribers", "description", "inviteCode", "slug", "channelKey"]) {
      if (!existing[k] && clean[k] != null) { existing[k] = clean[k]; touched = true; }
    }
    // الاسم: نُصلح الرقم باسم صالح فقط (لا نطمس اسماً جيداً)
    if (_isBadChannelName(existing.name) && !_isBadChannelName(clean.name)) {
      existing.name = clean.name; touched = true;
    }
    if (touched) { saveChats(chats); _cacheInvalidate(); }
    if (touched) { saveChats(chats); _cacheInvalidate(); }
    return false;
  }
  chats.channels.push({ ...clean, ownerUid: uid, addedAt: Date.now() });
  saveChats(chats);
  _cacheInvalidate();
  return true;
}
function removeUserChannel(uid, chId) {
  uid = String(uid);
  const chats = loadChats();
  const before = chats.channels.length;
  chats.channels = chats.channels.filter((c) => !(c.id === chId && String(c.ownerUid) === uid));
  if (chats.channels.length === before) return false;
  saveChats(chats);
  return true;
}
function setUserGroups(uid, groups, phoneNumber) {
  uid = String(uid);
  const phone = _normalizePhone(phoneNumber);
  if (!phone) throw new Error("تعذّر تحديد رقم واتساب المرتبط بهذه المجموعات");
  const chats = loadChats();
  chats.groups = chats.groups.filter((g) =>
    !(String(g.ownerUid) === uid && (!_normalizePhone(g.phoneNumber) || _samePhone(g.phoneNumber, phone)))
  );
  for (const g of groups) chats.groups.push({
    id: g.id,
    name: g.name,
    members: g.members || 0,
    ownerUid: uid,
    phoneNumber: phone,
  });
  saveChats(chats);
}

export function purgeForwardNumber(uid, phoneNumber) {
  uid = String(uid);
  const phone = _normalizePhone(phoneNumber);
  if (!phone) return { groups: 0, channels: 0, rules: 0 };
  const chats = loadChats();
  const beforeGroups = chats.groups.length;
  const beforeChannels = chats.channels.length;
  chats.groups = chats.groups.filter((g) =>
    !(String(g.ownerUid) === uid && _samePhone(g.phoneNumber, phone))
  );
  chats.channels = chats.channels.filter((c) =>
    !(String(c.ownerUid) === uid && _samePhone(c.phoneNumber, phone))
  );
  saveChats(chats);
  const rules = loadRules();
  const kept = rules.filter((r) =>
    !(String(r.ownerUid) === uid && _samePhone(r.sourceNumber, phone))
  );
  saveRules(kept);
  unregisterForwardSock(phoneNumber, uid);
  const state = gs(uid);
  if (_samePhone(state.fwNumber, phone)) cs(uid);
  return {
    groups: beforeGroups - chats.groups.length,
    channels: beforeChannels - chats.channels.length,
    rules: rules.length - kept.length,
  };
}

// ─── حالة الجلسة (في الذاكرة) ──────────────────────────────────────
const SESSION = new Map();
function gs(uid) { return SESSION.get(uid) || {}; }
function ss(uid, data) { SESSION.set(uid, { ...gs(uid), ...data }); }
function cs(uid) { SESSION.delete(uid); }

// ─── جلب المجموعات من واتساب ──────────────────────────────────────
// [GROUPS-PROVIDER] مزوّد يُحقن من index.mjs — نفس دالة قسم المجموعات الشغّالة
// (كاش inMemoryDB.groupsCache + 3 محاولات) فيعيد أسماء حقيقية وعدد الأعضاء
let _groupsProvider = null;
export function setForwardGroupsProvider(fn) { _groupsProvider = fn; }

function _mapGroup(g) {
  return {
    id: g.id,
    name: (g.subject && String(g.subject).trim()) || (g.name && String(g.name).trim()) || g.id,
    members: g.participants?.length || g.size || 0,
  };
}

async function fetchGroups(sockOverride, uid, force) {
  // عند تمرير سوكت صريح (تحديث رقم محدد) يجب أن يسبق المزوّد العام؛
  // المزوّد قد يعيد كاش الرقم النشط القديم في بيئة متعددة الأرقام.
  const direct = async (sock) => {
    if (!sock?.groupFetchAllParticipating) return [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const groups = await sock.groupFetchAllParticipating();
        const list = Object.values(groups || {});
        if (list.length > 0) return list.map(_mapGroup);
      } catch {}
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1500));
    }
    return [];
  };
  if (sockOverride) return direct(sockOverride);
  // مزوّد قسم المجموعات (كاش + إعادة محاولات) كاحتياطي.
  if (uid && _groupsProvider) {
    try {
      const raw = await _groupsProvider(String(uid), !!force);
      if (Array.isArray(raw) && raw.length > 0) return raw.map(_mapGroup);
    } catch {}
  }
  return [];
}

// ─── مساعد: جلب اسم القناة من صفحتها على الويب (fallback بدون sock) ─
function _decodeHtmlEntities(str) {
  if (!str) return str;
  const _safeCP = (cp) => {
    try {
      return (cp > 0 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF))
        ? String.fromCodePoint(cp) : "";
    } catch { return ""; }
  };
  return str
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, h) => _safeCP(parseInt(h, 16)))
    .replace(/&#([0-9]{1,7});/g,         (_, d) => _safeCP(parseInt(d, 10)))
    .replace(/&amp;/g,  '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/[\u200E\u200F\u202A-\u202E\uFEFF]/g, '').trim();
}

// ═══════════════════════════════════════════════════════════════════════════
// [v8.98.6] 🔴 أربعة أعطال في «إضافة قناة»: بطء 5 دقائق + اسم/صورة يختفيان.
//
// ① البطء: `newsletterMetadata` كانت تُستدعى بلا مهلة ولا كاش. واتساب يبطئ/
//    يعلّق أحياناً ⇒ النداء ينتظر عشرات الثواني ⇒ الزر يبدو ميتاً 5 دقائق.
//    الحل: كاش 10 دقائق + مهلة 8 ثوانٍ + الرجوع للصفحة فوراً.
//
// ② الاسم = أرقام: `webPreviewChannel` تقرأ meta.name من واتساب. بعض القنوات
//    تُرجع **الاسم بدل الرقم** (أو اسماً رقمياً) ⇒ الحفظ يكتب الرقم.
//    المعاينة كانت تعرض الاسم من الصفحة (webName) لكن **الحفظ يستخدم
//    preview.name من واتساب فقط** ⇒ يضيع الاسم بين العرض والحفظ.
//    الحل: `_isBadChannelName` + بديل من الصفحة + كاش آخر اسم جيد.
//
// ③ الصورة: `fw_chsave` يحفظ `{id, name}` فقط — تُرمى الصورة بالكامل.
// ④ `addUserChannel` عند وجود القناة مسبقاً كان «يُكمل» picture/subscribers
//    لكن **لا name ولا pictureFile** ⇒ قناة بلا اسم تبقى بلا اسم للأبد.
// ═══════════════════════════════════════════════════════════════════════════

/** اسم صالح للعرض؟ يرفض الفراغ والأرقام فقط وأسماء النظام. */
export function _isBadChannelName(n) {
  const v = String(n == null ? "" : n).trim();
  if (!v) return true;
  if (/^\d+$/.test(v)) return true;                         // 120363... أو 249...
  if (/^[\d\s._+()-]+$/.test(v)) return true;               // أرقام ورموز فقط
  if (/^\+?\d[\d\s-]{6,}$/.test(v)) return true;            // رقم هاتف
  if (/^\s*(?:📺\s*)?\d+(@newsletter)?\s*$/.test(v)) return true;
  // [v8.98.6] ⑬ أسماء النظام العامة التي تُرجعها صفحة whatsapp.com/channel
  //    بدل اسم القناة الحقيقي. كانت تُحفظ كاسم قناة ⇒ «قناة على واتساب» في القائمة.
  const low = v.toLowerCase().replace(/\s+/g, " ").trim();
  if ([
    "whatsapp channel", "whatsapp", "قناة على واتساب", "قناة واتساب",
    "قناة على واتساب.", "channel", "whatsapp channel.", "قناة",
    "untitled", "بدون اسم", "بدون عنوان", "no name",
  ].includes(low)) return true;
  // "X على واتساب" / "X on WhatsApp" حين يكون X رقماً أو فارغاً
  if (/^(?:\d+|)\s*(?:على|on)\s*واتساب\.?$/i.test(low)) return true;
  return false;
}

const _CH_META_TTL = 10 * 60 * 1000;   // 10 دقائق
const _CH_META_MAX = 500;
const _chMetaCache = new Map();        // key → { at, meta }
const _chNameMemo = new Map();         // inviteCode|jid → آخر اسم جيد (لا يُحذف بسرعة)

function _chMetaGet(key) {
  const hit = _chMetaCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > _CH_META_TTL) { _chMetaCache.delete(key); return null; }
  return hit.meta;
}
function _chMetaSet(key, meta) {
  if (!meta) return;
  if (_chMetaCache.size > _CH_META_MAX) {
    // إسقاط الأقدم
    for (const k of [..._chMetaCache.keys()].slice(0, 100)) _chMetaCache.delete(k);
  }
  _chMetaCache.set(key, { at: Date.now(), meta });
}
function _chNameRemember(key, name) {
  if (!key || _isBadChannelName(name)) return;
  if (_chNameMemo.size > _CH_META_MAX) {
    for (const k of [..._chNameMemo.keys()].slice(0, 100)) _chNameMemo.delete(k);
  }
  _chNameMemo.set(String(key), String(name).trim());
}
function _chNameRecall(key) {
  return key ? (_chNameMemo.get(String(key)) || null) : null;
}

/**
 * [v8.98.6] جلب ميتاداتا القناة بمهلة صارمة + كاش + إعادة محاولة واحدة.
 * لا ينتظر أكثر من ثانيتين × محاولتين مهما فعل واتساب.
 */
export async function _chMetaTimed(sock, type, key, { timeoutMs = 8000, cacheKey = null } = {}) {
  if (!sock?.newsletterMetadata) return null;
  const ck = cacheKey || `${type}:${key}`;
  const cached = _chMetaGet(ck);
  if (cached) return cached;

  const attempt = async (ms) => {
    let timer = null;
    try {
      return await Promise.race([
        sock.newsletterMetadata(type, key),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("TIMEOUT")), ms); }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  };

  for (const ms of [timeoutMs, Math.min(timeoutMs, 5000)]) {
    try {
      const meta = await attempt(ms);
      if (meta?.id) { _chMetaSet(ck, meta); _chNameRemember(ck, meta.name); return meta; }
    } catch { /* محاولة تالية */ }
  }
  return null;
}

async function _fetchChannelWebInfo(inviteCode) {
  try {
    const url = `https://www.whatsapp.com/channel/${inviteCode}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "ar,en;q=0.9",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    let name = null, image = null;
    const ogMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    if (ogMatch) {
      const raw = _decodeHtmlEntities(ogMatch[1])
        .replace(/ [\|\-] WhatsApp.*/i, "").replace(/ - \u0642\u0646\u0627\u0629 \u0639\u0644\u0649 \u0648\u0627\u062A\u0633\u0627\u0628.*/i, "").trim();
      if (raw && raw.length > 0 && raw !== "WhatsApp") name = raw;
    }
    if (!name) {
      const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
      if (titleMatch) {
        const raw = _decodeHtmlEntities(titleMatch[1])
          .replace(/ [\|\-] WhatsApp.*/i, "").replace(/ - \u0642\u0646\u0627\u0629 \u0639\u0644\u0649 \u0648\u0627\u062A\u0633\u0627\u0628.*/i, "").trim();
        if (raw && raw.length > 0 && raw !== "WhatsApp") name = raw;
      }
    }
    const imgMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    if (imgMatch) image = _decodeHtmlEntities(imgMatch[1]);
    return (name || image) ? { name, image } : null;
  } catch {
    return null;
  }
}

async function _fetchChannelNameFromWeb(inviteCode) {
  const info = await _fetchChannelWebInfo(inviteCode);
  return info?.name || null;
}

// ─── مساعد: جلب وعرض معلومات قناة واتساب (newsletter) ─────────────
async function _fetchAndShowNewsletter(uid, type, key, displayFn) {
  const sock = _sockForUser(uid);
  if (!sock) {
    await displayFn("⚠️ *واتساب غير متصل*\n\nاربط رقم واتساب أولاً ثم حاول مجدداً.", {
      inline_keyboard: [[{ text: "🔙 رجوع", callback_data: "fw_chm" }]],
    });
    return;
  }
  try {
    const meta = await sock.newsletterMetadata(type, key);
    if (!meta || !meta.id) throw new Error("no result");
    let _metaRawName = (typeof meta.name === "string" ? meta.name.trim() : "") || "";
    if (!_metaRawName || /^\d+$/.test(_metaRawName)) {
      if (type === "invite") {
        const _webN = await _fetchChannelNameFromWeb(key);
        if (_webN) _metaRawName = _webN;
      }
    }
    const name = _metaRawName || meta.id;
    const desc = typeof meta.description === "string" && meta.description ? meta.description.slice(0, 200) : "";
    const subs = meta.subscribers ? Number(meta.subscribers).toLocaleString("ar-SA") : "—";
    const verified = meta.verification === "VERIFIED" ? " ✅" : "";
    ss(uid, { chSearchResult: { id: meta.id, name, type, key } });
    await displayFn(
      `📺 *${name}${verified}*\n\n👥 المشتركون: ${subs}${desc ? "\n\n📝 " + desc : ""}`,
      {
        inline_keyboard: [
          [{ text: "📥 اشتراك في القناة", callback_data: "fw_chfollow" }],
          [{ text: "💾 حفظ في قائمة القنوات", callback_data: "fw_chsave" }],
          [{ text: "🖼️ تنزيل بروفايل القناة", callback_data: "fw_chpic" }],
          [{ text: "🔄 تحديث المعلومات", callback_data: "fw_chref" }],
          [{ text: "🔍 بحث عن قناة أخرى", callback_data: "fw_ch_search" }],
          backHome("fw_chm"),
        ],
      }
    );
  } catch {
    await displayFn(
      `❌ *لم يتم العثور على القناة*\n\nتأكد من:\n• صحة الرابط أو JID\n• أن القناة عامة وموجودة\n• أن واتساب متصل`,
      {
        inline_keyboard: [
          [{ text: "🔍 حاول مرة أخرى", callback_data: "fw_ch_search" }],
          backHome("fw_chm"),
        ],
      }
    );
  }
}

// ─── حذف الروابط ──────────────────────────────────────────────────
function removeLinks(text) {
  if (!text) return "";
  return text
    .replace(/https?:\/\/[^\s<>]*/gi, "")
    .replace(/www\.[^\s<>]*/gi, "")
    .replace(/bit\.ly\/[^\s]*/gi, "")
    .replace(/t\.me\/[^\s]*/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}
function hasLinks(text) {
  return /https?:\/\/|www\.|bit\.ly\/|t\.me\//i.test(text || "");
}

// ─── استخراج نص الرسالة ─────────────────���──────────────────────────
/** [FW-UNWRAP v8.84.0] يفكّ أغلفة واتساب (مؤقتة/عرض-مرة/معدَّلة) للوصول للمحتوى الحقيقي.
 *  بدونه كانت فلترة الروابط/الصور/الفيديو **لا تعمل إطلاقاً** على الرسائل المؤقتة
 *  ⇒ رسالة تختفي فيها صورة ورابط تُمرَّر كاملة رغم تفعيل «حذف الروابط». */
function unwrapForwardMessage(message) {
  let m = message || {};
  for (let i = 0; i < 6; i++) {
    const next = m.ephemeralMessage?.message
      || m.viewOnceMessage?.message
      || m.viewOnceMessageV2?.message
      || m.viewOnceMessageV2Extension?.message
      || m.documentWithCaptionMessage?.message
      || m.editedMessage?.message
      || null;
    if (!next) break;
    m = next;
  }
  return m;
}

function extractMsgText(msg) {
  const m = unwrapForwardMessage(msg?.message);
  if (!m) return "";
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedDisplayText ||
    m.listResponseMessage?.title ||
    ""
  );
}

// ═══════════════════════════════════════════════════════════════════
// معالجة رسائل واتساب — تطبيق قواعد التحويل
// ═══════════════════════════════════════════════════════════════════
/**
 * [FORWARD-V2 v8.81.0] 📊 إحصاءات كل قاعدة + سجل نشاط حيّ.
 * سبب الحاجة: الواجهة كانت تعرض «مفعلة تقريباً» بلا أي دليل أن التحويل يعمل.
 * الآن: عدد المحوَّل، المتخطّى، الفاشل، وآخر وقت لكل قاعدة.
 */
const _fwStats = new Map(); // ruleId -> { sent, skipped, failed, lastAt, lastError }
const _FW_STATS_MAX = 500;
const _fwActivity = [];     // آخر 60 حدثاً { at, ruleId, jid, ok, reason }
const _FW_ACTIVITY_MAX = 60;

function _fwStatOf(ruleId) {
  if (!_fwStats.has(ruleId)) _fwStats.set(ruleId, { sent: 0, skipped: 0, failed: 0, lastAt: 0, lastError: null });
  return _fwStats.get(ruleId);
}
function _fwTrack(ruleId, kind, extra = {}) {
  try {
    const st = _fwStatOf(ruleId);
    if (kind === "sent") st.sent++; else if (kind === "skipped") st.skipped++; else st.failed++;
    st.lastAt = Date.now();
    if (extra.error) st.lastError = String(extra.error).slice(0, 160);
    _fwActivity.unshift({ at: Date.now(), ruleId, kind, ...extra });
    if (_fwActivity.length > _FW_ACTIVITY_MAX) _fwActivity.length = _FW_ACTIVITY_MAX;
    if (_fwStats.size > _FW_STATS_MAX) {
      const oldest = [..._fwStats.entries()].sort((a, b) => (a[1].lastAt || 0) - (b[1].lastAt || 0))[0];
      if (oldest) _fwStats.delete(oldest[0]);
    }
  } catch { }
}

/** يُعيد إحصاءات قواعد مستخدم + آخر النشاط (للواجهة). */
export function forwardStatsFor(uid) {
  uid = String(uid);
  const ids = new Set(userRules(uid).map((r) => r.id));
  const stats = {};
  for (const [id, st] of _fwStats) if (ids.has(id)) stats[id] = st;
  return { stats, activity: _fwActivity.filter((a) => ids.has(a.ruleId)).slice(0, 30) };
}

/** يصفّي إحصاءات قاعدة محذوفة. */
export function forwardStatsForget(ruleId) {
  _fwStats.delete(ruleId);
}

export async function applyForwardRules(sock, msg) {
  try {
    // [PIPELINE-FIX] O(1) من الكاش ��� لا disk read لكل رسالة
    const rules = _cacheGetRules().filter((r) => r.enabled);
    const fromJid = msg.key?.remoteJid;
    const isNewsletter = fromJid?.endsWith("@newsletter");

    if (!rules.length || !fromJid) return;

    if (isNewsletter) {
      const matched = rules.some((r) => r.sources.includes(fromJid));
      if (!matched) return;
    }

    // [FIX-PER-USER] رقم الحساب الذي استقبل الرسالة + مالكه — القاعدة تُنفَّذ فقط
    // على سوكت صاحبها ورقمها المحدد
    const receivingNumber = _ownNumberOfSock(sock);
    const sockOwner = _ownerOfSock(sock);

    for (const rule of rules) {
      if (!rule.sources.includes(fromJid)) continue;
      // [FIX-PHONE v8.92.1] القاعدة تحمل الرقم أرقاماً فقط (normalizePhone)،
      // بينما _ownNumberOfSock تُرجع "+966…" بعلامة زائد ⇒ كانت المقارنة
      // تفشل دائماً فتُتخطّى كل قاعدة لها رقم ناقل **بصمت**. نُطبّع الطرفين.
      if (rule.sourceNumber && receivingNumber && _normalizePhone(rule.sourceNumber) !== _normalizePhone(receivingNumber)) continue;
      // [FIX-PER-USER] قاعدة مستخدم آخر لا تُنفَّذ على سوكت غير سوكته
      if (rule.ownerUid && sockOwner && String(rule.ownerUid) !== String(sockOwner)) continue;
      // [MULTI-DEST v8.85.0] 🎯 عدة وجهات لكل قاعدة — الحقل القديم destination يعمل كما هو
      const _dests = destinationsOf(rule);
      if (!_dests.length) continue;
      for (const destJid of _dests) {

      try {
        let text = extractMsgText(msg);
        const m = msg.message;
        if (!m) {
          _fwLog(`⚠️ رس��لة بدون محتوى واردة من:\n\`${fromJid}\``);
          continue;
        }

        // [FIX-REPLY-FILTER] تجاهل ردود صاحب القناة على تعليقات المستخدمين
        if (isNewsletter) {
          const _replyCtxId =
            m.extendedTextMessage?.contextInfo?.stanzaId ||
            m.ephemeralMessage?.message?.extendedTextMessage?.contextInfo?.stanzaId ||
            m.imageMessage?.contextInfo?.stanzaId ||
            m.videoMessage?.contextInfo?.stanzaId;
          if (_replyCtxId) {
            console.log(`[FW-TRACE] تخطي رد من صاحب القناة (رسالة مقتبسة): ${fromJid}`);
            continue;
          }
        }

        // حذف الروابط إذا مفعّل — [FW-UNWRAP v8.84.0] يشمل تعليق الصورة/الفيديو
        // كان `text` يأتي فارغاً للرسائل المؤقتة ⇒ الرابط يمرّ بلا حذف.
        if (rule.blockLinks && hasLinks(text)) {
          text = removeLinks(text);
          const _um2 = unwrapForwardMessage(m);
          const _captionOnly = !!(_um2.imageMessage || _um2.videoMessage || _um2.documentMessage);
          const isTextOnly = !!(_um2.conversation || _um2.extendedTextMessage);
          if (isTextOnly && !text) continue;
          // صورة/فيديو بلا تعليق بعد حذف الرابط ⇒ تُرسل بلا تعليق (لا تُسقط الرسالة)
          if (_captionOnly && !text) text = "";
        }
        // [FW-UNWRAP v8.84.0] نقرأ من الرسالة المفكوكة: بدونها كانت الصورة/الفيديو
        // داخل رسالة مؤقتة تمرّ رغم تفعيل الحجب.
        // [ANY-TYPE v8.86.0] الفلاتر على النوع المصنَّف لا على شكل الرسالة الخام
        // قبلها: الفيديو الدائري (ptv) والملصق المتحرك ونوع pttMessage كانوا
        // يمرّون رغم تفعيل الحجب لأن الحقل اسمه مختلف.
        const _clsEarly = classifyMessage(m);
        if (rule.blockImages && (_clsEarly.kind === "image" || _clsEarly.kind === "sticker")) continue;
        if (rule.blockVideos && (_clsEarly.kind === "video" || _clsEarly.kind === "gif" || _clsEarly.kind === "ptv")) continue;
        if (rule.blockAudios && (_clsEarly.kind === "audio" || _clsEarly.kind === "ptt")) continue;

        // [NEWSLETTER-FIX] رسائل القنوات تُعاد كتابتها بدل forward مباشر
        const forceResend = isNewsletter || rule.noForward;

        let sent = false;
        let skipReason = null;

        // ═══ [ANY-TYPE v8.86.0] 🎯 أي نوع: نص · صوت · صورة · فيديو · صورة مع نص · أي شيء
        // القديم: سلسلة if/else على أنواع معدودة ⇒ كل نوع خارجها يُسقَط برسالة
        // «نوع غير مدعوم من القنوات»، ويكشف الرسالة غير المفكوكة فتضيع رسائل
        // العرض لمرة واحدة والرسائل المؤقتة وفيديو «من جهازي».
        const _cls = _clsEarly;   // استُنتج في الفلاتر أعلاه
        if (_cls.kind === "empty") {
          _fwLog(`⚠️ رسالة بدون محتوى من:\n\`${fromJid}\``);
          continue;
        }
        // التفاعل (👍) ليس رسالة تُحوَّل — يتخطاه بلا ضجيج
        if (_cls.kind === "reaction") {
          _fwTrack(rule.id, "skipped", { from: fromJid, to: destJid, reason: "تفاعل" });
          continue;
        }

        // [v8.86.0] القاعدة العادية: التوجيه الأصلي أولاً — يحفظ وسم «تم التحويل»
        // والبيانات الوصفية كما كانت. إعادة الكتابة مسار بديل عند الفشل فقط.
        let _built = null;
        if (!forceResend) {
          try {
            await sock.sendMessage(destJid, { forward: msg });
            sent = true;
          } catch (fwErr) {
            // التوجيه رفض نوعاً (عرض لمرة واحدة مثلاً) ⇒ نُعيد كتابته
            _built = null;
          }
        }
        if (sent) { /* أُرسل بالتوجيه */ }
        else if (isRewritable(_cls.kind)) {
          if (_cls.kind === "text") {
            _built = _cls.text ? { payload: { text: _cls.text } } : null;
            if (!_built) {
              _fwTrack(rule.id, "skipped", { from: fromJid, to: destJid, reason: "نص فارغ" });
              continue;
            }
          } else {
            const _buf = await _fwGetMedia(sock, msg);
            _built = buildPayload(_cls, _buf);
            if (!_built) {
              // [v8.86.0] فشل التنزيل لا يعني إسقاط الرسالة: نجرّب التوجيه
              // المباشر أولاً. لو رفضه واتساب نسجّل السبب ولا نصمت.
              try {
                await sock.sendMessage(destJid, { forward: msg });
                sent = true;
                _fwTrack(rule.id, "sent", { from: fromJid, to: destJid, note: "تنزيل فشل ⇒ توجيه" });
              } catch (_e) {
                _fwTrack(rule.id, "skipped", {
                  from: fromJid, to: destJid,
                  reason: `تعذّر تحويل ${describeKind(_cls.kind)} (تنزيل وتوجيه)`,
                });
              }
              continue;
            }
          }
        } else {
          // أنواع لا تُعاد كتابتها: موقع · جهة اتصال · استبيان · أزرار · غير معروف
          _built = { payload: { forward: msg } };
        }

        if (!sent && _built) try {
          await sock.sendMessage(destJid, _built.payload);
          sent = true;
        } catch (sendErr) {
          // إعادة توجيه فشلت أو وسيط مرفوض ⇒ محاولة أخيرة بإعادة التوجيه
          if (!_built.payload.forward) {
            try {
              await sock.sendMessage(destJid, { forward: msg });
              sent = true;
            } catch (e2) {
              skipReason = `فشل إرسال ${describeKind(_cls.kind)}: ${e2?.message || String(e2)}`;
            }
          } else {
            skipReason = `فشل إرسال ${describeKind(_cls.kind)}: ${sendErr?.message || String(sendErr)}`;
          }
        }

        const chats = _cacheGetChats();
        const srcName = chats.channels.find((c) => c.id === fromJid)?.name || fromJid;
        const dstName = chats.groups.find((g) => g.id === destJid)?.name || destJid;
        // [FORWARD-V2] قياس فعلي لكل قاعدة — دليل أن التحويل يعمل
        if (sent) _fwTrack(rule.id, "sent", { from: fromJid, to: destJid });
        else if (skipReason) _fwTrack(rule.id, "skipped", { from: fromJid, to: destJid, reason: skipReason });
        else _fwTrack(rule.id, "failed", { from: fromJid, to: destJid, reason: "لم يُرسل" });
        if (sent) {
          _fwLog(`✅ *تم التحويل بنجاح*\n📺 من: ${srcName}\n👥 إلى: ${dstName}`);
        } else if (skipReason) {
          _fwLog(`⏭️ *تم تخطي رسالة*\n📺 من: ${srcName}\n👥 إلى: ${dstName}\n⚠️ السبب: ${skipReason}`);
        }
      } catch (ruleErr) {
        _fwTrack(rule.id, "failed", { from: fromJid, to: destJid, error: ruleErr?.message || String(ruleErr) });
        console.error(`[FW-ERR] فشل التحويل | من: ${fromJid} | إلى: ${destJid} | خطأ: ${ruleErr?.message || String(ruleErr)}`);
      }
      }  // نهاية حلقة الوجهات — كل وجهة تُرسل مستقلة
    }
  } catch (err) {
    console.error(`[FW-ERR] خطأ عام في نظام التحويل: ${err?.message || String(err)}`);
  }
}

// [v8.86.0] منفذ قابل للاستبدال في الاختبارات — يسمح بإثبات مسار إعادة
// الكتابة لكل نوع دون شبكة واتساب حقيقية.
let _fwDownloader = null;
export function __setForwardDownloader(fn) { _fwDownloader = typeof fn === "function" ? fn : null; }
async function _fwGetMedia(sock, msg) {
  if (_fwDownloader) return _fwDownloader(msg);
  return _downloadMedia(sock, msg);
}

async function _downloadMedia(sock, msg) {
  try {
    const { downloadMediaMessage } = await import("@whiskeysockets/baileys");
    const reuploadRequest = sock?.updateMediaMessage
      ? (m) => sock.updateMediaMessage(m)
      : undefined;
    const buf = await downloadMediaMessage(
      msg,
      "buffer",
      {},
      {
        logger: {
          info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
          child: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
        },
        reuploadRequest,
      }
    );
    return buf && buf.length > 0 ? buf : null;
  } catch (e) {
    console.error("[FW] _downloadMedia error:", e?.message || String(e));
    return null;
  }
}

// ─── تسجيل قناة من رسالة واتساب واردة ───────────────────────────
export function autoDetectSource(_msg) {
  // معطّلة بطلب المستخدم
  return;
}

// ═══════════���═════════��═════════════════════════════════════════════
// مكوّنات لوحة المفاتيح
// ═══════════════════════════════════════════════════════════════════
const PAGE = 9;

function backHome(back = "fw_menu") {
  return [{ text: "🔙 رجوع", callback_data: back }, { text: "🏠 الرئيسية", callback_data: "home" }];
}

// [FIX-WEBAPP] زر إدارة التحويلات عبر الويب — بدل زر التشخيص المحذوف
function _webappButton(uid) {
  const url = webappUrlFor(uid);
  if (url && url.startsWith("https://")) {
    return [{ text: "🌐 إدارة التحويلات (WebApp)", web_app: { url } }];
  }
  if (url) {
    return [{ text: "🌐 إدارة التح��يلات (WebApp)", url }];
  }
  // لا يوجد رابط عام — زر يشرح الرابط المحلي
  return [{ text: "🌐 إدارة التحويلات (WebApp)", callback_data: "fw_webapp" }];
}

function fwMenuKb(uid, n) {
  return {
    inline_keyboard: [
      [{ text: "➕ إضافة قاعدة تحويل", callback_data: "fw_add" }],
      [{ text: "📋 قواعد التحويل" + (n ? ` (${n})` : ""), callback_data: "fw_rules" }],
      [{ text: "📺 إدارة القنوات المحفوظة", callback_data: "fw_chm" }],
      _webappButton(uid),
      backHome("home"),
    ],
  };
}

function srcTypeKb() {
  return {
    inline_keyboard: [
      [{ text: "📺 قناة", callback_data: "fw_src_ch" }, { text: "👥 مجموعة", callback_data: "fw_src_gr" }],
      backHome("fw_menu"),
    ],
  };
}

function numberPickerKb(numbers) {
  const rows = numbers.map((num, i) => [{ text: `📱 ${num}`, callback_data: "fw_numpick_" + i }]);
  rows.push(backHome("fw_menu"));
  return { inline_keyboard: rows };
}

function dstTypeKb() {
  return {
    inline_keyboard: [
      [{ text: "📺 قناة", callback_data: "fw_dst_ch" }, { text: "👥 مجموعة", callback_data: "fw_dst_gr" }],
      [{ text: "👤 شخص (رقم هاتف)", callback_data: "fw_dst_person" }],
      backHome("fw_add"),
    ],
  };
}

function settingsKb(bl, nf, bi, bv, ba) {
  return {
    inline_keyboard: [
      [{ text: (bl ? "✅" : "❌") + " حذف الروابط", callback_data: "fw_set_lnk" }],
      [{ text: (bi ? "✅" : "❌") + " حذف الصور", callback_data: "fw_set_img" }, { text: (bv ? "✅" : "❌") + " حذف الفيديو", callback_data: "fw_set_vid" }],
      [{ text: (ba ? "✅" : "❌") + " حذف الصوت", callback_data: "fw_set_aud" }],
      [{ text: (nf ? "✅" : "❌") + " بدون علامة إعادة توجيه", callback_data: "fw_set_fwd" }],
      [{ text: "💾 حفظ القاعدة", callback_data: "fw_save" }],
      backHome("fw_dst_type"),
    ],
  };
}
function ruleKb(rule) {
  return {
    inline_keyboard: [
      [{ text: rule.enabled ? "⏸️ إيقاف" : "▶️ تفعيل", callback_data: "fw_en_" + rule.id }],
      [{ text: (rule.blockLinks ? "✅" : "❌") + " حذف الروابط", callback_data: "fw_lnk_" + rule.id }],
      [{ text: (rule.blockImages ? "✅" : "❌") + " حذف الصور", callback_data: "fw_img_" + rule.id }, { text: (rule.blockVideos ? "✅" : "❌") + " حذف الفيديو", callback_data: "fw_vid_" + rule.id }],
      [{ text: (rule.blockAudios ? "✅" : "❌") + " حذف الصوت", callback_data: "fw_aud_" + rule.id }],
      [{ text: (rule.noForward ? "✅" : "❌") + " بدون إعادة توجيه", callback_data: "fw_nfwd_" + rule.id }],
      [{ text: "🗑️ حذف القاعدة", callback_data: "fw_del_" + rule.id }],
      backHome("fw_rules"),
    ],
  };
}
function rulesListKb(rules, page = 0) {
  const slice = rules.slice(page * PAGE, (page + 1) * PAGE);
  const rows = slice.map((r) => [{
    text: (r.enabled ? "🟢 " : "🔴 ") + String(r?.name || r?.id || "قاعدة").slice(0, 40),
    callback_data: "fw_rl_" + r.id,
  }]);
  const nav = [];
  if (page > 0) nav.push({ text: "◀️ السابق", callback_data: "fw_rls_p" + (page - 1) });
  if ((page + 1) * PAGE < rules.length) nav.push({ text: "التالي ▶️", callback_data: "fw_rls_p" + (page + 1) });
  if (nav.length) rows.push(nav);
  rows.push(backHome("fw_menu"));
  return { inline_keyboard: rows };
}

// قائمة مجموعات أو قنوات مع pagination وبحث
// [FIX-NEXT-BTN] أُعيد بناء التنقّل من الصفر — الفهارس مطلقة والقائمة تُستعاد
// دائماً من بيانات المستخدم المحفوظة عند فقدان الجلسة، فلا يتعطّل زر التالي أبداً
function chatListKb(items, page, prefix, selected = [], multi = true, backCb = "fw_menu") {
  const total = Math.max(1, Math.ceil(items.length / PAGE));
  page = Math.min(Math.max(0, page), total - 1);
  const start = page * PAGE;
  const pageItems = items.slice(start, start + PAGE);

  const rows = pageItems.map((item, i) => {
    const idx = start + i;
    const isSel = selected.includes(item?.id);
    const label = String(item?.name || item?.subject || item?.id || "بدون اسم").slice(0, 38);
    return [{ text: (isSel ? "✅ " : "⬜ ") + label, callback_data: prefix + "t" + idx }];
  });

  const nav = [];
  if (page > 0) nav.push({ text: "◀️ السابقة", callback_data: prefix + "p" + (page - 1) });
  nav.push({ text: `📄 ${page + 1}/${total}`, callback_data: "noop" });
  if (page < total - 1) nav.push({ text: "التالية ▶️", callback_data: prefix + "p" + (page + 1) });
  rows.push(nav);

  rows.push([
    { text: "🔍 بحث", callback_data: prefix + "srch" },
    { text: "🔄 تحديث", callback_data: prefix + "ref" },
  ]);

  if (multi && selected.length > 0) {
    rows.push([{ text: `✔️ تأكيد الاختيار (${selected.length} محدد)`, callback_data: prefix + "ok" }]);
  }
  rows.push(backHome(backCb));
  return { inline_keyboard: rows };
}

function chMgrKb() {
  return {
    inline_keyboard: [
      [{ text: "🔍 بحث في القنوات العامة", callback_data: "fw_ch_search" }],
      [{ text: "➕ إضافة قناة يدوياً (JID أو رابط)", callback_data: "fw_ch_add" }],
      [{ text: "📺 القنوات المحفوظة", callback_data: "fw_ch_list" }],
      [{ text: "👥 المجموعات المحفوظة", callback_data: "fw_gr_list" }],
      [{ text: "🔄 تحديث المجموعات من واتساب", callback_data: "fw_gr_ref" }],
      backHome("fw_menu"),
    ],
  };
}

// [FIX-NEXT-BTN] مصدر موحّد لعناصر القائمة — جلسة ثم fallback لبيانات المستخدم
function _listItems(uid, isCh, sessKey) {
  const s = gs(uid);
  let items = s[sessKey];
  if (Array.isArray(items) && items.length) return items;
  items = isCh ? userChannels(uid) : userGroups(uid);
  ss(uid, { [sessKey]: items });
  return items;
}

// ═══════════════════════════════════════════════════════════════════
// معالج callbacks التيليجرام
// ══════════════════════════════════════════════════════════════════��
export async function handleForwardCallback(query) {
  if (!_bot) return false;
  const data = (query.data || "").trim();
  if (!data.startsWith("fw_")) return false;

  const chatId = query.message.chat.id;
  const msgId = query.message.message_id;
  const uid = String(query.from.id);

  const ans = (t = "") => _bot.answerCallbackQuery(query.id, { text: t }).catch(() => {});
  const edit = async (txt, kb) => {
    try {
      await _bot.editMessageText(txt, { chat_id: chatId, message_id: msgId, reply_markup: kb, parse_mode: "Markdown" });
    } catch {
      try { await _bot.deleteMessage(chatId, msgId); } catch {}
      await _bot.sendMessage(chatId, txt, { reply_markup: kb, parse_mode: "Markdown" }).catch(() => {});
    }
  };
  const send = (txt, kb) => _bot.sendMessage(chatId, txt, { reply_markup: kb, parse_mode: "Markdown" }).catch(() => {});

  // ── القائمة الرئيسية ─────────────────��────────────────────────
  if (data === "fw_menu") {
    ans();
    await edit("📡 *قسم التحويل*\n\nأنشئ قواعد لتوجيه الرسائل بين ال��نوات والمجموعات تلقائياً.\nتحويل شامل: قناة→مجموعة، مجموعة→مجموعة، مجموعة→شخص...", fwMenuKb(uid, userRules(uid).length));
    return true;
  }

  // ── WebApp (الرابط العام قيد الإنشاء عبر النفق التلقائي) ─────
  if (data === "fw_webapp") {
    // البوت ينشئ رابطاً عاماً بنفسه عبر النفق — قد يستغرق ثوانٍ عند أول تشغيل
    const readyUrl = webappUrlFor(uid);
    if (readyUrl && readyUrl.startsWith("https://")) {
      ans("✅ الرابط جاهز");
      await edit(
        "🌐 *إدارة التحويلات عبر الويب*\n\nالرابط HTTPS الموثّق جاهز! اضغط الزر بالأسفل لفتح لوحة الإدارة.\n\n_رابطك خاص بك — لا تشاركه مع أحد._",
        { inline_keyboard: [
          [{ text: "🌐 فتح لوحة الإدارة", web_app: { url: readyUrl } }],
          backHome("fw_menu"),
        ] }
      );
      return true;
    }
    ans("⏳ جاري إنشاء الرابط...");
    await edit(
      "⏳ *جاري إنشاء الرابط العام...*\n\n" +
      "البوت ينشئ رابطاً عاماً تلقائياً (يستغرق 10-30 ثانية عند أول تشغيل).\n\n" +
      "اضغط الزر بالأسفل بعد لحظات للتحقق مجدداً.",
      { inline_keyboard: [
        [{ text: "🔄 تحقق مجدداً", callback_data: "fw_webapp" }],
        backHome("fw_menu"),
      ] }
    );
    return true;
  }

  // ── إدارة القنوات ─────────────────────────────────────────────
  if (data === "fw_chm") { ans(); await edit("📺 *إدارة القنوات والمجموعات*", chMgrKb()); return true; }

  if (data === "fw_ch_add") {
    ans();
    ss(uid, { step: "add_ch_jid" });
    await send("📺 *إضافة قناة*\n\nأرسل رابط القناة مباشرة:\n`https://whatsapp.com/channel/...`\n\nأو JID مباشرة:\n`120363...@newsletter`\n\n_البوت سيجلب الاسم الحقيقي ويشترك تلقائياً._");
    return true;
  }

  if (data === "fw_gr_ref") {
    const sock = _sockForUser(uid);
    if (!sock) {
      ans("⚠️ واتساب غير متصل");
      await edit("⚠️ *واتساب غير متصل بعد*\n\nاربط رقم واتساب أولاً ثم اضغط تحديث مجدداً.", chMgrKb());
      return true;
    }
    ans("🔄 جاري جلب المجموعات...");
    const groups = await fetchGroups(sock, uid, true);
    const refreshedPhone = _ownNumberOfSock(sock) || getConnectedForwardNumbers(uid)[0] || "";
    setUserGroups(uid, groups, refreshedPhone);
    await edit(`✅ *تم تحديث المجموعات*\n\n📊 عدد المجموعات: ${groups.length}`, chMgrKb());
    return true;
  }

  if (data === "fw_ch_list") {
    ans();
    const items = userChannels(uid);
    if (!items.length) { await edit("📺 *القنوات المحفوظة*\n\nلا توجد قنوات محفوظة بعد.\nأضف قناة من زر الإضافة أو من الويب آب.", chMgrKb()); return true; }
    const rows = items.slice(0, 20).map((c, i) => [{ text: "🗑️ " + c.name, callback_data: "fw_ch_del_" + i }]);
    rows.push(backHome("fw_chm"));
    await edit(`📺 *القنوات المحفوظة* (${items.length})\n\n_اضغط على أي قناة لحذفها_`, { inline_keyboard: rows });
    return true;
  }

  if (data.startsWith("fw_ch_del_")) {
    ans();
    const idx = parseInt(data.slice(10));
    const items = userChannels(uid);
    if (isNaN(idx) || idx >= items.length) { ans("⚠️ خطأ في الفهرس"); return true; }
    const removed = items[idx];
    removeUserChannel(uid, removed.id);
    const rest = userChannels(uid);
    if (!rest.length) {
      await edit("📺 *القنوات المحفوظة*\n\nلا توجد قنوات محفوظة بعد.", chMgrKb());
      return true;
    }
    const rows = rest.slice(0, 20).map((c, i) => [{ text: "🗑️ " + c.name, callback_data: "fw_ch_del_" + i }]);
    rows.push(backHome("fw_chm"));
    await edit(`📺 *القنوات المحفوظة* (${rest.length})\n\n✅ تم حذف: ${removed.name}\n\n_اضغط على أي قناة لحذفها_`, { inline_keyboard: rows });
    return true;
  }

  // ── بحث عن قناة واتساب عامة ─────────────────────────────────
  if (data === "fw_ch_search") {
    ans();
    ss(uid, { step: "ch_search" });
    await send(
      "🔍 *البحث عن قناة واتساب عامة*\n\nأرسل رابط القناة أو JID الخاص بها:\n\n" +
      "• رابط: `https://whatsapp.com/channel/0029Va...`\n" +
      "• JID: `120363...@newsletter`\n\n" +
      "_البوت سيجلب اسمها ومشتركيها وصورتها تلقائياً._"
    );
    return true;
  }

  // ── حفظ قناة من نتائج البحث ─────────────────────────────────
  if (data === "fw_chsave") {
    ans();
    const result = gs(uid).chSearchResult;
    if (!result?.id) { ans("⚠️ لا توجد قناة في الجلسة — ابحث أولاً"); return true; }
    // [v8.98.6] ⑧ 🔴 زر «حفظ في قائمة القنوات» في تلجرام كان يحفظ {id, name} فقط.
    //    الصورة التي جُلبت في المعاينة **تُرمى**، والاسم يبقى رقماً إن رجع واتساب رقماً.
    //    الآن: نمرّر الصورة، ونستخدم الذاكرة/الويب إن كان الاسم غير صالح.
    let _saveName = _isBadChannelName(result.name) ? _chNameRecall(String(result.id)) : result.name;
    if (_isBadChannelName(_saveName)) {
      try {
        const _c = String(result.id).split("@")[0];
        const _web = await _fetchChannelWebInfo(result.inviteCode || _c);
        if (_web && !_isBadChannelName(_web.name)) _saveName = String(_web.name).trim();
      } catch { }
    }
    const added = addUserChannel(uid, {
      id: result.id,
      name: _isBadChannelName(_saveName) ? null : _saveName,
      picture: result.picture || null,
      pictureFile: result.pictureFile || null,
      subscribers: result.subscribers ?? null,
      inviteCode: result.inviteCode || null,
    });
    if (!added) { ans("ℹ️ القناة محفوظة مسبقاً"); return true; }
    const sock = _sockForUser(uid);
    if (sock?.subscribeNewsletterUpdates) sock.subscribeNewsletterUpdates(result.id).catch(() => {});
    ans("✅ تم الحفظ والاشتراك في تحديثات القناة");
    return true;
  }

  // ── اشتراك في القناة (follow) ────────────────────────────────
  if (data === "fw_chfollow") {
    ans("⏳ جاري الاشتراك...");
    const result = gs(uid).chSearchResult;
    if (!result?.id) { ans("⚠️ لا توجد قناة في الجلسة"); return true; }
    const sock = _sockForUser(uid);
    if (!sock) { ans("⚠️ واتساب غير متصل"); return true; }
    try {
      await sock.newsletterFollow(result.id);
      await sock.subscribeNewsletterUpdates(result.id).catch(() => {});
      ans("✅ تم الاشتراك في القناة بنجاح");
    } catch {
      ans("❌ تعذّر الاشتراك — تأكد من الاتصال");
    }
    return true;
  }

  // ── ت��زيل بروفايل القناة ──────────────────────────────────────
  if (data === "fw_chpic") {
    ans("⏳ جاري تنزيل البروفايل الكامل...");
    const result = gs(uid).chSearchResult;
    if (!result?.id) { await send("⚠️ لا توجد قناة في الجلسة"); return true; }
    const sock = _sockForUser(uid);
    if (!sock) { await send("⚠️ واتساب غير متصل"); return true; }
    let _meta = null;
    try {
      _meta = await sock.newsletterMetadata(result.type === "invite" ? "invite" : "jid", result.key || result.id);
    } catch {}
    const _nm = (_meta?.name && String(_meta.name).trim()) || result.name || result.id;
    const _dsc = _meta?.description ? String(_meta.description).slice(0, 600) : "";
    const _sbs = _meta?.subscribers ? Number(_meta.subscribers).toLocaleString("ar-SA") : "—";
    const _vrf = _meta?.verification === "VERIFIED" ? " ✅ موثّقة" : "";
    const _crt = _meta?.creation_time ? new Date(Number(_meta.creation_time) * 1000).toLocaleDateString("ar") : "";
    const _cap = `📺 *${_nm}*${_vrf}\n\n👥 المشتركون: ${_sbs}${_crt ? `\n📅 تاريخ الإنشاء: ${_crt}` : ""}\n🆔 \`${result.id}\`${_dsc ? `\n\n📝 *الوصف:*\n${_dsc}` : ""}`;
    try {
      let url;
      try { url = await sock.profilePictureUrl(result.id, "image"); }
      catch { url = await sock.profilePictureUrl(result.id, "preview"); }
      const _picRes = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 WhatsApp/2.24.3.84" },
        signal: AbortSignal.timeout(15000),
      });
      if (!_picRes.ok) throw new Error("HTTP " + _picRes.status);
      const _picBuf = Buffer.from(await _picRes.arrayBuffer());
      if (!_picBuf.length) throw new Error("empty buffer");
      await _bot.sendPhoto(
        chatId,
        _picBuf,
        { caption: _cap, parse_mode: "Markdown" },
        { filename: "profile.jpg", contentType: "image/jpeg" }
      );
    } catch (e) {
      console.error("[FW] fw_chpic pic error:", e?.message || String(e));
      await send(_cap + "\n\n⚠️ _القناة لا تملك صورة بروفايل قابلة للتنزيل._");
    }
    return true;
  }

  // ── تحديث معلومات القناة الحالية ─────────────────────────────
  if (data === "fw_chref") {
    ans("🔄 جاري التحديث...");
    const result = gs(uid).chSearchResult;
    if (!result?.id) { ans("⚠️ لا توجد قناة في الجلسة — ابحث أولاً"); return true; }
    await _fetchAndShowNewsletter(uid, result.type || "jid", result.key || result.id, edit);
    return true;
  }

  // ── عرض قائمة المجموعات المحفوظة ────────────────────────────
  if (data === "fw_gr_list" || data.startsWith("fw_grl_p")) {
    ans();
    const p = data.startsWith("fw_grl_p") ? (parseInt(data.slice(8)) || 0) : 0;
    const items = userGroups(uid);
    if (!items.length) {
      await edit("👥 *المجموعات المحفوظة*\n\nلا توجد مجموعات بعد.\nاضغط 🔄 تحديث لجلبها من واتساب.", chMgrKb());
      return true;
    }
    const total = Math.max(1, Math.ceil(items.length / PAGE));
    const pSafe = Math.min(Math.max(0, p), total - 1);
    const slice = items.slice(pSafe * PAGE, (pSafe + 1) * PAGE);
    const rows = slice.map((g) => [{ text: "👥 " + String(g?.name || g?.subject || g?.id || "مجموعة بدون اسم").slice(0, 36) + (g?.members ? ` (${g.members})` : ""), callback_data: "noop" }]);
    const nav = [];
    if (pSafe > 0) nav.push({ text: "◀️ السابق", callback_data: "fw_grl_p" + (pSafe - 1) });
    nav.push({ text: `📄 ${pSafe + 1}/${total}`, callback_data: "noop" });
    if (pSafe < total - 1) nav.push({ text: "التالي ▶️", callback_data: "fw_grl_p" + (pSafe + 1) });
    rows.push(nav);
    rows.push(backHome("fw_chm"));
    await edit(`👥 *المجموعات المحفوظة* (${items.length})`, { inline_keyboard: rows });
    return true;
  }

  // ── إضافة قاعدة — أولاً: اختيار رقم واتساب ثم نوع المصدر ────────
  if (data === "fw_add") {
    ans();
    const numbers = getConnectedForwardNumbers(uid);
    if (!numbers.length) {
      await edit("⚠️ لا يوجد أي رقم واتساب متصل حالياً لحسابك.\nاربط رقماً أولاً ثم أعد المحاولة.", { inline_keyboard: [backHome("fw_menu")] });
      return true;
    }
    ss(uid, { step: "pick_number", fwNumberList: numbers, sources: [], srcItems: null, dstItems: null, srcPage: 0, dstPage: 0, blockLinks: false, blockImages: false, blockVideos: false, blockAudios: false, noForward: false });
    await edit("➕ *إضافة قاعدة تحويل*\n\n📱 اختر *رقم الواتساب* الذي تريد إنشاء التحويل عليه:", numberPickerKb(numbers));
    return true;
  }

  if (data.startsWith("fw_numpick_")) {
    ans();
    const idx = parseInt(data.slice("fw_numpick_".length));
    const numbers = gs(uid).fwNumberList || getConnectedForwardNumbers(uid);
    const fwNumber = numbers[idx];
    if (!fwNumber) { ans("⚠️ رقم غير صالح — أعد المحاولة"); return true; }
    ss(uid, { fwNumber, step: "src_type" });
    await edit(`➕ *إضافة قاعدة تحويل*\n\n📱 الرقم المختار: \`${fwNumber}\`\n\nاختر *نوع المصدر* — من أين تأتي الرسائل؟`, srcTypeKb());
    return true;
  }

  if (data === "fw_src_ch" || data === "fw_src_gr") {
    ans();
    const isCh = data === "fw_src_ch";
    const fwNumber = gs(uid).fwNumber;
    if (!fwNumber) { ans("⚠️ اختر رقم واتساب أولاً"); return true; }
    let items = isCh ? userChannels(uid) : userGroups(uid);
    if (!isCh && !items.length) {
      const fetched = await fetchGroups(_sockForNumber(fwNumber), uid);
      if (fetched.length) { setUserGroups(uid, fetched); items = fetched; }
    }
    ss(uid, { srcType: isCh ? "ch" : "gr", srcPage: 0, srcItems: items });
    const prefix = isCh ? "fw_sch_" : "fw_sgr_";
    const title = isCh ? "📺 اختر القنوات المصدر" : "👥 اختر المجموعات المصدر";
    const body = items.length
      ? "\n\n_يمكنك اختيار أكثر من واحدة ثم اضغط تأكيد._"
      : "\n\n⚠️ لا توجد عناصر. اضغط 🔄 تحديث.";
    await edit(`*${title}*${body}`, chatListKb(items, 0, prefix, gs(uid).sources || [], true, "fw_add"));
    return true;
  }

  // ── Pagination مصادر — [FIX-NEXT-BTN] مبنية من جديد ───────────
  if (data.startsWith("fw_sch_p") || data.startsWith("fw_sgr_p")) {
    ans();
    const isCh = data.startsWith("fw_sch_p");
    const page = parseInt(data.slice(8)) || 0;
    const items = _listItems(uid, isCh, "srcItems");
    ss(uid, { srcPage: page });
    const prefix = isCh ? "fw_sch_" : "fw_sgr_";
    const title = isCh ? "📺 اختر القنوات المصدر" : "👥 اختر المجموعات المصدر";
    await edit(`*${title}*\n\n_يمكنك اختيار أكثر من واحدة._`, chatListKb(items, page, prefix, gs(uid).sources || [], true, "fw_add"));
    return true;
  }

  // ── Toggle مصدر ───────────────────────��──────────────────��──
  if (data.startsWith("fw_sch_t") || data.startsWith("fw_sgr_t")) {
    ans();
    const isCh = data.startsWith("fw_sch_t");
    const idx = parseInt(data.slice(8));
    const items = _listItems(uid, isCh, "srcItems");
    if (isNaN(idx) || idx >= items.length) { ans("⚠️ خطأ في الفهرس — حدّث القائمة"); return true; }
    const s = gs(uid);
    const itemId = items[idx].id;
    let sources = s.sources || [];
    let justAdded = false;
    if (sources.includes(itemId)) sources = sources.filter((x) => x !== itemId);
    else { sources.push(itemId); justAdded = true; }
    ss(uid, { sources });
    if (isCh && justAdded && itemId.endsWith("@newsletter")) {
      const numSock = _sockForNumber(s.fwNumber);
      if (numSock?.subscribeNewsletterUpdates) {
        numSock.subscribeNewsletterUpdates(itemId).catch(() => {});
      }
    }
    const prefix = isCh ? "fw_sch_" : "fw_sgr_";
    const title = isCh ? "📺 اختر القنوا�� المصدر" : "👥 اختر المجموعات المصدر";
    await edit(`*${title}*\n\n_يمكنك اختيار أكثر من واحدة._`, chatListKb(items, s.srcPage || 0, prefix, sources, true, "fw_add"));
    return true;
  }

  // ── Refresh مصادر ───────────────────────────────────────────
  if (data === "fw_sch_ref" || data === "fw_sgr_ref") {
    const isCh = data === "fw_sch_ref";
    if (isCh) { ans("ℹ️ أضف القنوات من قسم إدارة القنوات أو الويب آب"); return true; }
    const numSock = _sockForNumber(gs(uid).fwNumber) || _sockForUser(uid);
    if (!numSock) { ans("⚠️ واتساب غير متصل — اربط الرقم أولاً"); return true; }
    ans("🔄 جاري التحديث...");
    const items = await fetchGroups(numSock, uid, true);
    setUserGroups(uid, items);
    ss(uid, { srcItems: items, srcPage: 0 });
    const prefix = isCh ? "fw_sch_" : "fw_sgr_";
    const title = isCh ? "📺 القنوات المصدر" : "👥 المجموعات المصدر";
    await edit(`*${title}*\n\n✅ تم التحديث (${items.length} عنصر)`, chatListKb(items, 0, prefix, gs(uid).sources || [], true, "fw_add"));
    return true;
  }

  // ── بحث مصادر ───────────────────────────────────────────────
  if (data === "fw_sch_srch" || data === "fw_sgr_srch") {
    ans();
    const isCh = data === "fw_sch_srch";
    ss(uid, { searchMode: "src", searchIsCh: isCh });
    await send("🔍 اكتب اسم " + (isCh ? "القناة" : "المجموعة") + " أو جزءاً منه:");
    return true;
  }

  // ── تأكيد اختيار المصادر ────────────────────────────────���────
  if (data === "fw_sch_ok" || data === "fw_sgr_ok") {
    ans();
    const s = gs(uid);
    if (!s.sources?.length) { ans("⚠️ اختر مصدراً على الأقل"); return true; }
    if (data === "fw_sch_ok") {
      ss(uid, { step: "dst_type" });
      await edit(`➕ *إضافة قاعدة*\n\n✅ تم اختيار ${s.sources.length} مصدر\n\nاختر *نوع الوجهة*:`, dstTypeKb());
      return true;
    }
    let items = userGroups(uid);
    if (!items.length) {
      items = await fetchGroups(_sockForNumber(s.fwNumber) || _sockForUser(uid), uid);
      if (items.length) setUserGroups(uid, items);
    }
    ss(uid, { step: "dst_type", dstType: "gr", dstItems: items, dstPage: 0 });
    await edit(
      `➕ *إضافة قاعدة*\n\n✅ تم اختيار ${s.sources.length} مصدر\n\n👥 *اختر المجموعة الوجهة*\n\nاضغط على المجموعة مباشرة لاختيارها.`,
      chatListKb(items, 0, "fw_dgr_", [], false, "fw_add")
    );
    return true;
  }

  // ── اختيار الوجهة ────────────────────────────────────────────
  if (data === "fw_dst_type") {
    ans();
    await edit("➕ *إضافة قاعدة*\n\nاختر *نوع الوجهة*:", dstTypeKb());
    return true;
  }

  if (data === "fw_dst_ch" || data === "fw_dst_gr") {
    ans();
    const isCh = data === "fw_dst_ch";
    let items = isCh ? userChannels(uid) : userGroups(uid);
    if (!items.length && !isCh) {
      items = await fetchGroups(_sockForNumber(gs(uid).fwNumber) || _sockForUser(uid), uid);
      if (items.length) setUserGroups(uid, items);
    }
    ss(uid, { dstType: isCh ? "ch" : "gr", dstItems: items, dstPage: 0 });
    const prefix = isCh ? "fw_dch_" : "fw_dgr_";
    const title = isCh ? "📺 اختر القناة الوجهة" : "👥 اختر المجموعة الوجهة";
    await edit(`*${title}*\n\nاختر وجهة واحدة فقط.`, chatListKb(items, 0, prefix, [], false, "fw_dst_type"));
    return true;
  }

  if (data === "fw_dst_person") {
    ans();
    ss(uid, { dstType: "person", step: "dst_phone" });
    await send("👤 *تحديد الشخص الوجهة*\n\nأرسل رقم الهاتف مع رمز الدولة\n\nمثال: `9665XXXXXXXX`\n_(أرقام فقط، بدون + أو مسافات)_");
    return true;
  }

  // ── Pagination وجهة — [FIX-NEXT-BTN] مبنية من جديد ────────────
  if (data.startsWith("fw_dch_p") || data.startsWith("fw_dgr_p")) {
    ans();
    const isCh = data.startsWith("fw_dch_p");
    const page = parseInt(data.slice(8)) || 0;
    const items = _listItems(uid, isCh, "dstItems");
    ss(uid, { dstPage: page });
    const prefix = isCh ? "fw_dch_" : "fw_dgr_";
    const total = Math.max(1, Math.ceil(items.length / PAGE));
    const title = `${isCh ? "📺 اختر القناة الوجهة" : "👥 اختر المجموعة الوجهة"} (صفحة ${Math.min(page, total - 1) + 1}/${total})`;
    await edit(`*${title}*`, chatListKb(items, page, prefix, [], false, "fw_dst_type"));
    return true;
  }

  // ── Toggle وجهة (اختيار واحد) ────────────────────────────────
  if (data.startsWith("fw_dch_t") || data.startsWith("fw_dgr_t")) {
    ans();
    const isCh = data.startsWith("fw_dch_t");
    const idx = parseInt(data.slice(8));
    const items = _listItems(uid, isCh, "dstItems");
    if (isNaN(idx) || idx >= items.length) { ans("⚠️ خطأ في الفهرس — حدّث القائمة"); return true; }
    const item = items[idx];
    ss(uid, { destJid: item.id, destName: item.name, step: "settings" });
    const s2 = gs(uid);
    await edit(`⚙️ *إعدادات التحويل*\n\n📌 *الوجهة:* ${item.name}\n\nاضبط الخيارات ثم احفظ:`, settingsKb(s2.blockLinks, s2.noForward, s2.blockImages, s2.blockVideos, s2.blockAudios));
    return true;
  }

  // ── Refresh وجهة ─────────────────────────────────────────────
  if (data === "fw_dch_ref" || data === "fw_dgr_ref") {
    const isCh = data === "fw_dch_ref";
    if (isCh) { ans("ℹ️ أضف القنوات من قسم إدارة القنوات أو الويب آب"); return true; }
    const numSock = _sockForNumber(gs(uid).fwNumber) || _sockForUser(uid);
    if (!numSock) { ans("⚠️ واتساب غير مت��ل — اربط الرقم أولاً"); return true; }
    ans("🔄 جاري التحديث...");
    const items = await fetchGroups(numSock, uid, true);
    setUserGroups(uid, items);
    ss(uid, { dstItems: items, dstPage: 0 });
    const prefix = isCh ? "fw_dch_" : "fw_dgr_";
    const title = isCh ? "📺 القناة الوجهة" : "👥 المجموعة الوجهة";
    await edit(`*${title}*\n\n✅ تم التحديث (${items.length} عنصر)`, chatListKb(items, 0, prefix, [], false, "fw_dst_type"));
    return true;
  }

  // ── بحث وجهة ───────��────────────────────────────────────────
  if (data === "fw_dch_srch" || data === "fw_dgr_srch") {
    ans();
    const isCh = data === "fw_dch_srch";
    ss(uid, { searchMode: "dst", searchIsCh: isCh });
    await send("🔍 اكتب اسم " + (isCh ? "القناة" : "المجموعة") + " للبحث:");
    return true;
  }

  // ── الإعدادات ─────────────────────────────────────────────────
  if (data === "fw_set_lnk") {
    ans();
    ss(uid, { blockLinks: !gs(uid).blockLinks });
    const s = gs(uid);
    await edit("⚙️ *إعدادات التحويل*", settingsKb(s.blockLinks, s.noForward, s.blockImages, s.blockVideos, s.blockAudios));
    return true;
  }

  if (data === "fw_set_img" || data === "fw_set_vid" || data === "fw_set_aud") {
    ans();
    const _mediaKey = data === "fw_set_img" ? "blockImages" : data === "fw_set_vid" ? "blockVideos" : "blockAudios";
    ss(uid, { [_mediaKey]: !gs(uid)[_mediaKey] });
    const s = gs(uid);
    await edit("⚙️ *إعدادات التحويل*", settingsKb(s.blockLinks, s.noForward, s.blockImages, s.blockVideos, s.blockAudios));
    return true;
  }

  if (data === "fw_set_fwd") {
    ans();
    ss(uid, { noForward: !gs(uid).noForward });
    const s = gs(uid);
    await edit("⚙️ *إعدادات التحويل*", settingsKb(s.blockLinks, s.noForward, s.blockImages, s.blockVideos, s.blockAudios));
    return true;
  }

  // ── حفظ القاعدة ──────────────────────────────────────────────
  if (data === "fw_save") {
    ans();
    const s = gs(uid);
    if (!s.sources?.length || !s.destJid) { ans("⚠️ بيانات ناقصة — أعد المحاولة"); return true; }

    const allItems = [...userGroups(uid), ...userChannels(uid)];
    const srcNames = s.sources.map((id) => {
      const found = allItems.find((x) => x.id === id);
      return found?.name || id.split("@")[0];
    }).join(" + ");
    const dstName = s.destName || allItems.find((x) => x.id === s.destJid)?.name || s.destJid.split("@")[0];

    const rule = {
      id: randomUUID(),
      name: srcNames + " → " + dstName,
      ownerUid: uid, // [FIX-PER-USER]
      sources: s.sources,
      destination: s.destJid,
      sourceNumber: s.fwNumber || null,
      blockLinks: s.blockLinks || false,
      blockImages: s.blockImages || false,
      blockVideos: s.blockVideos || false,
      blockAudios: s.blockAudios || false,
      noForward: s.noForward || false,
      enabled: true,
      createdAt: new Date().toISOString(),
    };

    const rules = loadRules();
    rules.push(rule);
    saveRules(rules);
    cs(uid);

    await edit(
      `✅ *تم حفظ القاعدة بنجاح!*\n\n📌 ${rule.name}\n🔗 حذف الروابط: ${rule.blockLinks ? "نعم ✅" : "لا ❌"}\n↩️ بدون إعادة توجيه: ${rule.noForward ? "نعم ✅" : "لا ❌"}\n\n_القاعدة مفعّلة الآن._`,
      fwMenuKb(uid, userRules(uid).length)
    );
    return true;
  }

  // ── قائمة القواعد ────────────────────────────────────────────
  if (data === "fw_rules" || data.startsWith("fw_rls_p")) {
    ans();
    const page = data.startsWith("fw_rls_p") ? parseInt(data.slice(8)) || 0 : 0;
    const rules = userRules(uid);
    if (!rules.length) {
      await edit("📋 *قواعد التحويل*\n\nلا توجد قواعد بعد.", {
        inline_keyboard: [[{ text: "➕ إضافة قاعدة", callback_data: "fw_add" }], backHome("fw_menu")],
      });
      return true;
    }
    await edit(`📋 *قواعد التحويل* (${rules.length})\n\nاضغط على قاعدة لإدارتها:`, rulesListKb(rules, page));
    return true;
  }

  // ── تفاصيل قاعدة ─────────────────────────────────────────────
  if (data.startsWith("fw_rl_")) {
    ans();
    const ruleId = data.slice(6);
    const rule = userRules(uid).find((r) => r.id === ruleId);
    if (!rule) { ans("⚠️ القاعدة غير موجودة"); return true; }
    const status = rule.enabled ? "🟢 مفعّلة" : "🔴 موقوفة";
    const allItems = [...userGroups(uid), ...userChannels(uid)];
    const _friendlyId = (id) => {
      if (!id) return "—";
      const raw = id.split("@")[0];
      const isNewsletterJid = id.endsWith("@newsletter");
      const found = allItems.find((x) => x.id === id);
      if (found?.name) return found.name;
      return isNewsletterJid ? `📺 قناة ...${raw.slice(-6)}` : `👥 ...${raw.slice(-6)}`;
    };
    const srcNames = rule.sources.map(_friendlyId).join("\n  • ");
    const dstName = _friendlyId(rule.destination);
    await edit(
      `📌 *${rule.name}*\n\n📊 الحالة: ${status}\n\n📥 *المصادر:*\n  • ${srcNames}\n📤 *الوجهة:* ${dstName || "—"}\n\n🔗 حذف الروابط: ${rule.blockLinks ? "✅" : "❌"}\n↩️ بدون إعادة توجيه: ${rule.noForward ? "✅" : "❌"}`,
      ruleKb(rule)
    );
    return true;
  }

  // مساعد: جلب قاعدة يملكها المستخدم فقط
  const _findOwnRule = (ruleId) => {
    const rules = loadRules();
    const rule = rules.find((r) => r.id === ruleId && String(r.ownerUid) === uid);
    return { rules, rule };
  };

  // ── تفعيل/إيقاف قاعدة ───────────────────────────────────────
  if (data.startsWith("fw_en_")) {
    ans();
    const { rules, rule } = _findOwnRule(data.slice(6));
    if (!rule) { ans("⚠️ القاعدة غير موجودة"); return true; }
    rule.enabled = !rule.enabled;
    saveRules(rules);
    ans(rule.enabled ? "✅ تم التفعيل" : "⏸️ تم الإيقاف");
    await edit(`📌 *${rule.name}*\n\n📊 الحالة: ${rule.enabled ? "🟢 مفعّلة" : "🔴 موقوفة"}`, ruleKb(rule));
    return true;
  }

  // ── تبديل حذف الروابط ──────────────────────────────────────
  if (data.startsWith("fw_lnk_")) {
    ans();
    const { rules, rule } = _findOwnRule(data.slice(7));
    if (!rule) return true;
    rule.blockLinks = !rule.blockLinks;
    saveRules(rules);
    ans(rule.blockLinks ? "✅ حذف الروابط مفعّل" : "❌ حذف الروابط معطّل");
    await edit(`📌 *${rule.name}*`, ruleKb(rule));
    return true;
  }

  // ── تبديل بدون إعادة توجيه ─────────────────────────────────
  if (data.startsWith("fw_nfwd_")) {
    ans();
    const { rules, rule } = _findOwnRule(data.slice(8));
    if (!rule) return true;
    rule.noForward = !rule.noForward;
    saveRules(rules);
    ans(rule.noForward ? "✅ بدون علامة إعادة توجيه" : "❌ مع علامة إعادة توجيه");
    await edit(`📌 *${rule.name}*`, ruleKb(rule));
    return true;
  }

  if (data.startsWith("fw_img_")) {
    ans();
    const { rules, rule } = _findOwnRule(data.slice(7));
    if (!rule) return true;
    rule.blockImages = !rule.blockImages;
    saveRules(rules);
    ans(rule.blockImages ? "✅ حذف الصور مفعّل" : "❌ حذف الصور معطّل");
    await edit(`📌 *${rule.name}*`, ruleKb(rule));
    return true;
  }
  if (data.startsWith("fw_vid_")) {
    ans();
    const { rules, rule } = _findOwnRule(data.slice(7));
    if (!rule) return true;
    rule.blockVideos = !rule.blockVideos;
    saveRules(rules);
    ans(rule.blockVideos ? "✅ حذف الفيديو مفعّل" : "❌ حذف الفيديو معطّل");
    await edit(`📌 *${rule.name}*`, ruleKb(rule));
    return true;
  }
  if (data.startsWith("fw_aud_")) {
    ans();
    const { rules, rule } = _findOwnRule(data.slice(7));
    if (!rule) return true;
    rule.blockAudios = !rule.blockAudios;
    saveRules(rules);
    ans(rule.blockAudios ? "✅ حذف الصوت مفعّل" : "❌ حذف الصوت معطّل");
    await edit(`📌 *${rule.name}*`, ruleKb(rule));
    return true;
  }

  // ── حذف قاعدة ────────────────────────────────────────────────
  if (data.startsWith("fw_del_")) {
    ans();
    const ruleId = data.slice(7);
    let rules = loadRules();
    const rule = rules.find((r) => r.id === ruleId && String(r.ownerUid) === uid);
    if (!rule) return true;
    rules = rules.filter((r) => r.id !== ruleId);
    _deletedRuleIds.add(ruleId);   // [SAFE-WRITE] دمج الحفظ لا يُحييها
  try { forwardStatsForget(ruleId); } catch { }
    saveRules(rules);
    await edit(`🗑️ *تم حذف القاعدة*\n\n${rule.name}`, fwMenuKb(uid, userRules(uid).length));
    return true;
  }

  return false; // غير معالج
}

// ═══════════════════════════════════════════════════════════════════
// معالج الرسائل ال��صية (للبحث وإدخال الرقم)
// ═════════════════════════════════════════════════════════���═════════
export async function handleForwardText(msg) {
  if (!_bot) return false;
  const chatId = msg.chat?.id;
  const uid = String(msg.from?.id || "");
  if (!chatId || !uid) return false;
  const text = msg.text?.trim() || "";
  if (!text) return false;
  const sess = gs(uid);

  const send = (txt, kb) =>
    _bot.sendMessage(chatId, txt, { parse_mode: "Markdown", reply_markup: kb }).catch(() => {});

  // ── إدخال رقم هاتف للوجهة ────────────────────────────────────
  if (sess.step === "dst_phone") {
    const digits = text.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) {
      await send("⚠️ رقم غير صالح. أرسل الرقم مع رمز الدولة (أرقام فقط)\nمثال: `9665XXXXXXXX`");
      return true;
    }
    const jid = digits + "@s.whatsapp.net";
    ss(uid, { destJid: jid, destName: "👤 +" + digits, step: "settings" });
    const s = gs(uid);
    await send(`✅ تم تحديد الشخص: +${digits}\n\nاضبط إعدادات التحويل:`, settingsKb(s.blockLinks, s.noForward, s.blockImages, s.blockVideos, s.blockAudios));
    return true;
  }

  // ── إضافة قناة يدوياً ────────────────────────────────────────
  if (sess.step === "add_ch_jid") {
    const input = text.trim();
    const sock = _sockForUser(uid);
    if (input.includes("whatsapp.com/channel/")) {
      const match = input.match(/channel\/([A-Za-z0-9_\-]+)/);
      if (!match) { await send("⚠️ رابط غير صالح — تأكد من نسخ الرابط كاملاً"); return true; }
      await send("⏳ جاري جلب معلومات القناة...");
      ss(uid, { step: null });
      try {
        let metaId = null, metaName = null;
        if (sock?.newsletterMetadata) {
          try {
            const meta = await sock.newsletterMetadata("invite", match[1]);
            if (meta?.id) {
              metaId = meta.id;
              const _rawName = typeof meta.name === "string" ? meta.name.trim() : null;
              metaName = (_rawName && !/^\d+$/.test(_rawName)) ? _rawName : null;
            }
          } catch {}
        }
        if (metaId && !metaName) {
          const webName = await _fetchChannelNameFromWeb(match[1]);
          if (webName) metaName = webName;
        }
        if (!metaId) throw new Error("no meta");
        const name = metaName || ("📺 " + metaId.split("@")[0]);
        addUserChannel(uid, { id: metaId, name });
        if (sock?.subscribeNewsletterUpdates) sock.subscribeNewsletterUpdates(metaId).catch(() => {});
        await send(`✅ *تم إضافة القناة:*\n\n📺 ${name}\n\`${metaId}\`\n\nالبوت مشترك الآن ويستقبل رسائلها.`, chMgrKb());
      } catch {
        await send("❌ *تعذّر جلب القناة*\n\nتأكد من:\n• صحة الرابط\n• أن واتساب متصل\n• أن القناة عامة");
      }
      return true;
    }
    // JID مباشر أو رقم
    const digits = input.replace(/\D/g, "");
    let jid;
    if (input.includes("@")) {
      jid = input;
    } else if (digits.length >= 5) {
      jid = digits + "@newsletter";
    } else {
      await send("⚠️ أدخل رابط القناة أو JID مباشرةً\nمثال: `https://whatsapp.com/channel/...`");
      return true;
    }
    const label = jid.endsWith("@newsletter") ? "📺 قناة " : "👤 ";
    let chName = label + digits;
    if (jid.endsWith("@newsletter") && sock?.newsletterMetadata) {
      try {
        const meta = await sock.newsletterMetadata("jid", jid);
        if (meta?.name && typeof meta.name === "string" && meta.name.trim() && !/^\d+$/.test(meta.name.trim())) {
          chName = meta.name.trim();
        }
      } catch {}
    }
    addUserChannel(uid, { id: jid, name: chName });
    if (jid.endsWith("@newsletter") && sock?.subscribeNewsletterUpdates) {
      sock.subscribeNewsletterUpdates(jid).catch(() => {});
    }
    ss(uid, { step: null });
    await send(`✅ تم حفظ: \`${jid}\`\n📺 ${chName}`, chMgrKb());
    return true;
  }

  // ── بحث عن قناة واتساب عامة ──────────────────────────────────
  if (sess.step === "ch_search") {
    ss(uid, { step: null });
    const input = text.trim();
    let type, key;
    if (input.includes("whatsapp.com/channel/")) {
      const match = input.match(/channel\/([A-Za-z0-9_\-]+)/);
      if (!match) {
        await send("⚠️ رابط غير صالح.\n\nأرسل رابطاً صحيحاً مثل:\n`https://whatsapp.com/channel/0029Va...`");
        return true;
      }
      type = "invite"; key = match[1];
    } else if (input.endsWith("@newsletter")) {
      type = "jid"; key = input;
    } else {
      await send(
        "⚠️ *مدخل غير مدعوم*\n\nأرسل:\n" +
        "• رابط القناة: `https://whatsapp.com/channel/...`\n" +
        "• أو JID: `120363...@newsletter`"
      );
      return true;
    }
    await send("⏳ جاري البحث عن القناة...");
    await _fetchAndShowNewsletter(
      uid, type, key,
      (t, kb) => _bot.sendMessage(chatId, t, { parse_mode: "Markdown", reply_markup: kb }).catch(() => {})
    );
    return true;
  }

  // ── وضع البحث ────────────────────────────────────────────────
  if (sess.searchMode) {
    const mode = sess.searchMode; // "src" | "dst"
    const isCh = sess.searchIsCh;
    const pool = isCh ? userChannels(uid) : userGroups(uid);
    const q = text.toLowerCase();
    const filtered = pool.filter((i) => (i.name || "").toLowerCase().includes(q));

    ss(uid, { searchMode: null });

    if (!filtered.length) {
      await send(`🔍 لا توجد نتائج لـ "${text}"\n\nجرّب كلمة أخرى.`);
      return true;
    }

    if (mode === "src") {
      ss(uid, { srcItems: filtered, srcPage: 0 });
      const prefix = isCh ? "fw_sch_" : "fw_sgr_";
      const title = isCh ? "📺 نتائج البحث — اختر المصادر" : "👥 نتائج البحث — اختر المصادر";
      await send(`*${title}* (${filtered.length})`, chatListKb(filtered, 0, prefix, gs(uid).sources || [], true, "fw_add"));
    } else {
      ss(uid, { dstItems: filtered, dstPage: 0 });
      const prefix = isCh ? "fw_dch_" : "fw_dgr_";
      const title = isCh ? "📺 نتائج البحث — الوجهة" : "👥 نتائج البحث — الوجهة";
      await send(`*${title}* (${filtered.length})`, chatListKb(filtered, 0, prefix, [], false, "fw_dst_type"));
    }
    return true;
  }

  // ── [LINK-AUTO-ADD] رابط قناة مُرسَل في أي وقت → جلب الاسم وإضافتها فوراً ──
  if (text.includes("whatsapp.com/channel/")) {
    const match = text.match(/channel\/([A-Za-z0-9_\-]+)/);
    if (match) {
      await send("⏳ جاري جلب معلومات القناة...");
      const sock = _sockForUser(uid);
      try {
        let metaId = null, metaName = null;
        if (sock?.newsletterMetadata) {
          try {
            const meta = await sock.newsletterMetadata("invite", match[1]);
            if (meta?.id) {
              metaId = meta.id;
              const _rawName = typeof meta.name === "string" ? meta.name.trim() : null;
              metaName = (_rawName && !/^\d+$/.test(_rawName)) ? _rawName : null;
            }
          } catch {}
        }
        if (!metaName) {
          const webName = await _fetchChannelNameFromWeb(match[1]);
          if (webName) metaName = webName;
        }
        if (!metaId && !metaName) throw new Error("no meta");
        // بدون sock نحفظ بالاسم من الويب والرابط كمعرف مؤقت يُحدَّث عند الاتصال
        const id = metaId || ("invite:" + match[1]);
        const name = metaName || ("📺 " + (metaId ? metaId.split("@")[0] : match[1]));
        const isNew = addUserChannel(uid, { id, name });
        if (metaId && sock?.subscribeNewsletterUpdates) {
          sock.subscribeNewsletterUpdates(metaId).catch(() => {});
        }
        await send(
          isNew
            ? `✅ *تمت إضافة القناة:*\n\n📺 ${name}\n\nأصبحت متاحة الآن في قوائم التحويل.`
            : `ℹ️ القناة *${name}* مضافة مسبقاً.`,
          chMgrKb()
        );
      } catch {
        await send("❌ *تعذّر جلب القناة*\n\nتأكد من:\n• صحة الرابط\n• أن واتساب متصل\n• أن القناة عامة");
      }
      return true;
    }
  }

  return false;
}

// ─── مساعدات خارجية ───────────────────────────────────────────────
export function isForwardCb(data) {
  return typeof data === "string" && data.startsWith("fw_");
}

// ═══════════════════════════════════════════════════════════════════
// [RESOLVE-CHANNELS v8.92.3] 🐞 السبب الحقيقي لـ«التحويل من القنوات لا يعمل»:
// حين تُضاف قناة بلا رقم واتساب متصل، تُحفظ بمعرّف مؤقت `invite:CODE`.
// و`subscribeForwardChannels` يشترط `id.endsWith("@newsletter")` ⇒ **لا يشترك
// فيها أبداً** ⇒ لا تصل رسائلها ⇒ القاعدة لا تُنفَّذ ولا شيء يخبرك بالسبب.
// هنا نحوّل المعرّفات المؤقتة إلى معرّفات حقيقية عند أول اتصال ثم نُشترك.
// ═══════════════════════════════════════════════════════════════════
export async function resolvePendingChannels(sock, uid = null) {
  if (!sock?.newsletterMetadata) return { resolved: 0, failed: 0 };
  const chats = loadChats();
  const pending = chats.channels.filter((c) =>
    String(c?.id || "").startsWith("invite:") && (!uid || String(c.ownerUid) === String(uid))
  );
  if (!pending.length) return { resolved: 0, failed: 0 };
  let resolved = 0, failed = 0, dirty = false;
  for (const ch of pending) {
    const code = String(ch.id).slice("invite:".length);
    try {
      const meta = await sock.newsletterMetadata("invite", code);
      if (!meta?.id || !String(meta.id).endsWith("@newsletter")) { failed++; continue; }
      ch.id = meta.id;
      const nm = typeof meta.name === "string" ? meta.name.trim() : "";
      if (nm && !/^\d+$/.test(nm)) ch.name = nm;
      // رقم القناة = رقم السوكت الذي حلّها (حتى لا تعود مخفية في القائمة)
      const ph = _ownNumberOfSock(sock);
      if (ph && !ch.phoneNumber) ch.phoneNumber = _normalizePhone(ph);
      dirty = true; resolved++;
      try { await sock.subscribeNewsletterUpdates?.(meta.id); } catch { }
      try { await sock.newsletterFollow?.(meta.id); } catch { }
      console.log(`[FORWARD] ✅ حُلّت القناة المؤقتة ${ch.id} وتم الاشتراك فيها`);
    } catch (e) {
      failed++;
      console.log(`[FORWARD] ❌ تعذّر حل القناة invite:${code} | ${e?.message || e}`);
    }
  }
  if (dirty) saveChats(chats);
  return { resolved, failed };
}

// [NEWSLETTER-FIX] الاشتراك في قنوات مالك السوكت فقط لاستقبال رسائلها الحية
export async function subscribeForwardChannels(sock) {
  if (!sock?.subscribeNewsletterUpdates) {
    console.log("[FORWARD] subscribeNewsletterUpdates غير موجود في السوكت");
    return;
  }
  // أولاً: حلّ أي قناة محفوظة بمعرّف مؤقت حتى تصبح قابلة للاشتراك
  try { await resolvePendingChannels(sock, _ownerOfSock(sock)); } catch { }
  try {
    const owner = _ownerOfSock(sock);
    const allChannels = loadChats().channels;
    const channels = allChannels.filter(ch =>
      ch.id?.endsWith("@newsletter") && (!owner || String(ch.ownerUid) === String(owner))
    );
    if (!channels.length) return;
    for (const ch of channels) {
      try {
        const res = await sock.subscribeNewsletterUpdates(ch.id);
        const dur = res?.duration;
        console.log(`[FORWARD] ✅ اشتراك ناجح في القناة: ${ch.id} | مدة: ${dur ?? "غير محدد"}`);
      } catch (e) {
        console.log(`[FORWARD] ❌ فشل الاشتراك في القناة: ${ch.id} | ${e?.message}`);
      }
    }
  } catch (e) {
    console.log(`[FORWARD] خطأ في subscribeForwardChannels: ${e?.message}`);
  }
}

// إعادة اشتراك دورية — مدة الاشتراك 90 ثانية فقط
// [FIX-PER-USER] مؤقّت لكل سوكت بدل مؤقت عام واحد (كان آخر رقم متصل يقتل تجديد البقية)
const _renewTimers = new Map(); // key -> { sock, timer }
const _renewTimerKeys = new WeakMap();
let _renewSeq = 0;
function _renewKey(sock) {
  if (!sock) return "default";
  let key = _renewTimerKeys.get(sock);
  if (!key) {
    key = _ownNumberOfSock(sock) || `sock-${++_renewSeq}`;
    _renewTimerKeys.set(sock, key);
  }
  return key;
}

export function stopNewsletterRenewal(sock) {
  if (!sock) return false;
  const key = _renewTimerKeys.get(sock) || _ownNumberOfSock(sock) || "default";
  const entry = _renewTimers.get(key);
  if (!entry || entry.sock !== sock) return false;
  try { clearInterval(entry.timer); } catch { }
  _renewTimers.delete(key);
  _renewTimerKeys.delete(sock);
  return true;
}

/** إزالة كل مراجع سوكت مفصول من سجل التحويلات والنفق العام. */
export function unregisterForwardSockForSocket(sock, ownerUid = null) {
  if (!sock) return 0;
  let removed = 0;
  for (const [phone, entry] of [..._socksByNumber.entries()]) {
    if (entry?.sock !== sock) continue;
    if (ownerUid != null && entry.ownerUid && String(entry.ownerUid) !== String(ownerUid)) continue;
    _socksByNumber.delete(phone);
    removed++;
  }
  if (_sock === sock) {
    const next = _socksByNumber.values().next().value;
    _sock = next?.sock || null;
  }
  try {
    const global = globalThis.__FW_SOCKS;
    if (global instanceof Map) {
      for (const [key, value] of [...global.entries()]) if (value === sock) global.delete(key);
    }
  } catch { }
  stopNewsletterRenewal(sock);
  return removed;
}

export function startNewsletterRenewal(sock) {
  if (!sock) return null;
  const key = _renewKey(sock);
  const prev = _renewTimers.get(key);
  if (prev) {
    try { clearInterval(prev.timer); } catch { }
  }
  const timer = setInterval(async () => {
    if (!sock?.subscribeNewsletterUpdates) return;
    // [RESOLVE-CHANNELS v8.92.3] حلّ القنوات المؤقتة هنا أيضاً: التجديد الدوري
    // كان يتخطاها بنفس الشرط، فقناة أُضيفت قبل الاتصال تبقى صامتة للأبد.
    try { await resolvePendingChannels(sock, _ownerOfSock(sock)); } catch { }
    const owner = _ownerOfSock(sock);
    const channels = loadChats().channels.filter(ch =>
      ch.id?.endsWith("@newsletter") && (!owner || String(ch.ownerUid) === String(owner))
    );
    if (!channels.length) return;
    for (const ch of channels) {
      try { await sock.subscribeNewsletterUpdates(ch.id); } catch {}
    }
  }, 60 * 1000);
  try { timer.unref?.(); } catch { }
  _renewTimers.set(key, { sock, timer });
  return timer;
}

export function isForwardSession(uid) {
  const s = SESSION.get(String(uid));
  return !!(s && (s.searchMode || s.step === "dst_phone" || s.step === "add_ch_jid" || s.step === "ch_search"));
}

// ═══════════════════════════════════════════════════════════════════
// [WEBAPP-API] واجهات للويب آب — كلها معزولة لكل مستخدم
// ═══════════════════════════════════════════════════════════════════
/** [FORWARD-V2 v8.81.0] إحصاءات جاهزة للواجهة: لكل قاعدة + آخر النشاط. */
export function webForwardStats(uid) {
  uid = String(uid);
  const rules = userRules(uid);
  const { stats, activity } = forwardStatsFor(uid);
  const ruleRows = rules.map((r) => ({
    id: r.id,
    name: r.name,
    enabled: r.enabled !== false && r.isActive !== false,
    sources: Array.isArray(r.sources) ? r.sources.length : 0,
    destination: r.destination,
    sent: Number(stats[r.id]?.sent || 0),
    skipped: Number(stats[r.id]?.skipped || 0),
    failed: Number(stats[r.id]?.failed || 0),
    lastAt: Number(stats[r.id]?.lastAt || 0),
    lastError: stats[r.id]?.lastError || null,
  }));
  const total = ruleRows.reduce((a, r) => ({ sent: a.sent + r.sent, skipped: a.skipped + r.skipped, failed: a.failed + r.failed }), { sent: 0, skipped: 0, failed: 0 });
  return { rules: ruleRows, activity, total, active: ruleRows.filter((r) => r.enabled).length };
}

export function webGetOverview(uid) {
  uid = String(uid);
  // [GROUP-SORT v8.21.0] ترتيب موحّد: المثبَّتة أولاً ثم لاتيني/عربي/رموز آخراً
  const numbers = getConnectedForwardNumbers(uid);
  const owned = new Set(numbers.map(_normalizePhone));
  // بيانات قديمة كانت تُحفظ بلا phoneNumber؛ لا نخفيها من اللوحة.
  // إذا كان هناك رقم واحد فقط نربط المعاينة به تلقائياً، وإلا نتركه
  // غير معيّن حتى يختاره resolver بفحص عضوية المجموعة بدلاً من التخمين.
  const groups = userGroups(uid)
    .filter((g) => !g.phoneNumber || owned.has(_normalizePhone(g.phoneNumber)))
    .map((g) => ({ ...g, phoneNumber: g.phoneNumber || (numbers.length === 1 ? numbers[0] : null) }));
  // [KEEP-CHANNELS v8.92.3] 🐞 القناة التي رُبطت برقم انقطع/تغيّر كانت **تختفي
  // من القسم بصمت** (شرط `owned.has(phoneNumber)`) ⇒ يبدو أن القنوات «ضاعت».
  // لا نحذف شيئاً من المستخدم: نُعيدها ونعلّمها أنها تحتاج إعادة ربط برقم.
  const _orphan = (x) => {
    const ph = _normalizePhone(x?.phoneNumber);
    return !!ph && !owned.has(ph);
  };
  const channels = userChannels(uid).map((c) => (_orphan(c) ? { ...c, needsNumberBinding: true } : c));
  const rules = userRules(uid).map((r) => (_orphan(r) ? { ...r, needsNumberBinding: true } : r));
  return {
    numbers,
    channels,
    groups: _sortGroupsFor(uid, groups),
    groupsPinned: _pinnedFor(uid),
    rules,
    waConnected: numbers.length > 0 && !!_sockForUser(uid),
  };
}

// معاينة قناة عبر رابط أو JID — اسم + صورة + مشتركين
export async function webPreviewChannel(uid, input) {
  uid = String(uid);
  const sock = _sockForUser(uid);
  input = String(input || "").trim();
  let type = null, key = null;
  if (input.includes("whatsapp.com/channel/")) {
    const match = input.match(/channel\/([A-Za-z0-9_\-]+)/);
    if (!match) throw new Error("رابط غير صالح");
    type = "invite"; key = match[1];
  } else if (input.endsWith("@newsletter")) {
    type = "jid"; key = input;
  } else if (/^\d{5,}$/.test(input.replace(/\D/g, "")) && !input.includes("@")) {
    type = "jid"; key = input.replace(/\D/g, "") + "@newsletter";
  } else {
    throw new Error("أدخل رابط قناة واتساب صالحاً — مثال: https://whatsapp.com/channel/AbCdEf123");
  }

  // ── [v8.98.6] ① ميتاداتا بمهلة صارمة (كانت تُعلّق دقائق بلا أي مهلة) ──────
  let meta = await _chMetaTimed(sock, type, key, {
    timeoutMs: 8000,
    cacheKey: type === "invite" ? `invite:${key}` : String(key),
  });
  // [v8.98.6] ② _isBadChannelName بدل فحص الأرقام الساذج:
  //    واتساب يُرجع أحياناً الاسم = رقم أو "120363…@newsletter" أو "".
  let name = !_isBadChannelName(meta?.name) ? String(meta.name).trim() : null;
  let picture = meta?.preview || null;
  const id = meta?.id || (type === "jid" ? key : null);

  // ── [v8.98.6] ③ الاسم البديل من صفحة الويب ──────────────────────────────
  //    كان الشرط `(!name || !picture) && type === "invite"`، فيبقى الاسم رقماً
  //    كلما رجعت الميتاداتا بلا اسم صالح. الآن نجلب دائماً عند نقص الاسم.
  let webInfo = null;
  if (!name || !picture) {
    try {
      if (type === "invite") webInfo = await _fetchChannelWebInfo(key);
      else if (id) webInfo = await _fetchChannelWebInfo(String(id).split("@")[0]);
    } catch { webInfo = null; }
    if (webInfo) {
      if (!name && !_isBadChannelName(webInfo.name)) name = String(webInfo.name).trim();
      if (!picture && webInfo.image) picture = String(webInfo.image).trim();
    }
  }

  // ── [v8.98.6] ④ ذاكرة آخر اسم جيد — يمنع «الرجوع للأرقام» بعد نجاح سابق ──
  const _memoKey = id ? String(id) : (type === "invite" ? `invite:${key}` : String(key));
  if (!name) name = _chNameRecall(_memoKey) || _chNameRecall(`invite:${key}`);
  if (name) _chNameRemember(_memoKey, name);

  if (!id) throw new Error("تعذّر العثور على القناة — تأكد من الرابط واتصال واتساب");

  // صورة عبر السوكت إن لم توجد — بمهلة كي لا تُعلّق
  if (!picture && sock?.profilePictureUrl) {
    const _withTimeout = (pr, ms) => {
      let t = null;
      return Promise.race([pr, new Promise((_, rej) => { t = setTimeout(() => rej(new Error("TIMEOUT")), ms); })]).finally(() => { if (t) clearTimeout(t); });
    };
    try { picture = await _withTimeout(sock.profilePictureUrl(id, "image"), 6000); }
    catch { try { picture = await _withTimeout(sock.profilePictureUrl(id, "preview"), 4000); } catch { } }
  }

  return {
    id,
    // [v8.98.6] لا أرقام كاسم للعرض — أفضل من العدم: null
    name: !_isBadChannelName(name) ? String(name).trim() : null,
    nameFromWeb: !!webInfo?.name && !_isBadChannelName(webInfo.name),
    picture: picture || null,
    verified: meta?.verification === "VERIFIED",
    description: meta?.description ? String(meta.description).slice(0, 300) : "",
    alreadySaved: userChannels(uid).some((c) => c.id === id),
    // [FW-CHANNEL-PHONES v8.84.0] 🐛 كانت مفقودة ⇒ الواجهة لا تعرف أي رقم ينسب
    // القناة إليه فتضيفها بلا رقم، ثم لا تظهر في القواعد المرتبطة برقم.
    phoneOptions: getConnectedForwardNumbers(uid).map((n) => (String(n).startsWith("+") ? String(n) : "+" + String(n))),
  };
}

/**
 * [FORWARD-V2 v8.81.0] ➕ إضافة قناة — تقبل رابطاً أو معرّفاً أو رقماً.
 *
 * ما كان ناقصاً: الدالة كانت تطلب `id` جاهزاً فقط، فالمستخدم في الويب آب
 * لا يستطيع إضافة قناة برابطها إطلاقاً. الآن تحلّ الرابط بنفسها وتتحقق
 * من أن القناة موجودة فعلاً قبل الحفظ (لا قنوات وهمية).
 */
// ═══════════════════════════════════════════════════════════════════════════
// [v8.98.7] 👥 إضافة مجموعة عبر **رابط الدعوة** — لم تكن موجودة إطلاقاً.
//
// ما كان: المجموعات تُضاف فقط بـ«تحديث من واتساب» (fetchGroups)، أي التي
// أنت عضو فيها. لا طريقة لإضافة مجموعة برابط خارجي.
//
// وهذا الكود يحلّ رابط chat.whatsapp.com إلى معرّف حقيقي عبر
// `groupGetInviteInfo` ثم يتحقق أن الحساب عضو (أو يُنضم إن طُلب).
//
// روابط مدعومة:
//   https://chat.whatsapp.com/ABC123def456
//   https://chat.whatsapp.com/invite/ABC123def456
//   chat.whatsapp.com/ABC123def456        (بلا https)
//   ABC123def456                          (الكود وحده)
//   <jid>@g.us                            (إضافة مباشرة بلا شبكة)
// ═══════════════════════════════════════════════════════════════════════════

/** يستخرج كود الدعوة من أي شكل من أشكال رابط المجموعة. */
export function _groupInviteCode(input) {
  const raw = String(input == null ? "" : input).trim();
  if (!raw) return null;
  // JID مباشر
  if (/^[\d-]{8,}@g\.us$/i.test(raw)) return { jid: raw, code: null };
  // رابط كامل أو ناقص
  const m = raw.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{10,40})/i)
    || raw.match(/^([A-Za-z0-9]{18,40})$/);   // الكود وحده
  return m ? { jid: null, code: m[1] } : null;
}

/** يستخرج عدة أكواد من نص فيه أكثر من رابط — سطراً بسطر أو بمسافات. */
export function _extractInviteCodes(text) {
  const raw = String(text || "");
  const out = [];
  const seen = new Set();
  // كل ما يشبه رابط مجموعة أو كود دعوة طويل
  const re = /(?:chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{10,40}))|(?:^|[\s,;])([A-Za-z0-9]{20,40})(?=$|[\s,;])/gi;
  let m;
  while ((m = re.exec(raw))) {
    const code = m[1] || m[2];
    if (code && !seen.has(code)) { seen.add(code); out.push(code); }
  }
  // JIDs مباشرة
  const jre = /[\d-]{8,}@g\.us/gi;
  while ((m = jre.exec(raw))) {
    if (!seen.has(m[0])) { seen.add(m[0]); out.push(m[0]); }
  }
  return out;
}

/**
 * [v8.98.7] ➕ إضافة مجموعة برابط دعوة.
 * @param {string} uid
 * @param {{ input?: string, phoneNumber?: string, join?: boolean }} opts
 *        join=true يعني الانضمام تلقائياً إن لم يكن الحساب عضواً.
 */
// ═══════════════════════════════════════════════════════════════════════════
// [v8.98.7] 📥 إضافة **عدة قنوات** بروابط متعددة دفعة واحدة.
// المستخدم يلصق عدة روابط → نستخرجها → نضيف كل واحدة بالاسم والصورة.
// ═══════════════════════════════════════════════════════════════════════════

/** يستخرج أكواد/روابط قنوات واتساب من نص حر. */
export function _extractChannelLinks(text) {
  const raw = String(text || "");
  const out = [];
  const seen = new Set();
  const push = (v) => { const k = String(v).toLowerCase(); if (v && !seen.has(k)) { seen.add(k); out.push(v); } };

  const reInvite = /(?:whatsapp\.com\/channel\/)([A-Za-z0-9_\-]{10,60})/gi;
  let m;
  while ((m = reInvite.exec(raw))) push("https://whatsapp.com/channel/" + m[1]);

  const reJid = /[\d]{8,}@newsletter/gi;
  while ((m = reJid.exec(raw))) push(m[0]);

  // روابط whatschan.com/channel/<slug>
  const reSlug = /whatschan\.com\/channel\/([^\s"'<>]+)/gi;
  while ((m = reSlug.exec(raw))) push("https://whatschan.com/channel/" + m[1].replace(/\/+$/, "") + "/");

  return out;
}

/**
 * تضيف عدة قنوات من روابط متعددة. كل قناة تُحلّ عبر نفس منطق المعاينة،
 * فتحصل على الاسم والصورة الحقيقيين (لا أرقام).
 */
export async function webAddChannelsBulk(uid, opts = {}) {
  uid = String(uid);
  const text = String(opts.input || opts.text || opts.links || "");
  const links = _extractChannelLinks(text);
  if (!links.length) throw new Error("لم أجد أي رابط قناة صالح — الصق روابط whatsapp.com/channel/…");

  const results = [];
  for (const link of links.slice(0, 50)) {
    try {
      const r = await webAddChannel(uid, {
        input: link,
        phoneNumber: opts.phoneNumber || null,
        allowDuplicate: false,
      });
      results.push({ input: link, ok: true, id: r.id, name: r.name, added: r.added, already: r.already, warn: r.warn || null });
    } catch (e) {
      results.push({ input: link, ok: false, error: String(e?.message || e).slice(0, 160) });
    }
  }
  const okCount = results.filter((x) => x.ok).length;
  return {
    total: results.length, ok: okCount, failed: results.length - okCount,
    added: results.filter((x) => x.ok && x.added).length,
    already: results.filter((x) => x.ok && x.already).length,
    results,
  };
}

export async function webAddGroupByInvite(uid, opts = {}) {
  uid = String(uid);
  const input = String(opts.input || opts.link || opts.url || "").trim();
  if (!input) throw new Error("أرسل رابط الدعوة — مثال: https://chat.whatsapp.com/XXXXXXXXXXXX");

  const parsed = _groupInviteCode(input);
  if (!parsed) {
    throw new Error("الرابط غير صالح — يجب أن يكون chat.whatsapp.com/<الكود> أو معرّفاً ينتهي بـ@g.us");
  }

  // ① اختيار السوكت
  const numbers = getConnectedForwardNumbers(uid);
  const wanted = opts.phoneNumber || numbers[0] || null;
  let sock = null;
  if (wanted) sock = _sockForNumber(wanted);
  if (!_socketIsUsable(sock)) sock = _sockForUser(uid);
  if (!_socketIsUsable(sock)) {
    throw new Error("لا يوجد رقم واتساب متصل — اربط رقماً أولاً ثم أعد المحاولة");
  }
  const phoneNumber = _normalizePhone(opts.phoneNumber || _ownNumberOfSock(sock) || numbers[0] || "");
  if (!phoneNumber) throw new Error("تعذّر تحديد رقم واتساب لهذه المجموعة");

  // ② حلّ الرابط
  let jid = parsed.jid || null;
  let name = null, members = 0, joined = false, inviteCode = parsed.code || null;

  if (!jid) {
    if (typeof sock.groupGetInviteInfo !== "function") {
      throw new Error("هذا العميل لا يدعم قراءة روابط المجموعات");
    }
    let info = null;
    try {
      info = await Promise.race([
        sock.groupGetInviteInfo(inviteCode),
        new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT")), 20000)),
      ]);
    } catch (e) {
      const msg = String(e?.message || e);
      if (/TIMEOUT/.test(msg)) throw new Error("واتساب لم يستجب لقراءة رابط المجموعة — أعد المحاولة");
      if (/not-authorized|401|forbidden|403/i.test(msg)) {
        throw new Error("الرابط غير صالح أو انتهت صلاحيته — اطلب رابطاً جديداً من المشرف");
      }
      if (/item-not-found|404|gone|410/i.test(msg)) {
        throw new Error("المجموعة لم تعد موجودة أو الرابط أُلغي");
      }
      throw new Error("تعذّر قراءة رابط المجموعة: " + msg.slice(0, 120));
    }
    if (!info?.id) throw new Error("لم أتعرّف على المجموعة من هذا الرابط");
    jid = info.id;
    name = typeof info.subject === "string" ? info.subject.trim() : null;
    members = Number(info.size) || 0;
  }

  // ③ هل الحساب عضو؟ إن لم يكن: ننضم (when join !== false)
  let membership = "unknown";
  try {
    if (typeof sock.groupMetadata === "function") {
      const meta = await Promise.race([
        sock.groupMetadata(jid),
        new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT")), 15000)),
      ]);
      membership = "member";
      if (!name && meta?.subject) name = String(meta.subject).trim();
      if (!members && meta?.participants) members = meta.participants.length;
    }
  } catch (e) {
    membership = "not-member";
  }

  if (membership === "not-member") {
    if (opts.join === false) {
      throw new Error("أنت لست عضواً في هذه المجموعة — فعّل «الانضمام» أو انضم من التطبيق أولاً");
    }
    if (typeof sock.groupAcceptInvite !== "function") {
      throw new Error("هذا العميل لا يدعم الانضمام — انضم من التطبيق ثم أعد الإضافة");
    }
    try {
      const res = await Promise.race([
        sock.groupAcceptInvite(inviteCode),
        new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT")), 25000)),
      ]);
      jid = (typeof res === "string" && res.includes("@g.us")) ? res : jid;
      joined = true;
      membership = "member";
      // نجلب الاسم بعد الانضمام
      try {
        const meta2 = await Promise.race([
          sock.groupMetadata(jid),
          new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT")), 12000)),
        ]);
        if (!name && meta2?.subject) name = String(meta2.subject).trim();
        if (meta2?.participants) members = meta2.participants.length;
      } catch { }
    } catch (e) {
      const msg = String(e?.message || e);
      if (/TIMEOUT/.test(msg)) throw new Error("انتهت مهلة الانضمام — أعد المحاولة");
      if (/conflict|409/i.test(msg)) {
        // 409 غالباً يعني أنك عضو بالفعل
        joined = true; membership = "member";
      } else if (/full|exceeded/i.test(msg)) {
        throw new Error("المجموعة ممتلئة — لا يمكن الانضمام");
      } else if (/forbidden|403|not-authorized/i.test(msg)) {
        throw new Error("الانضمام مرفوض — قد تحتاج موافقة المشرف");
      } else {
        throw new Error("تعذّر الانضمام: " + msg.slice(0, 120));
      }
    }
  }

  if (!jid || !String(jid).endsWith("@g.us")) {
    throw new Error("لم أستطع تحديد معرّف المجموعة");
  }

  // ④ الحفظ في قائمة التحويل
  const chats = loadChats();
  const existing = chats.groups.find(
    (g) => String(g.id) === String(jid) && String(g.ownerUid) === uid
  );
  const displayName = !_isBadChannelName(name) ? name : (name || jid.split("@")[0]);

  if (existing) {
    let touched = false;
    if (_isBadChannelName(existing.name) && !_isBadChannelName(displayName)) { existing.name = displayName; touched = true; }
    if (members && !existing.members) { existing.members = members; touched = true; }
    if (!existing.phoneNumber && phoneNumber) { existing.phoneNumber = phoneNumber; touched = true; }
    if (touched) saveChats(chats);
    return {
      added: false, already: true, joined, id: jid, name: existing.name,
      members: existing.members || members, membership,
      message: "هذه المجموعة محفوظة بالفعل" + (joined ? " (تم الانضمام)" : ""),
    };
  }

  chats.groups.push({
    id: jid,
    name: displayName,
    members: members || 0,
    ownerUid: uid,
    phoneNumber,
    inviteCode: inviteCode || undefined,
    addedVia: "invite",
    addedAt: Date.now(),
  });
  saveChats(chats);

  return {
    added: true, already: false, joined, id: jid, name: displayName,
    members, membership, phoneNumber,
    message: joined
      ? "تم الانضمام إلى المجموعة وإضافتها لقائمة التحويل"
      : "أُضيفت المجموعة إلى قائمة التحويل",
  };
}

/**
 * [v8.98.7] 📥 إضافة **عدة مجموعات** بروابط دفعة واحدة.
 * يقبل نصاً فيه عدة روابط (سطراً بسطر أو متجاورة).
 */
export async function webAddGroupsBulk(uid, opts = {}) {
  uid = String(uid);
  const text = String(opts.input || opts.text || opts.links || "");
  const codes = _extractInviteCodes(text);
  if (!codes.length) throw new Error("لم أجد أي رابط مجموعة صالح في النص");
  const results = [];
  for (const code of codes.slice(0, 50)) {           // حد أقصى 50 في الطلب
    const input = code.includes("@g.us") ? code : ("https://chat.whatsapp.com/" + code);
    try {
      const r = await webAddGroupByInvite(uid, { ...opts, input });
      results.push({ input: code, ok: true, ...r });
    } catch (e) {
      results.push({ input: code, ok: false, error: String(e?.message || e).slice(0, 160) });
    }
  }
  const okCount = results.filter((x) => x.ok).length;
  return {
    total: results.length, ok: okCount, failed: results.length - okCount,
    added: results.filter((x) => x.ok && x.added).length,
    already: results.filter((x) => x.ok && x.already).length,
    joined: results.filter((x) => x.ok && x.joined).length,
    results,
  };
}

export async function webAddChannel(uid, ch) {
  uid = String(uid);
  const input = String(ch?.input || ch?.id || "").trim();
  if (!input) throw new Error("الصق رابط القناة أو معرّفها");

  // ① حلّ المدخل إلى معرّف قناة (يستخدم نفس منطق المعاينة ⇒ اتساق)
  const preview = await webPreviewChannel(uid, input);
  const id = preview?.id;
  if (!id || !id.endsWith("@newsletter")) throw new Error("لم أتعرّف على قناة صالحة — تأكد من الرابط");

  // ② القناة موجودة في حسابك؟
  // ── [v8.98.6] ⑮ 🔴 إعادة إضافة قناة موجودة كانت **تعود فوراً** بلا إصلاح ──
  // كانت: `if (already) return { already: true }` **قبل** أي تحديث.
  // ومعنى ذلك أن القناة المحفوظة قديماً باسم = رقم **لا يمكن إصلاحها أبداً**
  // من الواجهة: كل محاولة إعادة إضافة تصطدم بـ«محفوظة بالفعل» وتخرج.
  //
  // الآن: إن كانت القناة موجودة لكن ناقصة (اسم رقمي / بلا صورة) نُكملها
  // ونمرّر `allowDuplicate` داخلياً حتى يُنفّذ مسار الحفظ الكامل (ومنه جلب
  // الصورة وتحديث الاسم عبر addUserChannel).
  const existingRow = userChannels(uid).find((c) => String(c.id) === String(id));
  const already = !!existingRow;
  const _needsRepair = already && (
    _isBadChannelName(existingRow.name) || !existingRow.pictureFile
  );
  if (already && !ch?.allowDuplicate && !_needsRepair) {
    return {
      added: false, already: true, id,
      name: !_isBadChannelName(existingRow.name) ? existingRow.name : preview.name,
      message: "هذه القناة محفوظة بالفعل",
    };
  }
  if (_needsRepair) ch = { ...ch, allowDuplicate: true };

  // ③ رقم ناقل صالح (وإلا لا اشتراك ولا تحويل)
  const numbers = getConnectedForwardNumbers(uid);
  const phoneNumber = ch?.phoneNumber || numbers[0] || null;
  if (phoneNumber && numbers.length && !numbers.some((n) => _samePhone(n, phoneNumber))) {
    throw new Error("اختر رقم واتساب تابعاً لك");
  }

  // [FW-CHANNEL-NAME v8.84.0] keepIdAsName: يسمح بحفظ الصف باسم = المعرّف
  // (صفوف قديمة/مستوردة). refreshUserChannelMetadata تملأ الاسم الحقيقي لاحقاً.
  // ── [v8.98.6] ⑤ 🔴 الاسم كان يُكتب رقماً ─────────────────────────────────
  // الترتيب القديم: preview.name (من واتساب) → ch.name → id.split("@")[0]
  // ومشكلة `preview.name` أنه قد يكون رقم القناة نفسه (120363…@newsletter) أو "".
  // فيُحفظ الرقم ويظهر في القائمة مكان الاسم، بينما **البحث كان يعرض الاسم
  // الحقيقي** — وهذا بالضبط ما يراه المستخدم: اسم وصورة أثناء البحث، أرقام بعد الحفظ.
  //
  // الترتيب الجديد: اسم صريح من الواجهة → preview.name الصالح → الذاكرة → كود الدعوة.
  // ولا نكتب رقماً أبداً: إن لم نجد اسماً نتركه null (الواجهة تعرض كوداً مقروءاً).
  const _nameCandidates = [
    ch?.name,                    // ما أرسلته الواجهة (قد يكون اسم نتيجة البحث)
    preview?.name,               // من المعاينة (واتساب أو الصفحة)
    _chNameRecall(String(id)),
    preview?.inviteCode ? _chNameRecall(`invite:${preview.inviteCode}`) : null,
    ch?.inviteCode ? _chNameRecall(`invite:${ch.inviteCode}`) : null,
  ];
  // [v8.98.6] ⑭ لا نحفظ الاسم من صفحة واتساب إن كان عاماً ("WhatsApp Channel")
  const _firstGood = _nameCandidates.find((n) => !_isBadChannelName(n));
  const storedName = ch?.keepIdAsName
    ? id
    : (_firstGood ? String(_firstGood).trim() : null);
  if (storedName && storedName !== id) _chNameRemember(String(id), storedName);

  // [CH-PICTURE v8.95.0] 🐛 هذه كانت العلة: الصورة تُحسب في preview ثم تُرمى هنا.
  // نُخزّنها محلياً كملف حقيقي (data/channel-images/) حتى لا تختفي لو مات رابط الصورة.
  const incomingPicture = String(ch?.picture || ch?.pictureUrl || preview?.picture || "").trim();
  let pictureFile = String(ch?.pictureFile || "").trim();
  if (incomingPicture && !pictureFile && /^https?:\/\//i.test(incomingPicture)) {
    try {
      const saved = await _chCacheImage({ slug: id.split("@")[0] || storedName, imageUrl: incomingPicture });
      if (saved) pictureFile = saved;
    } catch { }
  }

  const added = addUserChannel(uid, {
    id,
    name: storedName,
    phoneNumber: phoneNumber ? _normalizePhone(phoneNumber) : null,
    // الصورة: نُفضّل الملف المحلي (دائم)، ونُبقي الرابط كاحتياط للعرض
    picture: pictureFile ? `/api/fw/channel/image/${encodeURIComponent(pictureFile)}` : (incomingPicture || null),
    pictureFile: pictureFile || null,
    subscribers: preview?.subscribers ?? (Number(ch?.followers) || null),
    description: preview?.description || null,
    inviteCode: ch?.inviteCode || null,
    slug: ch?.slug || null,
    channelKey: ch?.channelKey || null,
  });

  // ④ اشتراك حقيقي حتى تصل رسائل القناة (بدونه لا تحويل)
  // [FW-FOLLOW v8.84.0] 🐛 كان `followed` غير معرّف إطلاقاً ⇒ الواجهة تعرض
  // «لم تُتابع» دائماً حتى عند النجاح. نُبلّغ بالحالتين الحقيقيتين.
  // [FW-SUBSCRIBE v8.92.3] 🐞 كان الفشل صامتاً تماماً: تُحفظ القناة في القائمة
  // ويُقال «تمت الإضافة» بينما **لم يُشترك** فيها أحد ⇒ لا تصل رسائلها أبداً
  // ⇒ التحويل لا يعمل ويبدو أن القناة «موجودة» بلا سبب. نُبلّغ بالسبب الحقيقي.
  let subscribed = false;
  let followed = false;
  let warn = null;
  try {
    const sock = phoneNumber ? _sockForNumber(phoneNumber) : _sockForUser(uid);
    if (!sock) {
      warn = "لا يوجد رقم واتساب متصل الآن — القناة محفوظة لكن **لن تصل رسائلها** حتى يتصل الرقم. لن يعمل التحويل قبل ذلك.";
    } else {
      if (typeof sock.newsletterFollow === "function") {
        try { await sock.newsletterFollow(id); followed = true; } catch (e) { warn = warn || `تعذّرت متابعة القناة: ${e?.message || "سبب غير معروف"}`; }
      }
      if (typeof sock.subscribeNewsletterUpdates === "function") {
        try { await sock.subscribeNewsletterUpdates(id); subscribed = true; } catch (e) { warn = warn || `تعذّر الاشتراك في تحديثات القناة: ${e?.message || "سبب غير معروف"}`; }
      }
      if (!subscribed && !followed && !warn) {
        warn = "السوكت لا يدعم الاشتراك في القنوات — لن تصل رسائل هذه القناة.";
      }
    }
  } catch (e) { warn = `فشل الاشتراك: ${e?.message || String(e)}`; }

  return {
    added, already: false, id, name: preview.name || id, subscribed, followed, warn,
    message: added
      ? (warn ? "أُضيفت القناة — لكن التحويل لن يعمل بعد" : "تمت إضافة القناة والاشتراك فيها")
      : "القناة موجودة",
  };
}

/**
 * [FW-CHANNEL-META v8.84.0] 🐛 القنوات المضافة قديماً حُفظت بمعرّفها فقط
 * (`120363...@newsletter`) كاسم ⇒ تظهر في اللوحة كأرقام بلا معنى.
 * هذه الدالة تسأل واتساب الاسم الحقيقي وتحدّث الصفوف الناقصة فقط.
 * لا تلمس صفاً له اسم حقيقي، ولا تفشل إن غاب السوكت.
 */
export async function refreshUserChannelMetadata(uid) {
  uid = String(uid);
  const sock = _sockForUser(uid);
  if (!sock?.newsletterMetadata) return { updated: 0, reason: "no-socket" };
  const chats = loadChats();
  let updated = 0;
  for (const c of chats.channels) {
    if (String(c.ownerUid) !== uid) continue;
    if (!String(c.id || "").endsWith("@newsletter")) continue;
    // نُحدّث فقط ما اسمه مفقود أو مطابق للمعرّف نفسه
    const looksLikeIdOnly = !c.name || c.name === c.id || c.name === String(c.id).split("@")[0];
    // [CH-PICTURE v8.95.0] القناة بلا صورة تحتاج إصلاحاً حتى لو اسمها سليم
    const missingPicture = !c.picture && !c.pictureFile;
    if (!looksLikeIdOnly && !missingPicture) continue;
    try {
      const meta = await sock.newsletterMetadata("jid", c.id);
      const real = meta?.name || meta?.thread_metadata?.name?.text || "";
      if (looksLikeIdOnly && real && real !== c.name) { c.name = String(real).slice(0, 120); updated++; }
      if (meta?.subscribers != null && c.subscribers == null) c.subscribers = Number(meta.subscribers) || 0;
      if (meta?.description != null && !c.description) c.description = String(meta.description).slice(0, 500);
      // الصورة: من واتساب أولاً، ثم من صفحة القناة العامة
      if (missingPicture) {
        let pic = meta?.preview || null;
        if (!pic && sock?.profilePictureUrl) {
          try { pic = await sock.profilePictureUrl(c.id, "image"); } catch { try { pic = await sock.profilePictureUrl(c.id, "preview"); } catch { } }
        }
        if (!pic) {
          try {
            const key = c.inviteCode || c.channelKey || null;
            if (key) { const web = await _fetchChannelWebInfo(key); pic = web?.image || null; }
          } catch { }
        }
        if (pic) {
          try {
            const file = await _chCacheImage({ slug: String(c.id).split("@")[0], imageUrl: pic });
            if (file) { c.pictureFile = file; c.picture = `/api/fw/channel/image/${encodeURIComponent(file)}`; updated++; }
            else { c.picture = pic; updated++; }
          } catch { c.picture = pic; updated++; }
        }
      }
    } catch { }
  }
  // الصحيح هو _cacheInvalidate (كانت _cacheBustRules غير موجودة ⇒ ReferenceError)
  if (updated) { saveChats(chats); _cacheInvalidate(); }
  return { updated };
}

/**
 * [CH-SEARCH v8.95.0] 🔎 بحث القنوات العامة عبر whatschan.com.
 * نُعلّم القنوات المضافة مسبقاً بـ `already` حتى لا يضيفها المستخدم مرتين.
 */
export async function webSearchChannels(uid, query, opts = {}) {
  uid = String(uid);
  const page = Math.max(0, Number(opts.page) || 0);
  const limit = Math.min(200, Math.max(10, Number(opts.limit) || 60));
  const deep = opts.deep !== false;

  // ── [v8.98.7] 🔴 ثلاث مشاكل كانت هنا ─────────────────────────────────────
  // ① `_chSearch` = searchChannels بحد 40 نتيجة، بينما whatschan يُرجع 48-60
  //    ⇒ كنا نقتطع نتائج موجودة فعلاً في الصفحة الواحدة.
  // ② لا ترقيم صفحات على whatschan إطلاقاً (تحققنا من HTML) ⇒ «المزيد» لا يمكن
  //    أن يكون ?page=N. البديل: مصادر إضافية (تصنيفات مطابقة) تُدمج بلا تكرار.
  // ③ لا إشارة `hasMore` ⇒ الواجهة لا تعرف إن كان هناك المزيد.
  //
  // الآن: `searchChannelsDeep` يجمع البحث + التصنيفات، ويُعيد hasMore صريحاً.
  let results = [];
  let sources = {};
  let categoriesUsed = [];
  try {
    if (deep) {
      const r = await _chSearchDeep(query, { deep: true, limit: 200 });
      results = r.results || [];
      sources = r.sources || {};
      categoriesUsed = r.categoriesUsed || [];
    } else {
      results = await _chSearch(query);
      sources = { search: results.length };
    }
  } catch (e) {
    throw new Error(e?.message || "تعذّر البحث في القنوات الآن");
  }

  const mine = new Set(userChannels(uid).map((c) => String(c.id).toLowerCase()));
  const mineSlugs = new Set(userChannels(uid).map((c) => String(c.slug || "").toLowerCase()).filter(Boolean));

  // تثبيت الترتيب: ما ليس مضافاً أولاً (أنفع للمستخدم)
  const decorated = results.map((r) => ({
    ...r,
    already: mineSlugs.has(String(r.slug || "").toLowerCase()),
  }));
  decorated.sort((a, b) => Number(a.already) - Number(b.already));

  // ④ تقسيم الصفحات على النتائج المدمجة (لأن المصدر لا يدعم الترقيم)
  const total = decorated.length;
  const start = page * limit;
  const slice = decorated.slice(start, start + limit);
  const hasMore = start + slice.length < total;

  return {
    query: String(query || "").trim(),
    count: slice.length,
    total,
    page,
    limit,
    hasMore,
    nextPage: hasMore ? page + 1 : null,
    sources,
    categoriesUsed,
    results: slice,
    mineCount: mine.size,
    numbers: getConnectedForwardNumbers(uid).map((n) => (String(n).startsWith("+") ? String(n) : "+" + String(n))),
  };
}

/**
 * [CH-SEARCH v8.95.0] 📄 معاينة قناة من نتيجة البحث قبل إضافتها.
 * تحلّ صفحة whatschan → كود دعوة واتساب → ثم المعاينة الحقيقية من واتساب
 * (الاسم/الصورة/عدد المشتركين من واتساب نفسه لأنه أدق).
 */
export async function webPreviewChannelFromSearch(uid, input) {
  uid = String(uid);
  const slug = String(input?.slug || "").trim();
  const givenUrl = String(input?.url || "").trim();
  let page = null;
  if (slug || givenUrl) {
    const target = slug || (givenUrl.match(/channel\/([^/"?]+)/)?.[1] || "");
    if (target) {
      try { page = await _chPage(target); } catch { page = null; }
    }
  }
  // كود الدعوة ⇒ نستخدم مسار المعاينة العادي (واتساب أدق لو متصل)
  if (page?.inviteCode) {
    try {
      const p = await webPreviewChannel(uid, `https://whatsapp.com/channel/${page.inviteCode}`);
      return {
        ...p,
        picture: p.picture || page.imageUrl || null,
        // [v8.98.6] ⑫ لا تُرجع رقماً كاسم — الأفضل من الصفحة
        name: (!_isBadChannelName(p.name) ? p.name : null)
          || (!_isBadChannelName(page.name) ? page.name : null),
        subscribers: p.subscribers ?? page.followers ?? null,
        inviteCode: page.inviteCode,
        slug: page.slug || slug,
        followersLabel: page.followersLabel,
        alreadySaved: userChannels(uid).some((c) => c.inviteCode === page.inviteCode || c.slug === (page.slug || slug)),
      };
    } catch { }
  }
  if (!page) throw new Error("تعذّر قراءة بيانات هذه القناة");
  return {
    id: null,
    name: !_isBadChannelName(page.name) ? page.name : null,
    picture: page.imageUrl || null,
    subscribers: page.followers ?? null,
    description: "",
    verified: false,
    inviteCode: page.inviteCode || null,
    slug: page.slug || slug,
    followersLabel: page.followersLabel,
    alreadySaved: false,
    warn: page.inviteCode ? null : "لم أجد كود دعوة واتساب لهذه القناة — لن يمكن الاشتراك فيها",
    phoneOptions: getConnectedForwardNumbers(uid).map((n) => (String(n).startsWith("+") ? String(n) : "+" + String(n))),
  };
}

/** [CH-SEARCH v8.95.0] 🖼 يُخدِّم صورة قناة محفوظة محلياً */
export async function webChannelImage(name) {
  return await _chReadImage(name);
}

/** [CH-SEARCH v8.95.0] 🩹 يلتقط صورة قناة موجودة بلا صورة (محمي ضد التكرار) */
const _imgFixRunning = new Set();
export async function webEnsureChannelImages(uid) {
  uid = String(uid);
  // ── [v8.98.6] ⑨ 🔴 «قنواتي» القديمة محفوظة بلا اسم وبلا صورة ──────────────
  // الدالة القديمة كانت تُصلح **الصور فقط**، وتتخطى أي قناة بلا صورة نهائياً،
  // وتستدعي newsletterMetadata بلا مهلة (تُعلّق بدورها).
  //
  // الآن تُصلح الاثنين معاً:
  //   • الاسم: يُستبدل الرقم باسم حقيقي من الذاكرة → صفحة الويب → واتساب
  //   • الصورة: تُنزَّل وتُحفظ محلياً (pictureFile) بدل رابط قد يموت
  // وبمهلة صارمة لكل قناة كي لا يتجمّد الطلب عند أول قناة بطيئة.
  const list = userChannels(uid).filter(
    (c) => !c.pictureFile || _isBadChannelName(c.name)
  );
  if (!list.length) return { fixed: 0, pending: 0, namesFixed: 0, imagesFixed: 0 };
  if (_imgFixRunning.has(uid)) return { fixed: 0, pending: list.length, busy: true };
  _imgFixRunning.add(uid);
  let imagesFixed = 0, namesFixed = 0;
  try {
    const sock = _sockForUser(uid);
    // حد أقصى 25 قناة في الطلب الواحد — الباقي يُصلح في الطلب التالي
    for (const c of list.slice(0, 25)) {
      const needName = _isBadChannelName(c.name);
      const needPic = !c.pictureFile;
      if (!needName && !needPic) continue;

      let meta = null, pic = null, betterName = null;

      // ① الذاكرة أولاً — فورية وبلا شبكة
      if (needName) {
        betterName = _chNameRecall(String(c.id))
          || (c.inviteCode ? _chNameRecall(`invite:${c.inviteCode}`) : null);
      }

      // ② واتساب (بمهلة) — للاسم والصورة معاً
      if ((!betterName || !pic) && sock && String(c.id).endsWith("@newsletter")) {
        meta = await _chMetaTimed(sock, "jid", c.id, { timeoutMs: 7000 });
        if (meta) {
          if (!pic) pic = meta.preview || null;
          if (needName && !_isBadChannelName(meta.name)) betterName = String(meta.name).trim();
        }
      }

      // ③ صفحة الويب — البديل الأخير للاسم والصورة
      const code = c.inviteCode || String(c.id).split("@")[0];
      if ((!betterName || !pic) && code) {
        try {
          const web = await _fetchChannelWebInfo(code);
          if (web) {
            if (!betterName && !_isBadChannelName(web.name)) betterName = String(web.name).trim();
            if (!pic && web.image) pic = String(web.image).trim();
          }
        } catch { }
      }

      if (!pic && c.picture && /^https?:\/\//i.test(String(c.picture))) pic = String(c.picture);

      if (!betterName && !pic) continue;

      // ④ اكتب النتيجة في التخزين دفعة واحدة
      const chats = loadChats();
      const row = chats.channels.find((x) => x.id === c.id && String(x.ownerUid) === uid);
      if (!row) continue;
      let touched = false;
      if (betterName && _isBadChannelName(row.name)) {
        row.name = betterName; touched = true; namesFixed++;
        _chNameRemember(String(row.id), betterName);
      }
      if (pic && !row.pictureFile) {
        try {
          const file = await _chCacheImage({ slug: String(c.id).split("@")[0], imageUrl: pic });
          if (file) { row.pictureFile = file; row.picture = `/api/fw/channel/image/${encodeURIComponent(file)}`; }
          else { row.picture = pic; }
          touched = true; imagesFixed++;
        } catch { }
      }
      if (touched) saveChats(chats);
    }
    if (namesFixed || imagesFixed) _cacheInvalidate();
  } finally { _imgFixRunning.delete(uid); }
  return {
    fixed: imagesFixed + namesFixed,
    imagesFixed, namesFixed,
    pending: Math.max(0, list.length - 25),
  };
}

/**
 * [FW-BACKUP v8.95.0] 📦 تصدير كل إعدادات التحويل إلى JSON نصي.
 * ما يُصدَّر: القنوات (بصورة/مشتركين/رابط دعوة) · المجموعات · القواعد.
 * لا يُصدَّر أي مفتاح أو توكن — بيانات إعدادات فقط.
 */
export function webExportForwardConfig(uid) {
  uid = String(uid);
  const channels = userChannels(uid).map((c) => ({
    kind: "channel",
    id: c.id || null,
    name: c.name || null,
    whatsappLink: c.inviteCode ? `https://whatsapp.com/channel/${c.inviteCode}` : (c.channelKey ? `https://whatsapp.com/channel/${c.channelKey}` : null),
    inviteCode: c.inviteCode || c.channelKey || null,
    slug: c.slug || null,
    picture: c.picture || null,
    pictureFile: c.pictureFile || null,
    subscribers: c.subscribers ?? null,
    description: c.description || null,
    phoneNumber: c.phoneNumber || null,
  }));
  const groups = userGroups(uid).map((g) => ({
    kind: "group",
    id: g.id || null,
    name: g.name || null,
    phoneNumber: g.phoneNumber || null,
    link: g.inviteLink || g.link || null,
    members: g.members ?? null,
  }));
  const rules = userRules(uid).map((r) => ({
    name: r.name || null,
    sources: Array.isArray(r.sources) ? r.sources : (r.source ? [r.source] : []),
    destinations: Array.isArray(r.destinations) ? r.destinations : (r.destination ? [r.destination] : []),
    sourceNumber: r.sourceNumber || null,
    blockLinks: !!r.blockLinks,
    blockImages: !!r.blockImages,
    blockVideos: !!r.blockVideos,
    blockAudios: !!r.blockAudios,
    noForward: !!r.noForward,
    enabled: r.enabled !== false,
  }));
  return {
    app: "alsmanu6",
    kind: "forward-config",
    version: "8.95.0",
    exportedAt: new Date().toISOString(),
    counts: { channels: channels.length, groups: groups.length, rules: rules.length },
    channels,
    groups,
    rules,
  };
}

/**
 * [FW-RESTORE v8.95.0] ♻️ استرجاع من JSON (تصديرنا أو قائمة مبسّطة).
 * يقبل: كائن التصدير الكامل · مصفوفة روابط · نص JSON.
 * merge=true (الافتراضي) ⇒ يُضيف الناقص فقط، ولا يحذف شيئاً.
 */
export async function webImportForwardConfig(uid, payload, options = {}) {
  uid = String(uid);
  let data = payload;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { throw new Error("النص ليس JSON صالحاً"); }
  }
  if (Array.isArray(data)) data = { channels: data };
  if (!data || typeof data !== "object") throw new Error("لا توجد بيانات للاسترجاع");

  const numbers = getConnectedForwardNumbers(uid);
  const phone = options.phoneNumber || data.phoneNumber || numbers[0] || null;
  const normPhone = phone ? _normalizePhone(phone) : null;

  // نطبّع العناصر: نقبل نصاً أو كائناً
  const rawChannels = (Array.isArray(data.channels) ? data.channels : [])
    .map((x) => (typeof x === "string" ? { kind: "channel", whatsappLink: x, input: x } : x))
    .filter(Boolean);
  const rawGroups = (Array.isArray(data.groups) ? data.groups : [])
    .map((x) => (typeof x === "string" ? { kind: "group", link: x } : x))
    .filter(Boolean);
  const rawRules = Array.isArray(data.rules) ? data.rules.filter(Boolean) : [];

  const report = { channels: 0, groups: 0, rules: 0, skipped: [], errors: [] };
  let sock = null;
  try { sock = normPhone ? _sockForNumber(normPhone) : _sockForUser(uid); } catch { }

  // ① القنوات — نحلّ كل مدخل إلى معرّف حقيقي
  for (const item of rawChannels.slice(0, FW_LIMITS.maxChannels || 200)) {
    try {
      let id = String(item.id || "").trim();
      let inviteCode = item.inviteCode || item.channelKey || null;
      let name = item.name || null;
      let picture = item.picture || null;
      let subscribers = item.subscribers ?? null;

      if (!inviteCode) {
        const link = String(item.whatsappLink || item.input || item.url || "");
        const m = link.match(/channel\/([A-Za-z0-9_\-]+)/);
        if (m) inviteCode = m[1];
      }

      // معرّف مفقود ⇒ نستنتجه
      if (!id.endsWith("@newsletter")) {
        if (inviteCode) {
          try {
            const p = await webPreviewChannel(uid, `https://whatsapp.com/channel/${inviteCode}`);
            id = p?.id || id;
            name = name || p?.name || null;
            picture = picture || p?.picture || null;
            subscribers = subscribers ?? p?.subscribers ?? null;
          } catch { }
        }
      }
      // بلا معرّف ولا كود ⇒ لا يمكن استرجاعه
      if (!id.endsWith("@newsletter")) {
        const key = inviteCode || item.slug || null;
        if (!key) { report.skipped.push({ kind: "channel", name: name || item.name || "؟", reason: "لا معرّف ولا رابط صالح" }); continue; }
        try {
          const page = await _chPage(key);
          if (page?.inviteCode) inviteCode = page.inviteCode;
          name = name || page?.name || null;
          picture = picture || page?.imageUrl || null;
          subscribers = subscribers ?? page?.followers ?? null;
          if (page?.inviteCode) {
            const p = await webPreviewChannel(uid, `https://whatsapp.com/channel/${page.inviteCode}`).catch(() => null);
            if (p?.id) id = p.id;
          }
        } catch { }
      }
      if (!id.endsWith("@newsletter")) {
        report.skipped.push({ kind: "channel", name: name || "؟", reason: "تعذّر تحويله إلى قناة واتساب" });
        continue;
      }

      const existed = userChannels(uid).some((c) => String(c.id) === id);
      addUserChannel(uid, {
        id, name: name || id.split("@")[0], phoneNumber: normPhone,
        picture: picture || null, subscribers, description: item.description || null,
        inviteCode, slug: item.slug || null,
      });
      // اشتراك حقيقي (بصمت — لا نُفشل الاسترجاع بسببه)
      if (!existed && sock) {
        try { await sock.newsletterFollow?.(id); } catch { }
        try { await sock.subscribeNewsletterUpdates?.(id); } catch { }
      }
      if (!existed) report.channels++;
    } catch (e) {
      report.errors.push({ kind: "channel", name: item?.name || "؟", reason: e?.message || String(e) });
    }
  }

  // ② المجموعات — حقل واحد فقط: هل هي معرفة؟ نضيف الصف
  if (rawGroups.length) {
    const chats = loadChats();
    for (const g of rawGroups.slice(0, FW_LIMITS.maxGroups || 500)) {
      try {
        let id = String(g.id || "").trim();
        if (!id.endsWith("@g.us")) {
          const m = String(g.link || g.inviteLink || g.input || id).match(/([A-Za-z0-9]{10,})/);
          id = m ? m[1] + "@g.us" : "";
        }
        if (!id || !id.endsWith("@g.us")) { report.skipped.push({ kind: "group", name: g.name || "؟", reason: "لا معرّف مجموعة صالح" }); continue; }
        const dup = chats.groups.find((x) => String(x.ownerUid) === uid && String(x.id) === id);
        if (dup) { if (!dup.name && g.name) dup.name = g.name; continue; }
        chats.groups.push({
          id, name: g.name || id.split("@")[0], ownerUid: uid,
          phoneNumber: g.phoneNumber ? _normalizePhone(g.phoneNumber) : normPhone || null,
          members: g.members ?? null,
        });
        report.groups++;
      } catch (e) { report.errors.push({ kind: "group", name: g?.name || "؟", reason: e?.message || String(e) }); }
    }
    if (report.groups) { saveChats(chats); _cacheInvalidate(); }
  }

  // ③ القواعد — عبر نفس دالة الإنشاء (تتحقق من الحلقات والحدود)
  for (const r of rawRules) {
    try {
      if (!Array.isArray(r.sources) || !r.sources.length) { report.skipped.push({ kind: "rule", name: r.name || "؟", reason: "قاعدة بلا مصادر" }); continue; }
      const before = userRules(uid).length;
      webCreateRule(uid, {
        name: r.name || null,
        sources: r.sources,
        destinations: r.destinations || [],
        sourceNumber: r.sourceNumber || normPhone || null,
        blockLinks: r.blockLinks, blockImages: r.blockImages, blockVideos: r.blockVideos,
        blockAudios: r.blockAudios, noForward: r.noForward, enabled: r.enabled !== false,
      });
      if (userRules(uid).length > before) report.rules++;
    } catch (e) { report.errors.push({ kind: "rule", name: r?.name || "؟", reason: e?.message || String(e) }); }
  }

  return { ok: true, ...report };
}

export function webDeleteChannel(uid, chId) {
  return { removed: removeUserChannel(String(uid), chId) };
}

export async function webRefreshGroups(uid, number) {
  uid = String(uid);
  const numbers = getConnectedForwardNumbers(uid);
  const selected = number || numbers[0];
  if (!selected || !numbers.some((n) => _samePhone(n, selected))) {
    throw new Error("رقم واتساب غير تابع لك أو غير متصل");
  }
  const entry = _ownedEntryForPhone(uid, selected);
  const sock = entry?.sock;
  if (!_socketIsUsable(sock)) throw new Error(`الرقم +${_normalizePhone(selected)} معروف لحسابك لكنه غير متصل حالياً`);
  const groups = await fetchGroups(sock, uid, true);
  setUserGroups(uid, groups, selected);
  return { groups: userGroups(uid, selected) };
}

const WEB_GROUP_SEND_COOLDOWN_MS = 60_000;
const _webGroupSendAt = new Map();

/**
 * يختار سوكت المجموعة نفسها، لا «آخر سوكت» للمستخدم.
 * أولوية الاختيار: سوكت المحادثة الحيّ إن كان يطابق الرقم، ثم الرقم
 * المحفوظ مع المجموعة، ثم أول سوكت للمستخدم فقط عندما لا توجد معلومة رقم.
 */
export async function webResolveGroupSocket(uid, groupId, phoneNumber = null, opts = {}) {
  uid = String(uid);
  groupId = String(groupId || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");

  const groups = userGroups(uid);
  const group = groups.find((item) => String(item.id) === groupId);
  if (!group) throw new Error("هذه المجموعة غير موجودة ضمن مجموعاتك المحفوظة");

  const requested = _normalizePhone(phoneNumber);
  const saved = _normalizePhone(group.phoneNumber);
  const wanted = requested || saved;
  const preferred = opts.preferredSock;
  // سجل المحادثة يثبت أن هذا السوكت استقبل المجموعة من هذا المستخدم؛
  // اسمح به حتى لو تأخر تسجيل الرقم في forward بعد إعادة الاتصال.
  if (_socketIsUsable(preferred) && (!wanted || _socketPhone(preferred) === wanted)) {
    return { sock: preferred, group, phoneNumber: _socketPhone(preferred) || wanted || saved || null };
  }

  const connected = getConnectedForwardNumbers(uid);
  if (!connected.length) throw new Error("لا يوجد رقم واتساب متصل بحسابك — اربط الرقم أولاً");
  if (wanted && !connected.some((number) => _normalizePhone(number) === wanted)) {
    throw new Error(`الرقم +${wanted} غير مرتبط بحسابك أو غير متصل`);
  }

  if (wanted) {
    const entry = _ownedEntryForPhone(uid, wanted);
    if (!_socketIsUsable(entry?.sock)) {
      throw new Error(`المجموعة مرتبطة بالرقم +${wanted} لكنه غير متصل حالياً`);
    }
    return { sock: entry.sock, group, phoneNumber: _normalizePhone(entry.key) };
  }

  // مجموعة قديمة بلا phoneNumber: نفحص عضوية المجموعة على كل رقم حي بدلاً
  // من إرسالها من «أول رقم» عشوائياً. preferredSock هو الأسرع عندما جاءت
  // الرسائل من نفس المجموعة، وإلا نستخدم groupMetadata كاختبار حقيقي.
  const candidates = [..._socksByNumber.entries()]
    .filter(([, entry]) => String(entry?.ownerUid) === uid && _socketIsUsable(entry?.sock));
  for (const [key, entry] of candidates) {
    const candidate = entry.sock;
    if (typeof candidate.groupMetadata !== "function") continue;
    try {
      const metadata = await candidate.groupMetadata(groupId);
      if (metadata?.id === groupId || Array.isArray(metadata?.participants)) {
        return { sock: candidate, group, phoneNumber: _normalizePhone(key) || _socketPhone(candidate) || null };
      }
    } catch { }
  }
  if (candidates.length === 1) {
    const [key, entry] = candidates[0];
    return { sock: entry.sock, group, phoneNumber: _normalizePhone(key) || _socketPhone(entry.sock) || null };
  }
  throw new Error("لم نتمكن من تحديد الرقم المرتبط بهذه المجموعة — حدّث قائمة المجموعات من واتساب ثم حاول مجدداً");
}

// A Web App request can send exactly one user-authored message to one of the
// user's own cached groups. Repeated/broadcast sends are intentionally absent.
export async function webSendGroupMessage(uid, groupId, text, phoneNumber, opts = {}) {
  // [GROUP-CHAT v8.54.0] الاختيار صار من اتصال المجموعة المحفوظ، لا من
  // مقارنة رقم فارغ تعطي رسالة ملكية مضللة.
  uid = String(uid);
  groupId = String(groupId || "").trim();
  text = String(text || "").trim();
  if (!groupId.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
  if (!text || text.length > 3500) throw new Error("اكتب رسالة من 1 إلى 3500 حرف");

  const selected = await webResolveGroupSocket(uid, groupId, phoneNumber, opts);
  const { sock, group, phoneNumber: actualPhone } = selected;
  const key = `${uid}:${_normalizePhone(actualPhone || "")}:${groupId}`;
  const now = Date.now();
  const lastSent = _webGroupSendAt.get(key) || 0;
  const _cooldown = opts.chat ? 800 : WEB_GROUP_SEND_COOLDOWN_MS;
  if (now - lastSent < _cooldown) {
    throw new Error(opts.chat ? "تمهّل لحظة قبل الرسالة التالية" : "أرسل رسالة واحدة فقط لكل مجموعة كل دقيقة");
  }

  _webGroupSendAt.set(key, now);
  if (_webGroupSendAt.size > 5000) {
    for (const [entryKey, sentAt] of _webGroupSendAt) {
      if (now - sentAt >= WEB_GROUP_SEND_COOLDOWN_MS) _webGroupSendAt.delete(entryKey);
    }
  }

  try {
    const sent = await sock.sendMessage(groupId, { text }, opts.quoted ? { quoted: opts.quoted } : undefined);
    return { sent: true, groupId, groupName: group.name || groupId, phoneNumber: actualPhone, key: sent?.key || null, sock };
  } catch (error) {
    // لا نحجز المستخدم خارج الدردشة بعد فشل عابر في الشبكة.
    if (_webGroupSendAt.get(key) === now) _webGroupSendAt.delete(key);
    const message = String(error?.message || error || "فشل إرسال الرسالة").slice(0, 220);
    if (/not connected|closed|logged out|connection|socket/i.test(message)) {
      throw new Error(`اتصال الرقم +${actualPhone || "المحدد"} انقطع أثناء الإرسال — أعد الاتصال ثم حاول مجدداً`);
    }
    throw new Error(`واتساب رفض إرسال الرسالة: ${message}`);
  }
}

// [FW-LIMITS v8.84.0] 🛡️ سقوف تمنع تدهور الأداء: بلاها يستطيع المستخدم إنشاء
// آلاف القواعد/المصادر ⇒ كل رسالة تمر على حلقة ضخمة ويتباطأ البوت للجميع.
// [v8.85.0] السقوف من وحدة forward-targets — عدد حرّ عملياً (200 مصدر · 50 وجهة)
export const FW_LIMITS = { maxRules: TARGET_LIMITS.maxRules, maxSources: TARGET_LIMITS.maxSources, maxDestinations: TARGET_LIMITS.maxDestinations };

export function webCreateRule(uid, payload) {
  uid = String(uid);
  const { sources, destination, sourceNumber, name } = payload || {};
  // [NO-OWNERSHIP v8.85.0] 🎯 بلا شرط ملكية: المستخدم يختار ما يريد.
  // الشرط الوحيد: معرّف صالح الشكل + ألا تحوّل القاعدة إلى نفسها.
  const _srcList = normalizeTargetList(sources);
  const _dstList = buildDestinations({ destinations: payload.destinations, destination });
  if (!_srcList.length) throw new Error("اختر مصدراً واحداً على الأقل");
  if (!_dstList.length) throw new Error("اختر وجهة واحدة على الأقل");
  const _limitErr = checkTargetLimits(_srcList, _dstList);
  if (_limitErr) throw new Error(_limitErr);
  const _loops = findSelfLoop(_srcList, _dstList);
  if (_loops.length) throw new Error("المصدر نفسه لا يصلح وجهة — أزل التعارض: " + _loops[0].split("@")[0]);
  if (userRules(uid).length >= FW_LIMITS.maxRules) throw new Error(`بلغت الحد ${FW_LIMITS.maxRules} قاعدة — احذف قاعدة قديمة أولاً`);
  const numbers = getConnectedForwardNumbers(uid);
  // رقم الناقل اختياري: لا نشترط أن يكون مملوكاً — يكفي أن يكون متصلاً إن حُدِّد
  const _srcNum = normalizePhone(sourceNumber);   // [FIX-PHONE v8.88.0] نص دائماً
  if (_srcNum && numbers.length && !numbers.some((n) => _samePhone(n, _srcNum))) {
    throw new Error("رقم الناقل غير متصل بهذا البوت");
  }
  const _nmCache = new Map();
  for (const x of [...userGroups(uid), ...userChannels(uid)]) _nmCache.set(x.id, x.name);
  // اسم مقروء للمعرّف: من الذاكرة، وإلا الجزء قبل @
  const nm = (id) => _nmCache.get(id) || String(id || "").split("@")[0] || String(id || "");

  const rule = {
    id: randomUUID(),
    name: (name && String(name).trim()) || (nm(_srcList[0]) + (_srcList.length > 1 ? ` +${_srcList.length - 1}` : "") + " → " + nm(_dstList[0]) + (_dstList.length > 1 ? ` +${_dstList.length - 1}` : "")),
    ownerUid: uid,
    sources: _srcList,
    destinations: _dstList,
    destination: _dstList[0],   // توافق خلفي مع الحقل القديم
    sourceNumber: _srcNum || normalizePhone(numbers[0]) || null,
    blockLinks: !!payload.blockLinks,
    blockImages: !!payload.blockImages,
    blockVideos: !!payload.blockVideos,
    blockAudios: !!payload.blockAudios,
    noForward: !!payload.noForward,
    enabled: payload.enabled !== false,
    createdAt: new Date().toISOString(),
  };
  const rules = loadRules();
  rules.push(rule);
  saveRules(rules);
  // اشتراك تلقائي في القنوات المصدر
  const sock = _sockForUser(uid);
  if (sock?.subscribeNewsletterUpdates) {
    for (const s of sources) {
      if (s.endsWith("@newsletter")) sock.subscribeNewsletterUpdates(s).catch(() => {});
    }
  }
  return rule;
}

export function webUpdateRule(uid, ruleId, patch) {
  uid = String(uid);
  const rules = loadRules();
  const rule = rules.find((r) => r.id === ruleId && String(r.ownerUid) === uid);
  if (!rule) throw new Error("القاعدة غير موجودة");
  const allowed = ["name", "sources", "destinations", "destination", "sourceNumber", "blockLinks", "blockImages", "blockVideos", "blockAudios", "noForward", "enabled"];
  // [MULTI-DEST v8.85.0] الوجهات تُبنى من destinations (جديد) أو destination (قديم)
  if (patch.destinations !== undefined || patch.destination !== undefined) {
    const merged = buildDestinations({
      destinations: patch.destinations !== undefined ? patch.destinations : rule.destinations,
      destination: patch.destination !== undefined ? patch.destination : undefined,
    });
    rule.destinations = merged;
    rule.destination = merged[0] || "";
  }
  if (patch.sources !== undefined) rule.sources = normalizeTargetList(patch.sources);
  for (const k of ["name", "sourceNumber", "blockLinks", "blockImages", "blockVideos", "blockAudios", "noForward", "enabled"]) {
    if (patch[k] !== undefined) rule[k] = patch[k];
  }
  // [FIX-PHONE v8.88.0] رقم الناقل نص دائماً — كائن {number,id} يمنع التنفيذ
  if (rule.sourceNumber != null) rule.sourceNumber = normalizePhone(rule.sourceNumber);

  // [NO-OWNERSHIP v8.85.0] 🎯 لا شرط ملكية — نفس قواعد الإنشاء تماماً.
  const _srcList = sourcesOf(rule);
  const _dstList = destinationsOf(rule);
  if (!_srcList.length) throw new Error("القاعدة تحتاج مصدراً واحداً على الأقل");
  if (!_dstList.length) throw new Error("القاعدة تحتاج وجهة واحدة على الأقل");
  const _limitErr = checkTargetLimits(_srcList, _dstList);
  if (_limitErr) throw new Error(_limitErr);
  const _loops = findSelfLoop(_srcList, _dstList);
  if (_loops.length) throw new Error("المصدر نفسه لا يصلح وجهة — أزل التعارض: " + _loops[0].split("@")[0]);
  if (rule.sourceNumber) {
    const numbers = getConnectedForwardNumbers(uid);
    if (numbers.length && !numbers.some((n) => _samePhone(n, rule.sourceNumber))) {
      throw new Error("رقم الناقل غير متصل بهذا البوت");
    }
  }

  saveRules(rules);
  const sock = _sockForUser(uid);
  if (sock?.subscribeNewsletterUpdates) {
    for (const s of [..._srcList, ..._dstList]) {
      if (String(s).endsWith("@newsletter")) sock.subscribeNewsletterUpdates(s).catch(() => {});
    }
  }
  return rule;
}

// ═══════════════════════════════════════════════════════════════════
// [FIX-BACKUP v8.92.2] 🐞 النسخ الاحتياطي **لم يكن يحفظ قواعد التحويل ولا يعيدها**.
// السبب: `createBackupService` في dist/index.mjs لم يُمرّر `getForwarding`
// ولا `importForwarding` ⇒ سقطت على القيم الافتراضية في backup-service.mjs
// (`() => null` و`() => ({rules:0})`) ⇒ قسم «تخويلات/التحويلات» يُحذف كله
// عند الاستعادة بصمت، ويبدو كأن البوت فقد إعداداته عند التوقف.
// هذه الدوال الثلاث هي الوصلة المفقودة.
// ═══════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════
// [KEEP-CHANNELS v8.92.3] 🐞 «قسم القنوات يضيع بعد إعادة التشغيل».
// سببان حقيقيان اكتُشفا:
//   ① data/forward-chats.json كان **متتبَّعاً في git** ⇒ أي تحديث/سحب من
//     المستودع يستعيد نسخة قديمة (97 مجموعة · 0 قناة) فيمحو قنواتك.
//   ② الكتابة غير الذرّية (سابقاً) + لا نسخة احتياطية ⇒ ملف تالف = قائمة فارغة.
// العلاج: الحفظ صار يترك نسخة .bak، والقراءة تستعيد منها عند التلف،
// وأُخرجت الملفات من git (.gitignore) فلا يمسّها أي تحديث بعد اليوم.
// ═══════════════════════════════════════════════════════════════════
function _chatsBackupFile() { return `${CHATS_FILE}.bak`; }
function _readChatsFile(file) {
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    if (c && typeof c === "object") {
      if (!Array.isArray(c.groups)) c.groups = [];
      if (!Array.isArray(c.channels)) c.channels = [];
      return c;
    }
  } catch { }
  return null;
}

/** كل ما يخصّ تحويلات مستخدم — للنسخ الاحتياطي (بلا أي توكن أو سر). */
export function exportForwarding(uid) {
  uid = String(uid || "").trim();
  if (!uid) return null;
  try {
    const rules = loadRules().filter((r) => String(r.ownerUid) === uid);
    const chats = loadChats();
    const groups = chats.groups.filter((g) => String(g.ownerUid) === uid);
    const channels = chats.channels.filter((c) => String(c.ownerUid) === uid);
    if (!rules.length && !groups.length && !channels.length) return null;
    return { rules, groups, channels };
  } catch { return null; }
}

/**
 * استعادة تحويلات مستخدم من نسخة احتياطية.
 * `replace` ⇒ يمسح تحويلات المستخدم أولاً؛ وإلا يدمج.
 * لا يُحيي قاعدة موجودة بنفس المعرّف (النسخة القديمة لا تُلغي الأحدث).
 */
export function importForwarding(uid, data, { replace = false } = {}) {
  uid = String(uid || "").trim();
  const out = { rules: 0, groups: 0, channels: 0 };
  if (!uid || !data || typeof data !== "object") return out;

  const inRules = Array.isArray(data.rules) ? data.rules : [];
  const inGroups = Array.isArray(data.groups) ? data.groups : [];
  const inChannels = Array.isArray(data.channels) ? data.channels : [];

  // ── القواعد ──
  let rules = loadRules();
  if (replace) rules = rules.filter((r) => String(r.ownerUid) !== uid);
  const haveRule = new Set(rules.map((r) => r.id));
  for (const r of inRules) {
    if (!r || typeof r !== "object") continue;
    // معرّف جديد لكل قاعدة مستعادة بلا معرّف — يمنع تصادم الضيوف
    const id = String(r.id || randomUUID());
    if (haveRule.has(id)) continue;
    const dests = destinationsOf(r).filter(Boolean);
    if (!dests.length) continue;
    rules.push({
      ...r,
      id,
      ownerUid: uid,                      // ملكية النسخة تُعاد لصاحبها
      sources: sourcesOf(r),
      destinations: dests,
      destination: dests[0],
      sourceNumber: normalizePhone(r.sourceNumber),
      enabled: r.enabled !== false,
    });
    haveRule.add(id);
    out.rules++;
  }
  if (out.rules || replace) saveRules(rules);

  // ── المجموعات والقنوات المعروفة (لاختيارها في الواجهة) ──
  if (inGroups.length || inChannels.length || replace) {
    const chats = loadChats();
    if (replace) {
      chats.groups = chats.groups.filter((g) => String(g.ownerUid) !== uid);
      chats.channels = chats.channels.filter((c) => String(c.ownerUid) !== uid);
    }
    const haveGroup = new Set(chats.groups.map((g) => `${g.ownerUid}|${g.id}`));
    for (const g of inGroups) {
      if (!g || !g.id) continue;
      const key = `${uid}|${g.id}`;
      if (haveGroup.has(key)) continue;
      chats.groups.push({
        id: String(g.id),
        name: String(g.name || g.subject || g.id),
        members: Number(g.members) || 0,
        ownerUid: uid,
        phoneNumber: normalizePhone(g.phoneNumber),
      });
      haveGroup.add(key);
      out.groups++;
    }
    const haveChan = new Set(chats.channels.map((c) => `${c.ownerUid}|${c.id}`));
    for (const c of inChannels) {
      if (!c || !c.id) continue;
      const key = `${uid}|${c.id}`;
      if (haveChan.has(key)) continue;
      chats.channels.push({ id: String(c.id), name: String(c.name || c.id), ownerUid: uid });
      haveChan.add(key);
      out.channels++;
    }
    saveChats(chats);
  }
  return out;
}

export function webDeleteRule(uid, ruleId) {
  uid = String(uid);
  let rules = loadRules();
  const rule = rules.find((r) => r.id === ruleId && String(r.ownerUid) === uid);
  if (!rule) throw new Error("القاعدة غير موجودة");
  rules = rules.filter((r) => r.id !== ruleId);
  _deletedRuleIds.add(ruleId);   // [SAFE-WRITE] دمج الحفظ لا يُحييها
  try { forwardStatsForget(ruleId); } catch { }
  saveRules(rules);
  return { removed: true };
}

// صورة مجموعة/قناة محفوظة (للويب آب)
export async function webChatPicture(uid, jid) {
  const sock = _sockForUser(String(uid));
  if (!sock?.profilePictureUrl) return null;
  try { return await sock.profilePictureUrl(jid, "preview"); } catch { return null; }
}

/** [GROUP-PROFILE v8.59.0] صورة المجموعة كـ Buffer عبر سوكت يملكها المستخدم.
 *  الرأس كان يعرض جمجمة فقط لأن كل مسارات الصور كانت للرسائل الفردية. */
export async function webGroupPicture(uid, jid, phoneNumber = null) {
  const target = String(jid || "").trim();
  if (!target.endsWith("@g.us")) return null;
  const wanted = _normalizePhone(phoneNumber);
  let sock = wanted ? sockForNumber(uid, wanted) : null;
  if (!sock) {
    for (const entry of _socksByNumber.values()) {
      if (String(entry?.ownerUid) !== String(uid)) continue;
      if (_socketIsUsable(entry?.sock)) { sock = entry.sock; break; }
    }
  }
  if (!sock?.profilePictureUrl) return null;
  let url = null;
  try { url = await sock.profilePictureUrl(target, "image"); } catch { url = null; }
  if (!url) { try { url = await sock.profilePictureUrl(target, "preview"); } catch { url = null; } }
  if (!url) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > 4 * 1024 * 1024) return null;
    return { buffer, mimetype: response.headers.get("content-type") || "image/jpeg" };
  } catch { return null; }
}
