// اختبارات v8.62.0: أزرار الترويسة تفتح بطاقة المجموعة/الخيارات فعلياً + مدة الأمر
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ROOT = new URL("../../", import.meta.url).pathname;
const UI = readFileSync(ROOT + "public/group-chat-web.js", "utf8");
const Cmd = await import("../../dist/lib/audio-sticker-command.mjs");

test("أزرار الترويسة (⋯ و ⚙) مربوطة وتفتح البطاقات", () => {
  assert.match(UI, /bindHeaderButton\('hck-chatopts-btn', \(\) => openChatOptions\(\)\)/);
  assert.match(UI, /bindHeaderButton\('hck-settings'/);
  assert.match(UI, /state\.kind === 'group'\) openGroupProfile\(\)/);
  assert.match(UI, /else openChatOptions\(\)/);
});

test("البطاقات تستخدم class ثابت .hm-overlay مع display صريح", () => {
  assert.match(UI, /\.hm-overlay\{position:fixed;[^}]*display:none/);
  assert.match(UI, /\.hm-overlay\.open\{display:block !important/);
  assert.match(UI, /bg\.classList\.add\('hm-overlay'\)/);
  assert.match(UI, /bg\.style\.display = 'block'/);
  // عند الإغلاق تُخفى صريحاً
  assert.match(UI, /bg\.className = 'hm-overlay'; bg\.style\.display = 'none'/);
});

test("لا تعتمد قاعدة CSS على عنصر قد لا يكون موجوداً وقت الحقن", () => {
  // القاعدة القديمة كانت تبدأ بالمعرّفين مباشرة ⇒ لا تُطبَّق لو أُنشئت العقدة لاحقاً
  assert.doesNotMatch(UI, /\n  #hck-member,#hck-group\{position:fixed/);
  assert.match(UI, /#hck-member,#hck-group,#hck-chatopts\{position:fixed/);
});

test("قفل تمرير الصفحة خلف البطاقة", () => {
  assert.match(UI, /body\.hck-sheet-open\{overflow:hidden\}/);
  assert.match(UI, /document\.body\.classList\.add\('hck-sheet-open'\)/);
});

test("قراءة الثواني بعد الأمر نفسه: !as 8 / !as8 / !as 12s", () => {
  assert.equal(Cmd.parseSecondsArg("!as 8"), 8);
  assert.equal(Cmd.parseSecondsArg("!as8"), 8);
  assert.equal(Cmd.parseSecondsArg("!as 12s"), 12);
  assert.equal(Cmd.parseSecondsArg("  !as   7  "), 7);
});

test("بلا رقم يُترك الإعداد المحفوظ، والحدود 3–15", () => {
  assert.equal(Cmd.parseSecondsArg("!as"), null);
  assert.equal(Cmd.parseSecondsArg("!as hello"), null);
  assert.equal(Cmd.parseSecondsArg("!as 99"), 15);
  assert.equal(Cmd.parseSecondsArg("!as 1"), 3);
});

test("الأمر المخصص أيضاً يقبل الثواني بعده", () => {
  assert.equal(Cmd.parseSecondsArg("!ملصق 6", "!ملصق"), 6);
  assert.equal(Cmd.parseSecondsArg("!as 6", "!ملصق"), null);
});

test("الباندل يستخدم الرقم المكتوب بعد الأمر قبل الإعداد", () => {
  const idx = readFileSync(ROOT + "dist/index.mjs", "utf8");
  assert.match(idx, /parseSecondsArg\(trimmed, myS\.audioStickerCmd \|\| "!as"\)/);
  assert.match(idx, /if \(_argSec\) _asSeconds = _argSec;/);
  assert.match(idx, /stickerSeconds: _asSeconds/);
});
