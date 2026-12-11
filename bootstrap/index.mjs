#!/usr/bin/env node
/**
 * مشغل آمن وثابت للبوت.
 * يمنع تشغيل نسختين، لا يعيد التثبيت بلا داعٍ، وينظف مؤقتات البوت فقط.
 */
import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, cpSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { banner, ok, wrn } from "../core/logger.mjs";
import { runAllChecks } from "../core/health.mjs";
import { loadConfig, applyDefaults } from "../core/config.mjs";
import { ensure as ensurePackages, missingDeclaredPackages } from "../infrastructure/package-manager.mjs";
import { ensureYtDlp, ensureFfmpegStatic } from "../infrastructure/binary-manager.mjs";
import { spawnBot } from "../infrastructure/process-manager.mjs";
import { ensureNodeCompatibility } from "./compat.mjs";
import { applyPairingLifecyclePatch } from "./pairing-lifecycle.mjs";
import { applyAutoJoinPatch } from "./auto-join.mjs";   // [AUTO-JOIN v8.56.0] توصيل محرّك الانضمام بالباندل
import { applyReceiptsWire } from "./receipts-wire.mjs";   // [RECEIPTS v8.57.0] إيصالات واتساب الحقيقية
import { applyChatsWire } from "./chats-wire.mjs";         // [CHATS v8.58.0] سجل السوكت الحيّ للمحادثات الفردية
import { applyPresenceWire } from "./presence-wire.mjs";   // [PRESENCE v8.66.0] «متصل دائماً» في قسم الحماية
import { startMemoryGuard, readMemoryLimitMb, heapFlagsForLimit } from "./memory-guard.mjs";
// [PERF v8.78.0] أعلام كومة أذكى + تحرير استباقي + خرائط محدودة (بلا فقدان ميزة)
import { perfHeapFlags, createGcHint, describePerf, cgroupLimitMb } from "./perf.mjs";
import {
  getExternalDepsDir,
  describeExternalDeps,
  prepareExternalNodeModules,
  prepareExternalSessionStorage,
  prepareExternalDataStorage,
  ensureExternalPersistDirs,
} from "./external-deps.mjs";

const BASE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// [PATH-PORTABILITY] نسجّل المجلد الذي شُغّل منه المشغّل لرصد تشغيله من مسار قديم
const INHERITED_CWD = (() => { try { return process.cwd(); } catch { return ""; } })();
process.env.BOT_START_CWD = INHERITED_CWD;
// [SMART-PATHS] نكتشف مجلد المكتبات من المسار الفعلي (مهما تغيّر اسم المجلد أو الاستضافة)
const EXTERNAL_INFO = (() => {
  try { return describeExternalDeps(BASE_DIR); } catch (error) { return { project: BASE_DIR, dir: getExternalDepsDir(BASE_DIR), source: "fallback-after-error", score: 0, error: String(error?.message || error) }; }
})();
const EXTERNAL_DEPS_DIR = getExternalDepsDir(BASE_DIR);
// نُصدّر المسار للأبناء (البوت + اللوحة) حتى تستخدم نفس المخزن
process.env.BOT_EXTERNAL_DEPS_DIR = EXTERNAL_DEPS_DIR;
// [PATH-PORTABILITY] نُثبّت مسار المشروع في البيئة كي تستخدمه اللوحة والأدوات
// بدل process.cwd() الذي قد يشير لمجلد استضافة قديمة.
process.env.BOT_BASE_DIR = BASE_DIR;
const EXTERNAL_NODE_MODULES_DIR = join(EXTERNAL_DEPS_DIR, "node_modules");
const NO_INSTALL = process.argv.includes("--no-install");
const RUNTIME_DIR = join(BASE_DIR, ".runtime");
const PID_FILE = join(RUNTIME_DIR, "bootstrap.pid");
// المشروع يُنزّل من جديد عند بعض الاستضافات، لذلك يجب أن يبقى ختم التبعيات
// في المخزن الخارجي الدائم لا داخل مجلد المشروع المؤقت.
const DEPS_STAMP = join(EXTERNAL_DEPS_DIR, ".dependencies.sha256");
const TMP_DIRS = [join(BASE_DIR, "tmp"), join(BASE_DIR, "temp"), join(BASE_DIR, "downloads")];
const BUNDLE_PATCH_MARKER = "// RUNTIME_BAILEYS_EXTERNAL_PATCH_V3";
const REQUIRED_PACKAGES = [
  "@whiskeysockets/baileys",
  "node-telegram-bot-api",
  "libphonenumber-js",
  "pino",
  "express",
  "qrcode",
];
let runner = null;
let engine = null;
let shuttingDown = false;

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function acquireLock() {
  mkdirSync(RUNTIME_DIR, { recursive: true });
  if (existsSync(PID_FILE)) {
    const oldPid = Number(readFileSync(PID_FILE, "utf8").trim());
    if (isAlive(oldPid)) throw new Error(`البوت يعمل مسبقاً (PID ${oldPid})`);
    rmSync(PID_FILE, { force: true });
  }
  writeFileSync(PID_FILE, String(process.pid), { flag: "wx", mode: 0o600 });
}

