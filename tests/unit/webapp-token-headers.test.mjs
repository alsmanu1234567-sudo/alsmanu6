// tests/unit/webapp-token-headers.test.mjs — [v8.83.0]
// كل سكربت ويب آب يرسل x-webapp-token، وإلا يرفضه guard() بـ«غير مصرح».
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const DIR = new URL("../../public/", import.meta.url);
const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".js"));

test("① كل سكربت إمّا يرسل التوكن بنفسه أو يستخدم api() العالمية", () => {
  const STATUS = new URL("../..", import.meta.url).pathname + "dist/webapp.mjs";
  const pageSrc = fs.readFileSync(STATUS, "utf8");
  // api() في الصفحة الرئيسية ترسل الهيدر — من يستخدمها يرث السلوك الصحيح
  assert.match(pageSrc, /"x-webapp-token":TOKEN/, "api() الرئيسية يجب أن ترسل التوكن");

  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(new URL(f, DIR), "utf8");
    const selfSends = /x-webapp-token|x-developer-token/.test(src);
    const usesGlobalApi = /\bapi\(/.test(src) && !/fetch\(/.test(src);
    if (!selfSends && !usesGlobalApi) bad.push(f);
  }
  assert.deepEqual(bad, [], "سكربتات تفتقد التوكن: " + bad.join(", "));
});

test("①·ب كل من يستخدم fetch مباشرة يرسل التوكن", () => {
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(new URL(f, DIR), "utf8");
    if (/fetch\(/.test(src) && !/x-webapp-token|x-developer-token/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], "fetch بلا توكن: " + bad.join(", "));
});

test("② auto-join-web يرسل التوكن في كل طلب", () => {
  const src = fs.readFileSync(new URL("auto-join-web.js", DIR), "utf8");
  assert.match(src, /'x-webapp-token': tokenOf\(\)/, "يجب إرسال الهيدر");
  assert.match(src, /function tokenOf\(\)/, "يجب وجود دالة التوكن");
});

test("③ tokenOf يقرأ ?token= ثم localStorage ثم window", () => {
  for (const f of ["auto-join-web.js", "my-msgs-web.js", "number-info-web.js"]) {
    const src = fs.readFileSync(new URL(f, DIR), "utf8");
    assert.match(src, /location\.search/, `${f}: يجب قراءة ?token=`);
    assert.match(src, /localStorage\.getItem\('fw_token'\)/, `${f}: يجب قراءة fw_token`);
    assert.match(src, /window\.TOKEN/, `${f}: يجب قراءة window.TOKEN`);
  }
});

test("④ auto-join يرسل الهيدر فعلياً عند التشغيل (محاكاة)", async () => {
  const code = fs.readFileSync(new URL("auto-join-web.js", DIR), "utf8");
  const sent = [];
  const ctx = {
    window: { TOKEN: "TOK123", addEventListener() { }, toast() { } },
    location: { search: "?token=TOK123", hash: "" },
    localStorage: { getItem: (k) => (k === "fw_token" ? "TOK123" : null), setItem() { } },
    URLSearchParams, JSON, Math, Date, String, Number, Array, Object, Boolean, RegExp, Error, Promise,
    console, setTimeout, clearTimeout,
    fetch: async (p, init) => {
      sent.push({ p, tok: init?.headers?.["x-webapp-token"] });
      return { ok: true, json: async () => ({ settings: {}, counts: {}, decision: {} }) };
    },
    document: { getElementById: () => null, querySelector: () => null, createElement: () => ({ style: {}, classList: { add() { }, remove() { } }, setAttribute() { }, appendChild() { }, addEventListener() { } }), addEventListener() { }, body: { appendChild() { } } },
  };
  ctx.window.document = ctx.document;
  ctx.window.location = ctx.location;
  ctx.window.localStorage = ctx.localStorage;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  new vm.Script(code).runInContext(ctx);
  const ui = ctx.window.AutoJoinUI;
  assert.ok(ui, "AutoJoinUI يجب أن يُعرّف");
  await ui.render({ innerHTML: "", querySelector: () => null });
  assert.ok(sent.length > 0, "يجب إرسال طلب على الأقل");
  assert.ok(sent.every((s) => s.tok === "TOK123"), "كل طلب يجب أن يحمل التوكن: " + JSON.stringify(sent));
});

test("⑤ لا توكن = لا يُرسل هيدر فارغ (المستخدم يرى سبباً واضحاً)", () => {
  const src = fs.readFileSync(new URL("auto-join-web.js", DIR), "utf8");
  // tokenOf تُرجع '' عند غياب المصادر، والطلب يذهب بلا توكن ⇒ guard يرد 401 برسالة واضحة
  assert.match(src, /return window\.TOKEN \|\| window\.WEB_TOKEN \|\| ''/);
});
