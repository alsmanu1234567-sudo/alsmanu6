import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import {
  createFromHtml,
  listProjects,
  listProjectFiles,
  readProjectFile,
  projectsRoot,
} from '../../services/site-projects.mjs';

const UID = 'autocreate-user';
const cleanup = () => rm(projectsRoot(UID), { recursive: true, force: true });

test('the API creates a project from code alone — no separate "create" step', async () => {
  await cleanup();
  try {
    const r = await createFromHtml(UID, '<h1>موقعي</h1>');
    assert.ok(r.id, 'يجب أن يُنشأ المشروع تلقائياً');
    assert.equal(r.files.length, 1);
    const read = await readProjectFile(UID, r.id, 'index.html');
    assert.match(read.text, /موقعي/);
  } finally { await cleanup(); }
});

test('writing code twice into the same project overwrites index.html (no duplicates)', async () => {
  await cleanup();
  try {
    const first = await createFromHtml(UID, '<h1>النسخة الأولى</h1>', { name: 'تجربة' });
    const second = await createFromHtml(UID, '<h1>النسخة الثانية</h1>', { projectId: first.id });
    assert.equal(second.id, first.id, 'يجب أن يبقى المشروع نفسه');
    const projects = await listProjects(UID);
    assert.equal(projects.length, 1, 'لا يُنشأ مشروع جديد عند كل حفظ');
    const read = await readProjectFile(UID, first.id, 'index.html');
    assert.match(read.text, /الثانية/);
    assert.deepEqual((await listProjectFiles(UID, first.id)).map((f) => f.name), ['index.html']);
  } finally { await cleanup(); }
});

test('the name typed above the code is used for the project', async () => {
  await cleanup();
  try {
    const r = await createFromHtml(UID, '<p>x</p>', { name: 'متجر أحمد' });
    const [p] = await listProjects(UID);
    assert.equal(p.name, 'متجر أحمد');
    assert.equal(p.id, r.id);
  } finally { await cleanup(); }
});

test('guard: the studio has no manual create button and autosaves on typing', async () => {
  const fs = await import('node:fs/promises');
  const ui = await fs.readFile(new URL('../../public/auto-replies.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /arSiteFromCode/, 'زر «إنشاء من الكود» يجب أن يكون محذوفاً');
  assert.match(ui, /async function autosaveCode/, 'لا يوجد حفظ تلقائي');
  assert.match(ui, /addEventListener\('input'/, 'لا يراقب الكتابة في مربع الكود');
  assert.doesNotMatch(ui, /أنشئ مشروعاً أولاً/, 'لا يجب أن يُطلب من المستخدم إنشاء مشروع يدوياً');
  // الحفظ ينشئ المشروع قبل حفظ الرد
  assert.match(ui, /payload\.siteProjectId=r\.id/, 'حفظ الرد لا يربط المشروع تلقائياً');
});
