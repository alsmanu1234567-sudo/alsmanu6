// [CHATS v8.58.0] قسم «الشات»: كل من راسلك على واتساب + إرسال فردي حقيقي.
// يحرس هذا الاختبار السلسلة كاملة: مسارات الويب آب ⇄ قسم الواجهة ⇄ دفتر الجهات
// ⇄ مسار الإرسال الفردي، حتى لا يعود قسم الشات إلى الرفض الصامت لمعرّفات
// @s.whatsapp.net (وهو نفس نوع الخلل الذي عطّل زر «فتح الدردشة» سابقاً).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = new URL("../../", import.meta.url);
const webapp = readFileSync(new URL("dist/webapp.mjs", ROOT), "utf8");
const groupUi = readFileSync(new URL("public/group-chat-web.js", ROOT), "utf8");
const chatsUi = readFileSync(new URL("public/chats-web.js", ROOT), "utf8");

const TEMP = mkdtempSync(join(tmpdir(), "chats-test-"));
process.env.BOT_DATA_DIR = TEMP;
// بلا cache-buster: الكاش الوحيد هو كاش Node نفسه، وهو ضروري ليشترك dm-send
// وlive-socks في نفس نسخة الوحدة (وإلا فشل حلّ السوكت الحي).
const load = (rel) => import(pathToFileURL(join(process.cwd(), rel)).href);
const Contacts = await load("dist/lib/contacts.mjs");
const DmSend = await load("dist/lib/dm-send.mjs");
const LiveSocks = await load("dist/lib/live-socks.mjs");
test.after(() => { try { rmSync(TEMP, { recursive: true, force: true }); } catch { } });

/* ───────────── ١) الخادم: مسارات قسم الشات ───────────── */
test("الخادم يوفّر مسارات قسم الشات الستة", () => {
  for (const route of [
    '"/api/wa/chats"',
    '"/api/wa/chats/add"',
    '"/api/wa/chats/name"',
    '"/api/wa/chats/hide"',
    '"/api/wa/chats/profile"',
    '"/api/wa/chats/pic"',
  ]) assert.ok(webapp.includes("app.") && webapp.includes(route), "مسارات ناقصة: " + route);
  assert.match(webapp, /app\.get\("\/chats-web\.js"/);
});

test("الدردشة الفردية مقبولة في رسائل/بث/إرسال الويب آب", () => {
  assert.match(webapp, /const isChatJid = \(jid\) =>/);
  assert.match(webapp, /@s\\\.whatsapp\\\.net\$\/i\.test/);
  // الإرسال النصي والوسائط يمرّان لمسار فردي مستقل (الثنائي القديم يرفض غير @g.us)
  assert.match(webapp, /DmSend\.sendDirectText/);
  assert.match(webapp, /DmSend\.sendDirectMedia/);
  assert.match(webapp, /const chatKind = \(jid\) =>/);
});

test("قائمة الشات تعرض الفردي فقط وتُخفي المُخفى", () => {
  const block = webapp.slice(webapp.indexOf('app.get("/api/wa/chats", guard'), webapp.lastIndexOf('[AUTO-JOIN v8.56.0]'));
  // [CHATS v8.59.1] الفردي صار يشمل @s.whatsapp.net و@lid
  assert.match(block, /if \(!\/@s\\\.whatsapp\\\.net\$\/i\.test\(jid\) && !\/@lid\$\/i\.test\(jid\)\) continue;/);
  assert.match(block, /if \(contact\?\.hidden\) continue;/);
  assert.match(block, /kind: "direct"/);
  assert.match(block, /Contacts\.listContacts\(uid\)/);
});

/* ───────────── ٢) دفتر الجهات ───────────── */
test("دفتر الجهات: تطبيع الأرقام ورفض غير الصالح", () => {
  assert.equal(Contacts.normalizePhone("+249 912-345-678"), "249912345678");
  assert.equal(Contacts.normalizePhone("00249123456789"), "249123456789");
  assert.equal(Contacts.jidForPhone("249912345678"), "249912345678@s.whatsapp.net");
  assert.throws(() => Contacts.jidForPhone("123"), /رقم غير صالح/);
  assert.equal(Contacts.numberFromJid("249912345678:12@s.whatsapp.net"), "249912345678");
  assert.equal(Contacts.isDirectJid("249912345678@s.whatsapp.net"), true);
  assert.equal(Contacts.isDirectJid("120363000000000001@g.us"), false);
});

test("دفتر الجهات: إضافة برقم واسم مخصّص وإخفاء", () => {
  Contacts._resetContactsForTest();
  const uid = "u1";
  const added = Contacts.addByPhone(uid, "249912345678", "محمد من العمل");
  assert.equal(added.jid, "249912345678@s.whatsapp.net");
  assert.equal(added.name, "محمد من العمل");
  assert.equal(added.manual, true);

  assert.equal(Contacts.listContacts(uid).length, 1);
  assert.equal(Contacts.getContact(uid, added.jid).name, "محمد من العمل");

  Contacts.setName(uid, added.jid, "اسم آخر");
  assert.equal(Contacts.getContact(uid, added.jid).name, "اسم آخر");
  Contacts.setName(uid, added.jid, "");
  assert.equal(Contacts.getContact(uid, added.jid).name, null);
  const long = Contacts.setName(uid, added.jid, "x".repeat(80));
  assert.equal(long.name.length, 60, "الاسم لا يتجاوز 60 حرفاً");

  Contacts.hideChat(uid, added.jid, true);
  assert.equal(Contacts.getContact(uid, added.jid).hidden, true);
  Contacts.hideChat(uid, added.jid, false);
  assert.equal(Contacts.getContact(uid, added.jid).hidden, false);
});

/* ───────────── ٣) الإرسال الفردي ───────────── */
test("الإرسال الفردي يصل إلى jid الصحيح ويرفض المجموعة", async () => {
  DmSend._resetDmSendForTest();
  const calls = [];
  const sock = { sendMessage: async (jid, payload) => { calls.push({ jid, payload }); return { key: { id: "ABC123", remoteJid: jid, fromMe: true } }; } };
  const out = await DmSend.sendDirectText({ uid: "u2", jid: "249912345678@s.whatsapp.net", text: "مرحباً", sock });
  assert.equal(out.ok, true);
  assert.equal(out.id, "ABC123");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].jid, "249912345678@s.whatsapp.net");
  assert.equal(calls[0].payload.text, "مرحباً");

  await assert.rejects(() => DmSend.sendDirectText({ uid: "u2", jid: "120363000000000001@g.us", text: "x", sock }), /فردية/);
  await assert.rejects(() => DmSend.sendDirectText({ uid: "u2", jid: "249912345678@s.whatsapp.net", text: "  ", sock }), /اكتب رسالة/);
  await assert.rejects(() => DmSend.sendDirectText({ uid: "u9", jid: "249912345678@s.whatsapp.net", text: "x", sock: null }), /غير متصل/);
});

