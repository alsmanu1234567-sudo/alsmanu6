// tests/unit/img-buttons-in-image.test.mjs — [v8.90.0]
// تصحيح المستخدم: «الأزرار لازم تكون داخل الصورة نفسها مش رسالة مستقلة».
// وطلب زر ثالث: «صورة شبيهة» يبحث Google Lens عن تلك الصورة ويجيب 3 نتائج.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as IB from "../../services/img-buttons.mjs";
import { quickReply, sendInteractive } from "../../services/interactive.js";

const OWNER = "966500000001@s.whatsapp.net";
const OTHER = "966500000002@s.whatsapp.net";
const mk = () => IB.openSession({ jid: "g@g.us", senderJid: OWNER, phone: "2499", query: "قطط" });

test("① الصورة والأزرار في رسالة واحدة (لا رسالة منفصلة)", async () => {
  const cap = {};
  const sock = {
    user: { id: "1@s.whatsapp.net" },
    relayMessage: async (j, m) => { cap.m = m; },
    waUploadToServer: async () => ({ mediaUrl: "https://mmg/x" }),
  };
  await sendInteractive(sock, "120363@g.us", {
    headerTitle: "نتيجة",
    text: "صورة مع أزرارها",
    image: Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]),
    buttons: [quickReply("🔍 صورة شبيهة", "img_similar__a"), quickReply("✋ إيقاف", "img_stop")],
  });
  const msg = cap.m?.viewOnceMessage?.message?.interactiveMessage;
  assert.ok(msg, "رسالة تفاعلية");
  assert.equal(msg.header.hasMediaAttachment, true, "الصورة في رأس نفس الرسالة");
  assert.ok(msg.header.imageMessage, "imageMessage داخل الرأس");
  assert.equal(msg.nativeFlowMessage.buttons.length, 2, "الأزرار في نفس الرسالة");
});

test("② ثلاث صور ⇒ ثلاث رسائل مستقلة كل واحدة بأزرارها", () => {
  const s = mk();
  const cards = ["https://x/1.jpg", "https://x/2.jpg", "https://x/3.jpg"].map((u) => {
    const id = IB.registerImage(s, u);
    return { url: u, similar: IB.IMG_BTN.similar + "__" + id, more: IB.IMG_BTN.more, stop: IB.IMG_BTN.stop };
  });
  assert.equal(cards.length, 3);
  for (const c of cards) {
    assert.ok(c.similar.includes("__"), "كل صورة لها زر شبيه خاص بها");
  }
  assert.notEqual(cards[0].similar, cards[1].similar, "معرّفات مختلفة");
});

test("③ زر «صورة شبيهة» يعرف صورة كل بطاقة", () => {
  const s = mk();
  const id1 = IB.registerImage(s, "https://x/a.jpg");
  const id2 = IB.registerImage(s, "https://x/b.jpg");
  assert.equal(IB.imageUrlOf(s, "img_similar__" + id1), "https://x/a.jpg");
  assert.equal(IB.imageUrlOf(s, "img_similar__" + id2), "https://x/b.jpg");
});

test("④ «صورة شبيهة» يعطي 3 نتائج", () => {
  const s = mk();
  const p = IB.planSimilar(s, OWNER, "https://x/a.jpg");
  assert.equal(p.action, "send");
  assert.equal(p.count, 3);
  assert.equal(IB.SIMILAR_COUNT, 3);
});

test("⑤ غير صاحب الأمر لا يستخدم الأزرار", () => {
  const s = mk();
  assert.equal(IB.planSimilar(s, OTHER, "https://x/a.jpg").action, "not-owner");
  assert.equal(IB.planMore(s, OTHER).action, "not-owner");
  assert.equal(IB.planStop(s, OTHER).action, "not-owner");
});

test("⑥ الإيقاف لا يغلقه إلا صاحب الأمر", () => {
  const s = mk();
  IB.planStop(s, OTHER);
  assert.equal(s.stopped, false, "غيره لا يوقفه");
  IB.stopSession(s);
  assert.equal(s.stopped, true);
  assert.equal(IB.planSimilar(s, OWNER, "https://x/a.jpg").action, "stopped");
});

test("⑦ لا صورة ⇒ رسالة واضحة", () => {
  const s = mk();
  const p = IB.planSimilar(s, OWNER, "");
  assert.equal(p.action, "no-image");
});

test("⑧ الأزرار الثلاثة مربوطة في الكود", () => {
  const src = fs.readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  const at = src.indexOf("async function _sendImageCard(");
  const block = src.slice(at, at + 2200);
  assert.match(block, /image: buf/, "الصورة داخل الرسالة");
  assert.match(block, /IMG_BTN\.similar/, "زر صورة شبيهة");
  assert.match(block, /IMG_BTN\.more/, "زر المزيد");
  assert.match(block, /IMG_BTN\.stop/, "زر إيقاف");
  assert.match(block, /sendInteractive/, "رسالة تفاعلية واحدة");
  assert.doesNotMatch(block, /sendMessage\(jid, \{ image: buf \}\)/, "لا صورة منفصلة بلا أزرار");
});

test("⑨ مسار /img يستخدم البطاقات لا الإرسال القديم", () => {
  const src = fs.readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  const at = src.indexOf("myS.imgEnabled");
  const block = src.slice(at, at + 3500);
  assert.match(block, /_sendImageCards\(activeSock/, "البطاقات");
  assert.doesNotMatch(block, /sendAndSendTextImages|searchAndSendTextImages/, "لم يبقَ المسار القديم");
});

test("⑩ البحث المشابه يستخدم Google Lens", () => {
  const tools = fs.readFileSync(new URL("../../services/image-tools.mjs", import.meta.url), "utf8");
  assert.match(tools, /lens\.google\.com/, "Lens");
  const src = fs.readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  const at = src.indexOf("_handleImgButton");
  const block = src.slice(at, at + 1600);
  assert.match(block, /searchSimilarImages/, "يُستدعى للصورة المضغوطة");
  assert.match(block, /safeImageDownload/, "ينزّل الصورة أولاً");
});

test("⑪ الصور المشابهة تُرسل كبطاقات بأزرار لا كصور عارية", () => {
  const src = fs.readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  const at = src.indexOf('buttonId.startsWith(IB.IMG_BTN.similar)');
  const block = src.slice(at, at + 1200);
  assert.match(block, /_sendImageCards/, "كل نتيجة ببطاقة");
});
