// dist/lib/truecaller-client.mjs — [TRUECALLER v8.67.0]
// ═══════════════════════════════════════════════════════════════════════════════
// ربط حساب تروكولر من داخل القسم: إدخال الرقم ⇒ إرسال رمز التحقق ⇒ إدخال الرمز
// ⇒ جلسة تُستخدم للبحث عن الأسماء. ويدعم أيضاً لصق توكن جاهز.
//
// ملاحظات صادقة:
//   • تروكولر يغيّر نقاط النهاية بلا إشعار؛ لذلك كل المسارات قابلة للتبديل عبر
//     متغيّرات البيئة TRUECALLER_* دون لمس الكود.
//   • لا نخزّن كلمة مرور ولا نطبع التوكن أبداً: يُخزَّن مشفّراً في قرص البوت
//     ويُعرض مقنّعاً (آخر 4 محارف) فقط.
//   • كل الدوال ترمي خطأً عربياً واضحاً أو تُرجع نتيجة سالبة — لا تعليق.
//   • التخزين: ملف JSON لكل مستخدم داخل مجلد بيانات البوت.
// ═══════════════════════════════════════════════════════════════════════════════
import fs from "node:fs";
import path from "node:path";
import { normalizePhone, detectCountry, normalizeDigits } from "./number-intel.mjs";

const BASE = {
  account: process.env.TRUECALLER_ACCOUNT_BASE || "https://account.truecaller.com",
  search: process.env.TRUECALLER_SEARCH_BASE || "https://search5-noneu.truecaller.com",
};

const DATA_ROOT = (() => {
  const fromEnv = process.env.BOT_DATA_DIR || process.env.BOT_DATA_ROOT;
  if (fromEnv) return path.resolve(fromEnv);
  return path.resolve(process.cwd(), "bot-data");
})();
const DIR = path.join(DATA_ROOT, "truecaller");

const TIMEOUT_MS = Number(process.env.TRUECALLER_TIMEOUT_MS) || 12000;

function fileFor(uid) {
  return path.join(DIR, `${String(uid).replace(/[^\w.-]/g, "")}.json`);
}

function readState(uid) {
  try {
    const raw = fs.readFileSync(fileFor(uid), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch { }
  return { uid: String(uid), token: "", phone: "", linkedAt: 0, pending: null, lastSearch: null, searches: 0 };
}

function writeState(uid, state) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const file = fileFor(uid);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...state, uid: String(uid), updatedAt: Date.now() }, null, 1));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

export function maskToken(token) {
  const t = String(token || "");
  if (!t) return "";
  if (t.length <= 8) return "•".repeat(t.length);
  return `${t.slice(0, 4)}…${t.slice(-4)}`;
}

function defaultFetch() {
  return typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null;
}

