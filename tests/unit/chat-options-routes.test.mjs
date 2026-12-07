// اختبارات v8.60.0 على مستوى المسارات: تسجيل خيارات المحادثة، السبام، صورة البروفايل
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerWebApp } from "../../dist/webapp.mjs";

const routes = new Map();
const app = { get: (p, h) => routes.set("GET " + p, h), post: (p, ...h) => routes.set("POST " + p, h[h.length - 1]), options: () => {} };
registerWebApp(app, {});

test("مسارات خيارات المحادثة والترجمة مسجّلة", () => {
  assert.ok(routes.has("GET /api/wa/chat/languages"));
  assert.ok(routes.has("GET /api/wa/chat/options"));
  assert.ok(routes.has("POST /api/wa/chat/options"));
  assert.ok(routes.has("POST /api/wa/chat/translate"));
});

test("مسار السبام وصورة البروفايل مسجّلة", () => {
  assert.ok(routes.has("POST /api/wa/chat/spam"));
  assert.ok(routes.has("GET /api/wa/chat/profile/pic"));
  assert.ok(routes.has("POST /api/wa/chat/profile/pic/telegram"));
});

test("واجهة الخيارات تحمل ترجمة الواردة والصادرة والسبام", () => {
  const root = new URL("../../", import.meta.url).pathname;
  const ui = readFileSync(root + "public/group-chat-web.js", "utf8");
  assert.match(ui, /openChatOptions/);
  assert.match(ui, /api\/wa\/chat\/options/);
  assert.match(ui, /api\/wa\/chat\/spam/);
  assert.match(ui, /data-act="pic-telegram"/);
  assert.match(ui, /ترجمة الرسائل الواردة/);
  assert.match(ui, /ترجمة رسائلي قبل الإرسال/);
  assert.match(ui, /hck-tr/);           // كتلة عرض الترجمة
  assert.match(ui, /hck-origtrans/);    // النص الأصلي مخفي خلف زر
  // [TRANSLATE v8.63.0] لا زر «الأصل»: الرسالة تصل بالترجمة فقط
  assert.doesNotMatch(ui, /data-origbtn/);
});

test("الرسالة المحذوفة تُبقي الوسائط وتضيف سطر «حُذفت» فقط", () => {
  const root = new URL("../../", import.meta.url).pathname;
  const ui = readFileSync(root + "public/group-chat-web.js", "utf8");
  assert.match(ui, /const deletedLine = revoked/);
  assert.match(ui, /mediaBlock\(m\)/);
  // لا شرط يخفي الوسائط عند الحذف
  assert.doesNotMatch(ui, /revoked \? '' : mediaBlock\(m\)/);
});

test("الحفظ يستخدم المسار الصحيح مع اللغات", () => {
  const root = new URL("../../", import.meta.url).pathname;
  const ui = readFileSync(root + "public/group-chat-web.js", "utf8");
  assert.match(ui, /outgoing: \{ enabled: optionsState\.outgoing\.enabled, langs: optionsState\.outgoing\.langs \}/);
  assert.match(ui, /incoming: \{ enabled: optionsState\.incoming\.enabled, lang: optionsState\.incoming\.lang \}/);
});

test("وسوم الإصدار محدّثة إلى 8.62.0", () => {
  const root = new URL("../../", import.meta.url).pathname;
  const html = readFileSync(root + "dist/webapp.mjs", "utf8");
  assert.match(html, /chats-web\.js\?v=8\.69\.0/);
  assert.match(html, /group-chat-web\.js\?v=8\.69\.0/);
});
