// tests/unit/truecaller-bundle-wiring.test.mjs — [v8.73.1]
// البوت كان يقول «لا يوجد اسم» لأن الباندل يستخدم search5 + type=4 + Token.
// هذه الحراسة تمنع رجوع ذلك للأبد.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bundle = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");

test("الباندل يستدعي المكتبة الموحّدة قبل أي كود قديم", () => {
  const iLib = bundle.indexOf("_tcLib.truecallerSearch");
  assert.ok(iLib > 0, "يجب أن يستدعي truecallerSearch من المكتبة");
  const iOld = bundle.indexOf("search5-noneu");
  assert.ok(iOld > iLib, "المكتبة يجب أن تسبق المسار القديم");
});

test("المسار القديم لم يعد الأول في دالة البحث عن الاسم", () => {
  const start = bundle.indexOf("async function scrapeTruecaller");
  assert.ok(start > 0);
  const body = bundle.slice(start, start + 2000);
  assert.match(body, /truecallerSearch/);
  assert.match(body, /TRUECALLER v8\.73\.1/);
});

test("المكتبة تستخدم webapi search/v2 بنوع 44 (الطريقة التي تعمل)", () => {
  const lib = readFileSync(new URL("../../dist/lib/truecaller-client.mjs", import.meta.url), "utf8");
  assert.match(lib, /search\/v2\?q=.*type=44/);
  assert.match(lib, /webapi\/noneu\/search\/v2|BASE\.web\}\/search\/v2/);
  // type=4 لا يجب أن يكون أول طلب
  const i44 = lib.indexOf("type=44");
  const i4 = lib.indexOf("type=4&encoding");
  assert.ok(i44 > 0, "type=44 مطلوب");
  if (i4 > 0) assert.ok(i44 < i4, "type=44 يجب أن يأتي أولاً");
});
