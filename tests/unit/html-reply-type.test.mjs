import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHtmlReplyDocument,
  wrapHtmlReply,
  sanitizeUserHtml,
  htmlReplyDocument,
  HtmlReplyError,
} from '../../services/auto-reply-html.mjs';
import { validateWebReply } from '../../dist/auto-reply-web.mjs';

const UID = 'html-user';

test('html type is accepted and stored as-is', () => {
  const code = '<h1>مرحباً</h1><button onclick="this.textContent=1">اضغط</button>';
  const rule = validateWebReply(UID, {
    trigger: 'واجهة', triggerType: 'exact', replyType: 'html', replyContent: code,
  });
  assert.equal(rule.replyType, 'html');
  assert.equal(rule.replyContent, code);
});

test('html type rejects empty content', () => {
  assert.throws(
    () => validateWebReply(UID, { trigger: 'و', replyType: 'html', replyContent: '   ' }),
    /HTML/,
  );
});

test('html type rejects content above 200 KB', () => {
  assert.throws(
    () => validateWebReply(UID, { trigger: 'و', replyType: 'html', replyContent: 'x'.repeat(200_001) }),
    /محتوى الرد طويل جداً/,
  );
});

test('document is self-contained, RTL, and keeps user markup + scripts', () => {
  const doc = buildHtmlReplyDocument('<div id="a">مرحبا</div><script>document.title="x"</script>', 'اختبار');
  assert.match(doc, /^<!doctype html>/i);
  assert.match(doc, /lang="ar"/);
  assert.match(doc, /dir="rtl"/);
  assert.match(doc, /<div id="a">مرحبا<\/div>/);
  assert.match(doc, /<script>document\.title="x"<\/script>/, 'سكربت المستخدم يجب أن يبقى');
  assert.match(doc, /viewport/);
});

test('dangerous head tags are stripped without mangling the body', () => {
  const html = '<base href="https://evil"><meta http-equiv="refresh" content="0;url=https://x"><p>سليم</p>';
  const clean = sanitizeUserHtml(html);
  assert.doesNotMatch(clean, /<base/i);
  assert.doesNotMatch(clean, /http-equiv/i);
  assert.match(clean, /<p>سليم<\/p>/);
});

test('iframe wrapper is sandboxed with allow-scripts only (no same-origin escape)', () => {
  const wrapped = wrapHtmlReply('<p>hi</p>', { title: 'واجهة' });
  assert.match(wrapped, /<iframe/);
  assert.match(wrapped, /sandbox="allow-scripts"/);
  assert.doesNotMatch(wrapped, /allow-same-origin/, 'allow-same-origin يفتح الوصول لنافذة واتساب — ممنوع');
  assert.match(wrapped, /srcdoc="/);
});

test('quotes and ampersands in user html are escaped for the srcdoc attribute', () => {
  const wrapped = wrapHtmlReply('<a href="https://x?a=1&b=2">x</a>');
  assert.match(wrapped, /&amp;quot;|&quot;/, 'علامات الاقتباس تُهرَّب');
  assert.doesNotMatch(wrapped, /href="https:\/\/x\?a=1&b=2"/, 'الاقتباس الخام يكسر السمة');
});

test('htmlReplyDocument reads the rule and refuses empty content', () => {
  const doc = htmlReplyDocument({ trigger: 'عرض', replyContent: '<b>ok</b>' });
  assert.match(doc, /<b>ok<\/b>/);
  assert.throws(() => htmlReplyDocument({ trigger: 'x', replyContent: '' }), HtmlReplyError);
});

test('guard: the reply type is wired end-to-end (engine, web, UI, bot)', async () => {
  const fs = await import('node:fs/promises');
  const read = (p) => fs.readFile(new URL(p, import.meta.url), 'utf8');
  const [index, web, ui, bot] = await Promise.all([
    read('../../dist/index.mjs'),
    read('../../dist/auto-reply-web.mjs'),
    read('../../public/auto-replies.js'),
    read('../../dist/auto-reply.mjs'),
  ]);
  assert.match(index, /reply\.replyType === 'html'/, 'لا يوجد فرع تنفيذ في محرك الردود');
  assert.match(index, /htmlReplyDocument/, 'المحرك لا يستدعي باني مستند HTML');
  assert.match(web, /\['.*'html'\]|'html'\]\)/, 'النوع غير مسموح في تحقق الويب');
  assert.match(ui, /html:'📄 واجهة HTML حرة'/, 'النوع غير معروض في واجهة الويب');
  assert.match(ui, /type==='html'\)return area\('arContent'/, 'لا يوجد محرر كود في واجهة الويب');
  assert.match(bot, /html:\s+"📄/, 'لا يوجد تلميح للنوع في بوت تلجرام');
  assert.match(index, /callback_data: "rtype_html"/, 'لا يوجد زر للنوع في قائمة بوت تلجرام');
});
