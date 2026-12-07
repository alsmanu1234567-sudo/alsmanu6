// dist/lib/receipts.mjs — [RECEIPTS v8.57.0] علامات صح حقيقية
// ═══════════════════════════════════════════════════════════════════════════════
// المشكلة: الواجهة كانت تعرض ✓/✓✓ من قيمة `ack` الابتدائية فقط (1 = أُرسلت)
// فلا تتغيّر أبداً ⇒ علامات «مزيّفة». والمصدر الحقيقي لحالتين لم يكن مسموعاً أصلاً:
//   • messages.update        ⇒ الحالة المجمّعة (1 أُرسلت، 2 وصلت، 3 قُرئت، 4 شُغّلت)
//   • message-receipt.update ⇒ إيصال لكل عضو (groups) ⇒ وصل/قرأ/شغّل
// هذا الملف يسمع الاثنين ويحتفظ بإيصالات كل رسالة (بحدود صريحة)، ثم يبثّ
// التحديث على chatEvents نفسها التي يستهلكها الويب آب ⇒ العلامة تتغيّر لحظياً
// وتُبنى على دليل من واتساب لا على تخمين.
// ═══════════════════════════════════════════════════════════════════════════════

const MAX_ENTRIES = 800;
const TTL_MS = 24 * 60 * 60 * 1000;

const store = new Map(); // `${uid}|${jid}|${id}` → entry
const attached = new WeakSet();
const stats = { statusUpdates: 0, receipts: 0, emitted: 0 };

const chatters = () => {
  try { return globalThis.__CHATLOG__?.chatEvents || null; } catch { return null; }
};

const k = (uid, jid, id) => `${String(uid || "")}|${String(jid || "")}|${String(id || "")}`;

function entryFor(key) {
  let entry = store.get(key);
  if (!entry) {
    // updatedAt عند الإنشاء: بقيمته الصفرية كان prune يحذف الإيصال في اللحظة نفسها
    // (now - 0 > TTL) فلا تُسجَّل أي علامة صح أبداً.
    entry = { delivered: new Set(), read: new Set(), played: new Set(), ack: 0, updatedAt: Date.now() };
    store.set(key, entry);
    trim();
  }
  return entry;
}

function trim() {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (now - (entry.updatedAt || 0) > TTL_MS) store.delete(key);
  }
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

const ACK_LABEL = { 0: "pending", 1: "sent", 2: "delivered", 3: "read", 4: "played" };

function publicEntry(entry) {
  const ack = Number(entry.ack) || 0;
  return {
    ack,
    label: ACK_LABEL[ack] || (ack > 4 ? "read" : "pending"),
    delivered: entry.delivered.size,
    read: entry.read.size,
    played: entry.played.size,
    updatedAt: entry.updatedAt || 0,
  };
}

function emit(uid, jid, id, entry) {
  stats.emitted += 1;
  try {
    chatters()?.emit("receipt", {
      uid: String(uid || ""),
      jid: String(jid || ""),
      id: String(id || ""),
      ...publicEntry(entry),
    });
  } catch { }
}

/** الحالة المجمّعة من messages.update. لا تُنزل الحالة للأسفل أبداً. */
export function noteStatus({ uid, jid, id, status } = {}) {
  const n = Number(status);
  if (!uid || !jid || !id || !Number.isFinite(n)) return null;
  const entry = entryFor(k(uid, jid, id));
  stats.statusUpdates += 1;
  if (n >= entry.ack) entry.ack = n;
  entry.updatedAt = Date.now();
  const out = publicEntry(entry);
  emit(uid, jid, id, entry);
  return out;
}

/**
 * إيصال عضو واحد. الشكل من Baileys: { userJid, receiptTimestamp, readTimestamp, playedTimestamp }
 * الوصول يُستنتج من وجود الإيصال، والقراءة من readTimestamp، والتشغيل من playedTimestamp.
 */
export function noteReceipt({ uid, jid, id, receipt } = {}) {
  if (!uid || !jid || !id || !receipt || typeof receipt !== "object") return null;
  const entry = entryFor(k(uid, jid, id));
  stats.receipts += 1;
  // إيصال بلا مُعرّف عضو يُحتسب للمحادثة نفسها (محادثة فردية)
  const participant = String(receipt.userJid || receipt.participant || jid);
  entry.delivered.add(participant);
  let next = 2;
  if (Number(receipt.readTimestamp) > 0 || receipt.read === true) { entry.read.add(participant); next = 3; }
  if (Number(receipt.playedTimestamp) > 0 || receipt.played === true) { entry.played.add(participant); next = Math.max(next, 4); }
  if (next > entry.ack) entry.ack = next;
  entry.updatedAt = Date.now();
  const out = publicEntry(entry);
  emit(uid, jid, id, entry);
  return out;
}

export function receiptFor(uid, jid, id) {
  const entry = store.get(k(uid, jid, id));
  return entry ? publicEntry(entry) : null;
}

/** خريطة إيصالات لرسائل محددة (تستخدمها واجهة السجل عند التحميل). */
export function snapshot(uid, jid, ids = []) {
  const out = {};
  for (const id of ids || []) {
    const entry = store.get(k(uid, jid, id));
    if (entry) out[String(id)] = publicEntry(entry);
  }
  return out;
}

/** يوصّل المستمعين على سوكت واحد فقط مرة واحدة (يُستدعى عند كل ربط). */
export function attachReceipts(sock, uid) {
  try {
    const ev = sock?.ev;
    if (!ev || typeof ev.on !== "function" || !uid) return false;
    if (attached.has(ev)) return false;
    attached.add(ev);
    ev.on("messages.update", (updates = []) => {
      for (const update of updates || []) {
        try {
          noteStatus({
            uid,
            jid: update?.key?.remoteJid,
            id: update?.key?.id,
            status: update?.update?.status,
          });
        } catch { }
      }
    });
    ev.on("message-receipt.update", (items = []) => {
      for (const item of items || []) {
        try {
          noteReceipt({ uid, jid: item?.key?.remoteJid, id: item?.key?.id, receipt: item?.receipt });
        } catch { }
      }
    });
    return true;
  } catch { return false; }
}

export function stats_() { return { ...stats, entries: store.size, attachedMode: true }; }

export function _resetReceiptsForTest() { store.clear(); stats.statusUpdates = 0; stats.receipts = 0; stats.emitted = 0; }
