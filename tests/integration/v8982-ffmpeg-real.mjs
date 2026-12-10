// [v8.98.2] اختبارات تفصّي عطل ffmpeg الحقيقي
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ffe = readFileSync(new URL("../../dist/services/media/ffmpeg-path.mjs", import.meta.url), "utf8");
const send = readFileSync(new URL("../../services/media/file-send.mjs", import.meta.url), "utf8");

test("① FFMPEG_PATH لا يُفحص قبل ffmpeg النظام", () => {
  // العطل: كان يُعاد كما هو بلا اختبار ⇒ ffmpeg-static المعطوب دائماً
  const iSys = ffe.indexOf("_systemHasFfmpeg()");
  const iEnv = ffe.indexOf("process.env.FFMPEG_PATH");
  assert.ok(iSys > 0, "لا فحص للنظام");
  assert.ok(iEnv > 0, "لا فحص للبيئة");
  assert.ok(iSys < iEnv, "البيئة تُفحص قبل النظام — يعود العطل");
});

test("② اختبار شبكة حقيقي لا محلي فقط", () => {
  assert.match(ffe, /_opensNetworkInput/, "لا اختبار شبكة");
  assert.match(ffe, /signal:/, "لا كشف للإشارة");
});

test("③ libavfi وحده لا يكفي — الاختباران معاً", () => {
  assert.match(ffe, /_mergesLocally/, "لا اختبار محلي");
  const iLocal = ffe.indexOf("    if (!(await _mergesLocally(bin)))");
  const iNet = ffe.indexOf("const net = await _opensNetworkInput(bin)");
  assert.ok(iLocal > 0 && iNet > 0 && iNet > iLocal, "الاختبار المحلي فقط");
});

test("④ yt-dlp يسبق ffmpeg في التنزيل", () => {
  const iYt = send.indexOf("let dl = await ytdlpDownload");
  const iFf = send.indexOf("dl = await downloadUrlToFile");
  assert.ok(iYt > 0, "لا ytdlpDownload");
  assert.ok(iFf > iYt, "ffmpeg يُجرَّب قبل yt-dlp");
});

test("⑤ faststart إلزامي في تنزيل yt-dlp", () => {
  assert.match(send, /movflags \+faststart/, "لا faststart");
  assert.match(send, /merge-output-format/, "لا تحديد حاوية");
});

test("⑥ الكوكيز تُمرَّر لـ yt-dlp", () => {
  assert.match(send, /--cookies/, "لا تمرير كوكيز");
  assert.match(send, /_findCookieFile/, "لا بحث عن ملف الكوكيز");
});

test("⑦ yt-dlp يُبحث عنه في المجلد الدائم", () => {
  assert.match(send, /lib-libraries/, "لا يفحص المجلد الدائم");
  assert.match(send, /ALSMANU_LIB_DIR/, "لا يحترم متغيّر التحكّم");
});

test("⑧ ffprobe مشتق من ffmpeg المختار", () => {
  assert.match(ffe, /export function ffprobeFor/, "لا دالة ffprobeFor");
});
