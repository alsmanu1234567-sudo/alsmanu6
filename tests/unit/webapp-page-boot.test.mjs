// tests/unit/webapp-page-boot.test.mjs — [v8.82.1]
// الصفحة تُخدَّم بلا أخطاء نحوية، وكل الدوال معرّفة (لا «جارٍ التحميل» أبدي).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");

/** يستخرج HTML_PAGE ويفكّ هروب template literal تماماً كما يفعل JS. */
function servedHtml() {
  const OPEN = "const HTML_PAGE = `";
  const at = src.indexOf(OPEN);
  const body = src.slice(at + OPEN.length, src.lastIndexOf("`"));
  let out = "", i = 0;
  while (i < body.length) {
    if (body[i] === "\\") {
      const n = body[i + 1];
      out += n === "`" ? "`" : n === "$" ? "$" : n === "\\" ? "\\" : n === "n" ? "\n" : n;
      i += 2; continue;
    }
    out += body[i]; i++;
  }
  return out;
}

function pageScripts(html) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}

test("① JS الصفحة المُخدَّمة يمرّ التحليل النحوي", () => {
  const js = pageScripts(servedHtml()).join("\n;\n");
  assert.ok(js.length > 50000, "الصفحة كبيرة كما هي");
  assert.doesNotThrow(() => new vm.Script(js), "JS الصفحة يجب أن يُحلَّل بلا خطأ");
});

test("② لا يوجد onclick=' داخل سلسلة JS (السبب الجذري للعطل)", () => {
  const html = servedHtml();
  const bad = [];
  html.split("\n").forEach((l, i) => {
    if (/onclick=\\*'/.test(l)) bad.push(i + 1 + ": " + l.trim().slice(0, 80));
  });
  assert.deepEqual(bad, [], "كل onclick يجب أن يستخدم &quot; لا \\'");
});

test("③ كل onclick يستخدم &quot; أو بقيمة ثابتة", () => {
  const html = servedHtml();
  const bad = [];
  for (const m of html.matchAll(/onclick="([^"]*)"/g)) {
    const v = m[1];
    // يجب ألا يحتوي على ' غير مهروب يفتح سلسلة JS مكسورة
    if (/(^|[^\w])\('[^']*$/.test(v) && !v.includes("&quot;")) bad.push(v.slice(0, 60));
  }
  assert.ok(bad.length === 0, "وجدت: " + bad.slice(0, 3).join(" | "));
});

test("④ الدوال التي تعتمد عليها التبويبات كلها معرّفة", () => {
  const js = pageScripts(servedHtml()).join("\n;\n");
  const script = new vm.Script(js + "\n;globalThis.__T=1;");
  const ctx = {
    document: { getElementById: () => ({ addEventListener() {}, style: {}, classList: { add() {}, remove() {} }, textContent: "", innerHTML: "", value: "" }), querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, createElement: () => ({ style: {}, addEventListener() {} }), body: { appendChild() {} }, hidden: false },
    window: {}, location: { hash: "#T" }, localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => ({ ok: true, text: async () => "{}" }),
    setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, console,
    URLSearchParams, URL, Promise, JSON, Math, Date, String, Number, Array, Object, Boolean, RegExp, Error,
    Telegram: { WebApp: {} }, navigator: { userAgent: "node" },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  script.runInNewContext(ctx);
  for (const f of ["esc", "renderRules", "load", "selectTab", "openRuleSheet", "cloneRule", "pickAll", "addChannel", "api"]) {
    assert.equal(typeof ctx[f], "function", `الدالة ${f} غير معرّفة`);
  }
});

test("⑤ لا «\\'» متبقٍّ في منطقة HTML_PAGE", () => {
  const OPEN = "const HTML_PAGE = `";
  const at = src.indexOf(OPEN);
  const region = src.slice(at, src.lastIndexOf("`"));
  const BS = String.fromCharCode(92);
  assert.equal(region.split(BS + "'").length - 1, 0, "بقايا \\' تُنتج JS مكسوراً");
});

test("⑥ احتياط: قاعدة بلا sources لا تُسقط الصفحة", () => {
  assert.match(src, /\(r\.sources \|\| \[\]\)\.length/, "يجب وجود حماية (r.sources || [])");
});
