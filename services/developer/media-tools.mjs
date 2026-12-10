/**
 * services/developer/media-tools.mjs — [MEDIA-TOOLS v8.96.0]
 * ═══════════════════════════════════════════════════════════════════
 * إدارة مكتبة تنزيل يوتيوب (yt-dlp) من لوحة المطوّر.
 *
 * لماذا؟ البوت يبحث عن `bin/yt-dlp` بينما المستودع كان يحتوي `bin/yt-dlp-py` فقط
 * ⇒ findBinary يفشل ويرجع الاسم "yt-dlp" غير الموجود ⇒ كل /vid /song /film تفشل
 * بصمت أو ترجع «تنزيل صفر ملفات».
 *
 * المبدأ: المكتبة تُحفظ **داخل مجلد المشروع** (bin/libraries/) فتُقرأ تلقائياً
 * بعد أي إعادة تشغيل، ولا حاجة لإعادة تنزيلها.
 *
 * الأمان: التنزيل من مستودع yt-dlp الرسمي فقط عبر HTTPS، مع تحقق من الصيغة
 * (سكربت Python) والحجم، ولا يُنفَّذ أي أمر من مدخل المستخدم.
 */
import path from 'node:path';
import { mkdir, writeFile, readFile, chmod, stat, readdir, rm, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';

// المجلد يُحسب من موضع الملف لا من cwd — يبقى صحيحاً أياً كان مكان تشغيل البوت
const MODULE_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const PROJECT_LIB_DIR = path.resolve(MODULE_ROOT, 'bin', 'libraries');

/**
 * [v8.98.1] 🔴 سبب «كل مرة أُحدّث البوت، مكتبات يوتيوب تُحذف»:
 *
 *   المكتبات كانت تُخزَّن في `<مشروع>/bin/libraries/` — وهذا **داخل** مجلد
 *   المشروع، فأي تحديث/سحب/إعادة نشر يستبدل المجلد ويأخذ المكتبات معه:
 *   yt-dlp (3MB) + yt-dlp_linux (41MB) + node (153MB) + ffmpeg (80MB) ≈ 277MB
 *   تُنزَّل من جديد في كل مرة.
 *
 *   الحل: مجلد **دائم خارج المشروع** — نفس مبدأ `bot-data` (رابط رمزي إلى
 *   /home/container/bol/bot-data) الذي يبقى عبر التحديثات. نختار أول مكان:
 *     ① ALSMANU_LIB_DIR (تحكّم صريح)
 *     ② <جذر دائم>/lib-libraries حيث الجذر الدائم هو أب مجلد المشروع
 *        (‎/home/container/…) — يبقى لأن التحديث يستبدل المشروع لا أباه
 *     ③ داخل المشروع (السلوك القديم — ملاذ أخير)
 *   ونُنشئ **رابطاً رمزياً** bin/libraries → المجلد الدائم، فيبقى كل الكود
 *   القديم يعمل بلا تعديل بينما البايتات في مكان لا يمسّه التحديث.
 */
function _pickLibDir() {
  const explicit = process.env.ALSMANU_LIB_DIR;
  if (explicit) return path.resolve(explicit);
  const projectRoot = path.dirname(MODULE_ROOT);          // /home/container
  return path.join(projectRoot, "bol", "lib-libraries");  // بجوار bot-data الدائم
}

const PERSISTENT_LIB_DIR = _pickLibDir();
export const LIB_DIR = PERSISTENT_LIB_DIR;
export const LEGACY_LIB_DIR = PROJECT_LIB_DIR;

/**
 * يهيّئ المجلد الدائم ويربطه بـ bin/libraries (مرة واحدة، بأمان).
 * إن كان bin/libraries مجلداً حقيقياً فيه ملفات، تُنقل إلى الدائم أولاً
 * حتى لا تُهدر مكتبة منزّلة بالفعل.
 */
export async function ensurePersistentLibDir() {
  const report = { persistent: PERSISTENT_LIB_DIR, legacy: PROJECT_LIB_DIR, moved: [], linked: false, error: null };
  try {
    await mkdir(PERSISTENT_LIB_DIR, { recursive: true, mode: 0o700 });
    // انقل ما هو موجود في المجلد القديم (إن كان مجلداً حقيقياً)
    try {
      const { lstat } = await import("node:fs/promises");
      const st = await lstat(PROJECT_LIB_DIR).catch(() => null);
      if (st && st.isDirectory() && !st.isSymbolicLink()) {
        const names = await readdir(PROJECT_LIB_DIR).catch(() => []);
        for (const n of names) {
          const from = path.join(PROJECT_LIB_DIR, n);
          const to = path.join(PERSISTENT_LIB_DIR, n);
          try {
            if (!existsSync(to)) { await rename(from, to); report.moved.push(n); }
          } catch { }
        }
        await rm(PROJECT_LIB_DIR, { recursive: true, force: true }).catch(() => { });
      }
    } catch { }
    // أنشئ الرابط
    await mkdir(path.dirname(PROJECT_LIB_DIR), { recursive: true });
    try {
      const { lstat } = await import("node:fs/promises");
      const cur = await lstat(PROJECT_LIB_DIR).catch(() => null);
      if (cur && !cur.isSymbolicLink()) await rm(PROJECT_LIB_DIR, { recursive: true, force: true }).catch(() => { });
      if (!cur || !cur.isSymbolicLink()) {
        const { symlink } = await import("node:fs/promises");
        await symlink(PERSISTENT_LIB_DIR, PROJECT_LIB_DIR, "dir");
      }
      report.linked = true;
    } catch (e) {
      report.error = `تعذّر إنشاء الرابط: ${e?.message || e}`;
    }
  } catch (e) {
    report.error = String(e?.message || e);
  }
  return report;
}
export const YTDLP_SOURCE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
const MAX_BYTES = 40 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 120 * 1024 * 1024;
const NODE_SOURCE = 'https://nodejs.org/dist/v26.15.0/node-v26.15.0-linux-x64.tar.xz';
const FFMPEG_SOURCE = 'https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz';
const ML = '[MEDIA-TOOLS]';

/** كل مكتبة يعرفها البوت: الاسم، الملف، ما تفعله، وبديلها */
export const LIBRARIES = [
  {
    key: 'yt-dlp',
    label: 'yt-dlp (تنزيل يوتيوب)',
    file: 'yt-dlp',
    source: YTDLP_SOURCE,
    sourceLabel: 'github.com/yt-dlp/yt-dlp · latest',
    needs: 'python3',
    powers: ['/vid', '/song', '/film', '/sticker من فيديو يوتيوب'],
    note: 'السكربت الأساسي. نسخة Python تعمل على أي سيرفر فيه python3.',
  },
  {
    key: 'yt-dlp-linux',
    label: 'yt-dlp نسخة مستقلة (Linux x64)',
    file: 'yt-dlp_linux',
    source: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
    sourceLabel: 'github.com/yt-dlp/yt-dlp · linux binary (~39MB)',
    needs: 'لا تحتاج Python',
    powers: ['بديل جاهز لو لم يوجد python3'],
    note: 'أكبر حجماً لكنها لا تحتاج python. البوت يقبلها كبديل.',
  },
  {
    key: 'ffmpeg',
    label: 'ffmpeg (تحويل ودمج الفيديو)',
    file: 'ffmpeg',
    source: FFMPEG_SOURCE,
    sourceLabel: 'johnvansickle.com · نسخة ثابتة لـ Linux x64 (~42MB مضغوط)',
    needs: 'لا تحتاج أي شيء — نسخة مستقلة',
    powers: ['/film يحتاجها للتحويل والضغط', '/song لتحويل الصوت', 'دمج الصوت مع الفيديو'],
    note: 'نسخة ساكنة تعمل على أي سيرفر Linux x64 بلا تثبيت نظام. تُفكّ في bin/libraries/.',
  },
  {
    key: 'node-runtime',
    label: 'Node.js حديث (لحلّ توقيع يوتيوب)',
    file: 'node',
    source: NODE_SOURCE,
    sourceLabel: 'nodejs.org · نسخة LTS لـ Linux x64 (~35MB مضغوط)',
    needs: 'لا تحتاج شيئاً',
    powers: ['حلّ توقيع يوتيوب (EJS)', 'بدونه لا تظهر أي صيغة تنزيل'],
    note: '⭐ الأهم: يوتيوب يشترط Node حديثاً لفكّ تشفير الروابط. نسخة نظامك القديمة تُهمَل ويصبح «لا توجد صيغ» — هذا سبب فشل /vid و/song.',
  },
  {
    key: 'cookies',
    label: 'كوكيز يوتيوب (yt-cookies.txt)',
    file: 'yt-cookies.txt',
    source: '',
    sourceLabel: 'تصديرها من متصفحك',
    needs: 'ملف Netscape cookies',
    powers: ['تجاوز «Sign in to confirm you are not a bot»'],
    note: 'يوتيوب يطلب تسجيل الدخول من عناوين السيرفرات. الكوكيز تحلّ ذلك. ارفع الملف عن طريق قسم «ملفات السيرفر».',
    manual: true,
  },
];

function runOnce(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (code) => { if (done) return; done = true; resolve({ code, out: out.trim(), err: err.trim() }); };
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => { err = String(e.message || e); finish(-1); });
    child.on('close', (c) => finish(c));
    setTimeout(() => { try { child.kill('SIGKILL'); } catch { } finish(-2); }, timeout);
  });
}

