// bootstrap/chats-wire.mjs — [CHATS v8.58.0]
// ═══════════════════════════════════════════════════════════════════════════════
// قسم «الشات» يعرض كل من راسلك، لكن من تضيفه **برقمه** لم يراسلك بعد ⇒ لا
// يوجد له سوكت في سجل الرسائل، فيفشل أول إرسال بـ«واتساب غير متصل».
// الحل: نسجّل السوكت الحيّ لحظة تثبيت مستمع الحالة (نفس نقطة توصيل الإيصالات)،
// فيستطيع dist/lib/dm-send.mjs حلّ سوكت أي محادثة فردية بلا رسائل سابقة.
// ترقيع idempotent بنفس نمط receipts-wire/auto-join المتبع في المشروع.
// ═══════════════════════════════════════════════════════════════════════════════
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARKER = "CHATS_WIRE_V1";

const IMPORT_RE = /^import \* as _receiptsMod from "\.\/lib\/receipts\.mjs";[^\n]*\n/m;
const IMPORT_LINE = 'import * as _liveSocksMod from "./lib/live-socks.mjs"; // ' + MARKER + ' سوكتات حيّة للمحادثات الفردية\n';

const HOOK_ANCHOR = `    try { _receiptsMod.attachReceipts(sock, String(userId)); } catch { }`;
const HOOK = `${HOOK_ANCHOR}
    // [CHATS v8.58.0] سجل السوكت الحيّ لكل مستخدم ⇒ الإرسال الفردي يعمل حتى
    // لمن أُضيف برقمه قبل أول رسالة. Map بحد 200 فلا تسريب ذاكرة.
    try { _liveSocksMod.rememberSock(String(userId), sock); } catch { }`;

function replaceOnce(source, oldText, newText, label) {
  const count = source.split(oldText).length - 1;
  if (count !== 1) throw new Error(`[CHATS-WIRE] ${label}: expected one match, got ${count}`);
  return source.replace(oldText, newText);
}

export function patchIndexChats(source) {
  if (source.includes(MARKER)) return { source, changed: false };
  let out = source;
  const importMatches = out.match(new RegExp(IMPORT_RE.source, "gm")) || [];
  if (importMatches.length !== 1) throw new Error(`[CHATS-WIRE] import anchor: expected one match, got ${importMatches.length}`);
  out = out.replace(IMPORT_RE, (line) => line + IMPORT_LINE);
  out = replaceOnce(out, HOOK_ANCHOR, HOOK, "ack listener anchor");
  return { source: out, changed: true };
}

export function applyChatsWire(baseDir) {
  const indexPath = join(baseDir, "dist", "index.mjs");
  if (!existsSync(indexPath)) throw new Error("dist/index.mjs غير موجود");
  const result = patchIndexChats(readFileSync(indexPath, "utf8"));
  if (result.changed) writeFileSync(indexPath, result.source);
  return { changed: result.changed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const baseDir = process.argv[2] || process.cwd();
  const result = applyChatsWire(baseDir);
  process.stdout.write(`[CHATS-WIRE] ${result.changed ? "applied" : "already applied"}\n`);
}
