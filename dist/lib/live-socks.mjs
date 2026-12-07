// dist/lib/live-socks.mjs — [LIVE-SOCKS v8.58.0]
// سجل واحد لأحدث سوكت حيّ لكل مستخدم. البوت يمرّر السوكت مع كل رسالة واردة،
// ووحدة الإرسال المباشر والويب آب يحتاجانه لإرسال رسالة إلى شخص لم تُسجَّل له
// محادثة بعد. لا يرمي أبداً ولا يحتفظ بأكثر من سوكت واحد لكل مستخدم.
const live = new Map();

export function rememberSock(uid, sock) {
  const key = String(uid || "").trim();
  if (!key || !sock || typeof sock !== "object") return false;
  live.set(key, sock);
  if (live.size > 200) {
    const oldest = live.keys().next().value;
    if (oldest !== undefined) live.delete(oldest);
  }
  return true;
}

export function sockForUid(uid) {
  return live.get(String(uid || "").trim()) || null;
}

export function forgetSock(uid) {
  return live.delete(String(uid || "").trim());
}

export function _resetLiveSocksForTest() { live.clear(); }
