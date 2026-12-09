// dist/lib/number-intel.mjs — [NUMBER-INFO v8.67.0]
// ═══════════════════════════════════════════════════════════════════════════════
// «معلومات الرقم» في قسم رسائلي: يعطي اسماً ومعلومات عن أي رقم.
//   • تطبيع صارم لصيغ الأرقام الدولية (00 / + / بلا رمز دولة / مسافات وشرطات عربية).
//   • استنتاج الدولة والشبكة ونوع الخط محلياً (بلا شبكة) — يعمل دائماً.
//   • مسوّق الأسماء: ترتيب مصادر + مصادر محلية + تروكولر الاختياري.
//   • يشطب الأرقام الرسمية القصيرة والمشبوهة، ولا يرمي أبداً.
// كل الدوال نقية عدا fetch، فتُختبر بسهولة بمزيّف.
// ═══════════════════════════════════════════════════════════════════════════════

// ── تطبيع ────────────────────────────────────────────────────────────────────
// أرقام عربية-هندية + فارسية + علامات اتجاه + مسافات غير مرئية
const DIGIT_MAP = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9" };

export function normalizeDigits(input) {
  return String(input ?? "").replace(/[٠-٩۰-۹]/g, (d) => DIGIT_MAP[d] || d);
}

/** يُرجع { ok, e164, digits, reason } — e164 بلا + (أرقام فقط). */
/**
 * [v8.79.0] 🧹 تنظيف مدخل الرقم قبل أي فحص: يحذف كل الفراغات والعلامات الخفية
 * ثم يعيد صيغة موحّدة «+249962342324».
 * سبب الحاجة: واتساب يضيف علامات اتجاه (U+200E/200F/202A…)، والمسافات قد تكون
 * غير قابلة للكسر (U+00A0) أو رقيقة (U+2009) أو عربية (U+066C) ⇒ الفحص القديم
 * كان يرفض رقماً صحيحاً ويطبع رسالة المساعدة.
 */
/**
 * [PHONE-DIGITS v8.95.6] 🐞 استخراج أرقام JID كان يقع في فخّين:
 *   "249912345678:12@s.whatsapp.net" → "24991234567812"  (رقم الجهاز يُلحق)
 *   "0912345678@s.whatsapp.net"      → "0912345678"       (صفر محلي)
 * كلاهما يُفسد بحث تروكولر وواتساب. هذه الدالة هي المرجع الوحيد.
 */
export function digitsFromJid(value) {
  if (value == null) return "";
  const raw = typeof value === "object"
    ? (value.jid ?? value.id ?? value.participant ?? value.phone ?? value.number ?? "")
    : value;
  const s = String(raw).trim();
  if (!s) return "";
  const bare = s.split("@")[0].split(":")[0];
  let digits = normalizeDigits(bare).replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("00")) return digits.slice(2);      // 00249… → 249…
  // صفر محلي واحد فقط في المقدمة يُسقَط **إن كان الرقم بعده يبدأ برمز دولة معروف**؛
  // وإلا نُبقيه ليضيف normalizePhone رمز الدولة الافتراضي بدل إنتاج رقم ناقص.
  if (/^0+[1-9]/.test(digits)) {
    const withoutZero = digits.replace(/^0+/, "");
    return withoutZero.length >= 10 ? withoutZero : digits;
  }
  return digits;
}

