/**
 * [CH-SEARCH v8.95.0] 🔎 بحث قنوات واتساب العامة عبر whatschan.com
 *
 * الموقع يعرض قنوات واتساب بقوائم HTML بسيطة. نحن نقرأ الصفحة فقط
 * (لا نرسل أي بيانات مستخدم) ونستخرج: الاسم · الصورة · عدد المتابعين · البلاغ.
 *
 * مصدران:
 *   ① /search/?q=…  — بحث بالاسم
 *   ② /channel/<slug>/ — صفحة قناة واحدة
 *
 * الصورة تُنزَّل وتُحفظ محلياً كملف حقيقي (لا رابط خارجي قد يموت).
 */
import path from 'node:path';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';

const BASE = 'https://whatschan.com';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const TIMEOUT_MS = 15_000;
// [v8.98.7] 🔴 كان 40 — وwhatschan يُرجع 48-60 فعلاً ⇒ كنا نقتطع نتائج موجودة
// ونجعل المستخدم يظن أن «البحث لا يجيب كل النتائج». صار 200 سقفاً تقنياً.
const MAX_RESULTS = 200;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export class ChannelSearchError extends Error {}

const decode = (s) => String(s || '')
  .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
  .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, ' ')
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d) || 32))
  .replace(/&#x([\da-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) || 32));

/** "58K followers" / "58K متابع" → 58000 */
export function parseFollowers(text) {
  const raw = String(text || '');
  const m = raw.match(/([\d.,]+)\s*([KMB])?/i);
  if (!m) return null;
  const num = Number(String(m[1]).replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  const mult = { k: 1_000, m: 1_000_000, b: 1_000_000_000 }[String(m[2] || '').toLowerCase()] || 1;
  return Math.round(num * mult);
}

/** يبني رابط الصورة المباشر من رابط whatschan الوسيط */
export function unwrapImageSrc(src) {
  const value = decode(String(src || '').trim());
  if (!value) return null;
  if (value.startsWith('data:')) return null;
  if (value.startsWith('/')) {
    try {
      const u = new URL(value, BASE);
      const inner = u.searchParams.get('href');
      return inner ? unwrapImageSrc(inner) : u.toString();
    } catch { return null; }
  }
  if (/^https?:\/\//i.test(value)) return value;
  return null;
}

/** يستخرج كروت القنوات من صفحة whatschan (بحث أو قناة واحدة) */
export function parseChannelTiles(html) {
  const source = String(html || '');
  const tiles = [];
  const re = /<a\b([^>]*\bclass="tile"[^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(source))) {
    const [, attrs, body] = m;
    const href = attrs.match(/href="([^"]+)"/i)?.[1] || '';
    const slugMatch = href.match(/\/channel\/([^/"]+)/i);
    if (!slugMatch) continue;
    const slug = decode(slugMatch[1]).trim();
    const name = decode((body.match(/class="tile-name"[^>]*>([^<]*)/i)?.[1] || '').trim());
    const meta = decode((body.match(/class="tile-meta"[^>]*>([^<]*)/i)?.[1] || '').trim());
    const imgSrc = body.match(/<img\b[^>]*\bsrc="([^"]+)"/i)?.[1] || '';
    if (!name) continue;
    tiles.push({
      slug,
      name,
      followers: parseFollowers(meta),
      followersLabel: meta || null,
      imageUrl: unwrapImageSrc(imgSrc),
      pageUrl: `${BASE}/channel/${slug}/`,
    });
    if (tiles.length >= MAX_RESULTS) break;
  }
  return tiles;
}

/** [v8.98.7] تصنيفات whatschan — تُستخدم للبحث الموسّع «المزيد». */
export const WHATSCHAN_CATEGORIES = [
  'religion', 'education', 'news', 'sport', 'football', 'cricket', 'technology',
  'music', 'movies', 'celebrities', 'health', 'fashion', 'food', 'travel',
  'nature', 'games', 'art', 'motivation', 'books', 'cars', 'memes', 'videos',
  'relationships', 'fitness', 'astrology', 'dance', 'anime', 'jobs', 'deals',
  'finance', 'memes',
];

/** [v8.98.7] يجلب صفحة تصنيف كاملة. */
export async function browseCategory(category, { fetchImpl = globalThis.fetch } = {}) {
  const cat = String(category || '').trim().toLowerCase().replace(/[^a-z-]/g, '');
  if (!cat) throw new ChannelSearchError('تصنيف غير صالح');
  const html = await fetchHtml(`${BASE}/categories/${cat}/`, fetchImpl);
  return parseChannelTiles(html);
}

async function fetchHtml(url, fetchImpl) {
  const res = await fetchImpl(url, {
    headers: { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9', accept: 'text/html,*/*' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new ChannelSearchError(`تعذّر الوصول إلى whatschan (${res.status})`);
  return res.text();
}

/** 🔎 بحث بالاسم — صفحة واحدة */
export async function searchChannels(query, { fetchImpl = globalThis.fetch } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) throw new ChannelSearchError('اكتب حرفين على الأقل للبحث');
  if (q.length > 60) throw new ChannelSearchError('كلمة البحث طويلة جداً');
  const html = await fetchHtml(`${BASE}/search/?q=${encodeURIComponent(q)}`, fetchImpl);
  return parseChannelTiles(html);
}

/**
 * [v8.98.7] 🔎🔎 بحث موسّع: البحث الأساسي + تصنيفات مطابقة للكلمة + دمج بلا تكرار.
 *
 * لماذا: whatschan يعيد 48-60 نتيجة في صفحة واحدة ولا يوجد ترقيم صفحات
 * (فحصنا HTML: لا `?page=` ولا زر «more»). فبدل الترقيم المستحيل، نضاعف
 * النتائج من **مصدر ثانٍ**: صفحات التصنيفات. كلمة «قرآن» تطابق تصنيف religion،
 * وكلمة «كورة» تطابق sport/football — فيتضاعف العدد بلا طلبات عبثية.
 *
 * @param {string} query
 * @param {{ fetchImpl?, deep?: boolean, limit?: number }} opts
 */
export async function searchChannelsDeep(query, { fetchImpl = globalThis.fetch, deep = true, limit = 200 } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) throw new ChannelSearchError('اكتب حرفين على الأقل للبحث');

  const seen = new Set();
  const merged = [];
  const add = (tiles, source) => {
    for (const t of tiles || []) {
      const key = String(t.slug || t.pageUrl || t.name || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...t, source });
      if (merged.length >= limit) return;
    }
  };

  // ① البحث الأساسي — دائماً
  let base = [];
  try {
    base = await searchChannels(q, { fetchImpl });
    add(base, 'search');
  } catch (e) {
    if (!deep) throw e;
    // نكمل بالتصنيفات لو فشل البحث
  }

  if (!deep) {
    return { results: merged, sources: { search: base.length }, exhausted: merged.length < limit };
  }

  // ② مطابقة الكلمة مع التصنيفات (عربي/إنجليزي)
  const AR2CAT = {
    'قرآن': ['religion'], 'قران': ['religion'], 'دين': ['religion'], 'إسلام': ['religion'],
    'صلاة': ['religion'], 'ذكر': ['religion'], 'حديث': ['religion'], 'فتوى': ['religion'],
    'أخبار': ['news'], 'خبر': ['news'], 'سياسة': ['news'],
    'رياضة': ['sport', 'football'], 'كورة': ['football', 'sport'], 'مباراة': ['football'],
    'تقنية': ['technology'], 'برمجة': ['technology'], 'تكنولوجيا': ['technology'],
    'أغاني': ['music'], 'موسيقى': ['music'], 'أناشيد': ['music'],
    'أفلام': ['movies'], 'مسلسل': ['movies'], 'فيلم': ['movies'],
    'صحة': ['health'], 'طب': ['health'], 'رياضة بدنية': ['fitness'],
    'طبخ': ['food'], 'طعام': ['food'], 'أكل': ['food'],
    'سفر': ['travel'], 'سياحة': ['travel'],
    'كتب': ['books'], 'كتاب': ['books'], 'روايات': ['books'],
    'سيارات': ['cars'], 'سيارة': ['cars'],
    'ضحك': ['memes'], 'ميمز': ['memes'], 'فكاهة': ['memes'],
    'ألعاب': ['games'], 'لعبة': ['games'], 'جيمز': ['games'],
    'ملابس': ['fashion'], 'أزياء': ['fashion'],
    'مشاهير': ['celebrities'], 'نجوم': ['celebrities'],
    'وظائف': ['jobs'], 'عمل': ['jobs'],
    'تداول': ['finance'], 'مال': ['finance'], 'اقتصاد': ['finance'],
    'عروض': ['deals'], 'خصومات': ['deals'],
    'تحفيز': ['motivation'], 'تطوير الذات': ['motivation'],
    'أبراج': ['astrology'], 'فلك': ['astrology'],
    'رقص': ['dance'], 'أنمي': ['anime'], 'طبيعة': ['nature'],
    'فن': ['art'], 'رسم': ['art'],
  };
  const ql = q.toLowerCase();
  const cats = new Set();
  if (WHATSCHAN_CATEGORIES.includes(ql)) cats.add(ql);
  for (const [k, v] of Object.entries(AR2CAT)) {
    if (ql.includes(k) || k.includes(ql)) { for (const c of v) cats.add(c); }
  }
  for (const c of WHATSCHAN_CATEGORIES) {
    if (c.includes(ql) || ql.includes(c)) cats.add(c);
  }

  // ③ جلب التصنيفات بالتوازي (حد 3 لعدم إغراق الموقع)
  const catList = [...cats].slice(0, 3);
  const sources = { search: base.length };
  await Promise.all(catList.map(async (c) => {
    try {
      const tiles = await browseCategory(c, { fetchImpl });
      sources[c] = tiles.length;
      add(tiles, c);
    } catch { sources[c] = 0; }
  }));

  return {
    results: merged,
    sources,
    exhausted: merged.length < limit,
    categoriesUsed: catList,
  };
}

/** 📄 صفحة قناة واحدة */
export async function getChannelPage(slug, { fetchImpl = globalThis.fetch } = {}) {
  const clean = String(slug || '').trim().replace(/[^A-Za-z0-9_\-\u0600-\u06FF]/g, '');
  if (!clean) throw new ChannelSearchError('معرّف القناة غير صالح');
  const html = await fetchHtml(`${BASE}/channel/${encodeURIComponent(clean)}/`, fetchImpl);
  return parseChannelPage(html, clean);
}

/**
 * يستخرج بيانات صفحة قناة واحدة.
 * الصفحة تستخدم بنية مختلفة عن كروت البحث: h1.ch-name · b.fol · img.ava
 * والأهم فيها: رابط واتساب الحقيقي (whatsapp.com/channel/<code>) = كود الدعوة.
 */
export function parseChannelPage(html, slug = '') {
  const source = String(html || '');
  if (!source.trim()) throw new ChannelSearchError('صفحة القناة فارغة');

  // ① بنية صفحة القناة
  const h1 = source.match(/<h1[^>]*class="ch-name"[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  if (h1) {
    const name = decode(h1.replace(/<span[^>]*>([\s\S]*?)<\/span>/gi, '').replace(/<[^>]+>/g, ' ').trim());
    const followersLabel = decode(source.match(/<b[^>]*class="fol"[^>]*>([\s\S]*?)<\/b>/i)?.[1] || '').trim();
    const heroImg = source.match(/<div class="ch-top">[\s\S]*?<img\b[^>]*\bsrc="([^"]+)"/i)?.[1]
      || source.match(/property="og:image"[^>]*content="([^"]+)"/i)?.[1] || '';
    const inviteCode = source.match(/whatsapp\.com\/channel\/([0-9A-Za-z]{10,})/i)?.[1] || null;
    const category = decode(source.match(/href="\/categories\/[^"]*"[^>]*>([^<]+)</i)?.[1] || '').trim() || null;
    return {
      slug: slug || (source.match(/rel="canonical"[^>]*href="[^"]*\/channel\/([^/"]+)/i)?.[1] || ''),
      name: name || slug,
      followers: parseFollowers(followersLabel),
      followersLabel: followersLabel || null,
      imageUrl: unwrapImageSrc(heroImg),
      inviteCode,
      category,
      pageUrl: `${BASE}/channel/${slug}/`,
    };
  }

  // ② احتياط: كرت بحث
  const [tile] = parseChannelTiles(source);
  if (tile) return { ...tile, inviteCode: null, category: null };

  // ③ احتياط أخير: og:*
  const title = decode(source.match(/property="og:title"[^>]*content="([^"]+)"/i)?.[1] || '');
  const image = unwrapImageSrc(source.match(/property="og:image"[^>]*content="([^"]+)"/i)?.[1] || '');
  if (!title && !image) throw new ChannelSearchError('لم أجد بيانات هذه القناة');
  const followersLabel = decode(source.match(/([\d.,]+\s*[KMB]?)\s*(?:متابع|followers)/i)?.[0] || '');
  return {
    slug,
    name: title.replace(/\s*[–-]\s*(رابط|WhatsApp).*$/i, '').replace(/\s*على واتساب.*$/i, '').trim() || slug,
    followers: parseFollowers(followersLabel),
    followersLabel: followersLabel || null,
    imageUrl: image,
    inviteCode: source.match(/whatsapp\.com\/channel\/([0-9A-Za-z]{10,})/i)?.[1] || null,
    category: null,
    pageUrl: `${BASE}/channel/${slug}/`,
  };
}

// ── تخزين الصور محلياً ─────────────────────────────────────────
export const channelMediaRoot = () => path.resolve('data', 'channel-images');
const safeKey = (v) => String(v || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

/**
 * ينزّل صورة القناة ويحفظها كملف حقيقي.
 * يعيد المسار النسبي (يُخدَم عبر /api/fw/channel/image) أو null.
 */
export async function cacheChannelImage({ slug, imageUrl, fetchImpl = globalThis.fetch }) {
  if (!imageUrl) return null;
  const key = safeKey(slug);
  if (!key) return null;
  const dir = channelMediaRoot();
  await mkdir(dir, { recursive: true });
  const name = `${key}.img`;
  const full = path.join(dir, name);
  try {
    const s = await stat(full);
    if (s.size > 0) return name; // موجودة مسبقاً
  } catch { }
  try {
    const res = await fetchImpl(imageUrl, {
      headers: { 'user-agent': UA, accept: 'image/*' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
    await writeFile(full, buf);
    return name;
  } catch { return null; }
}

/** يقرأ صورة محفوظة (مع نوعها الحقيقي من البايتات) */
export async function readChannelImage(name) {
  const clean = path.basename(String(name || ''));
  if (!/^[a-zA-Z0-9_-]+\.img$/.test(clean)) return null;
  const full = path.join(channelMediaRoot(), clean);
  let buf;
  try { buf = await readFile(full); } catch { return null; }
  if (!buf.length) return null;
  const mime = buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png'
    : buf[0] === 0x47 && buf[1] === 0x49 ? 'image/gif'
      : buf[0] === 0x52 && buf[1] === 0x49 ? 'image/webp'
        : 'image/jpeg';
  return { buffer: buf, mime };
}
