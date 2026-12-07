// tests/unit/number-info-reply.test.mjs — [v8.76.0]
// الردّ على رسالة أي شخص بـ /من ⇒ يأخذ رقمه ويبحث عنه في تروكولر.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bundle = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
const block = (() => {
  const i = bundle.indexOf("NUMBER-INFO v8.76.0");
  return bundle.slice(i, i + 7000);
})();

test("يُستخرج الرقم من سياق الردّ", () => {
  assert.match(block, /contextInfo/);
  assert.match(block, /participant/);
  assert.match(block, /remoteJid/);
});

test("الصيغة تُحوَّل إلى +E164 التي يقبلها تروكولر", () => {
  assert.match(block, /_niArg = `\+\$\{_niFromReply\}`/);
});

test("معرّفات LID الجديدة مدعومة (participantAlt / senderPn)", () => {
  assert.match(block, /participantAlt/);
  assert.match(block, /senderPn/);
  assert.match(block, /@lid/);
});

test("بلا رقم وبلا ردّ ⇒ رسالة شرح تذكر الطريقتين", () => {
  const i = bundle.indexOf("وسآخذ رقمه تلقائياً");
  assert.ok(i > 0, "يجب أن تشرح الرسالة أن الردّ يكفي");
});

test("بعد الاستخراج يمرّ عبر نفس مسار البحث (تروكولر)", () => {
  assert.match(block, /_niNum/);
  const after = bundle.slice(bundle.indexOf("_niNum"), bundle.indexOf("_niNum") + 1500);
  assert.match(after, /buildNumberInfo/);
});
