// dist/lib/contacts.mjs — [CHATS v8.58.0] دفتر جهات وأسماء محادثات الويب آب
// ═══════════════════════════════════════════════════════════════════════════════
// قسم «الشات» يعرض كل من راسلك على واتساب. مصدر المحادثات هو سجل الرسائل
// (chat-log) لأنه يسجّل كل رسالة واردة تلقائياً، وهذا الملف يضيف ما لا يعرفه
// السجل: اسم مخصّص يغيّره المالك، وجهات مضافة يدوياً برقم، وإخفاء محادثة.
// كل شيء محفوظ في bot-data (خارج المستودع) وبحدود صريحة.
// ═══════════════════════════════════════════════════════════════════════════════
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = process.env.BOT_DATA_DIR || join(process.env.BOT_BASE_DIR || PROJECT_DIR, "bot-data");
const FILE = join(DATA_DIR, "wa-contacts.json");

const MAX_CONTACTS = 800;
const MAX_NAME = 60;

let cache = null;

function load() {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(readFileSync(FILE, "utf8"));
    cache = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { cache = {}; }
  return cache;
}

function persist() {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE, JSON.stringify(load(), null, 2), "utf8");
  } catch { }
}

const uidKey = (uid) => String(uid || "").trim();

/** أرقام فقط، مع إزالة الأصفار والبادئات غير الرقمية. */
export function normalizePhone(phone) {
  return String(phone || "").replace(/[^\d]/g, "").replace(/^0+/, "");
}

export function jidForPhone(phone, domain = "s.whatsapp.net") {
  const digits = normalizePhone(phone);
  if (!/^\d{7,15}$/.test(digits)) throw new Error("رقم غير صالح — اكتب الرقم مع رمز الدولة بلا + أو مسافات");
  return `${digits}@${domain}`;
}

/** يحوّل أي jid إلى رقمه فقط (بلا جهاز أو نطاق). */
export function numberFromJid(jid) {
  return String(jid || "").split("@")[0].split(":")[0].replace(/[^\d]/g, "");
}

export function isDirectJid(jid) {
  return /@s\.whatsapp\.net$/i.test(String(jid || ""));
}

// [CHATS v8.59.1] واتساب صار يخفي أرقام كثير من المرسلين ويرسل معرّفاً
// داخلياً @lid. كان قسم الشات يستبعدها تماماً ⇒ «الناس تراسلني ولا يظهر أحد».
export function isLidJid(jid) {
  return /@lid$/i.test(String(jid || ""));
}

/** أي معرّف محادثة فردية: رقم @s.whatsapp.net أو معرّف @lid. */
export function isChatJid(jid) {
  return isDirectJid(jid) || isLidJid(jid);
}

/** رقم مقروء من أي معرّف (يعمل مع @lid أيضاً — الرقم هو المعرّف نفسه). */
export function displayNumber(jid) {
  const digits = numberFromJid(jid);
  return digits || String(jid || "").split("@")[0];
}

export function getContact(uid, jid) {
  const book = load()[uidKey(uid)] || {};
  return book[String(jid || "")] || null;
}

export function listContacts(uid) {
  const book = load()[uidKey(uid)] || {};
  return Object.entries(book).map(([jid, value]) => ({ jid, ...value }));
}

function ensureBook(uid) {
  const key = uidKey(uid);
  if (!key) throw new Error("معرّف المستخدم غير صالح");
  const all = load();
  if (!all[key] || typeof all[key] !== "object") all[key] = {};
  return all[key];
}

function bounded(book) {
  const entries = Object.entries(book);
  if (entries.length <= MAX_CONTACTS) return;
  entries.sort((a, b) => Number(a[1]?.updatedAt || 0) - Number(b[1]?.updatedAt || 0));
  for (const [jid] of entries.slice(0, entries.length - MAX_CONTACTS)) delete book[jid];
}

/** يضيف/يحدّث جهة. `manual` تعني أنها أُضيفت بالرقم من القسم. */
export function upsertContact(uid, jid, patch = {}) {
  const cleanJid = String(jid || "").trim();
  if (!cleanJid) throw new Error("معرّف المحادثة مطلوب");
  const book = ensureBook(uid);
  const now = Date.now();
  const current = book[cleanJid] || { name: null, number: numberFromJid(cleanJid), manual: false, hidden: false, addedAt: now };
  const next = { ...current, ...patch, updatedAt: now };
  if (patch.name !== undefined) {
    const name = String(patch.name || "").trim().slice(0, MAX_NAME);
    next.name = name || null;
  }
  book[cleanJid] = next;
  bounded(book);
  persist();
  return { jid: cleanJid, ...next };
}

export function setName(uid, jid, name) {
  return upsertContact(uid, jid, { name });
}

export function addByPhone(uid, phone, name = "") {
  const jid = jidForPhone(phone);
  const contact = upsertContact(uid, jid, { name, manual: true, hidden: false });
  return contact;
}

export function hideChat(uid, jid, hidden = true) {
  return upsertContact(uid, jid, { hidden: hidden === true });
}

export function removeContact(uid, jid) {
  const book = ensureBook(uid);
  const key = String(jid || "");
  if (!book[key]) return false;
  if (book[key].manual) { delete book[key]; persist(); return true; }
  // محادثة موجودة من واتساب: لا تُحذف لأنها ستظهر مجدداً بأول رسالة — تُخفى.
  book[key] = { ...book[key], hidden: true, updatedAt: Date.now() };
  persist();
  return true;
}

export function _resetContactsForTest() { cache = {}; try { writeFileSync(FILE, "{}", "utf8"); } catch { } }

export const CONTACTS_FILE = FILE;
export const CONTACTS_MAX = MAX_CONTACTS;