function dependencyFingerprint() {
  const hash = createHash("sha256");
  for (const name of ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"]) {
    const file = join(BASE_DIR, name);
    if (existsSync(file)) hash.update(name).update(readFileSync(file));
  }
  return hash.digest("hex");
}

function readPackageVersion(packageName) {
  try {
    const packageJson = join(EXTERNAL_NODE_MODULES_DIR, packageName, "package.json");
    return JSON.parse(readFileSync(packageJson, "utf8")).version;
  } catch {
    return null;
  }
}

function dependencyProblems() {
  const manifest = JSON.parse(readFileSync(join(BASE_DIR, "package.json"), "utf8"));
  const declared = {
    ...(manifest.dependencies ?? {}),
    ...(manifest.optionalDependencies ?? {}),
  };
  return REQUIRED_PACKAGES.flatMap((name) => {
    const installed = readPackageVersion(name);
    const expected = declared[name];
    if (!installed) return [`${name} غير مثبتة`];
    if (name === "@whiskeysockets/baileys" && expected && !String(expected).startsWith("file:") && installed !== expected) {
      return [`${name} قديمة (${installed}) والمطلوب ${expected}`];
    }
    return [];
  });
}

async function ensureDependenciesOnce() {
  const fingerprint = dependencyFingerprint();
  const previous = existsSync(DEPS_STAMP) ? readFileSync(DEPS_STAMP, "utf8").trim() : "";
  const problems = [...dependencyProblems(), ...missingDeclaredPackages(BASE_DIR, EXTERNAL_DEPS_DIR)];
  if (problems.length === 0 && previous === fingerprint) {
    ok("التبعيات الخارجية ثابتة — لا حاجة لإعادة التثبيت");
    return;
  }
  if (problems.length > 0) wrn(`تبعيات تحتاج تحديثاً: ${problems.join("، ")}`);
  await ensurePackages(BASE_DIR, EXTERNAL_DEPS_DIR);
  const remaining = [...dependencyProblems(), ...missingDeclaredPackages(BASE_DIR, EXTERNAL_DEPS_DIR)];
  if (remaining.length > 0) {
    throw new Error(`تعذر تجهيز التبعيات: ${remaining.join("، ")}`);
  }
  writeFileSync(DEPS_STAMP, dependencyFingerprint(), { mode: 0o600 });
}