async function binaryCandidates(file) {
  const cwd = process.cwd();
  const here = path.dirname(new URL(import.meta.url).pathname);
  const root = path.resolve(here, '..', '..');
  return [
    path.join(LIB_DIR, file),
    path.join(root, 'bin', file),
    path.join(cwd, 'bin', file),
    `/usr/local/bin/${file}`,
    `/usr/bin/${file}`,
  ];
}

// ═══════════════════════════════════════════════════════════════
// 🍪 إدارة كوكيز يوتيوب — الحل الجذري لحجب «Sign in to confirm you're not a bot»
// ═══════════════════════════════════════════════════════════════
export const COOKIES_FILE = path.resolve(MODULE_ROOT, 'yt-cookies.txt');
const COOKIE_HOSTS_OK = /(^|\.)(youtube\.com|google\.com|googlevideo\.com|googleapis\.com|gstatic\.com|ytimg\.com|accounts\.google\.com)$/i;

/** ينظّف المدخل: يقبل ملف Netscape أو نص «name=value» من المتصفح ويحوّله */
export function normalizeCookies(input) {
  let text = String(input || '').replace(/\r\n/g, '\n').trim();
  if (!text) throw Error('لم أستلم أي كوكيز');
  if (text.length > 400000) throw Error('حجم الكوكيز أكبر من المسموح (400 كيلوبايت)');

  const isNetscape = /^# (Netscape )?HTTP Cookie File/im.test(text) || /^[^\s#][^\n]*\tTRUE\t|\tFALSE\t/m.test(text);
  if (!isNetscape) {
    // صيغة «name=value; name2=value2» أو أسطر name=value من DevTools
    const pairs = [];
    for (const part of text.split(/[;\n]+/)) {
      const m = part.trim().match(/^([A-Za-z0-9_\-.]+)\s*=\s*(.+)$/);
      if (m) pairs.push([m[1], m[2].trim()]);
    }
    if (!pairs.length) throw Error('الصيغة غير مفهومة — الصق ملف Netscape (يبدأ بـ # Netscape HTTP Cookie File)');
    const now = 0;
    const rows = pairs.map(([k, v]) => ['.youtube.com', 'TRUE', '/', 'TRUE', String(now), k, v].join('\t'));
    text = '# Netscape HTTP Cookie File\n# https://curl.haxx.se/rfc/cookie_spec.html\n# generated by al-sammanu6 media tools\n\n' + rows.join('\n') + '\n';
  }

  const lines = text.split('\n');
  const kept = [];
  let total = 0, youtube = 0, google = 0, auth = 0, skipped = 0;
  for (const line of lines) {
    const raw = line.trim();
    if (!raw) { kept.push(''); continue; }
    if (raw.startsWith('#')) { kept.push(raw); continue; }
    const f = raw.split('\t');
    if (f.length < 7) { skipped++; continue; }
    const host = f[0].replace(/^#HttpOnly_/, '').toLowerCase();
    if (!COOKIE_HOSTS_OK.test(host)) { skipped++; continue; }
    kept.push(f.join('\t'));
    total++;
    if (/(^|\.)youtube\.com$/.test(host)) youtube++;
    if (/(google\.com)$/.test(host)) google++;
    if (/^(SID|HSID|SSID|APISID|SAPISID|__Secure-1PSID|__Secure-3PSID|__Secure-1PAPISID|__Secure-3PAPISID|LOGIN_INFO|LSID)$/.test(f[5])) auth++;
  }
  if (!total) throw Error('لا توجد كوكيز صالحة لـ YouTube/Google في المحتوى');
  if (!auth) throw Error('الكوكيز لا تحتوي تسجيل دخول (SID/SAPISID مفقودة) — صدّرها وأنت مسجّل الدخول في يوتيوب');
  return { text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n', stats: { total, youtube, google, auth, skipped } };
}

/** يحفظ ملف الكوكيز على السيرفر ويعيد ملخصاً بلا أي قيمة سرية */
export async function saveCookies(input) {
  const { text, stats } = normalizeCookies(input);
  await mkdir(path.dirname(COOKIES_FILE), { recursive: true });
  await writeFile(COOKIES_FILE, text, { mode: 0o600 });
  try { await chmod(COOKIES_FILE, 0o600); } catch { }
  // نُبطل أي كاش سابق في البوت ليُقرأ الملف الجديد فوراً
  try { globalThis.__YT_COOKIES_VERSION = Number(globalThis.__YT_COOKIES_VERSION || 0) + 1; } catch { }
  return { ok: true, path: COOKIES_FILE, bytes: Buffer.byteLength(text), stats, savedAt: new Date().toISOString() };
}

/** حالة الكوكيز — بلا كشف أي قيمة */
export async function cookiesStatus() {
  try {
    const st = await stat(COOKIES_FILE);
    if (!st.isFile() || st.size < 20) throw Error('empty');
    const text = await readFile(COOKIES_FILE, 'utf8');
    const lines = text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
    const hosts = new Set(), names = new Set();
    let expired = 0;
    const nowSec = Math.floor(Date.now() / 1000);
    for (const line of lines) {
      const f = line.split('\t');
      if (f.length < 7) continue;
      hosts.add(f[0].replace(/^#HttpOnly_/, ''));
      names.add(f[5]);
      const exp = Number(f[4]);
      if (exp && exp < nowSec) expired++;
    }
    const hasAuth = ['SID', 'SAPISID', '__Secure-1PSID', '__Secure-3PSID', 'LOGIN_INFO'].some((n) => names.has(n));
    return {
      installed: true, path: COOKIES_FILE, bytes: st.size, lines: lines.length,
      hosts: [...hosts].filter((h) => /youtube|google/.test(h)).slice(0, 8),
      expired, hasAuth, savedAt: st.mtime.toISOString(),
      verdict: hasAuth ? (expired > lines.length / 2 ? 'تحتاج تحديثاً — أكثرها منتهية' : 'صالحة') : 'بلا تسجيل دخول',
    };
  } catch {
    return { installed: false, path: COOKIES_FILE, bytes: 0, lines: 0, hosts: [], expired: 0, hasAuth: false, verdict: 'غير موجودة' };
  }
}

/** يمسح ملف الكوكيز */
export async function clearCookies() {
  await rm(COOKIES_FILE, { force: true }).catch(() => { });
  try { globalThis.__YT_COOKIES_VERSION = Number(globalThis.__YT_COOKIES_VERSION || 0) + 1; } catch { }
  return { ok: true, cleared: true };
}

/**
 * اختبار الكوكيز فعلياً: يفتح فيديو معروفاً ويحاول قراءة أول 3 بايتات من الصوت/الفيديو.
 * يعيد رسالة دقيقة بدل «نجح/فشل» المبهمة.
 */
export async function testCookies({ videoId = 'jNQXAC9IVRw' } = {}) {
  const status = await librariesOverview();
  const yt = status.libs.find((l) => (l.key === 'yt-dlp' || l.key === 'yt-dlp-linux') && l.installed);
  if (!yt) return { ok: false, reason: 'yt-dlp غير مثبتة — نزّلها أولاً' };
  const url = 'https://www.youtube.com/watch?v=' + videoId;
  const steps = [];

  // ① هل النقر بالكوكيز يفتح الفيديو؟
  const nodeLib = status.libs.find((l) => l.key === 'node-runtime' && l.installed);
  const jsArgs = nodeLib ? ['--js-runtimes', 'node:' + nodeLib.path] : [];
  const ffLib = status.libs.find((l) => l.key === 'ffmpeg' && l.installed);
  const ffArgs = ffLib ? ['--ffmpeg-location', ffLib.path] : [];
  const probe = await runOnce(yt.path, ['--no-warnings', ...jsArgs, '--cookies', COOKIES_FILE, '-J', '--no-playlist', url], 60000);
  const probeErr = (probe.err || '').slice(-400);
  if (probe.code !== 0) {
    const botBlock = /sign in to confirm|not a bot/i.test(probeErr);
    steps.push({ step: 'فتح الفيديو بالكوكيز', ok: false, error: probeErr.slice(0, 200) });
    return {
      ok: false, steps,
      verdict: botBlock
        ? 'الكوكيز لم تُقبل — يوتيوب ما زال يطلب تسجيل دخول. أعد تصدير الكوكيز وليس المتصفح مغلقاً.'
        : 'فشل فتح الفيديو: ' + probeErr.slice(0, 160),
    };
  }
  let info = null;
  try { info = JSON.parse(probe.out); } catch { }
  steps.push({ step: 'فتح الفيديو بالكوكيز', ok: true, title: info?.title || '—' });

  // ② هل توجد صيغ قابلة للتنزيل؟ (الخطوة التي تفشل حين يمنع يوتيوب البث)
  const formats = (info?.formats || []).filter((f) => f.vcodec !== 'none' || f.acodec !== 'none');
  if (!formats.length) {
    steps.push({ step: 'قراءة الصيغ', ok: false });
    return {
      ok: false, steps, title: info?.title,
      verdict: 'الكوكيز مقبولة وفتحت الفيديو، لكن يوتيوب لم يعطِ أي صيغة قابلة للتنزيل. هذا يعني أن عنوان السيرفر مقيّد — يحتاج توليد PO Token أو بروكسي. التنزيل لن يعمل هنا حتى يُحلّ ذلك.',
      needsPotToken: true,
    };
  }
  steps.push({ step: 'قراءة الصيغ', ok: true, formats: formats.length });

  // ③ تنزيل أول 3 بايتات فعلياً
  const fmt = formats.find((f) => f.vcodec !== 'none') ? formats.filter((f) => f.vcodec !== 'none').pop() : formats[0];
  const outTpl = '/tmp/mediatool-cookietest-' + Date.now() + '.%(ext)s';
  const dl = await runOnce(yt.path, ['--no-warnings', ...jsArgs, ...ffArgs, '--cookies', COOKIES_FILE, '-f', fmt.format_id + '+bestaudio/' + fmt.format_id,
    '--max-filesize', '20m', '-o', outTpl, url], 180000);
  if (dl.code !== 0) {
    steps.push({ step: 'تنزيل تجريبي', ok: false, error: (dl.err || '').slice(-200) });
    return { ok: false, steps, title: info?.title, verdict: 'الكوكيز تعمل لكن التنزيل فشل: ' + (dl.err || '').slice(-160) };
  }
  try {
    const files = (await readdir('/tmp')).filter((f) => f.startsWith('mediatool-cookietest-'));
    let sizeMB = 0;
    for (const f of files) { const s2 = await stat(path.join('/tmp', f)); sizeMB = Math.max(sizeMB, s2.size); await rm(path.join('/tmp', f), { force: true }).catch(() => { }); }
    steps.push({ step: 'تنزيل تجريبي', ok: sizeMB > 1024, sizeMB: Number((sizeMB / 1048576).toFixed(2)) });
    return { ok: sizeMB > 1024, steps, title: info?.title, sizeMB: Number((sizeMB / 1048576).toFixed(2)),
      verdict: sizeMB > 1024 ? '✅ الكوكيز تعمل بالكامل — فيديو يوتيوب نُزّل فعلياً (' + (sizeMB / 1048576).toFixed(1) + ' م.ب).' : 'نُزّل ملف فارغ.' };
  } catch (e) {
    return { ok: false, steps, verdict: 'خطأ بعد التنزيل: ' + String(e.message || e).slice(0, 150) };
  }
}

/** حالة مكتبة واحدة */
export async function libraryStatus(key) {
  const def = LIBRARIES.find((l) => l.key === key);
  if (!def) throw Error('مكتبة غير معروفة');
  const out = { key: def.key, label: def.label, file: def.file, installed: false, path: null, version: null, sizeMB: null, source: def.sourceLabel, needs: def.needs, note: def.note, manual: !!def.manual, powers: def.powers };
  for (const candidate of await binaryCandidates(def.file)) {
    try {
      const s = await stat(candidate);
      if (!s.isFile() || s.size < 1024) continue;
      out.installed = true;
      out.path = candidate;
      out.sizeMB = Number((s.size / 1048576).toFixed(2));
      break;
    } catch { }
  }
  if (out.installed && def.key !== 'cookies') {
    const r = await runOnce(out.path, ['--version'], 8000);
    // مكتبات غير yt-dlp (ffmpeg) تطبع نسختها في stderr
    const v = (r.out || r.err || '').split('\n')[0].slice(0, 60);
    out.version = v || (r.code === 0 ? 'جاهزة' : null);
    out.ok = r.code === 0 || /version/i.test(v);
    if (!out.ok && r.err) out.error = r.err.slice(0, 200);
  }
  if (def.key === 'cookies') {
    const cs = await cookiesStatus();
    Object.assign(out, {
      installed: cs.installed, path: cs.installed ? cs.path : null, sizeMB: null,
      version: cs.verdict, bytes: cs.bytes, hosts: cs.hosts, expired: cs.expired,
      hasAuth: cs.hasAuth, savedAt: cs.savedAt, lines: cs.lines,
      ok: cs.installed && cs.hasAuth,
    });
  }
  return out;
}

/** حالة كل المكتبات + توفّر python3/ffmpeg */
export async function librariesOverview() {
  const libs = [];
  for (const def of LIBRARIES) {
    try { libs.push(await libraryStatus(def.key)); }
    catch (e) { libs.push({ key: def.key, label: def.label, installed: false, error: String(e.message || e) }); }
  }
  const py = await runOnce('python3', ['--version'], 5000);
  const ff = await runOnce('ffmpeg', ['-version'], 5000);
  // ما الذي ينقص لتشغيل /vid /song /film
  const yt = libs.find((l) => l.key === 'yt-dlp');
  const ytLinux = libs.find((l) => l.key === 'yt-dlp-linux');
  const ffLib = libs.find((l) => l.key === 'ffmpeg');
  const nodeLib = libs.find((l) => l.key === 'node-runtime');
  const ffOk = Boolean(ffLib?.installed) || ff.code === 0;
  const ytOk = Boolean(yt?.installed || ytLinux?.installed);
  // Node حديث إلزامي: بدونه لا تعطي يوتيوب أي صيغة ⇒ «لم أجد محتوى»
  const sysNode = await runOnce('node', ['--version'], 8000);
  const sysNodeMajor = Number((String(sysNode.out || '').match(/v?(\d+)/) || [])[1] || 0);
  const nodeMajor = nodeLib?.installed ? Number((String(nodeLib.version || '').match(/v?(\d+)/) || [])[1] || 0) : 0;
  const nodeOk = nodeMajor >= 22 || sysNodeMajor >= 22;
  return {
    libs,
    env: {
      dir: LIB_DIR,
      python: py.code === 0 ? (py.out || py.err).replace(/^Python\s*/, '') : null,
      ffmpeg: ffOk ? (ffLib?.path || 'ffmpeg') : null,
      node: nodeOk ? (nodeLib?.version || sysNode.out) : (sysNode.out || process.version) + ' (قديم)',
      cwd: process.cwd(),
    },
    readiness: {
      youtube: ytOk && nodeOk,
      convert: ffOk,
      signature: nodeOk,
      commands: { '/vid': ytOk && nodeOk, '/song': ytOk && nodeOk, '/film': ytOk && nodeOk && ffOk },
      nodeMajor: nodeMajor || sysNodeMajor || 0,
      blockers: [
        ...(ytOk ? [] : ['مكتبة yt-dlp مفقودة — اضغط «تنزيل» لإصلاح /vid /song /film']),
        ...(nodeOk ? [] : ['Node.js قديم (أقل من 22) — ⭐ هذا سبب «لم أجد محتوى»: يوتيوب يرفض إعطاء صيغ. اضغط «تنزيل الكل».']),
        ...(ffOk ? [] : ['ffmpeg مفقودة — /film و/song (تحويل mp3) يحتاجانها']),
      ],
    },
  };
}

const say0 = (onProgress) => (msg) => { try { onProgress?.(msg); } catch { } };

/** تنزيل ffmpeg الثابتة وفكّها إلى bin/libraries/ */
async function installFfmpeg({ onProgress = null, fetchImpl = globalThis.fetch } = {}) {
  const say = say0(onProgress);
  await mkdir(LIB_DIR, { recursive: true });
  const archive = path.join(LIB_DIR, 'ffmpeg-static.tar.xz');
  say('⬇️ تنزيل أرشيف ffmpeg (~42 م.ب) …');
  const res = await fetchImpl(FFMPEG_SOURCE, { redirect: 'follow', headers: { 'user-agent': 'alsmanu6-media-tools' }, signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw Error(`تعذّر تنزيل ffmpeg (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length') || 0);
  const chunks = []; let received = 0, lastPct = 0;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    for (; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value)); received += value.length;
      if (received > MAX_ARCHIVE_BYTES) throw Error('الأرشيف أكبر من الحد المسموح');
      if (total) { const pct = Math.floor((received / total) * 100); if (pct >= 10 && pct >= lastPct + 10) { lastPct = pct - (pct % 10); say(`⬇️ ${pct}% — ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} م.ب`); } }
    }
  } else { const b = Buffer.from(await res.arrayBuffer()); chunks.push(b); received = b.length; }
  const buf = Buffer.concat(chunks);
  if (buf.length < 100000) throw Error('الأرشيف صغير جداً — قد يكون صفحة خطأ');
  await writeFile(archive, buf);
  say('📦 فكّ الأرشيف …');
  const stage = path.join(LIB_DIR, 'ffmpeg-stage');
  await rm(stage, { recursive: true, force: true }).catch(() => { });
  await mkdir(stage, { recursive: true });
  const untar = await runOnce('tar', ['-xJf', archive, '-C', stage], 180000);
  if (untar.code !== 0) throw Error('فكّ الأرشيف فشل: ' + (untar.err || '').slice(0, 200));
  const entries = await readdir(stage);
  const dir = entries.find((e) => e.startsWith('ffmpeg-'));
  if (!dir) throw throwIfNoDir();
  const src = path.join(stage, dir);
  const moved = [];
  for (const name of ['ffmpeg', 'ffprobe']) {
    const from = path.join(src, name);
    if (!existsSync(from)) continue;
    const to = path.join(LIB_DIR, name);
    await rm(to, { force: true }).catch(() => { });
    await rename(from, to).catch(async () => { await writeFile(to, await readFile(from)); });
    await chmod(to, 0o755);
    moved.push(name);
    say(`✅ ${name} جاهز (${(await stat(to)).size / 1048576 | 0} م.ب)`);
  }
  await rm(stage, { recursive: true, force: true }).catch(() => { });
  await rm(archive, { force: true }).catch(() => { });
  if (!moved.includes('ffmpeg')) throw Error('لم أجد ملف ffmpeg داخل الأرشيف');
  say('🔎 التحقق من التشغيل …');
  const v = await runOnce(path.join(LIB_DIR, 'ffmpeg'), ['-version'], 20000);
  const version = (v.out || v.err || '').split('\n')[0].slice(0, 80);
  const ok = v.code === 0;
  say(ok ? `✅ ffmpeg جاهز — ${version}` : `⚠️ ffmpeg نُزّل لكن التشغيل أرجع خطأ: ${(v.err || '').slice(0, 200)}`);
  return { ok, key: 'ffmpeg', path: path.join(LIB_DIR, 'ffmpeg'), version: version || null, sizeMB: Number((buf.length / 1048576).toFixed(2)), error: ok ? null : (v.err || '').slice(0, 300) };
}
const throwIfNoDir = () => Error('لم أجد مجلد ffmpeg داخل الأرشيف');

/** تنزيل Node.js حديث واستخراج الملف التنفيذي فقط إلى bin/libraries/node */
async function installNodeRuntime({ onProgress = null, fetchImpl = globalThis.fetch } = {}) {
  const say = say0(onProgress);
  await mkdir(LIB_DIR, { recursive: true });
  const archive = path.join(LIB_DIR, 'node.tar.xz');
  say('⬇️ تنزيل Node.js (~35 م.ب) …');
  const res = await fetchImpl(NODE_SOURCE, { redirect: 'follow', headers: { 'user-agent': 'alsmanu6-media-tools' }, signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw Error(`تعذّر تنزيل Node (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length') || 0);
  const chunks = []; let received = 0, lastPct = 0;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    for (; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value)); received += value.length;
      if (received > MAX_ARCHIVE_BYTES) throw Error('الأرشيف أكبر من الحد المسموح');
      if (total) { const pct = Math.floor((received / total) * 100); if (pct >= 10 && pct >= lastPct + 10) { lastPct = pct - (pct % 10); say(`⬇️ ${pct}% — ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} م.ب`); } }
    }
  } else { const b = Buffer.from(await res.arrayBuffer()); chunks.push(b); received = b.length; }
  const buf = Buffer.concat(chunks);
  if (buf.length < 1000000) throw Error('الملف صغير جداً — قد يكون صفحة خطأ');
  await writeFile(archive, buf);
  say('📦 استخراج node …');
  const stage = path.join(LIB_DIR, 'node-stage');
  await rm(stage, { recursive: true, force: true }).catch(() => { });
  await mkdir(stage, { recursive: true });
  // نستخرج الملف للخروج المعياري مباشرة (tar -O) — أوثق من الاستخراج لمجلد
  const listing = await runOnce('tar', ['-tJf', archive], 180000);
  const entry = (listing.out || '').split('\n').map((x) => x.trim()).find((x) => /(^|\/)bin\/node$/.test(x));
  if (!entry) throw Error('الأرشيف لا يحتوي ملف node');
  const extract = await runOnce('sh', ['-c', `tar -xJf ${JSON.stringify(archive)} ${JSON.stringify(entry)} -O > ${JSON.stringify(path.join(LIB_DIR, 'node.new'))}`], 240000);
  if (extract.code !== 0) throw Error('استخراج node فشل: ' + (extract.err || '').slice(0, 200));
  const newNodePath = path.join(LIB_DIR, 'node.new');
  const newStat = await stat(newNodePath).catch(() => null);
  if (!newStat || newStat.size < 50000000) throw Error('ملف node المستخرج غير صالح');
  const target = path.join(LIB_DIR, 'node');
  await rm(target, { force: true }).catch(() => { });
  await rename(newNodePath, target).catch(async () => { await writeFile(target, await readFile(newNodePath)); await rm(newNodePath, { force: true }).catch(() => { }); });
  await chmod(target, 0o755);
  await rm(stage, { recursive: true, force: true }).catch(() => { });
  await rm(archive, { force: true }).catch(() => { });
  say('🔎 التحقق من التشغيل …');
  const v = await runOnce(target, ['--version'], 30000);
  const version = (v.out || v.err || '').trim().slice(0, 20);
  const ok = v.code === 0 && /^v\d+/.test(version);
  say(ok ? `✅ Node جاهز — ${version}` : `⚠️ Node نُزّل لكن التشغيل فشل: ${(v.err || '').slice(0, 150)}`);
  return { ok, key: 'node-runtime', path: target, version, sizeMB: Number((received / 1048576).toFixed(2)), error: ok ? null : (v.err || '').slice(0, 300) };
}

/** تنزيل مكتبة (بثّ تقدّم عبر onProgress) */
export async function installLibrary(key, { onProgress = null, fetchImpl = globalThis.fetch } = {}) {
  const def = LIBRARIES.find((l) => l.key === key);
  if (!def) throw Error('مكتبة غير معروفة');
  if (def.key === 'ffmpeg') return installFfmpeg({ onProgress: say0(onProgress) });
  if (def.key === 'node-runtime') return installNodeRuntime({ onProgress: say0(onProgress) });
  if (def.manual || !def.source) throw Error(def.note || 'هذه المكتبة تُثبَّت يدوياً');
  await mkdir(LIB_DIR, { recursive: true });
  const target = path.join(LIB_DIR, def.file);
  const tmp = target + '.part';
  const say = (msg) => { try { onProgress?.(msg); } catch { } };

  say(`⬇️ جاري تنزيل ${def.label} …`);
  const res = await fetchImpl(def.source, {
    redirect: 'follow',
    headers: { 'user-agent': 'alsmanu6-media-tools' },
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw Error(`تعذّر التنزيل (HTTP ${res.status})`);

  const total = Number(res.headers.get('content-length') || 0);
  const chunks = [];
  let received = 0, lastPct = 0;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    for (; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      received += value.length;
      if (received > MAX_BYTES) throw Error('الملف أكبر من الحد المسموح');
      if (total) {
        // نُبثّ سطراً واحداً لكل ١٠٪ حتى لا يمتلئ اللوق بمئات الأسطر
        const pct = Math.floor((received / total) * 100);
        if (pct >= 10 && pct >= (lastPct + 10)) {
          lastPct = pct - (pct % 10);
          say(`⬇️ ${pct}% — ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} م.ب`);
        }
      }
    }
  } else {
    const buf = Buffer.from(await res.arrayBuffer());
    chunks.push(buf);
    received = buf.length;
  }
  const buffer = Buffer.concat(chunks);
  if (buffer.length < 1024) throw Error('الملف الذي وصل صغير جداً — قد يكون صفحة خطأ');
  // تحقق من الصيغة: سكربت Python يبدأ بـ #! أو تحتوي أول 200 بايت على 'python'
  const head = buffer.subarray(0, 400).toString('utf8');
  if (!/^#!|python|ELF/i.test(head)) throw Error('محتوى الملف ليس مكتبة صالحة');

  say('💾 جاري الحفظ …');
  await writeFile(tmp, buffer);
  await chmod(tmp, 0o755);
  await rm(target, { force: true }).catch(() => { });
  await rename(tmp, target);
  say('✅ تم التنزيل — تحقق من التشغيل …');

  const st = await runOnce(target, ['--version'], 20000);
  const version = (st.out || st.err || '').split('\n')[0].slice(0, 60);
  const ok = st.code === 0;
  say(ok ? `✅ جاهزة — ${version}` : `⚠️ نُزّلت لكن التشغيل أرجع خطأ: ${(st.err || '').slice(0, 200)}`);
  return { ok, key, path: target, version: version || null, sizeMB: Number((buffer.length / 1048576).toFixed(2)), error: ok ? null : (st.err || '').slice(0, 300) };
}

/** تنزيل كل ما يمكن تنزيله تلقائياً */
export async function installAll({ onProgress = null } = {}) {
  const results = [];
  for (const def of LIBRARIES) {
    if (def.manual || !def.source) continue;
    try {
      results.push(await installLibrary(def.key, { onProgress: (m) => onProgress?.(`${def.label}: ${m}`) }));
    } catch (e) {
      results.push({ ok: false, key: def.key, error: String(e.message || e) });
    }
  }
  return results;
}

/**
 * [MEDIA-TOOLS] اختبار حقيقي: تنزيل صوت وفيديو والتأكد من البايتات.
 * لا يُرسل شيئاً — يعيد فقط قياساً فعلياً يراه المطوّر في اللوحة.
 */
export async function selfTest({ url = 'https://www.youtube.com/watch?v=jNQXAC9IVRw', fetchImpl = globalThis.fetch } = {}) {
  const status = await librariesOverview();
  const yt = status.libs.find((l) => (l.key === 'yt-dlp' || l.key === 'yt-dlp-linux') && l.installed && l.ok !== false);
  if (!yt) return { ok: false, reason: 'yt-dlp غير مثبتة', readiness: status.readiness, env: status.env };

  const results = { audio: null, video: null, url, binary: yt.path, version: yt.version };
  const nodeLib0 = status.libs.find((l) => l.key === 'node-runtime' && l.installed);
  const js0 = nodeLib0 ? ['--js-runtimes', 'node:' + nodeLib0.path] : [];
  const ck0 = (await cookiesStatus()).installed ? ['--cookies', COOKIES_FILE] : [];
  const probe = await runOnce(yt.path, ['--no-warnings', ...js0, ...ck0, '-J', '--no-playlist', url], 60000);
  results.metadata = probe.code === 0
    ? (() => { try { const j = JSON.parse(probe.out); return { title: j.title, duration: j.duration, formats: (j.formats || []).length }; } catch { return null; } })()
    : { error: probe.err.slice(0, 300) };

  const tryDownload = async (kind) => {
    const outTpl = `/tmp/mediatool-${kind}-${Date.now()}.%(ext)s`;
    const ffLib = status.libs.find((l) => l.key === 'ffmpeg' && l.installed);
    const nodeLib = status.libs.find((l) => l.key === 'node-runtime' && l.installed);
    const ffArgs = ffLib ? ['--ffmpeg-location', ffLib.path] : [];
    const jsArgs = nodeLib ? ['--js-runtimes', 'node:' + nodeLib.path] : [];
    const ckArgs = (await cookiesStatus()).installed ? ['--cookies', COOKIES_FILE] : [];
    const args = kind === 'audio'
      ? ['--no-warnings', ...jsArgs, ...ckArgs, '-x', '--audio-format', 'mp3', '--max-filesize', '12m', ...ffArgs, '-o', outTpl, url]
      : ['--no-warnings', ...jsArgs, ...ckArgs, '-f', 'worst[ext=mp4]/worst', '--max-filesize', '12m', ...ffArgs, '-o', outTpl, url];
    const r = await runOnce(yt.path, args, 180000);
    if (r.code !== 0) return { ok: false, error: r.err.slice(-400) };
    try {
      const files = (await readdir('/tmp')).filter((f) => f.startsWith(`mediatool-${kind}-`));
      if (!files.length) return { ok: false, error: 'لم يُنتج أي ملف' };
      const full = path.join('/tmp', files[0]);
      const s = await stat(full);
      const bytes = await readFile(full);
      await rm(full, { force: true }).catch(() => { });
      return { ok: s.size > 1024, sizeMB: Number((s.size / 1048576).toFixed(2)), head: bytes.subarray(0, 4).toString('hex') };
    } catch (e) { return { ok: false, error: String(e.message || e) }; }
  };

  results.audio = await tryDownload('audio');
  results.video = await tryDownload('video');
  // [MEDIA-TOOLS v8.96.0] إن حجب يوتيوب عنوان السيرفر، نُثبت أن **مسار التنزيل**
  // نفسه سليم بمصدر مباشر. الفرق مهم: «المكتبة معطوبة» ≠ «يوتيوب يحجب».
  if (!results.audio?.ok && !results.video?.ok) {
    const direct = 'https://download.samplelib.com/mp4/sample-5s.mp4';
    const rawTpl = `/tmp/mediatool-direct-${Date.now()}.%(ext)s`;
    const r = await runOnce(yt.path, ['--no-warnings', '-f', 'worst', '--max-filesize', '8m', '-o', rawTpl, direct], 120000);
    if (r.code === 0) {
      try {
        const files = (await readdir('/tmp')).filter((f) => f.startsWith('mediatool-direct-'));
        if (files.length) {
          const full = path.join('/tmp', files[0]);
          const s = await stat(full);
          await rm(full, { force: true }).catch(() => { });
          results.directDownload = { ok: s.size > 1024, sizeMB: Number((s.size / 1048576).toFixed(2)) };
        }
      } catch { }
    }
  }
  const cookies = status.libs.find((l) => l.key === 'cookies');
  const errText = String(results.metadata?.error || '') + ' ' + String(results.audio?.error || '') + ' ' + String(results.video?.error || '');
  const botBlocked = /sign in to confirm|not a bot|confirm you/i.test(errText);
  const ffmpegMissing = /ffmpeg not found|ffmpeg not available/i.test(errText);
  const pipelineOk = Boolean(results.directDownload?.ok);
  let diagnosis;
  if (results.audio?.ok || results.video?.ok) {
    diagnosis = '✅ التنزيل يعمل فعلياً من يوتيوب — المكتبة سليمة وجاهزة.';
  } else if (pipelineOk && botBlocked) {
    diagnosis = '✅ المكتبة سليمة والتنزيل يعمل (أثبتناه بمصدر مباشر)، لكن **يوتيوب يحجب عنوان سيرفرك** ويطلب تسجيل دخول. الحل: ارفع yt-cookies.txt من متصفح مسجّل إلى جذر المشروع، وسيعمل فوراً بلا إعادة تشغيل.';
  } else if (ffmpegMissing) {
    diagnosis = '⚠️ التنزيل يعمل لكن ffmpeg مفقودة — /song و/film يحتاجانها للتحويل. ثبّتها بأمر سيرفرك: apt install ffmpeg (أو ضع مسارها في FFMPEG_PATH).';
  } else {
    diagnosis = botBlocked
      ? 'يوتيوب يطلب إثبات أنك لست روبوتاً. ارفع yt-cookies.txt — هذا هو الحل المعروف الوحيد.'
      : (pipelineOk ? 'مسار التنزيل سليم لكن هذا المصدر فشل. جرّب رابطاً آخر.' : 'المكتبة موجودة لكن كل المحاولات فشلت — راجع الخطأ أعلاه.');
  }
  return {
    ok: Boolean(results.audio?.ok || results.video?.ok),
    pipelineOk,
    results,
    readiness: status.readiness,
    cookiesPresent: Boolean(cookies?.installed),
    botBlocked,
    ffmpegMissing,
    diagnosis,
  };
}

/** قراءة سجل التشغيل للأوامر — يساعد المطوّر على رؤية سبب الفشل */
export async function diagnostics({ limit = 20 } = {}) {
  const st = await librariesOverview();
  const last = await runOnce('sh', ['-c', "ls -lt /tmp 2>/dev/null | grep -c 'ytdlp-' || true"], 5000);
  return {
    ...st,
    tmpArtifacts: Number(last.out || 0),
    timestamp: new Date().toISOString(),
    hint: 'الأوامر /vid /song /film تستخدم: cobalt → loader.to → yt-dlp. إن فشل الثلاثة فالمشكلة يوتيوب/الكوكيز لا البوت.',
  };
}
