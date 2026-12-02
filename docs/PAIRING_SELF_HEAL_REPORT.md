# تقرير إصلاح دورة حياة pairing (self-heal)

تاريخ التحقق: 2026-11-28 · الفرع: `main`

## ما كان مكسوراً

1. **`patchMyMsgs` كان يحذف دوالاً كاملة عند كل تشغيل.**
   الفرع `else` (الباندل الذي يحتوي الدالة أصلاً) كان يستخدم:
   ```js
   /export function normalizeWhatsAppPairingCode\(raw\) \{[\s\S]*?\n\}/
   ```
   بعد أول تشغيل تصبح الدالة سطراً واحداً بلا `\n}` داخلها، فيمتد المطابقة إلى **أول `}` في بداية سطر** بعدها، أي نهاية الدالة التالية. النتيجة: حذف `saveMyMsgsSettingsForNumber` ثم `commandValue` … إلخ، نحو 54 سطراً كل تشغيل، مع بقاء الاستدعاءات ⇒ `ReferenceError` عند الاستخدام وفشل تحميل `my-msgs-web.mjs` الذي يستورد الدالة المحذوفة.
   الإصلاح: المطابقة صارت مشروطة بالصيغة متعددة الأسطر `\{\n[\s\S]*?\n\}`, فلا تُطبَّق على الصيغة المختصرة، والترقيع أصبح idempotent (بايت‑مطابق بعد التشغيل الأول).

2. **الباندل الذي يحمل marker قديماً كان يُرقّع جزئياً.**
   `upgradeMarkedIndex` كان يعالج singleton/alias/readiness helper فقط، ويترك:
   - انتظار إشارة qr المهبِل (`_pairReady` + 20 ثانية) بدل `waitForSocketOpen` الحقيقي،
   - `_mmMod.setDeps` بلا `startPairingSession` (تيليجرام على مسار قديم)،
   - `createMyMsgsWebService` بلا `startPairingSession` (الويب بلا جلسة موحدة).
   الإصلاح: دالة مشتركة `applyOwnershipFixes` تُطبَّق في مساري `patchIndex` و`upgradeMarkedIndex`.

3. **توقيع `createMyMsgsWebService` في HEAD هو `{getUser,inMemoryDB,metaAiImage=null,pairingCode=null}`.**
   الاستبدال النصي الجامد لم يطابق، فبقي `startPairingSession` غير معرَّف داخل `pairing()` ⇒ «مسار جلسة الربط الموحد غير متاح لهذا الحساب».
   الإصلاح: تطبيع التوقيع عبر regex يضيف `metaAiImage=null` و`startPairingSession=null` إن غابا ويحفظ بقية الخصائص.

## التحقق المنفَّذ

| الخطوة | النتيجة |
|---|---|
| ترقيع نسخة `git show HEAD:dist/index.mjs` (باندل بـmarker قديم) | `{ changed: true }` ثم `node --check` ناجح |
| مقارنة ناتج الترقيع بالباندل المعتمد | لا فرق وظيفي؛ الفروق تعليقات/تنسيق فقط (28 سطراً) |
| `node bootstrap/index.mjs --check-only` على شجرة سليمة ×3 | «دورة حياة pairing الرسمية مطبّقة مسبقاً»، وmd5 ثابت لـ`index.mjs`, `my-msgs.mjs`, `my-msgs-web.mjs`, `webapp.mjs`, `public/my-msgs-web.js` |
| تحميل الوحدات فعلياً | `dist/my-msgs.mjs` = 22 export، `saveMyMsgsSettingsForNumber` موجود، `normalizeWhatsAppPairingCode('ABCD1234') === 'ABCD1234'` |
| الاختبارات (pairing + my-msgs + 515 + الهاتف) | **66/66 ناجحة** |

## اختبارات جديدة

`tests/unit/pairing-self-heal.test.mjs` — 6 اختبارات:
1. idempotence على `my-msgs.mjs` و`index.mjs`.
2. عدم فقدان دوال مجاورة (`saveMyMsgsSettingsForNumber`, `commandValue`, helper الكود) + `node --check`.
3. `startPairingSession` مشتركة بين تيليجرام والويب.
4. `waitForOfficialSocketOpen` + أرضية 5 ثوانٍ + alias الكود الرسمي، وغياب مهلة qr القديمة.
5. باندل حيّ بـmarker ناقص يُرقّع فعلياً (`changed: true`) ويبقى صالحاً نحوياً.
6. الـhelper لا يغيّر حالة الأحرف ولا يضيف شرطة.

## ما زال غير محسوم

سبب `401/403/515` الحقيقي يحتاج سجلاً حياً من جلسة ربط فعلية. المؤشرات المطلوبة في السجل بعد أي محاولة:

- `[PAIRING-READY] جاهزية WebSocket لطلب الكود` → هل `socketReady: true`؟
- `[PAIRING-CODE-TRY]` → هل ظهر كود رسمي؟
- `[WA] connection update` مع `statusCode` → أين تُغلق المصافحة (401/403/515)؟
- `[PAIRING-PHONE]` → هل `jid` مطابق للرقم المُدخل؟

الملفات التي يجب أخذ السجل منها: `server-control/bot.log` أو مخرجات عملية `startup.mjs`.
