// services/developer/session-vault.mjs
// [v8.97.8] 📦 خزنة الجلسات — نسخ احتياطي كامل ومُتحقَّق لجلسات واتساب
//
// ⚠️ لماذا وُجد هذا الملف:
// تصدير/استيراد الجلسة في قسم الربط كان:
//   ① يقرأ الملفات ثم يكتبها بلا تحقق CRC ⇒ أرشيف "يبدو" سليماً وهو تالف.
//   ② يحذف الجلسة الحالية **قبل** التأكد أن الأرشيف صالح ⇒ خسارة الجلسة.
//   ③ لا يحفظ نسخة من الأرشيف على القرص ⇒ لا رجعة إن فسد الاستيراد.
//   ④ لا يقارن المجموعة الناتجة بالأصل ⇒ يقبل جلسة ناقصة بصمت.
//
// هذا الملف يعالج ذلك كله:
//   • نسخة على القرص في `backups/sessions/` (منفصلة عن مجلدات الجلسات).
//   • نسخة عبر نفق الملفات (server-files) في مجلد الوحدات — تُنسخ يدوياً.
//   • تحقق ثلاثي: CRC + حجم + مقارنة بايت ببايت بعد الكتابة.
//   • لا يُحذف أي شيء إلا بعد نجاح التحقق الكامل.
//   • بيانات المستخدم (getUser) لا تُلمس إطلاقاً — مسار مختلف تماماً.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { createZip, readZip } from "../zip-lite.mjs";

const MANIFEST_NAME = "_vault-manifest.json";
const CRITICAL = [
  "creds.json",
  "app-state-sync-key-",   // أي ملف يبدأ به
  "app-state-sync-version",
  "pre-key-",
  "session-",
  "sender-key-",
  "identity-key-",
  "device-list-",
];

/** المجلدات الممنوعة — لا نلمس بيانات المستخدم أو الإعدادات */
const FORBIDDEN_DIRS = new Set(["data", "users", "backups", "node_modules", ".git", "sessions", "wa-sessions"]);

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** يمشي مجلد جلسة ويعيد [{rel, full, size}] دون قراءة المحتوى */
export function listSessionFiles(dir, { skipStaging = false } = {}) {
  const out = [];
  const walk = (current, prefix) => {
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (FORBIDDEN_DIRS.has(entry.name)) continue;
        // مجلد .staging-* أنشأته الخزنة بنفسها — يجب فحصه، وإلا فشل التحقق دائماً
        if (skipStaging && entry.name.startsWith(".staging-")) continue;
        walk(full, rel);
      } else if (entry.isFile()) {
        try {
          const st = statSync(full);
          out.push({ rel, full, size: st.size, mtimeMs: st.mtimeMs });
        } catch { }
      }
    }
  };
  walk(dir, "");
  return out;
}

/** تحليل صحة الجلسة قبل أي نسخ — يمنع تصدير جلسة ناقصة */
export function inspectSession(dir) {
  const files = listSessionFiles(dir);
  const names = files.map((f) => f.rel);
  const hasCreds = names.some((n) => n === "creds.json" || n.endsWith("/creds.json"));
  let creds = null;
  let phone = null;
  let ok = hasCreds;
  const problems = [];   // قاتلة: تمنع الاستخدام (لا رقم، creds غير مقروء)
  const warnings = [];   // تنبيهات: مفتاح ناقص لا يمنع الاسترداد — واتساب يعيد توليده

  if (hasCreds) {
    try {
      const p = files.find((f) => f.rel === "creds.json" || f.rel.endsWith("/creds.json"));
      creds = JSON.parse(readFileSync(p.full, "utf8"));
      phone = String(creds?.me?.id || "").split("@")[0].split(":")[0].replace(/\D/g, "") || null;
      if (!phone || phone.length < 8) problems.push("creds.json لا يحتوي معرّف رقم صالح (me.id)");
      // [v8.97.8] 🎯 فرق جوهري: غياب noiseKey/signedIdentityKey **لا يكسر** الجلسة.
      // @whiskey لا يفشل إلا عند غياب creds أو me.id. اشتراط كل المفاتيح هنا كان
      // يرفض نسخاً قابلة للاستخدام ⇒ يعود عطل «الجلسة م بتجي» من باب آخر.
      if (!creds?.noiseKey?.private) warnings.push("creds.json ناقص noiseKey.private (اتصال قد يحتاج مصافحة جديدة)");
      if (!creds?.signedIdentityKey?.private) warnings.push("creds.json ناقص signedIdentityKey (اتصال قد يحتاج مصافحة جديدة)");
    } catch (e) {
      problems.push(`creds.json غير قابل للقراءة: ${String(e?.message || e).slice(0, 100)}`);
      ok = false;
    }
  } else {
    problems.push("creds.json مفقود — هذه ليست جلسة واتساب");
  }

  const counts = {
    preKeys: names.filter((n) => /(^|\/)pre-key-\d+\.json$/.test(n)).length,
    sessions: names.filter((n) => /(^|\/)session-.*\.json$/.test(n)).length,
    appStateKeys: names.filter((n) => /app-state-sync-key-.*\.json$/.test(n)).length,
    appStateVersion: names.some((n) => n.includes("app-state-sync-version")),
    senderKeys: names.filter((n) => /sender-key-/.test(n)).length,
  };

  // الجلسة السليمة تحتاج مفاتيح pre-key وسجلات session فعلية
  if (hasCreds && counts.preKeys === 0) warnings.push("لا توجد مفاتيح pre-key — سيُعيد واتساب توليدها");
  if (hasCreds && counts.sessions === 0) warnings.push("لا توجد سجلات session — تُبنى عند أول مصافحة");
  if (problems.length) ok = false;

  return {
    ok,
    hasCreds,
    phone,
    files: files.length,
    bytes: files.reduce((a, f) => a + f.size, 0),
    counts,
    problems,
    warnings,
    names,
    me: creds?.me ? { id: creds.me.id, name: creds.me.name || null } : null,
  };
}

