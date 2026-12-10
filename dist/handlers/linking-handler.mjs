// dist/handlers/linking-handler.mjs
// Domain: Linking — /link /link_qr /link_number + connect callbacks

export const pluginManifest = {
  name: 'linking',
  version: '1.0.0',
  type: 'handler',
  description: 'ربط جلسات واتسآب: /link /link_qr /link_number + connect callbacks',
  textOrder: 3,
  cbOrder: 2,
  enabled: true,
};

let _deps = null;
export function setDeps(d) { _deps = d; }

export async function handleText(bot, msg) {
  if (!msg.text) return false;
  const text = msg.text;
  const chatId = msg.chat.id;
  const userId = String(msg.from?.id);

  if (text === '/link' || text === '/link_list') {
    await _deps.showConnect(bot, chatId, userId);
    return true;
  }
  if (text === '/link_qr') {
    await _deps.handleLinkQr(bot, chatId, userId);
    return true;
  }
  if (text === '/link_number') {
    await _deps.handleLinkNumber(bot, chatId, userId);
    return true;
  }
  return false;
}

export async function handleCallback(bot, query) {
  const data = query.data || '';
  const chatId = query.message?.chat.id;
  const userId = String(query.from.id);

  // [FIX-NUMPICK] numsel_/numpage_ أزرار قائمة الأرقام في /start لم تكن موجّهة لأي معالج
  // ── [v8.98.5] 🔴 سبب «أضغط تصدير الجلسة فلا يحدث شي» — العطل الرابع والأخير ──
  //
  // الشرط هنا كان: menu_connect | connect_* | disconnect_* | numsel_* | numpage_*
  // و`session_export` / `session_import` **ليست في أيٍّ منها**.
  //
  // والنتيجة: تُرجع الدالة false ⇒ يستمر registry.dispatchCallback إلى المعالجات
  // التالية (security, developer, numbers, …) وكلها تُرجع false ⇒ ينتهي التوجيه
  // بلا أن يستدعي `handleLinkingCallback` إطلاقاً ⇒ **لا رسالة، لا ملف، لا خطأ**.
  // وهذا يفسّر بدقة ما يراه المستخدم: نقرة تُحدث وميضاً ثم صمتاً تاماً.
  //
  // الإصلاح: أدرج أزرار الجلسة في نفس الشرط، فتُوجَّه للدالة التي تعالجها فعلاً
  // (`session_export` ⇒ exportSessionFile، `session_import` ⇒ awaiting_session_import).
  const _LINK_CB = [
    'menu_connect', 'connect_', 'disconnect_', 'numsel_', 'numpage_',
    'session_export', 'session_import',   // [v8.98.5]
    'connect_clean_restart', 'connect_clean_schedule', 'connect_pause_msgs',
  ];
  if (
    data === 'menu_connect' ||
    data === 'session_export' || data === 'session_import' ||
    _LINK_CB.slice(1).some((p) => data.startsWith(p))
  ) {
    await _deps.handleLinkingCallback(bot, chatId, userId, data);
    return true;
  }

  if (data === 'connect_reconnect') {
    const { reconnectSession, sessions } = await _deps._mod_baileys_session();
    const allKeys = [...(sessions ? sessions.keys() : [])].filter(k => k === userId || k.startsWith(userId + '_+'));
    const keysRc = allKeys.length > 0 ? allKeys : [userId];
    for (const sk of keysRc) {
      try { await reconnectSession(sk, chatId); } catch (e2) { /* continue */ }
    }
    return true;
  }

  return false;
}
