// tests/unit/reply-runascommand-optin.test.mjs — [v8.83.0]
// المفتاح في إعدادات الرد نفسه: افتراضيه false، ويُحفظ ويظهر في الواجهة.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const web = fs.readFileSync(new URL("../../public/auto-replies.js", import.meta.url), "utf8");
const api = fs.readFileSync(new URL("../../dist/auto-reply-web.mjs", import.meta.url), "utf8");
const idx = fs.readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");

test("① الزر موجود في نموذج تحرير الرد", () => {
  assert.match(web, /id="arRunCmd"/, "خانة الاختيار يجب أن توجد");
  assert.match(web, /تشغيل الأوامر من هذا الرد/, "نص واضح للمستخدم");
});

test("② الزر مُعلَّم من قيمة الرد المحفوظة", () => {
  assert.match(web, /\$\{editing\.runAsCommand\?'checked':''\}/, "يعكس الحالة المحفوظة");
});

test("③ القيمة تُرسل مع الحفظ", () => {
  assert.match(web, /runAsCommand:Boolean\(\$\('arRunCmd'\)\?\.checked\)/, "تُرسل في payload");
});

test("④ الخادم يحفظ الحقل (لا يُهمل)", () => {
  assert.match(api, /runAsCommand: input\.runAsCommand === true/, "validateWebReply يحفظه");
});

test("⑤ الافتراضي false — لا تنفيذ تلقائي", () => {
  assert.match(idx, /runAsCommand: \{ type: Boolean, default: false \}/, "المخطط افتراضيه false");
});

test("⑥ التنفيذ مشروط بعلم الرد", () => {
  assert.match(idx, /if \(!r2\?\.runAsCommand\)/, "بلا علم ⇒ إرسال نص فقط");
  assert.match(idx, /rule: stepRule/, "خطوات تمرّر قاعدتها");
  assert.match(idx, /answer, rule \}/, "الأزرار الرئيسية تمرّر قاعدتها");
});

test("⑦ النص التوضيحي يذكر أمثلة أوامر", () => {
  assert.match(web, /\/mg/, "مثال /mg");
  assert.match(web, /تشغيل الحماية/, "مثال أمر مجموعة");
});

test("⑧ الإعداد القديم (بلا الحقل) لا يتغيّر سلوكه", () => {
  // rule بلا runAsCommand ⇒ الحارس في المحرك يرفض التنفيذ
  assert.match(fs.readFileSync(new URL("../../services/reply-command-exec.mjs", import.meta.url), "utf8"),
    /if \(rule && rule\.runAsCommand !== true\) return \{ ok: false, executed: false, reason: 'disabled-by-rule' \}/);
});
