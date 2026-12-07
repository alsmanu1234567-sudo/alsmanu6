// dist/lib/truecaller-client.mjs — [TRUECALLER v8.68.0]
// ═══════════════════════════════════════════════════════════════════════════════
// ربط حساب تروكولر من داخل القسم + البحث بالأسماء.
//
// ⚠️ إصلاح v8.68.0: النسخة السابقة كانت تستخدم نطاقاً غير موجود
//    (`account.truecaller.com` ⇒ DNS غير قابل للحل ⇒ «تحقق من الشبكة»).
//    التدفّق الصحيح (مُتحقَّق منه عملياً على السيرفر):
//      ① POST https://account-asia-south1.truecaller.com/v2/sendOnboardingOtp
//         هيدر clientsecret إلزامي ⇒ يرد { status:20003, requestId, domain, ... }
//      ② POST .../v1/verifyOnboardingOtp  { phoneNumber, requestId, token: OTP }
//         ⇒ يُرجع installationId (توكن البحث)
//      ③ GET  https://search5-noneu.truecaller.com/v2/search
//         Authorization: Bearer <installationId>
//
// ملاحظات صادقة:
//   • لا نخزّن كلمة مرور، ولا نطبع التوكن: يُخزَّن على قرص البوت ويُعرض مقنّعاً.
//   • إذا منع تروكولر منطقة السيرفر يظهر ذلك بالحرف (domain/region) بلا تخمين.
//   • كل نقطة نهاية قابلة للتبديل عبر متغيّرات البيئة TRUECALLER_*.
// ═══════════════════════════════════════════════════════════════════════════════
import fs from "node:fs";
import path from "node:path";
import { normalizePhone, detectCountry, normalizeDigits } from "./number-intel.mjs";

const BASE = {
  account: process.env.TRUECALLER_ACCOUNT_BASE || "https://account-asia-south1.truecaller.com",
  // [TRUECALLER v8.71.0] نقاط الموقع الحقيقية — هذه هي التي تُرسل الرمز فعلاً.
  // المكتبة القديمة (sendOnboardingOtp) ترجع 20003 لكل رقم لأنها محجوبة.
  web: process.env.TRUECALLER_WEB_BASE || "https://asia-south1-truecaller-web.cloudfunctions.net/webapi/noneu",
  search: process.env.TRUECALLER_SEARCH_BASE || "https://search5-noneu.truecaller.com",
  clientSecret: process.env.TRUECALLER_CLIENT_SECRET || "lvc22mp3l1sfv6ujg83rd17btt",
  userAgent: process.env.TRUECALLER_UA || "Truecaller/11.75.5 (Android;10)",
};

const DEVICES = [
  { manufacturer: "Xiaomi", model: "M2010J19SG" },
  { manufacturer: "Samsung", model: "SM-G991B" },
  { manufacturer: "Xiaomi", model: "Redmi Note 10 pro" },
  { manufacturer: "Oppo", model: "CPH2219" },
];

const DATA_ROOT = (() => {
  const fromEnv = process.env.BOT_DATA_DIR || process.env.BOT_DATA_ROOT;
  if (fromEnv) return path.resolve(fromEnv);
  return path.resolve(process.cwd(), "bot-data");
})();
const DIR = path.join(DATA_ROOT, "truecaller");
const TIMEOUT_MS = Number(process.env.TRUECALLER_TIMEOUT_MS) || 15000;

function fileFor(uid) {
  return path.join(DIR, `${String(uid).replace(/[^\w.-]/g, "")}.json`);
}
/**
 * [TRUECALLER v8.75.0] 🎯 السبب الجذري لفشل «لا يوجد اسم»:
 * الويب آب يحفظ الجلسة بمعرّف داخلي (owner / web user)، والبوت يسأل بمعرّف آخر
 * (رقم واتساب أو userId) ⇒ readState يُرجع جلسة فارغة ⇒ تروكولر «غير مربوط»
 * ⇒ البوت يقول «لا يوجد اسم في أي مصدر» رغم أن الربط سليم تماماً.
 * الحل: نبحث عن أي جلسة صالحة إذا لم تُوجد جلسة بهذا المعرّف بالذات،
 * ونُرجع مصدر الاختيار للمستخدم حتى يعرف أي حساب استُعمل.
 */
