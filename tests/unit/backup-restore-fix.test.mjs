// tests/unit/backup-restore-fix.test.mjs — [v8.90.0]
// 🐞 المستخدم: «لما أرفع بيانات المستخدمين في GitHub وأعمل استعادة يقولي خطأ».
// السبب: githubPull كانت تمرّر onlyExistingUsers:true ⇒ أي مستخدم غير موجود
// في البوت يُتخطّى بصمت فتُرجع 0 مستخدم بلا سبب واضح.
// وطلب: حذف البيانات المرفوعة مسبقاً + إظهار الخطأ بالضبط.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildSnapshot, restoreSnapshot, ALL_AREAS } from "../../services/developer/settings-backup.mjs";

const src = fs.readFileSync(new URL("../../services/developer/backup-service.mjs", import.meta.url), "utf8");
const web = fs.readFileSync(new URL("../../dist/developer-web.mjs", import.meta.url), "utf8");
const ui = fs.readFileSync(new URL("../../public/developer-console.js", import.meta.url), "utf8");
const gh = fs.readFileSync(new URL("../../services/developer/github-backup.mjs", import.meta.url), "utf8");

const snapOf = () => buildSnapshot({
  userIds: ["u1", "u2"], areas: ALL_AREAS,
  getUser: () => ({ replies: [{ trigger: "hi", reply: "أهلاً" }], autopost: [{ text: "منشور" }] }),
});

test("① الاستعادة تنشئ المستخدم غير الموجود بدل تخطّيه", () => {
  const snap = snapOf();
  const dst = {};
  const rep = restoreSnapshot(snap, {
    userIds: ["u1", "u2"], getUser: () => null, onlyExistingUsers: false,
    saveUser: (id, p) => { dst[id] = { ...(dst[id] || {}), ...p }; }, setReplies: () => {},
  });
  assert.equal(rep.users, 2, "استُعيد المستخدمان");
  assert.equal(rep.skippedUsers.length, 0);
  assert.ok(dst.u1, "المستخدم الجديد أُنشئ");
});

test("② githubPull لم يبقَ على onlyExistingUsers:true", () => {
  assert.doesNotMatch(src, /onlyExistingUsers:\s*true/, "كان سبب الخطأ");
  assert.match(src, /onlyExistingUsers:\s*false/);
});

test("③ رسالة خطأ صريحة إن لم يُستعد أحد", () => {
  assert.match(src, /لم يُستعد أي مستخدم/);
  assert.match(src, /غير موجود في هذا البوت/);
});

test("④ مسار حذف النسخة موجود", () => {
  assert.match(web, /backup\/github\/delete/, "المسار");
  assert.match(src, /githubDelete/, "الخدمة");
  assert.match(gh, /export async function deleteBackup/, "دالة الحذف كانت موجودة بلا مسار");
});

test("⑤ الحذف يطلب تأكيداً صريحاً في الواجهة", () => {
  assert.match(ui, /data-del/, "زر الحذف");
  assert.match(ui, /لا يمكن التراجع/, "تحذير");
  assert.match(ui, /backup\/github\/delete/, "ينادي المسار");
});

test("⑥ الحذف يتحقق من sha (لا حذف عشوائي)", () => {
  const at = gh.indexOf("export async function deleteBackup");
  const block = gh.slice(at, at + 700);
  assert.match(block, /\^\[a-f0-9\]\{40\}\$/, "sha إلزامي (40 خانة hex)");
  assert.match(block, /sha\) غير صالح|sha.*غير صالح/, "رسالة رفض واضحة");
});

test("⑦ قائمة النسخ تُرجع sha لكل ملف", () => {
  const at = gh.indexOf("export async function listBackups");
  const block = gh.slice(at, at + 1400);
  assert.match(block, /sha:\s*item\.sha/, "الواجهة تحتاجه للحذف");
});

test("⑧ الاستعادة الكاملة تحفظ كل الأقسام الـ16", () => {
  const snap = snapOf();
  const dst = {};
  const rep = restoreSnapshot(snap, {
    userIds: ["u1"], getUser: () => null, onlyExistingUsers: false,
    saveUser: (id, p) => { dst[id] = { ...(dst[id] || {}), ...p }; }, setReplies: () => {},
  });
  assert.equal(snap.areas.length, 16);
  assert.equal(rep.errors.length, 0, rep.errors.join("·"));
  assert.ok(Array.isArray(dst.u1.autopost), "الأقسام الجديدة تصل أيضاً");
});