export function cleanPhoneInput(raw) {
  const digits = normalizeDigits(String(raw ?? ""))
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "") // علامات خفية/اتجاه
    .replace(/[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u066c\u060c\u061b'\u2018\u2019]/g, "") // كل أنواع الفراغات
    .replace(/[()-]/g, "")
    .replace(/[^\d+]/g, "");
  if (!digits) return "";
  // + في المقدمة فقط، والباقي أرقام
  const plus = digits.startsWith("+");
  const body = digits.replace(/\+/g, "");
  if (!body) return "";
  return plus ? `+${body}` : body;
}

export function normalizePhone(raw, { defaultCountry = "249" } = {}) {
  let text = normalizeDigits(raw)
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "") // علامات اتجاه
    .replace(/[()\-.\s\u00a0]/g, "")
    .trim();
  if (!text) return { ok: false, reason: "empty" };
  if (text.startsWith("00")) text = text.slice(2);
  text = text.replace(/^\+/, "");
  if (!/^\d+$/.test(text)) return { ok: false, reason: "not-digits" };
  // بلا رمز دولة: يبدأ بصفر محلي ⇒ أضف رمز الدولة الافتراضي واحذف الصفر
  if (text.startsWith("0") && defaultCountry) text = defaultCountry + text.replace(/^0+/, "");
  if (!defaultCountry) {
    const guess = detectCountryByPrefix(text);
    if (!guess) return { ok: false, reason: "no-country-code" };
  }
  if (text.length < 7) return { ok: false, reason: "too-short" };
  if (text.length > 15) return { ok: false, reason: "too-long" };
  if (text.startsWith("0")) return { ok: false, reason: "no-country-code" };
  // [v8.79.3] 🐛 كان يقبل +11111111111 و +249000000000 كأرقام صحيحة.
  // الآن: رمز الدولة يجب أن يكون موجوداً فعلاً، والجزء الوطني أرقام حقيقية.
  const _code = CODE_ORDER.find((c) => text.startsWith(c));
  if (!_code) return { ok: false, reason: "unknown-country-code" };
  const _national = text.slice(_code.length);
  const _expectLen = COUNTRIES[_code]?.len || 0;
  if (_national.length < 5) return { ok: false, reason: "too-short" };
  if (_expectLen && _national.length > _expectLen + 2) return { ok: false, reason: "wrong-length" };
  // لا يقبل رقماً كله صفر أو كله رقم واحد مكرر (وهمي)
  if (/^0+$/.test(_national) || /^(\d)\1+$/.test(_national)) return { ok: false, reason: "placeholder-number" };
  return { ok: true, digits: text, e164: `+${text}`, pretty: `+${text}`, country: _code };
}

// هل يبدأ الرقم برمز دولة معروف؟ (يُستخدم حين لا توجد دولة افتراضية)
function detectCountryByPrefix(digits) {
  const clean = normalizeDigits(digits).replace(/\D/g, "");
  return CODE_ORDER.some((code) => clean.startsWith(code));
}

