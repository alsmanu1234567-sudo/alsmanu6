import { getMessageCutoff, isMessageAfterCutoff, guardMessageSocket, noteIncoming, getProcessingDiagnostics, isMessageProcessingPaused } from "./message-cutoff.mjs";

/**
 * engine/msg-pipeline.mjs — v2
 * ─────────────────────────────────────────────────────────────────
 * خط معالجة الرسائل ذو الأولوية — يمنع تسونامي newsletter من إيقاف "رسالي".
 *
 * التطويرات v2:
 *  • timeout للإبلاغ؛ الخانة لا تتحرر حتى تتوقف المهمة فعلياً
 *  • teardown(userId) — إلغاء كل المهام المعلّقة لمستخدم عند قطع اتصاله
 *  • إحصائيات per-user منفصلة
 *  • تسجيل عيّنة من الرسائل المتجاهلة (كل 10 رسائل) بدل الصمت
 *  • حراسة مزدوجة: isNewsletter تُكتشف أيضاً من remoteJid
 *
 * الـ Lanes (مشتركة بين جميع المستخدمين — الأولوية تكفل العزل):
 *   LANE_COMMAND    priority=10 — concurrency=3 — انتظار حتى 128 لكل مستخدم
 *   LANE_NOTIFY     priority=5  — concurrency=5 — timeout=30s — سقف=200
 *   LANE_NEWSLETTER priority=1  — concurrency=2 — timeout=10s — سقف=50
 *
 * Exports:
 *   setupMsgPipeline(sock, userId, applyForward, mainHandler, hooks)
 *   teardown(userId)
 *   getPipelineStats()
 *   getUserStats(userId)
 */

import { Queue } from "./queue.mjs";

// ── Lanes ────────────────────────────────────────────────────────
const LANE_COMMAND    = new Queue({ maxConcurrent: 3, maxRetries: 0, timeout: 60_000 });
const LANE_NOTIFY     = new Queue({ maxConcurrent: 5, maxRetries: 0,                  timeout: 30_000 });
const LANE_NEWSLETTER = new Queue({ maxConcurrent: 2, maxRetries: 0,                  timeout: 10_000 });

const CAP_NOTIFY     = 200;
const CAP_NEWSLETTER = 50;

// [SOCKET-LIFECYCLE] لكل سوكت هوية مستقلة حتى نُلغي مهامه ومراقبه
// دون مسح طوابير سوكتات أرقام أخرى للمستخدم نفسه.
let _socketSeq = 0;
const _socketIds = new WeakMap();
const _socketCleanups = new WeakMap();
function _socketId(sock) {
  let id = _socketIds.get(sock);
  if (!id) {
    id = `s${++_socketSeq}`;
    _socketIds.set(sock, id);
  }
  return id;
}

// ── إحصائيات عامة ────────────────────────────────────────────────
const _stats = { received: 0, commands: 0, notify: 0, newsletter: 0, dropped: 0, silentSocket: false, lastSkip: null, lastConn: null, ownFromAppend: 0 };

// ── إحصائيات per-user ────────────────────────────────────────────
/** @type {Map<string, {commands:number, notify:number, newsletter:number, dropped:number, lastAt:number}>} */
const _userStats = new Map();
const USER_STATS_MAX = 2048;
const USER_STATS_TTL_MS = 6 * 60 * 60 * 1000;

function _pruneUserStats(now = Date.now()) {
  let removed = 0;
  for (const [key, value] of _userStats) {
    if (now - Number(value?.lastAt || 0) > USER_STATS_TTL_MS) {
      _userStats.delete(key);
      removed++;
    }
  }
  while (_userStats.size > USER_STATS_MAX) {
    let oldestKey;
    let oldestAt = Infinity;
    for (const [key, value] of _userStats) {
      const at = Number(value?.lastAt || 0);
      if (at < oldestAt) { oldestAt = at; oldestKey = key; }
    }
    if (oldestKey === undefined) break;
    _userStats.delete(oldestKey);
    removed++;
  }
  return removed;
}