/**
 * يُنشئ حزمة نسخ احتياطي كاملة ومُتحقَّقة.
 * @returns {{ ok, zip, manifest, inspect, error? }}
 */
export function buildBackup(dir, { label = "" } = {}) {
  const inspect = inspectSession(dir);
  if (!inspect.hasCreds) {
    return { ok: false, error: inspect.problems[0] || "ليست جلسة واتساب", inspect };
  }
  // [v8.98.4] 🔴 سبب «أضغط تصدير فلا يصلني ملف»: سباق مع البوت الحيّ.
  //
  // الجلسة التي تُصدَّر هي جلسة **قيد الاستخدام**. وBaileys يحذف ملفات
  // `pre-key-*.json` المستهلكة باستمرار. فبين `listSessionFiles` (يقرأ الأسماء)
  // و`readFileSync` بضعة أسطر لاحقاً، يكون الملف قد اختفى ⇒ ENOENT ⇒
  // buildBackup كله يفشل ⇒ **لا ملف إطلاقاً**. قياس حقيقي على السيرفر:
  // 15,489 ملفاً، وفشل عند `pre-key-60.json` بعد 5.1 ثانية.
  //
  // الإصلاح: الملف الذي يختفي **بين الفحص والقراءة** لا يُسقِط النسخة.
  // - جولة أولى: نقرأ كل ما هو موجود الآن
  // - جولة ثانية: نُعيد المحاولة للملفات التي اختفت (قد تكون أُعيد توليدها)
  // - وأي ملف يبقى مفقوداً: يُسجَّل في `skipped`، ويُذكر في البيان
  // النتيجة: نفس الملفات التي يحتاجها واتساب فعلاً، وبلا فشل كاذب.
  const listed = listSessionFiles(dir, { skipStaging: true });
  const readOk = new Map();   // rel → Buffer
  const skipped = [];
  let pending = listed;

  for (let round = 0; round < 2 && pending.length; round++) {
    const again = [];
    for (const f of pending) {
      let data;
      try { data = readFileSync(f.full); } catch (e) {
        if (e?.code === "ENOENT") { again.push(f); continue; }
        // خطأ حقيقي (صلاحيات/قرص) — هذا يستحق الإبلاغ لا التجاهل
        return { ok: false, error: `تعذّر قراءة ${f.rel}: ${e?.message || e}`, inspect };
      }
      readOk.set(f.rel, data);
    }
    if (!again.length) { pending = []; break; }
    pending = again;
    if (round === 0) {
      // انتظار قصير جداً: ملفات pre-key تُكتب ذرّياً، فقد تعود في اللحظة التالية
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120); } catch { }
      // أعِد قراءة الأسماء — قد تكون الملفات أُعيد إنشاؤها
      pending = pending.filter((f) => existsSync(f.full));
    }
  }
  for (const f of pending) skipped.push(f.rel);

  const files = listed;
  const entries = [];
  const manifestFiles = [];
  for (const f of files) {
    const data = readOk.get(f.rel);
    if (!data) continue;
    entries.push({ name: f.rel, data });
    manifestFiles.push({ name: f.rel, size: data.length, sha256: sha256(data) });
  }
  const manifest = {
    format: 1,
    createdAt: new Date().toISOString(),
    label: String(label || "").slice(0, 80),
    phone: inspect.phone,
    me: inspect.me,
    fileCount: manifestFiles.length,
    totalBytes: manifestFiles.reduce((a, f) => a + f.size, 0),
    inspect: { counts: inspect.counts, problems: inspect.problems },
    files: manifestFiles,
  };
  if (skipped.length) manifest.skipped = skipped;   // ملفات اختفت أثناء البناء (لا تُبطل النسخة)
  entries.push({ name: MANIFEST_NAME, data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8") });
  const zip = createZip(entries);

  // تحقق ذاتي فوري: نقرأ ما كتبناه ونقارن كل بايت
  const verify = verifyBackup(zip);
  if (!verify.ok) {
    return { ok: false, error: `فشل التحقق الذاتي بعد البناء: ${verify.problems.join(" · ")}`, inspect, manifest };
  }
  return { ok: true, zip, manifest, inspect, verify };
}

/**
 * يتحقق من حزمة نسخ احتياطي بالكامل: CRC + الحجم + SHA-256 لكل ملف.
 * @returns {{ ok, manifest, problems, files }}
 */
export function verifyBackup(zipBuffer) {
  const problems = [];
  let entries;
  try {
    entries = readZip(zipBuffer); // readZip يتحقق من CRC (v8.97.8)
  } catch (e) {
    return { ok: false, problems: [`الأرشيف غير قابل للقراءة: ${String(e?.message || e).slice(0, 140)}`], manifest: null, files: [], entries: [] };
  }
  const manifestEntry = entries.find((e) => e.name === MANIFEST_NAME);
  if (!manifestEntry) {
    // أرشيف قديم بلا بيان: نُرجع المحتوى ليقرأ المستورد creds.json مباشرة
    return { ok: false, legacy: true, problems: ["لا يوجد بيان (manifest) في الأرشيف — نسخة قديمة أو تالفة"], manifest: null, files: entries.map((e) => e.name), entries };
  }
  let manifest;
  try { manifest = JSON.parse(manifestEntry.data.toString("utf8")); }
  catch (e) { return { ok: false, problems: [`البيان غير قابل للقراءة: ${e?.message || e}`], manifest: null, files: [], entries }; }

  const byName = new Map(entries.map((e) => [e.name, e.data]));
  for (const f of manifest.files || []) {
    const data = byName.get(f.name);
    if (!data) { problems.push(`ملف مفقود: ${f.name}`); continue; }
    if (data.length !== f.size) { problems.push(`حجم مختلف: ${f.name} (${data.length} ≠ ${f.size})`); continue; }
    if (sha256(data) !== f.sha256) problems.push(`بصمة مختلفة: ${f.name}`);
  }
  if (!manifest.files?.some((f) => f.name === "creds.json" || f.name.endsWith("/creds.json"))) {
    problems.push("creds.json مفقود من البيان");
  }
  return { ok: problems.length === 0, problems, manifest, files: entries.map((e) => e.name), entries };
}

/**
 * يستعيد نسخة إلى مجلد **مؤقت** أولاً، ويتحقق، ثم يبدّل بأمان.
 * لا يحذف الجلسة الحالية إلا بعد نجاح كل شيء.
 */
export function restoreToStaging(zipBuffer, stagingDir) {
  const verify = verifyBackup(zipBuffer);
  if (!verify.ok) return { ok: false, problems: verify.problems, verify };
  try { rmSync(stagingDir, { recursive: true, force: true }); } catch { }
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  const entries = readZip(zipBuffer);
  let written = 0;
  for (const entry of entries) {
    if (entry.name === MANIFEST_NAME) continue;
    const name = String(entry.name || "").replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!name || name.includes("..") || name.startsWith("/")) continue;
    const dest = join(stagingDir, name);
    const rel = relative(stagingDir, dest);
    if (rel.startsWith("..") || rel.startsWith(sep)) continue;
    try {
      const parent = dest.slice(0, dest.lastIndexOf(sep)) || stagingDir;
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      writeFileSync(dest, entry.data, { mode: 0o600 });
      written += 1;
    } catch (e) {
      return { ok: false, problems: [`تعذّر كتابة ${name}: ${e?.message || e}`], verify };
    }
  }
  // تحقق بعد الكتابة: نقرأ المجلد المؤقت ونقارن البصمات
  const after = inspectSession(stagingDir);
  const staged = listSessionFiles(stagingDir);
  const byName = new Map(staged.map((f) => [f.rel, f.full]));
  const mismatched = [];
  for (const f of verify.manifest.files || []) {
    const full = byName.get(f.name);
    if (!full) { mismatched.push(`مفقود بعد الكتابة: ${f.name}`); continue; }
    try {
      if (sha256(readFileSync(full)) !== f.sha256) mismatched.push(`بصمة مختلفة بعد الكتابة: ${f.name}`);
    } catch (e) { mismatched.push(`تعذّر قراءة ${f.name}`); }
  }
  if (mismatched.length) return { ok: false, problems: mismatched, verify, written };
  return { ok: true, written, verify, inspect: after, phone: verify.manifest.phone || after.phone, manifest: verify.manifest };
}

