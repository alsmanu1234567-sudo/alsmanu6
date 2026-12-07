// tests/unit/ffmpeg-bootstrap.test.mjs — [v8.72.0]
// ffmpeg يجب أن يتبع نفس مسار المكتبات الخارجي، ولا يُعاد تثبيته إن كان سليماً،
// والبوت يستخدم المسار الصحيح لا "ffmpeg" من PATH.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync, rmSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ffmpegStaticPath, isFfmpegUsable, resolveFfmpegPath, ensureFfmpeg } from "../../bootstrap/ffmpeg.mjs";

const TMP = join(tmpdir(), `ffmpeg-test-${Date.now()}`);

test("مسار ffmpeg = نفس مسار المكتبات الخارجي/node_modules/ffmpeg-static", () => {
  const p = ffmpegStaticPath("/host/bol");
  assert.equal(p, "/host/bol/node_modules/ffmpeg-static/ffmpeg");
});

test("ملف تالف (صغير) لا يُعتبر صالحاً", () => {
  mkdirSync(join(TMP, "node_modules", "ffmpeg-static"), { recursive: true });
  const p = ffmpegStaticPath(TMP);
  writeFileSync(p, "x");
  assert.equal(isFfmpegUsable(p), false);
  rmSync(TMP, { recursive: true, force: true });
});

test("ensureFfmpeg لا يعيد التثبيت إن كان الملف سليماً (يفحصه بالتنفيذ)", () => {
  // نستخدم ffmpeg المثبّت فعلياً في المشروع كمصدر موثوق
  const real = resolveFfmpegPath({ externalDepsDir: "", explicit: join(process.cwd(), "node_modules/ffmpeg-static/ffmpeg") });
  if (!isFfmpegUsable(real)) return; // بيئة بلا ffmpeg — الاختبار مستقل
  const dir = join(tmpdir(), `ffm-ok-${Date.now()}`);
  mkdirSync(join(dir, "node_modules", "ffmpeg-static"), { recursive: true });
  // نسخة صالحة في المسار الخارجي
  copyFileSync(real, ffmpegStaticPath(dir));
  return ensureFfmpeg(dir, { log: () => {} }).then((r) => {
    assert.equal(r.ok, true);
    assert.equal(r.action, "present"); // لم يُنزّل شيئاً
    rmSync(dir, { recursive: true, force: true });
  });
});

test("bootstrap يستدعي ensureFfmpeg قبل تشغيل الباندل", () => {
  const src = readFileSync(new URL("../../bootstrap/index.mjs", import.meta.url), "utf8");
  assert.match(src, /ensureFfmpeg/);
  assert.match(src, /process\.env\.FFMPEG_PATH = ff\.path/);
});

test("مكتبة الملصق تقرأ FFMPEG_PATH أولاً ثم المكتبات الخارجية", () => {
  const src = readFileSync(new URL("../../dist/lib/audio-sticker.mjs", import.meta.url), "utf8");
  const iPath = src.indexOf("FFMPEG_PATH");
  const iExternal = src.indexOf("BOT_EXTERNAL_DEPS_DIR");
  assert.ok(iPath > 0 && iExternal > iPath, "FFMPEG_PATH يجب أن يسبق المكتبات الخارجية");
  assert.match(src, /export function ffmpegPathForCli/);
});