function _uStat(userId) {
  const key = String(userId);
  let value = _userStats.get(key);
  if (!value) {
    value = { commands: 0, notify: 0, newsletter: 0, dropped: 0, lastAt: 0 };
    _userStats.set(key, value);
  }
  value.lastAt = Date.now();
  if (_userStats.size > USER_STATS_MAX) _pruneUserStats(value.lastAt);
  return value;
}

// ── عيّنة سجلات الحذف (لا نُسجّل كل رسالة محذوفة) ───────────────
let _dropCounter = 0;
const DROP_LOG_SAMPLE = 10; // سجّل واحدة من كل 10

// ══════════════════════════════════════════════════════════════════
// [IMMORTAL-COMMANDS] المسار السريع لأوامر "رسالي"
// ──────────────────────────────────────────────────────────────────
// أوامر المستخدم (fromMe) لا تدخل أي طابور مشترك إطلاقاً.
// تُنفَّذ مباشرة وفوراً — مهما كان عدد المستخدمين ومهما تراكمت
// رسائل الآخرين، أمرك ينفَّذ لحظة كتابته.
//
// حماية: سقف 8 أوامر متزامنة لكل مستخدم (يستحيل تجاوزه بالكتابة اليدوية)
// وعند التجاوز ينتظر الفائض في طابور محدود؛ عند امتلائه يُسجّل الإسقاط.
// ══════════════════════════════════════════════════════════════════
const CMD_INFLIGHT_MAX = 8;
// لا نسمح بتراكم غير محدود، مع عزل حد المستخدم عن بقية الحسابات.
const CMD_PENDING_PER_USER = 128;
const CMD_PENDING_GLOBAL = 2048;
const _cmdPending = new Map();
/** @type {Map<string, number>} */
const _cmdInflight = new Map();

function _execCommandDirect(sock, userId, msg, applyForward, mainHandler, socketId = _socketId(sock)) {
  const cur = _cmdInflight.get(userId) || 0;
  if (cur >= CMD_INFLIGHT_MAX) {
    // فيضان غير طبيعي — الفائض يذهب للطابور القديم (لا يُفقد)
    const waiting = _cmdPending.get(userId) || 0;
    if (waiting >= CMD_PENDING_PER_USER || LANE_COMMAND.getStats().pending >= CMD_PENDING_GLOBAL) {
      _stats.dropped++; _uStat(userId).dropped++;
      if ((++_dropCounter % DROP_LOG_SAMPLE) === 0) process.stderr.write(`[PIPELINE] طابور الأوامر ممتلئ — تم تجاهل ${_stats.dropped} رسالة إجمالاً\n`);
      return;
    }
    _cmdPending.set(userId, waiting + 1);
    let queued = true;
    const decrement = () => { if (!queued) return; queued = false; const n = (_cmdPending.get(userId) || 1) - 1; if (n <= 0) _cmdPending.delete(userId); else _cmdPending.set(userId, n); };
    LANE_COMMAND.push(
      `cmd:${userId}:${socketId}:${msg.key?.remoteJid || ""}`,
      () => { decrement(); return _processMsg(sock, userId, msg, applyForward, mainHandler); },
      10
    ).catch(() => {}).finally(decrement);
    return;
  }
  _cmdInflight.set(userId, cur + 1);
  const done = () => {
    const n = (_cmdInflight.get(userId) || 1) - 1;
    if (n <= 0) _cmdInflight.delete(userId);
    else _cmdInflight.set(userId, n);
  };
  // لا تُحرّر الخانة بالوقت وحده: المهمة قد تظل تعمل في الخلفية.
  return _processMsg(sock, userId, msg, applyForward, mainHandler).catch((err) => { throw err; }).finally(done);
}

// ══════════════════════════════════════════════════════════════════
// [WATCHDOG] كلب الحراسة — إنعاش ذاتي كل 60 ثانية
// ──────────────────────────────────────────────────────────────────
// يراقب القنوات: إذا كانت قناة ممتلئة (running == max) مع مهام منتظرة
// وبدون أي تقدم لـ 3 فحوصات متتالية (3 دقائق) → تحذير في السجل.
// لا يمكن إلغاء مهمة JavaScript معلّقة قسراً بمجرد إسقاط الخانة.
// ══════════════════════════════════════════════════════════════════
const _wdState = new Map(); // laneName -> { lastProcessed, stalls }
let _wdRecoveries = 0;