// ── قاموس الدول (رموز شائعة، التركيز على المنطقة العربية) ──────────────────────
// len: طول الجزء الوطني المتوقع (يساعد في اختيار الرمز الأطول الصحيح)
export const COUNTRIES = {
  "249": { name: "السودان", iso: "SD", flag: "🇸🇩", capital: "الخرطوم", tz: "UTC+2", len: 9, carriers: ["Zain SD", "MTN Sudan", "Sudani"] },
  "20": { name: "مصر", iso: "EG", flag: "🇪🇬", capital: "القاهرة", tz: "UTC+2", len: 10, carriers: ["Vodafone Egypt", "Orange Egypt", "Etisalat Misr", "WE"] },
  "966": { name: "السعودية", iso: "SA", flag: "🇸🇦", capital: "الرياض", tz: "UTC+3", len: 9, carriers: ["STC", "Mobily", "Zain SA"] },
  "971": { name: "الإمارات", iso: "AE", flag: "🇦🇪", capital: "أبوظبي", tz: "UTC+4", len: 9, carriers: ["Etisalat", "du"] },
  "974": { name: "قطر", iso: "QA", flag: "🇶🇦", capital: "الدوحة", tz: "UTC+3", len: 8, carriers: ["Ooredoo", "Vodafone Qatar"] },
  "965": { name: "الكويت", iso: "KW", flag: "🇰🇼", capital: "الكويت", tz: "UTC+3", len: 8, carriers: ["Zain KW", "Ooredoo KW", "STC KW"] },
  "973": { name: "البحرين", iso: "BH", flag: "🇧🇭", capital: "المنامة", tz: "UTC+3", len: 8, carriers: ["Batelco", "Zain BH", "stc BH"] },
  "968": { name: "عُمان", iso: "OM", flag: "🇴🇲", capital: "مسقط", tz: "UTC+4", len: 8, carriers: ["Omantel", "Ooredoo OM"] },
  "962": { name: "الأردن", iso: "JO", flag: "🇯🇴", capital: "عمّان", tz: "UTC+3", len: 9, carriers: ["Zain JO", "Orange JO", "Umniah"] },
  "961": { name: "لبنان", iso: "LB", flag: "🇱🇧", capital: "بيروت", tz: "UTC+2", len: 8, carriers: ["Alfa", "touch"] },
  "964": { name: "العراق", iso: "IQ", flag: "🇮🇶", capital: "بغداد", tz: "UTC+3", len: 10, carriers: ["Zain IQ", "Asiacell", "Korek"] },
  "963": { name: "سوريا", iso: "SY", flag: "🇸🇾", capital: "دمشق", tz: "UTC+3", len: 9, carriers: ["Syriatel", "MTN Syria"] },
  "967": { name: "اليمن", iso: "YE", flag: "🇾🇪", capital: "صنعاء", tz: "UTC+3", len: 9, carriers: ["Yemen Mobile", "Sabafon", "MTN Yemen"] },
  "218": { name: "ليبيا", iso: "LY", flag: "🇱🇾", capital: "طرابلس", tz: "UTC+2", len: 9, carriers: ["Libyana", "Al Madar"] },
  "216": { name: "تونس", iso: "TN", flag: "🇹🇳", capital: "تونس", tz: "UTC+1", len: 8, carriers: ["Ooredoo TN", "Orange TN", "Tunisie Telecom"] },
  "213": { name: "الجزائر", iso: "DZ", flag: "🇩🇿", capital: "الجزائر", tz: "UTC+1", len: 9, carriers: ["Djezzy", "Ooredoo DZ", "Mobilis"] },
  "212": { name: "المغرب", iso: "MA", flag: "🇲🇦", capital: "الرباط", tz: "UTC+1", len: 9, carriers: ["Maroc Telecom", "Orange MA", "inwi"] },
  "222": { name: "موريتانيا", iso: "MR", flag: "🇲🇷", capital: "نواكشوط", tz: "UTC+0", len: 8, carriers: ["Mauritel", "Chinguitel"] },
  "252": { name: "الصومال", iso: "SO", flag: "🇸🇴", capital: "مقديشو", tz: "UTC+3", len: 8, carriers: ["Hormuud", "Somtel"] },
  "253": { name: "جيبوتي", iso: "DJ", flag: "🇩🇯", capital: "جيبوتي", tz: "UTC+3", len: 8, carriers: ["Djibouti Telecom"] },
  "235": { name: "تشاد", iso: "TD", flag: "🇹🇩", capital: "انجامينا", tz: "UTC+1", len: 8, carriers: ["Airtel TD", "Tigo TD"] },
  "254": { name: "كينيا", iso: "KE", flag: "🇰🇪", capital: "نيروبي", tz: "UTC+3", len: 9, carriers: ["Safaricom", "Airtel KE"] },
  "234": { name: "نيجيريا", iso: "NG", flag: "🇳🇬", capital: "أبوجا", tz: "UTC+1", len: 10, carriers: ["MTN NG", "Glo", "Airtel NG"] },
  "90": { name: "تركيا", iso: "TR", flag: "🇹🇷", capital: "أنقرة", tz: "UTC+3", len: 10, carriers: ["Turkcell", "Vodafone TR", "Türk Telekom"] },
  "44": { name: "المملكة المتحدة", iso: "GB", flag: "🇬🇧", capital: "لندن", tz: "UTC+0", len: 10, carriers: ["EE", "O2", "Vodafone UK"] },
  "1": { name: "الولايات المتحدة/كندا", iso: "US", flag: "🇺🇸", capital: "واشنطن", tz: "UTC-5", len: 10, carriers: ["AT&T", "Verizon", "T-Mobile"] },
  "33": { name: "فرنسا", iso: "FR", flag: "🇫🇷", capital: "باريس", tz: "UTC+1", len: 9, carriers: ["Orange", "SFR", "Bouygues"] },
  "49": { name: "ألمانيا", iso: "DE", flag: "🇩🇪", capital: "برلين", tz: "UTC+1", len: 10, carriers: ["Telekom", "Vodafone DE", "O2 DE"] },
  "39": { name: "إيطاليا", iso: "IT", flag: "🇮🇹", capital: "روما", tz: "UTC+1", len: 10, carriers: ["TIM", "Vodafone IT", "WindTre"] },
  "34": { name: "إسبانيا", iso: "ES", flag: "🇪🇸", capital: "مدريد", tz: "UTC+1", len: 9, carriers: ["Movistar", "Vodafone ES", "Orange ES"] },
  "7": { name: "روسيا", iso: "RU", flag: "🇷🇺", capital: "موسكو", tz: "UTC+3", len: 10, carriers: ["MTS", "Beeline", "MegaFon"] },
  "91": { name: "الهند", iso: "IN", flag: "🇮🇳", capital: "نيودلهي", tz: "UTC+5:30", len: 10, carriers: ["Airtel", "Jio", "Vi"] },
  "92": { name: "باكستان", iso: "PK", flag: "🇵🇰", capital: "إسلام آباد", tz: "UTC+5", len: 10, carriers: ["Jazz", "Zong", "Telenor PK"] },
  "86": { name: "الصين", iso: "CN", flag: "🇨🇳", capital: "بكين", tz: "UTC+8", len: 11, carriers: ["China Mobile", "China Unicom"] },
  "62": { name: "إندونيسيا", iso: "ID", flag: "🇮🇩", capital: "جاكرتا", tz: "UTC+7", len: 9, carriers: ["Telkomsel", "Indosat"] },
  "60": { name: "ماليزيا", iso: "MY", flag: "🇲🇾", capital: "كوالالمبور", tz: "UTC+8", len: 9, carriers: ["Maxis", "Celcom", "Digi"] },
};

