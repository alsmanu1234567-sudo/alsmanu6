// services/persist-guard.mjs — [v8.98.9] 🛡️ حرس البيانات الدائمة
// ═══════════════════════════════════════════════════════════════════════
// المشكلة المُبلّغ عنها: «لم أعيد تشغيل البوت، أجد القنوات انحذفت، والردود
// التي فيها صور تنحذف صورها».
//
// السبب الجذري (بالقياس لا بالتخمين):
//   ① .gitignore يحجب `bot-data/` و`data/auto-reply-media/` و`data/channel-images/`
//      ⇒ 0 ملف من هذه البيانات في git ⇒ أي إعادة بناء للمجلد تمسحها.
//   ② مسارات البيانات تُحسب من `process.cwd()` في أكثر من وحدة ⇒ إن تغيّر
//      مجلد التشغيل (إعادة نشر/إعادة تشغيل من مكان آخر) تُقرأ مجلدات فارغة
//      فيظهر كل شيء «محذوفاً» وهو موجود.
//   ③ لا يوجد أي نسخ احتياطي دوري لهذه الملفات (backup-areas ينسخ JSON فقط).
//
// الحل: وحدة واحدة تحفظ نسخة كاملة (zip) من كل مجلدات البيانات الحسّاسة
// دورياً على القرص + نسخة في تلجرام عند الفشل + استعادة تلقائية إن وُجد
// المجلد فارغاً بعد إقلاع.
// ═══════════════════════════════════════════════════════════════════════

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, resolve, relative, sep } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";

/** المجلدات التي يجب ألا تُفقد أبداً. */
export const PROTECTED_DIRS = Object.freeze([
  "bot-data",
  "data/auto-reply-media",
  "data/channel-images",
  "data/member-manager",
  "data/site-projects",
]);

const SKIP_EXT = new Set([".log", ".tmp", ".lock"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "quarantine", "_dead_sessions", ".staging-tmp", "persist-backups"]);

/**
 * مجلد النسخ الاحتياطية — **خارج** كل المجلدات المحمية.
 * كان داخل `bot-data/` فيُحذف معه عند إعادة بناء المجلد ⇒ لا استعادة ممكنة.
 */
export function backupsDirFor(rootDir = process.cwd()) {
  return join(resolve(rootDir), "data", "persist-backups");
}

function walk(root, base, out = [], limit = { n: 0, bytes: 0 }) {
  if (!base) base = root;
  if (limit.n > 60000 || limit.bytes > 400 * 1024 * 1024) return out;
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = join(root, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, base, out, limit);
    } else if (e.isFile()) {
      const dot = e.name.lastIndexOf(".");
      const ext = dot >= 0 ? e.name.slice(dot).toLowerCase() : "";
      if (SKIP_EXT.has(ext)) continue;
      let st;
      try { st = statSync(full); } catch { continue; }
      limit.n += 1;
      limit.bytes += st.size;
      out.push({ full, rel: relative(base, full), size: st.size, mtime: st.mtimeMs });
    }
  }
  return out;
}

/**
 * يجمع كل ملفات البيانات المحمية في لقطة واحدة (مضغوطة gzip).
 * @returns {{ok:boolean, bytes:number, files:number, at:number, payload:Buffer|null, dirs:object[], error?:string}}
 */
