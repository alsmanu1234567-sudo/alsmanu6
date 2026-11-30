// Shared response layer for decrypted native Meta bot messages.
// Baileys emits a normal WebMessageInfo after it unwraps <enc type="msmsg">;
// stream edits and protocol edits can arrive through either upsert or update.

const WRAPPER_KEYS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "documentWithCaptionMessage",
  "deviceSentMessage",
  "editedMessage",
  // Native Meta replies are commonly wrapped as
  // botForwardedMessage.message.richResponseMessage.
  "botForwardedMessage",
  "botInvokeMessage",
  "botTaskMessage",
  "questionMessage",
  "questionReplyMessage",
];

function rootOf(input) {
  return input?.message && typeof input.message === "object" ? input.message : input;
}

/** Yield message content nodes without walking quotedMessage/contextInfo. */
export function* messageNodes(input, maxDepth = 12) {
  const root = rootOf(input);
  if (!root || typeof root !== "object") return;
  const queue = [{ node: root, depth: 0 }];
  const seen = new Set();
  while (queue.length) {
    const { node, depth } = queue.shift();
    if (!node || typeof node !== "object" || seen.has(node) || depth > maxDepth) continue;
    seen.add(node);
    yield node;
    for (const key of WRAPPER_KEYS) {
      const value = node[key];
      if (!value || typeof value !== "object") continue;
      const child = value.message || value;
      if (child && typeof child === "object") queue.push({ node: child, depth: depth + 1 });
    }
    // Some protocol edit shapes put the edited payload under a differently
    // named object; include only message-like children, never quoted content.
    const protocol = node.protocolMessage;
    if (protocol?.editedMessage && typeof protocol.editedMessage === "object") {
      const child = protocol.editedMessage.message || protocol.editedMessage;
      queue.push({ node: child, depth: depth + 1 });
    }
  }
}

/** The innermost useful payload, retained for callers that need the node. */
export function unwrapMessage(input) {
  let last = rootOf(input) || {};
  for (const node of messageNodes(input)) {
    last = node;
    if (node.imageMessage || node.videoMessage || node.audioMessage || node.documentMessage || node.stickerMessage || node.conversation || node.extendedTextMessage || node.aiMessage || node.richResponseMessage) return node;
  }
  return last;
}

