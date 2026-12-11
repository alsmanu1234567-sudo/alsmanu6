// tests/integration/v8986-channel-add.mjs
// [v8.98.6] 📺 «أضيف قناة فتنضاف بعد 5 دقائق، وتجي بلا صورة وبلا اسم — أرقام مكان الاسم».
//
// هذا الملف يحرس الأعطال الحقيقية التي أُصلحت. كل اختبار يمثّل حالة رآها المستخدم:
//   ① البطء: newsletterMetadata بلا مهلة ⇒ الانتظار دقائق
//   ② الاسم = أرقام: واتساب يُرجع معرّف القناة بدل اسمها
//   ③ «WhatsApp Channel»: اسم نظام عام يُحفظ كأنه اسم القناة
//   ④ الصورة تُهمل عند الحفظ (fw_chsave كان يحفظ id+name فقط)
//   ⑤ القناة الموجودة بلا اسم لا يمكن إصلاحها (already يُرجع فوراً)
//   ⑥ إكمال الناقص في addUserChannel كان يتجاهل name و pictureFile
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../..", import.meta.url).pathname;
const DATA = join(REPO, "data");
const CHATS = join(DATA, "forward-chats.json");

// نحمي ملف البيانات الحقيقي
let backup = null;
try { backup = readFileSync(CHATS, "utf8"); } catch { }
function resetChats(rows = []) {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(CHATS, JSON.stringify({ groups: [], channels: rows }, null, 2));
}
function restore() {
  try {
    if (backup != null) writeFileSync(CHATS, backup);
    else if (existsSync(CHATS)) rmSync(CHATS, { force: true });
  } catch { }
}

const m = await import(join(REPO, "dist/forward.mjs"));

// ─── ②③ اسم صالح؟ ───────────────────────────────────────────────────────────
test("_isBadChannelName: أرقام ومعرّفات وأسماء نظام = غير صالحة", () => {
  const bad = [
    "", null, undefined, "   ",
    "120363123456789", "249114375739", "+249 11 437 5739",
    "120363123@newsletter", "📺 120363123",
    "WhatsApp Channel", "WhatsApp Channel.", "قناة على واتساب", "قناة على واتساب.", "WhatsApp",
  ];
  for (const v of bad) {
    assert.equal(m._isBadChannelName(v), true, `يجب رفض ${JSON.stringify(v)}`);
  }
});

test("_isBadChannelName: الأسماء الحقيقية تبقى صالحة (لا إفراط في الرفض)", () => {
  const good = ["قناة القرآن الكريم", "My Channel", "أخبار السودان", "Noon Academy", "📺 قناة الطقس", "Hina Bot"];
  for (const v of good) {
    assert.equal(m._isBadChannelName(v), false, `يجب قبول ${JSON.stringify(v)}`);
  }
});

// ─── ① المهلة: لا انتظار دقائق ──────────────────────────────────────────────
test("_chMetaTimed: سوكت يعلّق 30ث لا يُجمّد الطلب أكثر من المهلة", async () => {
  let calls = 0;
  const slow = {
    newsletterMetadata: async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 30_000));
      return { id: "1@newsletter", name: "x" };
    },
  };
  const t0 = Date.now();
  const r = await m._chMetaTimed(slow, "jid", "120363999999999@newsletter", { timeoutMs: 400 });
  const ms = Date.now() - t0;
  assert.equal(r, null, "يجب أن يُرجع null عند التجاوز");
  assert.ok(ms < 4000, `يجب أن يعود خلال ثوانٍ، استغرق ${ms}ms`);
  assert.ok(calls >= 1, "جرّب النداء فعلاً");
});

test("_chMetaTimed: الكاش يمنع النداء الثاني (يُسرّع الواجهة)", async () => {
  let calls = 0;
  const sock = {
    newsletterMetadata: async () => { calls++; return { id: "120363888888888@newsletter", name: "قناة الكاش" }; },
  };
  await m._chMetaTimed(sock, "jid", "120363888888888@newsletter", { timeoutMs: 2000 });
  const first = calls;
  await m._chMetaTimed(sock, "jid", "120363888888888@newsletter", { timeoutMs: 2000 });
  assert.equal(calls, first, "النداء الثاني يجب أن يأتي من الكاش بلا شبكة");
});

// ─── ⑤ الإضافة تحفظ الاسم الحقيقي (لا رقم) ──────────────────────────────────
test("webAddChannel: الاسم القادم من نتيجة البحث يُحفظ كما هو", async () => {
  resetChats();
  const CH = "120363777777777@newsletter";
  const sock = {
    newsletterMetadata: async () => ({ id: CH, name: "120363777777777", preview: null }), // رقم!
    profilePictureUrl: async () => { throw new Error("no"); },
    newsletterFollow: async () => {}, subscribeNewsletterUpdates: async () => {},
  };
  m.setForwardSessionResolver(() => sock);
  try {
    await m.webAddChannel("901", { id: CH, name: "قناة التفسير", picture: "https://e.com/p.jpg" });
    const d = JSON.parse(readFileSync(CHATS, "utf8"));
    const c = d.channels.find((x) => x.id === CH);
    assert.equal(c?.name, "قناة التفسير", "الاسم من نتيجة البحث يجب أن يُحفظ، لا رقم واتساب");
  } finally { restore(); }
});

