// ═══════════════════════════════════════════════════════════════════
// webapp-auth.mjs — توثيق الويب آب: رمز دخول ثابت لكل مستخدم تيليجرام
// كل مستخدم يرى بياناته فقط عبر token خاص به
// ═══════════════════════════════════════════════════════════════════
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { randomBytes } from "crypto";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "..", "data");
// [v8.49.1] كانت التوكنات داخل مجلد المستودع ⇒ كل نشر/إعادة تشغيل ينزّل نسخة
// جديدة من GitHub فيمسحها، فيصير رابط الويب آب القديم «غير مصرح».
// نُخزّنها الآن في المجلد الخارجي الدائم (bot-data) إن وُجد.
const _extBase = String(process.env.BOT_EXTERNAL_DEPS_DIR || "").trim();
const TOKENS_DIR = _extBase ? join(_extBase, "bot-data") : DATA_DIR;
const TOKENS_FILE = join(TOKENS_DIR, "webapp-tokens.json");
if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
try { if (!existsSync(TOKENS_DIR)) mkdirSync(TOKENS_DIR, { recursive: true }); } catch {}

function loadTokens() {
  try { return JSON.parse(readFileSync(TOKENS_FILE, "utf8")); } catch { return {}; }
}
function saveTokens(t) {
  try { writeFileSync(TOKENS_FILE, JSON.stringify(t, null, 2), "utf8"); } catch {}
}

// رمز ثابت لكل مستخدم — يُنشأ مرة واحدة ويُعاد استخدامه
export function tokenForUser(uid) {
  uid = String(uid);
  const tokens = loadTokens();
  const found = Object.entries(tokens).find(([, u]) => u === uid);
  if (found) return found[0];
  const tok = randomBytes(24).toString("hex");
  tokens[tok] = uid;
  saveTokens(tokens);
  return tok;
}

export function userForToken(token) {
  if (!token) return null;
  const tokens = loadTokens();
  return tokens[String(token)] || null;
}

// المصدر الوحيد للرابط العام هو Cloudflare Quick Tunnel الموثّق.
// لا نقرأ إعداداً خارجياً للرابط ولا نُحوّل منفذاً محلياً إلى رابط معلن.
export function tunnelEnabled() {
  return process.env.DISABLE_TUNNEL !== "1";
}

