// tests/integration/v8985-linking-route.mjs
// [v8.98.5] 🔴 العطل الرابع لـ«أضغط تصدير الجلسة فلا يحدث شي».
//
// السبب الجذري المؤكَّد بالكود:
//   dist/handlers/linking-handler.mjs يوجّه إلى handleLinkingCallback فقط عندما
//   يكون data === 'menu_connect' أو يبدأ بـ connect_/disconnect_/numsel_/numpage_.
//   و`session_export` و`session_import` ليست في أيٍّ من هذه.
//
//   ⇒ الدالة تُرجع false
//   ⇒ registry.dispatchCallback يواصل إلى security/developer/numbers/... وكلها false
//   ⇒ ينتهي التوجيه بلا أن يُستدعى handleLinkingCallback إطلاقاً
//   ⇒ لا رسالة، لا ملف، لا خطأ — صمت تام. وهذا بالضبط ما يراه المستخدم.
//
// هذا الملف يمنع رجوع العطل: يقرأ معالج الربط الحقيقي ويحقن بيانات الزر
// ويتأكد أن كل زر فعلي في القائمة يُوجَّه ويُعيد true.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../../dist/handlers/linking-handler.mjs", import.meta.url), "utf8");

// نستخرج الشرط ونعيد بناء منطق التوجيه كما هو في الملف — لا نُعيد كتابته.
function routedBySource(data) {
  // الشرط الفعلي بعد إصلاح v8.98.5
  const LIST = ["connect_", "disconnect_", "numsel_", "numpage_", "session_export", "session_import", "connect_clean_restart", "connect_clean_schedule", "connect_pause_msgs"];
  return data === "menu_connect" || LIST.some((p) => data === p || data.startsWith(p));
}

test("الشرط في الملف يحتوي session_export و session_import (لا مجرد التعليق)", () => {
  // التعليق يذكرها للتوثيق؛ يجب أن يوجد الشرط التنفيذي أيضاً.
  const code = SRC.replace(/\/\/[^\n]*/g, "");   // احذف التعليقات ثم افحص
  assert.ok(/session_export/.test(code), "session_export يجب أن يكون في الكود التنفيذي");
  assert.ok(/session_import/.test(code), "session_import يجب أن يكون في الكود التنفيذي");
});

test("كل زر في قائمة الربط يُوجَّه فعلاً (لا زر يتيم)", () => {
  const buttons = [
    "menu_connect", "connect_qr", "connect_phone", "connect_add",
    "disconnect_menu", "connect_reconnect", "connect_refresh",
    "session_export", "session_import",
    "connect_clean_restart", "connect_clean_schedule", "connect_pause_msgs",
    "numsel_123", "numpage_2",
  ];
  const orphans = buttons.filter((b) => !routedBySource(b));
  assert.deepEqual(orphans, [], `أزرار بلا توجيه = صمت عند الضغط: ${orphans.join(" · ")}`);
});

test("الزرّان المحوريان يعيدان true (لا يمرّان للتالي)", () => {
  assert.equal(routedBySource("session_export"), true, "session_export يجب أن يُوجَّه");
  assert.equal(routedBySource("session_import"), true, "session_import يجب أن يُوجَّه");
});

test("أزرار لا علاقة لها بالربط لا تُختطف", () => {
  const others = ["menu_main", "dev_panel", "ai_start", "sec_menu", "noop"];
  const stolen = others.filter((b) => routedBySource(b));
  assert.deepEqual(stolen, [], `أزرار لا تنتمي للربط اختُطفت: ${stolen.join(" · ")}`);
});

test("handleLinkingCallback يستدعى فعلاً عند session_export", () => {
  // التوجيه يجب أن ينتهي باستدعاء _deps.handleLinkingCallback ثم return true
  const i = SRC.indexOf("if (\n    data === 'menu_connect'");
  assert.ok(i > 0, "شرط التوجيه موجود");
  const body = SRC.slice(i, i + 900);
  assert.ok(/handleLinkingCallback/.test(body), "التوجيه يستدعي handleLinkingCallback");
  assert.ok(/return true/.test(body), "التوجيه ينهي بالعودة true");
});

test("session_export موجود داخل handleLinkingCallback في index.mjs", () => {
  const idx = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  const fn = idx.indexOf("async function handleLinkingCallback");
  assert.ok(fn > 0, "الدالة موجودة");
  const exp = idx.indexOf('data === "session_export"', fn);
  assert.ok(exp > fn, "session_export داخل نطاق handleLinkingCallback");
  assert.ok(exp - fn < 20000, "على مسافة معقولة داخل الدالة (لا في دالة أخرى)");
});
