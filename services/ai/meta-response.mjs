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

/**
 * [META-STREAM v8.95.1] 🐞 حالة الرسالة من داخل الحمولة نفسها.
 * Meta AI ترسل الفقرة الأولى ثم **تُعدّل نفس الرسالة** (messageSecret / stream)
 * حتى يكتمل الجواب. لا يكفي الاعتماد على `messages.update`:
 * بعض النسخ تُسلِّم التعديل عبر `messages.upsert` مع `messageStubType`، وبعضها
 * يضعه في `protocolMessage.editedMessage` — وكل ذلك كان يُقرأ كأنه **نص نهائي**.
 */
export function streamStateOf(msg) {
  const stub = msg?.messageStubType;
  const stubText = String(msg?.messageStubParameters?.[0] ?? "");
  // 3 = MESSAGE_EDIT في بروتوكول واتساب
  const isEdit = stub === 3 || /\bedit/i.test(stubText);
  let edited = isEdit;
  try {
    for (const node of messageNodes(msg)) {
      if (node?.protocolMessage?.editedMessage) { edited = true; break; }
      if (node?.editedMessage) { edited = true; break; }
    }
  } catch { }
  return { edited, stub: stub ?? null, stubText };
}

/** هل هذه الحمولة تحمل **إشارة** أن البوت يكتب الآن؟ (نستغلها لتمديد الانتظار) */
/**
 * [META-STREAM v8.95.1] هل النص يبدو **جواباً مكتملاً** أم مقطعاً وسطياً؟
 * مقاطع Meta الأولى عادةً تنتهي بلا علامة ختام («إليك الخطوات:» أو كلمة مبتورة)،
 * والجواب الكامل ينتهي بنقطة/استفهام/سطر جديد أو يكون طويلاً.
 */
export function looksCompleteText(text) {
  const t = String(text || "").trim();
  if (t.length >= 300) return true;
  return /[.!?؟:؛…)\]}\n]$/.test(t);
}

