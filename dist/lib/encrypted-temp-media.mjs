// [DEV-ENCRYPTED-TEMP v1]
// تخزين مؤقت مشفّر لوسائط التشخيص: AES-256-GCM، ملف لكل رسالة، وTTL قصير.
// لا تُحفظ البايتات خاماً على القرص. مفتاح العملية يُقرأ من DEV_MEDIA_KEY إن وُجد،
// وإلا يُنشأ مرة واحدة بصلاحية 0600 داخل مجلد بيانات البوت (ولا يُعرض عبر الـAPI).

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MAGIC = Buffer.from("ALSMANU-ET1", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 ساعة: كافٍ لاختبار رسالة حقيقية دون احتفاظ دائم.
const MIN_TTL_MS = 60 * 60 * 1000;
const MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ITEM_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 256 * 1024 * 1024;

function envNumber(name, fallback, min, max) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function ttlFromEnv() {
  const hours = envNumber("DEV_MEDIA_TTL_HOURS", DEFAULT_TTL_MS / 3600000, MIN_TTL_MS / 3600000, MAX_TTL_MS / 3600000);
  return Math.round(hours * 60 * 60 * 1000);
}

function safeText(value, max = 300) {
  return String(value ?? "").slice(0, max);
}

function keyMaterialFromEnv() {
  const raw = String(process.env.DEV_MEDIA_KEY || process.env.DEVELOPER_MEDIA_KEY || "");
  if (!raw) return null;
  // الاشتقاق يجعل مفاتيح البيئة القصيرة صالحة أيضاً، دون الاحتفاظ بالقيمة نفسها.
  return createHash("sha256").update("alsmanu6:developer-media:").update(raw).digest();
}

function keyFileMaterial(file) {
  try {
    if (!existsSync(file)) return null;
    const raw = readFileSync(file);
    if (raw.length < 32) return null;
    return raw.subarray(0, 32);
  } catch {
    return null;
  }
}

function ensureKey(file) {
  const fromEnv = keyMaterialFromEnv();
  if (fromEnv) return { key: fromEnv, source: "environment" };
  const existing = keyFileMaterial(file);
  if (existing) return { key: existing, source: "file" };
  const key = randomBytes(32);
  try {
    mkdirSync(resolve(file, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(file, key, { flag: "wx", mode: 0o600 });
    try { chmodSync(file, 0o600); } catch { }
    return { key, source: "file" };
  } catch {
    // سباق إقلاع عمليتان: استخدم المفتاح الذي أنشأته العملية الأخرى.
    const race = keyFileMaterial(file);
    if (race) return { key: race, source: "file" };
    throw new Error("تعذر إنشاء مفتاح تخزين الوسائط المؤقت");
  }
}

function digestOf(uid, jid, id) {
  return createHash("sha256")
    .update(String(uid || ""), "utf8").update("\0")
    .update(String(jid || ""), "utf8").update("\0")
    .update(String(id || ""), "utf8")
    .digest("hex");
}

function fileNameOf(digest) { return `${digest}.bin`; }

function headerBuffer(meta, buffer, key) {
  const metaBytes = Buffer.from(JSON.stringify(meta), "utf8");
  const plain = Buffer.allocUnsafe(4 + metaBytes.length + buffer.length);
  plain.writeUInt32BE(metaBytes.length, 0);
  metaBytes.copy(plain, 4);
  buffer.copy(plain, 4 + metaBytes.length);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, tag, encrypted]);
}

function decodeFile(raw, key) {
  if (!Buffer.isBuffer(raw) || raw.length < MAGIC.length + IV_BYTES + TAG_BYTES + 4) throw new Error("ملف وسائط مؤقت غير صالح");
  if (!raw.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("صيغة ملف الوسائط غير معروفة");
  const ivStart = MAGIC.length;
  const tagStart = ivStart + IV_BYTES;
  const dataStart = tagStart + TAG_BYTES;
  const iv = raw.subarray(ivStart, tagStart);
  const tag = raw.subarray(tagStart, dataStart);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(raw.subarray(dataStart)), decipher.final()]);
  if (plain.length < 4) throw new Error("بيانات وسائط ناقصة");
  const metaLength = plain.readUInt32BE(0);
  if (metaLength <= 0 || metaLength > plain.length - 4) throw new Error("رأس وسائط غير صالح");
  const meta = JSON.parse(plain.subarray(4, 4 + metaLength).toString("utf8"));
  return { meta, buffer: plain.subarray(4 + metaLength) };
}

