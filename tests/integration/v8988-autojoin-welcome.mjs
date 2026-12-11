// tests/integration/v8988-autojoin-welcome.mjs
// [v8.98.8] عطلان أبلغ عنهما المستخدم:
//   ① «في قسم الانضمام التلقائي لما أحفظ الحد يرجع للصفر»
//   ② ميزة جديدة: «رسالة ترحيب أكتبها أنا تروح 50 مرة بسرعة فائقة بعد الانضمام»
//
// ① السبب الجذري: الواجهة ترسل `minMembers` والمحرّك يدعمه تماماً،
//    لكن مسار الحفظ في webapp.mjs **لم يكن يقرأه** ⇒ يُسقط بصمت ⇒ يعود 0.
// ② المحرّك: sendWelcomeBurst / maybeSendWelcome مع شروط أمان صريحة.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";

const TMP = "/tmp/aj-v8988";
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
process.env.BOT_DATA_DIR = TMP;

const AJ = await import("../../services/wa-auto-join.mjs");
const RT = await import("../../services/wa-auto-join-runtime.mjs");

function fresh() { AJ._resetAutoJoinForTest(); }

// ═══ ① العطل: minMembers ═══════════════════════════════════════════════════
test("العطل ①: minMembers يُحفظ ولا يعود للصفر", () => {
  fresh();
  const UID = "u-min";
  AJ.saveAutoJoinSettings(UID, { enabled: true, minMembers: 50, dailyLimit: 10 });
  const s = AJ.getAutoJoinSettings(UID);
  assert.equal(s.minMembers, 50, "كان يرجع 0 لأن مسار الحفظ لا يقرأ الحقل");
});

test("العطل ①: minMembers يبقى عند حفظ حقول أخرى (لا يُمسح)", () => {
  fresh();
  const UID = "u-min2";
  AJ.saveAutoJoinSettings(UID, { minMembers: 120 });
  AJ.saveAutoJoinSettings(UID, { dailyLimit: 30 });
  assert.equal(AJ.getAutoJoinSettings(UID).minMembers, 120, "الحفظ الجزئي لا يجوز أن يمسح حقولاً أخرى");
});

test("العطل ①: minMembers يؤثر على قرار الانضمام فعلاً", () => {
  fresh();
  const UID = "u-min3";
  AJ.saveAutoJoinSettings(UID, { enabled: true, dailyLimit: 10, minMembers: 100 });
  const settings = AJ.getAutoJoinSettings(UID);
  const skip = AJ.joinSkipReason(settings, { members: 40, id: "1@g.us" });
  assert.ok(skip, "مجموعة بـ40 عضو مع حد أدنى 100 يجب أن تُتخطى");
  assert.equal(skip.reason, "member-minimum");
  const ok = AJ.joinSkipReason(settings, { members: 200, id: "2@g.us" });
  assert.ok(!ok || ok.reason !== "member-minimum", "200 عضو تجتاز الحد الأدنى");
});

test("العطل ①: مسار webapp يقرأ minMembers صراحةً (فحص الكود)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");
  assert.ok(/if\s*\(\s*body\.minMembers\s*!==\s*undefined\s*\)/.test(src),
    "يجب أن يقرأ المسار body.minMembers — هذا كان العطل");
});

// ═══ ② ميزة الترحيب ×50 ════════════════════════════════════════════════════
function countingSock({ fail = false, failAfter = Infinity } = {}) {
  const state = { sent: 0, texts: [], jids: [] };
  state.sock = {
    sendMessage: async (jid, msg) => {
      if (fail || state.sent >= failAfter) throw new Error("not-a-member");
      state.sent += 1;
      state.texts.push(msg?.text);
      state.jids.push(jid);
      return {};
    },
  };
  return state;
}

