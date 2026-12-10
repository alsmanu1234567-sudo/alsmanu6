// tests/integration/v8981-persist-and-space.mjs
// [v8.98.1] عطلان حقيقيان من السيرفر:
//   ① «ffmpeg خرج بالرمز null» — /tmp حجمه 100MB فقط
//   ② «كل تحديث يحذف مكتبات يوتيوب» — كانت داخل مجلد المشروع
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdirSync, rmSync, writeFileSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

const send = readFileSync(new URL("../../services/media/file-send.mjs", import.meta.url), "utf8");
const tools = readFileSync(new URL("../../services/developer/media-tools.mjs", import.meta.url), "utf8");
const idx = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
const sdl = readFileSync(new URL("../../stream-dl.mjs", import.meta.url), "utf8");

test("① مكان العمل لا يعتمد على tmpdir وحده (‎/tmp قد يكون 100MB)", () => {
  assert.match(send, /ALSMANU_MEDIA_DIR/, "لا يوجد متغيّر تحكّم");
  assert.match(send, /\.media-tmp/, "لا يوجد بديل داخل مجلد البوت");
  assert.match(send, /statfsSync/, "لا فحص للمساحة");
  assert.match(send, /500 \* 1024 \* 1024/, "لا حد أدنى للمساحة");
});

test("② فحص المساحة قبل بدء التنزيل", () => {
  assert.match(send, /_freeBytes\(workDir\(\)\) < 200/, "لا فحص مبكر للمساحة");
});

test("③ إشارة القتل تُفسَّر ولا تُعرض كـ null", () => {
  assert.match(send, /signal/, "لا التقاط للإشارة");
  assert.match(send, /نفدت|بلا مساحة كافية|أُوقف بإشارة/, "لا شرح للسبب");
  // يجب ألا تكون الرسالة القديمة الغامضة موجودة كحالة وحيدة
  assert.doesNotMatch(send, /reason: err\.trim\(\)\.slice\(-200\) \|\| `ffmpeg خرج بالرمز \$\{code\}`/, "بقيت الرسالة الغامضة");
});

test("④ مجلد المكتبات دائم خارج المشروع", () => {
  assert.match(tools, /ALSMANU_LIB_DIR/, "لا تحكّم صريح");
  assert.match(tools, /lib-libraries/, "لا مجلد دائم");
  assert.match(tools, /ensurePersistentLibDir/, "لا دالة تهيئة");
  assert.match(tools, /symlink/, "لا ربط رمزي");
  // LIB_DIR يجب ألا يشير لبنية المشروع مباشرة
  assert.doesNotMatch(tools, /export const LIB_DIR = path\.resolve\(MODULE_ROOT, 'bin', 'libraries'\)/, "ما زال داخل المشروع");
});

test("⑤ yt-dlp يُبحث عنه في الدائم أولاً", () => {
  assert.match(sdl, /lib-libraries/, "stream-dl لا يفحص المجلد الدائم");
  assert.match(sdl, /ALSMANU_LIB_DIR/, "stream-dl لا يحترم متغيّر التحكّم");
});

test("⑥ التهيئة تُنفَّذ عند الإقلاع", () => {
  assert.match(idx, /ensurePersistentLibDir/, "الإقلاع لا يثبّت المجلد الدائم");
});

test("⑦ نقل المكتبات الموجودة بدل إهدارها", () => {
  assert.match(tools, /report\.moved/, "لا نقل للمكتبات الموجودة");
  assert.match(tools, /rename/, "لا نقل فعلي");
});
