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

// [CHAT-INTERACT v8.59.0] واتساب يبلّغ عن التفاعل والحذف-لدي عبر
// messages.update تحت المفتاح update.message، وفي رسائل مستقلة عبر
// messages.upsert. الأول كان مُهملاً تماماً ⇒ «التفاعل ما يجي»، والثاني كان
// يُسجَّل كرسالة فارغة. هنا نطبّق الاثنين على السجل.
const INTERACT_MARKER = "CHAT_INTERACT_V1";
const INTERACT_IMPORT_RE = /^import \* as _chatLogMod from ['"][^'"]*chat-log\.mjs['"];[^\n]*\n/m;
const INTERACT_IMPORT_LINE = 'import * as _chatInteractMod from "./lib/chat-interact.mjs"; // ' + INTERACT_MARKER + ' تفاعل/حذف-لدي\n';

const ACK_ANCHOR = `      on("messages.update", (updates = []) => {
        for (const u of updates || []) {
          const id = u?.key?.id, jid = u?.key?.remoteJid, st = u?.update?.status;
          if (!id || !jid || typeof st !== "number") continue;
          try { _chatLogMod.setAck(String(userId), jid, id, st); } catch {}
        }
      });`;
const ACK_PATCHED = `      on("messages.update", (updates = []) => {
        for (const u of updates || []) {
          const id = u?.key?.id, jid = u?.key?.remoteJid, st = u?.update?.status;
          if (!id || !jid) continue;
          // [${INTERACT_MARKER}] تفاعل أو «حذف-لدي» يصل هنا بلا status
          try { _chatInteractMod.applyIncomingUpdate(String(userId), jid, u); } catch {}
          if (typeof st !== "number") continue;
          try { _chatLogMod.setAck(String(userId), jid, id, st); } catch {}
        }
      });`;

const TRANSLATE_MARKER = "TRANSLATE_INCOMING_V1";
const TRANSLATE_LINE = `          // [${TRANSLATE_MARKER}] ترجمة الرسائل الواردة بعد تسجيلها (تُستبدل
          // في السجل وتُبقي الأصل) — تعمل لكل الأنواع التي فيها نص/تعليق.
          try { _chatInteractMod.translateIncoming(String(userId), jid, m).catch(() => { }); } catch { }`;

const UPSERT_ANCHOR = `          try { _chatLogMod.recordMessage(userId, jid, m, { sock, groupName: _voGroupSubject(userId, jid) }); } catch { }`;
const UPSERT_PATCHED = `          // [${INTERACT_MARKER}] التفاعل/الحذف-لدي ليسا رسالة: يُطبَّقان على صاحبها
          try {
            if (_chatInteractMod.applyIncomingMessage(String(userId), jid, m)) continue;
          } catch { }
          try { _chatLogMod.recordMessage(userId, jid, m, { sock, groupName: _voGroupSubject(userId, jid) }); } catch { }`;

const TAP_ANCHOR = `        try { _chatLogMod.recordMessage(uid, jid, m, { sock: tapSock || sock, groupName: _voGroupSubject(uid, jid) }); } catch { }`;
const TAP_PATCHED = `        // [${INTERACT_MARKER}] التفاعل/الحذف-لدي لا يُسجَّلان كرسائل فارغة
        try { if (_chatInteractMod.isInteractionOnly(m?.message)) continue; } catch { }
        try { _chatLogMod.recordMessage(uid, jid, m, { sock: tapSock || sock, groupName: _voGroupSubject(uid, jid) }); } catch { }`;

export function patchIndexChats(source) {
  let out = source;
  let changed = false;

  // ① سجل السوكت الحيّ (v8.58.0)
  if (!out.includes(MARKER)) {
    const importMatches = out.match(new RegExp(IMPORT_RE.source, "gm")) || [];
    if (importMatches.length !== 1) throw new Error(`[CHATS-WIRE] import anchor: expected one match, got ${importMatches.length}`);
    out = out.replace(IMPORT_RE, (line) => line + IMPORT_LINE);
    out = replaceOnce(out, HOOK_ANCHOR, HOOK, "ack listener anchor");
    changed = true;
  }

  // ② التفاعل و«حذف-لدي» (v8.59.0)
  // الشرط الحقيقي هو وجود مستمع messages.update؛ لو غاب فالباندل ليس بالشكل
  // المتوقع ولا نخترع ترقيعاً لا يعمل (ونتركه صريحاً للمراجعة).
  if (!out.includes(INTERACT_MARKER) && out.includes(ACK_ANCHOR)) {
    const importMatches = out.match(new RegExp(INTERACT_IMPORT_RE.source, "gm")) || [];
    if (importMatches.length !== 1) throw new Error(`[CHAT-INTERACT] import anchor: expected one match, got ${importMatches.length}`);
    out = out.replace(INTERACT_IMPORT_RE, (line) => line + INTERACT_IMPORT_LINE);
    out = replaceOnce(out, ACK_ANCHOR, ACK_PATCHED, "messages.update anchor");
    out = replaceOnce(out, UPSERT_ANCHOR, UPSERT_PATCHED, "messages.upsert anchor");
    out = replaceOnce(out, UPSERT_PATCHED, UPSERT_PATCHED + "\n" + TRANSLATE_LINE, "messages.upsert translate anchor");
    // مسار الالتقاط اليدوي (dev-tap) كان يسجّل التفاعل كرسالة فارغة أيضاً
    if (out.includes(TAP_ANCHOR)) out = replaceOnce(out, TAP_ANCHOR, TAP_PATCHED, "raw tap anchor");
    changed = true;
  }

  return { source: out, changed };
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
