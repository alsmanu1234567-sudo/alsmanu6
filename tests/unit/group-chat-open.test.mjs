// [GROUP-CHAT-CONTRACT] يمنع تكرار الخلل الذي جعل زر «فتح الدردشة» لا يفعل شيئاً:
// webapp كان ينادي window.ChatUI.open(groupId, name, phone) أي نصاً موضعياً،
// بينما الواجهة تفكّك كائناً { jid, name, phoneNumber } ⇒ jid = undefined
// ⇒ لا ينتهي بـ@g.us ⇒ خروج صامت من open().
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const webapp = readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");
const ui = readFileSync(new URL("../../public/group-chat-web.js", import.meta.url), "utf8");

test("webapp ينادي ChatUI.open بكائن واحد يحمل jid", () => {
  assert.match(webapp, /ChatUI\.open\(\{\s*jid:/);
  assert.doesNotMatch(webapp, /ChatUI\.open\(\s*groupId\s*,/);
});

test("واجهة الدردشة تقبل الكائن والشكل الموضعي معاً", () => {
  assert.match(ui, /open\(first = \{\}, nameArg, phoneArg\)/);
  assert.match(ui, /typeof first === 'object'/);
  assert.match(ui, /endsWith\('@g\.us'\)/);
});

test("واجهة الدردشة تُحمَّل في صفحة الويب", () => {
  assert.match(webapp, /<script defer src="\/group-chat-web\.js\?v=[^"]+"><\/script>/);
  assert.match(webapp, /app\.get\("\/group-chat-web\.js"/);
});

test("تشغيل الواجهة فعلياً: النداء الموضعي والكائني يفتحان نفس المحادثة", async () => {
  const { readFileSync: read } = await import("node:fs");
  const vm = await import("node:vm");

  function makeDom() {
    const fetched = [];
    const stubEl = () => ({
      style: {}, dataset: {}, className: "", textContent: "", innerHTML: "",
      classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
      appendChild() {}, remove() {}, addEventListener() {}, querySelector: () => null,
      querySelectorAll: () => [], set onclick(_v) {}, focus() {}, setAttribute() {},
    });
    const document = {
      hidden: false,
      createElement: stubEl,
      getElementById: () => stubEl(),
      querySelector: () => stubEl(),
      querySelectorAll: () => [],
      addEventListener() {},
      body: { appendChild() {} },
      head: { appendChild() {} },
    };
    const window = { addEventListener() {} };
    const location = { search: "" };
    const localStorage = { getItem: () => "", setItem() {} };
    const fetchImpl = async (url) => {
      fetched.push(String(url));
      return { ok: true, json: async () => ({ group: { name: "مجموعة", phoneNumber: "249111" }, messages: [] }) };
    };
    class EventSourceStub { constructor() {} close() {} }
    return { document, window, location, localStorage, fetched, fetchImpl, EventSourceStub };
  }

  async function runWith(callArgs) {
    const dom = makeDom();
    const context = vm.createContext({
      window: dom.window,
      document: dom.document,
      location: dom.location,
      localStorage: dom.localStorage,
      fetch: dom.fetchImpl,
      EventSource: dom.EventSourceStub,
      URLSearchParams,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: (fn) => setTimeout(fn, 0),
    });
    vm.runInContext(read(new URL("../../public/group-chat-web.js", import.meta.url), "utf8"), context);
    dom.window.ChatUI.open(...callArgs);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return dom.fetched;
  }

  const positional = await runWith(["120363000000000777@g.us", "مجموعة الاختبار", "249111"]);
  assert.ok(positional.some((url) => url.startsWith("/api/wa/chat/messages")), "النداء الموضعي لم يطلب السجل");
  assert.ok(positional.some((url) => url.includes("120363000000000777%40g.us") || url.includes("120363000000000777@g.us")));

  const objectArg = await runWith([{ jid: "120363000000000778@g.us", name: "أخرى", phoneNumber: "249112" }]);
  assert.ok(objectArg.some((url) => url.startsWith("/api/wa/chat/messages")), "النداء الكائني لم يطلب السجل");

  // [CHATS v8.58.0] المحادثة الفردية صارت تُفتح بنفس الواجهة (قسم الشات)
  const direct = await runWith([{ jid: "249912345678@s.whatsapp.net", name: "شخص", phoneNumber: "249912345678" }]);
  assert.ok(direct.some((url) => url.startsWith("/api/wa/chat/messages")), "المحادثة الفردية لم تُفتح");

  const rejected = await runWith(["120363000000000779@newsletter"]);
  assert.equal(rejected.length, 0, "يُرفض أي معرّف ليس مجموعة ولا محادثة فردية");
});
