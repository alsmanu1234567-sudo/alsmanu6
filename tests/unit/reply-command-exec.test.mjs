// tests/unit/reply-command-exec.test.mjs — [v8.83.0]
// ردّ زر يحتوي أمراً ⇒ يُنفَّذ الأمر فعلياً. نص عادي ⇒ يُرسل كما هو.
import test from "node:test";
import assert from "node:assert/strict";
import { looksLikeCommand, executeReplyCommand } from "../../services/reply-command-exec.mjs";

test("① كشف أوامر رسائلي والمجموعات", () => {
  for (const c of ["/copy", "/mg", "/من", "!as 8", ".انضم_اكس", "/جلسة", "/نص", "/ترجم hello", "/اسم"]) {
    assert.equal(looksLikeCommand(c), true, `يجب أن يُعتبر أمراً: ${c}`);
  }
});

test("② نص عادي لا يُعتبر أمراً", () => {
  for (const t of ["السلام عليكم", "أهلاً بك في المجموعة", "شكراً لك", "", "  ", "سعر المنتج 50 ريال"]) {
    assert.equal(looksLikeCommand(t), false, `يجب ألا يُعتبر أمراً: "${t}"`);
  }
});

test("③ أوامر القروبات تُكتشف — تشغيل الحماية", () => {
  for (const c of ["/تشغيل الحماية", "/حماية on", "!قفل", "/فتح"]) {
    assert.equal(looksLikeCommand(c), true, `أمر مجموعة: ${c}`);
  }
});

test("④ نص طويل جداً لا يُعتبر أمراً (لا تنفيذ بالخطأ)", () => {
  const long = "/" + "ا".repeat(200);
  assert.equal(looksLikeCommand(long), false, "الأوامر قصيرة دائماً");
});

test("⑤ بلا تفعيل المفتاح: الأمر يُرسل كنص ولا يُنفَّذ", async () => {
  let dispatched = false;
  const sent = [];
  const res = await executeReplyCommand({
    sock: { sendMessage: async (j, m) => sent.push(m.text) },
    jid: "g@g.us", msg: { key: {} }, text: "/mg",
    dispatch: async () => { dispatched = true; },
    rule: { runAsCommand: false },
  });
  assert.equal(res.executed, false, "بلا مفتاح لا تنفيذ");
  assert.equal(res.reason, "disabled-by-rule");
  assert.equal(dispatched, false);
});

test("⑤·ب النص العادي يُرسل كما هو ولا يُنفَّذ", async () => {
  const sent = [];
  let dispatched = false;
  const res = await executeReplyCommand({
    sock: { sendMessage: async (j, m) => sent.push(m) },
    jid: "g@g.us", msg: { key: { id: "X", remoteJid: "g@g.us" } },
    text: "أهلاً بك",
    dispatch: async () => { dispatched = true; },
  });
  assert.equal(res.executed, false);
  assert.equal(res.reason, "not-a-command");
  assert.equal(dispatched, false, "لا تنفيذ لنص عادي");
});

test("⑥ الأمر يُنفَّذ عبر الموزّع الرسمي", async () => {
  let received = null;
  const res = await executeReplyCommand({
    sock: { sendMessage: async () => { } },
    jid: "g@g.us",
    msg: { key: { id: "ORIG", remoteJid: "g@g.us", fromMe: false }, message: {} },
    text: "/copy",
    rule: { runAsCommand: true },
    dispatch: async (synth) => { received = synth; },
  });
  assert.equal(res.ok, true);
  assert.equal(res.executed, true);
  assert.ok(received, "الموزّع استُدعي");
  assert.equal(received.message.conversation, "/copy", "الأمر وصل كنص");
  assert.equal(received.key.fromMe, true, "يُنفَّذ بهوية المالك");
});

test("⑦ الحقول الأصلية تُعاد بعد التنفيذ (لا أثر دائم)", async () => {
  const original = { id: "ORIG", remoteJid: "g@g.us", fromMe: false };
  const msg = { key: original, message: {} };
  await executeReplyCommand({
    sock: { sendMessage: async () => { } },
    jid: "g@g.us", msg, text: "/mg", rule: { runAsCommand: true },
    dispatch: async () => { },
  });
  assert.equal(original.fromMe, false, "fromMe عاد لأصله");
  assert.equal(original.id, "ORIG", "id عاد لأصله");
});

test("⑧ فشل الموزّع لا يكسر البوت", async () => {
  const res = await executeReplyCommand({
    sock: { sendMessage: async () => { } },
    jid: "g@g.us", msg: { key: {} }, text: "/copy", rule: { runAsCommand: true },
    dispatch: async () => { throw new Error("انفجار"); },
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "dispatch-failed");
});

test("⑨ بلا موزّع ⇒ لا تنفيذ (فشل آمن)", async () => {
  const res = await executeReplyCommand({
    sock: { sendMessage: async () => { } }, jid: "g@g.us", msg: { key: {} }, text: "/copy", rule: { runAsCommand: true }, dispatch: null,
  });
  assert.equal(res.executed, false);
  assert.equal(res.reason, "no-dispatcher");
});
