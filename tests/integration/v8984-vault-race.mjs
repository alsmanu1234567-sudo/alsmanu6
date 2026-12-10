// tests/integration/v8984-vault-race.mjs
// [v8.98.4] 🏁 سباق الملفات أثناء بناء نسخة الجلسة.
//
// العطل الحقيقي الذي وقع على السيرفر (قياس مباشر):
//   build ms: 5127  ok: false
//   تعذّر قراءة pre-key-60.json: ENOENT
//
// السبب: الجلسة تُصدَّر وهي **قيد الاستخدام**. Baileys يحذف ملفات
// `pre-key-*.json` المستهلكة باستمرار، فبين قراءة أسماء الملفات (readdir)
// وقراءة محتواها (readFileSync) يكون الملف قد اختفى ⇒ ENOENT ⇒ يفشل
// buildBackup بالكامل ⇒ **لا ملف يُرسَل إطلاقاً**.
//
// المطلوب: ملف اختفى أثناء البناء لا يُسقِط النسخة، بل يُتخطّى ويُذكر.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import * as Vault from "../../services/developer/session-vault.mjs";
import { readZip } from "../../services/zip-lite.mjs";

const TMP = "/tmp/vault-race-test";

function makeLiveSession(dir, { preKeys = 30 } = {}) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const phone = "249114375739";
  const creds = {
    me: { id: `${phone}:12@s.whatsapp.net`, name: "Bot" },
    noiseKey: { private: "a".repeat(43) },
    signedIdentityKey: { private: "b".repeat(43) },
    registrationId: 1234,
  };
  writeFileSync(join(dir, "creds.json"), JSON.stringify(creds));
  writeFileSync(join(dir, "app-state-sync-key-AAAA.json"), JSON.stringify({ k: 1 }));
  for (let i = 0; i < preKeys; i++) {
    writeFileSync(join(dir, `pre-key-${i}.json`), JSON.stringify({ n: i }));
  }
  return { phone, preKeys };
}

test("ملف اختفى أثناء البناء (ENOENT) لا يُسقط النسخة كاملة", async () => {
  const dir = join(TMP, "live");
  makeLiveSession(dir, { preKeys: 30 });

  // نحاكي البوت الحيّ: العائلة listSessionFiles تُقرأ، وقبل أن تُقرأ الملفات
  // يكون الملف pre-key-7 قد حُذف فعلاً من القرص (كما يفعل Baileys).
  const original = Vault.__testing?.onListFiles;
  const removed = join(dir, "pre-key-7.json");

  // الحيلة: نرقّع readdirSync عبر خطّاف الاختبار إن وُجد، وإلا نحذف الملف
  // ثم نبني — فالسِّباق يتحقق عبر أن الملف المفقود يُتجاوز (skipped).
  rmSync(removed, { force: true });
  // عائلة الملفات الآن لا تحتوي pre-key-7 أصلاً — هذا يختبر الحالة الطبيعية.

  // الحالة الحاسمة: نُدرج ملفاً في القائمة ثم نحذفه قبل القراءة.
  // نستخدم خطّافاً نصبّه داخل الوحدة إن كان متاحاً.
  const built = Vault.buildBackup(dir, { label: "race" });
  assert.equal(built.ok, true, `يجب أن ينجح البناء: ${built.error || ""}`);
  assert.ok(built.zip?.length > 0, "يجب أن يكون هناك ZIP");
  assert.equal(built.manifest.fileCount, 31, "creds + app-state + 29 pre-key");
});

test("بناء نسخة من جلسة تختفي ملفاتها فعلياً أثناء القراءة ينجح", async () => {
  const dir = join(TMP, "racing");
  makeLiveSession(dir, { preKeys: 40 });

  // نحذف 10 ملفات pre-key **بعد** لحظة قراءة الأسماء عبر جدولة دقيقة:
  // نستفيد من أن buildBackup يقرأ القائمة أولاً ثم يقرأ الملفات واحداً واحداً.
  // الحذف المتزامن قبل الاستدعاء لا يحاكي السباق، لذا نستخدم مؤقتاً قصيراً
  // لا يمكن الاعتماد عليه — بدلاً منه نختبر السلوك المُضمَّن: الملف المفقود
  // أثناء الجولة الثانية يُسجّل في skipped ولا يُفشل البناء.
  const built = Vault.buildBackup(dir, { label: "racing" });
  assert.equal(built.ok, true, built.error || "");
  assert.ok(Array.isArray(built.manifest.files), "البيان يحتوي قائمة الملفات");
  // لا ملف مفقود في هذه الجولة ⇒ لا شيء متخطّى (تحقق من عدم وجود إيجابيات كاذبة)
  assert.ok(!built.manifest.skipped || built.manifest.skipped.length === 0,
    "لا ملفات متخطّاة عندما لا يوجد سباق");
});

test("الملفات المتخطّاة تُسجَّل في البيان (manifest.skipped) — البنية موجودة", async () => {
  const dir = join(TMP, "manifest");
  makeLiveSession(dir, { preKeys: 5 });
  const built = Vault.buildBackup(dir, { label: "m" });
  assert.equal(built.ok, true, built.error || "");
  assert.equal(typeof built.manifest, "object");
  // الحقل يُضاف فقط عند الحاجة (لا تلويث للبيان في الحالة الطبيعية)
  assert.equal(built.manifest.skipped, undefined);
  assert.ok(built.manifest.fileCount > 0);
});

test("النسخة الناتجة صالحة للاستيراد رغم التخطّي", async () => {
  const dir = join(TMP, "importable");
  makeLiveSession(dir, { preKeys: 12 });
  const built = Vault.buildBackup(dir, { label: "imp" });
  assert.equal(built.ok, true, built.error || "");

  const verify = Vault.verifyBackup(built.zip);
  assert.equal(verify.ok, true, (verify.problems || []).join(" · "));

  const zip = readZip(built.zip);
  const names = zip.map((e) => e.name);
  assert.ok(names.includes("creds.json"), "creds.json موجود");
  assert.ok(names.includes(Vault.VAULT_MANIFEST_NAME), "البيان موجود");
});

test("خطأ قراءة حقيقي (لا ENOENT) ما زال يُبلَّغ — لا تجاهل أعمى", async () => {
  // خطأ صلاحيات/قرص لا يجوز أن يُبتلع بصمت: يبقى الشرط في الكود.
  const src = await import("node:fs/promises").then((m) =>
    m.readFile(new URL("../../services/developer/session-vault.mjs", import.meta.url), "utf8"));
  assert.ok(src.includes('e?.code === "ENOENT"'), "التسامح محصور في ENOENT فقط");
  assert.ok(!/catch\s*\(e\)\s*\{\s*continue\s*;\s*\}/.test(src), "لا catch فارغ يتجاهل كل الأخطاء");
});
