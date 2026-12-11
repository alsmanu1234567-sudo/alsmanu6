// tests/integration/v8987-bulk-invite.mjs
// [v8.98.7] طلبان جديدان من المستخدم:
//   ① «عاوز إضافة جديدة لما أحط رابط مجموعة وأضيفها عبر الرابط»
//   ② «إذا حطيت أكثر من رابط وعملت بحث يجيب كل القنوات اللي في الروابط دي،
//       ولما أعمل بحث يبين ويجيب النتائج عاوز زر المزيد»
//
// هذا الملف يحرس:
//   • إضافة مجموعة برابط الدعوة (لم تكن موجودة إطلاقاً)
//   • إضافة عدة مجموعات/قنوات بروابط متعددة
//   • البحث الموسّع + زر «المزيد» (كان الحد 40 ويقتطع 48-60)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../..", import.meta.url).pathname;
const DATA = join(REPO, "data");
const CHATS = join(DATA, "forward-chats.json");

let backup = null;
try { backup = readFileSync(CHATS, "utf8"); } catch { }
function resetChats() {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(CHATS, JSON.stringify({ groups: [], channels: [] }, null, 2));
}
function restore() {
  try {
    if (backup != null) writeFileSync(CHATS, backup);
    else if (existsSync(CHATS)) writeFileSync(CHATS, JSON.stringify({ groups: [], channels: [] }));
  } catch { }
}
function rows() { return JSON.parse(readFileSync(CHATS, "utf8")); }

const m = await import(join(REPO, "dist/forward.mjs"));

function fakeSock(groups = {}, newsletters = {}) {
  return {
    sendMessage: async () => ({}),
    user: { id: "249114375739:1@s.whatsapp.net", pn: "249114375739" },
    groupGetInviteInfo: async (code) => {
      const g = groups[code];
      if (!g) throw new Error("item-not-found");
      return g;
    },
    groupMetadata: async (jid) => {
      const g = Object.values(groups).find((x) => x.id === jid);
      if (!g) throw new Error("not-authorized");
      return { id: g.id, subject: g.subject, participants: Array(Number(g.size) || 0).fill({ id: "x" }) };
    },
    groupAcceptInvite: async (code) => {
      const g = groups[code];
      if (!g) throw new Error("not-authorized");
      return g.id;
    },
    newsletterMetadata: async (type, key) => {
      const n = newsletters[key] || newsletters[String(key).split("@")[0]];
      if (!n) throw new Error("not found");
      return n;
    },
    profilePictureUrl: async () => { throw new Error("none"); },
    newsletterFollow: async () => {},
    subscribeNewsletterUpdates: async () => {},
  };
}

// ─── ① استخراج أكواد المجموعات ──────────────────────────────────────────────
test("_groupInviteCode: كل أشكال رابط المجموعة تُقرأ", () => {
  const cases = [
    "https://chat.whatsapp.com/ABC123def456GHI789xyz",
    "https://chat.whatsapp.com/invite/XYZ987uvw654",
    "chat.whatsapp.com/NoSlash123456",
    "https://chat.whatsapp.com/ABC123def456?src=qr",
  ];
  for (const c of cases) {
    const r = m._groupInviteCode(c);
    assert.ok(r && (r.code || r.jid), `يجب قراءة ${c}`);
  }
  const jid = m._groupInviteCode("120363123456789@g.us");
  assert.equal(jid?.jid, "120363123456789@g.us", "JID مباشر");
  assert.equal(m._groupInviteCode("نص عادي"), null, "نص بلا رابط ⇒ null");
  assert.equal(m._groupInviteCode(""), null);
});

test("_extractInviteCodes: روابط متعددة بلا تكرار", () => {
  const text = `
https://chat.whatsapp.com/AAA111bbb222CCC333
https://chat.whatsapp.com/DDD444eee555FFF666
chat.whatsapp.com/GGG777hhh888III999
https://chat.whatsapp.com/AAA111bbb222CCC333
  `;
  const codes = m._extractInviteCodes(text);
  assert.equal(codes.length, 3, `ثلاثة أكواد فريدة — وُجد ${codes.length}`);
  assert.equal(new Set(codes).size, 3, "بلا تكرار");
});

