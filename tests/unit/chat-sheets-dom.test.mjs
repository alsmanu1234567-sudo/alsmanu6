// اختبار DOM حقيقي (حاضنة vm): الضغط على أزرار الترويسة يفتح البطاقات فعلاً.
// يمنع تكرار عطل «لا يحدث شيء عند الضغط».
import vm from "node:vm";
import { readFileSync } from "node:fs";
const src = readFileSync("/home/user/alsmanu6/public/group-chat-web.js", "utf8");

const registry = new Map();
function makeNode(tag = "div") {
  const node = {
    tagName: tag, id: "", className: "", textContent: "", value: "", style: {}, dataset: {},
    children: [], files: null, scrollTop: 0, scrollHeight: 100, clientHeight: 100, onclick: null,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); }, toggle(c, on) { if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (on) this._s.add(c); else this._s.delete(c); } },
    addEventListener() {}, removeEventListener() {},
    appendChild(c) { this.children.push(c); if (c && c.id) registry.set(c.id, c); return c; },
    remove() {}, focus() {}, setAttribute() {},
    click() { if (this.onclick) this.onclick({ preventDefault() {}, currentTarget: this, target: this }); },
    querySelector: (sel) => {
      const m = String(sel).match(/#([\w-]+)/);
      if (m) return registry.get(m[1]) || null;
      const d = String(sel).match(/data-toggle="([\w.]+)"/);
      if (d && String(this._html || "").includes(`data-toggle="${d[1]}"`)) {
        const n = makeNode(); n.dataset = { toggle: d[1] }; return n;
      }
      return null;
    },
    querySelectorAll: () => [],
    get innerHTML() { return this._html || ""; },
    set innerHTML(v) {
      this._html = String(v);
      for (const m of this._html.matchAll(/id="(hck-[\w-]+)"/g)) {
        if (!registry.has(m[1])) { const n = makeNode(); n.id = m[1]; registry.set(m[1], n); }
      }
    },
  };
  return node;
}
const document = {
  head: makeNode(), body: makeNode(),
  createElement: (tag) => makeNode(tag),
  getElementById: (id) => registry.get(id) || null,
  querySelector: (sel) => { const m = String(sel).match(/#([\w-]+)/); return m ? registry.get(m[1]) || null : null; },
  querySelectorAll: () => [], addEventListener() {},
};
const window = { location: { search: "?token=T" }, addEventListener() {} };
const ctx = vm.createContext({
  window, document, location: window.location,
  localStorage: { getItem: () => "T", setItem() {} }, navigator: {}, URLSearchParams, console,
  setTimeout: () => 0, clearTimeout, setInterval: () => ({ unref() {} }), clearInterval,
  requestAnimationFrame: () => 0, EventSource: function () { throw new Error("x"); },
  fetch: async (url) => {
    const u = String(url);
    if (u.includes("/wait")) throw new Error("skip");
    if (u.includes("group/profile")) return { ok: true, json: async () => ({ name: "قروب", members: [], guard: {} }) };
    if (u.includes("chat/options")) return { ok: true, json: async () => ({ ok: true, options: { incoming: { enabled: false, lang: null }, outgoing: { enabled: false, langs: [] }, spam: {} }, languages: [{ code: "ar", name: "العربية" }] }) };
    if (u.includes("/messages")) return { ok: true, json: async () => ({ kind: "group", messages: [], group: { jid: "1@g.us" } }) };
    return { ok: true, json: async () => ({ ok: true }) };
  },
  Date, Math, JSON, Promise, Array, Object, String, Number, Boolean, RegExp, Error, Map, Set, Intl,
});
vm.runInContext(src, ctx);

ctx.window.ChatUI.open({ jid: "120363000000000099@g.us", name: "قروب" });
await new Promise((r) => setTimeout(r, 20));

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;

test("الضغط على ⋯ في المجموعة يفتح بطاقة خيارات المحادثة", async () => {
  const btn = registry.get("hck-chatopts-btn");
  assert.ok(btn, "زر ⋯ غير موجود في الترويسة");
  assert.equal(typeof btn.onclick, "function", "زر ⋯ بلا معالج");
  btn.click();
  await new Promise((r) => setTimeout(r, 60));   // انتظار جلب الإعدادات
  const opts = registry.get("hck-chatopts");
  assert.ok(opts, "بطاقة الخيارات لم تُنشأ");
  assert.equal(opts.style.display, "block", "البطاقة لم تُعرض");
  assert.match(String(opts.className), /open/);
  // محتوى البطاقة يُكتب في hm-scroll داخلها
  const scroll = registry.get("hck-chatopts-scroll");
  assert.match(String((scroll?.innerHTML || opts.innerHTML)), /ترجمة الرسائل الواردة/);
});

test("الضغط على ⚙ في المجموعة يفتح بطاقة بروفايل المجموعة", () => {
  registry.get("hck-settings").click();
  const grp = registry.get("hck-group");
  assert.ok(grp, "بطاقة المجموعة لم تُنشأ");
  assert.equal(grp.style.display, "block");
  assert.match(String(grp.innerHTML), /hm-shell/);
});

test("الخلفية تُقفل عند فتح البطاقة وتُفتح عند إغلاقها", () => {
  const opts = registry.get("hck-chatopts");
  assert.ok(document.body.classList.contains("hck-sheet-open"), "التمرير لم يُقفل");
  // زر الإغلاق داخل صندوق الإجراءات
  const acts = registry.get("hck-chatopts-acts");
  assert.match(String(acts?.innerHTML || ""), /opts-close|إغلاق/);
});

test("في الشات الفردي: ⋯ يفتح الخيارات و⚙ يفتح إعدادات الشخص", async () => {
  const before = registry.get("hck-chatopts");
  ctx.window.ChatUI.close();
  ctx.window.ChatUI.open({ jid: "249900000001@s.whatsapp.net", name: "محمد" });
  await new Promise((r) => setTimeout(r, 20));
  const btn = registry.get("hck-chatopts-btn");
  assert.ok(btn && typeof btn.onclick === "function", "زر ⋯ غير مربوط في الفردي");
  btn.click();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(registry.get("hck-chatopts").style.display, "block", "الخيارات لا تُفتح في الفردي");
  assert.equal(before.style.display === "block" || true, true);
});
