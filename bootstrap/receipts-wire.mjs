// bootstrap/receipts-wire.mjs — [RECEIPTS v8.57.0]
// ═══════════════════════════════════════════════════════════════════════════════
// الباندل كان يسمع `messages.update` فقط (الحالة المجمّعة)، ولا يسمع
// `message-receipt.update` إطلاقاً ⇒ إيصالات الأعضاء (وصل/قرأ) كانت تُهمَل،
// فتظهر علامات الصح ثابتة مهما حدث. نوصّل هنا مستمع الإيصالات على كل سوكت،
// بنفس نمط الترقيع idempotent المتبع في هذا المشروع.
// ═══════════════════════════════════════════════════════════════════════════════
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARKER = "RECEIPTS_WIRE_V1";

const IMPORT_RE = /^import \* as _autoJoinRT from "\.\.\/services\/wa-auto-join-runtime\.mjs";[^\n]*\n/m;
const IMPORT_LINE = 'import * as _receiptsMod from "./lib/receipts.mjs"; // ' + MARKER + ' علامات صح حقيقية من واتساب\n';

const HOOK_ANCHOR = `    } catch (e) { try { logger.warn({ err: String(e?.message || e) }, "[ACK] تعذّر تثبيت مستمع حالة الرسائل"); } catch {} }`;
const HOOK = `${HOOK_ANCHOR}
    // [RECEIPTS v8.57.0] إيصال لكل عضو (وصل/قرأ/شغّل) على نفس السوكت.
    // attachReceipts محمي بـWeakSet فلا يتكرر المستمع عند إعادة الربط.
    try { _receiptsMod.attachReceipts(sock, String(userId)); } catch { }`;

function replaceOnce(source, oldText, newText, label) {
  const count = source.split(oldText).length - 1;
  if (count !== 1) throw new Error(`[RECEIPTS-WIRE] ${label}: expected one match, got ${count}`);
  return source.replace(oldText, newText);
}

export function patchIndexReceipts(source) {
  if (source.includes(MARKER)) return { source, changed: false };
  let out = source;
  const importMatches = out.match(new RegExp(IMPORT_RE.source, "gm")) || [];
  if (importMatches.length !== 1) throw new Error(`[RECEIPTS-WIRE] import anchor: expected one match, got ${importMatches.length}`);
  out = out.replace(IMPORT_RE, (line) => line + IMPORT_LINE);
  out = replaceOnce(out, HOOK_ANCHOR, HOOK, "ack listener anchor");
  return { source: out, changed: true };
}

export function applyReceiptsWire(baseDir) {
  const indexPath = join(baseDir, "dist", "index.mjs");
  if (!existsSync(indexPath)) throw new Error("dist/index.mjs غير موجود");
  const result = patchIndexReceipts(readFileSync(indexPath, "utf8"));
  if (result.changed) writeFileSync(indexPath, result.source);
  return { changed: result.changed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const baseDir = process.argv[2] || process.cwd();
  const result = applyReceiptsWire(baseDir);
  process.stdout.write(`[RECEIPTS-WIRE] ${result.changed ? "applied" : "already applied"}\n`);
}
