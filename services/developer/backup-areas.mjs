// services/developer/backup-areas.mjs — [v8.87.0]
// ═══════════════════════════════════════════════════════════════════
// توسيع تغطية النسخة الاحتياطية: من 8 أقسام إلى 15.
//
// لماذا؟ النسخة القديمة كانت تجمع: الردود · الرسائل · AI · رسائلي ·
// حماية المجموعات · التحويل · الانضمام · الأشخاص.
// وتترك خارجها بيانات يستعيدها المطوّر فعلاً لو انتقل سيرفر:
//   • الرسائل المجدولة   (scheduled.json)   — تُفقد كلها
//   • الأسعار            (prices.json)      — تُفقد كلها
//   • قوائم جهات الاتصال (customContactLists)
//   • المنشورات التلقائية في المجموعات (autopost)
//   • أدوات الصور وإعدادات البحث العام
//   • كلمات الحماية من الشتائم وقوائم المجموعات المحمية
//
// القاعدة الحاكمة: **لا أسرار ولا أرقام ولا قوائم أعضاء**. كل ما هنا
// إعدادات قابلة للنقل؛ وما ليس كذلك يُحذف عبر scrub() في settings-backup.
// ═══════════════════════════════════════════════════════════════════

/** الأقسام الجديدة وأسماؤها العربية */
export const EXTRA_AREAS = Object.freeze({
  scheduled: "الرسائل المجدولة",
  prices: "الأسعار وقوائم الأسعار",
  contacts: "قوائم جهات الاتصال المخصّصة",
  autopost: "المنشورات التلقائية في المجموعات",
  imageTools: "أدوات الصور والفلاتر",
  search: "البحث العام وإعداداته",
  profanity: "كلمات الحماية والفلترة",
  guardLists: "قوائم المجموعات المحمية والمحظورة",
});

/** كل الأقسام المدعومة = القديمة + الجديدة */
export const FULL_AREAS = Object.freeze({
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

export const FULL_AREA_KEYS = Object.freeze(Object.keys(FULL_AREAS));

/** حقول المستخدم التي تنتمي لكل قسم جديد */
export const EXTRA_USER_FIELDS = Object.freeze({
  scheduled: ["scheduledMessages", "msgSchedule"],
  prices: ["dynamicPrices", "priceList", "customPrices"],
  contacts: ["customContactLists", "contactGroups", "contactLabels"],
  autopost: ["autopost", "autoPost", "groupAutopost"],
  imageTools: ["imageTools", "imageFilter", "imageSettings", "watermark"],
  search: ["generalSearch", "searchSettings", "searchSources"],
  profanity: ["profanitySettings", "wordGuard", "wordPresets", "profanityList"],
  guardLists: ["guardLists", "protectedGroups", "blockedGroups", "groupGuardLists"],
});

/**
 * كشف ما هو متاح فعلاً من قسم معيّن — حتى لا نُظهر للمستخدم قسماً
 * فارغاً فيظن أن النسخة ناقصة.
 */
export function areaCounts(user = {}) {
  const count = (v) => {
    if (v == null) return 0;
    if (Array.isArray(v)) return v.length;
    if (typeof v === "object") return Object.keys(v).length;
    return 1;
  };
  const out = {};
  for (const [area, fields] of Object.entries(EXTRA_USER_FIELDS)) {
    let total = 0;
    for (const f of fields) total += count(user[f]);
    if (total) out[area] = total;
  }
  return out;
}

/**
 * يستخرج قسم "المنشورات التلقائية" بشكل آمن: النصوص والأوقات نعم،
 * معرّفات المجموعات تُستبدل بمراجع (لا تُنقل مجموعات طرف آخر).
 */
export function portableAutopost(value) {
  if (!value || typeof value !== "object") return null;
  const out = [];
  const list = Array.isArray(value) ? value : Object.values(value);
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = {};
    if (item.text != null) row.text = String(item.text).slice(0, 4000);
    if (item.everyMinutes != null) row.everyMinutes = Number(item.everyMinutes) || 0;
    if (item.time != null) row.time = String(item.time).slice(0, 20);
    if (item.enabled != null) row.enabled = !!item.enabled;
    if (item.name != null) row.name = String(item.name).slice(0, 120);
    if (Object.keys(row).length) out.push(row);
  }
  return out.length ? out : null;
}

/**
 * الأسعار: أرقام ونصوص فقط. لا معرّفات عملاء.
 */
export function portablePrices(value) {
  if (!value || typeof value !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") {
      out[String(k).slice(0, 80)] = typeof v === "string" ? v.slice(0, 300) : v;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * الرسائل المجدولة: المحتوى والوقت نعم؛ **الرقم/المستلم لا**.
 * عند الاستعادة على سيرفر آخر يُطلب من المستخدم اختيار المستلم.
 */
export function portableScheduled(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = {};
    if (item.text != null) row.text = String(item.text).slice(0, 4000);
    if (item.at != null) row.at = String(item.at).slice(0, 40);
    if (item.sendAt != null) row.sendAt = String(item.sendAt).slice(0, 40);
    if (item.kind != null) row.kind = String(item.kind).slice(0, 40);
    if (item.repeat != null) row.repeat = String(item.repeat).slice(0, 40);
    if (item.label != null) row.label = String(item.label).slice(0, 160);
    if (Object.keys(row).length) out.push(row);
  }
  return out.length ? out : null;
}

/** قوائم جهات الاتصال: التسميات فقط، الأرقام تُحذف */
export function portableContactLists(value) {
  if (!value || typeof value !== "object") return null;
  const out = {};
  const entries = Array.isArray(value) ? value : Object.entries(value);
  for (const [k, v] of entries) {
    if (Array.isArray(v)) {
      const labels = v
        .map((x) => (typeof x === "string" ? x : x?.label || x?.name))
        .filter(Boolean)
        .map((s) => String(s).slice(0, 120));
      if (labels.length) out[String(k).slice(0, 80)] = labels;
    } else if (typeof v === "string") {
      out[String(k).slice(0, 80)] = v.slice(0, 200);
    }
  }
  return Object.keys(out).length ? out : null;
}

/** المجمِّع: يبني صفّ الأقسام الجديدة لمستخدم واحد */
export function buildExtraRow(user = {}) {
  const row = {};
  const autopost = portableAutopost(user.autopost || user.autoPost || user.groupAutopost);
  if (autopost) row.autopost = autopost;
  const prices = portablePrices(user.dynamicPrices || user.priceList || user.customPrices);
  if (prices) row.prices = prices;
  const scheduled = portableScheduled(user.scheduledMessages || user.msgSchedule);
  if (scheduled) row.scheduled = scheduled;
  const contacts = portableContactLists(user.customContactLists || user.contactGroups);
  if (contacts) row.contacts = contacts;
  for (const area of ["imageTools", "search", "profanity", "guardLists"]) {
    const fields = EXTRA_USER_FIELDS[area];
    const picked = {};
    for (const f of fields) {
      if (user[f] != null) picked[f] = user[f];
    }
    if (Object.keys(picked).length) row[area] = picked;
  }
  return row;
}

/** عدد العناصر في صفّ الأقسام الجديدة — للعرض في الواجهة */
export function countExtraRow(row = {}) {
  let n = 0;
  for (const v of Object.values(row)) {
    if (Array.isArray(v)) n += v.length;
    else if (v && typeof v === "object") n += Object.keys(v).length;
    else if (v != null) n++;
  }
  return n;
}
