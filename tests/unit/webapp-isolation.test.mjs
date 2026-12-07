// tests/unit/webapp-isolation.test.mjs — [v8.80.0]
// كل مستخدم في البوت يرى بياناته فقط — لا يرى بيانات شخص آخر.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOT_EXTERNAL_DEPS_DIR = mkdtempSync(join(tmpdir(), "wauth-"));
const auth = await import("../../dist/webapp-auth.mjs");

const req = (o = {}) => ({ headers: {}, query: {}, ...o });

test("① بلا توكن ⇒ مرفوض (كان يفتح حساب المالك)", () => {
  assert.equal(auth.resolveUid(req()), null);
  assert.equal(auth.resolveUid(req({ query: { token: "" } })), null);
});

test("② توكن عشوائي ⇒ مرفوض", () => {
  assert.equal(auth.resolveUid(req({ query: { token: "xyz123" } })), null);
  assert.equal(auth.resolveUid(req({ query: { token: "a".repeat(32) } })), null, "hex وهمي كان يفتح حساب المالك");
});

test("③ من localhost بلا توكن ⇒ مرفوض (نفق Cloudflare يوصل كـ127.0.0.1)", () => {
  assert.equal(auth.resolveUid(req({ socket: { remoteAddress: "127.0.0.1" } })), null);
  assert.equal(auth.resolveUid(req({ ip: "::1" })), null);
});

test("④ هيدر x-forwarded-for لا يمنح ثقة", () => {
  assert.equal(auth.isLoopbackRequest(req({ headers: { "x-forwarded-for": "127.0.0.1" } })), false);
  assert.equal(auth.isLoopbackRequest(req({ headers: { "cf-connecting-ip": "127.0.0.1" } })), false);
});

test("⑤ كل مستخدم يرى نفسه فقط", () => {
  const a = auth.tokenForUser("1001");
  const b = auth.tokenForUser("1002");
  assert.equal(auth.resolveUid(req({ query: { token: a } })), "1001");
  assert.equal(auth.resolveUid(req({ query: { token: b } })), "1002");
  assert.notEqual(a, b);
});

test("⑥ لا يمكن انتحال هوية شخص آخر بإضافة uid في الطلب", () => {
  const a = auth.tokenForUser("2001");
  const r = auth.resolveUid(req({ query: { token: a, uid: "2002", userId: "2002", chatId: "2002" } }));
  assert.equal(r, "2001", "الهوية من التوكن فقط");
});

test("⑦ التوكن يعمل من هيدر x-webapp-token وBearer", () => {
  const t = auth.tokenForUser("3001");
  assert.equal(auth.resolveUid(req({ headers: { "x-webapp-token": t } })), "3001");
  assert.equal(auth.resolveUid(req({ headers: { authorization: `Bearer ${t}` } })), "3001");
});

test("⑧ إلغاء الوصول يمنع فوراً", () => {
  const t = auth.tokenForUser("4001");
  assert.equal(auth.resolveUid(req({ query: { token: t } })), "4001");
  auth.revokeWebappAccess("4001");
  assert.equal(auth.resolveUid(req({ query: { token: t } })), null);
});

test("⑨ وصول المالك مضمون عند الإقلاع (لا يُقفل خارج لوحته)", () => {
  const r = auth.ensureOwnerAccess();
  assert.equal(r.ok, true);
  assert.ok(r.token);
  assert.equal(auth.resolveUid(req({ query: { token: r.token } })), auth.ownerUid());
});

test("⑩ كل مسار بيانات يستخدم resolveUid أو guard", () => {
  const src = readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");
  // كل مسار /api/wa (صور ومحادثات) يجب أن يتحقق
  const lines = src.split("\n");
  const risky = [];
  lines.forEach((l, i) => {
    if (/app\.(get|post)\("\/api\/wa\//.test(l)) risky.push({ line: l, at: i });
  });
  assert.ok(risky.length > 0);
  for (const { line, at } of risky) {
    const name = line.match(/"([^"]+)"/)[1];
    // التحقق قد يكون على السطر نفسه أو في أول 6 أسطر من الدالة
    const window = lines.slice(at, at + 6).join("\n");
    const ok = /guard\(|Guard\(/.test(window) || /resolveUid\(req\)/.test(window);
    assert.ok(ok, `مسار غير محمي: ${name}`);
  }
});

test("⑪ لا مسار يقرأ uid من جسم الطلب", () => {
  const src = readFileSync(new URL("../../dist/webapp.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /req\.(body|query)\.(uid|userId|user)\b/);
});
