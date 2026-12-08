/**
 * [SITE-PROJECTS v8.94.0] 📦 مشاريع مواقع حقيقية على القرص.
 *
 * كل مشروع = مجلد ظاهر تحت data/site-projects/<uid>/<projectId>/ فيه index.html
 * وملفاته وصوره محفوظة كملفات فعلية يمكن فتحها وتعديلها وتحميلها.
 *
 * ثلاثة مداخل:
 *   1) كود HTML مباشر        → index.html
 *   2) ملف index.html مرفوع   → index.html
 *   3) رابط موقع             → يُحمَّل: HTML + الصور + CSS + JS، مع إعادة كتابة
 *                              كل مرجع ليصبح محلياً (assets/...)
 *
 * عند الإرسال في واتساب تُدمج الملفات المحلية كـ data: URIs داخل مستند واحد
 * (النافذة الثرية لا تستطيع طلب ملفات من السيرفر).
 */
import { mkdir, readFile, writeFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_HTML = 200_000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;      // 5MB للملف الواحد
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;    // 25MB للمشروع
const MAX_ASSETS = 40;
const FETCH_TIMEOUT_MS = 20_000;
const INLINE_LIMIT = 3 * 1024 * 1024;        // ما يُدمج داخل النافذة

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm',
};
const EXT_FOR_MIME = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp',
  'image/svg+xml': '.svg', 'image/avif': '.avif', 'image/x-icon': '.ico',
  'text/css': '.css', 'text/javascript': '.js', 'application/javascript': '.js',
  'font/woff': '.woff', 'font/woff2': '.woff2',
};

export class SiteProjectError extends Error {}

const safeSeg = (v, label) => {
  const s = String(v ?? '').trim();
  if (!s) throw new SiteProjectError(`${label} مطلوب`);
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(s)) throw new SiteProjectError(`${label} غير صالح`);
  return s;
};
export const safeUid = (uid) => String(uid ?? '').replace(/[^a-zA-Z0-9_-]/g, '_') || 'anon';

/** مسار ملف داخل مشروع — يرفض أي محاولة خروج عن المجلد. */
export function resolveProjectFile(root, name) {
  const raw = String(name ?? '').trim();
  // مسار مطلق أو مسار قرص أو UNC ⇒ مرفوض صراحةً (لا تحويل صامت)
  if (/^([/\\]|[a-zA-Z]:)/.test(raw)) throw new SiteProjectError('يجب أن يكون المسار نسبياً داخل المشروع');
  const clean = raw.replace(/\\/g, '/').trim();
  if (!clean || clean.includes('\0')) throw new SiteProjectError('اسم الملف مطلوب');
  if (clean.split('/').some((seg) => seg === '..' || seg === '')) throw new SiteProjectError('مسار ملف غير صالح');
  if (clean.length > 180) throw new SiteProjectError('اسم الملف طويل جداً');
  const full = path.resolve(root, clean);
  const base = path.resolve(root);
  if (full !== base && !full.startsWith(base + path.sep)) throw new SiteProjectError('مسار ملف غير صالح');
  return { full, clean };
}

export const projectsRoot = (uid) => path.resolve('data', 'site-projects', safeUid(uid));
export const projectDir = (uid, projectId) => path.join(projectsRoot(uid), safeSeg(projectId, 'معرّف المشروع'));

async function ensureDir(dir) { await mkdir(dir, { recursive: true }); return dir; }

async function readManifest(dir) {
  try { return JSON.parse(await readFile(path.join(dir, 'project.json'), 'utf8')); }
  catch { return { id: path.basename(dir), name: path.basename(dir), createdAt: null, source: 'unknown' }; }
}
async function writeManifest(dir, data) {
  await writeFile(path.join(dir, 'project.json'), JSON.stringify(data, null, 2), 'utf8');
}

export async function listProjects(uid) {
  const root = projectsRoot(uid);
  let names = [];
  try { names = await readdir(root); } catch { return []; }
  const out = [];
  for (const name of names) {
    const dir = path.join(root, name);
    let s;
    try { s = await stat(dir); } catch { continue; }
    if (!s.isDirectory()) continue;
    const m = await readManifest(dir);
    const files = await walk(dir).catch(() => []);
    const total = files.reduce((sum, f) => sum + (f.size || 0), 0);
    out.push({ id: name, name: m.name || name, source: m.source || 'unknown', createdAt: m.createdAt || null, url: m.url || null, files: files.length, bytes: total });
  }
  return out.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function walk(dir, base = dir, acc = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, base, acc);
    else if (e.isFile()) {
      const s = await stat(full);
      acc.push({ name: path.relative(base, full).split(path.sep).join('/'), size: s.size, mtime: s.mtimeMs });
    }
  }
  return acc;
}

