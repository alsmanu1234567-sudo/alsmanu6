// tests/unit/audit-fixes.test.mjs — [v8.79.3]
// ثغرات وأخطاء وُجدت بالفحص وأُصلحت:
//  ① _viewOnceEnabledFor يستخدم `user` غير معرّف في نطاقه
//  ② البوت يقبل أرقاماً وهمية (+11111111111 · +249000000000)
//  ③ رسائل خطأ ناقصة للأسباب الجديدة
//  ④ تعليق صيني في كود الإنتاج
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizePhone } from "../../dist/lib/number-intel.mjs";
import { buildNumberInfo } from "../../dist/lib/number-info.mjs";

const idx = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");

test("① _viewOnceEnabledFor لا يستخدم متغيراً خارج نطاقه", () => {
  const at = idx.indexOf("function _viewOnceEnabledFor");
  const block = idx.slice(at, at + 500);
  assert.doesNotMatch(block, /typeof user ===/, "كان يستخدم `user` غير المعرّف");
  assert.match(block, /getUser\(uid\)/, "الصحيح: قراءة المستخدم بمُعرّفه");
});

test("② أرقام وهمية تُرفض برمز سبب واضح", () => {
  assert.equal(normalizePhone("+11111111111").ok, false);
  assert.equal(normalizePhone("+249000000000").ok, false);
  assert.equal(normalizePhone("+249555555555").reason, "placeholder-number");
});

test("② أرقام حقيقية لعدة دول ما زالت تُقبل", () => {
  for (const [num, e164] of [
    ["+249962342324", "+249962342324"],
    ["+201234567890", "+201234567890"],
    ["+966501234567", "+966501234567"],
    ["0962342324", "+249962342324"],
    ["+249 96 234 2324", "+249962342324"],
  ]) {
    const r = normalizePhone(num);
    assert.equal(r.ok, true, `${num} يجب أن يُقبل`);
    assert.equal(r.e164, e164);
  }
});

test("② الرقم الوطني الأطول من المسموح+2 يُرفض بـ wrong-length", () => {
  // السودان len=9 ⇒ الحد 11 رقم وطني
  assert.equal(normalizePhone("+24996234232412").ok, true, "11 رقم مقبول (هامش 2)");
  assert.equal(normalizePhone("+249962342324123").reason, "wrong-length", "12 رقم مرفوض");
});

test("③ رسالة خطأ مفهومة للمستخدم لا «رقم غير صالح»", async () => {
  const r = await buildNumberInfo({ uid: "audit", rawNumber: "+11111111111", useTruecaller: false });
  assert.equal(r.ok, false);
  assert.match(r.message, /وهمي/);
});

test("④ لا نص صيني في كود الإنتاج", () => {
  assert.doesNotMatch(idx, /先从|的中文|中文/);
});

test("⑤ الأوامر الحساسة داخل كتلة fromMe (لا يستطيعها غريب)", () => {
  const guard = idx.indexOf("if (msg.key.fromMe) {");
  const ni = idx.indexOf("const _niCmd =");
  const spam = idx.indexOf("myS.spamEnabled");
  assert.ok(guard > 0 && ni > guard, "/من داخل fromMe");
  assert.ok(spam > guard, "!sp داخل fromMe");
});

test("⑥ تنفيذ خارجي (ffmpeg/yt-dlp) بمصفوفة args لا shell", () => {
  assert.doesNotMatch(idx, /exec\s*\(\s*`[^`]*\$\{/, "لا أوامر shell بمدخل متغيّر");
  assert.match(idx, /execFileP\(/, "يُستخدم execFile بأسماء ثنائيات");
});
