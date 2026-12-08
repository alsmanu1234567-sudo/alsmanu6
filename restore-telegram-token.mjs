#!/usr/bin/env node
/**
 * استعادة توكن تيليجرام — v8.92.4
 *
 * السبب: v8.92.3 أخرجت data/telegram_token.json من git لحماية قنواتك،
 * فسحبُ التحديث حذف الملف من السيرفر. البوت سقط على توكن مدمج يعود
 * لبوت آخر (@gsguuje_bot) فبدا حياً وهو لا يقرأ رسائلك إطلاقاً.
 *
 * التشغيل:
 *   node restore-telegram-token.mjs 123456789:AAH...
 * أو بلا وسيط، فيقرأ من المتغيّر TELEGRAM_BOT_TOKEN.
 *
 * يتحقّق من التوكن عبر Telegram API قبل الحفظ، ويكتبه في ثلاثة مسارات.
 */
import { writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const RE = /^\d{8,12}:[\w-]{35,}$/;
const arg = String(process.argv[2] || process.env.TELEGRAM_BOT_TOKEN || "").trim();

if (!RE.test(arg)) {
  console.error("⛔ استخدم: node restore-telegram-token.mjs <TOKEN>");
  console.error("   الصيغة: 123456789:AAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx");
  process.exit(1);
}

console.log("🔍 أتحقق من التوكن عبر Telegram…");
let me = null;
try {
  const r = await fetch(`https://api.telegram.org/bot${arg}/getMe`, { signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (!j.ok) { console.error(`⛔ توكن مرفوض: ${j.description || "سبب غير معروف"}`); process.exit(1); }
  me = j.result;
} catch (e) {
  console.error(`⛔ تعذّر الاتصال بتيليجرام: ${e.message}`);
  process.exit(1);
}

console.log(`✅ التوكن صالح: @${me.username} (${me.first_name || ""})`);

const body = JSON.stringify({ token: arg, updatedAt: new Date().toISOString() }, null, 2);
const targets = [
  join(HERE, "data", "telegram_token.json"),
  join(HERE, "data", "telegram_token.json.bak"),
  join(HERE, "bot-data", "telegram_token.json"),
];
let wrote = 0;
for (const file of targets) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, body, "utf8");
    renameSync(tmp, file);
    wrote++;
    console.log(`  ✅ ${file.replace(HERE + "/", "")}`);
  } catch (e) {
    try { writeFileSync(file, body, "utf8"); wrote++; console.log(`  ✅ ${file} (بلا ذرّية)`); } catch { console.log(`  ❌ ${file}: ${e.message}`); }
    finally { try { if (existsSync(`${file}.tmp-${process.pid}`)) unlinkSync(`${file}.tmp-${process.pid}`); } catch { } }
  }
}

if (!wrote) { console.error("⛔ فشل الحفظ في كل المسارات — تحقّق من صلاحيات الكتابة."); process.exit(1); }
console.log(`\n✅ حُفظ في ${wrote} مسار. أعد تشغيل البوت:  node dist/index.mjs`);