function _watchdogCheck() {
  const lanes = [
    ["command",    LANE_COMMAND,    3],
    ["notify",     LANE_NOTIFY,     5],
    ["newsletter", LANE_NEWSLETTER, 2],
  ];
  for (const [name, lane, maxC] of lanes) {
    const s = lane.getStats();
    const prev = _wdState.get(name) || { lastProcessed: s.processed, stalls: 0 };
    const frozen = s.running >= maxC && s.pending > 0 && s.processed === prev.lastProcessed;
    const stalls = frozen ? prev.stalls + 1 : 0;
    _wdState.set(name, { lastProcessed: s.processed, stalls });
    if (stalls >= 3) {
      const freed = lane.forceRecover();
      _wdRecoveries += freed;
      _wdState.set(name, { lastProcessed: s.processed, stalls: 0 });
      process.stderr.write(`[WATCHDOG] قناة ${name} متوقفة بمهام لم تنتهِ؛ لم نحرر خانات وهمية حفاظاً على حد التزامن. قد تحتاج لإعادة التشغيل.\n`);
    }
  }
}
const _wdTimer = setInterval(_watchdogCheck, 60_000);
if (typeof _wdTimer.unref === "function") _wdTimer.unref();

// ── الـ API العام ─────────────────────────────────────────────────

/**
 * يُسجّل messages.upsert على السوكت ويوجّه الرسائل عبر الـ lanes.
 */
