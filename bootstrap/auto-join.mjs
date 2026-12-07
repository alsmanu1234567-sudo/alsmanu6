// bootstrap/auto-join.mjs — [AUTO-JOIN v8.56.0]
// ═══════════════════════════════════════════════════════════════════════════════
// محرّك الانضمام التلقائي (services/wa-auto-join.mjs) كان مكتوباً ومُختبراً لكن
// **لا شيء يستورده** ⇒ لا يعمل أبداً. هذا الملف يوصله بالباندل بطريقة idempotent
// بنفس نمط bootstrap/pairing-lifecycle.mjs: نصوص مرساة واحدة، وعلامة تمنع
// التكرار، وخطأ صريح إذا تغيّر النص بدل ترقيع صامت.
//
// لماذا داخل مستمع WA-TAP؟ لأنه النقطة المضمونة التي ترى كل الرسائل قبل أي فلتر
// (نفس السبب الموثّق في الكوميت 3018dc8). ولماذا `type === "notify"` فقط؟
// لأن `append` = مزامنة تاريخ قديم ⇒ الانضمام لروابط عمرها شهور سلوك خطير.
// ═══════════════════════════════════════════════════════════════════════════════
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARKER = "AUTO_JOIN_PATCH_V1";

// المرساة تعبير نمطي يلتقط السطر كاملاً بتعليقه (لا نُبقي بقايا تعليق السطر الأصلي)
const IMPORT_RE = /^import \* as _chatLogMod from '\.\/lib\/chat-log\.mjs';[^\n]*\n/m;
const IMPORT_LINE = 'import * as _autoJoinRT from "../services/wa-auto-join-runtime.mjs"; // ' + MARKER + ' الانضمام التلقائي للمجموعات\n';

const HOOK_ANCHOR = `          // ① سجل المحادثة: كل رسالة — بما فيها placeholder/stub
          try { _chatLogMod.recordMessage(userId, jid, m, { sock, groupName: _voGroupSubject(userId, jid) }); } catch { }`;
const HOOK = `${HOOK_ANCHOR}
          // ② [AUTO-JOIN v8.56.0] روابط الدعوة: الرسائل الجديدة فقط (notify).
          //    append = مزامنة تاريخ ⇒ لا انضمام لروابط قديمة.
          if (type === "notify" && !m?.key?.fromMe && m?.message) {
            try { _autoJoinRT.handleIncoming({ uid: userId, sock, msg: m }).catch(() => { }); } catch { }
          }`;

function replaceOnce(source, oldText, newText, label) {
  const count = source.split(oldText).length - 1;
  if (count !== 1) throw new Error(`[AUTO-JOIN-PATCH] ${label}: expected one match, got ${count}`);
  return source.replace(oldText, newText);
}

export function patchIndex(source) {
  if (source.includes(MARKER)) return { source, changed: false };
  let out = source;
  const importMatches = out.match(new RegExp(IMPORT_RE.source, "gm")) || [];
  if (importMatches.length !== 1) throw new Error(`[AUTO-JOIN-PATCH] import anchor: expected one match, got ${importMatches.length}`);
  out = out.replace(IMPORT_RE, (line) => line + IMPORT_LINE);
  out = replaceOnce(out, HOOK_ANCHOR, HOOK, "messages.upsert hook");
  return { source: out, changed: true };
}

export function applyAutoJoinPatch(baseDir) {
  const indexPath = join(baseDir, "dist", "index.mjs");
  if (!existsSync(indexPath)) throw new Error("dist/index.mjs غير موجود");
  const result = patchIndex(readFileSync(indexPath, "utf8"));
  if (result.changed) writeFileSync(indexPath, result.source);
  return { changed: result.changed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const baseDir = process.argv[2] || process.cwd();
  const result = applyAutoJoinPatch(baseDir);
  process.stdout.write(`[AUTO-JOIN-PATCH] ${result.changed ? "applied" : "already applied"}\n`);
}
