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

/** المستخدم المقصود من الطلب: التوكن أولاً، ثم المالك عند الفتح الحر. */
export function resolveUid(req) {
  const token =
    req?.query?.token ||
    req?.headers?.["x-webapp-token"] ||
    (req?.headers?.authorization || "").replace(/^Bearer\s+/i, "");
  const uid = userForToken(token);
  if (uid) return String(uid);
  const open = webappOpenWithoutToken();
  // [v8.49.1] توكن بصيغة صحيحة (hex) لكنه غير مسجّل — غالباً ضاع بعد نشر جديد.
  // لا نكسر رابط المستخدم: نستخدم حساب المالك ما دام الفتح الحر مفعّلاً.
  if (open && /^[a-f0-9]{24,64}$/i.test(String(token || "").trim())) {
    try { const t = tokenForUser(ownerUid()); if (!t) {} else { const tokens = loadTokens(); if (!tokens[String(token)]) { tokens[String(token)] = ownerUid(); saveTokens(tokens); } } } catch {}
    return ownerUid();
  }
  return open ? ownerUid() : null;
}