export function setupMsgPipeline(sock, userId, applyForward, mainHandler, hooks = {}) {
  if (!sock?.ev?.on) return () => {};
  const existing = _socketCleanups.get(sock);
  if (existing) return existing;

  const uid = String(userId);
  const socketId = _socketId(sock);
  const { heartbeat = () => {}, resetRetries = () => {}, onSocketSilent = () => {} } = hooks;
  let stopped = false;

  // [WA-SOCKET-WATCHDOG] كانت السوكت تموت بصمت: لا حدث close ولا إعادة اتصال،
  // فيبقى البوت «شغّالاً» على تيليجرام ولا يستقبل أي رسالة واتساب إلى الأبد.
  // نراقب readyState فعلياً ونطلب إعادة الاتصال بعد ثلاث فحوصات متتالية.
  let _silentChecks = 0, _deadReported = false;
  // [v8.97.2] 🔇 مراقبة **صمت** السوكت لا موته فقط.
  // السبب: `ws.readyState === 1` يبقى مفتوحاً بينما واتساب لا يسلّم أي حدث
  // (رابط Cloudflare مقطوع، أو جلسة أُسقطت من جهة الهاتف). النتيجة: البوت
  // «شغّال» في كل مؤشر بينما لا رسالة تصل ولا أمر يُنفَّذ — وهذا ما حيّر
  // التشخيص سابقاً: commands=0 و dropped=0 و لاسبب ظاهر.
  let _lastMsgAt = Date.now();
  let _silentAnnounced = false;
  const _SILENT_MS = Number(process.env.WA_SILENT_MS) || 5 * 60 * 1000;
  const _sockWatch = setInterval(() => {
    if (stopped) return;
    const ws = sock.ws;
    if (!ws) return; // لم تُفتح بعد — close handler سيتولى الفشل
    const state = typeof ws.readyState === "number" ? ws.readyState : 1;
    // السوكت مفتوح لكن لا رسائل منذ مدة ⇒ نُعلن الصمت (لا نقطع تلقائياً:
    // قد تكون المجموعات هادئة فعلاً، والقطع التعسفي أسوأ من الانتظار)
    if (state === 1) {
      const idle = Date.now() - _lastMsgAt;
      if (idle > _SILENT_MS && !_silentAnnounced) {
        _silentAnnounced = true;
        _stats.silentSocket = true;
        process.stderr.write(
          `[WA-SILENT] السوكت مفتوح لكن لا رسائل منذ ${Math.round(idle / 60000)} دقيقة ` +
          `للمستخدم ${String(userId).slice(0, 8)} — تحقّق من الجلسة/الرابط\n`
        );
        try { globalThis.__WA_SILENT_AT__ = { userId: String(userId), since: _lastMsgAt, detectedAt: Date.now() }; } catch { }
      }
      // ═══ [v8.98.9] 🔴 السبب الجذري لعطل «البوت ما يعالج الرسائل» ═══
      //
      // كان: الإعلان فقط ثم `return` — **بلا أي إصلاح**. والسوكت يبقى
      // readyState=1 إلى الأبد بينما واتساب لا يسلّم حدثاً واحداً.
      // النتيجة: البوت «حيّ» في كل مؤشر ولا يستقبل ولا يرسل شيئاً،
      // والمستخدم يضطر لإعادة الربط يدوياً. وهذا بالضبط ما رصده
      // [WA-SILENT] في bot.log الساعة بعد كل إعادة تشغيل.
      //
      // والآن نُصلحه بثلاث مراحل متدرجة (لا نقطع اتصالاً سليماً):
      //   ① صمت > 5 دقائق  ⇒ ping نشط (presence) لإجبار نبضة الشبكة.
      //   ② صمت > 12 دقيقة ⇒ طلب إعادة اتصال واحدة.
      //   ③ صمت > 25 دقيقة ⇒ نحن نُعيد الاتصال بأنفسنا (onSocketSilent).
      // إذا كانت المجموعات هادئة فعلاً فـ① و② لا يضرّان.
      const _mins = idle / 60000;
      if (_mins > 5 && _mins <= 12) {
        // ① نبضة presence خفيفة كل دقيقة — تُظهر إن كان السوكت ينقل شيئاً
        if (!globalThis.__WA_PING_AT__ || Date.now() - globalThis.__WA_PING_AT__ > 60000) {
          globalThis.__WA_PING_AT__ = Date.now();
          try { sock.sendPresenceUpdate?.("available")?.catch?.(() => { }); } catch { }
        }
      } else if (_mins > 12 && _mins <= 25) {
        // ② طلب إعادة اتصال واحدة فقط (خلال 12-25 دقيقة)
        globalThis.__WA_SILENT_REQ__ = globalThis.__WA_SILENT_REQ__ || new Set();
        if (!globalThis.__WA_SILENT_REQ__.has(String(userId))) {
          globalThis.__WA_SILENT_REQ__.add(String(userId));
          process.stderr.write(`[WA-SILENT-FIX] صمت ${Math.round(_mins)} د — طلب إعادة اتصال واحدة\n`);
          try { onSocketSilent(); } catch { }
        }
      } else if (_mins > 25) {
        // ③ إعادة اتصال قسرية: السوكت «مفتوح» كذباً منذ 25 دقيقة
        globalThis.__WA_FORCE_RECON__ = globalThis.__WA_FORCE_RECON__ || new Set();
        if (!globalThis.__WA_FORCE_RECON__.has(String(userId))) {
          globalThis.__WA_FORCE_RECON__.add(String(userId));
          process.stderr.write(`[WA-SILENT-FIX] صمت ${Math.round(_mins)} د — إعادة اتصال قسرية\n`);
          _lastMsgAt = Date.now();
          _silentAnnounced = false;
          try { _stats.silentSocket = false; } catch { }
          try { onSocketSilent(); } catch { }
        }
      }
      _silentChecks = 0; _deadReported = false; return;
    }
    if (state === 0) return; // CONNECTING
    _silentChecks++;
    if (_silentChecks >= 3 && !_deadReported) {
      _deadReported = true;
      process.stderr.write(`[WA-WATCHDOG] سوكت واتساب غير متصل (readyState=${state}) دون حدث close — نطلب إعادة الاتصال للمستخدم ${String(userId).slice(0, 8)}…\n`);
      try { onSocketSilent(); } catch { }
    }
  }, Number(process.env.WA_WATCHDOG_MS) || 20000);
  if (typeof _sockWatch.unref === "function") _sockWatch.unref();

  const onConnectionUpdate = (u) => {
    if (u?.connection === "close") cleanup();
    // [v8.97.4] تسجيل سبب الإغلاق: كان يختفي تماماً فنرى «open» فقط في التشخيص
    // ولا نعرف أن الجلسة أُسقطت من جهة الهاتف (401/Conflict/Stream Errored).
    if (u?.connection && u.connection !== "open") {
      try {
        _stats.lastConn = {
          at: Date.now(), connection: u.connection,
          statusCode: u?.lastDisconnect?.error?.output?.statusCode ?? null,
          reason: String(u?.lastDisconnect?.error?.message || "").slice(0, 160) || null,
        };
      } catch { }
    }
  };
  const onMessagesUpsert = ({ messages = [], type } = {}) => {
    if (stopped) return;
    _lastMsgAt = Date.now();
    if (_silentAnnounced) { _silentAnnounced = false; _stats.silentSocket = false; try { delete globalThis.__WA_SILENT_AT__; } catch { } }
    _stats.received++;
    if (type === "notify") { heartbeat(); resetRetries(); }

    // newsletter = append مع jid ينتهي بـ @newsletter
    const isNewsletter = (type === "append") &&
      messages.some(m =>
        (m.key?.remoteJid || "").endsWith("@newsletter")
      );

    // [v8.97.4] 🔇 لماذا لا يُسجَّل شيء في المجموعات؟
    // ————————————————————————————————————————————————
    // عند إعادة ربط واتساب (أو رابط Cloudflare جديد) يرسل واتساب **مزامنة تاريخ**
    // بوسم `append`، وقد تكون الوحيدة لساعات. البوت يتجاهلها (صحيح: ليست جديدة)
    // لكن التشخيص كان يظهر رسائل في الصنبور الخام وصفراً في المعالجة **بلا سبب**،
    // فيظن المستخدم أن «السجل لا يجلب رسائل» بينما كل ما وصل قديم.
    // نُسجّل الأسباب صراحةً بدل الصمت.
    // [v8.97.6] 🎯 الجذر الحقيقي لكل هذه الجولات:
    // —————————————————————————————————————————————————————————
    // واتساب يوسم أحياناً **رسائل جديدة صادرة من الحساب نفسه** بوسم `append`
    // (وليس `notify`) — خصوصاً بعد إعادة ربط أو عند إرسال من الجهاز المرتبط.
    // مثال حقيقي من السيرفر: رسالة `.` عمرها صفر، fromMe=true، النوع=append.
    // النتيجة: البوت **يتجاهلها** بحكم أنها «تاريخ قديم» ⇒ لا أمر يُنفَّذ أبداً،
    // مع أن المستخدم يرسل ويُرسَل له بنجاح (يرسل ولا يستلم).
    //
    // القاعدة الجديدة: أوامر المالك (fromMe) تُقبل بغضّ النظر عن الوسم.
    // آمنة تماماً: `fromMe` تعني أن الرسالة صادرة من حساب البوت نفسه —
    // لا يمكن لأي شخص آخر أن يزوّرها.
    const _ownFromMe = messages.filter((m) => m?.key?.fromMe === true);
    const _hasFreshOwn = _ownFromMe.length > 0;
    if (_hasFreshOwn) {
      _stats.ownFromAppend = (_stats.ownFromAppend || 0) + _ownFromMe.length;
    }
    if (type !== "notify" && !isNewsletter && !_hasFreshOwn) {
      _stats.lastSkip = {
        type,
        count: messages.length,
        at: Date.now(),
        reason: type === "append"
          ? "append = مزامنة تاريخ قديم، لا رسائل جديدة (البوت لا يعالجها)"
          : `وسم "${type}" غير معالج`,
      };
      // عيّنة من أقدم/أحدث طابع زمني لبيان «عمر» ما وصل
      try {
        const tsList = messages.map((m) => Number(m?.messageTimestamp) || 0).filter(Boolean);
        if (tsList.length) {
          _stats.lastSkip.newestSec = Math.max(...tsList);
          _stats.lastSkip.oldestSec = Math.min(...tsList);
          _stats.lastSkip.newestAgeMin = Math.round((Date.now() / 1000 - _stats.lastSkip.newestSec) / 60);
        }
      } catch { }
      return;
    }

    for (const msg of messages) {
      const messageIsNewsletter = type === "append" && (msg.key?.remoteJid || "").endsWith("@newsletter");
      // [v8.97.6] أوامر المالك تمرّ حتى لو وسمها واتساب `append`
      const isOwnCommand = msg?.key?.fromMe === true;
      if (type === "notify" || messageIsNewsletter || isOwnCommand) {
        // نُمرّر النوع "notify" للأوامر الخاصة حتى ينفّذها المسار المباشر
        _routeMessage(sock, userId, msg, isOwnCommand && type !== "notify" ? "notify" : type, messageIsNewsletter, applyForward, mainHandler, socketId);
      }
    }
  };

  // [SOCKET-LIFECYCLE] نحتفظ بمراجع المستمعين لنزيلها حتمياً قبل إغلاق السوكت.
  sock.ev.on("connection.update", onConnectionUpdate);
  sock.ev.on("messages.upsert", onMessagesUpsert);
  const cleanup = () => {
    if (stopped) return false;
    stopped = true;
    clearInterval(_sockWatch);
    try { sock.ev.off?.("connection.update", onConnectionUpdate); } catch { }
    try { sock.ev.off?.("messages.upsert", onMessagesUpsert); } catch { }
    _socketCleanups.delete(sock);
    _clearSocketQueues(uid, socketId);
    return true;
  };
  _socketCleanups.set(sock, cleanup);
  return cleanup;
}

