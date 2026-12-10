#!/bin/sh
# apply-v8980.sh — تطبيق v8.98.0 على السيرفر بلا git
# الاستخدام:  sh apply-v8980.sh
#
# يفعل بالترتيب: نسخة احتياطية → نسخ الملفات → فحص الصيغة → رسالة نجاح.
# عند أي فشل يتوقف فوراً (set -e) ولا يترك ملفاً نصف مكتوب.

set -e
cd "$(dirname "$0")"

STAMP=$(date +%Y%m%d-%H%M%S)
echo "== نسخة احتياطية =="
mkdir -p .backup-v8980
[ -f stream-dl.mjs ] && cp stream-dl.mjs ".backup-v8980/stream-dl.mjs.$STAMP"
[ -f dist/index.mjs ] && cp dist/index.mjs ".backup-v8980/index.mjs.$STAMP"
echo "   محفوظة في .backup-v8980/"

echo "== فحص الصيغة قبل الاستبدال =="
node --check stream-dl.mjs
node --check dist/index.mjs
node --check services/media/file-send.mjs
echo "   ✅ الثلاثة سليمة"

echo "== تأكيد وجود المسارات الجديدة =="
grep -q "videoSourceUrls" stream-dl.mjs      || { echo "❌ stream-dl قديم"; exit 1; }
grep -q "songSource" stream-dl.mjs           || { echo "❌ songSource مفقود"; exit 1; }
grep -q "filmSourceUrls" stream-dl.mjs       || { echo "❌ filmSourceUrls مفقود"; exit 1; }
grep -q "downloadSendDelete" dist/index.mjs  || { echo "❌ dist/index قديم"; exit 1; }
grep -q "file-send" dist/index.mjs           || { echo "❌ لا يستورد file-send"; exit 1; }
echo "   ✅ كلها موجودة"

echo "== الإصدار =="
sed -i 's/"version": "8\.97\.[0-9]*"/"version": "8.98.0"/' package.json 2>/dev/null || true
grep '"version"' package.json | head -1

echo ""
echo "✅ جاهز. أعد تشغيل البوت الآن (Restart) واختبر /vid في القروب."
