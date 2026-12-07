// services/forward-targets.mjs — [MULTI-DEST v8.85.0]
//
// 🎯 الهدف: عدد حرّ من المصادر والوجهات، **بلا شرط الملكية**.
//
// لماذا فصلناه في وحدة مستقلة؟
//   منطق القواعد كان يقرّر: «هل هذا المصدر ملكك؟» — وهو قيد لم يُطلب.
//   القاعدة الحقيقية: هل يستطيع البوت **الوصول** للعنصر؟ هذا ما يهم.
//
// القيود التي نُبقيها (ضرورة تقنية لا سياسة):
//   · معرّف صالح الشكل (jid)
//   · لا تتحول قاعدة إلى نفسها (حلقة لا نهائية)
//   · أرقام شخصية بلا حصر بعدد

/** سقف أعلى واسع — يمنع الانفجار فقط، لا يقيّد الاستخدام العادي. */
export const TARGET_LIMITS = {
  maxSources: 200,        // عدد المصادر في القاعدة الواحدة
  maxDestinations: 50,    // عدد الوجهات في القاعدة الواحدة
  maxRules: 50,           // عدد القواعد لكل مستخدم
};

/**
 * يوحّد المعرّفات: يقبل
 *   · jid كامل:  120363xxx@g.us / 123@newsletter / 9665xxx@s.whatsapp.net
 *   · رقم خام:   9665xxxxxxx  ⇒ 9665xxx@s.whatsapp.net
 *   · رابط قناة: https://whatsapp.com/channel/AbCdEf  (يُترك للخادم)
 *   · رابط مجموعة:https://chat.whatsapp.com/XXXX      (يُترك للخادم)
 * ويرفض الفارغ وغير الصالح الشكل.
 *
 * @returns {string|null}
 */
export function normalizeTarget(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  // روابط تُحلّ لاحقاً على السوكت — نُبقيها كما هي
  if (/whatsapp\.com\/channel\/|chat\.whatsapp\.com\//i.test(s)) return s;

  // jid كامل
  if (s.includes('@')) {
    if (!/^[A-Za-z0-9._:\-]+@(g\.us|s\.whatsapp\.net|newsletter|lid)$/i.test(s)) return null;
    return s;
  }

  // رقم خام ⇒ رقم شخص
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 7 && digits.length <= 15) return `${digits}@s.whatsapp.net`;
  return null;
}

/**
 * يُنظّف قائمة معرّفات: يوحّد، يحذف الفارغ والمكرر، ويرتّب.
 */
export function normalizeTargetList(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const id = normalizeTarget(raw);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * الوجهات الفعلية لقاعدة — تدعم القديم (destination) والجديد (destinations).
 * لا تُسقط قاعدة قديمة أبداً.
 *
 * @param {object} rule
 * @returns {string[]}
 */
export function destinationsOf(rule) {
  const list = Array.isArray(rule?.destinations) ? rule.destinations.filter(Boolean) : [];
  if (list.length) return [...new Set(list)];
  return rule?.destination ? [rule.destination] : [];
}

/**
 * المصادر الفعلية — مع حماية من غياب الحقل.
 */
export function sourcesOf(rule) {
  return Array.isArray(rule?.sources) ? rule.sources.filter(Boolean) : [];
}

/**
 * هل القاعدة تحول إلى نفسها؟ (حلقة تُغرق البوت)
 * المقارنة تشمل: مصدر = وجهة، أو مصدر داخل الوجهات.
 */
export function findSelfLoop(sources, destinations) {
  const dst = new Set(destinations);
  return sources.filter((s) => dst.has(s));
}

/**
 * فحص شكل الحجم فقط — لا ملكية، لا عضوية.
 * @returns {string|null} رسالة خطأ أو null
 */
export function checkTargetLimits(sources, destinations) {
  if (sources.length > TARGET_LIMITS.maxSources) {
    return `الحد ${TARGET_LIMITS.maxSources} مصدراً في القاعدة الواحدة — اخترت ${sources.length}`;
  }
  if (destinations.length > TARGET_LIMITS.maxDestinations) {
    return `الحد ${TARGET_LIMITS.maxDestinations} وجهة في القاعدة الواحدة — اخترت ${destinations.length}`;
  }
  return null;
}

/**
 * يبني مصفوفة الوجهات من أي شكل وارد من الواجهة.
 * يقبل: destinations (مصفوفة) أو destination (واحد) أو نصاً مفصولاً بفواصل.
 */
export function buildDestinations(input) {
  const raw = [];
  if (Array.isArray(input?.destinations)) raw.push(...input.destinations);
  if (Array.isArray(input?.destination)) raw.push(...input.destination);
  else if (typeof input?.destination === 'string' && input.destination.trim()) {
    raw.push(...input.destination.split(/[\n,،]+/));
  }
  return normalizeTargetList(raw);
}

/** وصف موجز للتشخيص. */
export function describeTargets(rule) {
  return {
    sources: sourcesOf(rule).length,
    destinations: destinationsOf(rule).length,
    destinationList: destinationsOf(rule),
  };
}

/**
 * [FIX-PHONE v8.88.0] رقم الناقل: الواجهة ترسل كائناً `{number,id}` أحياناً.
 * تخزين الكائن يجعل شرط `rule.sourceNumber !== receivingNumber` يفشل دائماً
 * ⇒ القاعدة تُحفظ ولا تُنفَّذ أبداً. نُطبّعه إلى نص دائماً.
 */
export function normalizePhone(value) {
  if (value == null) return null;
  if (typeof value === "object") {
    const n = value.number ?? value.phone ?? value.id ?? value.value;
    if (n == null) return null;
    return normalizePhone(n);
  }
  const s = String(value).replace(/[^0-9]/g, "");
  if (!s) return null;
  return s.length > 15 ? s.slice(0, 15) : s;
}