function _clearSocketQueues(userId, socketId) {
  const uid = String(userId);
  const token = String(socketId || "");
  if (!token) return 0;
  let n = 0;
  const clear = (queue, prefix) => {
    if (typeof queue?.clearByLabel !== "function") return 0;
    try { return Number(queue.clearByLabel(prefix)) || 0; } catch { return 0; }
  };
  n += clear(LANE_COMMAND, `cmd:${uid}:${token}:`);
  n += clear(LANE_NOTIFY, `ntf:${uid}:${token}:`);
  n += clear(LANE_NEWSLETTER, `nl:${uid}:${token}:`);
  return n;
}

/** إيقاف مراقب السوكت ومسح مهامه المعلّقة الخاصة به فقط. */
export function teardownSocket(sock, userId) {
  if (!sock) return 0;
  const cleanup = _socketCleanups.get(sock);
  if (cleanup) { cleanup(); return 1; }
  return _clearSocketQueues(userId, _socketIds.get(sock));
}

/**
 * يُلغي كل المهام المعلّقة لمستخدم محدد (استدعِه عند قطع اتصال المستخدم).
 * @param {string} userId
 * @returns {number} عدد المهام الملغاة
 */
export function teardown(userId) {
  let n = 0;
  n += LANE_COMMAND.clearByLabel(`cmd:${userId}:`);
  n += LANE_NOTIFY.clearByLabel(`ntf:${userId}:`);
  n += LANE_NEWSLETTER.clearByLabel(`nl:${userId}:`);
  _userStats.delete(userId);
  // المهام الجارية لا تُلغى عند قطع الاتصال، فلا نصفر عدادها.
  return n;
}