function ensureBundleUsesInstalledBaileys() {
  const bundlePath = join(BASE_DIR, "dist", "index.mjs");
  if (!existsSync(bundlePath)) throw new Error("dist/index.mjs غير موجود");
  const bundle = readFileSync(bundlePath, "utf8");
  if (bundle.split("\n", 1)[0] === BUNDLE_PATCH_MARKER || bundle.includes(`\n${BUNDLE_PATCH_MARKER}\n`)) {
    const androidBrowser = `browser: typeof installedBaileys.Browsers.android === "function"
      ? installedBaileys.Browsers.android("Chrome")
      : installedBaileys.Browsers.ubuntu("Chrome"),`;
    const legacyBrowser = 'browser: ["Ubuntu", "Chrome", "124.0.0"],';
    const webBrowser = 'browser: installedBaileys.Browsers.ubuntu("Chrome"),';
    const repaired = bundle.replace(androidBrowser, webBrowser).replace(legacyBrowser, webBrowser);
    if (repaired !== bundle) writeFileSync(bundlePath, repaired);
    ok(repaired !== bundle
      ? "باندل واتساب مضبوط على Baileys الحديثة ومتصفح Web الرسمي"
      : "باندل واتساب مضبوط على Baileys الحديثة والكود الرسمي دون تعديل");
    return;
  }

  const importAnchor = "import * as _callsMod from './calls.mjs';";
  const oldSocket = `function makeBaileysSocket(authState) {
  const { makeWASocket: makeWASocket2 } = (init_lib6(), __toCommonJS(lib_exports4));
  return makeWASocket2({`;
  const newSocket = `function makeBaileysSocket(authState) {
  return installedBaileys.makeWASocket({`;
  const alreadyExternal = bundle.includes("// RUNTIME_BAILEYS_EXTERNAL_PATCH");
  if ((!alreadyExternal && !bundle.includes(importAnchor)) || (!alreadyExternal && !bundle.includes(oldSocket))) {
    throw new Error("تعذر تحديث باندل Baileys بأمان — صيغة dist/index.mjs غير متوقعة");
  }

  let patched = bundle;
  if (!alreadyExternal) {
    patched = patched
      .replace(importAnchor, `${BUNDLE_PATCH_MARKER}
import * as installedBaileys from "@whiskeysockets/baileys";
${importAnchor}`)
      .replace(oldSocket, newSocket);
  } else {
    patched = patched.replace(/\/\/ RUNTIME_BAILEYS_EXTERNAL_PATCH(?:_V\d+)+/, BUNDLE_PATCH_MARKER);
  }
  patched = patched
    .replace('browser: ["Ubuntu", "Chrome", "124.0.0"],', 'browser: installedBaileys.Browsers.ubuntu("Chrome"),')
    // [PAIRING-CODE-EXACT] لا يطبع bootstrap كوداً مخصصاً ولا يغيّر قيمة WhatsApp.
    .replaceAll('const formatted = code.match(/.{1,4}/g)?.join("-") || code;', 'const formatted = String(code);')
    .replaceAll('const formatted = pairCode.match(/.{1,4}/g)?.join("-") || pairCode;', 'const formatted = String(pairCode);')
    .replaceAll('await new Promise((r) => setTimeout(r, 2e3));', 'await new Promise((r) => setTimeout(r, 5e3));');
  writeFileSync(bundlePath, patched);
  ok("تم تحديث اتصال واتساب: Baileys الحديثة، المتصفح الرسمي، وكود WhatsApp الرسمي دون تعديل");
}

function cleanBotTemp() {
  let removed = 0;
  const maxAge = 24 * 60 * 60 * 1000;
  const now = Date.now();
  for (const dir of TMP_DIRS) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const target = join(dir, name);
      try {
        if (now - statSync(target).mtimeMs >= maxAge) {
          rmSync(target, { recursive: true, force: true });
          removed++;
        }
      } catch {}
    }
  }
  if (removed) ok(`حُذفت ${removed} من مخلفات البوت القديمة`);
}

async function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  wrn(`إيقاف نظيف (${signal})`);
  try { await engine?.stop?.(); } catch {}
  try { runner?.stop?.(); } catch {}
  rmSync(PID_FILE, { force: true });
  setTimeout(() => process.exit(code), 1_500).unref();
}