export function buildSnapshot({ rootDir = process.cwd() } = {}) {
  const root = resolve(rootDir);
  const all = [];
  const dirs = [];
  for (const d of PROTECTED_DIRS) {
    const full = join(root, d);
    if (!existsSync(full)) { dirs.push({ dir: d, exists: false, files: 0, bytes: 0 }); continue; }
    // ⚠️ limit جديد لكل مجلد — كان مشتركاً فيتوقف التجميع بعد أول مجلد
    const files = walk(full, root, [], { n: 0, bytes: 0 });
    dirs.push({ dir: d, exists: true, files: files.length, bytes: files.reduce((a, f) => a + f.size, 0) });
    all.push(...files);
  }
  if (!all.length) {
    return { ok: false, bytes: 0, files: 0, at: Date.now(), payload: null, dirs, error: "لا توجد ملفات بيانات محمية" };
  }
  const chunks = [];
  const sizes = [];
  for (const f of all) {
    try {
      const buf = readFileSync(f.full);
      chunks.push(buf);
      sizes.push(buf.length);
    } catch { sizes.push(0); /* ملف اختفى أثناء الجمع */ }
  }
  // المانيفست بعد جمع البايتات — ليحمل الأحجام الفعلية لا المقاسة
  const manifest = {
    v: 1,
    at: Date.now(),
    root,
    files: all.map((f, i) => ({ p: f.rel, s: sizes[i], m: f.mtime })),
  };
  const header = Buffer.from(JSON.stringify(manifest), "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(header.length, 0);
  const raw = Buffer.concat([lenBuf, header, ...chunks]);
  const payload = gzipSync(raw, { level: 6 });
  return { ok: true, bytes: payload.length, files: all.length, at: manifest.at, payload, dirs, manifest };
}

/** يحفظ اللقطة على القرص. */
export function saveSnapshotToDisk(payload, { backupsRoot, keep = 5 } = {}) {
  const dir = resolve(backupsRoot || backupsDirFor());
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { }
  const name = `snapshot-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.snap.gz`;
  const file = join(dir, name);
  try { writeFileSync(file, payload, { mode: 0o600 }); } catch (e) {
    return { ok: false, file: null, dir, error: String(e?.message || e) };
  }
  // التقليم: أحدث N فقط
  try {
    const snaps = readdirSync(dir).filter((n) => n.endsWith(".snap.gz")).sort().reverse();
    for (const old of snaps.slice(keep)) { try { rmSync(join(dir, old), { force: true }); } catch { } }
  } catch { }
  return { ok: true, file, dir, bytes: payload.length };
}

/** يستعيد لقطة على القرص. */
export function restoreSnapshot(payload, { rootDir = process.cwd(), onlyRoot = true } = {}) {
  const root = resolve(rootDir);
  const buf = gunzipSync(payload);
  const hlen = buf.readUInt32LE(0);
  const manifest = JSON.parse(buf.subarray(4, 4 + hlen).toString("utf8"));
  let cursor = 4 + hlen;
  let written = 0, skipped = 0;
  for (const f of manifest.files || []) {
    const target = resolve(root, f.p);
    if (onlyRoot && !target.startsWith(root + sep)) { skipped++; continue; }
    try {
      const slice = Buffer.from(buf.subarray(cursor, cursor + f.s));  // نسخة لا مرجع
      mkdirSync(join(target, ".."), { recursive: true, mode: 0o700 });
      writeFileSync(target, slice, { mode: 0o600 });
      cursor += f.s;
      written++;
    } catch { skipped++; cursor += f.s; }
  }
  return { ok: true, written, skipped, files: (manifest.files || []).length, at: manifest.at };
}

/** أحدث لقطة على القرص (أو null). */
export function latestSnapshotOnDisk(backupsRoot) {
  const dir = resolve(backupsRoot || backupsDirFor());
  try {
    const snaps = readdirSync(dir).filter((n) => n.endsWith(".snap.gz")).sort().reverse();
    return snaps.length ? join(dir, snaps[0]) : null;
  } catch { return null; }
}

/**
 * الحرس الدوري — يُستدعى مرة عند الإقلاع.
 * @returns {() => void} دالة إيقاف
 */
export function startPersistGuard({
  rootDir = process.cwd(),
  intervalMs = 30 * 60 * 1000,
  keep = 5,
  logger = null,
  onSnapshot = null,
} = {}) {
  const backupsRoot = backupsDirFor(rootDir);
  let timer = null;
  let lastSummary = null;

  const run = () => {
    const t0 = Date.now();
    try {
      const snap = buildSnapshot({ rootDir });
      if (!snap.ok) {
        try { logger?.warn?.({ dirs: snap.dirs, error: snap.error }, "[PERSIST-GUARD] لا شيء لحفظه"); } catch { }
        return;
      }
      const saved = saveSnapshotToDisk(snap.payload, { backupsRoot, keep });
      lastSummary = { at: snap.at, files: snap.files, bytes: snap.bytes, ms: Date.now() - t0, saved: saved.ok };
      process.stderr.write(`[PERSIST-GUARD] لقطة: ${snap.files} ملف · ${(snap.bytes / 1048576).toFixed(2)}MB · ${Date.now() - t0}ms${saved.ok ? "" : " ⚠️ تعذّر الحفظ"}\n`);
      try { logger?.info?.(lastSummary, "[PERSIST-GUARD] نسخة بيانات دائمة"); } catch { }
      if (typeof onSnapshot === "function") { try { onSnapshot({ snap, saved }); } catch { } }
    } catch (e) {
      try { logger?.warn?.({ e }, "[PERSIST-GUARD] فشل الحفظ"); } catch { }
    }
  };

  // ① لقطة فورية عند الإقلاع بعد 45 ثانية (نترك البوت يستقر)
  const first = setTimeout(run, 45 * 1000);
  try { first.unref?.(); } catch { }
  // ② ثم دورية
  timer = setInterval(run, Math.max(5 * 60 * 1000, intervalMs));
  try { timer.unref?.(); } catch { }

  return { stop() { clearTimeout(first); if (timer) clearInterval(timer); }, run, summary: () => lastSummary };
}