test("حماية من التكرار: رسالتان في نفس اللحظة تُرفض الثانية", async () => {
  DmSend._resetDmSendForTest();
  const sock = { sendMessage: async () => ({ key: { id: "K" } }) };
  await DmSend.sendDirectText({ uid: "u3", jid: "249911111111@s.whatsapp.net", text: "أ", sock });
  await assert.rejects(() => DmSend.sendDirectText({ uid: "u3", jid: "249911111111@s.whatsapp.net", text: "ب", sock }), /تمهّل/);
});

test("إرسال وسائط فردية يبني الحمولة الصحيحة", async () => {
  DmSend._resetDmSendForTest();
  const sent = [];
  const sock = { sendMessage: async (jid, payload) => { sent.push(payload); return { key: { id: "M1" } }; } };
  await DmSend.sendDirectMedia({ uid: "u4", jid: "249922222222@s.whatsapp.net", buffer: Buffer.from("xx"), kind: "image", mime: "image/png", sock });
  assert.ok(sent[0].image);
  assert.equal(sent[0].mimetype, "image/png");
  await assert.rejects(() => DmSend.sendDirectMedia({ uid: "u4", jid: "249922222222@s.whatsapp.net", buffer: null, sock }), /ملف/);
});

test("حلّ السوكت: سجل المحادثة ثم السجل الحي ثم سجل أرقام forward", () => {
  LiveSocks._resetLiveSocksForTest();
  const sock = { sendMessage: async () => ({}) };
  LiveSocks.rememberSock("u5", sock);
  assert.equal(DmSend.resolveDirectSock("u5", "249933333333@s.whatsapp.net"), sock);
  LiveSocks.forgetSock("u5");
  // [CHATS v8.59.0] بعد إفراغ السجلين لا يوجد سوكت ⇒ null صريح (لا كائن مزيّف)
  assert.equal(DmSend.resolveDirectSock("u5", "249933333333@s.whatsapp.net"), null);
});

test("حلّ السوكت: الباندل يسجّل السوكت الحيّ لكل مستخدم", () => {
  const index = readFileSync(new URL("dist/index.mjs", ROOT), "utf8");
  assert.match(index, /_liveSocksMod\.rememberSock\(String\(userId\), sock\)/);
});

