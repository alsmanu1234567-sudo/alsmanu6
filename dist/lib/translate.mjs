// dist/lib/translate.mjs — [TRANSLATE v8.60.0] ترجمة الرسائل تلقائياً ولحظياً
// ═══════════════════════════════════════════════════════════════════════════════
// المطلوب: «الرسائل الواردة إذا لم تكن بلغتي تُترجم قبل أن تصلني» و«رسائلي
// الصادرة في المجموعة تُترجم تلقائياً قبل الإرسال».
// المزوّد الأول هو نفس ما يستخدمه البوت في أمر الترجمة (Google gtx)، ثم
// MyMemory كاحتياط. كل شيء best-effort: عند فشل الشبكة نُعيد النص الأصلي
// بدل أن نمنع وصول الرسالة.
// ═══════════════════════════════════════════════════════════════════════════════

export const LANGUAGES = [
  { code: "ar", name: "العربية" },
  { code: "en", name: "الإنجليزية" },
  { code: "fr", name: "الفرنسية" },
  { code: "de", name: "الألمانية" },
  { code: "es", name: "الإسبانية" },
  { code: "it", name: "الإيطالية" },
  { code: "pt", name: "البرتغالية" },
  { code: "tr", name: "التركية" },
  { code: "ru", name: "الروسية" },
  { code: "zh", name: "الصينية" },
  { code: "ja", name: "اليابانية" },
  { code: "ko", name: "الكورية" },
  { code: "hi", name: "الهندية" },
  { code: "ur", name: "الأردية" },
  { code: "fa", name: "الفارسية" },
  { code: "id", name: "الإندونيسية" },
  { code: "sw", name: "السواحيلية" },
  { code: "am", name: "الأمهرية" },
  { code: "so", name: "الصومالية" },
  { code: "bn", name: "البنغالية" },
];

const CODES = new Set(LANGUAGES.map((item) => item.code));
export function isLanguage(code) {
  return CODES.has(String(code || "").toLowerCase());
}
export function languageName(code) {
  const hit = LANGUAGES.find((item) => item.code === String(code || "").toLowerCase());
  return hit ? hit.name : String(code || "");
}

const MAX_TEXT = 4000;
const CACHE_MAX = 400;
const cache = new Map(); // `${lang}|${text}` → { text, detected }

function cacheGet(lang, text) {
  return cache.get(`${lang}|${text.slice(0, 400)}`) || null;
}
function cacheSet(lang, text, value) {
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(`${lang}|${text.slice(0, 400)}`, value);
}

/** هل النص فيه حروف فعلية (لا مجرد أرقام/إيموجي/رابط)؟ */
export function hasWords(text) {
  const value = String(text || "");
  if (!value.trim()) return false;
  // نحتاج حرفاً واحداً من أي أبجدية
  return /\p{L}/u.test(value);
}

/** كشف تقريبي للغة عبر الحروف (يعمل بلا شبكة للعربية/اللاتينية وغيرها). */
export function guessLanguage(text) {
  const value = String(text || "");
  if (!hasWords(value)) return "und";
  if (/[\u0600-\u06FF\u0750-\u077F]/.test(value)) return "ar";
  if (/[\u0590-\u05FF]/.test(value)) return "he";
  if (/[\u0400-\u04FF]/.test(value)) return "ru";
  if (/[\u4E00-\u9FFF]/.test(value)) return "zh";
  if (/[\u3040-\u30FF]/.test(value)) return "ja";
  if (/[\uAC00-\uD7AF]/.test(value)) return "ko";
  if (/[\u0900-\u097F]/.test(value)) return "hi";
  if (/[\u0980-\u09FF]/.test(value)) return "bn";
  if (/[\u0E00-\u0E7F]/.test(value)) return "th";
  if (/[\u1200-\u137F]/.test(value)) return "am";
  if (/[\u0530-\u058F]/.test(value)) return "hy";
  if (/[A-Za-z]/.test(value)) return "latin";
  return "und";
}

async function googleTranslate(text, target) {
  const url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=" +
    encodeURIComponent(target) + "&dt=t&q=" + encodeURIComponent(text);
  const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const data = await response.json();
  const translated = (data?.[0] || []).map((row) => row?.[0]).filter(Boolean).join("");
  const detected = String(data?.[2] || data?.[8]?.[0]?.[0] || "auto").toLowerCase();
  if (!translated) throw new Error("no translation");
  return { text: translated, detected };
}

async function memoryTranslate(text, target) {
  const url = "https://api.mymemory.translated.net/get?q=" + encodeURIComponent(text.slice(0, 480)) + "&langpair=auto|" + encodeURIComponent(target);
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const data = await response.json();
  const out = String(data?.responseData?.translatedText || "").trim();
  if (!out || /INVALID SOURCE LANGUAGE|PLEASE SELECT TWO DISTINCT/i.test(out)) throw new Error("bad result");
  return { text: out, detected: String(data?.responseData?.detectedLanguage || "auto").toLowerCase() };
}

/**
 * يترجم نصاً إلى لغة هدف.
 * @returns {Promise<{ok:boolean,text:string,translated:boolean,detected:string,target:string,error?:string}>}
 */
export async function translateText(text, target) {
  const body = String(text || "").slice(0, MAX_TEXT);
  const lang = String(target || "").toLowerCase();
  if (!body.trim() || !hasWords(body)) return { ok: true, text: body, translated: false, detected: "und", target: lang };
  if (!isLanguage(lang)) return { ok: false, text: body, translated: false, detected: "und", target: lang, error: "لغة غير مدعومة" };
  const cached = cacheGet(lang, body);
  if (cached) return { ok: true, ...cached, translated: cached.translated !== false, target: lang };
  for (const provider of [googleTranslate, memoryTranslate]) {
    try {
      const out = await provider(body, lang);
      const same = out.detected === lang || out.text.trim() === body.trim();
      const value = { text: same ? body : out.text, translated: !same, detected: out.detected, original: body };
      cacheSet(lang, body, value);
      return { ok: true, ...value, target: lang };
    } catch { }
  }
  return { ok: false, text: body, translated: false, detected: guessLanguage(body), target: lang, error: "تعذّر الاتصال بمزوّد الترجمة" };
}

/** يترجم فقط إذا كانت اللغة مختلفة فعلاً (يستخدمه الوضع التلقائي). */
export async function translateIfNeeded(text, target) {
  const body = String(text || "");
  const lang = String(target || "").toLowerCase();
  const fast = guessLanguage(body);
  if (fast === lang) return { ok: true, text: body, translated: false, detected: lang, target: lang };
  // العربية مقابل "latin": نتيجة كشف الحروف لا تكفي ⇒ نترك المزوّد يقرر
  return await translateText(body, lang);
}

export function _resetTranslateCache() { cache.clear(); }
export const TRANSLATE_MAX_TEXT = MAX_TEXT;
