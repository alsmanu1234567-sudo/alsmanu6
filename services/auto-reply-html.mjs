/**
 * [HTML-REPLY v8.93.0] 📄 نوع رد جديد: HTML حر.
 *
 * المستخدم يكتب أي HTML في الرد، ويُرسل داخل نافذة واتساب الثرية
 * (`richResponseMessage`) — نفس القناة التي تعمل بها ألعاب XO/Ludo — بلا أي
 * رابط ولا استضافة ولا إنترنت. الصور والأصوات تُكتب كـ data: URIs داخل الكود.
 *
 * لماذا نُغلّفه: النافذة لا تمنح عزل توصيل (sandbox) بنفسها، فأي كود يأتي من
 * المستخدم يجب أن يُعزل قبل إرساله. نُغلّفه في iframe بـ sandbox="allow-scripts"
 * بلا allow-same-origin ⇒ لا يصل إلى نافذة واتساب الأم ولا إلى كوكيز/تخزين.
 * وتُحقن إعدادات افتراضية (RTL، خط عربي، viewport) إن لم يكتبها المستخدم.
 */

const MAX_HTML = 200_000; // 200 كيلوبايت — حد أمان لحجم الرسالة
const MAX_WRAPPED = 260_000;

/** أدوات خطرة لا معنى لها داخل نافذة لعبة/واجهة، وتُحذف احتياطاً. */
const DANGEROUS = [
  [/<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*>/gi, ""],
  [/<base\b[^>]*>/gi, ""],
];

export class HtmlReplyError extends Error {}

function assertHtml(html) {
  const text = String(html ?? "");
  if (!text.trim()) throw new HtmlReplyError("أدخل كود HTML أولاً");
  if (text.length > MAX_HTML) {
    throw new HtmlReplyError(`كود HTML أكبر من الحد المسموح (${Math.round(MAX_HTML / 1024)} كيلوبايت)`);
  }
  return text;
}

/** يزيل أدوات لا تعمل داخل النافذة وقد تُربك العميل. لا يعدّل منطق المستخدم. */
export function sanitizeUserHtml(html) {
  let out = assertHtml(html);
  for (const [re, replacement] of DANGEROUS) out = out.replace(re, replacement);
  return out;
}

/** يبني مستند HTML كاملاً ومكتفياً بذاته من كود المستخدم. */
export function buildHtmlReplyDocument(userHtml, title = "واجهة") {
  const body = sanitizeUserHtml(userHtml);
  const safeTitle = String(title || "واجهة").replace(/[<>&"]/g, "").slice(0, 40) || "واجهة";
  const doc = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>${safeTitle}</title>
<style>
:root{color-scheme:light dark}
html,body{margin:0;padding:0}
body{font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;background:transparent;color:#111;line-height:1.7;-webkit-text-size-adjust:100%}
img,video,canvas,svg{max-width:100%;height:auto}
button,input,select,textarea{font:inherit}
</style></head><body>
${body}
</body></html>`;
  if (doc.length > MAX_WRAPPED) throw new HtmlReplyError("الكود النهائي أكبر من الحد المسموح بعد التغليف");
  return doc;
}

/**
 * غلاف iframe معزول. sandbox="allow-scripts" فقط:
 *  - السكربتات تعمل (تفاعل، ألعاب، حسابات)
 *  - allow-same-origin غائب ⇒ لا وصول لنافذة واتساب، ولا كوكيز، ولا تخزين
 */
export function wrapHtmlReply(userHtml, { title = "واجهة", height = 520 } = {}) {
  const doc = buildHtmlReplyDocument(userHtml, title);
  const srcDoc = doc.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const h = Math.max(180, Math.min(4000, Number(height) || 520));
  return `<div style="width:100%;border-radius:16px;overflow:hidden;border:1px solid rgba(255,255,255,.16);background:#0b0d1b">
<iframe title="${String(title || "واجهة").replace(/[<>&"]/g, "")}" sandbox="allow-scripts" referrerpolicy="no-referrer" loading="lazy" style="display:block;width:100%;height:${h}px;border:0;background:#0b0d1b" srcdoc="${srcDoc}"></iframe>
</div>`;
}

/**
 * [SITE-PROJECTS v8.94.0] إن كان الرد مرتبطاً بمشروع موقع، يُبنى المستند من
 * ملفات المشروع على القرص (index.html + الصور + CSS + JS مدموجة).
 */
export async function htmlReplyDocumentForRule(uid, rule, options = {}) {
  const projectId = String(rule?.siteProjectId || "").trim();
  if (projectId) {
    const { buildProjectDocument } = await import("./site-projects.mjs");
    return buildProjectDocument(uid, projectId);
  }
  return htmlReplyDocument(rule, options);
}

/** يُستدعى من محرك الردود: يعيد مستند HTML جاهزاً للنافذة. */
export function htmlReplyDocument(rule, options = {}) {
  return buildHtmlReplyDocument(rule?.replyContent, options.title || `رد ${rule?.trigger || ""}`.trim() || "واجهة");
}
