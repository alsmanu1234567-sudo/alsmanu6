// tests/unit/truecaller-session-code.test.mjs — [TRUECALLER v8.69.0]
// تصدير/استعادة الجلسة ككود نصي TC1-… + أوامر البوت.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  exportSessionCode,
  importSessionCode,
  setTruecallerToken,
  truecallerStatus,
  _resetTruecallerForTest,
} from "../../dist/lib/truecaller-client.mjs";

const UID = `sess-${process.pid}-${Date.now()}`;

test("لا كود بلا جلسة", () => {
  _resetTruecallerForTest(UID);
  assert.equal(exportSessionCode(UID), "");
});

test("التصدير يعطي كوداً بصيغة TC1 ثم الاستعادة ترجعه", () => {
  setTruecallerToken(UID, "installation-token-abcdef123456", { phone: "+249114375739" });
  const code = exportSessionCode(UID);
  assert.match(code, /^TC1-[A-Za-z0-9_-]+-[A-Z0-9]{2,4}$/);
  _resetTruecallerForTest(UID);                 // حذف الملف — محاكاة سيرفر آخر
  assert.equal(truecallerStatus(UID).linked, false);
  const res = importSessionCode(UID, code);
  assert.equal(res.ok, true);
  const st = truecallerStatus(UID);
  assert.equal(st.linked, true);
  assert.equal(st.phone, "+249114375739");
  assert.equal(st.maskedToken, "inst…3456");
  _resetTruecallerForTest(UID);
});

test("الكود التالف يُرفض برسالة واضحة", () => {
  setTruecallerToken(UID, "installation-token-abcdef123456");
  const code = exportSessionCode(UID);
  const broken = `${code.slice(0, -1)}${code.endsWith("A") ? "B" : "A"}`;
  const res = importSessionCode(UID, broken);
  assert.equal(res.ok, false);
  assert.match(res.message, /تالف|ناقص/);
  _resetTruecallerForTest(UID);
});

test("رفض الصيغ الخاطئة والفراغ", () => {
  assert.equal(importSessionCode(UID, "").ok, false);
  assert.equal(importSessionCode(UID, "hello world").ok, false);
  assert.equal(importSessionCode(UID, "TC2-abc-1234").ok, false);
});

test("الكود لا يحوي كلمة مرور ولا رمز تحقق — التوكن فقط", () => {
  setTruecallerToken(UID, "only-this-token-matters-987654", { phone: "+249900000001" });
  const code = exportSessionCode(UID);
  const payload = JSON.parse(Buffer.from(code.split("-")[1], "base64url").toString("utf8"));
  assert.deepEqual(Object.keys(payload).sort(), ["linkedAt", "phone", "token", "v"]);
  _resetTruecallerForTest(UID);
});

test("أوامر البوت /جلسة موصولة في المعالج ومسارات الويب موجودة", () => {
  const index = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  assert.match(index, /\[TRUECALLER-SESSION v8\.69\.0\]/);
  assert.match(index, /\\\/جلسة/);
  assert.match(index, /exportSessionCode/);
  assert.match(index, /importSessionCode/);
  const web = readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");
  assert.match(web, /\/api\/my-msgs\/truecaller\/export/);
  assert.match(web, /\/api\/my-msgs\/truecaller\/import/);
  const ui = readFileSync(new URL("../../public/number-info-web.js", import.meta.url), "utf8");
  assert.match(ui, /ni-sess-export/);
  assert.match(ui, /ni-sess-import/);
  assert.match(ui, /data-tc-tab="restore"/);
});

test("قسم رسائلي محتفظ بكل ميزاته القديمة (لم يُحذف شيء)", () => {
  const myMsgs = readFileSync(new URL("../../public/my-msgs-web.js", import.meta.url), "utf8");
  for (const marker of ["mm-ai-image", "data-feature", "mm-add", "mm-group-save", "mm-pair", "mm-number-info"]) {
    assert.ok(myMsgs.includes(marker), `ميزة مفقودة: ${marker}`);
  }
  const features = readFileSync(new URL("../../dist/my-msgs.mjs", import.meta.url), "utf8");
  const count = (features.match(/\{ id: "/g) || []).length;
  assert.ok(count >= 26, `عدد الميزات ${count} أقل من المتوقع`);
});
