// dist/lib/chat-live.mjs — [LIVE-HUB v8.55.0]
// ═══════════════════════════════════════════════════════════════════════════════
// لماذا هذا الملف؟
// كان البث اللحظي في الويب آب يعتمد على SSE وحده وبلا أي «ذاكرة»: إذا لم يصل
// الحدث (اختلاف مُعرّف، أو وسيط يخزّن الاستجابة، أو انقطاع قصير) **يضيع نهائياً**
// ولا يعرف العميل أن هناك رسالة فاتته. هنا نحلّ ذلك جذرياً بثلاث أفكار:
//
//  1) تسلسل (seq) لكل حدث + مخزن حلقي في الرام ⇒ أي عميل يعيد الاتصال ويقول
//     «آخر تسلسل رأيته» فيُعاد إرسال ما فاته **بلا فجوة** (at-least-once).
//  2) مطابقة بالمُعرّف المُوحَّد (bucket) لا بمُعرّف المستخدم الخام ⇒ لا تختفي
//     رسائل الأعضاء لأن البوت يكتبها بمُعرّف داخلي والويب يقرأ بمُعرّف تيليجرام.
//  3) long-poll (طلب معلّق) بجانب SSE ⇒ يعمل خلف أي وسيط/نفق يخزّن SSE،
//     ويُرجع فوراً عند وصول الرسالة، فيبقى التسليم لحظياً حتى لو مات SSE.
//
// كل شيء في الرام وبحدود صريحة، ولا يرمي أبداً.
// ═══════════════════════════════════════════════════════════════════════════════

const DEFAULTS = {
  max: 800,                 // أقصى عدد أحداث محفوظة
  ttlMs: 5 * 60 * 1000,     // عمر الحدث داخل المخزن
};

function safe(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

export function createLiveHub(options = {}) {
  const max = Math.max(50, Number(options.max) || DEFAULTS.max);
  const ttlMs = Math.max(10_000, Number(options.ttlMs) || DEFAULTS.ttlMs);

  let seq = 0;
  const ring = [];
  const subscribers = new Set();
  const waiters = new Set();
  const stats = { pushed: 0, replayed: 0, delivered: 0, timedOut: 0, subscribers: 0, waiters: 0 };

  const trim = () => {
    const now = Date.now();
    while (ring.length && (ring.length > max || now - ring[0].at > ttlMs)) ring.shift();
  };

  /** يضيف حدثاً (entry/ack) ويوقظ كل من ينتظره. */
  function push(item = {}) {
    const event = { seq: ++seq, at: Date.now(), ...item };
    ring.push(event);
    trim();
    stats.pushed += 1;
    for (const sub of [...subscribers]) {
      try { if (sub.match(event)) { sub.cb(event); stats.delivered += 1; } } catch { /* ignore */ }
    }
    for (const waiter of [...waiters]) {
      try { waiter.offer(event); } catch { /* ignore */ }
    }
    return event;
  }

  /** كل الأحداث بعد تسلسل معيّن، مع إمكانية تصفية. */
  function since(after = 0, match = () => true) {
    const from = Number(after) || 0;
    const out = ring.filter((event) => event.seq > from && safe(() => match(event), false));
    stats.replayed += out.length;
    return out;
  }

  function subscribe(match, cb) {
    const sub = { match: typeof match === 'function' ? match : () => true, cb: typeof cb === 'function' ? cb : () => {} };
    subscribers.add(sub);
    stats.subscribers = subscribers.size;
    return {
      unsubscribe() { subscribers.delete(sub); stats.subscribers = subscribers.size; },
      get active() { return subscribers.has(sub); },
    };
  }

  /**
   * ينتظر أول حدث مطابق (أو مجموعة أحداث دفعة واحدة) حتى المهلة.
   * يعيد { events, seq, timedOut }.
   */
  function wait({ after = 0, match = () => true, timeoutMs = 20_000, maxEvents = 50 } = {}) {
    const from = Number(after) || 0;
    const ready = since(from, match);
    if (ready.length) return Promise.resolve({ events: ready.slice(0, maxEvents), seq: ready[ready.length - 1].seq, timedOut: false });

    return new Promise((resolve) => {
      const collected = [];
      let done = false;
      let timer = null;
      const finish = (timedOut) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        waiters.delete(waiter);
        stats.waiters = waiters.size;
        if (timedOut) stats.timedOut += 1;
        resolve({
          events: collected.slice(0, maxEvents),
          seq: collected.length ? collected[collected.length - 1].seq : from,
          timedOut,
        });
      };
      const waiter = {
        offer(event) {
          if (done) return;
          if (event.seq <= from) return;
          if (!safe(() => match(event), false)) return;
          collected.push(event);
          // ننتظر «نافذة تجميع» قصيرة جداً لالتقاط ما يصل بنفس اللحظة
          setTimeout(() => finish(false), 0);
        },
      };
      // لا نستخدم unref هنا: المؤقّت هو ما يضمن أن الانتظار ينتهي بمهلة
      // بدل أن يبقى الطلب معلّقاً (كان يترك long-poll بلا نهاية في الاختبار).
      timer = setTimeout(() => finish(true), Math.max(1000, Number(timeoutMs) || 20_000));
      waiters.add(waiter);
      stats.waiters = waiters.size;
    });
  }

  function snapshot() {
    trim();
    return { seq, size: ring.length, ...stats, now: Date.now() };
  }

  return { push, since, subscribe, wait, snapshot, get seq() { return seq; } };
}

/**
 * مُطابِق مُعرّف «حصانة من الاختلاف»: يقارن مجموعتي أسماء بدل نص واحد.
 * ينجح إذا تشابهت المجموعتان في أي عنصر (الخام أو المُوحَّد أو مُعرّف المالك).
 */
export function makeSameBucket(canonUid, ownerIds = []) {
  const owners = new Set((ownerIds || []).map((x) => String(x || '').trim()).filter(Boolean));
  const bag = (uid) => {
    const raw = String(uid || '').trim();
    const out = new Set();
    if (raw) out.add(raw);
    const canon = safe(() => String(canonUid(raw) || '').trim(), '');
    if (canon) out.add(canon);
    for (const owner of owners) out.add(owner);
    // [v8.53.0] مُعرّفا تيليجرام قد يظهران كـ number أو string
    if (/^\d+$/.test(raw)) out.add(raw.replace(/^0+/, ''));
    return out;
  };
  return (a, b) => {
    const left = bag(a);
    const right = bag(b);
    for (const value of left) if (right.has(value)) return true;
    return false;
  };
}