export function isTypingSignal(msg) {
  const stub = msg?.messageStubType;
  const stubText = String(msg?.messageStubParameters?.[0] ?? "");
  return /typing|composing|presence/i.test(stubText) || stub === 60 || stub === 61;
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
/**
 * [META-STREAM v8.95.1] ينتظر **حتى يكتمل** رد Meta AI، لا أول بدلية نص.
 *
 * 🐞 العلة القديمة: `queueText` كانت تُنهي الانتظار بعد **700ms هدوء** فقط.
 * والـ700ms دي تُحسب من وصول **أي** رسالة — فإذا وصفت Meta أول مقطع ثم
 * أخذت 3-5 ثوانٍ لتُعدّل نفس الرسالة بالجواب الكامل، كنّا نُعيد المقطع الأول
 * ونترك الباقي. النتيجة: البوت «يأخذ أول بدلية النص ويوقف».
 *
 * الآن ثلاث إشارات تُبقي الانتظار مفتوحاً:
 *   ① `messages.update` / `protocolMessage.editedMessage` / `messageStubType=3`
 *      ⇒ الرسالة **قيد التعديل** فلا يجوز إغلاقها.
 *   ② النص **ينمو** بين نسختين لنفس الرسالة ⇒ ما زال يُكتب.
 *   ③ إشارة كتابة (`composing/paused`) من البوت ⇒ ننتظر بعدها.
 *
 * ولا نُغلق إلا بعد: (نص مستقر لمدة `settleMs`) + (لا تعديل معلّق) + (لا كتابة).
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
  settleMs = Number(process.env.META_AI_SETTLE_MS) || 1800,
  firstWaitMs = Number(process.env.META_AI_FIRST_WAIT_MS) || 3200,
  hardTimeoutMs = Number(process.env.META_AI_HARD_TIMEOUT_MS) || 0,
} = {}) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let settleTimer = null;
    let extendTimer = null;
    let pendingText = null;
    let lastTextLength = 0;
    let sawStreamSignal = false;
    let deadline = Date.now() + Math.max(100, Number(timeoutMs) || 25000);
    const _base = Math.max(100, Number(timeoutMs) || 25000);
    const _hard = Number(hardTimeoutMs) > 0 ? Number(hardTimeoutMs) : _base * 3;
    const hardCap = Date.now() + _hard;
    const processing = new Set();
    const dispatcher = responseDispatcherFor(sock);
    const waiter = { accept: null };

    const finish = (reason = "settled") => {
      if (done) return;
      done = true;
      try { clearTimeout(timer); } catch { }
      try { clearTimeout(settleTimer); } catch { }
      try { clearTimeout(extendTimer); } catch { }
      releaseResponseWaiter(sock, dispatcher, waiter);
      if (pendingText) {
        try { logger?.debug?.({ target, reason, chars: pendingText.text.length }, "[META-AI] إنهاء الانتظار"); } catch { }
      }
      resolve(pendingText || null);
    };

    const armDeadline = () => {
      try { clearTimeout(timer); } catch { }
      // لا نتجاوز السقف الصارم إن حُدِّد
      if (hardCap) deadline = Math.min(deadline, hardCap);
      const left = Math.max(100, deadline - Date.now());
      timer = setTimeout(() => {
        try { logger?.warn?.({ target }, "[META-AI] لم يكتمل الرد خلال المهلة — أعيد آخر نسخة وصلت"); } catch { }
        finish("timeout");
      }, left);
    };

    // ⏳ تمديد المهلة عندما يُظهر البوت أنه ما زال يكتب (بحد أقصى سقف صارم)
    const extendWait = (ms = 8000) => {
      if (done) return;
      const next = Date.now() + ms;
      if (hardCap && next > hardCap) return;
      if (next > deadline) { deadline = next; armDeadline(); }
    };

    /**
     * يُسجّل النص الأحدث ويؤجّل الإغلاق.
     * @param {{edited:boolean}} meta — هل هذه النسخة قيد التعديل؟
     */
    const queueText = (value, meta = {}) => {
      const text = String(value?.text || "");
      const sameId = pendingText && value?.key?.id && pendingText.key?.id === value.key.id;
      if (meta.edited) sawStreamSignal = true;
      // التعديل القادم لنفس الرسالة هو النسخة الأدق — نأخذه حتى لو كان أقصر
      // (نادراً ما يحدث، لكن يحدث عند إعادة صياغة Meta لردّها).
      const grows = !sameId || text.length >= lastTextLength;
      if (!pendingText || meta.edited || grows) {
        pendingText = { ...value, streamed: sawStreamSignal };
        lastTextLength = text.length;
      } else {
        // نسخة بلا تعديل وأقصر لنفس الرسالة = ليست تحديثاً، نتجاهلها
        return;
      }
      if (text.length > 0) extendWait(8000);
      // [META-STREAM v8.95.1] ثلاث حالات للانتظار:
      //   • تعديل وصل            ⇒ نافذة استقرار قصيرة (التعديلات تتوالى بسرعة)
      //   • نص يبدو مكتملاً       ⇒ نافذة استقرار قصيرة
      //   • نص أول غير مكتمل      ⇒ **نافذة أطول** لأن Meta لم تُرسل التعديل بعد
      const waitMs = meta.edited ? settleMs
        : (looksCompleteText(text) ? settleMs : Math.max(settleMs, firstWaitMs));
      try { clearTimeout(settleTimer); } catch { }
      settleTimer = setTimeout(() => finish(meta.edited ? "settle-after-edit" : "settle"), waitMs);
    };

    const isTarget = (msg) => {
      const jid = String(msg?.key?.remoteJid || "").trim();
      return jid === String(target || "").trim();
    };

    const accept = async (msg) => {
      if (done || !msg?.key?.id || !isTarget(msg)) return;
      if (msg.key.fromMe === true) return;

      // ① إشارة كتابة ⇒ أطل المهلة ولا تفعل شيئاً آخر
      if (isTypingSignal(msg)) {
        if (pendingText) extendWait(10000);
        return;
      }

      const id = messageKey(msg);
      const state = streamStateOf(msg);
      if (state.edited) sawStreamSignal = true;

      // ② رسالة معروفة سابقاً لكنها **تعديل** ⇒ نعيد قراءتها ولا نتجاهلها
      const known = processing.has(id);
      if (known && !state.edited) return;

      const inspected = inspectMetaResponse(msg, { imagesOnly });
      if (!inspected.hasContent) return;
      if (!needMedia) {
        queueText({ ...inspected, key: msg.key, raw: msg }, { edited: state.edited });
        return;
      }
      if (!inspected.media) return;
      processing.add(id);
      let buffer = null;
      try { buffer = await downloadMetaMedia(sock, msg, download); } catch { }
      processing.delete(id);
      if (done) return;
      if (buffer?.length) {
        pendingText = { ...inspected, buffer, key: msg.key, raw: msg };
        finish("media");
      } else {
        try { onProgress?.({ ...inspected, key: msg.key, reason: "empty-media-buffer" }); } catch { }
      }
    };

    waiter.accept = accept;
    if (dispatcher) dispatcher.waiters.add(waiter);
    armDeadline();
    Promise.resolve()
      .then(() => send?.())
      .then((sent) => { try { onSent?.(sent); } catch { } })
      .catch((err) => {
        try { logger?.warn?.({ target, err: String(err?.message || err).slice(0, 180) }, "[META-AI] فشل إرسال الطلب"); } catch { }
        done = true;
        try { clearTimeout(timer); } catch { }
        try { clearTimeout(settleTimer); } catch { }
        releaseResponseWaiter(sock, dispatcher, waiter);
        resolve(null);
      });
  });
}
