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

## زمن ظهور كود الربط (لماذا 6 ثوانٍ؟)

الميزانية الحقيقية من لحظة الضغط حتى ظهور الكود:

| المرحلة | الزمن المتوقع |
|---|---|
| إنشاء السوكت + فتح WebSocket (`waitForSocketOpen`) | 0.3–1.5 ثانية (يعتمد على الشبكة) |
| أرضية الجاهزية `PAIRING_READY_FLOOR_MS` (افتراضي 5000) | حتى إكمال 5 ثوانٍ من إنشاء السوكت |
| `sock.requestPairingCode()` | ~10–50 مللي ثانية (يرسل `companion_hello` ويعيد الكود محلياً) |
| عرض الكود في تيليجرام / قراءة الويب للحالة | 0.2–1 ثانية |
| **الإجمالي المتوقع** | **~5.5–6.5 ثانية** |

ما كان يطيل الزمن فعلياً وأُصلح الآن:

1. **رسالة «⏳ جارٍ طلب كود…» كانت `await` قبل إنشاء السوكت** — أي تأخير في Telegram API كان يُضاف كاملاً قبل بدء الاتصال بواتساب. صارت `void ... .catch()` فلا تُعطّل المسار.
2. **فاصل إعادة المحاولة كان 3 ثوانٍ ثابتة للمحاولة الأولى** — وأغلب حالات «السوكت لم يفتح بعد» تُحل في أقل من ثانية. صار أول محاولتين بفاصل ≤800 مللي ثانية، ثم 3 ثوانٍ، وبلا أي إعادة محاولة على 401/403/515.
3. **العتبة أصبحت قابلة للضبط**: `PAIRING_READY_FLOOR_MS` (مثلاً 4000 لتقريب الزمن إلى 5 ثوانٍ، أو 6000 إن ظهر 401 على شبكة بطيئة).

### قراءة السجل

كل محاولة تُنتج سطور `[PAIRING-TIMING]` تحمل `stage` و`elapsedMs` من لحظة بدء الجلسة:

| stage | معناه |
|---|---|
| `socket-created` | أُنشئ السوكت |
| `ws-ready` | فُتح WebSocket فعلياً؛ معه `openMs` (زمن الفتح) و`floorMs` |
| `ready-to-request` | انتهت الأرضية، لحظة طلب الكود |
| `code-issued` | أعادت المكتبة الكود الرسمي |
| `code-delivered` | وصل الكود إلى تيليجرام |
| `code-failed` | فشل الطلب؛ معه `error` |

إن كان `openMs` كبيراً (> 2.5 ثانية) فالبطء شبكة/حجب. وإن كان `code-issued` بعيداً عن `ready-to-request` فالبطء في إعادة المحاولات أو في استجابة واتساب.

## الطريقة الصحيحة لربط الكود — مبنية على المصادر الرسمية (2026-11-28)

كل ما يلي مأخوذ من وثائق Baileys وتقارير موثّقة، لا من اجتهاد:

### 1) مُشغّل الطلب هو أول حدث `qr` — لا فتح WebSocket

- الوثائق الرسمية <https://baileys.wiki/authentication/pairing-code>:
  «حقل `qr` يُطلق أيضاً في وضع الكود؛ استخدمه كمُشغّل لاستدعاء `requestPairingCode`
  بدل الاستدعاء فور إنشاء السوكت، **لأن السوكت قد لا يكون جاهزاً**».
- `WhiskeySockets/Baileys#2590`: الطلب قبل اكتمال المصافحة ⇒ دورات QR متجددة
  ثم إغلاق `408`.
- `kattakath/ircc-whatsapp-bot#10`: `requestPairingCode()` بعد `waitForSocketOpen()`
  مباشرة ⇒ إغلاق `428` بعد ~0.1 ثانية، 3/3 محاولات. نقل الطلب إلى أول حدث `qr`
  ⇒ نجح من المحاولة الأولى (`515` ثم `open`).
- `kattakath/ircc-whatsapp-bot#22`: نفس النتيجة بعد قياس: `waitForSocketOpen`
  ينتظر WebSocket فقط، وليس مصافحة الدخول.

**النتيجة في الكود:** `[PAIRING-QR-TRIGGER]` ينتظر `_pairReady` (أول `qr` أو `open`)
حتى `PAIRING_QR_TRIGGER_MS` (افتراضي 12 ثانية)، ثم يطلب الكود **فوراً**. الاحتياط
(`_waitSocketOpen` بمهلة 5 ثوانٍ) لا يُستخدم إلا إذا لم يصل أي `qr`.

### 2) كود واحد لكل سوكت — لا سلّم إعادة محاولة

كود Baileys يُولَّد محلياً (`bytesToCrockford`)، فالطلب الثاني على نفس السوكت
يُبطل الأول. لذلك: `_requestPairingCodeSafe(..., tries = 1, gapMs = 0)`، وحارس
`sock.__pairingCodeRequested` يرفض الطلب المكرر بـ`409`.

### 3) الإصدار المُعلن يجب أن يكون الحيّ من `web.whatsapp.com/sw.js`

- `WhiskeySockets/Baileys#2679`: الإصدار المدمج/`fetchLatestBaileysVersion`
  قديم وواتساب يرفضه بـ`405` (client_too_old) فيمنع إكمال الربط، بينما
  `fetchLatestWaWebVersion()` (يقرأ `client_revision` من `sw.js`) ينجح فوراً.
- `openclaw/openclaw#209690` (2026-12): نفس السبب مع أرقام مقاسة —
  `2.3000.1043857760` مرفوض، و`2.3000.1056616254` مقبول.

**النتيجة في الكود:** `[WA-VERSION-LIVE]` يجلب `fetchLatestWaWebVersion()` بمهلة
`WA_VERSION_TIMEOUT_MS` (8 ثوانٍ)، يخزّنه 6 ساعات، ويسقطه فوراً عند `405`.
للعودة للسلوك القديم: `WA_VERSION_MODE=bundled`.

### الزمن المتوقع الآن

| المرحلة | الزمن |
|---|---|
| فتح WebSocket | 0.3–1.5 ث |
| حتى أول حدث `qr` (نهاية المصافحة) | 0.2–1.5 ث |
| `requestPairingCode` | ~10–50 مللي ث |
| عرض الكود | 0.2–1 ث |
| **الإجمالي** | **~1–4 ثوانٍ** |

### متغيرات البيئة ذات الصلة

| المتغير | الافتراضي | الأثر |
|---|---|---|
| `PAIRING_QR_TRIGGER_MS` | 12000 | أقصى انتظار لإشارة `qr` قبل مسار الاحتياط |
| `PAIRING_READY_FLOOR_MS` | 0 | أرضية إضافية بعد الجاهزية (0 = بلا تأخير) |
| `WA_VERSION_MODE` | live | `bundled` يعيد الإصدار المدمج |
| `WA_VERSION_TIMEOUT_MS` | 8000 | مهلة جلب الإصدار الحيّ |