export function createEncryptedTempMediaStore({ root, ttlMs = ttlFromEnv(), maxItemBytes = DEFAULT_MAX_ITEM_BYTES, maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES, clock = Date.now } = {}) {
  const directory = resolve(String(root || join(process.cwd(), "bot-data", "developer-media")));
  const keyFile = join(directory, ".media-key");
  const ttl = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Number(ttlMs) || DEFAULT_TTL_MS));
  const itemLimit = Math.min(DEFAULT_MAX_ITEM_BYTES, Math.max(1024, Number(maxItemBytes) || DEFAULT_MAX_ITEM_BYTES));
  const totalLimit = Math.min(DEFAULT_MAX_TOTAL_BYTES, Math.max(itemLimit, Number(maxTotalBytes) || DEFAULT_MAX_TOTAL_BYTES));
  let keyInfo = null;

  const key = () => {
    if (!keyInfo) keyInfo = ensureKey(keyFile);
    return keyInfo.key;
  };
  const fileFor = (uid, jid, id) => join(directory, fileNameOf(digestOf(uid, jid, id)));
  const now = () => { const value = Number(clock()); return Number.isFinite(value) ? value : Date.now(); };

  async function ready() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try { await chmod(directory, 0o700); } catch { }
    key();
  }

  async function readEntry(file, includeBuffer = true) {
    const raw = await readFile(file);
    const decoded = decodeFile(raw, key());
    const meta = { ...decoded.meta, file: String(file).split(/[\\/]/).pop(), storedBytes: raw.length };
    return { meta, buffer: includeBuffer ? decoded.buffer : null };
  }

  async function files() {
    try {
      await ready();
      return (await readdir(directory)).filter((name) => /^[a-f0-9]{64}\.bin$/.test(name));
    } catch {
      return [];
    }
  }

  async function prune() {
    const removed = [];
    const entries = [];
    for (const name of await files()) {
      const file = join(directory, name);
      try {
        const item = await readEntry(file, false);
        const expired = Number(item.meta.expiresAt || 0) <= now();
        if (expired) { await rm(file, { force: true }); removed.push(name); continue; }
        const st = await stat(file);
        entries.push({ name, file, size: st.size, createdAt: Number(item.meta.createdAt || st.mtimeMs) });
      } catch {
        try { await rm(file, { force: true }); removed.push(name); } catch { }
      }
    }
    let total = entries.reduce((sum, x) => sum + x.size, 0);
    let liveItems = entries.length;
    if (total > totalLimit) {
      entries.sort((a, b) => a.createdAt - b.createdAt);
      for (const item of entries) {
        if (total <= totalLimit) break;
        try { await rm(item.file, { force: true }); total -= item.size; liveItems--; removed.push(item.name); } catch { }
      }
    }
    return { removed, totalBytes: Math.max(0, total), items: Math.max(0, liveItems) };
  }

  async function put(uid, jid, id, input, meta = {}) {
    const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
    if (!uid || !jid || !id || !buffer.length) return { ok: false, reason: "بيانات الوسيط ناقصة" };
    if (buffer.length > itemLimit) return { ok: false, reason: `الوسيط أكبر من الحد (${itemLimit} بايت)` };
    await ready();
    const createdAt = now();
    const record = {
      version: 1,
      uid: safeText(uid, 120),
      jid: safeText(jid, 180),
      id: safeText(id, 180),
      kind: safeText(meta.kind || "unknown", 30),
      mimetype: safeText(meta.mimetype || "application/octet-stream", 120),
      bytes: buffer.length,
      createdAt,
      expiresAt: createdAt + ttl,
      source: safeText(meta.source || "diagnostic", 60),
    };
    const encoded = headerBuffer(record, buffer, key());
    const file = fileFor(uid, jid, id);
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(5).toString("hex")}`;
    await writeFile(tmp, encoded, { mode: 0o600 });
    try { await chmod(tmp, 0o600); } catch { }
    await rename(tmp, file);
    await prune();
    return { ok: true, ...record, file: fileNameOf(digestOf(uid, jid, id)), encrypted: true };
  }

  async function get(uid, jid, id) {
    if (!uid || !jid || !id) return null;
    const file = fileFor(uid, jid, id);
    try {
      const item = await readEntry(file, true);
      if (Number(item.meta.expiresAt || 0) <= now()) { await rm(file, { force: true }); return null; }
      return { ...item, encrypted: true };
    } catch { return null; }
  }

  async function remove(uid, jid, id) {
    try { await rm(fileFor(uid, jid, id), { force: true }); return true; } catch { return false; }
  }

  async function list(uid = null, limit = 100) {
    const out = [];
    for (const name of await files()) {
      try {
        const item = await readEntry(join(directory, name), false);
        if (uid && String(item.meta.uid) !== String(uid)) continue;
        if (Number(item.meta.expiresAt || 0) <= now()) continue;
        out.push({ ...item.meta, encrypted: true, file: name });
      } catch { }
    }
    return out.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).slice(0, Math.max(1, Math.min(500, Number(limit) || 100)));
  }

  async function clear(uid = null) {
    let count = 0;
    for (const name of await files()) {
      const file = join(directory, name);
      let match = !uid;
      if (uid) { try { match = String((await readEntry(file, false)).meta.uid) === String(uid); } catch { match = false; } }
      if (match) { try { await rm(file, { force: true }); count++; } catch { } }
    }
    return count;
  }

  async function stats() {
    await prune();
    const rows = await list();
    let bytes = 0;
    for (const name of await files()) { try { bytes += (await stat(join(directory, name))).size; } catch { } }
    return {
      encrypted: true,
      algorithm: "AES-256-GCM",
      ttlMs: ttl,
      ttlHours: Math.round(ttl / 360000) / 10,
      directory,
      items: rows.length,
      bytes,
      maxItemBytes: itemLimit,
      maxTotalBytes: totalLimit,
      keySource: keyInfo?.source || (process.env.DEV_MEDIA_KEY || process.env.DEVELOPER_MEDIA_KEY ? "environment" : "file"),
      keyFingerprint: createHash("sha256").update(key()).digest("hex").slice(0, 16),
      files: rows,
    };
  }

  return { put, get, remove, list, clear, prune, stats, config: () => ({ directory, ttlMs: ttl, ttlHours: Math.round(ttl / 360000) / 10, encrypted: true, algorithm: "AES-256-GCM" }) };
}
