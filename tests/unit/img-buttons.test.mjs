// tests/unit/img-buttons.test.mjs — [v8.89.0]
// طلب المستخدم: تحت كل صورة /img زر «المزيد» يجيب 3 صور مختلفة من نفس
// النوع، وزر إيقاف **لا يغلقه إلا صاحب الأمر نفسه**.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as IB from "../../services/img-buttons.mjs";

const OWNER = "966500000001@s.whatsapp.net";
const OTHER = "966500000002@s.whatsapp.net";
const setup = (over = {}) => IB.openSession({
  jid: "g@g.us", senderJid: OWNER, phone: "249900000001",
  query: "قطط", seenUrls: ["u1", "u2", "u3"], ...over,
});

test("① جلسة تُفتح وتحفظ الاستعلام وما أُرسل", () => {
  IB._resetImgButtonsForTest();
  const s = setup();
  assert.equal(s.query, "قطط");
  assert.equal(s.sent, 3);
  assert.equal(s.stopped, false);
  assert.equal(IB.getSession({ jid: "g@g.us", senderJid: OWNER, phone: "249900000001" })?.query, "قطط");
});

test("② صاحب الأمر يضغط «المزيد» ⇒ 3 صور", () => {
  IB._resetImgButtonsForTest();
  const s = setup();
  const p = IB.planMore(s, OWNER);
  assert.equal(p.action, "send");
  assert.equal(p.count, 3, "ثلاث صور في كل ضغطة");
});

test("③ عضو آخر يضغط «المزيد» ⇒ يُرفض", () => {
  const s = setup();
  const p = IB.planMore(s, OTHER);
  assert.equal(p.action, "not-owner");
  assert.match(p.reason, /لصاحب الأمر فقط/);
});

test("④ عضو آخر يضغط «إيقاف» ⇒ يُرفض والجلسة تبقى تعمل", () => {
  const s = setup();
  const p = IB.planStop(s, OTHER);
  assert.equal(p.action, "not-owner");
  assert.equal(s.stopped, false, "لا يستطيع غيره إيقافه");
});

test("⑤ صاحب الأمر يوقف ⇒ المزيد يتوقف", () => {
  const s = setup();
  assert.equal(IB.planStop(s, OWNER).action, "stop");
  IB.stopSession(s);
  assert.equal(IB.planMore(s, OWNER).action, "stopped");
});

test("⑥ «المزيد» يعطي صوراً مختلفة لا مكررة", () => {
  const s = setup({ seenUrls: ["a", "b", "c"] });
  const all = ["a", "b", "c", "d", "e", "f"];
  const fresh = all.filter((u) => !s.seen.has(u));
  assert.equal(fresh.length, 3);
  assert.deepEqual(fresh, ["d", "e", "f"]);
});

test("⑦ سقف الضغطات يمنع حلقة لا نهائية", () => {
  const s = setup();
  for (let i = 0; i < IB.MAX_MORE_PRESSES; i++) IB.registerMorePress(s);
  assert.equal(IB.planMore(s, OWNER).action, "exhausted");
});

test("⑧ الجلسات المنتهية تُنظَّف (لا تسريب ذاكرة)", () => {
  IB._resetImgButtonsForTest();
  for (let i = 0; i < 5; i++) IB.openSession({ jid: "j" + i, senderJid: OWNER, query: "q" });
  const removed = IB.pruneSessions(Date.now() + IB.SESSION_TTL_MS + 1000);
  assert.equal(removed, 5);
  assert.equal(IB._sessionCount(), 0);
});

test("⑨ جلسة بلا استعلام لا تُربك شيئاً", () => {
  const s = IB.openSession({ jid: "x", senderJid: OWNER, query: "" });
  assert.equal(s.query, "");
  assert.equal(IB.planMore(s, OWNER).action, "send");
});

test("⑩ لا توجد جلسة ⇒ رسالة واضحة لا انفجار", () => {
  IB._resetImgButtonsForTest();
  const p = IB.planMore(null, OWNER);
  assert.equal(p.action, "unknown");
  assert.match(p.reason, /أرسل الأمر من جديد/);
});

test("⑪ الأزرار مربوطة في /img فعلياً", () => {
  const src = fs.readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
  // [v8.90.0] تغيّر: البطاقة الواحدة تحمل الصورة والأزرار معاً
  assert.match(src, /_sendImageCards\(activeSock/, "تُرسل مع الصور");
  assert.match(src, /_handleImgButton\(activeSock, msg, jid, _bid, userId\)/, "الضغطات تُعالج");
  assert.match(src, /_bid === "img_more" \|\| _bid === "img_stop"/, "الموجّه");
  const at = src.indexOf("async function _sendImageCard(");
  const block = src.slice(at, at + 2200);
  assert.match(block, /quickReply\(/, "أزرار واتساب حقيقية");
  assert.match(block, /image: buf/, "الصورة في نفس الرسالة");
});

test("⑫ sendImageCandidates تُعيد ما أُرسل فعلاً (لتتبّع المزيد)", async () => {
  const { sendImageCandidates } = await import("../../services/image-tools.mjs");
  const sent = [];
  const sock = { sendMessage: async (j, p) => { sent.push(p); return { key: { id: "k" } }; } };
  const urls = ["u1", "u2", "u3", "u4"];
  const r = await sendImageCandidates({ sock, jid: "x", urls, count: 2, delay: 0, download: async () => Buffer.from("i") });
  assert.equal(r.sent, 2);
  assert.deepEqual(r.urls, ["u1", "u2"], "الروابط المُرسلة فعلاً");
});