// أخطاء المعالجة كانت تُبتلع بصمت؛ نسجلها بمعدل محدود لتشخيص «البوت لا يرد».
let _handlerErrors = 0, _lastHandlerLog = 0;
function _logHandlerError(userId, stage, err) {
  _handlerErrors++;
  const now = Date.now();
  if (now - _lastHandlerLog < 15000) return;
  _lastHandlerLog = now;
  const detail = String(err?.stack || err?.message || err).split('\n').slice(0, 4).join(' | ');
  process.stderr.write(`[PIPELINE] خطأ في ${stage} للمستخدم ${String(userId).slice(0, 8)}… (المجموع ${_handlerErrors}): ${detail.slice(0, 500)}\n`);
}
export function getProcessingErrors() { return _handlerErrors; }

// ── [CMD-HEALTH v8.66.0] أثر آخر الأوامر ─────────────────────────
// «البوت لا يرد» بلا أثر يعني إحدى ثلاث: لم يُستدعَ mainHandler، أو رفض الأمر
// صامتاً، أو رُمي خطأ مُبتلع. نحتفظ بحلقة صغيرة من آخر الأوامر ونتيجتها.
const _cmdTrace = [];
const CMD_TRACE_MAX = 40;
let _cmdSeq = 0;

function _textOf(msg) {
  try {
    const m = msg?.message || {};
    return String(m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || "").slice(0, 80);
  } catch { return ""; }
}

