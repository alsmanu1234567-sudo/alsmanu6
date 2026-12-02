// Shared pairing-code primitives for every pairing surface.
// Keep the value returned by WhatsApp byte-for-byte intact: formatting belongs
// to WhatsApp/the user, not to the bot.

const DEFAULT_TIMEOUT_MS = 15_000;

function timeoutPromise(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), Math.max(1, Number(ms) || DEFAULT_TIMEOUT_MS));
    timer.unref?.();
  });
}

/**
 * Validate and preserve the official eight-character code returned by Baileys.
 * No trimming, case conversion, punctuation removal, or grouping is applied.
 */
export function preserveOfficialPairingCode(raw) {
  const code = typeof raw === "string" ? raw : String(raw ?? "");
  if (!/^[A-Za-z0-9]{8}$/.test(code)) {
    throw new Error("WhatsApp returned an invalid pairing code");
  }
  return code;
}

/** The display value is deliberately identical to WhatsApp's returned value. */
export function displayOfficialPairingCode(raw) {
  return preserveOfficialPairingCode(raw);
}

/**
 * Wait for the underlying WebSocket to become usable for requestPairingCode.
 * Baileys exposes waitForSocketOpen(); the event fallback accepts only qr/open,
 * never the early `connecting` lifecycle notification.
 */
export async function waitForSocketOpen(sock, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (!sock) return false;
  if (sock.ws?.isOpen === true || sock.ws?.readyState === 1) return true;

  if (typeof sock.waitForSocketOpen === "function") {
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => sock.waitForSocketOpen()),
        timeoutPromise(timeoutMs),
      ]);
      return result !== false;
    } catch {
      return false;
    }
  }

  if (!sock.ev?.on) return false;
  return new Promise((resolve) => {
    let done = false;
    let timer;
    const finish = (value) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { sock.ev.off?.("connection.update", onUpdate); } catch { }
      resolve(value);
    };
    const onUpdate = (update = {}) => {
      if (update.qr || update.connection === "open") finish(true);
      else if (update.connection === "close") finish(false);
    };
    sock.ev.on("connection.update", onUpdate);
    timer = setTimeout(() => finish(false), Math.max(1, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    timer.unref?.();
  });
}

/**
 * Request the official code with bounded retries on the same socket.
 * `isActive` prevents a stale socket from writing a code into a newer session.
 */
export async function requestPairingCodeSafe(sock, phone, {
  tries = 8,
  gapMs = 3_000,
  isActive = () => true,
  onAttempt = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let lastError = null;
  const total = Math.max(1, Number(tries) || 1);
  for (let i = 0; i < total; i++) {
    try {
      if (!sock || !isActive(sock)) throw new Error("pairing socket is no longer active");
      const code = preserveOfficialPairingCode(await sock.requestPairingCode(phone));
      try { onAttempt?.({ attempt: i + 1, code, error: null, statusCode: null }); } catch { }
      return code;
    } catch (error) {
      lastError = error;
      const statusCode = Number(error?.output?.statusCode || error?.statusCode || 0) || null;
      try { onAttempt?.({ attempt: i + 1, code: null, error, statusCode }); } catch { }
      if ([401, 403, 515].includes(statusCode)) break;
      if (i + 1 < total) await sleep(Math.max(0, Number(gapMs) || 0));
    }
  }
  throw lastError || new Error("requestPairingCode failed");
}