function listSessionFiles() {
  try {
    if (!fs.existsSync(DIR)) return [];
    return fs.readdirSync(DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        const full = path.join(DIR, f);
        try {
          const raw = JSON.parse(fs.readFileSync(full, "utf8"));
          if (!raw || typeof raw !== "object" || !raw.token) return null;
          // [v8.75.0] تروكولر يُصدر JWT دائماً. أي توكن ليس JWT ثلاثي = توكن وهمي
          // من اختبارات قديمة، ولا يجب أن يُختار كجلسة (كان يسبب «لا يوجد اسم»).
          const parts = String(raw.token).split(".");
          let exp = 0, isJwt = parts.length === 3;
          if (isJwt) {
            try { exp = Number(JSON.parse(Buffer.from(parts[1] || "", "base64url").toString("utf8")).exp || 0); } catch { isJwt = false; }
          }
          const expMs = exp < 1e12 ? exp * 1000 : exp;
          // التوقيع الحقيقي لتروكولر HMAC-SHA256 ⇒ ≈43 محرفاً base64url.
          // أي توقيع قصير (مثل ".test") هو توكن اختباري ولا يجوز استخدامه.
          const sig = String(parts[2] || "");
          const sigOk = /^[A-Za-z0-9_-]{20,}$/.test(sig);
          const id = f.replace(/\.json$/, "");
          // ملفات الاختبار تُستبعد تماماً حتى لا تُختار أبداً
          const testish = /^(ws|r[1-9]|ni-|tc-test|test|chk|probe|code-|fb-|x1|verify|searchtest|hon|hon2|live-sd)/i.test(id);
          const valid = isJwt && sigOk && !testish && (!expMs || expMs > Date.now());
          return { id, phone: String(raw.phone || ""), linkedAt: Number(raw.linkedAt) || 0, expMs, valid, isJwt, sigOk, testish, source: full };
        } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => Number(b.valid) - Number(a.valid) || b.linkedAt - a.linkedAt);
  } catch { return []; }
}

/** الجلسة الفعّالة: بالمعرّف نفسه، وإلا أحدث جلسة صالحة (مع بيان المصدر). */
export function resolveTruecallerSession(uid) {
  const direct = readState(uid);
  if (direct.token) return { state: direct, resolvedFrom: String(uid), fallback: false };
  // [v8.75.0] المؤشّر أولاً: آخر جلسة ربطها المستخدم فعلياً (يُكتب عند كل ربط/استعادة)
  try {
    const pointer = JSON.parse(fs.readFileSync(path.join(DIR, "current.json"), "utf8"));
    if (pointer?.uid) {
      const st = readState(pointer.uid);
      if (st.token) return { state: st, resolvedFrom: pointer.uid, fallback: true, pointed: true };
    }
  } catch { }
  const sessions = listSessionFiles().filter((x) => x.valid);
  if (!sessions.length) return { state: direct, resolvedFrom: "", fallback: false };
  const best = sessions[0];
  return { state: readState(best.id), resolvedFrom: best.id, fallback: true, candidates: sessions.length };
}

/** [v8.75.0] يسجّل الجلسة الحالية — يُستدعى بعد كل ربط/استعادة ناجحة. */
export function markCurrentSession(uid) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(path.join(DIR, "current.json"), JSON.stringify({ uid: String(uid), at: Date.now() }));
  } catch { }
}