export async function listProjectFiles(uid, projectId) {
  const dir = projectDir(uid, projectId);
  await stat(dir).catch(() => { throw new SiteProjectError('المشروع غير موجود'); });
  return walk(dir).then((files) => files.filter((f) => f.name !== 'project.json'));
}

export async function readProjectFile(uid, projectId, name) {
  const dir = projectDir(uid, projectId);
  const { full, clean } = resolveProjectFile(dir, name);
  const buf = await readFile(full).catch(() => { throw new SiteProjectError('الملف غير موجود'); });
  if (buf.length > MAX_FILE_BYTES) throw new SiteProjectError('الملف أكبر من الحد');
  const ext = path.extname(clean).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const isText = mime.startsWith('text/') || mime.includes('json') || mime.includes('svg');
  return { name: clean, mime, size: buf.length, text: isText ? buf.toString('utf8') : null, buffer: isText ? null : buf };
}

export async function writeProjectFile(uid, projectId, name, content, { base64 = false } = {}) {
  const dir = await ensureDir(projectDir(uid, projectId));
  const { full, clean } = resolveProjectFile(dir, name);
  const isIndex = clean === 'index.html' || clean === 'index.htm';
  const buf = base64 ? Buffer.from(String(content || ''), 'base64') : Buffer.from(String(content ?? ''), 'utf8');
  if (buf.length > MAX_FILE_BYTES) throw new SiteProjectError(`الملف أكبر من ${Math.round(MAX_FILE_BYTES / 1048576)} ميجابايت`);
  if (isIndex && buf.length > MAX_HTML) throw new SiteProjectError('index.html أكبر من 200 كيلوبايت');
  if (base64 && isIndex) throw new SiteProjectError('index.html يُكتب كنص لا كملف ثنائي');
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, buf);
  return { name: clean, size: buf.length };
}

export async function deleteProjectFile(uid, projectId, name) {
  const dir = projectDir(uid, projectId);
  const { full, clean } = resolveProjectFile(dir, name);
  if (clean === 'index.html') throw new SiteProjectError('لا يمكن حذف index.html');
  await rm(full, { force: true });
  return { ok: true, name: clean };
}

export async function deleteProject(uid, projectId) {
  await rm(projectDir(uid, projectId), { recursive: true, force: true });
  return { ok: true };
}

export async function createProject(uid, { name, source = 'editor', url = null } = {}) {
  const id = randomUUID().slice(0, 8);
  const dir = await ensureDir(projectDir(uid, id));
  await writeManifest(dir, {
    id, name: String(name || 'موقع').slice(0, 60), source, url,
    createdAt: new Date().toISOString(),
  });
  return { id, name: String(name || 'موقع').slice(0, 60), source, files: 0 };
}

/** إنشاء مشروع من كود HTML مباشر. */
export async function createFromHtml(uid, html, { name, projectId = null } = {}) {
  const text = String(html ?? '');
  if (!text.trim()) throw new SiteProjectError('أدخل كود HTML');
  if (Buffer.byteLength(text) > MAX_HTML) throw new SiteProjectError('الكود أكبر من 200 كيلوبايت');
  const project = projectId ? { id: safeSeg(projectId, 'معرّف المشروع') } : await createProject(uid, { name, source: 'editor' });
  await writeProjectFile(uid, project.id, 'index.html', text);
  const dir = projectDir(uid, project.id);
  await writeManifest(dir, { ...(await readManifest(dir)), id: project.id, source: 'editor', name: name || (await readManifest(dir)).name });
  return { id: project.id, files: await listProjectFiles(uid, project.id) };
}

// ── حماية SSRF: لا نلمس شبكة داخلية ────────────────────────────────
export function isSafeRemoteUrl(value) {
  let u;
  try { u = new URL(String(value || '')); } catch { return false; }
  if (!['http:', 'https:'].includes(u.protocol)) return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 169 && b === 254) return false;
  }
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return false;
  return true;
}