// الأطول أولاً حتى لا يخطف "1" أو "7" أرقاماً أطول
const CODE_ORDER = Object.keys(COUNTRIES).sort((a, b) => b.length - a.length);

/** يستنتج الدولة من الرقم (بلا شبكة). يفضّل الرمز الذي يطابق طول الجزء الوطني. */
export function detectCountry(digits) {
  const clean = normalizeDigits(digits).replace(/\D/g, "");
  let best = null;
  for (const code of CODE_ORDER) {
    if (!clean.startsWith(code)) continue;
    const info = COUNTRIES[code];
    const national = clean.slice(code.length);
    const exact = national.length === info.len;
    if (!best || exact || (best.national.length !== COUNTRIES[best.code].len && national.length > best.national.length)) {
      best = { code, national, info };
      if (exact && code.length >= (best.code || "").length) break;
    }
  }
  if (!best) return { known: false, code: null, country: "غير معروفة", iso: "", flag: "🌍", national: clean, tz: "", carriers: [] };
  return {
    known: true,
    code: best.code,
    country: best.info.name,
    iso: best.info.iso,
    flag: best.info.flag,
    capital: best.info.capital,
    tz: best.info.tz,
    carriers: best.info.carriers || [],
    national: best.national,
    lengthOk: best.national.length === best.info.len,
  };
}

// ── نوع الخط (تقريب): بادئات الجوال الشائعة، وإلا يُصنّف «أرضي/غير مؤكد» ────────
const MOBILE_PREFIXES = {
  "249": ["9"], "20": ["10", "11", "12", "15"], "966": ["5", "54", "55", "56", "57", "58", "59"],
  "971": ["5"], "974": ["3", "5", "6", "7"], "965": ["5", "6", "9"], "973": ["3"], "968": ["7", "9"],
  "962": ["7"], "961": ["3", "7", "8"], "964": ["7"], "963": ["9"], "967": ["7"], "218": ["9"],
  "216": ["2", "5", "9"], "213": ["5", "6", "7"], "212": ["6", "7"], "90": ["5"], "44": ["7"],
};
const SPECIAL = { "800": "رقم مجاني", "900": "رقم مدفوع", "112": "طوارئ", "999": "طوارئ", "911": "طوارئ", "110": "طوارئ" };

export function detectLineType(digits, country = null) {
  const clean = normalizeDigits(digits).replace(/\D/g, "");
  const c = country || detectCountry(clean);
  if (SPECIAL[clean]) return { type: "special", label: SPECIAL[clean] };
  const national = c.national || clean;
  const prefixes = MOBILE_PREFIXES[c.code] || [];
  if (prefixes.some((p) => national.startsWith(p))) return { type: "mobile", label: "جوال" };
  if (/^(800|8\d{3})$/.test(national)) return { type: "tollfree", label: "مجاني محتمل" };
  if (c.known && national.length <= 7) return { type: "landline", label: "أرضي/ثابت محتمل" };
  return { type: "unknown", label: "غير مؤكد" };
}