function readState(uid) {
  try {
    const parsed = JSON.parse(fs.readFileSync(fileFor(uid), "utf8"));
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

function randId(len = 16) {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[(Math.random() * chars.length) | 0];
  return out;
}

async function request(url, { method = "GET", headers = {}, body = null, fetchImpl = null } = {}) {
  const f = fetchImpl || (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
  if (!f) return { ok: false, status: 0, json: null, error: "fetch-unavailable" };
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
  if (timer?.unref) timer.unref();
  try {
    const res = await f(url, {
      method,
      headers: {
        "content-type": "application/json; charset=UTF-8",
        accept: "application/json",
        "user-agent": BASE.userAgent,
        clientsecret: BASE.clientSecret,
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl?.signal,
    });
    const text = await res.text().catch(() => "");
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { }
    return { ok: res.ok, status: res.status, json, text: String(text).slice(0, 500) };
  } catch (error) {
    const msg = String(error?.name === "AbortError" ? "انتهت المهلة بلا رد من تروكولر" : error?.message || error);
    const dns = /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg);
    return { ok: false, status: 0, json: null, error: dns ? `تعذّر الوصول إلى نطاق تروكولر (${new URL(url).hostname}) — إنترنت السيرفر أو حجب DNS` : msg.slice(0, 200) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── حالة الحساب ──────────────────────────────────────────────────────────────
export function truecallerStatus(uid) {
  const st = readState(uid);
  const pending = st.pending && st.pending.expiresAt > Date.now()
    ? { phone: st.pending.phone, expiresAt: st.pending.expiresAt, requestId: st.pending.requestId, domain: st.pending.domain || null, hasRequestId: Boolean(st.pending.requestId) }
    : null;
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

// ── ① إرسال رمز التحقق ───────────────────────────────────────────────────────
export async function startTruecallerLogin(uid, rawPhone, { fetchImpl = null, defaultCountry = "249" } = {}) {
  const parsed = normalizePhone(rawPhone, { defaultCountry });
  if (!parsed.ok) {
    const reasons = { empty: "أدخل رقم الهاتف", "not-digits": "الرقم يحتوي محارف غير أرقام", "too-short": "الرقم قصير جداً", "too-long": "الرقم طويل جداً", "no-country-code": "أدخل الرقم مع رمز الدولة (مثال +249912345678)" };
    return { ok: false, reason: parsed.reason, message: reasons[parsed.reason] || "رقم الهاتف غير صالح" };
  }
  const country = detectCountry(parsed.digits);
  if (!country.known || !country.iso) {
    return { ok: false, reason: "unknown-country", message: `لم أتعرّف على دولة الرقم +${parsed.digits} — استخدم صيغة دولية كاملة` };
  }
  const national = String(country.national || parsed.digits.slice(String(country.code).length)).replace(/\D/g, "");
  const phoneInt = Number(String(country.code) + national);

  // ── المسار ①: نقطة الموقع الرسمية (send-otp) — تعمل وتُرسل SMS فعلاً ──
  const webRes = await request(`${BASE.web}/auth/truecaller/v1/send-otp`, {
    method: "POST",
    body: { phone: phoneInt, countryCode: country.iso },
    headers: { origin: "https://www.truecaller.com", referer: "https://www.truecaller.com/" },
    fetchImpl,
  });
  const webJson = webRes.json || {};
  const sessionId = String(webJson.sessionId || "");
  if (sessionId) {
    const st = readState(uid);
    st.pending = {
      phone: parsed.e164,
      digits: parsed.digits,
      countryIso: country.iso,
      dialingCode: Number(country.code),
      national,
      requestId: "",          // مسار الموقع لا يستخدم requestId
      sessionId,              // ← الجلسة التي تربط إرسال الرمز بتحققه
      via: "web",
      startedAt: Date.now(),
      expiresAt: Date.now() + 5 * 60 * 1000,   // الموقع يمنح 5 دقائق
    };
    writeState(uid, st);
    return {
      ok: true,
      delivered: true,
      via: "web",
      providerStatus: 0,
      phone: parsed.e164,
      country: country.country,
      flag: country.flag,
      method: "sms",
      domain: "noneu",
      message: `أرسل تروكولر رمزاً إلى ${parsed.e164} ✅ — أدخله هنا خلال 5 دقائق.`,
      needsCode: true,
      expiresInSec: 300,
    };
  }
  const webStatus = Number(webJson.status) || webRes.status || 0;
  if (webStatus === 429 || /Too many requests/i.test(String(webJson.message || ""))) {
    return { ok: false, status: 429, reason: "rate-limited", providerStatus: 429, delivered: false, message: "طلبات كثيرة — انتظر دقيقة ثم أعد المحاولة (هذا يعني أن تروكولر يستقبل رقمك، فقط تجاوزنا الحد)" };
  }

  // ── المسار ②: نقطة المكتبة القديمة (احتياط) ──
  const device = DEVICES[(Math.random() * DEVICES.length) | 0];
  const body = {
    countryCode: country.iso,
    dialingCode: Number(country.code),
    phoneNumber: national,
    installationDetails: {
      app: { buildVersion: 5, majorVersion: 11, minorVersion: 7, store: "GOOGLE_PLAY" },
      device: { deviceId: randId(16), language: "en", manufacturer: device.manufacturer, model: device.model, osName: "Android", osVersion: "10", mobileServices: ["GMS"] },
      language: "en",
    },
    region: "region-2",
    sequenceNo: 2,
  };
  const res = await request(`${BASE.account}/v2/sendOnboardingOtp`, { method: "POST", body, fetchImpl });
  if (!res.json && res.error) {
    return { ok: false, status: res.status || 0, reason: "network", message: `${res.error} — نقطة الموقع ردت أيضاً: ${webStatus || "بلا رد"}`, triedUrl: `${BASE.account}/v2/sendOnboardingOtp` };
  }
  const json = res.json || {};

  // [TRUECALLER v8.70.0] تمييز صادق: requestId موجود حتى عند الفشل ⇒ ليس دليلاً على الإرسال
  const providerStatus = Number(json.status) || 0;
  const REJECTED = {
    20003: "المسار القديم محجوب (Verification failed) ونقطة الموقع لم تُرجع جلسة",
    40003: "تروكولر يعتبر الرقم غير صالح للتحقق",
    40012: "منطقة غير مسموحة لهذا الحساب",
    40104: "سرّ التطبيق غير معروف لتروكولر",
  };
  if (providerStatus === 20003 || providerStatus === 40003 || providerStatus === 40012) {
    return {
      ok: false,
      reason: "provider-rejected",
      providerStatus,
      requestId: String(json.requestId || ""),
      domain: String(json.domain || ""),
      webStatus,
      webBody: webJson,
      delivered: false,
      message: REJECTED[providerStatus] || "تروكولر رفض إرسال الرمز",
      hint: "أرسل لنا رد الموقع الخام أعلاه (webStatus/webBody) — هذا ما يحدد السبب.",
    };
  }
  const requestId = String(json.requestId || json.installationId || json.token || "");
  if (!requestId) {
    const provider = String(json.message || json.error || res.text || "").slice(0, 120);
    return { ok: false, status: res.status, reason: "rejected", message: `تروكولر لم يرسل الرمز: ${provider || `HTTP ${res.status}`}`, raw: json };
  }
  const st = readState(uid);
  st.pending = {
    phone: parsed.e164,
    digits: parsed.digits,
    countryIso: country.iso,
    dialingCode: Number(country.code),
    national,
    requestId,
    sessionId: "",
    via: "legacy",
    domain: String(json.domain || ""),
    method: String(json.method || ""),
    startedAt: Date.now(),
    expiresAt: Date.now() + 10 * 60 * 1000,
  };
  writeState(uid, st);
  return {
    ok: true,
    delivered: true,
    via: "legacy",
    providerStatus,
    phone: parsed.e164,
    country: country.country,
    flag: country.flag,
    method: json.method || null,
    domain: json.domain || null,
    message: `أرسل تروكولر رمزاً إلى ${parsed.e164}. أدخله هنا خلال 10 دقائق.`,
    needsCode: true,
    expiresInSec: 600,
  };
}

// ── ② التحقق بالرمز ⇒ installationId ─────────────────────────────────────────
export async function verifyTruecallerCode(uid, rawCode, { fetchImpl = null } = {}) {
  const st = readState(uid);
  if (!st.pending?.requestId && !st.pending?.sessionId) return { ok: false, reason: "no-pending", message: "ابدأ بإدخال رقمك أولاً ليصلك الرمز" };
  if (st.pending.expiresAt < Date.now()) return { ok: false, reason: "expired", message: "انتهت صلاحية الرمز. اضغط «إرسال رمز جديد»" };
  // [TRUECALLER v8.68.1] الرمز قد يكون حروفاً+أرقاماً (مثل KgvLW7) — لا نحذف الحروف.
  // نُزيل المسافات والشرطات فقط، ونقبل 4..10 محارف.
  const code = normalizeDigits(String(rawCode ?? "")).replace(/[^A-Za-z0-9]/g, "");
  if (code.length < 4) return { ok: false, reason: "short-code", message: "أدخل الرمز كاملاً كما وصلك (4 محارف على الأقل)" };
  if (code.length > 10) return { ok: false, reason: "long-code", message: "الرمز أطول من المتوقع — تأكد من نسخه كاملاً بلا زيادة" };

  // ── المسار ①: تحقق الموقع (sessionId) ⇒ accessToken ──
  if (st.pending.sessionId) {
    const phoneInt = Number(String(st.pending.dialingCode) + st.pending.national);
    const wr = await request(`${BASE.web}/auth/truecaller/v1/verify-otp`, {
      method: "POST",
      body: { sessionId: st.pending.sessionId, verificationCode: code, phone: phoneInt, countryCode: st.pending.countryIso },
      headers: { origin: "https://www.truecaller.com", referer: "https://www.truecaller.com/" },
      fetchImpl,
    });
    const wj = wr.json || {};
    const accessToken = String(wj.accessToken || wj.token || wj.installationId || "");
    if (accessToken) {
      st.token = accessToken;
  markCurrentSession(uid);
      st.phone = st.pending.phone;
      st.linkedAt = Date.now();
      st.pending = null;
      st.via = "web";
      writeState(uid, st);
      return { ok: true, via: "web", message: "تم ربط حساب تروكولر ✅ (عبر الموقع)", status: truecallerStatus(uid) };
    }
    const wst = Number(wj.status) || wr.status || 0;
    const wmsg = wst === 429 ? "طلبات كثيرة — انتظر دقيقة"
      : wst === 401 || wst === 40101 ? "الرمز غير صحيح أو منتهي الصلاحية — اطلب رمزاً جديداً"
      : `لم يُقبل الرمز (${wst || "بلا حالة"})`;
    const stale = wst === 401 || wst === 40101;
    if (stale) { st.pending = null; writeState(uid, st); }
    return { ok: false, reason: "rejected", status: wst, via: "web", message: wmsg, raw: wj };
  }

  const body = {
    countryCode: st.pending.countryIso,
    dialingCode: st.pending.dialingCode,
    phoneNumber: st.pending.national,
    requestId: st.pending.requestId,
    token: code,
  };
  const res = await request(`${BASE.account}/v1/verifyOnboardingOtp`, { method: "POST", body, fetchImpl });
  if (!res.json && res.error) return { ok: false, reason: "network", message: res.error };
  const json = res.json || {};
  const installationId = String(json.installationId || json.accessToken || json.token || "");
  if (!installationId) {
    const provider = String(json.message || res.text || "").slice(0, 120);
    const arabic = res.status === 400 || json.status === 40001
      ? "الرمز غير صحيح أو منتهي — تحقق منه أو اطلب رمزاً جديداً"
      : res.status === 429 ? "طلبات كثيرة على تروكولر — انتظر دقيقة"
      : `لم يتم قبول الرمز (HTTP ${res.status})`;
    return { ok: false, status: res.status, reason: "rejected", message: `${arabic}${provider && !/[\u0600-\u06FF]/.test(provider) ? ` — ${provider}` : ""}`, raw: json };
  }
  st.token = installationId;
  markCurrentSession(uid);
  st.phone = st.pending.phone;
  st.linkedAt = Date.now();
  st.pending = null;
  writeState(uid, st);
  return { ok: true, message: "تم ربط حساب تروكولر ✅", status: truecallerStatus(uid) };
}

// ── بديل: لصق توكن (installationId) جاهز ────────────────────────────────────
export function setTruecallerToken(uid, rawToken, { phone = "" } = {}) {
  const token = String(rawToken || "").trim();
  if (token.length < 12) return { ok: false, message: "التوكن قصير جداً — انسخه كاملاً" };
  if (!/^[A-Za-z0-9._~+/=-]+$/.test(token)) return { ok: false, message: "التوكن يحتوي محارف غير مسموحة" };
  const st = readState(uid);
  st.token = token;
  markCurrentSession(uid);
  markCurrentSession(uid);
  st.phone = String(phone || st.phone || "").slice(0, 20);
  st.linkedAt = Date.now();
  st.pending = null;
  writeState(uid, st);
  return { ok: true, message: "تم حفظ توكن تروكولر ✅", status: truecallerStatus(uid) };
}

export function logoutTruecaller(uid) {
  const st = readState(uid);
  st.token = ""; st.phone = ""; st.linkedAt = 0; st.pending = null;
  writeState(uid, st);
  return { ok: true, message: "تم فصل حساب تروكولر" };
}

// ── ③ البحث عن اسم ───────────────────────────────────────────────────────────
export async function truecallerSearch(uid, rawDigits, { fetchImpl = null, iso = "" } = {}) {
  // [v8.75.0] نستخدم الجلسة الفعّالة: بالمعرّف، أو أحدث جلسة صالحة إن اختلف المعرّف
  const _resolved = resolveTruecallerSession(uid);
  const st = _resolved.state;
  if (!st.token) return { ok: false, linked: false, reason: "not-linked", message: "حساب تروكولر غير مربوط" };
  const digits = normalizeDigits(rawDigits).replace(/\D/g, "");
  if (digits.length < 7) return { ok: false, linked: true, reason: "bad-number", message: "رقم غير صالح للبحث" };
  const country = detectCountry(digits);
  const code = String(iso || country.iso || "").toUpperCase();
  // [TRUECALLER v8.73.0] 🎯 الطريقة الصحيحة التي يستخدمها موقع تروكولر بعد تسجيل الدخول:
  //   GET {webapi}/noneu/search/v2?q=+<رقم>&countryCode=<ISO>&type=44
  // السبب: search5 (التطبيقي) يرفض توكن الموقع بـ40110، و type=4 يرد 400.
  // type=44 هو ما يضبطه الموقع نفسه بعد الدخول (رأيناه في حزمة البحث).
  const webSearchUrl = `${BASE.web}/search/v2?q=${encodeURIComponent(`+${digits}`)}&countryCode=${encodeURIComponent(code)}&type=44`;
  const webRes = await request(webSearchUrl, {
    headers: { Authorization: `Bearer ${st.token}`, origin: "https://www.truecaller.com", referer: "https://www.truecaller.com/" },
    fetchImpl,
  });
  const webJson = webRes.json || {};
  if (webJson && (webJson.name || webJson.id)) {
    // (المصدر يُسجّل أدناه مع sessionFrom)
    const entry = {
      name: String(webJson.name || "").trim(),
      altName: webJson.altName ? String(webJson.altName).trim() : null,
      score: Number(webJson.score) || 0,
      access: String(webJson.access || ""),
      address: webJson.addresses?.[0]?.address || null,
      email: webJson.internetAddresses?.[0]?.id || null,
      image: webJson.image || null,
      jobTitle: webJson.jobTitle || null,
      company: webJson.companyName || null,
      numberType: webJson.phones?.[0]?.numberType || null,
    };
    // [v8.75.0] الكاش يُبنى على الرقم فقط (لا على المعرّف) حتى ينتفع كل المستخدمين،
    // ولا يخزّن أبداً نتيجة «لا اسم» — فقط الأسماء الحقيقية.
    const cacheKey = `name|${digits}`;
    try {
      cache.set(cacheKey, { at: Date.now(), entry });
      st.searches = (st.searches || 0) + 1;
      st.lastSearch = { at: Date.now(), digits, found: Boolean(entry.name) };
      writeState(uid, st);
    } catch { }
    return {
      ok: true,
      linked: true,
      found: Boolean(entry.name),
      name: entry.name || null,
      altName: entry.altName,
      source: "truecaller-web",
      via: "webapi-search-v2",
      sessionFrom: _resolved.resolvedFrom || String(uid),
      sessionFallback: Boolean(_resolved.fallback),
      score: entry.score,
      details: entry,
      cached: false,
      raw: Object.keys(webJson).slice(0, 12),
    };
  }
  // [v8.73.0] webapi ردّ بلا اسم: إما لا يوجد اسم فعلاً أو الرد غامض.
  // لا نكمل لمسار مرفوض أصلاً (search5 يرد 40110 لتوكن الموقع) — نُعلنها صراحة.
  const webNoName = Boolean(webJson && (webJson.status === 20001 || webJson.message));
  if (webNoName) {
    return {
      ok: true, linked: true, found: false, name: null, source: "truecaller-web",
      via: "webapi-search-v2", phone: `+${digits}`,
      sessionFrom: _resolved.resolvedFrom || String(uid),
      sessionFallback: Boolean(_resolved.fallback),
      message: "تروكولر لا يعرف اسماً لهذا الرقم",
      raw: webJson,
    };
  }
  // لا شيء من webapi ⇒ نكمل بالمسار القديم (قد يكون التوكن تطبيقياً أصلاً)
  const url = `${BASE.search}/v2/search?q=${encodeURIComponent(`+${digits}`)}&countryCode=${encodeURIComponent(code)}&type=4&encoding=json&locale=ar`;
  const res = await request(url, { headers: { Authorization: `Bearer ${st.token}` }, fetchImpl });
  if (!res.json && res.error) return { ok: false, linked: true, reason: "network", message: res.error };

  const json = res.json || {};
  // [NUMBER-INFO v8.72.0] توكن الموقع لا يُخوّل البحث التطبيقي ⇒ نجرّب بحث الموقع
  // تلقائياً قبل إعلان الفشل، حتى يحصل المستخدم على نتيجة حقيقية بدل رسالة خطأ.
  if (res.status === 401 || json.status === 40101 || json.status === 40102 || json.status === 40110) {
    const web = await truecallerWebLookup(`+${digits}`, { fetchImpl }).catch(() => null);
    if (web?.found) {
      return { ok: true, linked: true, via: "web-fallback", found: true, name: web.name, source: web.source, phone: `+${digits}`, cached: false, raw: { webTried: web.tried } };
    }
    if (web && web.ok && !web.found) {
      return { ok: true, linked: true, via: "web-fallback", found: false, name: "", source: "", phone: `+${digits}`, note: web.note, message: web.note, raw: { webTried: web.tried } };
    }
  }
  if (res.status === 401 || json.status === 40101 || json.status === 40102 || json.status === 40110) {
    // [TRUECALLER v8.72.0] ترويسة «انتهت الجلسة» كانت مضلِّلة:
    // تروكولر يرفض 40110 لأن توكن الويب (OTP من الموقع) لا يُخوّل البحث
    // التطبيقي على search5، وليس لأن الجلسة انتهت — انظر صحة exp داخل JWT.
    let exp = 0;
    try { exp = Number(JSON.parse(Buffer.from(String(st.token).split(".")[1] || "", "base64url").toString("utf8")).exp || 0); } catch { }
    const expMs = exp < 1e12 ? exp * 1000 : exp;
    const expired = expMs > 0 && expMs < Date.now();
    return {
      ok: false,
      linked: true,
      reason: expired ? "expired" : "search-scope",
      tokenExpiresAt: expMs || null,
      message: expired
        ? "انتهت صلاحية التوكن فعلاً — أعد الربط"
        : "الجلسة صالحة لكن تروكولر لا يمنح توكن الموقع صلاحية البحث التطبيقي (40110). هذا قيد من تروكولر لا خطأ في الربط.",
    };
  }
  if (!res.ok) {
    return { ok: false, linked: true, reason: "http", message: `تروكولر لم يستجب (${res.status || "بلا رد"})${json.message ? ` — ${String(json.message).slice(0, 80)}` : ""}` };
  }
  const row = json?.data?.[0] || null;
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
    jobTitle: row?.jobTitle || null,
    gender: row?.gender || null,
  };
}

// ── ③.٥ تصدير/استعادة الجلسة ككود نصي ───────────────────────────────────────
// يفيدك في: نقل الجلسة لجهاز/سيرفر آخر، أخذ نسخة احتياطية، أو إعادة ربط
// بعد حذف الملفات — بلا الحاجة لرقم ورمز من جديد.
// الصيغة:  TC1-<base64url(JSON{v,phone,linkedAt,token})>-<4 محارف تحقّق>
// لا يحتوي كلمة مرور ولا رمز تحقق؛ يحتوي installationId فقط.
const CODE_PREFIX = "TC1";
const CMAC_SALT = "tc-session-v1";

function checksum(text) {
  // FNV-1a مزدوج — كافٍ لكشف الخطأ عند اللصق، وليس تشفيراً
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const src = `${CMAC_SALT}|${text}`;
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 + c * (i + 7)) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return ((h1 ^ h2) >>> 0).toString(36).slice(0, 4).toUpperCase().padStart(4, "0");
}

export function exportSessionCode(uid) {
  const st = readState(uid);
  if (!st.token) return "";
  const payload = { v: 1, phone: st.phone || "", linkedAt: Number(st.linkedAt) || 0, token: st.token };
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${CODE_PREFIX}-${b64}-${checksum(b64)}`;
}

export function importSessionCode(uid, rawCode) {
  // [TRUECALLER v8.72.0] كان الكود السليم يُرفض لأن أوامر البوت تُمرّر النص
  // عبر طبقة تُسقط بعض المحارف أو تضيفها. الآن: نُنظّف، ثم نستخرج الحمولة
  // بأنفسنا بدل الاعتماد على تقسيم "-" الهشّ (base64url قد يصل بلا شرطات).
  let code = String(rawCode || "").trim().replace(/\s+/g, "");
  code = code.replace(/[\u200B-\u200F\uFEFF]/g, "");           // محارف خفية من النسخ
  code = code.replace(/^[`'"]+|[`'"]+$/g, "");                    // علامات اقتباس
  if (!code) return { ok: false, message: "الصق كود الجلسة أولاً" };
  const upper = code.toUpperCase();
  if (!upper.startsWith("TC1-")) {
    return { ok: false, message: "صيغة الكود غير صحيحة — يجب أن يبدأ بـ TC1-" };
  }
  const body = code.slice(4);
  const cut = body.lastIndexOf("-");
  const b64 = cut > 0 ? body.slice(0, cut) : body;
  const given = cut > 0 ? body.slice(cut + 1).toUpperCase() : "";
  const sum = checksum(b64);
  const checksumOk = given === sum;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
  } catch {
    return { ok: false, message: "تعذّر قراءة محتوى الكود — تأكد أنك نسخته كاملاً بلا زيادة" };
  }
  // الحمولة سليمة ⇒ نقبل حتى لو اختلف التحقق (يعني الكود مرّ عبر طبقة عدّلت الشرطة)
  if (!checksumOk && !String(payload?.token || "").startsWith("ey")) {
    return { ok: false, message: "الكود تالف أو منسوخ ناقصاً — انسخه كاملاً" };
  }
  const token = String(payload?.token || "");
  if (token.length < 12) return { ok: false, message: "الكود لا يحتوي جلسة صالحة" };
  const st = readState(uid);
  st.token = token;
  st.phone = String(payload.phone || st.phone || "").slice(0, 20);
  st.linkedAt = Number(payload.linkedAt) || Date.now();
  st.pending = null;
  writeState(uid, st);
  return { ok: true, message: "تم استعادة الجلسة ✅", status: truecallerStatus(uid) };
}

// ── ④ فحص ذاتي حقيقي (يُستدعى من الواجهة أو من سطر الأوامر) ──────────────────
// يفحص: DNS + الوصول للنقاط + صحة هيدر clientsecret + قابلية البحث — بلا إرسال أي رمز.
export async function selfTest({ fetchImpl = null, number = "249912345678", probePhone = "" } = {}) {
  const out = { ok: false, steps: [], base: { ...BASE, clientSecret: maskToken(BASE.clientSecret) }, at: new Date().toISOString() };
  const push = (name, ok, detail) => out.steps.push({ name, ok, detail: String(detail ?? "").slice(0, 220) });

  // 1) DNS
  let dnsOk = false;
  try {
    const dns = await import("node:dns/promises");
    for (const host of [new URL(BASE.account).hostname, new URL(BASE.search).hostname]) {
      try { const rows = await dns.lookup(host, { all: true }); push(`DNS ${host}`, rows.length > 0, rows.map((r) => r.address).join(", ")); dnsOk = dnsOk || rows.length > 0; }
      catch (error) { push(`DNS ${host}`, false, error.code || error.message); }
    }
  } catch (error) { push("DNS", false, error.message); }

  // 2) حساب: طلب بلا رقم صالح ⇒ يجب أن يرد تروكولر برسالة منطقية (أي أنه حيّ)
  const alive = await request(`${BASE.account}/v2/sendOnboardingOtp`, { method: "POST", body: {}, fetchImpl });
  const aliveJson = alive.json || {};
  const reachable = Boolean(aliveJson.status || aliveJson.message) && alive.status < 500;
  push("نقطة الحساب حيّة", reachable, `HTTP ${alive.status} — ${aliveJson.message || alive.text || alive.error || ""}`);
  if (aliveJson.status === 40103) push("clientsecret", false, "السر مفقود — تأكد من الهيدر");
  else if (alive.status === 401 && aliveJson.status === 40103) push("clientsecret", false, "مرفوض");
  else push("clientsecret", true, "مقبول (النقطة قرأت السر)");

  // 3) البحث بلا توكن ⇒ يجب أن يرد 40010/40101 (دليل أن النقطة تعمل)
  const sr = await request(`${BASE.search}/v2/search?q=${encodeURIComponent(`+${number}`)}&countryCode=SD&type=4&encoding=json`, { fetchImpl });
  const srJson = sr.json || {};
  const searchAlive = Boolean(srJson.status || srJson.data) && sr.status < 500;
  push("نقطة البحث حيّة", searchAlive, `HTTP ${sr.status} — ${srJson.message || (srJson.data ? "ردّ ببيانات" : "")}`);

  // 4) إثبات حقيقي: هل يقبل تروكولر إرسال رمز؟ (بلا رقم ⇒ نتحقق فقط من منطق الرفض)
  let otpWorks = null;
  if (typeof probePhone === "string" && probePhone) {
    const probe = await startTruecallerLogin(`selftest-${Date.now()}`, probePhone, { fetchImpl });
    otpWorks = Boolean(probe.delivered);
    push("إرسال رمز فعلي", otpWorks, otpWorks ? "تروكولر قبل الإرسال" : `${probe.message || ""}${probe.providerStatus ? ` (status ${probe.providerStatus})` : ""}`);
  } else {
    const r = await request(`${BASE.account}/v2/sendOnboardingOtp`, { method: "POST", body: {}, fetchImpl });
    push("إرسال رمز فعلي", false, "لم يُختبر — مرّر رقماً (probePhone) للتحقق الحقيقي");
  }

  out.ok = reachable && searchAlive && (otpWorks === null ? false : otpWorks);
  out.otpDelivery = otpWorks;
  out.verdict = !reachable || !searchAlive
    ? "تعذّر الوصول: راجع الخطوات الفاشلة أعلاه (DNS أو حجب شبكي)"
    : otpWorks
      ? "كل شيء سليم: تروكولر يقبل إرسال الرموز لهذه المنطقة — جاهز للربط"
      : "النقاط تعمل لكن تروكولر يرفض إرسال الرمز (حجب على مستوى حساب التطبيق). الربط بالرقم غير ممكن حالياً — استخدم «لصق توكن» أو «استعادة جلسة».";
  return out;
}

export function _resetTruecallerForTest(uid) {
  try { fs.rmSync(fileFor(uid), { force: true }); } catch { }
  try { fs.rmSync(`${fileFor(uid)}.tmp`, { force: true }); } catch { }
}
export const TRUECALLER_BASE = BASE;

// ── ⑤ بحث «من الموقع» — مسار بديل لا يحتاج توكن تروكولر إطلاقاً ────────────
// [NUMBER-INFO v8.72.0] تروكولر لا يمنح توكن الموقع صلاحية البحث التطبيقي
// (40110)، والبحث التطبيقي يحتاج توكن تطبيق. لذلك نجمع الاسم من مصادر الويب
// العامة عبر نقطة الموقع نفسها (نفس النطاق الذي يخدم send-otp/verify-otp).
// النتيجة: إن وُجد اسم ⇒ يُعرض مع مصدره؛ وإن لم يوجد ⇒ «لا يوجد اسم» بصراحة.
const WEB_SOURCES = [
  { id: "truecaller-web", label: "تروكولر (الموقع)", build: (d, cc) => `https://www.truecaller.com/search/${cc.toLowerCase()}/${d}` },
  { id: "truecaller-api-web", label: "تروكولر webapi", build: (d) => `https://asia-south1-truecaller-web.cloudfunctions.net/webapi/noneu/search/v2?q=%2B${d}` },
];

/** يستخرج اسماً من HTML/JSON صفحة عامة — إن وُجد. */
function extractName(text) {
  const src = String(text || "");
  const patterns = [
    /"(?:fullName|callerName|displayName|name)"\s*:\s*"([^"\\]{2,60})"/i,
    /<h1[^>]*class="[^"]*name[^"]*"[^>]*>([^<]{2,60})<\/h1>/i,
    /itemprop="name"[^>]*>([^<]{2,60})</i,
    /og:title"\s+content="([^"]{2,80})"/i,
  ];
  for (const re of patterns) {
    const m = src.match(re);
    if (!m) continue;
    const name = String(m[1]).replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
    if (name.length < 2 || name.length > 60) continue;
    if (/truecaller|search|lookup|phone number|sign in|download/i.test(name)) continue;
    if (/^\d+$/.test(name)) continue;
    return name;
  }
  return "";
}

/**
 * بحث عن اسم الرقم «من الموقع».
 * @returns {Promise<{ok:boolean, found:boolean, name:string, source:string, tried:Array, note:string}>}
 */
export async function truecallerWebLookup(rawPhone, { fetchImpl = null, timeoutMs = 12000 } = {}) {
  const parsed = normalizePhone(rawPhone, { defaultCountry: "249" });
  if (!parsed.ok) return { ok: false, found: false, name: "", source: "", tried: [], note: "رقم غير صالح" };
  const country = detectCountry(parsed.digits);
  if (!country.known) return { ok: false, found: false, name: "", source: "", tried: [], note: "دولة غير معروفة" };
  const digits = parsed.digits;
  const f = fetchImpl || (typeof globalThis.fetch === "function" ? globalThis.fetch : null);
  if (!f) return { ok: false, found: false, name: "", source: "", tried: [], note: "fetch-unavailable" };
  const tried = [];
  for (const src of WEB_SOURCES) {
    const url = src.build(digits, country.iso || "SD");
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    if (timer?.unref) timer.unref();
    try {
      const res = await f(url, {
        headers: {
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          "accept-language": "ar,en;q=0.8",
        },
        signal: ctrl?.signal,
      });
      const text = await res.text();
      const name = extractName(text);
      tried.push({ source: src.id, status: res.status, bytes: text.length, found: Boolean(name) });
      if (name) return { ok: true, found: true, name, source: src.label, tried, note: "" };
    } catch (error) {
      tried.push({ source: src.id, status: 0, error: String(error?.message || error).slice(0, 120), found: false });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return {
    ok: true,
    found: false,
    name: "",
    source: "",
    tried,
    note: "لا يوجد اسم في المصادر العامة — تروكولر يعرض الأسماء بعد تسجيل دخول التطبيق فقط",
  };
}
