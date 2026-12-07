// tests/unit/forward-multi-dest-send.test.mjs — [v8.85.0]
// التحويل الفعلي يرسل لكل وجهة، والتوافق الخلفي محفوظ.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";

const src = fs.readFileSync(new URL("../../dist/forward.mjs", import.meta.url), "utf8");

test("① حلقة الإرسال تمر على كل الوجهات", () => {
  assert.match(src, /for \(const destJid of _dests\)/, "يجب حلقة على الوجهات");
  assert.match(src, /const _dests = destinationsOf\(rule\)/, "تقرأ القائمة الموحّدة");
});

test("② لا يبقى شرط وجهة واحدة", () => {
  const at = src.indexOf("for (const destJid of _dests)");
  const block = src.slice(at, at + 6000);
  assert.ok(block.includes("sock.sendMessage(destJid"), "الإرسال لكل وجهة");
  assert.doesNotMatch(src.slice(at - 500, at), /if \(!rule\.destination\) continue/, "الحقل القديم وحده لا يوقف");
});

test("③ webCreateRule بلا شرط ملكية", () => {
  const at = src.indexOf("export function webCreateRule");
  const block = src.slice(at, src.indexOf("export function webUpdateRule"));
  assert.doesNotMatch(block, /هذه المصادر غير متاحة لك/, "لا فحص ملكية للمصادر");
  assert.doesNotMatch(block, /الوجهة غير موجودة في قنواتك/, "لا فحص ملكية للوجهات");
  assert.match(block, /normalizeTargetList/, "توحيد المعرّفات فقط");
  assert.match(block, /findSelfLoop/, "منع الحلقة فقط");
});

test("④ webUpdateRule بلا شرط ملكية", () => {
  const at = src.indexOf("export function webUpdateRule");
  const block = src.slice(at, src.indexOf("export function webDeleteRule"));
  assert.doesNotMatch(block, /هذه المصادر غير متاحة لك/);
  assert.doesNotMatch(block, /الوجهة غير موجودة في قنواتك/);
  assert.match(block, /destinationsOf/);
});

test("⑤ يبقى فلتر الملكية على مستوى القاعدة نفسها (أمان)", () => {
  assert.match(src, /String\(r\.ownerUid\) === uid/, "المستخدم لا يعدّل قاعدة غيره");
});

test("⑥ السقف واسع: 200 مصدر · 50 وجهة", () => {
  assert.match(src, /import \{[^}]*TARGET_LIMITS[^}]*\} from "\.\.\/services\/forward-targets\.mjs"/, "السقوف مستوردة");
  assert.match(src, /maxSources: TARGET_LIMITS\.maxSources/);
});

test("⑦ الواجهة ترسل destinations", () => {
  const web = fs.readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");
  assert.match(web, /destinations: SHEET\.dstSel/, "تُرسل القائمة");
  assert.match(web, /destination: SHEET\.dstSel\[0\]/, "توافق خلفي");
});

test("⑧ الواجهة فيها اختيار متعدد للوجهات", () => {
  const web = fs.readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");
  assert.match(web, /function togDst\(/, "تبديل وجهة");
  assert.match(web, /function addDstPhone\(/, "إضافة رقم يدوياً");
  assert.match(web, /function rmDst\(/, "إزالة وجهة");
  assert.match(web, /SHEET\.dstSel\.length/, "عدّاد الوجهات");
});

test("⑨ إنشاء فعلي: 4 مصادر · 5 وجهات بلا ملكية", async () => {
  process.env.BOT_DATA_DIR = fs.mkdtempSync(os.tmpdir() + "/fw-t-");
  const fw = await import("../../dist/forward.mjs");
  const uid = "t-" + Date.now();
  const r = fw.webCreateRule(uid, {
    sources: ["s1@g.us", "s2@g.us", "966512345678", "s4@newsletter"],
    destinations: ["d1@g.us", "d2@newsletter", "966599999999", "d4@g.us", "d5@g.us"],
  });
  assert.equal(r.sources.length, 4);
  assert.equal(r.destinations.length, 5);
  assert.equal(r.destination, "d1@g.us", "توافق خلفي");
  assert.equal(r.sources[2], "966512345678@s.whatsapp.net", "الرقم الخام يُوحَّد");
  fw.webDeleteRule(uid, r.id);
});
