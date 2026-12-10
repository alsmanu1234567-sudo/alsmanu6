// tests/integration/v8983-session-file.mjs
// [v8.98.3] قسم الربط في تلجرام — «أرفع ملف الجلسة ولا يصلني شيء».
//
// العطل الحقيقي لم يكن في sendDocument: زر «تصدير الجلسة» لم يكن موصولاً بأي
// معالج. handleLinkingCallback تُرجع false بلا ردّ، و routeCallback يعتبر
// القيمة true دائماً ⇒ الحدث يسقط بصمت تام.
//
// هذه الاختبارات تفحص أربعة أشياء:
//   ① التصدير يُرسل ملفاً فعلياً (ZIP سليم، باسم صحيح، من مسار الملف).
//   ② التصدير يفشل بصوت عالٍ (رسالة صريحة) لا بصمت.
//   ③ الإرسال له خطط احتياطية عند رفض تلجرام للشكل الكامل.
//   ④ استيراد المستندات يقبل ZIP بالمحتوى لا بالاسم، ويردّ على غير ZIP.

import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import assert from "node:assert";
import { buildBackup, verifyBackup } from "../../services/developer/session-vault.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../..");  // tests/integration ⇒ جذر المستودع
const INDEX = path.join(REPO, "dist/index.mjs");

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}\n     ${e?.message || e}`); fail++; }
};

// ─── استخراج exportSessionFile من الحزمة (لا يمكن استيراد index.mjs: يُقلع بوتاً) ───
function extractExportFn() {
  const src = fs.readFileSync(INDEX, "utf8");
  const start = src.indexOf("async function exportSessionFile(bot2, chatId, userId) {");
  assert(start > 0, "exportSessionFile غير موجود في dist/index.mjs");
  const end = src.indexOf("async function importSessionFile(", start);
  assert(end > start, "نهاية exportSessionFile غير محددة");
  return src.slice(start, end);
}

// ─── بيئة جلسة واتساب وهمية لكنها صالحة تماماً ───
function makeSession(dir, phone) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "creds.json"), JSON.stringify({
    me: { id: `${phone}:12@s.whatsapp.net`, name: "اختبار" },
    noiseKey: { private: "AAAA", public: "BBBB" },
    signedIdentityKey: { private: "CCCC", public: "DDDD" },
  }));
  fs.writeFileSync(path.join(dir, "pre-key-1.json"), JSON.stringify({ private: "x", public: "y" }));
  fs.writeFileSync(path.join(dir, "session-1.json"), JSON.stringify({ a: 1 }));
  return dir;
}

// ─── بوت وهمي يسجّل كل شيء ───
function fakeBot({ refuseFourArgs = false } = {}) {
  const log = { docs: [], texts: [] };
  return {
    log,
    async sendMessage(chatId, text, extra) {
      if (/Markdown/.test(effectiveText(extra))) assert.fail("unreachable");
      log.texts.push({ chatId, text: String(text) });
      return { message_id: log.texts.length };
    },
    async sendDocument(chatId, doc, extra, fileOpts) {
      if (fileOpts && refuseFourArgs) {
        const e = new Error("400: Bad Request: wrong number of arguments");
        e.code = 400; throw e;
      }
      log.docs.push({ chatId, doc, extra, fileOpts });
      return { message_id: 100 + log.docs.length };
    },
  };
}
const effectiveText = (x) => (typeof x === "string" ? x : "");

async function run() {
  console.log("\n[v8.98.3] تصدير/استيراد جلسة تلجرام\n");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v8983-"));
  const sessionsRoot = path.join(tmp, "sessions");
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const fnSrc = extractExportFn();
  const Vault = await import("../../services/developer/session-vault.mjs");

  // نُشغّل الدالة الحقيقية من الحزمة ببيئة معزولة
  function makeExport({ keysFor, sessionsDir = sessionsRoot, uid = "111" }) {
    const factory = new Function(
      "WA_SESSIONS_ROOT", "BOT_DATA_DIR", "_sessionKeysFor", "getUser", "logger", "path3", "fsMod", "__Vault",
      `${fnSrc.replace('const Vault = await import("../services/developer/session-vault.mjs");', "const Vault = __Vault;")}\nreturn exportSessionFile;`,
    );
    // ملاحظة: import() داخل الدالة مساره نسبي إلى **هذا الملف الاختباري**،
    //       لذا يشير إلى tests/… — نُبقيه كما هو مع تعديل المسار النسبي.
    return factory(
      sessionsDir, dataDir, keysFor, () => ({ whatsappNumbers: [] }), { warn() { } },
      path, fs, Vault,
    );
  }

  // ① لا جلسة ⇒ رسالة صريحة، لا صمت
  await t("لا جلسة محفوظة ⇒ رسالة ❌ واضحة (وليس صمتاً)", async () => {
    const bot = fakeBot();
    const exportFn = makeExport({ keysFor: () => [], sessionsDir: path.join(tmp, "empty") });
    fs.mkdirSync(path.join(tmp, "empty"), { recursive: true });
    const r = await exportFn(bot, 999, "111");
    assert.strictEqual(r.ok, false);
    assert.strictEqual(bot.log.docs.length, 0);
    assert.ok(bot.log.texts.length >= 1, "لم تُرسل أي رسالة — هذا هو العطل الأصلي");
    assert.match(bot.log.texts[0].text, /لا توجد جلسة/);
  });

  // ② جلسة صالحة ⇒ يُرسل ملف ZIP حقيقي
  let phone = "249912345678";
  const key = `111_${phone}`;
  makeSession(path.join(sessionsRoot, key), phone);

  await t("جلسة صالحة ⇒ sendDocument يُرسل ZIP سليم بالاسم الصحيح", async () => {
    const bot = fakeBot();
    const exportFn = makeExport({ keysFor: () => [key] });
    const r = await exportFn(bot, 999, "111");
    assert.strictEqual(r.ok, true, "التصدير فشل: " + JSON.stringify(r.results));
    assert.strictEqual(bot.log.docs.length, 1, `عدد الملفات المُرسلة = ${bot.log.docs.length}`);
    const sent = bot.log.docs[0];
    assert.match(sent.fileOpts.filename, /^wa-session-249912345678\.zip$/);
    assert.strictEqual(sent.fileOpts.contentType, "application/zip");
    // المحتوى المُرسل (Stream من القرص) = أرشيف صالح
    const p = sent.doc.source?.path || sent.doc.path;
    assert.ok(p && fs.existsSync(p), "لا يوجد ملف على القرص أُرسل منه");
    const v = verifyBackup(fs.readFileSync(p));
    assert.strictEqual(v.ok, true, "الأرشيف المُرسل غير صالح: " + v.problems.join(" · "));
    assert.strictEqual(String(v.manifest.phone), phone);
  });

  await t("نسخة محفوظة على القرص بعد الإرسال (لا تُفقد أبداً)", async () => {
    const files = fs.readdirSync(path.join(dataDir, "sessions")).filter((f) => f.endsWith(".zip"));
    assert.ok(files.length >= 1, "لم تُحفظ نسخة على القرص");
    const v = verifyBackup(fs.readFileSync(path.join(dataDir, "sessions", files[0])));
    assert.strictEqual(v.ok, true);
  });

  await t("تلجرام يرفض الشكل الرباعي ⇒ ينجح بالشكل الثلاثي بدل الفشل", async () => {
    const bot = fakeBot({ refuseFourArgs: true });
    const exportFn = makeExport({ keysFor: () => [key] });
    const r = await exportFn(bot, 999, "111");
    assert.strictEqual(r.ok, true, "لم تُستخدم الخطة الاحتياطية");
    assert.strictEqual(bot.log.docs.length, 1);
    assert.strictEqual(bot.log.docs[0].fileOpts, undefined, "الخطة الاحتياطية يجب أن تكون بلا fileOpts");
  });

  await t("جلسة ناقصة (بلا creds) ⇒ رسالة صريحة وليس صمتاً", async () => {
    const broken = `111_${"249900000000"}`;
    fs.mkdirSync(path.join(sessionsRoot, broken), { recursive: true });
    fs.writeFileSync(path.join(sessionsRoot, broken, "session-1.json"), "{}");
    const bot = fakeBot();
    const exportFn = makeExport({ keysFor: () => [broken] });
    const r = await exportFn(bot, 999, "111");
    assert.strictEqual(r.ok, false);
    assert.ok(bot.log.texts.length >= 1, "فشل بصمت");
    assert.match(bot.log.texts.map((x) => x.text).join("\n"), /لم تُصدَّر|غير مكتملة|creds/);
  });

  // ─── استيراد المستندات ───
  const docMod = await import("../../dist/handlers/document-handler.mjs");
  const goodZip = buildBackup(path.join(sessionsRoot, key), {}).zip;

  function docMsg(fileName, mime, buf) {
    return {
      chat: { id: 999 }, from: { id: 111 },
      document: { file_id: "F1", file_name: fileName, mime_type: mime, file_size: buf.length },
    };
  }
  let importCalls = [];
  let stateNow = "idle";
  const bot = {
    async sendMessage(chatId, text) { bot.msgs.push(String(text)); return {}; },
    async getFileLink() { return "https://example.invalid/f"; },
    msgs: [],
  };
  let fetchBody = goodZip;
  globalThis.fetch = async () => ({ ok: true, arrayBuffer: async () => fetchBody });

  docMod.setDeps({
    _getState: () => ({ getState: () => ({ state: stateNow }), clearState() { } }),
    _getAutoReply: () => ({ saveAutoReply() { } }),
    _sessionImport: async (b, m, buf) => { importCalls.push(buf.length); },
    DEVELOPER_ID: "1",
  });

  await t("ZIP بلا اسم ملف (file_name = \"\") ⇒ يُستورد ولا يُتجاهل", async () => {
    importCalls = []; bot.msgs = []; stateNow = "idle";
    await docMod.handleDocument(bot, docMsg("", "", goodZip));
    assert.strictEqual(importCalls.length, 1, "الملف تُجوهل بصمت — العطل الأصلي");
    assert.strictEqual(bot.msgs.length, 0, "لا يجب إرسال خطأ لملف صالح");
  });

  await t("ZIP باسم .ZIP بأحرف كبيرة ⇒ يُستورد", async () => {
    importCalls = []; bot.msgs = [];
    await docMod.handleDocument(bot, docMsg("SESSION.ZIP", "application/zip", goodZip));
    assert.strictEqual(importCalls.length, 1);
  });

  await t("ZIP باسم .session (امتداد غير متوقع) ⇒ يُستورد بالمحتوى", async () => {
    importCalls = []; bot.msgs = [];
    await docMod.handleDocument(bot, docMsg("backup.session", "application/octet-stream", goodZip));
    assert.strictEqual(importCalls.length, 1);
  });

  await t("ملف ليس ZIP أثناء انتظار الاستيراد ⇒ رسالة صريحة", async () => {
    importCalls = []; bot.msgs = []; stateNow = "awaiting_session_import";
    fetchBody = Buffer.from("this is definitely not a zip archive");
    await docMod.handleDocument(bot, docMsg("photo.jpg", "application/octet-stream", fetchBody));
    assert.strictEqual(importCalls.length, 0);
    assert.ok(bot.msgs.length >= 1, "صمت تام على ملف غير صالح");
    assert.match(bot.msgs[0], /ليس أرشيف جلسة|لم أستطع قراءة/);
  });

  await t("خطأ في الاستيراد ⇒ يُبلَّغ ولا يُبتلع", async () => {
    bot.msgs = []; stateNow = "awaiting_session_import"; fetchBody = goodZip;
    docMod.setDeps({
      _getState: () => ({ getState: () => ({ state: stateNow }), clearState() { } }),
      _getAutoReply: () => ({ saveAutoReply() { } }),
      _sessionImport: async () => { throw new Error("creds.json مفقود"); },
      DEVELOPER_ID: "1",
    });
    await docMod.handleDocument(bot, docMsg("s.zip", "application/zip", goodZip));
    assert.ok(bot.msgs.some((m) => /تعذر استيراد الجلسة/.test(m)), "الخطأ لم يُبلَّغ");
  });

  // ─── الحزمة: الشبكة الاحتياطية موجودة فعلاً ───
  await t("handleLinkingCallback لها ردّ احتياطي (لا return false بلا رسالة)", () => {
    const src = fs.readFileSync(INDEX, "utf8");
    const s = src.indexOf("async function handleLinkingCallback(");
    const e = src.indexOf("// src/bot/handlers/callbacks.ts", s);
    const body = src.slice(s, e);
    assert.match(body, /شبكة الأزرار/, "الشبكة الاحتياطية غير موجودة");
    assert.match(body, /data\.startsWith\("session_"\)/, "ردّ خاص بأزرار الجلسة غير موجود");
    const tail = body.trimEnd().split("\n").slice(-4).join("\n");
    assert.ok(!/^\s*return false;/m.test(tail), "الدالة ما زالت تنتهي بـ return false بلا ردّ");
  });

  await t("session_export و session_import موصولان فعلاً بالمعالجات", () => {
    const src = fs.readFileSync(INDEX, "utf8");
    const s = src.indexOf("async function handleLinkingCallback(");
    const e = src.indexOf("\n}\n", s);
    const body = src.slice(s, e);
    assert.match(body, /data === "session_export"[\s\S]{0,120}exportSessionFile/);
    assert.match(body, /data === "session_import"[\s\S]{0,260}awaiting_session_import/);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n[v8.98.3] ${pass}/${pass + fail}\n`);
  process.exit(fail ? 1 : 0);
}

run().catch((e) => { console.error("خطأ غير متوقع:", e); process.exit(1); });