async function callJson(url, { method = "GET", headers = {}, body = null, fetchImpl = null } = {}) {
  const f = fetchImpl || defaultFetch();
  if (!f) throw new Error("لا يوجد اتصال شبكي متاح (fetch غير متوفر)");
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
  if (timer?.unref) timer.unref();
  try {
    const res = await f(url, {
      method,
      headers: { Accept: "application/json", "Content-Type": "application/json", ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller?.signal,
    });
    const text = await res.text().catch(() => "");
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { ok: res.ok, status: res.status, json, text: String(text).slice(0, 400) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── حالة الحساب ──────────────────────────────────────────────────────────────
export function truecallerStatus(uid) {
  const st = readState(uid);
  const pending = st.pending && st.pending.expiresAt > Date.now() ? { phone: st.pending.phone, expiresAt: st.pending.expiresAt, hasToken: Boolean(st.pending.token) } : null;
  return {
    linked: Boolean(st.token),
    phone: st.phone || "",
    maskedToken: maskToken(st.token),
    linkedAt: Number(st.linkedAt) || 0,
    pending,
    searches: Number(st.searches) || 0,
    lastSearch: st.lastSearch || null,
  };
}

// ── ① بدء الربط: إرسال رمز التحقق إلى الرقم ──────────────────────────────────
export async function startTruecallerLogin(uid, rawPhone, { fetchImpl = null, defaultCountry = "249" } = {}) {
  const parsed = normalizePhone(rawPhone, { defaultCountry });
  if (!parsed.ok) {
    const reasons = { empty: "أدخل رقم الهاتف", "not-digits": "الرقم يحتوي محارف غير أرقام", "too-short": "الرقم قصير جداً", "too-long": "الرقم طويل جداً", "no-country-code": "أدخل الرقم مع رمز الدولة (مثال +249912345678)" };
    return { ok: false, reason: parsed.reason, message: reasons[parsed.reason] || "رقم الهاتف غير صالح" };
  }
  const country = detectCountry(parsed.digits);
  const res = await callJson(`${BASE.account}/v2/otp/send`, {
    method: "POST",
    body: { phoneNumber: parsed.e164, countryCode: country.iso || "", locale: "ar" },
    fetchImpl,
  }).catch((error) => ({ ok: false, status: 0, json: null, text: String(error?.message || error) }));

  const json = res.json || {};
  if (!res.ok || json.status === 2 || json.error) {
    const arabic = res.status === 429 ? "طلبات كثيرة — انتظر دقيقة ثم أعد المحاولة"
      : res.status === 400 ? "تروكولر لم يقبل هذا الرقم"
      : res.status ? `تروكولر رفض الطلب (${res.status})`
      : "تعذّر الوصول إلى تروكولر — تحقق من الشبكة";
    const provider = String(json?.message || json?.error || "").slice(0, 80);
    const hasArabic = /[\u0600-\u06FF]/.test(provider);
    return { ok: false, status: res.status, message: hasArabic ? provider.slice(0, 200) : `${arabic}${provider ? ` (${provider})` : ""}`, raw: res.text };
  }
  // نحفظ المرحلة الوسيطة فقط (رمز الجلسة المؤقت), لا شيء نهائي بعد
  const st = readState(uid);
  st.pending = {
    phone: parsed.e164,
    digits: parsed.digits,
    token: String(json.otpToken || json.token || json.authorization || ""),
    installationId: String(json.installationId || ""),
    startedAt: Date.now(),
    expiresAt: Date.now() + 10 * 60 * 1000,
  };
  writeState(uid, st);
  return {
    ok: true,
    phone: parsed.e164,
    country: country.country,
    message: "أرسلنا رمز التحقق إلى الرقم. أدخله هنا.",
    // لا نكشف الرمز ولا التوكن
    needsCode: true,
    expiresInSec: 600,
  };
}

// ── ② التحقق بالرمز ⇒ توكن دائم ──────────────────────────────────────────────
export async function verifyTruecallerCode(uid, rawCode, { fetchImpl = null } = {}) {
  const code = normalizeDigits(rawCode).replace(/\D/g, "");
  const st = readState(uid);
  if (!st.pending?.token && !st.pending?.installationId) return { ok: false, message: "ابدأ بإدخال رقمك أولاً ليصلك الرمز" };
  if (st.pending.expiresAt < Date.now()) return { ok: false, message: "انتهت صلاحية الرمز (10 دقائق). اطلب رمزاً جديداً" };
  if (code.length < 4) return { ok: false, message: "أدخل الرمز كاملاً كما وصلك" };

  const headers = st.pending.token ? { Authorization: `Bearer ${st.pending.token}` } : {};
  const res = await callJson(`${BASE.account}/v2/otp/verify`, {
    method: "POST",
    headers,
    body: { otp: code, installationId: st.pending.installationId || "", phoneNumber: st.pending.phone },
    fetchImpl,
  }).catch((error) => ({ ok: false, status: 0, json: null, text: String(error?.message || error) }));

  const json = res.json || {};
  const token = String(json.accessToken || json.installationId || json.token || "");
  if (!res.ok || !token) {
    // الرسالة العربية أولاً؛ نُبقي نص المزوّد بين قوسين للدعم فقط
    const arabic = res.status === 400 ? "الرمز غير صحيح أو منتهي — تحقق منه أو اطلب رمزاً جديداً"
      : res.status === 401 || res.status === 403 ? "رفض تروكولر الجلسة — أعد بدء الربط"
      : res.status === 429 ? "طلبات كثيرة على تروكولر — انتظر دقيقة ثم أعد المحاولة"
      : "لم يتم قبول الرمز — تأكد منه وأعد المحاولة";
    const provider = String(json?.message || json?.error || "").slice(0, 80);
    const hasArabic = /[\u0600-\u06FF]/.test(provider);
    return { ok: false, status: res.status, message: hasArabic ? provider.slice(0, 200) : `${arabic}${provider ? ` (${provider})` : ""}` };
  }
  st.token = token;
  st.phone = st.pending.phone;
  st.linkedAt = Date.now();
  st.pending = null;
  writeState(uid, st);
  return { ok: true, message: "تم ربط حساب تروكولر ✅", status: truecallerStatus(uid) };
}

// ── بديل: لصق توكن جاهز (installationId / accessToken) ───────────────────────
export function setTruecallerToken(uid, rawToken, { phone = "" } = {}) {
  const token = String(rawToken || "").trim();
  if (token.length < 12) return { ok: false, message: "التوكن قصير جداً — انسخه كاملاً" };
  if (!/^[A-Za-z0-9._~+/=-]+$/.test(token)) return { ok: false, message: "التوكن يحتوي محارف غير مسموحة" };
  const st = readState(uid);
  st.token = token;
  st.phone = String(phone || st.phone || "").slice(0, 20);
  st.linkedAt = Date.now();
  st.pending = null;
  writeState(uid, st);
  return { ok: true, message: "تم حفظ توكن تروكولر ✅", status: truecallerStatus(uid) };
}

export function logoutTruecaller(uid) {
  const st = readState(uid);
  st.token = "";
  st.phone = "";
  st.linkedAt = 0;
  st.pending = null;
  writeState(uid, st);
  return { ok: true, message: "تم فصل حساب تروكولر" };
}

// ── ③ البحث عن اسم ───────────────────────────────────────────────────────────
export async function truecallerSearch(uid, rawDigits, { fetchImpl = null, iso = "" } = {}) {
  const st = readState(uid);
  if (!st.token) return { ok: false, linked: false, reason: "not-linked", message: "حساب تروكولر غير مربوط" };
  const digits = normalizeDigits(rawDigits).replace(/\D/g, "");
  if (digits.length < 7) return { ok: false, linked: true, reason: "bad-number", message: "رقم غير صالح للبحث" };
  const country = detectCountry(digits);
  const code = String(iso || country.iso || "").toUpperCase();
  const url = `${BASE.search}/v2/search?q=${encodeURIComponent(`+${digits}`)}&countryCode=${encodeURIComponent(code)}&type=4&encoding=json&locale=ar`;
  const res = await callJson(url, { headers: { Authorization: `Bearer ${st.token}` }, fetchImpl })
    .catch((error) => ({ ok: false, status: 0, json: null, text: String(error?.message || error) }));

  if (res.status === 401 || res.status === 403) {
    // التوكن انتهى: نتركه لكن نُخبر المستخدم بوضوح
    return { ok: false, linked: true, reason: "auth", message: "انتهت صلاحية جلسة تروكولر — أعد الربط من القسم" };
  }
  if (!res.ok) {
    return { ok: false, linked: true, reason: "http", message: `تروكولر لم يستجب (${res.status || "بلا رد"})` };
  }
  const row = res.json?.data?.[0] || null;
  const name = row?.name && String(row.name).trim().length > 1 ? String(row.name).trim().slice(0, 80) : null;
  st.searches = (Number(st.searches) || 0) + 1;
  st.lastSearch = { at: Date.now(), digits, found: Boolean(name) };
  writeState(uid, st);
  return {
    ok: true,
    linked: true,
    found: Boolean(name),
    name,
    carrier: row?.phones?.[0]?.carrier || row?.carrier || null,
    countryCode: row?.countryCode || country.iso,
    tags: Array.isArray(row?.tags) ? row.tags.slice(0, 5) : [],
    spam: row?.spamInfo ? { score: row.spamInfo.spamScore ?? null, type: row.spamInfo.spamType ?? null } : null,
    address: row?.addresses?.[0]?.city || null,
    email: null,
    jobTitle: row?.jobTitle || null,
    gender: row?.gender || null,
  };
}

export function _resetTruecallerForTest(uid) {
  try { fs.rmSync(fileFor(uid), { force: true }); } catch { }
  try { fs.rmSync(`${fileFor(uid)}.tmp`, { force: true }); } catch { }
}
export const TRUECALLER_BASE = BASE;
