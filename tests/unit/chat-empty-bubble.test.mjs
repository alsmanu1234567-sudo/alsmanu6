// tests/unit/chat-empty-bubble.test.mjs — [v8.88.0]
// 🐞 المستخدم: «في الشات الخاص لما أبعت أي رسالة، بتجي رسالة فارغة بس».
// السبب: مسار الإرسال يمرّ على الترجمة، وأي مخرَج ترجمة فارغ/مسافات كان
// يُرسَل كما هو ⇒ المستلم يرى فقاعة فارغة. صار محصّناً بثلاثة حرّاس.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";

const dm = fs.readFileSync(new URL("../../dist/lib/dm-send.mjs", import.meta.url), "utf8");

test("① localizeOutgoing لا تُعيد نصاً فارغاً أبداً", () => {
  const at = dm.indexOf("export async function localizeOutgoing");
  const block = dm.slice(at, at + 1800);
  assert.match(block, /String\(_merged \|\| ""\)\.trim\(\) \? _merged : body/, "الحارس موجود");
});

test("② الإرسال الفردي يرفض الفقاعة الفارغة", () => {
  const at = dm.indexOf("export async function sendDirectText");
  const block = dm.slice(at, at + 1200);
  assert.match(block, /_finalText/, "نص نهائي محقَّق");
  assert.match(block, /النص فارغ/, "رفض صريح بدل إرسال فارغ");
});

test("③ السبام محصّن أيضاً", () => {
  const at = dm.indexOf("export async function sendSpam");
  const block = dm.slice(at, at + 1400);
  assert.match(block, /localized\.text = body|FIX-EMPTY/, "حارس في السبام");
});

test("④ إرسال فعلي: الترجمة تفشل ⇒ يصل النص الأصلي لا فقاعة فارغة", async () => {
  process.env.BOT_DATA_DIR = fs.mkdtempSync(os.tmpdir() + "/dm-t-");
  const { sendDirectText } = await import("../../dist/lib/dm-send.mjs");
  const { patchOptions } = await import("../../dist/lib/chat-options.mjs");
  const jid = "966500000000@s.whatsapp.net";
  const uid = "t-" + Date.now();
  patchOptions(uid, jid, { outgoing: { enabled: true, langs: ["en", "fr"] } });
  const sent = [];
  const sock = { sendMessage: async (j, p) => { sent.push(p); return { key: { id: "k1", remoteJid: j, fromMe: true } }; } };
  await sendDirectText({ uid, jid, text: "السلام عليكم", sock });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.trim(), "النص المُرسل غير فارغ");
  assert.equal(sent[0].text, "السلام عليكم", "الأصل يصل عند فشل الترجمة");
});

test("⑤ نص فارغ مرفوض ولا يُرسل", async () => {
  const { sendDirectText } = await import("../../dist/lib/dm-send.mjs");
  const sent = [];
  const sock = { sendMessage: async (j, p) => { sent.push(p); return { key: { id: "k", remoteJid: j } }; } };
  await assert.rejects(
    () => sendDirectText({ uid: "t2", jid: "966500000000@s.whatsapp.net", text: "   ", sock }),
    /اكتب رسالة/
  );
  assert.equal(sent.length, 0, "لا فقاعة فارغة تصل");
});

test("⑥ السجل يعرض النص الأصلي للرسائل الواردة", async () => {
  process.env.BOT_DATA_DIR = fs.mkdtempSync(os.tmpdir() + "/cl-t-");
  const CL = await import("../../dist/lib/chat-log.mjs");
  const uid = "cl-" + Date.now(), jid = "966500000000@s.whatsapp.net";
  for (const [label, message] of Object.entries({
    نص: { conversation: "السلام عليكم" },
    مؤقتة: { ephemeralMessage: { message: { conversation: "تختفي" } } },
    عرضلمرة: { viewOnceMessageV2: { message: { imageMessage: { caption: "سري" } } } },
    جهازتان: { deviceSentMessage: { message: { conversation: "من جهازي" } } },
  })) {
    const id = "m" + Math.random().toString(36).slice(2, 9);
    CL.recordMessage(uid, jid, {
      key: { id, remoteJid: jid, fromMe: false }, message,
      messageTimestamp: Math.floor(Date.now() / 1000),
    }, {});
    const e = CL.listMessages(uid, jid, 50).find((x) => x.id === id);
    assert.ok(e, `${label}: لم تُسجَّل`);
    assert.ok(String(e.text || "").trim(), `${label}: نص فارغ في الشات`);
  }
});
