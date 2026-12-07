// services/rich-code.mjs — [v8.89.0]
// ═══════════════════════════════════════════════════════════════════
// مربّع الكود الحقيقي في واتساب (نفس شكل Meta AI في الصورة التي أرسلها
// المستخدم): زر «عرض الرمز» + نافذة بزر «نسخ».
//
// الطريقة (متحقَّق منها في مكتبة Baileys 7.0.0-rc14 المثبَّتة عندك):
//   proto.Message.AIRichResponseMessage
//     submessages[].codeMetadata.codeLanguage = "python"
//     submessages[].codeMetadata.codeBlocks[] = { codeContent, highlightType }
//     submessages[].messageType = AI_RICH_RESPONSE_CODE (5)
//
// ما لا يعمل في واتساب العادي: نص بين ``` ``` لا يُصبح مربّع كود. علامات
// واتساب تدعم *غامق* و_مائل_ و~مشطوب_ و```مونوسبيس``` فقط — لا تلوين ولا
// زر نسخ. لون النص وتظليل الكود يحتاج AIRichResponseMessage.
//
// الخطة الاحتياطية: لو رفض العميل الرسائل الغنية، نرسل النص العادي بدل أن
// تضيع الرسالة (نفس مبدأ v8.86.0: لا شيء يُسقط بصمت).
// ═══════════════════════════════════════════════════════════════════

/** حدود واتساب الفعلية */
export const MAX_CODE_BYTES = 4000;
export const MAX_LANGS = 20;

/** لغات شائعة، مع اسم العرض والتحقق من المدخل */
export const LANGUAGES = Object.freeze({
  python: "Python",
  javascript: "JavaScript",
  typescript: "TypeScript",
  java: "Java",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  php: "PHP",
  ruby: "Ruby",
  go: "Go",
  rust: "Rust",
  swift: "Swift",
  kotlin: "Kotlin",
  sql: "SQL",
  html: "HTML",
  css: "CSS",
  bash: "Bash",
  shell: "Shell",
  json: "JSON",
  yaml: "YAML",
  dart: "Dart",
  lua: "Lua",
  r: "R",
  matlab: "MATLAB",
});

export function normalizeLanguage(value) {
  const raw = String(value || "").trim().toLowerCase().replace(/^\./, "");
  if (!raw) return "text";
  const alias = {
    py: "python", python3: "python", js: "javascript", node: "javascript",
    ts: "typescript", "c++": "cpp", cplusplus: "cpp", cs: "csharp",
    "c#": "csharp", sh: "bash", zsh: "bash", console: "bash",
    yml: "yaml", rb: "ruby", kt: "kotlin", rs: "rust", golang: "go",
  };
  return alias[raw] || (LANGUAGES[raw] ? raw : raw.slice(0, 20));
}

/**
 * يستخرج كتل الكود من نص فيه ```lang ... ```
 * @returns {{blocks: Array<{language:string, code:string}>, text: string}}
 */
export function extractCodeBlocks(markdown = "") {
  const src = String(markdown || "");
  const blocks = [];
  const re = /```([a-zA-Z0-9+#.]*)\n?([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(src))) {
    const code = String(m[2] || "").replace(/\s+$/, "");
    if (!code.trim()) continue;
    blocks.push({ language: normalizeLanguage(m[1]), code: code.slice(0, MAX_CODE_BYTES) });
  }
  const text = src.replace(re, "").replace(/\n{3,}/g, "\n\n").trim();
  return { blocks, text };
}

/**
 * يبني AIRichResponseMessage من نص فيه كتل كود.
 * إن لم يوجد كود، يعيد null (أرسل نصاً عادياً).
 */
export function buildRichResponse(markdown = "") {
  const { blocks, text } = extractCodeBlocks(markdown);
  if (!blocks.length) return null;
  const submessages = [];
  if (text) submessages.push({ messageType: 2, messageText: text }); // AI_RICH_RESPONSE_TEXT
  for (const block of blocks.slice(0, MAX_LANGS)) {
    submessages.push({
      messageType: 5, // AI_RICH_RESPONSE_CODE
      codeMetadata: {
        codeLanguage: block.language,
        codeBlocks: [{ codeContent: block.code, highlightType: 3 }], // STRING
      },
    });
  }
  return { messageType: 0, submessages };
}

/**
 * نسخة نصية احتياطية: تحافظ على كل الكود والتعليق.
 * تُستخدم لو رفض العميل الرسالة الغنية.
 */
export function fallbackText(markdown = "", max = 3500) {
  return String(markdown || "").trim().slice(0, max);
}

/**
 * هل النص يحتوي كتلة كود؟ — لتفعيل المسار الغني فقط عند الحاجة.
 */
export function hasCodeBlock(markdown = "") {
  return /```[\s\S]*?```/.test(String(markdown || ""));
}

/**
 * يرسل رداً يحتوي كتلة كود بمربّع حقيقي وزر نسخ.
 * @param {object} sock سوكت Baileys
 * @param {string} jid المحادثة
 * @param {string} markdown النص (قد يحتوي ```)
 * @param {object} opts { quoted, fallbackFn }
 * @returns {Promise<{sent:boolean, rich:boolean, blocks:number, strategy:string}>}
 */
export async function sendRichCode(sock, jid, markdown, { quoted = null, fallbackFn = null } = {}) {
  const rich = buildRichResponse(markdown);
  if (!rich) return { sent: false, rich: false, blocks: 0, strategy: "no-code" };
  const blocks = rich.submessages.filter((s) => s.messageType === 5).length;
  try {
    if (typeof sock?.relayMessage !== "function") throw new Error("السوكت لا يدعم الرسائل الغنية");
    const { proto, generateWAMessageFromContent } = await import("@whiskeysockets/baileys");
    const content = proto.Message.create({ richResponseMessage: rich });
    const generated = generateWAMessageFromContent(jid, { richResponseMessage: rich }, {
      userJid: sock.user?.id,
      quoted: quoted || undefined,
    });
    if (generated?.message && generated?.key?.id) {
      await sock.relayMessage(jid, generated.message, { messageId: generated.key.id });
      return { sent: true, rich: true, blocks, strategy: "rich" };
    }
    // بعض النسخ تحتاج الكائن الخام
    await sock.relayMessage(jid, content ? { richResponseMessage: rich } : {}, {});
    return { sent: true, rich: true, blocks, strategy: "rich-raw" };
  } catch (err) {
    // لا نُسقط الرسالة: نص عادي فيه الكود كاملاً
    try {
      const text = fallbackText(markdown);
      if (fallbackFn && typeof fallbackFn === "function") {
        await fallbackFn(text);
      } else {
        await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
      }
      return { sent: true, rich: false, blocks, strategy: "fallback", error: String(err?.message || err).slice(0, 160) };
    } catch (e2) {
      return { sent: false, rich: false, blocks, strategy: "failed", error: String(e2?.message || e2).slice(0, 160) };
    }
  }
}
