// tests/integration/v8971-wa-download.mjs
// [v8.97.1] اختبار انحدار لمسارات التنزيل من واتساب (/vid /song /film)
//
// ⚠️ سبب وجود هذا الملف: لوحة المطوّر كانت تعمل بينما الأوامر من واتساب
// تفشل بـ«لم أجد نتائج». الأسباب الخمسة كانت كلها في stream-dl.mjs
// (مسار واتساب) ولا يراها أي اختبار لأن اللوحة تستخدم مسارًا آخر.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const src = readFileSync(join(ROOT, "stream-dl.mjs"), "utf8");
const idx = readFileSync(join(ROOT, "dist/index.mjs"), "utf8");

test("① ytdlpBin يفحص bin/libraries ويضبط بت التنفيذ", () => {
  // bin/yt-dlp-py مدمج بلا بت تنفيذ — كان يُختار أولاً ويفشل بصمت
  assert.match(src, /bin", "libraries", "yt-dlp"/, "bin/libraries/yt-dlp غير مفحوص");
  assert.match(src, /statSync\(cand\)\.mode & 0o111|mode & 0o111/, "لا فحص لبت التنفيذ");
  assert.match(src, /chmodP\(cand, 0o755\)|chmod/, "لا ضبط تلقائي لبت التنفيذ");
  // يجب أن يختبر التشغيل لا الوجود فقط
  assert.match(src, /tryRun\(cand\)/, "لا اختبار تشغيل فعلي");
});

test("② الكوكيز: yt-cookies.txt لا cookies.txt فقط", () => {
  // المسار كان يبحث عن cookies.txt وحده ⇒ كوكيز المستخدم تُهمَل في واتساب
  assert.match(src, /yt-cookies\.txt/, "yt-cookies.txt غير مفحوص");
  assert.match(src, /cookieCandidates/, "لا قائمة مرشّحات للكوكيز");
});

test("③ --js-runtimes إلزامي — بدونه يوتيوب لا يعطي أي صيغة", () => {
  assert.match(src, /nodeBinForYt/, "دالة Node مفقودة");
  assert.match(src, /major >= 22/, "لا تحقق من إصدار Node ≥ 22");
  // يجب أن تُمرَّر في كل استدعاءات yt-dlp
  const runtimeHits = (src.match(/--js-runtimes/g) || []).length;
  assert.ok(runtimeHits >= 3, `--js-runtimes يظهر ${runtimeHits} مرة فقط (المطلوب ≥3)`);
});

test("④ --remote-components ejs:github لحلّ تحدي يوتيوب", () => {
  assert.match(src, /ejs:github/, "مكوّن EJS البعيد مفقود");
});

test("⑤ الفيديو يُبثّ عبر yt-dlp لا عبر رابط googlevideo خام", () => {
  // روابط googlevideo ترجع 403 للفيديو، لذا directUrl لا يصلح للفيديو
  const videoPlan = src.slice(
    src.indexOf("async function resolveVideoPlan"),
    src.indexOf("// ═══", src.indexOf("async function resolveVideoPlan"))
  );
  assert.match(videoPlan, /ytdlpReadable/, "resolveVideoPlan لا يستخدم ytdlpReadable للفيديو");
  // لا يجوز تعيين directUrl في خطة الفيديو (سيفشل 403)
  assert.doesNotMatch(videoPlan, /plan\.directUrl = /, "ما زال يُعيّن directUrl للفيديو");
});

test("⑥ الصوت يُبثّ عبر yt-dlp (روابط m4a الخام غير موثوقة)", () => {
  const songFn = src.slice(src.indexOf("export async function streamSong"));
  assert.match(songFn, /ytdlpReadable/, "streamSong لا يستخدم ytdlpReadable");
  assert.match(songFn, /140/, "لا يفضّل m4a/AAC");
});

test("⑦ urlToStream يرسل User-Agent (Baileys يرسل Origin فقط ⇒ 403)", () => {
  assert.match(src, /export async function urlToStream/, "urlToStream مفقودة");
  const fn = src.slice(src.indexOf("export async function urlToStream"));
  assert.match(fn, /"User-Agent"/, "urlToStream بلا User-Agent");
});

test("⑧ تسمية الجودات موحّدة بين stream-dl و dist/index", () => {
  // 1=360 · 2=480 · 3=720 في الاثنين — كانت 720/1080 في أحدهما
  assert.match(src, /2: "متوسطة 480p"/, "stream-dl لم يوحّد 480p");
  assert.match(src, /3: "عالية 720p"/, "stream-dl لم يوحّد 720p");
  assert.match(idx, /2: "متوسطة 480p"/, "dist/index لم يوحّد 480p");
  assert.match(src, /quality === 2 \? 480 : 720/, "سقف الارتفاع غير موحّد");
});

test("⑨ التسجيل يستخدم stream-dl + مسار التنزيل الكامل (لا البث)", () => {
  assert.match(idx, /stream-dl\.mjs/, "dist/index لا يستورد stream-dl");
  // [v8.98.0] تغيّرت القاعدة: لا بثّ مجزّأ — بل نزّل كاملاً ثم أرسل ثم احذف.
  // البث كان ينتج moov في النهاية ⇒ «هذا الفيديو غير متاح لوجود خلل ما في ملف الفيديو».
  assert.match(idx, /videoSourceUrls/, "/vid لا يستخدم videoSourceUrls");
  assert.match(idx, /songSource/, "/song لا يستخدم songSource");
  assert.match(idx, /filmSourceUrls/, "/film لا يستخدم filmSourceUrls");
  assert.match(idx, /file-send\.mjs/, "لا يستورد وحدة التنزيل/الإرسال/الحذف");
  assert.match(idx, /downloadSendDelete/, "لا يستخدم downloadSendDelete");
  // ولا يبقى أي مسار بث مجزّأ نشط
  assert.doesNotMatch(idx, /PATCH_STREAM_DL_V3_APPLIED/, "بقيت كتلة البث القديم");
});

test("⑩ لا مسار صامت: الأخطاء تُسجَّل لا تُبتلع", () => {
  // كان getDirectUrls يفشل داخل catch {} فتظهر «لم أجد» بلا سبب
  assert.match(src, /errTail/, "لا التقاط لخطأ stderr");
  assert.match(src, /yt-dlp غير موجود أو لا يعمل/, "رسالة الخطأ غير واضحة");
});
