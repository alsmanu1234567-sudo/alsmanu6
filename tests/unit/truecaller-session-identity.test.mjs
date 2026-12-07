// tests/unit/truecaller-session-identity.test.mjs — [v8.75.0]
// السبب الجذري لفشل «لا يوجد اسم»: الويب يحفظ الجلسة بمعرّف، والبوت يسأل بمعرّف آخر.
// + ملفات تروكولر الاختبارية (توقيع ".test") كانت تُختار كجلسة صالحة.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const DIR = join(tmpdir(), `tc-identity-${Date.now()}`);
process.env.BOT_DATA_DIR = DIR;
const TC = await import(`../../dist/lib/truecaller-client.mjs?dir=${Date.now()}`);
const { resolveTruecallerSession, truecallerSearch, setTruecallerToken, markCurrentSession } = TC;

// توكن حقيقي الشكل (توقيع 43 محرفاً)
const JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400, token: "a1w0i-real", name: "Real" })).toString("base64url")}.${"A".repeat(43)}`;
// توكن اختباري — توقيعه ".test" كما في اختبارات سابقة
const FAKE = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400, token: "fake" })).toString("base64url")}.test`;

mkdirSync(join(DIR, "truecaller"), { recursive: true });

test("ملف اختباري بتوقيع .test لا يُختار كجلسة", () => {
  writeFileSync(join(DIR, "truecaller", "ws3-123.json"), JSON.stringify({ token: FAKE, phone: "", linkedAt: Date.now() }));
  const r = resolveTruecallerSession("someone");
  assert.notEqual(r.resolvedFrom, "ws3-123");
  assert.equal(r.state.token, ""); // لا جلسة صالحة ⇒ فارغة، لا وهمية
});

test("جلسة بتوقيع حقيقي تُختار لأي معرّف (ربط الويب ≠ معرّف البوت)", () => {
  writeFileSync(join(DIR, "truecaller", "web-owner.json"), JSON.stringify({ token: JWT, phone: "+249960506662", linkedAt: Date.now() }));
  const r = resolveTruecallerSession("249114375739");
  assert.equal(r.state.token, JWT);
  assert.equal(r.fallback, true);
  assert.equal(r.resolvedFrom, "web-owner");
});

test("المعرّف المطابق يُقدَّم على البديل", () => {
  setTruecallerToken("exact-user", JWT, { phone: "+249111111111" });
  const r = resolveTruecallerSession("exact-user");
  assert.equal(r.fallback, false);
  assert.equal(r.resolvedFrom, "exact-user");
});

test("مؤشّر الجلسة الحالية يُقرأ أولاً", () => {
  setTruecallerToken("second-uid", JWT, { phone: "+249222222222" });
  markCurrentSession("second-uid");
  const r = resolveTruecallerSession("unknown-id");
  assert.equal(r.resolvedFrom, "second-uid");
  assert.equal(r.pointed, true);
});

test("البحث يعمل بمعرّف البوت رغم أن الجلسة باسم آخر", async () => {
  const res = await truecallerSearch("bot-user", "+249114375739", {
    iso: "SD",
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ name: "السماني حاج موسئ" }) }),
  });
  assert.equal(res.found, true);
  assert.equal(res.name, "السماني حاج موسئ");
  assert.ok(res.sessionFrom, "يجب بيان الجلسة المستخدمة");
});

test("تنظيف", () => {
  if (existsSync(DIR)) rmSync(DIR, { recursive: true, force: true });
  assert.ok(true);
});
