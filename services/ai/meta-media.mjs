/** Native Meta bot media requests (image generation/editing). */
import { recordBotMessage } from "./meta-bot-store.mjs";
import { asNonEmptyBuffer, downloadMetaMedia, inspectMetaResponse, mediaFromMessage, textFromMessage, unwrapMessage, waitForMetaResponse } from "./meta-response.mjs";
import { isNativeBotJid, sameChat } from "./meta-ai-provider.mjs";

const DEFAULT_TIMEOUT_MS = 90000;

// Compatibility exports used by diagnostics and older callers.
export { unwrapMessage, mediaFromMessage, textFromMessage, asNonEmptyBuffer };

const _chains = new WeakMap();
function _enqueue(sock, job) {
  const prev = _chains.get(sock) || Promise.resolve();
  const next = prev.then(job, job);
  _chains.set(sock, next.catch(() => { }));
  return next;
}

function targetsFor(jids) {
  const out = [];
  for (const item of Array.isArray(jids) ? jids : []) {
    const target = String(item || "").trim();
    if (!isNativeBotJid(target)) continue;
    if (!out.some((x) => sameChat(x, target))) out.push(target);
  }
  return out;
}

/**
 * Send a prompt to the actual @bot chat and wait for decrypted media. Text-only
 * intermediate replies are retained as diagnostics but never count as success.
 */
export async function askMetaMedia({
  sock,
  prompt,
  image = null,
  mimetype = "image/jpeg",
  download = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  logger = null,
  jids = null,
  userId = "",
  onHit = null,
} = {}) {
  const text = String(prompt || "").trim();
  const source = asNonEmptyBuffer(image);
  if (!sock || typeof sock.sendMessage !== "function") return null;
  if (!text && !source) return null;
  const targets = targetsFor(jids);
  if (!targets.length) {
    try { logger?.warn?.("[META-MEDIA] لا يوجد JID @bot مكتشف؛ لن نرسل إلى رقم قديم"); } catch { }
    return null;
  }
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const result = await _askOne({
      sock,
      target,
      text,
      image: source,
      mimetype,
      download,
      logger,
      timeoutMs: i === 0 ? timeoutMs : Math.min(timeoutMs, 20000),
      userId,
    });
    if (result?.buffer?.length) {
      try { onHit?.(target, result); } catch { }
      return result;
    }
  }
  return null;
}

async function _askOne({ sock, target, text, image, mimetype, download, logger, timeoutMs, userId }) {
  const run = () => waitForMetaResponse({
    sock,
    target,
    timeoutMs,
    logger,
    needMedia: true,
    imagesOnly: true,
    download,
    send: () => {
      const payload = image
        ? { image, caption: text || "عدّل هذه الصورة", mimetype }
        : { text };
      return sock.sendMessage(target, payload);
    },
    onSent: (sent) => {
      try { recordBotMessage(userId, sent, target); } catch { }
    },
    onProgress: (event) => {
      try {
        const note = String(event?.text || "").slice(0, 160);
        logger?.debug?.({ target, note, reason: event?.reason }, "[META-MEDIA] رد مفكوك بلا bytes صالحة بعد");
      } catch { }
    },
  });
  try {
    const response = await _enqueue(sock, run);
    if (!response?.buffer?.length) return null;
    return {
      buffer: response.buffer,
      bytes: response.buffer.length,
      mimetype: response.media?.mimetype || "image/jpeg",
      kind: response.media?.kind || "image",
      caption: response.text || "",
      key: response.key || null,
      raw: response.raw || null,
    };
  } catch (err) {
    try { logger?.warn?.({ target, err: String(err?.message || err).slice(0, 180) }, "[META-MEDIA] فشل انتظار صورة Meta"); } catch { }
    return null;
  }
}

export function imagine({ sock, prompt, timeoutMs, download, logger, jids, userId, onHit } = {}) {
  return askMetaMedia({ sock, prompt, timeoutMs, download, logger, jids, userId, onHit });
}

export function edit({ sock, buffer, instruction, timeoutMs, download, logger, jids, userId, onHit } = {}) {
  return askMetaMedia({
    sock,
    image: buffer,
    prompt: instruction,
    timeoutMs,
    download,
    logger,
    jids,
    userId,
    onHit,
  });
}

export function sockCanSend(sock) {
  return Boolean(sock && typeof sock.sendMessage === "function");
}
