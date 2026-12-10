// tests/integration/v8978-session-vault.mjs
// [v8.97.8] 📦 خزنة الجلسات — الاختبارات التي تمنع «كسر الجلسة» من العودة.
//
// كل حالة تمثّل عطلاً حقيقياً وقع فعلاً:
//   ① «الجلسة م بتجي»  ← كان readZip يقبل أرشيفاً تالفاً بصمت
//   ② حذف الجلسة قبل التحقق ← importSessionFile القديم
//   ③ ضياع النسخة بعد الاسترداد
//   ④ مساس بيانات المستخدم
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readdirSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";

import * as Vault from "../../services/developer/session-vault.mjs";
import { createZip, readZip } from "../../services/zip-lite.mjs";

const TMP = "/tmp/vault-test";

function makeSession(dir, { phone = "249114375739", preKeys = 20, sessions = 5, full = true } = {}) {
  mkdirSync(dir, { recursive: true });
  const creds = { me: { id: `${phone}:12@s.whatsapp.net`, name: "Bot" } };
  if (full) {
    creds.noiseKey = { private: "a".repeat(43) };
    creds.signedIdentityKey = { private: "b".repeat(43) };
  }
  writeFileSync(join(dir, "creds.json"), JSON.stringify(creds));
  for (let i = 1; i <= preKeys; i += 1) writeFileSync(join(dir, `pre-key-${i}.json`), JSON.stringify({ private: `k${i}` }));
  for (let i = 0; i < sessions; i += 1) writeFileSync(join(dir, `session-${i}.0.json`), JSON.stringify({ r: `s${i}` }));
  writeFileSync(join(dir, "app-state-sync-key-AAAA.json"), JSON.stringify({ k: "z" }));
  return dir;
}

