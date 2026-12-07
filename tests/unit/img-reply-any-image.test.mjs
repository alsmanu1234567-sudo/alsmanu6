// tests/unit/img-reply-any-image.test.mjs — [v8.91.0]
// طلب المستخدم: «لو رديت على أي صورة بـ/img — صورتي أو صورة أي شخص —
// البوت يجيب صور مشابهة لها».
// كانت ثلاث حالات تفشل: العرض لمرة واحدة · الملف بصورة · **صور البوت نفسه**.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { extractQuotedImage, findImageNode, downloadAnyImage } from "../../services/image-tools.mjs";

const THUMB = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(2000)]);
const q = (inner) => ({ message: { extendedTextMessage: { text: "/img", contextInfo: { stanzaId: "S", quotedMessage: inner } } } });
const self = (inner) => ({ key: { remoteJid: "g@g.us" }, message: inner });

test("① رد على صورة عادية", () => {
  const r = extractQuotedImage(q({ imageMessage: { url: "x" } }));
  assert.ok(r);
  assert.equal(r.source, "quoted");
});

test("② رد على صورة داخل رسالة مؤقتة", () => {
  assert.ok(extractQuotedImage(q({ ephemeralMessage: { message: { imageMessage: { url: "x" } } } })));
});

test("③ رد على عرض لمرة واحدة (كان يفشل)", () => {
  for (const wrap of ["viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension"]) {
    const r = extractQuotedImage(q({ [wrap]: { message: { imageMessage: { url: "x" } } } }));
    assert.ok(r, wrap);
  }
});

test("④ رد على صورة داخل ملف (كان يفشل)", () => {
  const r = extractQuotedImage(q({ documentWithCaptionMessage: { message: { imageMessage: { url: "x" } } } }));
  assert.ok(r);
});

test("⑤ رد على صورة أرسلها البوت نفسه (بطاقة /img) — كان يفشل", () => {
  const card = { viewOnceMessage: { message: { interactiveMessage: { header: { imageMessage: { url: "bot" } } } } } };
  const r = extractQuotedImage(q(card));
  assert.ok(r, "بطاقة البوت تُقرأ");
  assert.ok(r.message.imageMessage);
});

test("⑥ صورة بالتعليق /img مباشرة (بلا ردّ)", () => {
  const r = extractQuotedImage(self({ imageMessage: { caption: "/img", url: "w" } }));
  assert.ok(r);
  assert.equal(r.source, "self");
});

test("⑦ عرض لمرة واحدة بتعليق /img (كان يفشل)", () => {
  const r = extractQuotedImage(self({ viewOnceMessageV2: { message: { imageMessage: { caption: "/img" } } } }));
  assert.ok(r);
});

test("⑧ صورة البوت بالتعليق مباشرة", () => {
  const r = extractQuotedImage(self({ interactiveMessage: { header: { imageMessage: { url: "b" } } } }));
  assert.ok(r);
});

test("⑨ لا صورة ⇒ null بهدوء (لا انفجار)", () => {
  assert.equal(extractQuotedImage(self({ conversation: "/img" })), null);
  assert.equal(extractQuotedImage({}), null);
  assert.equal(extractQuotedImage(null), null);
  assert.equal(extractQuotedImage(self({ extendedTextMessage: { text: "/img" } })), null);
});

test("⑩ التنزيل يعمل على كل شكل", async () => {
  const viaQuote = extractQuotedImage(q({ imageMessage: { jpegThumbnail: THUMB } }));
  const viaSelf = extractQuotedImage(self({ imageMessage: { jpegThumbnail: THUMB } }));
  const viaBot = extractQuotedImage(q({ viewOnceMessage: { message: { interactiveMessage: { header: { imageMessage: { jpegThumbnail: THUMB } } } } } }));
  for (const [label, ex] of [["مقتبسة", viaQuote], ["مباشرة", viaSelf], ["بطاقة البوت", viaBot]]) {
    const b = await downloadAnyImage(null, ex);
    assert.ok(b && b.length > 500, label + ": تعذّر التنزيل");
  }
});

test("⑪ المصغّرة تُستخدم حين لا يوجد مصدر كامل", async () => {
  const ex = extractQuotedImage(self({ imageMessage: { jpegThumbnail: THUMB } }));
  const b = await downloadAnyImage(null, ex);
  assert.ok(b && b.length >= 2000);
});

test("⑫ لا مصدر ولا مصغّرة ⇒ null لا انفجار", async () => {
  const ex = extractQuotedImage(self({ imageMessage: {} }));
  assert.equal(await downloadAnyImage(null, ex), null);
});

test("⑬ المسار مربوط في /img مع رسائل فشل واضحة", () => {
  const src = fs.readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  const at = src.indexOf("myS.imgEnabled");
  const block = src.slice(at, at + 3000);
  assert.match(block, /extractQuotedImage\(msg\)/, "يقرأ الصورة المرفقة");
  assert.match(block, /downloadAnyImage/, "تنزيل موحّد");
  assert.match(block, /searchSimilarImages/, "بحث بالصورة");
  assert.match(block, /تعذّر تنزيل الصورة لتحليلها/, "رسالة فشل واضحة");
  assert.match(block, /لم تُرجع خدمة البحث بالصورة أي نتيجة/, "رسالة لا نتائج");
});

test("⑭ findImageNode يجد الصورة في أي عمق", () => {
  const deep = { ephemeralMessage: { message: { viewOnceMessageV2: { message: { documentWithCaptionMessage: { message: { imageMessage: { url: "deep" } } } } } } } };
  const node = findImageNode(deep);
  assert.ok(node);
  assert.equal(node.url, "deep");
});