/** شبكة محتملة بلا اتصال: نعرض الأسماء الشائعة للدولة فقط (لا ندّعي دقة المشغّل). */
export function guessCarrier(country) {
  const list = country?.carriers || [];
  return list.length ? { known: false, options: list } : { known: false, options: [] };
}

/** تنسيق للعرض: +249 91 234 5678 (تجميع تقريبي) */
export function formatPretty(digits) {
  const d = normalizeDigits(digits).replace(/\D/g, "");
  const c = detectCountry(d);
  if (!c.known) return `+${d}`;
  const n = c.national;
  const groups = n.length >= 9 ? [n.slice(0, 2), n.slice(2, 5), n.slice(5)] : [n.slice(0, 3), n.slice(3)];
  return `+${c.code} ${groups.filter(Boolean).join(" ")}`;
}

// ── تسجيل الأسماء: ذاكرة مؤقتة + مخزن المستخدم ────────────────────────────────
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map(); // `${uid}|${digits}` -> { at, value }
const MAX_CACHE = 500;

export function cacheGet(uid, digits) {
  const key = `${uid}|${normalizeDigits(digits).replace(/\D/g, "")}`;
  const row = cache.get(key);
  if (!row) return null;
  if (Date.now() - row.at > CACHE_TTL_MS) { cache.delete(key); return null; }
  return row.value;
}
export function cacheSet(uid, digits, value) {
  const key = `${uid}|${normalizeDigits(digits).replace(/\D/g, "")}`;
  cache.set(key, { at: Date.now(), value });
  if (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}
export function _resetNumberIntelCacheForTest() { cache.clear(); }
export function cacheStats() { return { size: cache.size, ttlMs: CACHE_TTL_MS }; }

// ── ترتيب المصادر: الأقوى أولاً ───────────────────────────────────────────────
// جهات الاتصال المحفوظة > جهات اتصال واتساب > دفتر أسماء المستخدم > تروكولر
export const SOURCE_PRIORITY = ["contacts", "contact", "whatsapp", "saved", "truecaller"];

export function pickBestName(candidates = []) {
  const clean = (Array.isArray(candidates) ? candidates : [])
    .filter((c) => c && typeof c.name === "string" && c.name.trim().length > 1)
    .map((c) => ({ name: c.name.trim().slice(0, 80), source: String(c.source || "unknown"), weight: Number(c.weight) || 0 }));
  if (!clean.length) return null;
  clean.sort((a, b) => {
    const pa = SOURCE_PRIORITY.indexOf(a.source), pb = SOURCE_PRIORITY.indexOf(b.source);
    const ra = pa === -1 ? 99 : pa, rb = pb === -1 ? 99 : pb;
    if (ra !== rb) return ra - rb;
    if (b.weight !== a.weight) return b.weight - a.weight;
    // الاسم الأغنى بالمعلومات (فيه مسافة) أفضل من كلمة واحدة
    return (b.name.includes(" ") ? 1 : 0) - (a.name.includes(" ") ? 1 : 0);
  });
  return clean[0];
}

/** يقارن اسمين: هل يبدو نفس الاسم؟ (تطبيع عربي بسيط) */
export function sameName(a, b) {
  const norm = (s) => normalizeDigits(s || "")
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "") // تشكيل وتطويل
    .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const na = norm(a), nb = norm(b);
  return Boolean(na) && na === nb;
}

/** وصف تقييم الثقة بالاسم (0..100) للعرض في الواجهة. */
export function confidenceOf({ name, source, verified = false } = {}) {
  // لا اسم ⇒ لا ثقة إطلاقاً (كنا نمنح 5% لمصدر مجهول بلا اسم — مضلِّل)
  if (!name || String(name).trim().length < 2) return 0;
  let score = 40;
  const base = { contacts: 40, whatsapp: 25, saved: 20, truecaller: 30, manual: 20 }[source] || 5;
  score += base;
  if (verified) score += 20;
  if (String(name).includes(" ")) score += 10;
  return Math.max(0, Math.min(100, score));
}

export function levelOf(score) {
  if (score >= 80) return { level: "high", label: "ثقة عالية" };
  if (score >= 55) return { level: "medium", label: "ثقة متوسطة" };
  if (score >= 30) return { level: "low", label: "ثقة منخفضة" };
  return { level: "none", label: "لا اسم" };
}
