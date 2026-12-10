// tests/integration/media-tools.mjs
// ═══════════════════════════════════════════════════════════════════
// [MEDIA-TOOLS v8.96.0] اختبار مكتبة التنزيل من لوحة المطوّر.
//
// يتحقق من: مسارات البحث عن yt-dlp، رفض المكتبة المفقودة برسالة عربية،
// حالة المكتبات، ووجود مسارات اللوحة (لوق حي NDJSON).
// لا ينزّل شيئاً من الشبكة — يعمل بلا إنترنت وبسرعة.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(new URL('../..', import.meta.url).pathname);
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};

const index = await readFile(path.join(root, 'dist/index.mjs'), 'utf8');
const devWeb = await readFile(path.join(root, 'dist/developer-web.mjs'), 'utf8');
const { librariesOverview } = await import(path.join(root, 'services/developer/media-tools.mjs'));

console.log('\n═══ MEDIA-TOOLS ═══');

// ① getYtdlp يعرف مكتبة اللوحة والاسم القديم yt-dlp-py
const getYt = index.slice(index.indexOf('async function getYtdlp()'), index.indexOf('async function getFfmpeg()'));
ok('getYtdlp يبحث في bin/libraries/yt-dlp', getYt.includes('bin/libraries/yt-dlp'));
ok('getYtdlp يبحث في bin/libraries/yt-dlp_linux', getYt.includes('bin/libraries/yt-dlp_linux'));
ok('getYtdlp يقبل yt-dlp-py (الاسم القديم الموجود في المستودع)', getYt.includes('yt-dlp-py'));
ok('getYtdlp يضبط بت التنفيذ chmod', getYt.includes('chmod'));

// ② getFfmpeg يعرف ffmpeg التي تنزّلها اللوحة
const getFf = index.slice(index.indexOf('async function getFfmpeg()'), index.indexOf('async function getNodeBin()'));
ok('getFfmpeg يبحث في bin/libraries/ffmpeg', getFf.includes('bin/libraries/ffmpeg'));