test("الترحيب: يرسل 50 رسالة فعلاً بأقصى سرعة", async () => {
  const c = countingSock();
  const r = await AJ.sendWelcomeBurst({
    sock: c.sock, groupId: "120363111@g.us", text: "أهلاً بكم 🌹", count: 50,
  });
  assert.equal(r.ok, true);
  assert.equal(r.sent, 50, `يجب إرسال 50 — أُرسل ${r.sent}`);
  assert.equal(c.sent, 50, "نداءات sendMessage الفعلية");
  assert.ok(c.texts.every((t) => t === "أهلاً بكم 🌹"), "النص نفسه في كل مرة");
  assert.ok(c.jids.every((j) => j === "120363111@g.us"), "نفس المجموعة");
});

test("الترحيب: نص فارغ ⇒ رفض فوري بلا أي محاولة", async () => {
  const c = countingSock();
  const r = await AJ.sendWelcomeBurst({ sock: c.sock, groupId: "1@g.us", text: "   ", count: 50 });
  assert.equal(r.sent, 0);
  assert.equal(c.sent, 0, "لا يجوز إطلاق 50 محاولة بنص فارغ");
  assert.match(r.error, /فارغ/);
});

test("الترحيب: معرّف ليس @g.us ⇒ رفض صريح", async () => {
  const c = countingSock();
  const r = await AJ.sendWelcomeBurst({ sock: c.sock, groupId: "120363@newsletter", text: "x", count: 10 });
  assert.equal(r.sent, 0);
  assert.match(r.error, /@g\.us/);
});

test("الترحيب: لا سوكت ⇒ رفض صريح (لا صمت)", async () => {
  const r = await AJ.sendWelcomeBurst({ sock: null, groupId: "1@g.us", text: "x", count: 10 });
  assert.equal(r.sent, 0);
  assert.match(r.error, /اتصال|سوكت/);
});

test("الترحيب: فشل متتالٍ ⇒ إيقاف ذكي بعد 3 لا 50", async () => {
  const c = countingSock({ fail: true });
  const r = await AJ.sendWelcomeBurst({ sock: c.sock, groupId: "1@g.us", text: "x", count: 50 });
  assert.equal(r.stoppedEarly, true, "يجب الإيقاف المبكر");
  assert.equal(c.sent, 0, "كلها فشلت");
  assert.ok(r.failed <= 3, `لا يزيد الفشل عن 3 محاولات — كان ${r.failed}`);
});

test("الترحيب: سقف 200 رسالة مهما طُلب", async () => {
  const c = countingSock();
  const r = await AJ.sendWelcomeBurst({ sock: c.sock, groupId: "1@g.us", text: "x", count: 9999 });
  assert.equal(r.sent, 200, "السقف 200");
});

test("الترحيب: نص > 4000 حرف ⇒ رفض", async () => {
  const c = countingSock();
  const r = await AJ.sendWelcomeBurst({ sock: c.sock, groupId: "1@g.us", text: "x".repeat(4001), count: 5 });
  assert.equal(r.sent, 0);
  assert.match(r.error, /طويل/);
});

test("الترحيب: maybeSendWelcome يحترم التعطيل", async () => {
  fresh();
  const c = countingSock();
  AJ.saveAutoJoinSettings("u-off", { welcomeEnabled: false, welcomeText: "مرحبا" });
  const r = await AJ.maybeSendWelcome({ uid: "u-off", sock: c.sock, groupId: "1@g.us" });
  assert.equal(r.skipped, true);
  assert.equal(c.sent, 0, "لا إرسال عند التعطيل");
});

test("الترحيب: maybeSendWelcome يستخدم الإعدادات ويُسجّل", async () => {
  fresh();
  const c = countingSock();
  AJ.saveAutoJoinSettings("u-on", { welcomeEnabled: true, welcomeText: "أهلاً", welcomeCount: 5 });
  const r = await AJ.maybeSendWelcome({ uid: "u-on", sock: c.sock, groupId: "9@g.us", groupName: "ت" });
  assert.equal(r.sent, 5);
  const s = AJ.getAutoJoinSettings("u-on");
  assert.equal(s.welcomeLog.length, 1, "يُسجّل للمعاينة");
  assert.equal(s.welcomeLog[0].sent, 5);
});

