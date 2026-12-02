// Official WhatsApp pairing-code helpers.
// The value returned by Baileys is the source of truth: do not uppercase,
// strip characters, insert separators, or generate a replacement code.
const socketStartedAt = new WeakMap();

export function preserveOfficialPairingCode(raw) {
  const code = String(raw ?? "");
  if (!/^[A-Za-z0-9]{8}$/.test(code)) throw new Error("invalid pairing code");
  return code;
}

export function displayOfficialPairingCode(raw) {
  return preserveOfficialPairingCode(raw);
}

function startedAtFor(sock) {
  let startedAt = socketStartedAt.get(sock);
  if (!startedAt) {
    startedAt = Date.now();
    socketStartedAt.set(sock, startedAt);
  }
  return startedAt;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForOfficialTransport(sock, timeoutMs) {
  if (sock?.ws?.isOpen === true || sock?.ws?.readyState === 1) return true;
  if (typeof sock?.waitForSocketOpen === "function") {
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => sock.waitForSocketOpen()).then(() => true),
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), timeoutMs);
          timer.unref?.();
        }),
      ]);
      return result !== false;
    } catch {
      return false;
    }
  }
  const ev = sock?.ev;
  if (!ev || typeof ev.once !== "function") return false;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ev.off?.("connection.update", onUpdate);
      resolve(value);
    };
    const onUpdate = (update = {}) => {
      if (update?.qr || update?.connection === "open") finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    ev.on("connection.update", onUpdate);
  });
}

// [PAIRING-QR-TRIGGER] الوثائق الرسمية (baileys.wiki/authentication/pairing-code):
// حقل qr يُطلق أيضاً في وضع الكود، وهو الإشارة الصحيحة لطلب الكود «لأن السوكت قد
// لا يكون جاهزاً» قبل ذلك. طلب الكود بعد فتح WebSocket وحده يُغلق الاتصال بـ428.
export async function waitForHandshakeSignal(sock, options = {}) {
  const timeoutMs = Number(options.timeoutMs ?? 12_000);
  const ev = sock?.ev;
  if (!ev || typeof ev.on !== "function") return null;
  const alreadyOpen = sock?.ws?.isOpen === true || sock?.ws?.readyState === 1;
  if (alreadyOpen) return "open";
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ev.off?.("connection.update", onUpdate);
      resolve(value);
    };
    const onUpdate = (update = {}) => {
      if (update?.qr) finish("qr");
      else if (update?.connection === "open") finish("open");
    };
    // لا نستخدم unref هنا: المهلة جزء من منطق الانتظار ويجب أن تُحسب دائماً.
    const timer = setTimeout(() => finish(null), timeoutMs);
    ev.on("connection.update", onUpdate);
  });
}

export async function waitForSocketOpen(sock, timeoutMs = 15_000, minimumMs = 0) {
  if (!sock) return false;
  const startedAt = startedAtFor(sock);
  const ready = await waitForOfficialTransport(sock, timeoutMs);
  if (!ready) return false;
  const remaining = Math.max(0, (Number(minimumMs) || 0) - (Date.now() - startedAt));
  if (remaining) await wait(remaining);
  return true;
}

export async function requestPairingCodeSafe(sock, phone, options = {}) {
  // [PAIRING-ONE-CODE] كود واحد لكل سوكت: الطلب الثاني على نفس السوكت يُبطل الأول.
  if (sock?.__pairingCodeRequested) {
    throw Object.assign(new Error("pairing code already requested on this socket"), { statusCode: 409 });
  }
  const tries = Math.max(1, Number(options.tries ?? 1));
  const gapMs = Math.max(0, Number(options.gapMs ?? 3_000));
  const sleep = typeof options.sleep === "function" ? options.sleep : wait;
  let lastError = null;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    try {
      if (typeof options.isActive === "function" && !options.isActive(sock)) {
        throw new Error("pairing socket is no longer active");
      }
      if (!sock || typeof sock.requestPairingCode !== "function") {
        throw new Error("pairing socket is no longer active");
      }
      const hasLifecycle = Boolean(sock.ev || sock.waitForSocketOpen || sock.ws);
      if (hasLifecycle && !await waitForSocketOpen(sock, Number(options.timeoutMs ?? 15_000), 0)) {
        throw Object.assign(new Error("WhatsApp socket is not open"), { statusCode: 408 });
      }
      const code = await sock.requestPairingCode(phone);
      sock.__pairingCodeRequested = true;
      return preserveOfficialPairingCode(code);
    } catch (error) {
      lastError = error;
      const statusCode = Number(error?.output?.statusCode || error?.statusCode || 0) || null;
      if ([401, 403, 515].includes(statusCode)) break;
      if (attempt + 1 < tries) await sleep(gapMs);
    }
  }
  throw lastError || new Error("requestPairingCode failed");
}