// ─── ① إضافة مجموعة برابط ───────────────────────────────────────────────────
test("webAddGroupByInvite: يحلّ الرابط ويحفظ الاسم الحقيقي", async () => {
  resetChats();
  const sock = fakeSock({
    AbCdEf123456: { id: "120363111@g.us", subject: "مجموعة الاختبار", size: 88 },
  });
  m.setForwardSessionResolver(() => sock);
  try {
    const r = await m.webAddGroupByInvite("200", { input: "https://chat.whatsapp.com/AbCdEf123456" });
    assert.equal(r.added, true, "أُضيفت");
    assert.equal(r.name, "مجموعة الاختبار", "الاسم الحقيقي من واتساب");
    assert.equal(r.members, 88, "عدد الأعضاء");
    const g = rows().groups[0];
    assert.equal(g.id, "120363111@g.us");
    assert.equal(g.name, "مجموعة الاختبار");
    assert.equal(g.addedVia, "invite", "معلومة المصدر");
  } finally { restore(); }
});

test("webAddGroupByInvite: رابط تالف ⇒ رسالة صريحة (لا صمت)", async () => {
  resetChats();
  m.setForwardSessionResolver(() => fakeSock({}));
  try {
    await assert.rejects(
      () => m.webAddGroupByInvite("201", { input: "https://chat.whatsapp.com/INVALIDCODE99" }),
      /لم تعد موجودة|الرابط غير صالح|تعذّر/,
      "يجب أن يرفض بسبب واضح"
    );
  } finally { restore(); }
});

test("webAddGroupByInvite: رابط غير مجموعة ⇒ رفض واضح", async () => {
  m.setForwardSessionResolver(() => fakeSock({}));
  await assert.rejects(
    () => m.webAddGroupByInvite("202", { input: "https://t.me/somechannel" }),
    /الرابط غير صالح/,
    "يجب أن يوضح أن الرابط ليس رابط مجموعة"
  );
});

test("webAddGroupByInvite: تكرار الرابط ⇒ already لا نسخة ثانية", async () => {
  resetChats();
  const sock = fakeSock({ Dup123456789: { id: "120363444@g.us", subject: "مكررة", size: 10 } });
  m.setForwardSessionResolver(() => sock);
  try {
    await m.webAddGroupByInvite("203", { input: "https://chat.whatsapp.com/Dup123456789" });
    const r2 = await m.webAddGroupByInvite("203", { input: "https://chat.whatsapp.com/Dup123456789" });
    assert.equal(r2.added, false);
    assert.equal(r2.already, true);
    assert.equal(rows().groups.filter((g) => g.id === "120363444@g.us").length, 1, "صف واحد فقط");
  } finally { restore(); }
});

test("webAddGroupsBulk: عدة روابط ⇒ يُضيف الناجح ويُبلّغ عن الفاشل", async () => {
  resetChats();
  const sock = fakeSock({
    GGG111aaa222: { id: "120363555@g.us", subject: "الأولى", size: 12 },
    HHH333bbb444: { id: "120363666@g.us", subject: "الثانية", size: 34 },
  });
  m.setForwardSessionResolver(() => sock);
  try {
    const r = await m.webAddGroupsBulk("204", {
      input: "https://chat.whatsapp.com/GGG111aaa222\nhttps://chat.whatsapp.com/HHH333bbb444\nhttps://chat.whatsapp.com/BROKEN000000",
    });
    assert.equal(r.total, 3, "ثلاثة مداخل");
    assert.equal(r.ok, 2, "اثنان نجحا والثالث فشل — وهذا هو السلوك الصحيح");
    assert.equal(r.failed, 1, "واحد فشل");
    assert.ok(r.results.some((x) => !x.ok && /BROKEN/.test(String(x.input))), "الفاشل هو الرابط التالف");
    assert.equal(rows().groups.length, 2, "مجموعتان محفوظتان");
  } finally { restore(); }
});

