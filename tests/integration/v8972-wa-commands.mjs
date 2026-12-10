// tests/integration/v8972-wa-commands.test.mjs
// [v8.97.2] اختبار انحدار: أوامر المجموعات من واتساب لم تكن تُنفَّذ إطلاقاً.
//
// ⚠️ العطل الحقيقي الذي كلّف ساعات: `senderIsOwner: false` كان **ثابتاً في الكود**
// ⇒ مسار المالك معطّل تماماً. وكل أوامر المجموعات (.طرد .حذف .حماية …) تحتاج
// مشرفاً أو مالكاً ⇒ تُرفض دائماً بـ not-deputy. البوت يبدو شغّالاً ولا يردّ.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const guard = readFileSync(join(ROOT, "services/group-guard.mjs"), "utf8");
const pipe = readFileSync(join(ROOT, "engine/msg-pipeline.mjs"), "utf8");

const { authorize } = await import(join(ROOT, "dist/lib/deputy-admins.mjs"));
const parse = await import(join(ROOT, "services/group-guard.mjs"));

const U = "7428421245", G = "120363431863934959@g.us";

test("① senderIsOwner لم يبقَ ثابتاً على false", () => {
  // العطل الأصلي حرفياً: senderIsOwner: false,
  assert.doesNotMatch(guard, /senderIsOwner:\s*false/, "ما زال يُمرَّر false ثابتاً");
  assert.match(guard, /senderIsOwner:\s*_isOwnerNumber/, "لا يُمرَّر المتغيّر المحسوب");
});

test("② fromMe يعني مالكاً دائماً (LID و participant الفارغ)", () => {
  assert.match(guard, /if \(message\?\.key\?\.fromMe\) return true;/, "fromMe لا يُعتبر مالكاً");
});

test("③ المالك يمرّ في كل أوامر المجموعات", () => {
  for (const key of ["kick", "delete", "mute", "warn", "deputy-add", "deputy-remove"]) {
    const v = authorize({ userId: U, groupJid: G, senderJid: "249114375739@s.whatsapp.net", senderIsOwner: true, commandKey: key });
    assert.equal(v.allowed, true, `المالك رُفض في ${key}`);
  }
});

test("④ عضو عادي لا يطرد ولا يحذف ولا يعيّن نواباً", () => {
  for (const key of ["kick", "delete", "mute", "deputy-add"]) {
    const v = authorize({ userId: U, groupJid: G, senderJid: "249999999999@s.whatsapp.net", commandKey: key });
    assert.equal(v.allowed, false, `عضو عادي سُمح له بـ ${key}`);
  }
});

test("⑤ المرسل يُستنتج من السوكت عند غياب participant", () => {
  assert.match(guard, /_senderRaw\s*=\s*sock\?\.user\?\.id/, "لا استنتاج للمرسل من السوكت");
  assert.match(guard, /let senderIsAdmin = false/, "لا معالجة آمنة للإدارة");
});

test("⑥ مراقبة صمت السوكت موجودة (كانت تغطي العطل تماماً)", () => {
  assert.match(pipe, /_lastMsgAt/, "لا تتبّع لآخر رسالة");
  assert.match(pipe, /WA-SILENT/, "لا إعلان عن الصمت");
  assert.match(pipe, /_lastMsgAt = Date\.now\(\);/, "لا تحديث عند وصول رسالة");
  assert.match(pipe, /silentSocket/, "لا علم صمت في الإحصاءات");
});

test("⑦ لا تُقطع الجلسة تلقائياً بسبب الصمت (قرار متعمّد)", () => {
  // الإعلان فقط، لا onSocketSilent — لأن المجموعات قد تكون هادئة فعلاً
  const start = pipe.lastIndexOf("if (state === 1) {", pipe.indexOf("WA-SILENT"));
  const block = pipe.slice(start, pipe.indexOf("WA-SILENT") + 500);
  assert.doesNotMatch(block, /onSocketSilent\(\)/, "يقطع الجلسة عند الصمت — خطر");
});

test("⑧ حرس المجموعات يصفي append لكن لا يرفضه كلياً", () => {
  // التصحيح (v8.97.7): الرفض الكامل لـ append كان يُعطّل أوامر المالك.
  // القاعدة الصحيحة: notify = الكل · append = fromMe فقط
  assert.match(guard, /const _evType = event\?\.type \|\| "notify";/);
  assert.match(guard, /_hasOwn = _msgs\.some/);
  assert.doesNotMatch(guard, /if \(_evType !== "notify"\) return;/, "رفض كلي => خطأ");
});

test("⑨ أمر .فحص للتشخيص الذاتي من داخل واتساب", () => {
  assert.match(guard, /key: "selfcheck"/);
  assert.match(guard, /case "selfcheck"/);
  const { parseCommand } = parse;
  assert.deepEqual(parseCommand(".فحص"), { key: "selfcheck", rest: "" });
  assert.deepEqual(parseCommand(".تشخيص"), { key: "selfcheck", rest: "" });
});

test("⑩ .فحص متاح للجميع (المالك والعضو العادي)", () => {
  for (const owner of [true, false]) {
    const v = authorize({ userId: U, groupJid: G, senderJid: "249999999999@s.whatsapp.net", senderIsOwner: owner, commandKey: "selfcheck" });
    assert.equal(v.allowed, true, `رفض selfcheck (owner=${owner})`);
  }
});

test("⑪ الإصدار ظاهر في التشخيص (كان غائباً فأضعنا جولة)", () => {
  const idx = readFileSync(join(ROOT, "dist/index.mjs"), "utf8");
  assert.match(idx, /bot: \{ version:/, "لا إصدار في تشخيص السيرفر");
});

test("⑫ رسالة المالك بوسم append تُنفَّذ (الجذر الحقيقي v8.97.6)", () => {
  // واتساب يوسم أحياناً رسائل جديدة من الحساب نفسه بـ append ⇒ كانت تُتجاهل
  assert.match(pipe, /_ownFromMe/, "لا التقاط لرسائل المالك في append");
  assert.match(pipe, /_hasFreshOwn/, "لا شرط لقبولها");
  assert.match(pipe, /isOwnCommand/, "لا تمرير لأوامر المالك");
  assert.match(pipe, /ownFromAppend/, "لا عدّاد");
});

test("⑬ append من شخص آخر لا يُنفَّذ (حماية)", () => {
  // يجب ألا يُقبل كل append — فقط fromMe
  assert.match(pipe, /m\?\.key\?\.fromMe === true/, "الشرط لا يقيّد on fromMe");
});

test("⑭ group-guard يقبل append من المالك (تصحيح خطأ v8.97.3)", () => {
  // كنت كتبت «أوامر المالك دائماً notify» — غير صحيح
  assert.doesNotMatch(guard, /if \(_evType !== "notify"\) return;/,
    "ما زال يرفض كل append — سيُعطّل أوامر المالك");
  assert.match(guard, /_hasOwn = _msgs\.some/);
  assert.match(guard, /if \(_evType !== "notify" && !_hasOwn\) return;/);
  assert.match(guard, /message\?\.key\?\.fromMe !== true\) continue;/);
});

test("⑮ منع تنفيذ الأمر مرتين عند إعادة إرسال الحدث", () => {
  // commands تجاوزت received بـ131% ⇒ واتساب يعيد الأحداث после إعادة الربط
  assert.match(guard, /_recentCommands/);
  assert.match(guard, /10 \* 60 \* 1000/);
});