/** يكتب نسخة على القرص في مجلد منفصل تماماً عن مجلدات الجلسات */
export function saveBackupToDisk(backupsRoot, zipBuffer, { sessionKey, phone }) {
  const dir = join(backupsRoot, "sessions");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(dir, `wa-${phone || "unknown"}-${stamp}.zip`);
  writeFileSync(file, zipBuffer, { mode: 0o600 });
  const check = verifyBackup(readFileSync(file));
  return { file, dir, ok: check.ok, problems: check.problems, bytes: zipBuffer.length, digest: sha256(zipBuffer).slice(0, 16) };
}

/** قائمة النسخ المحفوظة على القرص */
export function listBackupsOnDisk(backupsRoot) {
  const dir = join(backupsRoot, "sessions");
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".zip")); } catch { return []; }
  return names.map((n) => {
    const full = join(dir, n);
    let st = null;
    try { st = statSync(full); } catch { }
    let info = null;
    try { info = verifyBackup(readFileSync(full)); } catch { }
    return {
      name: n,
      file: full,
      bytes: st?.size || 0,
      mtime: st?.mtimeMs || 0,
      valid: Boolean(info?.ok),
      phone: info?.manifest?.phone || null,
      createdAt: info?.manifest?.createdAt || null,
      files: info?.manifest?.fileCount || 0,
      problems: info?.problems || [],
    };
  }).sort((a, b) => b.mtime - a.mtime);
}

