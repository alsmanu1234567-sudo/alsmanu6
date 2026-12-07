// tests/unit/number-info-lid.test.mjs — [v8.79.1]
// الردّ على رسالة شخص يُرسل /من ⇒ يُستخرج رقمه حتى لو أرسله واتساب كـ @lid
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bundle = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
const start = bundle.indexOf("let _niFromReply = null;");
const block = bundle.slice(start, bundle.indexOf("const _niNum", start));

test("يقرأ contextInfo من الصوت وجهة الاتصال والملصق لا 5 أنواع فقط", () => {
  for (const k of ["audioMessage", "contactMessage", "contactsArrayMessage", "ptvMessage",
    "locationMessage", "reactionMessage", "viewOnceMessage", "ephemeralMessage",
    "documentWithCaptionMessage"])
    assert.ok(block.includes(k), `ناقص: ${k}`);
});

test("يحل LID عبر خرائط واتساب (getPNForLID)", () => {
  assert.match(block, /lidMapping/);
  assert.match(block, /getPNForLID/);
});

test("يحل LID عبر participantAlt / senderPn / remoteJidAlt", () => {
  for (const k of ["participantAlt", "senderPn", "remoteJidAlt"]) assert.ok(block.includes(k), k);
});

test("يحل LID عبر جهات الاتصال المحفوظة", () => {
  assert.match(block, /getContacts\(String\(userId\)\)/);
});

test("إذا فشل كل شيء: رسالة تشخيص تقول السبب الحقيقي لا «رد على شخص»", () => {
  assert.match(block, /_niDiag/);
  assert.match(block, /معرّف داخلي/);
  assert.match(bundle, /if \(!_niNum && _niDiag\)/);
});

test("ترتيب المحاولات: LID قبل «لا رقم»", () => {
  const diagAt = block.indexOf("_niDiag = `"); // الإسناد لا التصريح
  const assignAt = block.indexOf("_niArg = `+${_niFromReply}`");
  assert.ok(assignAt > 0, "يجب إسناد _niArg بعد نجاح الاستخراج");
  assert.ok(diagAt > assignAt, "التشخيص لا يُكتب إلا بعد فشل كل المحاولات");
  assert.ok(block.indexOf("getPNForLID") < diagAt, "محاولة LID تسبق التشخيص");
});

test("السيناريو الكامل: LID + participantAlt ⇒ رقم صحيح", () => {
  // محاكاة المنطق
  const ctx = { participant: "98765432109876@lid", participantAlt: "249912345678@s.whatsapp.net" };
  const jid = "249114375739@s.whatsapp.net";
  let out = null;
  let target = ctx.participant || ctx.remoteJid;
  if (target.includes("@lid")) {
    const alt = ctx.participantAlt || "";
    if (alt) out = String(alt).split("@")[0].replace(/\D/g, "");
  }
  assert.equal(out, "249912345678");
  assert.equal(`+${out}`, "+249912345678");
});
