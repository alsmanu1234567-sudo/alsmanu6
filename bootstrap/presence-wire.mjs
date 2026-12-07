// bootstrap/presence-wire.mjs — [PRESENCE v8.66.0]
// ═══════════════════════════════════════════════════════════════════════════════
// ميزة «متصل دائماً» في قسم الحماية: الإعداد يُحفظ في حالة الحماية، لكن المؤقّت
// الذي يُرسل available يلزمه سوكت حيّ. هنا نوصل الباندل بالوحدة:
//   1) __PRESENCE_CFG__(uid)  ⇒ قراءة الإعداد المحفوظ (group-guard.getPresenceConfig)
//   2) __LIVE_SOCK_FOR_UID__  ⇒ حل السوكت الحيّ (live-socks.sockForUid)
//   3) عند كل connection.update == open ⇒ نطبّق الإعداد تلقائياً وصامداً لإعادة التشغيل
// ترقيع idempotent بوسم ثابت، بنفس نمط chats-wire/receipts-wire.
// ═══════════════════════════════════════════════════════════════════════════════
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARKER = "PRESENCE_WIRE_V1";

const IMPORT_ANCHOR = `import * as _liveSocksMod from "./lib/live-socks.mjs";`;
const IMPORT_LINE = `${IMPORT_ANCHOR}
import * as _presenceMod from "./lib/always-online.mjs"; // ${MARKER} «متصل دائماً»
import * as _guardMod from "../services/group-guard.mjs"; // ${MARKER} قراءة إعداد الحضور المحفوظ`;

// نقطة التثبيت: نفس موضع ربط الإيصالات/السوكت الحيّ
const HOOK_ANCHOR = `    try { _liveSocksMod.rememberSock(String(userId), sock); } catch { }`;
const HOOK = `${HOOK_ANCHOR}
    // [${MARKER}] نوصل الوحدة بمصادرها (idempotent: الكائنات عامة، والكتابة مرة واحدة)
    try {
      globalThis.__PRESENCE_CFG__ = globalThis.__PRESENCE_CFG__ || ((uid) => _guardMod.getPresenceConfig(uid));
      globalThis.__LIVE_SOCK_FOR_UID__ = globalThis.__LIVE_SOCK_FOR_UID__ || ((uid) => _liveSocksMod.sockForUid(uid));
      // الإعداد محفوظ ⇒ يُطبَّق بمجرد توفّر السوكت (بعد إعادة التشغيل أيضاً)
      _presenceMod.autoApplyForUser({ uid: String(userId), sock });
    } catch { }`;

function replaceOnce(source, oldText, newText, label) {
  const count = source.split(oldText).length - 1;
  if (count !== 1) throw new Error(`[PRESENCE-WIRE] ${label}: expected one match, got ${count}`);
  return source.replace(oldText, newText);
}

function patchIndexPresence(source) {
  let out = source;
  if (!out.includes(MARKER)) {
    if (out.includes(IMPORT_ANCHOR)) {
      out = replaceOnce(out, IMPORT_ANCHOR, IMPORT_LINE, "import");
    } else if (out.includes(HOOK_ANCHOR)) {
      // الباندل لا يستورد live-socks صراحة في هذا الموضع ⇒ نضيف السطرين المستقلّين
      out = replaceOnce(out, HOOK_ANCHOR,
        `import * as _presenceMod from "./lib/always-online.mjs"; // ${MARKER}
import * as _guardMod from "../services/group-guard.mjs"; // ${MARKER}
${HOOK_ANCHOR}`, "import-fallback");
    } else {
      throw new Error("[PRESENCE-WIRE] لم يُعثر على موضع التثبيت (rememberSock)");
    }
    out = replaceOnce(out, HOOK_ANCHOR, HOOK, "hook");
  }
  return { source: out, changed: out !== source };
}

export function applyPresenceWire(baseDir) {
  const indexPath = join(baseDir, "dist", "index.mjs");
  if (!existsSync(indexPath)) throw new Error("dist/index.mjs غير موجود");
  const result = patchIndexPresence(readFileSync(indexPath, "utf8"));
  if (result.changed) writeFileSync(indexPath, result.source);
  return { changed: result.changed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const baseDir = process.argv[2] || process.cwd();
  const result = applyPresenceWire(baseDir);
  process.stdout.write(`[PRESENCE-WIRE] ${result.changed ? "applied" : "already applied"}\n`);
}
