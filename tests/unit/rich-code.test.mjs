// tests/unit/rich-code.test.mjs — [v8.89.0]
// طلب المستخدم: قالب مثل صورة Meta AI — كود بايثون في مربّع، عند الضغط
// نافذة فيها زر نسخ. النص بين ``` ``` لا يعطي زر نسخ في واتساب العادي.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildRichResponse, extractCodeBlocks, hasCodeBlock, normalizeLanguage,
  sendRichCode, fallbackText,
} from "../../services/rich-code.mjs";
import { validateInteractiveConfig, describeInteractiveConfig } from "../../services/auto-reply-interactive.mjs";

test("① استخراج كتل الكود من ``` ```", () => {
  const { blocks, text } = extractCodeBlocks("مقدمة:\n```python\nprint(1)\n```\nنهاية");
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].language, "python");
  assert.equal(blocks[0].code, "print(1)");
  assert.match(text, /مقدمة/);
});

test("② لغتان في رسالة واحدة", () => {
  const { blocks } = extractCodeBlocks("```py\na=1\n```\n```js\nb=2\n```");
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks.map((b) => b.language), ["python", "javascript"]);
});

test("③ تطبيع أسماء اللغات والاختصارات", () => {
  assert.equal(normalizeLanguage("py"), "python");
  assert.equal(normalizeLanguage("JS"), "javascript");
  assert.equal(normalizeLanguage("c++"), "cpp");
  assert.equal(normalizeLanguage("c#"), "csharp");
  assert.equal(normalizeLanguage(""), "text");
});

test("④ البنية الغنية صحيحة (نفس شكل Meta AI)", () => {
  const rich = buildRichResponse("```python\nprint(1)\n```");
  assert.ok(rich, "يُبنى");
  const codeSub = rich.submessages.find((s) => s.messageType === 5);
  assert.ok(codeSub, "نوع الرسالة = 5 (CODE)");
  assert.equal(codeSub.codeMetadata.codeLanguage, "python");
  assert.equal(codeSub.codeMetadata.codeBlocks[0].codeContent, "print(1)");
  assert.equal(typeof codeSub.codeMetadata.codeBlocks[0].highlightType, "number", "تلوين");
});

test("⑤ نص بلا كود ⇒ لا رسالة غنية", () => {
  assert.equal(buildRichResponse("مرحبا فقط"), null);
  assert.equal(hasCodeBlock("مرحبا"), false);
});

test("⑥ الإرسال الغني يصل غنياً", async () => {
  let relayed = null;
  const sock = { user: { id: "1@s.whatsapp.net" }, relayMessage: async (j, m) => { relayed = m; }, sendMessage: async () => {} };
  const r = await sendRichCode(sock, "x@s.whatsapp.net", "```python\nprint(1)\n```");
  assert.equal(r.sent, true);
  assert.equal(r.rich, true);
  assert.ok(relayed?.richResponseMessage, "وصل كـ richResponseMessage");
});

test("⑦ لو رفض العميل الغني ⇒ نص عادي بدل الضياع", async () => {
  let plain = null;
  const sock = {
    user: { id: "1@s.whatsapp.net" },
    relayMessage: async () => { throw new Error("رفض"); },
    sendMessage: async (j, p) => { plain = p; },
  };
  const r = await sendRichCode(sock, "x", "```python\nprint(1)\n```");
  assert.equal(r.sent, true);
  assert.equal(r.rich, false, "لم يصل غنياً — وقع على النص");
  assert.match(r.strategy, /fallback/);
  assert.match(plain.text, /print\(1\)/, "الكود لم يضع");
});

test("⑧ زر النسخ (cta_copy) مدعوم في الردود", () => {
  const rule = {
    replyType: "button_quick",
    replyContent: JSON.stringify({
      text: "```python\nprint(1)\n```",
      entries: [{ type: "copy", label: "📋 نسخ", value: "print(1)" }],
    }),
  };
  const cfg = validateInteractiveConfig(rule.replyType, rule.replyContent);
  assert.equal(cfg.entries[0].type, "copy");
  assert.equal(cfg.entries[0].value, "print(1)");
});

test("⑨ زر الرابط (زر يفتح رابطاً تحدده)", () => {
  const rule = {
    replyType: "button_url",
    replyContent: JSON.stringify({
      text: "اضغط للفتح",
      entries: [{ type: "url", label: "🔗 افتح", value: "https://example.com" }],
    }),
  };
  const cfg = validateInteractiveConfig(rule.replyType, rule.replyContent);
  assert.equal(cfg.entries[0].type, "url");
  assert.equal(cfg.entries[0].value, "https://example.com/");
});

test("⑩ رابط غير صالح يُرفض بوضوح", () => {
  assert.throws(() => validateInteractiveConfig("button_url", JSON.stringify({
    text: "x", entries: [{ type: "url", label: "زر", value: "javascript:alert(1)" }],
  })), /الرابط غير صالح/);
});

test("⑪ نوع code مربوط في المحرك والواجهة", () => {
  const idx = fs.readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  const web = fs.readFileSync(new URL("../../dist/auto-reply-web.mjs", import.meta.url), "utf8");
  assert.match(idx, /reply\.replyType === 'code'/);
  assert.match(idx, /sendRichCode/);
  assert.match(web, /'code'/, "مقبول في قائمة الأنواع");
});

test("⑫ الخطة النصية تحفظ الكود كاملاً", () => {
  const md = "```python\n" + "x=1\n".repeat(50) + "```";
  const txt = fallbackText(md);
  assert.match(txt, /x=1/);
  assert.ok(txt.length <= 3500);
});
