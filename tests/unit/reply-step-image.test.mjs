// tests/unit/reply-step-image.test.mjs — [v8.83.0]
// صورة مستقلة لكل خطوة في الردود متعددة الخطوات.
import test from "node:test";
import assert from "node:assert/strict";
import { validateInteractiveConfig, makeInteractiveMessage } from "../../services/auto-reply-interactive.mjs";

const CFG = {
  text: "اختر الخدمة",
  entries: [{ label: "الدعم", value: "دعم", type: "quick", next: "s1" }],
  steps: {
    s1: {
      title: "الدعم",
      text: "اختر النوع",
      imageRef: "https://x.test/support.png",
      entries: [{ label: "فني", value: "فني", type: "quick", next: "s2" }],
    },
    s2: {
      title: "الفني",
      text: "هذه صورتك",
      imageRef: "local:/home/u/media/step2.jpg",
      entries: [{ label: "تم", value: "تم", type: "quick" }],
    },
  },
};

test("① كل خطوة تحفظ imageRef خاصاً بها", () => {
  const c = validateInteractiveConfig("button_quick", CFG);
  assert.equal(c.steps.s1.imageRef, "https://x.test/support.png");
  assert.equal(c.steps.s2.imageRef, "local:/home/u/media/step2.jpg");
});

test("② الصور لا تتسرّب بين الخطوات", () => {
  const c = validateInteractiveConfig("button_quick", CFG);
  assert.notEqual(c.steps.s1.imageRef, c.steps.s2.imageRef);
});

test("③ الخطوة بلا صورة تبقى بلا صورة (لا تأخذ صورة غيرها)", () => {
  const c = validateInteractiveConfig("button_quick", { ...CFG, steps: { ...CFG.steps, s3: { text: "بلا صورة", entries: [{ label: "حسناً", value: "ok", type: "quick" }] } } });
  assert.equal(c.steps.s3.imageRef, undefined);
});

test("④ makeInteractiveMessage يُرجع صورة الخطوة المطلوبة", () => {
  const m = makeInteractiveMessage({ id: "r1", replyType: "button_quick", replyContent: JSON.stringify(CFG) }, { stepKey: "s2" });
  assert.equal(m.imageRef, "local:/home/u/media/step2.jpg");
  assert.equal(m.text, "هذه صورتك");
});

test("⑤ صورة الخطوة الأولى لا تظهر في الخطوة الثانية", () => {
  const m1 = makeInteractiveMessage({ id: "r1", replyType: "button_quick", replyContent: JSON.stringify(CFG) }, { stepKey: "s1" });
  const m2 = makeInteractiveMessage({ id: "r1", replyType: "button_quick", replyContent: JSON.stringify(CFG) }, { stepKey: "s2" });
  assert.equal(m1.imageRef, "https://x.test/support.png");
  assert.equal(m2.imageRef, "local:/home/u/media/step2.jpg");
});

test("⑥ الرسالة الرئيسية بلا صورة تُبقي imageRef غير معرّف", () => {
  const m = makeInteractiveMessage({ id: "r1", replyType: "button_quick", replyContent: JSON.stringify(CFG) });
  assert.equal(m.imageRef, undefined);
});

test("⑦ الرسالة الرئيسية ترث صورة القاعدة إن وُجدت", () => {
  const m = makeInteractiveMessage(
    { id: "r1", replyType: "button_quick", replyContent: JSON.stringify(CFG), imageRef: "local:/a.jpg" });
  assert.equal(m.imageRef, "local:/a.jpg");
});

test("⑧ التنسيق القديم (بلا صور) يعمل كما كان", () => {
  const old = { text: "قديم", entries: [{ label: "زر", value: "قيمة", type: "quick" }] };
  const c = validateInteractiveConfig("button_quick", old);
  assert.equal(c.imageRef, undefined);
  assert.equal(c.entries.length, 1);
  const m = makeInteractiveMessage({ id: "r9", replyType: "button_quick", replyContent: JSON.stringify(old) });
  assert.equal(m.imageRef, undefined);
  assert.equal(m.text, "قديم");
});

test("⑨ الحد الأقصى للصورة يُحترم", () => {
  const longRef = "x".repeat(600);
  const c = validateInteractiveConfig("button_quick", {
    text: "ن", entries: [{ label: "ب", value: "ق", type: "quick" }],
    steps: { s1: { text: "خ", imageRef: longRef, entries: [{ label: "ب", value: "ق", type: "quick" }] } },
  });
  assert.equal(c.steps.s1.imageRef.length, 512, "يُقتطع إلى 512 حرفاً");
});