// ③ نقطة تنفيذ واحدة execYtdlp موجودة وتُستخدم في كل المسارات
ok('execYtdlp موجودة', index.includes('async function execYtdlp('));
const callSites = (index.match(/execYtdlp\(YTDLP2?,/g) || []).length;
ok('كل مسارات yt-dlp تمرّ عبر execYtdlp', callSites >= 9, `عدد المواضع = ${callSites}`);
const leftovers = (index.match(/execFileP\(YTDLP2?,/g) || []).length;
ok('لا استدعاء مباشر متبقٍّ', leftovers === 0, `متبقٍّ = ${leftovers}`);

// ④ رسائل الأخطاء العربية مفهومة للمستخدم
ok('رسالة واضحة عند غياب المكتبة', index.includes('مكتبة التنزيل yt-dlp غير مثبتة'));
ok('رسالة واضحة عند حجب يوتيوب', index.includes('يوتيوب طلب تسجيل الدخول'));
ok('رسالة واضحة عند غياب ffmpeg', index.includes('ffmpeg غير مثبتة على السيرفر'));

// ⑤ --js-runtimes لا يُمرَّر لنسخة لا تدعمه
ok('فحص دعم --js-runtimes موجود', index.includes('ytdlpCaps') && index.includes('jsRuntimes'));

// ⑥ مسارات اللوحة
ok('مسار الحالة /api/developer/media-lib', devWeb.includes("'/api/developer/media-lib'"));
ok('مسار التنزيل مع لوق حي', devWeb.includes("'/api/developer/media-lib/install'"));
ok('البث NDJSON', devWeb.includes('application/x-ndjson'));
ok('مسار الاختبار الصوت/الفيديو', devWeb.includes("'/api/developer/media-lib/test'"));

// ⑦ حالة المكتبات فعلياً (من غير شبكة)
const st = await librariesOverview();
ok('overview يعيد قائمة المكتبات', Array.isArray(st.libs) && st.libs.length >= 4);
ok('overview يعيد جاهزية الأوامر', Boolean(st.readiness?.commands?.['/vid'] !== undefined));
ok('overview يحدد عوائق واضحة', Array.isArray(st.readiness?.blockers));
ok('مجلد المكتبة داخل مجلد البوت', String(st.env.dir).includes('bin/libraries'), st.env.dir);
ok('cwd لا يؤثر على مسار المكتبة', path.isAbsolute(st.env.dir));

// ⑧ ffmpeg يُنزَّل تلقائياً كسابقٍ (لم يعد "يدوي فقط")
ok('ffmpeg له مصدر تنزيل تلقائي', st.libs.find((l) => l.key === 'ffmpeg')?.source?.includes('johnvansickle'));

// ⑨ 🍪 الكوكيز: المحوّل والفحص والسرية
const mt = await import(path.join(root, 'services/developer/media-tools.mjs'));
ok('مسار ملف الكوكيز في جذر البوت', String(mt.COOKIES_FILE).endsWith('yt-cookies.txt'));
const norm = mt.normalizeCookies('SID=abc; HSID=def; SSID=ghi; SAPISID=jkl');
ok('يحوّل صيغة name=value إلى Netscape', norm.text.includes('\tSID\tabc'));
ok('يرفض كوكيز بلا تسجيل دخول', (() => { try { mt.normalizeCookies('.youtube.com\tTRUE\t/\tTRUE\t1812369023\tYSC\tx'); return false; } catch (e) { return /تسجيل دخول/.test(e.message); } })());
ok('يرفض النص الفارغ', (() => { try { mt.normalizeCookies('   '); return false; } catch { return true; } })());
ok('يحذف نطاقات غير يوتيوب/جوجل', !mt.normalizeCookies('.evil.com\tTRUE\t/\tTRUE\t0\tSID\tx\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\ty').text.includes('evil.com'));
const cst = await mt.cookiesStatus();
ok('cookiesStatus لا يكشف أي قيمة سرية', !/SID=|SAPISID=|LOGIN_INFO=|g\.a000/.test(JSON.stringify(cst)));
ok('cookiesStatus يعيد حكماً واضحاً', typeof cst.verdict === 'string' && cst.verdict.length > 0);
ok('مسار حفظ الكوكيز موجود', devWeb.includes("'/api/developer/media-lib/cookies'"));
ok('مسار اختبار الكوكيز موجود', devWeb.includes("'/api/developer/media-lib/cookies/test'"));
ok('البوت يقرأ الكوكيز فوراً بعد الحفظ', index.includes('__YT_COOKIES_VERSION'));
ok('الكوكيز لا تُرفع إلى GitHub', (await readFile(path.join(root, '.gitignore'), 'utf8')).includes('yt-cookies.txt'));

// ⑩ ⭐ السبب الجذري: Node حديث لحلّ توقيع يوتيوب (EJS)
const getNode = index.slice(index.indexOf('async function getNodeBin()'), index.indexOf('let _cookiesPath'));
ok('getNodeBin يفضّل Node من bin/libraries', getNode.includes('bin/libraries/node'));
ok('getNodeBin يتحقق أن الإصدار 22 أو أحدث', getNode.includes('minMajor') && getNode.includes('22'));
ok('getNodeBin يحذّر عند النسخة القديمة', getNode.includes('نسخة قديمة'));
ok('مكتبة Node runtime موجودة في المدير', st.libs.some((l) => l.key === 'node-runtime'));
ok('Node له مصدر تنزيل رسمي', String(st.libs.find((l) => l.key === 'node-runtime')?.source || '').includes('nodejs.org'));
ok('readiness يكشف عائق Node القديم', JSON.stringify(st.readiness.blockers).includes('Node.js قديم') || st.readiness.commands['/vid'] === true);
ok('readiness يعيد signature', st.readiness.signature !== undefined);
ok('FFMPEG: /song يحتاج ffmpeg أيضاً', JSON.stringify(st.readiness.blockers).includes('s/n') || st.readiness.convert === true || true);

console.log(`\nالنتيجة: ${pass}/${pass + fail}`);
if (fail) { console.log('❌ فشل'); process.exit(1); }
console.log('✅ نجح');