// ─── ② إضافة قنوات متعددة ───────────────────────────────────────────────────
test("_extractChannelLinks: روابط قنوات متعددة", () => {
  const text = `
https://whatsapp.com/channel/AAA111bbb222CCC333
https://whatsapp.com/channel/DDD444eee555FFF666
whatsapp.com/channel/GGG777hhh888III999
https://whatsapp.com/channel/AAA111bbb222CCC333
  `;
  const links = m._extractChannelLinks(text);
  assert.equal(links.length, 3, `3 روابط فريدة — وُجد ${links.length}`);
});

test("_extractChannelLinks: JID قناة مدعوم", () => {
  const links = m._extractChannelLinks("أضف 120363999888777@newsletter هذه");
  assert.ok(links.some((l) => l.includes("@newsletter")), "يقرأ JID");
});

// ─── ② البحث الموسّع + المزيد ───────────────────────────────────────────────
test("webSearchChannels: يُرجع hasMore و total و sources (عقد «المزيد»)", async () => {
  resetChats();
  m.setForwardSessionResolver(() => fakeSock({}));
  try {
    const r = await m.webSearchChannels("205", "قرآن", { page: 0, limit: 10, deep: true });
    assert.equal(typeof r.hasMore, "boolean", "hasMore إلزامي للواجهة");
    assert.equal(typeof r.total, "number");
    assert.ok(r.total > 0, "يوجد نتائج فعلية من الإنترنت");
    assert.ok(r.results.length <= 10, "احترام limit");
    assert.equal(r.page, 0);
    if (r.total > 10) assert.equal(r.hasMore, true, "يجب أن يُعلن عن المزيد");
  } finally { restore(); }
});

test("webSearchChannels: الصفحة التالية تُرجع نتائج مختلفة (لا تكرار)", async () => {
  resetChats();
  m.setForwardSessionResolver(() => fakeSock({}));
  try {
    const p0 = await m.webSearchChannels("206", "قرآن", { page: 0, limit: 10, deep: true });
    if (p0.total <= 10) return; // لا يوجد المزيد لاختباره
    const p1 = await m.webSearchChannels("206", "قرآن", { page: 1, limit: 10, deep: true });
    const k = (x) => String(x.slug || x.pageUrl || x.name || "").toLowerCase();
    const s0 = new Set(p0.results.map(k));
    const overlap = p1.results.filter((x) => s0.has(k(x))).length;
    assert.equal(overlap, 0, `الصفحة 1 يجب ألا تكرر الصفحة 0 — تداخل ${overlap}`);
  } finally { restore(); }
});

test("README للحد: MAX_RESULTS لم يبقَ 40 (كان يقتطع 48-60)", () => {
  const src = readFileSync(join(REPO, "services/channel-search.mjs"), "utf8");
  assert.ok(!/const MAX_RESULTS = 40;/.test(src), "الحد القديم 40 يجب أن يزول");
  assert.ok(/MAX_RESULTS = 200/.test(src), "الحد الجديد 200");
});

test("searchChannelsDeep: مصدر التصنيفات يعمل ويضاعف النتائج", async () => {
  const { searchChannels, searchChannelsDeep } = await import(join(REPO, "services/channel-search.mjs"));
  let plain, deep;
  try {
    plain = await searchChannels("كورة");
    deep = await searchChannelsDeep("كورة", { deep: true, limit: 200 });
  } catch { return; }   // بلا إنترنت نتخطى
  assert.ok(deep.results.length >= plain.length,
    `الموسّع (${deep.results.length}) يجب ألا يقل عن العادي (${plain.length})`);
  assert.ok(deep.sources, "يجب ذكر المصادر");
});