/* ───────────── ٤) توصيل السوكت الحيّ بالباندل ───────────── */
test("chats-wire يوصّل السوكت الحيّ ويُطبَّق مرة واحدة", async () => {
  const { patchIndexChats } = await import("../../bootstrap/chats-wire.mjs");
  const sample = [
    'import * as _receiptsMod from "./lib/receipts.mjs"; // RECEIPTS_WIRE_V1 علامات صح',
    'function wire() {',
    '    try { _receiptsMod.attachReceipts(sock, String(userId)); } catch { }',
    '}',
  ].join("\n");
  const first = patchIndexChats(sample);
  assert.equal(first.changed, true);
  assert.match(first.source, /import \* as _liveSocksMod from "\.\/lib\/live-socks\.mjs"; \/\/ CHATS_WIRE_V1/);
  assert.match(first.source, /_liveSocksMod\.rememberSock\(String\(userId\), sock\)/);

  const second = patchIndexChats(first.source);
  assert.equal(second.changed, false, "الترقيع يجب أن يكون idempotent");
  assert.equal(second.source, first.source);
});

test("الباندل الحالي يحمل التوصيل فعلاً", () => {
  const index = readFileSync(new URL("dist/index.mjs", ROOT), "utf8");
  assert.match(index, /CHATS_WIRE_V1/);
  assert.match(index, /_liveSocksMod\.rememberSock/);
});

/* ───────────── ٥) الواجهة ───────────── */
test("تبويب «الشات» موجود ومربوط بالقسم", () => {
  assert.match(webapp, /<button class="tab" data-tab="chats">/);
  assert.match(webapp, /\"groups\",\"chats\",\"members\"/);
  assert.match(webapp, /TAB === "chats"\) return window\.ChatsUI/);
  assert.match(webapp, /<script defer src="\/chats-web\.js\?v=8\.65\.0"/);
  assert.match(webapp, /<script defer src="\/group-chat-web\.js\?v=8\.65\.0"/);
});

test("واجهة الشات: قائمة + إضافة برقم + اسم + تنزيل البروفايل", () => {
  assert.match(chatsUi, /window\.ChatsUI = \{/);
  assert.match(chatsUi, /api\('\/api\/wa\/chats'\)/);
  assert.match(chatsUi, /'\/api\/wa\/chats\/add'/);
  assert.match(chatsUi, /'\/api\/wa\/chats\/name'/);
  assert.match(chatsUi, /'\/api\/wa\/chats\/hide'/);
  assert.match(chatsUi, /\/api\/wa\/chats\/pic\?jid=/);
  assert.match(chatsUi, /link\.download = 'profile-/);
  assert.match(chatsUi, /openSettings/);
});

test("واجهة المجموعة صارت تفتح الفردي وتُظهر بروفايله", () => {
  assert.match(groupUi, /@s\\\.whatsapp\\\.net\$\/i\.test\(rawJid\)/);
  assert.match(groupUi, /state\.kind = isDirect \? 'direct' : 'group'/);
  assert.match(groupUi, /if \(state\.kind === 'direct'\)/);
  assert.match(groupUi, /hck-settings/);
  assert.match(groupUi, /\/api\/wa\/chats\/pic\?jid=/);
});

test("تشغيل الواجهة فعلياً: تجلب القائمة وتعرض الأسماء", async () => {
  const vm = await import("node:vm");
  const fetched = [];
  const stubNode = () => ({
    style: {}, dataset: {}, className: "", textContent: "", innerHTML: "",
    classList: { add() { }, remove() { }, contains: () => false, toggle() { } },
    appendChild() { }, remove() { }, addEventListener() { }, querySelector: () => null,
    querySelectorAll: () => [], set onclick(_v) { }, focus() { }, setAttribute() { }, click() { },
  });
  const view = stubNode();
  const document = {
    head: { appendChild() { } }, body: { appendChild() { } },
    createElement: stubNode, getElementById: () => null,
    querySelector: () => null, querySelectorAll: () => [], addEventListener() { },
  };
  const context = vm.createContext({
    window: {},
    document,
    location: { search: "?token=T" },
    localStorage: { getItem: () => "", setItem() { } },
    URLSearchParams,
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async (url) => {
      fetched.push(String(url));
      return {
        ok: true,
        json: async () => ({
          ok: true,
          chats: [
            { jid: "249912345678@s.whatsapp.net", kind: "direct", number: "249912345678", name: "محمد", customName: null, pushName: "محمد", manual: false, preview: "أهلاً", fromMe: false, lastTs: Date.now(), count: 3, hasLiveSocket: true },
            { jid: "249999999999@s.whatsapp.net", kind: "direct", number: "249999999999", name: "سارة", customName: "سارة", pushName: null, manual: true, preview: "", fromMe: false, lastTs: 0, count: 0, hasLiveSocket: false },
          ],
        }),
      };
    },
  });
  vm.runInContext(chatsUi, context);
  assert.ok(context.window.ChatsUI, "لم تُسجّل واجهة الشات");
  await context.window.ChatsUI.render(view);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fetched.some((url) => url.startsWith("/api/wa/chats")), "لم تطلب القائمة");
  assert.match(view.innerHTML, /محمد/);
  assert.match(view.innerHTML, /سارة/);
  assert.match(view.innerHTML, /data-jid="249912345678@s\.whatsapp\.net"/);
});