async function main() {
  acquireLock();
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("uncaughtException", (error) => {
    console.error(error);
    shutdown("uncaughtException", 1);
  });
  process.once("unhandledRejection", (error) => {
    console.error(error);
    shutdown("unhandledRejection", 1);
  });
  process.once("exit", () => rmSync(PID_FILE, { force: true }));

  banner("WhatsApp Bot Pro — Safe Bootstrap");
  // [PATH-PORTABILITY] نطبع تخطيط المسارات بوضوح حتى لا يظهر «مسار استضافة قديمة» بالخطأ
  try {
    const inheritedCwd = String(process.env.BOT_START_CWD ?? process.cwd());
    ok(`مجلد المشروع الحالي: ${BASE_DIR}`);
    if (inheritedCwd && resolve(inheritedCwd) !== BASE_DIR) {
      wrn(`مجلد التشغيل الموروث (${inheritedCwd}) مختلف عن المشروع — سيُستخدم مسار المشروع في كل الملفات واللوحة.`);
    }
  } catch { }
  ok(`مجلد البوت: ${BASE_DIR}`);
  ok(`مجلد المكتبات الخارجي: ${EXTERNAL_DEPS_DIR} (مصدر الاكتشاف: ${EXTERNAL_INFO.source}${EXTERNAL_INFO.score ? ` · الثقة ${EXTERNAL_INFO.score}` : ""})`);
  const nodeModulesPrep = prepareExternalNodeModules(BASE_DIR, EXTERNAL_DEPS_DIR);
  if (nodeModulesPrep?.healed?.length) {
    // [SELF-HEAL-DEPS] لا نُوقف البوت بسبب بقايا رابط/ملف node_modules من نسخة قديمة
    wrn(`أُصلح node_modules تلقائياً (${nodeModulesPrep.healed.join(", ")}) — بدل إيقاف التشغيل`);
  }
  ok(`المكتبات: ${nodeModulesPrep.externalNodeModules}`);
  const sessionStorage = prepareExternalSessionStorage(BASE_DIR, EXTERNAL_DEPS_DIR);
  ok(`جلسات واتساب محفوظة خارج المشروع: ${sessionStorage.externalSessions}`);
  try {
    const dataStorage = prepareExternalDataStorage(BASE_DIR, EXTERNAL_DEPS_DIR);
    ok(`بيانات البوت (bot-data) محفوظة خارج المشروع: ${dataStorage.externalData}`);
  } catch (error) {
    wrn(`تعذر نقل bot-data للخارج (سيبقى داخل المشروع): ${error.message}`);
  }
  // ═══ [FULL-PERSIST] كل مجلدات البيانات خارج المشروع ═══
  // المُشغّل (/home/container/index.js) يمسح alsmanu6 بالكامل قبل كل تشغيل
  // ثم يستخرج نسخة GitHub. أي مجلد بيانات داخل المشروع = يُمحى كل إقلاع.
  // هذه الدالة تُخرج: channel-images · auto-reply-media · site-projects
  // · member-manager · developer-media · backups … بلا حذف أي محتوى.
  try {
    const fp = ensureExternalPersistDirs(BASE_DIR, EXTERNAL_DEPS_DIR);
    if (fp.moved.length) ok(`[FULL-PERSIST] نُقلت للخارج: ${fp.moved.join(", ")}`);
    if (fp.linked.length) ok(`[FULL-PERSIST] مربوطة للخارج: ${fp.linked.join(", ")}`);
    if (fp.skipped.length) wrn(`[FULL-PERSIST] تعذّر: ${fp.skipped.join(", ")}`);
  } catch (error) {
    wrn(`[FULL-PERSIST] فشل جزئي (البيانات الأساسية سليمة): ${error.message}`);
  }
  runAllChecks({ minNode: 18, minRAM: 150 });
  loadConfig(BASE_DIR);
  applyDefaults();
  cleanBotTemp();
  if (NO_INSTALL) {
    const missing = [
      ...missingDeclaredPackages(BASE_DIR, EXTERNAL_DEPS_DIR),
      ...dependencyProblems(),
    ];
    if (missing.length > 0) {
      throw new Error(
        `حزم خارجية ناقصة أو غير مطابقة: ${[...new Set(missing)].join("، ")}. شغّل npm start أولاً لتجهيزها.`
      );
    }
    ok(`استخدام الحزم من ${EXTERNAL_NODE_MODULES_DIR} دون تثبيت`);
  } else {
    await ensureDependenciesOnce();
  }
  // [FFMPEG v8.72.0] تحويل الفيديو/الصورة إلى ملصق يحتاج ffmpeg.
  // نفس مسار المكتبات الخارجي (EXTERNAL_DEPS_DIR/node_modules/ffmpeg-static).
  // إن كان سليماً لا يُعاد تثبيته؛ وإن كان ناقصاً يُنزّل مرة واحدة فقط.
  try {
    const { ensureFfmpeg, describeFfmpeg } = await import("./ffmpeg.mjs");
    const ff = await ensureFfmpeg(EXTERNAL_DEPS_DIR, { log: (m) => wrn(m) });
    if (ff.ok) {
      if (ff.action === "downloaded") ok(`تم تجهيز ffmpeg (${(ff.bytes / 1048576).toFixed(1)}MB) في ${ff.path}`);
      else ok(`ffmpeg جاهز دون إعادة تثبيت — ${describeFfmpeg(ff.path)}`);
      process.env.FFMPEG_PATH = ff.path;
    } else {
      wrn(`ffmpeg غير متوفر (${ff.error}) — تحويل الفيديو إلى ملصق سيفشل حتى يُجهَّز`);
    }
  } catch (error) {
    wrn(`تعذّر التحقق من ffmpeg: ${error.message}`);
  }
  ensureBundleUsesInstalledBaileys();
  // [PAIRING-LIFECYCLE] الباندل المولّد قد يعود من نسخة قديمة؛ نطبّق حارس
  // pairing الرسمي هنا قبل تشغيله، ونترك dist قابلاً لإعادة البناء دون فقد الإصلاح.
  try {
    const pairingPatch = applyPairingLifecyclePatch(BASE_DIR);
    if (pairingPatch.changed) ok("تم تطبيق دورة حياة pairing: الكود الرسمي، TTL 60 ثانية، والحجر عند الفشل");
    else ok("دورة حياة pairing الرسمية مطبّقة مسبقاً");
  } catch (error) {
    throw new Error(`تعذر تطبيق إصلاح دورة حياة pairing: ${error.message}`);
  }
  // [AUTO-JOIN] محرّك الانضمام التلقائي كان مكتوباً ولا يستورده أحد ⇒ لا يعمل.
  // نوصله بالباندل هنا (idempotent) قبل التشغيل بنفس نمط pairing.
  try {
    const autoJoinPatch = applyAutoJoinPatch(BASE_DIR);
    if (autoJoinPatch.changed) ok("تم توصيل الانضمام التلقائي بمستمع الرسائل");
    else ok("الانضمام التلقائي موصول مسبقاً");
  } catch (error) {
    wrn(`تعذّر توصيل الانضمام التلقائي: ${error.message}`);
  }
  // [RECEIPTS] علامات الصح كانت مبنية على قيمة ابتدائية فقط. نسمع الآن
  // message-receipt.update أيضاً حتى تصبح ✓/✓✓/أزرق حقيقية من واتساب.
  try {
    const receiptsWire = applyReceiptsWire(BASE_DIR);
    if (receiptsWire.changed) ok("تم توصيل إيصالات واتساب: علامات الصح حقيقية");
    else ok("إيصالات واتساب موصولة مسبقاً");
  } catch (error) {
    wrn(`تعذّر توصيل إيصالات واتساب: ${error.message}`);
  }
  // [CHATS] قسم الشات يرسل لمن أُضيف برقمه قبل أول رسالة ⇒ يحتاج السوكت الحيّ.
  try {
    const chatsWire = applyChatsWire(BASE_DIR);
    if (chatsWire.changed) ok("تم توصيل سجل السوكت الحيّ: الإرسال الفردي يعمل بلا رسائل سابقة");
    else ok("سجل السوكت الحيّ موصول مسبقاً");
  } catch (error) {
    wrn(`تعذّر توصيل سجل السوكت الحيّ: ${error.message}`);
  }
  // [PRESENCE] «متصل دائماً»: يلزم وصل الباندل بسجل السوكت الحيّ وإعداد الحماية
  try {
    const presenceWire = applyPresenceWire(BASE_DIR);
    if (presenceWire.changed) ok("تم توصيل «متصل دائماً»: إخفاء آخر ظهور يعمل تلقائياً");
    else ok("«متصل دائماً» موصول مسبقاً");
  } catch (error) {
    wrn(`تعذّر توصيل «متصل دائماً»: ${error.message}`);
  }
  // [NODE19-COMPAT] ترقيع توافق الباندل مع Node 18/19 تلقائياً قبل التشغيل
  try {
    const compat = ensureNodeCompatibility(BASE_DIR);
    if (compat.changed) ok(`تم ترقيع توافق Node تلقائياً: ${compat.applied.join(", ")}`);
    else if (compat.reason === "already-safe") ok("توافق Node سليم (لا حاجة لترقيع)");
  } catch (error) {
    wrn(`تعذر فحص توافق Node: ${error.message}`);
  }
  if (Number(String(process.versions.node).split(".")[0]) >= 23) {
    wrn(`Node ${process.versions.node} إصدار جديد جداً وغير مُختبَر مع البوت — لو ظهرت أ خطاء غريبة استخدم Node 20/22 LTS من لوحة الاستضافة.`);
  }
  if (Number(String(process.versions.node).split(".")[0]) < 20) {
    wrn(`Node ${process.versions.node} قديم نسبياً — البوت يعمل بترقيع توافق، والأفضل Node 20 أو أحدث.`);
  }
  if (process.argv.includes("--check-only")) {
    ok("فحص bootstrap اكتمل دون تشغيل البوت");
    return;
  }
  // [SMART-PATHS] نعيد استخدام yt-dlp من المخزن الخارجي بدل تنزيله كل تشغيل
  const externalYtDlp = join(EXTERNAL_DEPS_DIR, "bin", "yt-dlp");
  try {
    if (!process.env.YTDLP_PATH && existsSync(externalYtDlp)) process.env.YTDLP_PATH = externalYtDlp;
  } catch { }
  await ensureYtDlp(BASE_DIR);
  try {
    const localYtDlp = join(BASE_DIR, "bin", "yt-dlp");
    if (existsSync(localYtDlp) && !existsSync(externalYtDlp)) {
      mkdirSync(dirname(externalYtDlp), { recursive: true });
      cpSync(localYtDlp, externalYtDlp);
      process.env.YTDLP_PATH = externalYtDlp;
      ok(`احتُفظ بنسخة yt-dlp في المخزن الخارجي: ${externalYtDlp}`);
    }
  } catch { }
  await ensureFfmpegStatic(BASE_DIR, { allowDownload: !NO_INSTALL });

  // The standalone control service is copied next to external dependencies, not into session storage.
  const serverControlDir = join(EXTERNAL_DEPS_DIR, "server-control");
  try { mkdirSync(serverControlDir, { recursive: true, mode: 0o700 }); cpSync(join(BASE_DIR, "server-control"), serverControlDir, { recursive: true }); process.env.BOT_SERVER_CONTROL_DIR = serverControlDir; process.env.BOT_SERVER_CONTROL_LOG = join(serverControlDir, "bot.log"); }
  catch (error) { wrn("لوحة السيرفر المستقلة غير جاهزة: " + error.message); }
  // [RAM-PRESSURE] تحرير الذاكرة بلا إسقاط البوت: إيقاف لوحة السيرفر (عملية Node + نفق)
  // + تنظيف مجلدات الجلسات غير المكتملة. تُستخدم عند الضغط وقبل أي إعادة تشغيل.
  const releaseMemory = async () => {
    const dir = process.env.BOT_SERVER_CONTROL_DIR;
    if (dir) {
      try {
        const { stopServerControl, serverControlStatus } = await import("../services/developer/server-control-launcher.mjs");
        const status = await serverControlStatus(dir);
        if (status.running) {
          wrn("[PANEL-RAM-GUARD] إيقاف لوحة السيرفر لتحرير الذاكرة");
          await stopServerControl(dir);
        }
      } catch (error) {
        wrn(`[PANEL-RAM-GUARD] تعذر إيقاف اللوحة: ${error?.message || error}`);
      }
    }
    try {
      const { pruneUnregisteredSessions } = await import("../services/session-hygiene.mjs");
      const root = process.env.BOT_WA_SESSIONS_DIR || join(BASE_DIR, "wa-sessions");
      const res = pruneUnregisteredSessions(root, { minAgeMs: 30 * 60 * 1000 });
      if (res?.removed?.length) wrn(`[RAM-PRESSURE] حُذفت ${res.removed.length} جلسة غير مكتملة`);
    } catch { }
  };
  const port = Number.parseInt(process.env.PORT ?? "5000", 10);
  const { startEngine } = await import("../engine/index.mjs");
  // [RAM-CAP] نقرأ حد الحاوية أولاً ونمرّره للمشغّل ليفرض سقف كومة V8 مناسب
  const limitMb = readMemoryLimitMb();
  runner = spawnBot(BASE_DIR, {
    autoRestart: true,
    memoryLimitMb: limitMb,
    onSpawn: (child) => engine?.setChildProcess?.(child),
  });
  // [MEMORY-GUARD] حارس الرام: تسجيل دوري + إعادة تشغيل واقية قبل أن يخنق السيرفر
  try {
    // [PERF v8.78.0] التحرير الاستباقي يُنشأ قبل الحارس حتى يُربط بدورته
    let _gcHint = null;
    try {
      _gcHint = createGcHint({ limitMb: limitMb || cgroupLimitMb(), log: (m) => ok(m) });
      globalThis.__perfGcHint = _gcHint;
    } catch (error) {
      wrn(`تعذّر تجهيز محرّك الأداء: ${error.message}`);
    }

    const guard = startMemoryGuard({
      // [RAM-512] على حاويات صغيرة (512MB) لا نعيد التشغيل عند 85% حتى لا تدخل
      // العملية في حلقة إعادة تشغيل؛ نرفع العتبة إلى 92% ونترك التنظيف يعمل أولاً.
      ratio: limitMb > 0 && limitMb <= 768 ? 0.9 : 0.85,
      // [RAM-ACCURATE] نبدأ التحرير الاستباقي عند 70% بدل الانتظار حتى القتل
      warnRatio: 0.7,
      intervalMs: 60 * 1000,
      getChild: () => runner.getChild(),
      logger: { info: (m) => ok(m), warn: (m) => wrn(m) },
      // [RAM-GRACEFUL] إيقاف لطيف أولاً (SIGTERM) ثم SIGKILL بعد 10 ثوانٍ —
      // القتل المفاجئ يقصف جلسة واتساب ويجبر إعادة المسح/الاتصال البطيء.
      restart: (child) => {
        // ═══ [v8.98.9] 🔴 إعلان إعادة التشغيل **قبل** القتل ═══
        // بدونه: البوت يخرج بكود 0 ⇒ process-manager يعتبره «خروجاً طبيعياً»
        // ⇒ process.exit(0) يقتل الأب ⇒ توقف نهائي «Bot exited with code: 0».
        try { runner?.requestRestart?.(); } catch { }
        try { child.kill("SIGTERM"); } catch { }
        setTimeout(() => { try { if (!child.killed) child.kill("SIGKILL"); } catch { } }, 10_000).unref?.();
      },
      // [PANEL-RAM-GUARD] نوقف لوحة السيرفر أولاً (تحرير عملية Node + نفق) قبل أي إعادة تشغيل
      beforeRestart: async () => releaseMemory(),
      // [RAM-PRESSURE] تحرير استباقي بلا إسقاط البوت عند 70%+
      // [PERF v8.78.0] عند ضغط الذاكرة: تحرير استباقي أولاً (رخيص) ثم التنظيف الكامل
      onPressure: async () => {
        try { _gcHint?.tick?.(Math.round((process.memoryUsage().rss || 0) / 1048576)); } catch { }
        return releaseMemory();
      },
    });
    globalThis.__memoryGuard = guard;
    ok(`حارس الذاكرة يعمل — حد الذاكرة المكتشف: ${limitMb ? `${limitMb}MB` : "غير معروف (افتراضي 1200MB)"}`);
    ok(`[RAM-CAP] سقف كومة البوت المحسوب: ${heapFlagsForLimit(limitMb)[0] || "بلا سقف (حد الحاوية غير معروف)"}`);
    // [PERF v8.78.0] تقرير الأداء + ربط التحرير الاستباقي بحارس الذاكرة نفسه
    try {
      ok(describePerf(limitMb));
      if (_gcHint?.active) ok("[PERF] التحرير الاستباقي جاهز (يعمل عند تجاوز 72% من الحد)");
      ok(describePerf(limitMb || cgroupLimitMb()));
    } catch (error) {
      wrn(`تعذّر تجهيز تقرير الأداء: ${error.message}`);
    }
  } catch (error) {
    wrn(`تعذر تشغيل حارس الذاكرة: ${error.message}`);
  }
  await new Promise((resolveWait) => setTimeout(resolveWait, 8_000));
  engine = await startEngine({
    baseDir: BASE_DIR,
    childProcess: runner.getChild(),
    port,
    // ═══ [v8.98.9] 🔴 يُعلن إعادة التشغيل قبل القتل — إصلاح «Bot exited with code: 0» ═══
    onRestart: async (reason) => {
      try { runner.requestRestart(); } catch { }
      process.stderr.write("[ENGINE-RESTART] intent declared: " + String(reason || "").slice(0, 80) + "\n");
    },
  }).catch((error) => {
    wrn(`Session Engine لم يبدأ: ${error.message}`);
    return null;
  });
}

main().catch((error) => {
  console.error(`فشل التشغيل: ${error.message}`);
  rmSync(PID_FILE, { force: true });
  process.exit(1);
});