async function fetchBinary(url, fetchImpl) {
  const res = await fetchImpl(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; SiteImporter/1.0)', accept: '*/*' },
  });
  if (!res.ok) throw new SiteProjectError(`تعذر تحميل ${url} (${res.status})`);
  const ct = String(res.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_FILE_BYTES) throw new SiteProjectError(`الملف كبير جداً: ${url}`);
  return { buffer: buf, contentType: ct, res };
}

function extFor(url, contentType) {
  const byMime = EXT_FOR_MIME[contentType];
  if (byMime) return byMime;
  const ext = path.extname(new URL(url).pathname).toLowerCase();
  if (ext && /^\.[a-z0-9]{1,5}$/.test(ext)) return ext;
  return '.bin';
}

function assetName(url, contentType, taken) {
  const u = new URL(url);
  const base = path.basename(u.pathname).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'file';
  const stem = base.includes('.') ? base.slice(0, base.lastIndexOf('.')) : base;
  const ext = extFor(url, contentType);
  let name = `assets/${stem}${ext}`;
  let i = 2;
  while (taken.has(name)) name = `assets/${stem}-${i++}${ext}`;
  taken.add(name);
  return name;
}

/**
 * استيراد موقع من رابط: يحمّل HTML، ثم الصور وCSS وJS التي يشير إليها،
 * ويعيد كتابة كل مرجع إلى مسار محلي داخل المشروع.
 */
export async function importFromUrl(uid, url, { name, fetchImpl = globalThis.fetch } = {}) {
  if (!isSafeRemoteUrl(url)) throw new SiteProjectError('رابط غير صالح أو يشير لشبكة داخلية');
  const project = await createProject(uid, { name: name || new URL(url).hostname, source: 'url', url });

  let html;
  const downloaded = [];
  const failed = [];
  let totalBytes = 0;
  try {
    const page = await fetchBinary(url, fetchImpl);
    totalBytes += page.buffer.length;
    html = page.buffer.toString('utf8');
  } catch (err) {
    await deleteProject(uid, project.id).catch(() => {});
    throw new SiteProjectError(`تعذر تحميل الصفحة: ${err?.message || err}`);
  }

  const taken = new Set();
  const map = new Map(); // absolute url -> local path

  async function grab(absUrl) {
    if (map.has(absUrl)) return map.get(absUrl);
    if (!isSafeRemoteUrl(absUrl)) return null;
    if (downloaded.length >= MAX_ASSETS) return null;
    if (totalBytes > MAX_TOTAL_BYTES) return null;
    try {
      const got = await fetchBinary(absUrl, fetchImpl);
      totalBytes += got.buffer.length;
      const local = assetName(absUrl, got.contentType, taken);
      await writeProjectFile(uid, project.id, local, got.buffer.toString('base64'), { base64: true });
      map.set(absUrl, local);
      downloaded.push({ url: absUrl, file: local, bytes: got.buffer.length });
      return local;
    } catch (err) {
      failed.push({ url: absUrl, reason: String(err?.message || err).slice(0, 120) });
      return null;
    }
  }

  const resolveRef = (ref) => {
    try { return new URL(String(ref).trim(), url).toString(); } catch { return null; }
  };

  // ── CSS: نزّل الورقة نفسها ثم url(...) داخلها ──
  const cssBlocks = [...html.matchAll(/<link\b[^>]*rel\s*=\s*["']?stylesheet["']?[^>]*>/gi)];
  for (const [tag] of cssBlocks) {
    const href = tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
    const abs = href && resolveRef(href);
    if (!abs) continue;
    try {
      const sheet = await fetchBinary(abs, fetchImpl);
      totalBytes += sheet.buffer.length;
      let css = sheet.buffer.toString('utf8');
      const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)].map((m) => m[1]).filter((u) => !u.startsWith('data:'));
      for (const ref of urls.slice(0, MAX_ASSETS)) {
        const absAsset = resolveRef2(ref, abs);
        if (!absAsset) continue;
        const local = await grab(absAsset);
        if (local) css = css.split(ref).join('../' + local);
      }
      const local = assetName(abs, 'text/css', taken);
      await writeProjectFile(uid, project.id, local, css);
      html = html.replace(tag, tag.replace(href, local));
    } catch (err) { failed.push({ url: abs, reason: String(err?.message || err).slice(0, 120) }); }
  }
  function resolveRef2(ref, baseUrl) { try { return new URL(String(ref).trim(), baseUrl).toString(); } catch { return null; } }

  // ── الصور والفيديو ──
  for (const [tag, attr, value] of matchAttr(html, /<img\b[^>]*>/gi, 'src')
    .concat(matchAttr(html, /<source\b[^>]*>/gi, 'src'))
    .concat(matchAttr(html, /<video\b[^>]*>/gi, 'poster'))) {
    if (String(value).startsWith('data:')) continue;
    const abs = resolveRef(value);
    if (!abs) continue;
    const local = await grab(abs);
    if (local) html = html.split(tag).join(tag.replace(value, local));
  }

  // ── السكربتات ──
  for (const [tag, , value] of matchAttr(html, /<script\b[^>]*>/gi, 'src')) {
    const abs = resolveRef(value);
    if (!abs) continue;
    const local = await grab(abs);
    if (local) html = html.split(tag).join(tag.replace(value, local));
  }

  // ── srcset ──
  for (const [tag] of matchAttr(html, /<img\b[^>]*>/gi, 'srcset')) {
    const set = tag.match(/srcset\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!set) continue;
    const parts = set.split(',').map((p) => p.trim()).filter(Boolean);
    const rebuilt = [];
    for (const part of parts) {
      const [ref, ...desc] = part.split(/\s+/);
      const abs = resolveRef(ref);
      const local = abs ? await grab(abs) : null;
      rebuilt.push([local || ref, ...desc].join(' '));
    }
    html = html.split(tag).join(tag.replace(set, rebuilt.join(', ')));
  }

  // أيقونة الموقع
  const icon = html.match(/<link\b[^>]*rel\s*=\s*["']?icon["']?[^>]*href\s*=\s*["']([^"']+)["']/i)?.[1];
  if (icon) {
    const abs = resolveRef(icon);
    const local = abs ? await grab(abs) : null;
    if (local) html = html.split(icon).join(local);
  }

  await writeProjectFile(uid, project.id, 'index.html', html);
  const dir = projectDir(uid, project.id);
  await writeManifest(dir, { ...(await readManifest(dir)), id: project.id, source: 'url', url, name: project.name, bytes: totalBytes, downloaded: downloaded.length, failed: failed.length });

  return {
    id: project.id,
    name: project.name,
    url,
    files: await listProjectFiles(uid, project.id),
    bytes: totalBytes,
    downloaded,
    failed,
  };
}

function matchAttr(html, re, attr) {
  const out = [];
  for (const m of html.matchAll(re)) {
    const tag = m[0];
    const value = tag.match(new RegExp(`${attr}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1];
    if (value) out.push([tag, attr, value]);
  }
  return out;
}

/**
 * يبني مستنداً مكتفياً بذاته من المشروع: index.html + كل ما يشير إليه
 * مدموجاً كـ data: URIs (النافذة لا تستطيع طلب ملفات).
 */
export async function buildProjectDocument(uid, projectId) {
  const dir = projectDir(uid, projectId);
  let html;
  try { html = await readFile(path.join(dir, 'index.html'), 'utf8'); }
  catch { throw new SiteProjectError('المشروع لا يحتوي index.html'); }

  let total = 0;
  async function inlineRef(ref) {
    if (!ref || String(ref).startsWith('data:') || /^[a-z]+:\/\//i.test(ref)) return ref;
    const clean = String(ref).replace(/^\.?\//, '');
    let full, name;
    try { const r = resolveProjectFile(dir, clean); full = r.full; name = r.clean; } catch { return ref; }
    let buf;
    try { buf = await readFile(full); } catch { return ref; }
    if (total + buf.length > INLINE_LIMIT) return ref; // يحتفظ بالمرجع إن تجاوز السقف
    total += buf.length;
    const ext = path.extname(name).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    return `data:${mime};base64,${buf.toString('base64')}`;
  }

  // <link rel=stylesheet> → <style> من السطر الأول لتفادي مشكلة المطابقة النصية
  for (const [tag] of matchAttr(html, /<link\b[^>]*>/gi, 'href')) {
    if (!/stylesheet/i.test(tag)) continue;
    const href = tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href || String(href).startsWith('data:')) continue;
    const css = await readFile(path.join(dir, String(href).replace(/^\.?\//, '')), 'utf8').catch(() => null);
    if (css !== null && total + Buffer.byteLength(css) <= INLINE_LIMIT) {
      total += Buffer.byteLength(css);
      html = html.split(tag).join(`<style>${css}</style>`);
    }
  }
  // <script src>
  for (const [tag] of matchAttr(html, /<script\b[^>]*>/gi, 'src')) {
    const src = tag.match(/src\s*=\s*["']([^"']+)["']/i)?.[1];
    const clean = String(src).replace(/^\.?\//, '');
    const code = await readFile(path.join(dir, clean), 'utf8').catch(() => null);
    if (code !== null && total + Buffer.byteLength(code) <= INLINE_LIMIT) {
      total += Buffer.byteLength(code);
      html = html.split(tag).join(`<script>${code}</script>`);
    }
  }
  // الصور وما شابه
  for (const [tag, , value] of matchAttr(html, /<img\b[^>]*>/gi, 'src')) {
    const inlined = await inlineRef(value);
    if (inlined !== value) html = html.split(tag).join(tag.replace(value, inlined));
  }
  for (const [tag] of matchAttr(html, /<video\b[^>]*>/gi, 'poster')) {
    const poster = tag.match(/poster\s*=\s*["']([^"']+)["']/i)?.[1];
    const inlined = await inlineRef(poster);
    if (inlined !== poster) html = html.split(tag).join(tag.replace(poster, inlined));
  }

  const doc = /^\s*<!doctype|^\s*<html/i.test(html)
    ? html
    : `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${html}</body></html>`;
  if (doc.length > INLINE_LIMIT + 400_000) throw new SiteProjectError('المشروع كبير جداً للإرسال في واتساب');
  return doc;
}
