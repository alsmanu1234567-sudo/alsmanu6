#!/usr/bin/env node
// scripts/truecaller-selftest.mjs — [TRUECALLER v8.68.0]
// فحص حيّ من سطر الأوامر على سيرفرك: هل تصل الشبكة إلى تروكولر؟ هل النقاط صحيحة؟
//   node scripts/truecaller-selftest.mjs
//   node scripts/truecaller-selftest.mjs --send +249912345678   (يرسل رمزاً فعلياً)
import { selfTest, startTruecallerLogin, maskToken } from "../dist/lib/truecaller-client.mjs";

const args = process.argv.slice(2);
const sendIdx = args.indexOf("--send");
const number = sendIdx >= 0 ? args[sendIdx + 1] : "";

const mark = (ok) => (ok ? "✅" : "❌");
const result = await selfTest({});
console.log("\n🛰️  فحص تروكولر —", result.at);
console.log("النقاط:", result.base.account, "|", result.base.search);
console.log("السر:", result.base.clientSecret, "\n");
for (const step of result.steps) console.log(`${mark(step.ok)} ${step.name} — ${step.detail}`);
console.log("\nالنتيجة:", result.ok ? "✅ " : "❌ ", result.verdict, "\n");

if (number) {
  console.log("── محاولة إرسال رمز فعلي إلى", number, "──");
  const res = await startTruecallerLogin("cli-selftest", number, {});
  console.log(JSON.stringify({ ...res, token: res.token ? maskToken(res.token) : undefined }, null, 2));
  if (res.ok) console.log("\n➡️  أدخل الرمز من الواجهة: قسم رسائلي ← حساب تروكولر ← «تأكيد الرمز»\n");
}
process.exit(result.ok ? 0 : 1);