function jsonFromRichData(value) {
  try {
    let raw = value;
    if (raw instanceof Uint8Array || Buffer.isBuffer(raw)) raw = Buffer.from(raw).toString("utf8");
    if (typeof raw !== "string" || !raw.trim()) return null;
    const direct = JSON.parse(raw);
    if (direct && typeof direct === "object") return direct;
    // protobuf-to-JSON callers sometimes expose bytes as base64 text.
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function collectRichText(value, out = [], depth = 0) {
  if (!value || typeof value !== "object" || depth > 8 || out.length >= 40) return out;
  if (Array.isArray(value)) {
    for (const item of value) collectRichText(item, out, depth + 1);
    return out;
  }
  for (const key of ["messageText", "text", "title", "body", "content"]) {
    const text = value[key];
    if (typeof text === "string" && text.trim()) out.push(text.trim());
  }
  for (const [key, child] of Object.entries(value)) {
    if (["url", "imageUrl", "imageUrls", "sourceUrl", "data"].includes(key)) continue;
    if (child && typeof child === "object") collectRichText(child, out, depth + 1);
  }
  return out;
}

function richTextFromNode(node) {
  const rich = node?.richResponseMessage;
  if (!rich || typeof rich !== "object") return "";
  const parts = [];
  for (const sub of Array.isArray(rich.submessages) ? rich.submessages : []) {
    if (sub?.messageText) parts.push(String(sub.messageText).trim());
    for (const block of sub?.codeMetadata?.codeBlocks || []) if (block?.codeContent) parts.push(String(block.codeContent).trim());
    for (const row of sub?.tableMetadata?.rows || []) if (Array.isArray(row?.items) && row.items.length) parts.push(row.items.join(" | "));
    if (sub?.latexMetadata?.text) parts.push(String(sub.latexMetadata.text).trim());
    if (sub?.imageMetadata?.imageText) parts.push(String(sub.imageMetadata.imageText).trim());
    if (sub?.contentItemsMetadata?.itemsMetadata) {
      for (const item of sub.contentItemsMetadata.itemsMetadata) if (item?.reelItem?.title) parts.push(String(item.reelItem.title).trim());
    }
  }
  if (!parts.length && rich.unifiedResponse?.data) {
    const decoded = jsonFromRichData(rich.unifiedResponse.data);
    collectRichText(decoded, parts);
  }
  return parts.filter(Boolean).join("\n").trim();
}

function richImageUrl(rich) {
  if (!rich || typeof rich !== "object") return "";
  const urls = [];
  for (const sub of Array.isArray(rich.submessages) ? rich.submessages : []) {
    const direct = sub?.imageMetadata?.imageUrl;
    if (direct) urls.push(direct.imageHighResUrl, direct.imagePreviewUrl, direct.sourceUrl);
    for (const item of sub?.gridImageMetadata?.imageUrls || []) urls.push(item?.imageHighResUrl, item?.imagePreviewUrl, item?.sourceUrl);
    if (sub?.dynamicMetadata?.url) urls.push(sub.dynamicMetadata.url);
  }
  return urls.find((url) => /^https?:\/\//i.test(String(url || ""))) || "";
}

function textInNode(node) {
  if (!node || typeof node !== "object") return "";
  const candidates = [
    richTextFromNode(node),
    node.conversation,
    node.extendedTextMessage?.text,
    node.imageMessage?.caption,
    node.videoMessage?.caption,
    node.documentMessage?.caption,
    node.ptvMessage?.caption,
    node.audioMessage?.caption,
    node.aiMessage?.text,
    node.aiMessage?.body,
    node.buttonsResponseMessage?.selectedDisplayText,
    node.buttonsResponseMessage?.selectedButtonId,
    node.listResponseMessage?.title,
    node.listResponseMessage?.description,
    node.templateButtonReplyMessage?.selectedDisplayText,
    node.templateButtonReplyMessage?.selectedId,
    node.interactiveResponseMessage?.body?.text,
    node.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson,
  ];
  for (const value of candidates) {
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return "";
}

/** Extract text from a decrypted response, including stream/edit wrappers. */
export function textFromMessage(input) {
  for (const node of messageNodes(input)) {
    const text = textInNode(node);
    if (text) return text;
  }
  return "";
}

function mediaAt(node, contentKey, kind, defaultMimetype) {
  const value = node?.[contentKey];
  if (!value || typeof value !== "object") return null;
  return { kind, mimetype: value.mimetype || defaultMimetype, node: value, contentKey };
}

/** Find image/media content at any supported nesting level. */
export function mediaFromMessage(input, { imagesOnly = false } = {}) {
  for (const node of messageNodes(input)) {
    const image = mediaAt(node, "imageMessage", "image", "image/jpeg");
    if (image) return image;
    const doc = node.documentMessage;
    if (doc && /^image\//i.test(String(doc.mimetype || ""))) {
      return { kind: "document", mimetype: doc.mimetype, node: doc, contentKey: "documentMessage" };
    }
    const richUrl = richImageUrl(node?.richResponseMessage);
    if (richUrl) {
      return { kind: "rich-image", mimetype: "image/jpeg", node: node.richResponseMessage, contentKey: "richResponseMessage", url: richUrl };
    }
    if (imagesOnly) continue;
    const sticker = mediaAt(node, "stickerMessage", "sticker", "image/webp");
    if (sticker) return sticker;
    const video = mediaAt(node, "videoMessage", "video", "video/mp4");
    if (video) return video;
    const audio = mediaAt(node, "audioMessage", "audio", "audio/ogg");
    if (audio) return audio;
  }
  return null;
}

export function inspectMetaResponse(message, { imagesOnly = false } = {}) {
  const media = mediaFromMessage(message, { imagesOnly });
  const text = textFromMessage(message);
  return { message, text, media, hasContent: Boolean(text || media) };
}

export function asNonEmptyBuffer(value) {
  try {
    const out = Buffer.isBuffer(value)
      ? value
      : value instanceof Uint8Array
        ? Buffer.from(value)
        : value instanceof ArrayBuffer
          ? Buffer.from(value)
          : value?.length
            ? Buffer.from(value)
            : value?.byteLength
              ? Buffer.from(value)
              : null;
    return out?.length ? out : null;
  } catch {
    return null;
  }
}

async function fetchMetaMediaUrl(url) {
  try {
    if (!/^https?:\/\//i.test(String(url || "")) || typeof fetch !== "function") return null;
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) return null;
    const raw = await response.arrayBuffer();
    const bytes = asNonEmptyBuffer(raw);
    // Do not accept an HTML error page as a generated image.
    const type = String(response.headers?.get?.("content-type") || "").toLowerCase();
    if (type && !type.startsWith("image/") && !type.startsWith("application/octet-stream")) return null;
    return bytes;
  } catch {
    return null;
  }
}

export async function downloadMetaMedia(sock, msg, customDownload = null) {
  try {
    const media = mediaFromMessage(msg);
    let raw = customDownload ? await customDownload(msg) : null;
    let bytes = asNonEmptyBuffer(raw);
    // An empty custom result is a failed attempt, not a successful download;
    // continue through the Native response's URL or Baileys media downloader.
    if (!bytes && media?.url) {
      raw = await fetchMetaMediaUrl(media.url);
      bytes = asNonEmptyBuffer(raw);
    }
    if (!bytes && !media?.url) {
      const mod = await import("@whiskeysockets/baileys");
      const fn = mod.downloadMediaMessage || mod.default?.downloadMediaMessage;
      if (typeof fn === "function") bytes = asNonEmptyBuffer(await fn(msg, "buffer", {}, { reuploadRequest: sock?.updateMediaMessage }));
    }
    return bytes;
  } catch {
    return null;
  }
}

function eventMessages(payload, eventName) {
  if (eventName === "messages.upsert") return Array.isArray(payload?.messages) ? payload.messages : [];
  const list = Array.isArray(payload) ? payload : [payload];
  const out = [];
  for (const update of list) {
    if (!update?.update?.message) continue;
    out.push({
      ...update,
      message: update.update.message,
      messageTimestamp: update.update.messageTimestamp || update.messageTimestamp,
    });
  }
  return out;
}

function messageKey(msg) {
  return `${String(msg?.key?.remoteJid || "")}|${String(msg?.key?.id || "")}|${String(msg?.key?.fromMe || false)}`;
}

// A prompt used to install two listeners of its own. That was correct for one
// request, but concurrent native Meta requests could grow the EventEmitter
// listener list, trigger MaxListenersExceededWarning, and scan the same event
// once per request. Keep one dispatcher per socket and fan out only to the
// short-lived waiters that actually target that socket.
const _responseDispatchers = new WeakMap();

function responseDispatcherFor(sock) {
  if (!sock?.ev?.on) return null;
  const existing = _responseDispatchers.get(sock);
  if (existing) return existing;

  const dispatcher = {
    waiters: new Set(),
    onUpsert: null,
    onUpdate: null,
  };
  dispatcher.onUpsert = (payload) => {
    const messages = eventMessages(payload, "messages.upsert");
    if (!messages.length) return;
    for (const waiter of [...dispatcher.waiters]) {
      for (const message of messages) {
        try { Promise.resolve(waiter.accept(message)).catch(() => {}); } catch { }
      }
    }
  };
  dispatcher.onUpdate = (payload) => {
    const messages = eventMessages(payload, "messages.update");
    if (!messages.length) return;
    for (const waiter of [...dispatcher.waiters]) {
      for (const message of messages) {
        try { Promise.resolve(waiter.accept(message)).catch(() => {}); } catch { }
      }
    }
  };
  try { sock.ev.on("messages.upsert", dispatcher.onUpsert); } catch { }
  try { sock.ev.on("messages.update", dispatcher.onUpdate); } catch { }
  _responseDispatchers.set(sock, dispatcher);
  return dispatcher;
}

function releaseResponseWaiter(sock, dispatcher, waiter) {
  if (!dispatcher) return;
  dispatcher.waiters.delete(waiter);
  if (dispatcher.waiters.size) return;
  try { sock.ev?.off?.("messages.upsert", dispatcher.onUpsert); } catch { }
  try { sock.ev?.off?.("messages.update", dispatcher.onUpdate); } catch { }
  if (_responseDispatchers.get(sock) === dispatcher) _responseDispatchers.delete(sock);
}

/**
 * Listen for a decrypted response while sending one prompt. The listener is
 * attached before sendMessage, handles upsert and stream/edit updates, and only
 * resolves media requests after a real non-empty Buffer has been downloaded.
 */
export function waitForMetaResponse({
  sock,
  target,
  send,
  timeoutMs = 25000,
  needMedia = false,
  imagesOnly = false,
  download = null,
  logger = null,
  onSent = null,
  onProgress = null,
} = {}) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let textTimer = null;
    let pendingText = null;
    const processing = new Set();
    const dispatcher = responseDispatcherFor(sock);
    const waiter = { accept: null };
    const finish = (value) => {
      if (done) return;
      done = true;
      try { clearTimeout(timer); } catch { }
      try { clearTimeout(textTimer); } catch { }
      releaseResponseWaiter(sock, dispatcher, waiter);
      resolve(value);
    };
    const queueText = (value) => {
      // Native Meta can send a short rich-response fragment and then edit the
      // same message. Wait for a quiet window so callers receive the composed
      // answer instead of the first fragment.
      const oldLength = Number(pendingText?.text?.length || 0);
      const newLength = Number(value?.text?.length || 0);
      if (!pendingText || newLength >= oldLength || pendingText.key?.id === value?.key?.id) pendingText = value;
      try { clearTimeout(textTimer); } catch { }
      textTimer = setTimeout(() => finish(pendingText), 700);
      try { textTimer.unref?.(); } catch { }
    };
    const isTarget = (msg) => {
      const jid = String(msg?.key?.remoteJid || "").trim();
      return jid === String(target || "").trim();
    };
    const accept = async (msg) => {
      if (done || !msg?.key?.id || !isTarget(msg)) return;
      // The linked phone's own copy of a prompt is routed to the bot chat by
      // Baileys, but it is not the bot's answer.
      if (msg.key.fromMe === true) return;
      const id = messageKey(msg);
      if (processing.has(id)) return;
      const inspected = inspectMetaResponse(msg, { imagesOnly });
      if (!inspected.hasContent) return;
      if (!needMedia) {
        queueText({ ...inspected, key: msg.key, raw: msg });
        return;
      }
      if (!inspected.media) return;
      processing.add(id);
      let buffer = null;
      try { buffer = await downloadMetaMedia(sock, msg, download); } catch { }
      processing.delete(id);
      if (done) return;
      if (buffer?.length) {
        finish({ ...inspected, buffer, key: msg.key, raw: msg });
      } else {
        try { onProgress?.({ ...inspected, key: msg.key, reason: "empty-media-buffer" }); } catch { }
      }
    };
    waiter.accept = accept;
    if (dispatcher) dispatcher.waiters.add(waiter);
    timer = setTimeout(() => {
      try { logger?.warn?.({ target }, "[META-AI] لم يصل رد مفكوك خلال المهلة"); } catch { }
      finish(null);
    }, Math.max(100, Number(timeoutMs) || 25000));
    Promise.resolve()
      .then(() => send?.())
      .then((sent) => { try { onSent?.(sent); } catch { } })
      .catch((err) => {
        try { logger?.warn?.({ target, err: String(err?.message || err).slice(0, 180) }, "[META-AI] فشل إرسال الطلب"); } catch { }
        finish(null);
      });
  });
}