function fresh(name) {
  const dir = join(TMP, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

test("① fuzz: تلف بايت واحد في أي موضع بالبيانات يُرفض — لا تمريرة صامتة", () => {
  const src = fresh("fuzz");
  makeSession(src);
  const zip = Vault.buildBackup(src).zip;
  const orig = readZip(zip);
  let silent = 0;
  for (let off = 0; off < zip.length; off += 1) {
    const mutated = Buffer.from(zip);
    mutated[off] ^= 0xff;
    let out;
    try { out = readZip(mutated); } catch { continue; }
    const identical = out.length === orig.length
      && out.every((e, i) => e.name === orig[i].name && e.data.equals(orig[i].data));
    if (!identical) silent += 1;
  }
  assert.equal(silent, 0, `يوجد ${silent} تلف يمرّ بصمت — هذا سبب «الجلسة م بتجي»`);
});

test("② التلف في بيانات ملف يُرفض من verifyBackup", () => {
  const src = fresh("tamper");
  makeSession(src);
  const built = Vault.buildBackup(src);
  // خرّب بايتاً داخل جسم ملف (بعد رأس محلي)
  const idx = built.zip.findIndex((_, i) => i > 60 && built.zip.readUInt32LE(i) === 0x04034b50);
  const bad = Buffer.from(built.zip);
  bad[idx + 45] ^= 0xff;
  const v = Vault.verifyBackup(bad);
  assert.equal(v.ok, false, "أرشيف تالف قُبل");
  assert.ok(v.problems.length > 0);
});

test("③ النسخة الكاملة تشمل كل الملفات وبياناً ببصمات", () => {
  const src = fresh("full");
  makeSession(src);
  const built = Vault.buildBackup(src, { label: "اختبار" });
  assert.equal(built.ok, true);
  const onDisk = Vault.listSessionFiles(src).length;
  assert.equal(built.manifest.fileCount, onDisk, "النسخة ليست كاملة");
  assert.equal(built.inspect.phone, "249114375739");
  const v = Vault.verifyBackup(built.zip);
  assert.equal(v.ok, true);
  assert.equal(v.manifest.phone, "249114375739");
});

test("④ الاسترداد يعيد الجلسة ولا يحذف بيانات المستخدم", () => {
  const root = fresh("restore-root");
  const data = fresh("restore-data");
  const key = "u_249114375739";
  const target = makeSession(join(root, key));
  mkdirSync(join(data, "users"), { recursive: true });
  writeFileSync(join(data, "users", "u1.json"), '{"replies":42}');
  const before = readFileSync(join(data, "users", "u1.json"), "utf8");

  const built = Vault.buildBackup(target);
  rmSync(join(target, "creds.json")); // «جلسة ميتة»
  assert.equal(Vault.inspectSession(target).ok, false);

  const staging = join(root, `.staging-${key}-1`);
  const staged = Vault.restoreToStaging(built.zip, staging);
  assert.equal(staged.ok, true);
  const installed = Vault.installFromStaging(staging, target, { quarantineRoot: join(root, "..", "_dead_sessions") });
  assert.equal(installed.ok, true, "الاسترداد فشل");
  assert.equal(Vault.inspectSession(target).ok, true);
  assert.equal(readFileSync(join(data, "users", "u1.json"), "utf8"), before, "بيانات المستخدم تغيّرت");
  assert.ok(installed.quarantined, "الجلسة السابقة لم تُحفظ — حُذفت");
});

test("⑤ النسخة تبقى صالحة وقابلة لإعادة الاستخدام", () => {
  const root = fresh("reuse");
  const key = "u_249114375739";
  const target = makeSession(join(root, key));
  const built = Vault.buildBackup(target);
  const saved = Vault.saveBackupToDisk(root, built.zip, { sessionKey: key, phone: built.inspect.phone });
  assert.equal(saved.ok, true);
  const bytes1 = readFileSync(saved.file);

  for (let round = 0; round < 3; round += 1) {
    const staging = join(root, `.staging-${key}-${round}`);
    const staged = Vault.restoreToStaging(bytes1, staging);
    assert.equal(staged.ok, true, `استرداد رقم ${round + 1} فشل`);
    Vault.installFromStaging(staging, target, { quarantineRoot: join(root, "..", "_dead_sessions") });
    assert.equal(existsSync(saved.file), true, "النسخة حُذفت بعد الاسترداد");
  }
  assert.equal(Vault.verifyBackup(readFileSync(saved.file)).ok, true);
});

test("⑥ أرشيف تالف لا يُنتج أي كتابة إطلاقاً", () => {
  const root = fresh("noop");
  const key = "u_249114375739";
  const target = makeSession(join(root, key));
  const built = Vault.buildBackup(target);
  const bad = Buffer.from(built.zip);
  bad[Math.floor(bad.length * 0.6)] ^= 0xff;
  const before = readdirSync(target).length;

  const staging = join(root, ".staging-bad");
  const staged = Vault.restoreToStaging(bad, staging);
  assert.equal(staged.ok, false);
  assert.equal(existsSync(staging), false, "بقيت ملفات مؤقتة");
  assert.equal(readdirSync(target).length, before, "الجلسة الحالية تغيّرت");
});

test("⑦ جلسة ناقصة المفاتيح تُقبل مع تحذير لا كخطأ قاتل", () => {
  const src = makeSession(fresh("warnonly"), { full: false });
  const insp = Vault.inspectSession(src);
  assert.equal(insp.ok, true, "جلسة قابلة للاستخدام رُفضت — يعيد عطل «الجلسة م بتجي»");
  assert.ok(insp.warnings.length > 0, "لم يُنبَّه عن المفاتيح الناقصة");
});

test("⑧ جلسة بلا creds لا تُنسخ", () => {
  const src = fresh("nocreds");
  writeFileSync(join(src, "pre-key-1.json"), "{}");
  const built = Vault.buildBackup(src);
  assert.equal(built.ok, false);
});

test("⑨ zip-slip: اسم فيه ../ لا يكتب خارج الهدف", () => {
  const zip = createZip([
    { name: "../escape.json", data: Buffer.from("{}") },
    { name: "creds.json", data: Buffer.from(JSON.stringify({ me: { id: "249114375739:1@s.whatsapp.net" } })) },
    { name: "_vault-manifest.json", data: Buffer.from(JSON.stringify({ files: [], fileCount: 0, phone: "249114375739" })) },
  ]);
  const out = join(TMP, "slip");
  rmSync(out, { recursive: true, force: true });
  const r = Vault.restoreToStaging(zip, out);
  assert.equal(existsSync(join(TMP, "escape.json")), false, "كتب خارج المجلد!");
  assert.ok(r === null || typeof r === "object");
});

test("⑩ createZip ينتج أرشيفاً يقرأه readZip بلا فقد", () => {
  const files = [
    { name: "creds.json", data: Buffer.from('{"me":{"id":"249114375739:1@s.whatsapp.net"}}') },
    { name: "pre-key-1.json", data: Buffer.from('{"private":"x"}') },
    { name: "nested/session-1.0.json", data: Buffer.from('{"r":"y"}') },
  ];
  const zip = createZip(files);
  const back = readZip(zip);
  assert.equal(back.length, files.length);
  for (const f of files) {
    const got = back.find((b) => b.name === f.name);
    assert.ok(got, `فُقد ${f.name}`);
    assert.equal(got.data.equals(f.data), true);
  }
});