export const VAULT_MANIFEST_NAME = MANIFEST_NAME;

/**
 * [v8.97.8] تثبيت آمن لنسخة مستخرجة من الأرشيف.
 * الترتيب الذي يمنع «كسر الجلسة»:
 *   ① فكّ إلى مجلد مجاور مؤقت (نفس الجهاز ⇒ rename ذرّي)
 *   ② تحقق من المجلد المؤقت
 *   ③ انقل الحالي إلى الحجر (لا حذف)
 *   ④ ثبّت المؤقت
 *   ⑤ فحص نهائي، وإن فشل ⇒ رجوع كامل
 */
export function installFromStaging(stagingDir, targetDir, { quarantineRoot } = {}) {
  const problems = [];
  const staged = inspectSession(stagingDir);
  if (!staged.ok) return { ok: false, stage: "staging", problems: staged.problems, quarantined: null };
  if (!staged.phone) problems.push("لا رقم في creds.json");

  let quarantined = null;
  const root = quarantineRoot || join(dirname(targetDir), "..", "_dead_sessions");
  if (existsSync(targetDir)) {
    try {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const dest = join(root, `${basename(targetDir)}-${stamp}`);
      renameSync(targetDir, dest);
      quarantined = dest;
    } catch (e) {
      try { rmSync(stagingDir, { recursive: true, force: true }); } catch { }
      return { ok: false, stage: "quarantine", problems: [`تعذّر نقل الجلسة الحالية: ${e?.message || e}`], quarantined: null };
    }
  }
  try {
    renameSync(stagingDir, targetDir);
  } catch (e) {
    if (quarantined) { try { renameSync(quarantined, targetDir); } catch { } }
    try { rmSync(stagingDir, { recursive: true, force: true }); } catch { }
    return { ok: false, stage: "install", problems: [`تعذّر التثبيت: ${e?.message || e}`], quarantined };
  }
  const finalCheck = inspectSession(targetDir);
  if (!finalCheck.ok) {
    try { rmSync(targetDir, { recursive: true, force: true }); } catch { }
    if (quarantined) { try { renameSync(quarantined, targetDir); } catch { } }
    return { ok: false, stage: "final", problems: finalCheck.problems, quarantined: null };
  }
  return {
    ok: true,
    phone: finalCheck.phone,
    files: finalCheck.files,
    counts: finalCheck.counts,
    quarantined,
    problems,
  };
}