function normalizePublicUrl(value) {
  const raw = String(value || "").trim().replace(/\/+$/, "");
  if (!raw) return null;
  const authority = raw.match(/^https:\/\/([^/?#]+)/i)?.[1] || "";
  if (authority.includes(":")) return null;
  try {
    const parsed = new URL(raw);
    const host = String(parsed.hostname || "").toLowerCase();
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") return null;
    if (!/^[a-z0-9-]+\.trycloudflare\.com$/i.test(host)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isSafePublicBase(value) {
  return Boolean(normalizePublicUrl(value));
}

/**
 * [v8.80.0] 🔒 أدوات العزل — إدارة توكنات المستخدمين.
 * كل مستخدم له توكن واحد ثابت؛ لا يمكن استعمال توكن شخص لرؤية شخص آخر.
 */

/** ينشئ (أو يُعيد) رابط الويب آب الخاص بمستخدم. */
export function ensureWebappAccess(uid) {
  uid = String(uid || "").trim();
  if (!uid) return { ok: false, reason: "no-uid" };
  const token = tokenForUser(uid);
  const base = webappBaseUrl();
  return { ok: true, token, url: base ? `${base}/webapp?token=${token}` : null, uid };
}

/** هل لهذا المستخدم توكن مسجّل؟ (لا يكشف التوكن) */
export function hasWebappAccess(uid) {
  try { return Object.values(loadTokens()).includes(String(uid)); } catch { return false; }
}

/** قائمة المستخدمين الذين لهم وصول (بلا توكنات) — للمالك فقط. */
export function webappAccessList() {
  try {
    const map = loadTokens();
    const counts = new Map();
    for (const uid of Object.values(map)) counts.set(String(uid), (counts.get(String(uid)) || 0) + 1);
    return [...counts.entries()].map(([uid, tokens]) => ({ uid, tokens }));
  } catch { return []; }
}

/** يُلغي وصول مستخدم (كل توكناته) — يمنعه فوراً. */
export function revokeWebappAccess(uid) {
  uid = String(uid || "").trim();
  if (!uid) return 0;
  try {
    const map = loadTokens();
    let n = 0;
    for (const [tok, u] of Object.entries(map)) if (String(u) === uid) { delete map[tok]; n++; }
    if (n) saveTokens(map);
    return n;
  } catch { return 0; }
}

/**
 * [v8.80.0] يمنح المالك وصولاً مؤكداً عند الإقلاع — يمنع إغلاقه خارج لوحته
 * بعد تشديد المصادقة. موجود من قبل؟ لا يتغيّر شيء.
 */
export function ensureOwnerAccess() {
  try {
    const uid = ownerUid();
    const existed = hasWebappAccess(uid);
    const acc = ensureWebappAccess(uid);
    return { ...acc, existed };
  } catch { return { ok: false }; }
}

export function webappBaseUrl() {
  if (!tunnelEnabled() || globalThis.__FW_PUBLIC_TRUSTED !== true) return null;
  return normalizePublicUrl(globalThis.__FW_PUBLIC_URL);
}

export function webappUrlFor(uid) {
  const tok = tokenForUser(uid);
  const base = webappBaseUrl();
  if (!base) return null;
  return `${base}/webapp?token=${tok}`;
}

/** الرابط العام الموحّد لأي صفحة (كل أزرار البوت تستخدمه). */
export function publicUrlFor(path = "/webapp", token = null) {
  const base = webappBaseUrl();
  if (!base) return null;
  const rawPath = String(path || "/");
  if (/^https?:\/\//i.test(rawPath) || rawPath.includes("//") || rawPath.includes("#")) return null;
  const p = rawPath.startsWith("/") ? rawPath : "/" + rawPath;
  const sep = p.includes("?") ? "&" : "?";
  return token ? `${base}${p}${sep}token=${encodeURIComponent(token)}` : `${base}${p}`;
}

// لا يوجد fallback إلى localhost أو IP:port؛ قبل جاهزية النفق تكون النتيجة null.
export function webappLocalUrlFor() {
  return null;
}

// ═══════════════════════════════════════════════════════════════════
// [WEBAPP-OPEN v8.27.0] فتح الويب آب بلا أي شرط
// عندما يُفتح /webapp مباشرة (بلا توكن) نستخدم حساب المالك بدل رفض الطلب.
// لإيقاف هذا السلوك: WEBAPP_OPEN=false في البيئة أو {"open":false} في data/webapp-open.json
// ═══════════════════════════════════════════════════════════════════
export function ownerUid() {
  return String(process.env.DEVELOPER_ID || process.env.OWNER_ID || "7428421245");
}

export function webappOpenWithoutToken() {
  if (String(process.env.WEBAPP_OPEN).toLowerCase() === "false") return false;
  try {
    const file = join(DATA_DIR, "webapp-open.json");
    if (existsSync(file)) {
      const cfg = JSON.parse(readFileSync(file, "utf8"));
      if (cfg && cfg.open === false) return false;
    }
  } catch { }
  return true;
}

/**
 * المستخدم المقصود من الطلب — [v8.80.0] 🔒 عزل صارم بين المستخدمين.
 *
 * المشكلة التي أُصلحت: كان أي طلب بلا توكن (أو بتوكن عشوائي) يُعيد حساب المالك
 * تلقائياً ⇒ كل من يفتح رابط الويب آب يرى بيانات المالك (رقمه، رسائله، مجموعاته).
 *
 * القاعدة الآن:
 *   ① توكن صالح ⇒ صاحبه فقط. لا استثناء.
 *   ② بلا توكن ⇒ لا شيء (401)، إلا إذا كان الطلب من **جهاز المالك نفسه**
 *      (localhost) — حتى لا يُقفل المالك خارج لوحته.
 *   ③ توكن بصيغة صحيحة لكنه غير مسجّل ⇒ يُرفض ولا يُنسب للمالك.
 *
 * للفتح العام القديم (خطر): WEBAPP_OPEN=true + WEBAPP_ALLOW_ANON_OWNER=1
 */
export function resolveUid(req) {
  const token = String(
    req?.query?.token ||
    req?.headers?.["x-webapp-token"] ||
    (req?.headers?.authorization || "").replace(/^Bearer\s+/i, "")
  ).trim();

  // ① التوكن الصالح هو المصدر الوحيد للهوية
  if (token) {
    const uid = userForToken(token);
    if (uid) return String(uid);
    // توكن غير مسجّل ⇒ مرفوض. لا نُنسبه لأحد.
    return null;
  }

  // ② بلا توكن: لا شيء إطلاقاً. المالك يدخل برابطه أيضاً.
  //    سبب إلغاء استثناء localhost: نفق Cloudflare يوصل كل الطلبات من 127.0.0.1
  //    ⇒ أي شخص عبر الرابط العام كان يُعدّ «مالكاً» ويأخذ حسابه!
  //    من يريد الفتح العام القديم (خطر أمني) يُفعّله صراحةً بمتغيّر بيئة.
  if (String(process.env.WEBAPP_ALLOW_ANON_OWNER || "").toLowerCase() === "true") return ownerUid();
  return null;
}

/** هل الطلب صادر من نفس جهاز السيرفر؟ (بلا بروكسي) — للمرجع فقط. */
export function isLoopbackRequest(req) {
  // خلف نفق/بروكسي لا يمكن الوثوق بالعنوان: الهيدر يُزيّف بسهولة.
  if (req?.headers?.["x-forwarded-for"] || req?.headers?.["cf-connecting-ip"] || req?.headers?.["x-real-ip"]) return false;
  const ip = String(req?.socket?.remoteAddress || req?.connection?.remoteAddress || req?.ip || "")
    .replace(/^::ffff:/, "").split(",")[0].trim();
  return ip === "127.0.0.1" || ip === "::1";
}
