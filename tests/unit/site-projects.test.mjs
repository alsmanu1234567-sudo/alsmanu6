import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import {
  createFromHtml,
  createProject,
  listProjects,
  listProjectFiles,
  writeProjectFile,
  readProjectFile,
  deleteProjectFile,
  deleteProject,
  buildProjectDocument,
  importFromUrl,
  isSafeRemoteUrl,
  resolveProjectFile,
  projectsRoot,
  SiteProjectError,
} from '../../services/site-projects.mjs';
import { htmlReplyDocumentForRule } from '../../services/auto-reply-html.mjs';
import { validateWebReply } from '../../dist/auto-reply-web.mjs';

const UID = 'sites-test-user';
const cleanup = () => rm(projectsRoot(UID), { recursive: true, force: true });

test('code → project writes a real index.html on disk', async () => {
  await cleanup();
  try {
    const r = await createFromHtml(UID, '<h1>مرحبا</h1><img src="assets/a.png">', { name: 'موقعي' });
    const files = await listProjectFiles(UID, r.id);
    assert.deepEqual(files.map((f) => f.name), ['index.html']);
    const read = await readProjectFile(UID, r.id, 'index.html');
    assert.match(read.text, /مرحبا/);
    const list = await listProjects(UID);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'موقعي');
    assert.equal(list[0].source, 'editor');
  } finally { await cleanup(); }
});

test('files are editable and assets live in visible folders', async () => {
  await cleanup();
  try {
    const p = await createProject(UID, { name: 'assets test' });
    await writeProjectFile(UID, p.id, 'index.html', '<link rel="stylesheet" href="css/s.css"><img src="assets/x.png">');
    await writeProjectFile(UID, p.id, 'css/s.css', 'body{color:red}');
    await writeProjectFile(UID, p.id, 'assets/x.png', Buffer.from('89504e47', 'hex').toString('base64'), { base64: true });
    const names = (await listProjectFiles(UID, p.id)).map((f) => f.name).sort();
    assert.deepEqual(names, ['assets/x.png', 'css/s.css', 'index.html']);
    const css = await readProjectFile(UID, p.id, 'css/s.css');
    assert.equal(css.text, 'body{color:red}');
    // تعديل ملف موجود
    await writeProjectFile(UID, p.id, 'css/s.css', 'body{color:blue}');
    assert.equal((await readProjectFile(UID, p.id, 'css/s.css')).text, 'body{color:blue}');
  } finally { await cleanup(); }
});

test('path traversal is refused', async () => {
  await cleanup();
  try {
    const p = await createProject(UID, { name: 'guard' });
    for (const bad of ['../x.html', 'a/../../b', '/etc/passwd', 'a//b', '']) {
      await assert.rejects(() => writeProjectFile(UID, p.id, bad, 'x'), SiteProjectError, `allowed ${bad}`);
    }
    const root = projectsRoot(UID);
    assert.throws(() => resolveProjectFile(root, '../../etc/passwd'), SiteProjectError);
  } finally { await cleanup(); }
});

test('index.html cannot be deleted but other files can', async () => {
  await cleanup();
  try {
    const p = await createProject(UID, { name: 'del' });
    await writeProjectFile(UID, p.id, 'index.html', '<b>x</b>');
    await writeProjectFile(UID, p.id, 'a.txt', 'a');
    await assert.rejects(() => deleteProjectFile(UID, p.id, 'index.html'), /index\.html/);
    await deleteProjectFile(UID, p.id, 'a.txt');
    assert.deepEqual((await listProjectFiles(UID, p.id)).map((f) => f.name), ['index.html']);
    await deleteProject(UID, p.id);
    assert.deepEqual(await listProjects(UID), []);
  } finally { await cleanup(); }
});

test('preview document inlines local assets as data URIs', async () => {
  await cleanup();
  try {
    const p = await createProject(UID, { name: 'inline' });
    await writeProjectFile(UID, p.id, 'index.html',
      '<!doctype html><html><head><link rel="stylesheet" href="s.css"></head><body><img src="a.png"><script src="j.js"></script></body></html>');
    await writeProjectFile(UID, p.id, 's.css', 'body{background:url(bg.png)}');
    await writeProjectFile(UID, p.id, 'a.png', Buffer.from('89504e470d0a1a0a', 'hex').toString('base64'), { base64: true });
    await writeProjectFile(UID, p.id, 'j.js', 'console.log(42)');
    const doc = await buildProjectDocument(UID, p.id);
    assert.match(doc, /data:image\/png;base64/);
    assert.match(doc, /<style>body\{background:url\(bg\.png\)\}<\/style>/);
    assert.match(doc, /<script>console\.log\(42\)<\/script>/);
    assert.doesNotMatch(doc, /src="a\.png"/);
  } finally { await cleanup(); }
});

