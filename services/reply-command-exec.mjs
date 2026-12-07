// services/reply-command-exec.mjs — [CMD-EXEC v8.83.0]
//
// 🎯 الهدف: إذا كان ردّ الزر (أو نص الخطوة) يحتوي **أمراً**، يُنفَّذ الأمر فعلياً
// بدل إرسال نصه حرفياً للمستخدم.
//
// القيود الصارمة (بطلب المستخدم):
//   · لا تغيير في أي سلوك قائم — الوظيفة تُستدعى فقط عند اكتشاف أمر.
//   · لا تنفيذ إلا للأوامر المعروفة (رسائلي + المجموعات + الحماية).
//   · نص عادي = يُرسل كما هو (السلوك القديم بلا أي مساس).
//
// كيف يصل الأمر للتنفيذ؟ عبر نفس الموزّع الذي يعالج رسائل المالك (fromMe)
// باستخدام readyDispatcher الذي يُمرَّر من index.mjs — لا مسار ثانٍ ولا نسخة ثانية.

/** أقصى طول يُعتبر أمراً — النصوص الأطول تُرسل كما هي. */
const MAX_COMMAND_LEN = 120;

/** بادئات الأوامر المعروفة في البوت. */
const PREFIXES = ['/', '!', '.', '#'];
// ⚠️ أوامر عربية تُكتب وحدها بلا بادئة. حصرناها في الكلمات التي لا تُستعمل
// في الكلام العادي («سعر» و«بحث» تُستعمل كثيراً ⇒ لا تُنفَّذ بلا بادئة).
const ARABIC_CMDS = ['من', 'جلسة', 'نص'];

/**
 * هل هذا النص أمر قابل للتنفيذ؟
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeCommand(text) {
  const s = String(text ?? '').trim();
  if (!s || s.length > MAX_COMMAND_LEN) return false;
  if (PREFIXES.some((p) => s.startsWith(p) && s.length > 1)) return true;
  // أمر عربي بلا بادئة (مثل «من» وحدها) — نتحقق من كونه كلمة واحدة معروفة
  const words = s.split(/\s+/);
  const first = words[0].replace(/^[^\p{L}]+/u, '');
  // الأمر العربي بلا بادئة: كلمة واحدة فقط، أو ما يليها معطى قصير (رقم/كود)
  if (!ARABIC_CMDS.includes(first)) return false;
  if (words.length === 1) return true;
  return words.length === 2 && /^[\w@.-]{1,40}$/.test(words[1]);
}

/**
 * يُنفّذ الأمر عبر الموزّع الرسمي كما لو أن المالك كتبه.
 *
 * ⚠️ لماذا `fromMe` مؤقتة؟ لأن الموزّع يفحص صلاحية المُرسِل؛ ونحن ننفّذ بطلب
 * المالك نفسه من رده التلقائي، فالهوية هي هويته. تُعاد القيمة الأصلية فوراً
 * في `finally` حتى لا تتسرّب لأي رسالة أخرى.
 *
 * @param {object} p
 * @param {object} p.sock          سوكت واتساب
 * @param {string} p.jid           محادثة التنفيذ
 * @param {object} p.msg           رسالة السياق (نستعير منها key/participant)
 * @param {string} p.text          نص الأمر
 * @param {Function} p.dispatch    الموزّع الرسمي (readyDispatcher)
 * @param {Function} [p.logger]
 * @returns {Promise<{ok:boolean, executed:boolean, reason?:string}>}
 */
export async function executeReplyCommand({ sock, jid, msg, text, dispatch, logger, rule = null }) {
  const command = String(text ?? '').trim();
  // [CMD-OPT-IN v8.83.0] ⛔ لا تنفيذ إلا إذا فعّل المالك «تشغيل الأوامر» على هذا الرد.
  if (rule && rule.runAsCommand !== true) return { ok: false, executed: false, reason: 'disabled-by-rule' };
  if (!looksLikeCommand(command)) return { ok: false, executed: false, reason: 'not-a-command' };
  if (typeof dispatch !== 'function') return { ok: false, executed: false, reason: 'no-dispatcher' };
  if (!sock || !jid) return { ok: false, executed: false, reason: 'no-target' };

  const original = msg?.key || {};
  const saved = { fromMe: original.fromMe, id: original.id };

  // نُنشئ ظرفاً اصطناعياً: نفس المحادثة، نفس المُرسِل، لكن fromMe=true
  const synthetic = {
    ...(msg || {}),
    key: {
      ...original,
      remoteJid: jid,
      id: saved.id || `ar-exec-${Date.now()}`,
      fromMe: true,
    },
    message: { conversation: command },
    pushName: msg?.pushName || '',
    _autoReplyCommand: true,
  };

  try {
    await dispatch(synthetic);
    return { ok: true, executed: true };
  } catch (e) {
    try { logger?.warn?.({ e: String(e?.message || e), command: command.slice(0, 40) }, '[CMD-EXEC] تعذّر تنفيذ أمر ردّ الزر'); } catch { }
    return { ok: false, executed: false, reason: 'dispatch-failed' };
  } finally {
    // نُعيد الحقول كما كانت — لا أثر دائم
    try {
      if (msg?.key) {
        msg.key.fromMe = saved.fromMe;
        msg.key.id = saved.id;
      }
    } catch { }
  }
}

/** وصف مختصر للاختبار والتشخيص. */
export function describeCommandDetection(sample) {
  return { text: String(sample ?? ''), isCommand: looksLikeCommand(sample) };
}