function _traceCommand(entry) {
  _cmdTrace.push({ seq: ++_cmdSeq, at: Date.now(), ...entry });
  while (_cmdTrace.length > CMD_TRACE_MAX) _cmdTrace.shift();
}

// [CMD-HEALTH v8.66.0] نتيجة تنفيذ الأمر داخل mainHandler: هل بدأ العمل فعلاً؟
// نُسجّل «بداية/نهاية/فشل» بلا نص الرسالة الكامل، ونتيحها للتشخيص.
let _handlerFact = null;
export function noteHandlerStart(uid, stage = "mainHandler") {
  _handlerFact = { uid: String(uid), stage, startedAt: Date.now(), endedAt: 0, ok: null, error: null };
  return _handlerFact;
}
export function noteHandlerEnd(uid, error = null) {
  if (!_handlerFact || _handlerFact.uid !== String(uid)) _handlerFact = { uid: String(uid), stage: "mainHandler", startedAt: Date.now() };
  _handlerFact.endedAt = Date.now();
  _handlerFact.ms = _handlerFact.endedAt - (_handlerFact.startedAt || _handlerFact.endedAt);
  _handlerFact.ok = !error;
  _handlerFact.error = error ? String(error?.message || error).slice(0, 300) : null;
  return _handlerFact;
}
export function getHandlerFact() { return _handlerFact; }
export function _resetHandlerFactForTest() { _handlerFact = null; }

export function getCommandTrace(limit = 15) {
  const n = Math.max(1, Math.min(CMD_TRACE_MAX, Number(limit) || 15));
  return _cmdTrace.slice(-n).reverse();
}
export function _resetCommandTraceForTest() { _cmdTrace.length = 0; _cmdSeq = 0; }

// ── التوجيه الداخلي ──────────────────────────────────────────────

function _routeMessage(sock, userId, msg, type, isNewsletter, applyForward, mainHandler, socketId = _socketId(sock)) {
  const jid = msg.key?.remoteJid || "";
  noteIncoming(userId);
  if (!jid || !isMessageAfterCutoff(userId, msg)) {
    // ═══ [v8.98.9] 🔴 أثر تشخيصي — كان الإسقاط صامتاً تماماً ═══
    // «البوت متصل ولا يقرأ» كان سببه هذا السطر: رسالة تُسقط بلا خطأ ولا سجل.
    // الآن نكتب كل إسقاط على stderr مع السبب (قطع/توقف) والعمر — فيظهر فوراً.
    try {
      const _d = getProcessingDiagnostics(userId);
      const _ts = Number(msg?.messageTimestamp) || 0;
      const _ageSec = _ts ? Math.round(Date.now() / 1000 - _ts) : -1;
      if (!jid) process.stderr.write("[MSG-DROP] لا معرّف محادثة\n");
      else process.stderr.write("[MSG-DROP] paused=" + _d.paused + " cutoff=" + (_d.cutoff ? new Date(_d.cutoff).toISOString() : "0") + " msgTs=" + (_ts ? new Date(_ts * 1000).toISOString() : "0") + " ageSec=" + _ageSec + " drops(paused=" + _d.pausedDrops + ",stale=" + _d.staleDrops + ")\n");
    } catch { }
    return;
  }

  const us = _uStat(userId);

  // أوامر المستخدم — [IMMORTAL-COMMANDS] تنفيذ مباشر خارج أي طابور
  // لا يمكن لأي تراكم رسائل أو مستخدمين آخرين أن يمنع أمرك من التنفيذ
  if (type === "notify" && msg.key?.fromMe) {
    _stats.commands++; us.commands++;
    // [CMD-HEALTH v8.66.0] نسجّل ما وصل وننتظر نتيجة mainHandler (بلا حجب التوجيه)
    const t0 = Date.now();
    const entry = { jid, id: String(msg.key?.id || ""), text: _textOf(msg) };
    const traced = Promise.resolve(_execCommandDirect(sock, userId, msg, applyForward, mainHandler, socketId));
    traced.then(
      () => _traceCommand({ ...entry, ok: true, ms: Date.now() - t0 }),
      (err) => _traceCommand({ ...entry, ok: false, ms: Date.now() - t0, error: String(err?.message || err).slice(0, 200) })
    ).catch(() => {});
    return;
  }

  // رسائل newsletter
  if (isNewsletter) {
    const { pending } = LANE_NEWSLETTER.getStats();
    if (pending >= CAP_NEWSLETTER) {
      _stats.dropped++; us.dropped++;
      if ((++_dropCounter % DROP_LOG_SAMPLE) === 0) {
        process.stderr.write(`[PIPELINE] تجاوز newsletter cap (${pending}/${CAP_NEWSLETTER}) — تم تجاهل ${_stats.dropped} رسالة\n`);
      }
      return;
    }
    _stats.newsletter++; us.newsletter++;
    LANE_NEWSLETTER.push(
      `nl:${userId}:${socketId}:${jid}`,
      () => _processMsg(sock, userId, msg, applyForward, mainHandler),
      1
    ).catch(() => {});
    return;
  }

  // رسائل notify عادية
  const { pending: ntPending } = LANE_NOTIFY.getStats();
  if (ntPending >= CAP_NOTIFY) {
    _stats.dropped++; us.dropped++;
    return;
  }
  _stats.notify++; us.notify++;
  LANE_NOTIFY.push(
    `ntf:${userId}:${socketId}:${jid}`,
    () => _processMsg(sock, userId, msg, applyForward, mainHandler),
    5
  ).catch(() => {});
}