// ═══ ② الربط بالانضمام الفعلي ══════════════════════════════════════════════
test("التكامل: انضمام ناجح ⇒ 50 ترحيب للمجموعة نفسها", async () => {
  fresh();
  const UID = "u-int";
  AJ.saveAutoJoinSettings(UID, {
    enabled: true, dailyLimit: 50,
    welcomeEnabled: true, welcomeText: "أهلاً بكم 🌹", welcomeCount: 50, welcomeDelayMs: 0,
  });
  const sent = [];
  const sock = {
    groupGetInviteInfo: async () => ({ id: "120363777@g.us", subject: "مجموعة الترحيب", size: 200 }),
    groupMetadata: async () => ({ id: "120363777@g.us", participants: Array(200).fill({}) }),
    groupAcceptInvite: async () => "120363777@g.us",
    sendMessage: async (jid, m) => { sent.push({ jid, text: m.text }); return {}; },
  };
  const out = await RT.processNow({ uid: UID, text: "https://chat.whatsapp.com/TESTCODE1234", sock });
  assert.equal(out.accepted.length, 1, "انضم");
  assert.equal(sent.length, 50, `50 رسالة ترحيب — أُرسل ${sent.length}`);
  assert.ok(sent.every((x) => x.jid === "120363777@g.us"), "للمجموعة التي انضم إليها");
  assert.equal(out.welcomes?.[0]?.sent, 50);
});

test("التكامل: طلب معلّق (pending) ⇒ صفر ترحيب + سبب صريح", async () => {
  fresh();
  const UID = "u-pend";
  AJ.saveAutoJoinSettings(UID, {
    enabled: true, dailyLimit: 50, requireJoinRequest: true,
    welcomeEnabled: true, welcomeText: "أهلاً", welcomeCount: 50,
  });
  const sent = [];
  const sock = {
    groupGetInviteInfo: async () => ({ id: "120363888@g.us", subject: "مغلقة", size: 300, joinApproval: true }),
    groupMetadata: async () => { throw new Error("not-authorized"); },
    groupRequestJoin: async () => ({ jid: "120363888@g.us" }),
    sendMessage: async (jid, m) => { sent.push(m); return {}; },
  };
  const out = await RT.processNow({ uid: UID, text: "https://chat.whatsapp.com/PENDING99999", sock });
  assert.equal(sent.length, 0, "لا إرسال قبل الموافقة — واتساب يرفضه أصلاً");
  const w = out.welcomes?.[0];
  assert.equal(w?.skipped, true);
  assert.equal(w?.pending, true);
  assert.match(String(w?.reason || ""), /بانتظار موافقة/);
});

test("التكامل: الترحيب معطّل ⇒ لا إرسال بعد انضمام ناجح", async () => {
  fresh();
  const UID = "u-nwc";
  AJ.saveAutoJoinSettings(UID, {
    enabled: true, dailyLimit: 50, welcomeEnabled: false, welcomeText: "x",
  });
  const sent = [];
  const sock = {
    groupGetInviteInfo: async () => ({ id: "120363999@g.us", subject: "عادية", size: 100 }),
    groupMetadata: async () => ({ id: "120363999@g.us", participants: Array(100).fill({}) }),
    groupAcceptInvite: async () => "120363999@g.us",
    sendMessage: async (jid, m) => { sent.push(m); return {}; },
  };
  await RT.processNow({ uid: UID, text: "https://chat.whatsapp.com/OFF000000000", sock });
  assert.equal(sent.length, 0, "لا إرسال عند التعطيل");
});

test("sendWelcomeNow: إرسال مباشر لعدد مخصص", async () => {
  fresh();
  const sent = [];
  const sock = { sendMessage: async (j, m) => { sent.push(m); return {}; } };
  AJ.saveAutoJoinSettings("u-now", { welcomeText: "مباشر", welcomeCount: 50 });
  const r = await RT.sendWelcomeNow({ uid: "u-now", groupId: "5@g.us", sock, count: 10 });
  assert.equal(r.sent, 10, "يحترم العدد الممرر");
  assert.equal(sent.length, 10);
});