test('SSRF guard blocks internal targets and odd schemes', () => {
  assert.equal(isSafeRemoteUrl('https://example.com'), true);
  for (const bad of ['http://localhost/x', 'http://127.0.0.1/', 'http://10.0.0.5/',
    'http://192.168.1.1/', 'http://172.20.0.1/', 'http://169.254.169.254/latest',
    'file:///etc/passwd', 'ftp://example.com', 'not a url']) {
    assert.equal(isSafeRemoteUrl(bad), false, `allowed ${bad}`);
  }
});

test('import from url downloads page, images, css, js and rewrites refs', async () => {
  await cleanup();
  const original = globalThis.fetch;
  const page = '<!doctype html><html><head><link rel="stylesheet" href="/s.css"></head><body><img src="/a.png"><script src="/j.js"></script></body></html>';
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/s.css')) return new Response('body{background:url(/bg.png)}', { headers: { 'content-type': 'text/css' } });
    if (u.endsWith('/a.png') || u.endsWith('/bg.png')) return new Response(png, { headers: { 'content-type': 'image/png' } });
    if (u.endsWith('/j.js')) return new Response('console.log(1)', { headers: { 'content-type': 'text/javascript' } });
    return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  };
  try {
    const r = await importFromUrl(UID, 'https://example.com/page');
    const names = r.files.map((f) => f.name).sort();
    assert.ok(names.includes('index.html'));
    assert.ok(names.includes('assets/a.png'));
    assert.ok(names.includes('assets/s.css'));
    assert.ok(names.includes('assets/j.js'));
    assert.ok(names.includes('assets/bg.png'), 'صورة داخل CSS يجب أن تُنزَّل أيضاً');
    assert.equal(r.failed.length, 0);
    const idx = (await readProjectFile(UID, r.id, 'index.html')).text;
    assert.match(idx, /assets\/a\.png/);
    assert.doesNotMatch(idx, /src="\/a\.png"/);
    const proj = (await listProjects(UID)).find((p) => p.id === r.id);
    assert.equal(proj.source, 'url');
    assert.equal(proj.url, 'https://example.com/page');
  } finally { globalThis.fetch = original; await cleanup(); }
});

test('import refuses an unsafe url before any fetch', async () => {
  await assert.rejects(() => importFromUrl(UID, 'http://127.0.0.1/x'), /شبكة داخلية/);
});

test('reply rule can point at a project instead of inline code', async () => {
  await cleanup();
  try {
    const p = await createFromHtml(UID, '<h2>من المشروع</h2>', { name: 'reply' });
    const rule = validateWebReply(UID, {
      trigger: 'موقع', replyType: 'html', replyContent: '', siteProjectId: p.id,
    });
    assert.equal(rule.siteProjectId, p.id);
    const doc = await htmlReplyDocumentForRule(UID, rule);
    assert.match(doc, /من المشروع/);
    // النوع غير html لا يحتفظ بالمشروع
    const txt = validateWebReply(UID, { trigger: 'ن', replyType: 'text', replyContent: 'x' }, rule);
    assert.equal(txt.siteProjectId, undefined);
  } finally { await cleanup(); }
});

test('html reply still refuses empty content when no project is linked', () => {
  assert.throws(() => validateWebReply(UID, { trigger: 'x', replyType: 'html', replyContent: '' }), /HTML|مشروع/);
});

test('guard: routes and studio UI are wired', async () => {
  const fs = await import('node:fs/promises');
  const read = (p) => fs.readFile(new URL(p, import.meta.url), 'utf8');
  const [web, ui, engine] = await Promise.all([
    read('../../dist/webapp.mjs'), read('../../public/auto-replies.js'), read('../../dist/index.mjs'),
  ]);
  for (const route of ['/api/sites/list', '/api/sites/from-html', '/api/sites/import',
    '/api/sites/files', '/api/sites/file', '/api/sites/preview', '/api/sites/delete']) {
    assert.match(web, new RegExp(route.replace(/\//g, '\\/')), `missing route ${route}`);
  }
  assert.match(web, /Content-Security-Policy.*sandbox allow-scripts/, 'preview must be sandboxed by CSP');
  assert.match(ui, /wireHtmlStudio/, 'studio wiring missing');
  assert.match(ui, /data-site-studio/, 'studio markup missing');
  assert.match(engine, /htmlReplyDocumentForRule/, 'engine must use the project-aware builder');
});

test('guard: no raw fetch without the webapp token header', async () => {
  const fs = await import('node:fs/promises');
  const src = await fs.readFile(new URL('../../public/auto-replies.js', import.meta.url), 'utf8');
  assert.match(src, /x-webapp-token/, 'كل fetch يجب أن يحمل ترويسة التوكن');
  const bare = [...src.matchAll(/fetch\([^)]*\)/g)].filter((m) => !/x-webapp-token/.test(m[0]));
  assert.deepEqual(bare.map((m) => m[0].slice(0, 40)), [], 'fetch بلا توكن');
});