// ── معالجة رسالة واحدة ───────────────────────────────────────────

async function _processMsg(sock, userId, msg, applyForward, mainHandler) {
  if (!isMessageAfterCutoff(userId, msg)) {
    try { const _d = getProcessingDiagnostics(userId); process.stderr.write("[MSG-DROP] (process) paused=" + _d.paused + " cutoff=" + (_d.cutoff || 0) + "\n"); } catch { }
    return;
  }
  const generation = getMessageCutoff(userId);
  const guardedSock = guardMessageSocket(sock, userId, msg, generation);
  try { await applyForward(guardedSock, msg); }
  catch (err) { _logHandlerError(userId, 'applyForward', err); }
  if (generation !== getMessageCutoff(userId) || !isMessageAfterCutoff(userId, msg)) return;
  try {
    noteHandlerStart(userId);
    await mainHandler(msg, userId, guardedSock);
    noteHandlerEnd(userId);
  }
  catch (err) { noteHandlerEnd(userId, err); _logHandlerError(userId, 'mainHandler', err); }
}

// ── إحصائيات ─────────────────────────────────────────────────────

/** إحصائيات عامة للـ pipeline */
export function getPipelineStats() {
  return {
    ..._stats,
    handlerErrors: _handlerErrors,
    watchdogRecoveries: _wdRecoveries,
    commandsInflight: [..._cmdInflight.values()].reduce((a, b) => a + b, 0),
    lanes: {
      command:    LANE_COMMAND.getStats(),
      notify:     LANE_NOTIFY.getStats(),
      newsletter: LANE_NEWSLETTER.getStats(),
    },
  };
}

/**
 * إحصائيات مستخدم محدد.
 * @param {string} userId
 */
export function getUserStats(userId) {
  return _userStats.get(String(userId)) ?? { commands: 0, notify: 0, newsletter: 0, dropped: 0 };
}

/** تنظيف حالة التشخيص الخاملة دون لمس الطوابير أو المهام الجارية. */
export function prunePipelineState(now = Date.now()) {
  return _pruneUserStats(now);
}

/** للاختبار: إعادة تعيين */
export function _resetStatsForTest() {
  Object.keys(_stats).forEach(k => { _stats[k] = 0; });
  _userStats.clear();
  LANE_COMMAND.clear();
  LANE_NOTIFY.clear();
  LANE_NEWSLETTER.clear();
}