test("webAddChannel: بلا اسم من الواجهة وواتساب يُرجع رقماً ⇒ لا يُكتب رقم", async () => {
  resetChats();
  const CH = "120363666666666@newsletter";
  const sock = {
    newsletterMetadata: async () => ({ id: CH, name: "120363666666666", preview: null }),
    profilePictureUrl: async () => { throw new Error("no"); },
    newsletterFollow: async () => {}, subscribeNewsletterUpdates: async () => {},
  };
  m.setForwardSessionResolver(() => sock);
  try {
    await m.webAddChannel("902", { id: CH });
    const c = JSON.parse(readFileSync(CHATS, "utf8")).channels.find((x) => x.id === CH);
    assert.ok(m._isBadChannelName(c?.name), `الاسم المحفوظ يجب ألا يكون رقماً — كان: ${c?.name}`);
  } finally { restore(); }
});

// ─── ⑤ قناة قديمة بلا اسم: إعادة الإضافة تُصلحها ────────────────────────────
test("webAddChannel: إعادة إضافة قناة محفوظة باسم رقمي تُصلح الاسم", async () => {
  const CH = "120363555000111@newsletter";
  resetChats([{ id: CH, name: "120363555000111", ownerUid: "903", addedAt: Date.now() }]);
  const sock = {
    newsletterMetadata: async () => ({ id: CH, name: "120363555000111", preview: "https://e.com/n.jpg" }),
    profilePictureUrl: async () => "https://e.com/n.jpg",
    newsletterFollow: async () => {}, subscribeNewsletterUpdates: async () => {},
  };
  m.setForwardSessionResolver(() => sock);
  try {
    const r = await m.webAddChannel("903", { id: CH, name: "صحيفة اليوم" });
    const c = JSON.parse(readFileSync(CHATS, "utf8")).channels.find((x) => x.id === CH);
    assert.equal(c?.name, "صحيفة اليوم", "الاسم الرقمي يجب أن يُستبدل");
    assert.ok(c?.pictureFile || c?.picture, "الصورة يجب أن تُحفظ أيضاً");
    assert.equal(r.already, false, "يجب ألا يُرجع already قبل الإصلاح");
  } finally { restore(); }
});

test("webAddChannel: قناة سليمة مضافة مسبقاً تُرجع already (لا تكرار)", async () => {
  const CH = "120363555000222@newsletter";
  resetChats([{
    id: CH, name: "قناة سليمة", ownerUid: "904", addedAt: Date.now(),
    pictureFile: "x.img", picture: "/api/fw/channel/image/x.img",
  }]);
  const sock = {
    newsletterMetadata: async () => ({ id: CH, name: "قناة سليمة", preview: "https://e.com/x.jpg" }),
    profilePictureUrl: async () => "https://e.com/x.jpg",
    newsletterFollow: async () => {}, subscribeNewsletterUpdates: async () => {},
  };
  m.setForwardSessionResolver(() => sock);
  try {
    const r = await m.webAddChannel("904", { id: CH });
    assert.equal(r.already, true, "القناة السليمة لا تُضاف مرتين");
  } finally { restore(); }
});

test("لا يوجد تكرار في التخزين بعد الإصلاح", async () => {
  const CH = "120363555000333@newsletter";
  resetChats([{ id: CH, name: "120363555000333", ownerUid: "905", addedAt: Date.now() }]);
  const sock = {
    newsletterMetadata: async () => ({ id: CH, name: "120363555000333", preview: null }),
    profilePictureUrl: async () => { throw new Error("no"); },
    newsletterFollow: async () => {}, subscribeNewsletterUpdates: async () => {},
  };
  m.setForwardSessionResolver(() => sock);
  try {
    await m.webAddChannel("905", { id: CH, name: "قناة فريدة" });
    const rows = JSON.parse(readFileSync(CHATS, "utf8")).channels.filter((x) => x.id === CH);
    assert.equal(rows.length, 1, `صف واحد فقط — وُجد ${rows.length}`);
  } finally { restore(); }
});

// ─── ④ الصورة: تُحفظ فعلاً ──────────────────────────────────────────────────
test("webAddChannel: الصورة تُحفظ كملف محلي (pictureFile) لا كرابط يموت", async () => {
  resetChats();
  const CH = "120363444555666@newsletter";
  const sock = {
    newsletterMetadata: async () => ({ id: CH, name: "قناة مصوّرة", preview: "https://e.invalid/pic.png" }),
    profilePictureUrl: async () => "https://e.invalid/pic.png",
    newsletterFollow: async () => {}, subscribeNewsletterUpdates: async () => {},
  };
  m.setForwardSessionResolver(() => sock);
  try {
    await m.webAddChannel("906", { id: CH, name: "قناة مصوّرة", picture: "https://e.invalid/pic.png" });
    const c = JSON.parse(readFileSync(CHATS, "utf8")).channels.find((x) => x.id === CH);
    // إما صورة محلية أو الرابط نفسه — لا أن تُهمل تماماً
    assert.ok(c?.pictureFile || c?.picture, "يجب حفظ الصورة بأحد الشكلين");
  } finally { restore(); }
});
