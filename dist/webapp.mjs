import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as groupGuard from "../services/group-guard.mjs";
import * as aiCard from "../services/ai-card.mjs";
import { createZip, readZip } from "../services/zip-lite.mjs";
// ═══════════════════════════════════════════════════════════════════
// webapp.mjs — واجهة ويب داخلية لإدارة التحويلات
// تعمل داخل نفس خادم البوت — لا تحتاج أي شيء خارجي
// كل مستخدم يرى بياناته فقط عبر token خاص به
// ═══════════════════════════════════════════════════════════════════
import { userForToken, resolveUid, webappOpenWithoutToken, ownerUid, webappBaseUrl } from "./webapp-auth.mjs";
import * as MemberCard from "./lib/member-card.mjs";
import * as AutoJoinRT from "../services/wa-auto-join-runtime.mjs";   // [AUTO-JOIN v8.56.0] محرّك الانضمام + سوكت حيّ
import { createLiveHub, makeSameBucket } from "./lib/chat-live.mjs";
import * as Receipts from "./lib/receipts.mjs";
import * as Contacts from "./lib/contacts.mjs";      // [CHATS v8.58.0] دفتر جهات المحادثات الفردية
import * as ChatOptions from "./lib/chat-options.mjs";       // [CHAT-OPTIONS v8.60.0] ترجمة واردة/صادرة + سبام
import * as Typing from "./lib/typing.mjs";                   // [TYPING v8.63.0] مؤشر الكتابة في الاتجاهين
import * as Translate from "./lib/translate.mjs";             // [TRANSLATE v8.60.0] مزوّد الترجمة
import * as GroupProfile from "./lib/group-profile.mjs";   // [GROUP-PROFILE v8.59.0] بروفايل المجموعة + خياراتها
import * as DmSend from "./lib/dm-send.mjs";        // [CHATS v8.58.0] إرسال مباشر لشخص   // [RECEIPTS v8.57.0] علامات صح حقيقية من واتساب   // [LIVE-HUB v8.55.0] بثّ لا يضيع رسالة
import * as TgSend from "./lib/tg-send.mjs";
import {
  webGetOverview,
  webToggleGroupPin,
  webPreviewChannel,
  webAddChannel,
  webDeleteChannel,
  webSearchChannels,
  webPreviewChannelFromSearch,
  webChannelImage,
  webEnsureChannelImages,
  webAddGroupByInvite,   // [v8.98.7] 👥 إضافة مجموعة برابط
  webAddGroupsBulk,      // [v8.98.7] 📥 عدة مجموعات دفعة واحدة
  webAddChannelsBulk,    // [v8.98.7] 📥 عدة قنوات من روابط متعددة
  webExportForwardConfig,
  webImportForwardConfig,
  webRefreshGroups,
  webResolveGroupSocket,
  webSendGroupMessage,
  webForwardStats,
  webCreateRule,
  webUpdateRule,
  webDeleteRule,
  webChatPicture,
} from "./forward.mjs";
import {
  applyWebGroupAction,
  getWebGroupDetails,
  getWebGroupInvite,
  setWebGroupSetting,
  saveWebGroupLinkWarningMessage,
  saveWebGroupWordFilterSettings,
  saveWebGroupMessageSettings,
  saveWebGroupLockSchedule,
  saveWebGroupReminder,
  setWebGroupReminderEnabled,
  deleteWebGroupReminder,
  saveWebGroupAutoPost,
  setWebGroupAutoPostEnabled,
  deleteWebGroupAutoPost,
  previewWebGroupAutoPost,
  publishWebGroupAutoPostNow,
  webGuardTestWelcome,
  webGuardDirectory,
  webGuardMemberAction,
  webGuardReAdd,
  webGuardKick,
  webGuardKickOffenders,
} from "./handlers/groups-handler.mjs";
import {ludoEngine,loadLudoHtml} from "../services/ludo-game.mjs";
import { getSharedState, joinShared, moveShared } from "../services/xo-shared.mjs";
import { getMultiState, moveMulti, acceptMulti } from "../services/xo-multiplayer.mjs";
import { registerGroupWorldWebApp } from "./group-world-web.mjs";
// [GROUP-CHAT v8.39.0] فتح المحادثة: سجل الرسائل + الردّ عليها
import * as chatLog from "./lib/chat-log.mjs";
import * as reactCopyMod from "./react-copy.mjs";
import * as reactCopyStore from "./lib/react-copy-store.mjs";
import * as voRam from "./lib/vo-ram.mjs";
// [v8.46.0] نستخدم نفس نسخة سجل المحادثة التي يستخدمها البوت (لو مشاركة عبر globalThis)
const CL = () => globalThis.__CHATLOG__ || chatLog;

// ─── مصادقة ────────────────────────────────────────────────────────
function authUid(req) {
  // [WEBAPP-OPEN v8.27.0] التوكن إن وُجد، وإلا حساب المالك ⇒ الويب آب يفتح بلا أي شرط.
  const uid = resolveUid(req);
  return uid || null;
}

function guard(handler) {
  return async (req, res) => {
    const uid = authUid(req);
    if (!uid) return res.status(401).json({ error: "غير مصرح — افتح الرابط من البوت" });
    try {
      const out = await handler(uid, req, res);
      if (out !== undefined) res.json(out);
    } catch (e) {
      const status = Number(e?.status || e?.httpStatus);
      res.status(Number.isInteger(status) && status >= 400 && status <= 599 ? status : 400).json({
        error: e?.message || "خطأ غير متوقع",
        code: e?.code || null,
      });
    }
  };
}

// ─── التسجيل في تطبيق Express ──────────────────────────────────────
export function registerWebApp(app, { replyService, aiService, myMsgsService, siteGenService, messagesService, memberService, statusService, devDiag, sessionBridge, health } = {}) {
  // JSON body parsing خاص بمسارات الويب آب فقط (لا يؤثر على بقية البوت)
  const parseJson = (req, res, next) => {
    if (req.headers["content-type"]?.includes("application/json") && !req.body) {
      let raw = "";
      req.on("data", (c) => { raw += c; if (raw.length > 26e6) req.destroy(); });
      req.on("end", () => {
        try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
        next();
      });
    } else next();
  };

  // ─── صفحة تشخيص الرد (للمطور) ───────────────────────────────────
  if (devDiag) {
    app.get("/dev-diag", (req, res) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.end(readFileSync(fileURLToPath(new URL("../public/dev-diag.html", import.meta.url))));
    });
    app.get("/api/dev-diag/overview", guard(async (uid) => devDiag.overview(uid)));
    app.post("/api/dev-diag/action", parseJson, guard(async (uid, req) => devDiag.action(uid, req.body?.name, req.body?.payload || {})));
  }

  app.get("/webapp", (req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const navigation = '<a class="btn btn-s btn-sm" style="margin-top:10px;text-decoration:none" href="/group-world" onclick="location.href=\'/group-world\'+location.search;return false">🌍 عالم المجموعات</a>\n  <a class="btn btn-s btn-sm" style="margin-top:10px;text-decoration:none" href="/dev-diag" onclick="location.href=\'/dev-diag\'+location.search;return false">🩺 تشخيص الرد</a>';
    res.end(HTML_PAGE.replace('<div class="hdr">', `<div class="hdr">\n  ${navigation}`));
  });

  app.get("/steam-games/:name", async (req,res) => {res.setHeader("Cache-Control","no-store");res.setHeader("Referrer-Policy","no-referrer");try{const {loadSteamGame}=await import("../services/steam-games.mjs");res.type("html").send(await loadSteamGame(req.params.name));}catch{res.status(404).send("اللعبة غير موجودة");}});
  app.get("/ludo", async (_req, res) => { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer"); try {res.end(await loadLudoHtml());} catch {res.status(500).end("تعذر تحميل اللعبة");} });
  // The embedded game may be hosted by WhatsApp at an opaque origin. Game/seat
  // capability tokens, not browser cookies, authorize these isolated endpoints.
  const ludoCors = (req,res,next) => {res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Allow-Methods","GET, POST, OPTIONS");res.setHeader("Access-Control-Allow-Headers","Content-Type, X-Ludo-Game, X-Ludo-Seat");res.setHeader("Cache-Control","no-store");if(req.method === "OPTIONS")return res.status(204).end();next();};
  if (typeof app.options === "function") app.options("/api/ludo/:action",ludoCors);
  const ludoGuard = fn => async(req,res) => {res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Cache-Control","no-store");try{res.json(await fn(req.headers["x-ludo-game"],req.headers["x-ludo-seat"],req));}catch(e){res.status(400).json({error:e?.message||"تعذر تنفيذ الحركة"});}};
  app.get("/api/ludo/state",ludoGuard(async(id,seat)=>ludoEngine.state(id,seat)));
  app.post("/api/ludo/join",parseJson,ludoGuard(async(id,seat,req)=>ludoEngine.join(id,seat,req.body?.name)));
  app.post("/api/ludo/start",parseJson,ludoGuard(async(id,seat)=>ludoEngine.start(id,seat)));
  app.post("/api/ludo/roll",parseJson,ludoGuard(async(id,seat)=>ludoEngine.roll(id,seat)));
  app.post("/api/ludo/move",parseJson,ludoGuard(async(id,seat,req)=>ludoEngine.move(id,seat,req.body?.piece)));
  app.post("/api/ludo/chat",parseJson,ludoGuard(async(id,seat,req)=>ludoEngine.chat(id,seat,req.body)));

  app.get("/xo-shared", (_req, res) => { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer"); res.end(readFileSync(fileURLToPath(new URL("../public/xo-shared.html", import.meta.url)))); });
  const sharedGuard = fn => async(req,res) => { res.setHeader("Cache-Control","no-store"); try {res.json(await fn(req.headers["x-xo-game"],req.headers["x-xo-seat"],req));}catch(e){res.status(400).json({error:e?.message||"تعذر تنفيذ الحركة"});} };
  app.get("/api/xo-shared/state",sharedGuard(async(id,seat)=>getSharedState(id,seat)));
  app.post("/api/xo-shared/join",parseJson,sharedGuard(async(id,seat)=>joinShared(id,seat)));
  app.post("/api/xo-shared/move",parseJson,sharedGuard(async(id,seat,req)=>moveShared(id,seat,req.body?.position)));

  app.get("/xo-multi", (_req, res) => { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer"); res.end(readFileSync(fileURLToPath(new URL("../public/xo-multi.html", import.meta.url)))); });
  const xoGuard = fn => async (req,res) => { res.setHeader("Cache-Control","no-store"); try { res.json(await fn(req.headers["x-xo-token"],req)); } catch (e) {res.status(400).json({error:e?.message||"تعذر تنفيذ الحركة"});} };
  app.get("/api/xo-multi/state", xoGuard(async t => getMultiState(t)));
  app.post("/api/xo-multi/join", parseJson, xoGuard(async t => acceptMulti(t)));
  app.post("/api/xo-multi/move", parseJson, xoGuard(async (t,req) => moveMulti(t,req.body?.position)));

  app.get("/xo-ultra", (_req, res) => { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.end(readFileSync(fileURLToPath(new URL("../public/xo-ultra.html", import.meta.url)))); });

  const siteWeb = () => {if(!siteGenService)throw Error('الأداة غير جاهزة');return siteGenService;};
  app.get('/sitegen-web.js',(_req,res)=>{ servePublicJs(res, 'sitegen-web.js'); });
  app.get('/api/sitegen/overview',guard(async uid=>siteWeb().overview(uid)));
  app.post('/api/sitegen/start',parseJson,guard(async(uid,req)=>siteWeb().start(uid,req.body||{})));
  app.post('/api/sitegen/stop',parseJson,guard(async(uid,req)=>siteWeb().stop(uid,req.body?.code)));

  // [WEBAPP-ASSETS v8.95.3] 🐞 قراءة ملف واجهة بلا حماية تُغلق الطلب بلا استجابة
  // إذا فُقد الملف (وهو ما حدث فعلاً مع status-web.js) ⇒ الصفحة تعلق للأبد.
  // هذا الغلاف يُسجّل الخطأ ويُرجع 404 واضحاً بدل استثناء مفتوح.
  const servePublicJs = (res, name) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    try {
      const full = fileURLToPath(new URL('../public/' + name, import.meta.url));
      const body = readFileSync(full);
      if (!body || !body.length) throw Error('ملف فارغ');
      res.end(body);
    } catch (e) {
      try { console.error('[WEBAPP-ASSETS] تعذّر تقديم ' + name + ':', e?.message || e); } catch { }
      res.status(404);
      res.end('/* interface asset missing: ' + name + ' */');
    }
  };
  const statusWeb=()=>{if(!statusService)throw Error('قسم الحالات غير جاهز');return statusService;};
  // [STATUS-UI v8.95.3] 🐞 كان الملف نفسه مفقوداً من المستودع ⇒ readFileSync يرمي
  // داخل المعالج ⇒ 404/بلا استجابة ⇒ window.StatusUI غير معرّف ⇒ «جارٍ تحميل الحالات…» للأبد.
  app.get('/status-web.js',(_req,res)=>{ servePublicJs(res, 'status-web.js'); });
  app.get('/api/status/overview',guard(async uid=>statusWeb().overview(uid)));
  // [STATUS-PRIVACY v8.95.4] 🌍 واتساب لا يسمح باختيار أفراد لكل حالة — المتغيّر هو
  // خصوصية الحالة في الحساب. نقرأها ونغيّرها من هنا بدل واجهة «جمهور» وهمية.
  app.get('/api/status/privacy',guard(async uid=>statusWeb().privacy(uid)));
  app.post('/api/status/privacy',parseJson,guard(async(uid,req)=>{
    const svc = statusWeb();
    if (typeof svc.setPrivacy !== 'function') throw Error('قسم الحالات لا يدعم تغيير الخصوصية في هذه النسخة');
    return svc.setPrivacy(uid, { mode: req.body?.mode, excludeJids: req.body?.excludeJids });
  }));
  app.post('/api/status/audience',parseJson,guard(async(uid,req)=>statusWeb().saveAudience(uid,req.body?.jids)));
  app.post('/api/status/publish',parseJson,guard(async(uid,req)=>statusWeb().publishWeb(uid,req.body)));

  const membersWeb=()=>{if(!memberService)throw Error('مركز الأعضاء غير جاهز');return memberService;};
  app.get('/member-manager.js',(_req,res)=>{ servePublicJs(res, 'member-manager.js'); });
  app.get('/api/member-manager/overview',guard(async uid=>membersWeb().overview(uid)));
  app.get('/api/member-manager/groups',guard(async uid=>({groups:await membersWeb().groups(uid)})));
  app.get('/api/member-manager/members',guard(async(uid,req)=>membersWeb().members(uid,req.query?.id,req.query?.q)));
  app.get('/api/member-manager/job',guard(async(uid,req)=>membersWeb().jobDetail(uid,req.query?.id)));
  app.post('/api/member-manager/extract',parseJson,guard(async(uid,req)=>membersWeb().extract(uid,req.body)));
  app.post('/api/member-manager/delete-list',parseJson,guard(async(uid,req)=>membersWeb().removeList(uid,req.body?.id)));
  app.post('/api/member-manager/start',parseJson,guard(async(uid,req)=>membersWeb().createJob(uid,req.body)));
  app.post('/api/member-manager/control',parseJson,guard(async(uid,req)=>membersWeb().control(uid,req.body?.id,req.body?.action)));
  // ═══ [GROUP-GUARD] حماية المجموعات: تحذيرات تصاعدية، كروت، أوامر النقطة ═══
  const guardGroupId = (req) => {
    const id = String(req.body?.groupId || req.query?.groupId || "").trim();
    if (!id.endsWith("@g.us")) throw new Error("اختر مجموعة أولاً");
    return id;
  };
  const publicGuardConfig = (config) => {
    const cards = {};
    for (const [kind, file] of Object.entries(config.cards || {})) {
      try { cards[kind] = Boolean(file) && existsSync(file); } catch { cards[kind] = false; }
    }
    const { cards: _drop, ...rest } = config;
    return { ...rest, cards, cardVersion: Date.now() };
  };
  app.get('/groups-guard-web.js',(_req,res)=>{ servePublicJs(res, 'groups-guard-web.js'); });
  // ═══ [PRESENCE v8.66.0] «متصل دائماً» — إعداد الحساب (ليس المجموعة) ═══
  const presenceSock = (uid) => {
    try {
      const bot = globalThis.bot || null;
      const live = globalThis.__WA_LIVE_SOCK__;
      if (typeof live === "function") {
        const found = live(String(uid), null);
        if (found?.sendPresenceUpdate) return found;
      }
      const st = bot?.sessions?.get?.(String(uid)) || null;
      if (st?.sock?.sendPresenceUpdate) return st.sock;
    } catch { }
    return null;
  };
  app.get('/api/fw/presence', guard(async (uid) => {
    const presenceModule = await import("./lib/always-online.mjs");
    const phoneNumber = String(globalThis.__WA_ACTIVE_NUMBER__?.(String(uid)) || "");
    return { presence: groupGuard.getPresenceConfig(uid), runtime: presenceModule.alwaysOnlineStatus({ uid: String(uid), phoneNumber }), connected: Boolean(presenceSock(uid)) };
  }));
  app.post('/api/fw/presence', parseJson, guard(async (uid, req) => {
    const presenceModule = await import("./lib/always-online.mjs");
    const body = req.body || {};
    const next = groupGuard.setPresenceConfig(uid, {
      alwaysOnline: "alwaysOnline" in body ? Boolean(body.alwaysOnline) : undefined,
      refreshSec: "refreshSec" in body ? body.refreshSec : undefined,
    });
    const phoneNumber = String(globalThis.__WA_ACTIVE_NUMBER__?.(String(uid)) || "");
    presenceModule.applyAlwaysOnline({ uid: String(uid), phoneNumber, sock: presenceSock(String(uid)), enabled: next.alwaysOnline, refreshSec: next.refreshSec });
    return { presence: next, runtime: presenceModule.alwaysOnlineStatus({ uid: String(uid), phoneNumber }), connected: Boolean(presenceSock(uid)) };
  }));
  app.get('/api/fw/groups/guard', guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    return { groupId, config: publicGuardConfig(groupGuard.getGroupConfig(uid, groupId)), warnings: groupGuard.listWarnings(uid, groupId), kicked: groupGuard.listKicked(uid, groupId), stats: groupGuard.getGuardStats(uid, groupId), audit: groupGuard.listAudit(uid, groupId, 40), commands: groupGuard.commandsCatalog() };
  }));
  app.get('/api/fw/groups/guard/card', guard(async (uid, req, res) => {
    const groupId = guardGroupId(req);
    const kind = String(req.query?.kind || "warn1");
    const file = groupGuard.getGroupConfig(uid, groupId).cards?.[kind];
    if (!file || !existsSync(file)) throw new Error("لا يوجد كرت بهذا النوع");
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(file));
  }));
  app.post('/api/fw/groups/guard', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const patch = req.body?.patch || {};
    const allowed = {};
    for (const key of ["enabled", "linkGuard", "wordGuard", "stickerGuard", "imageGuard", "cardImages", "cardsOff", "deleteMax", "audioGuard", "buttonGuard", "reactionGuard", "reactionEmojis", "reactionKickSec", "kickOnLimit", "maxWarnings", "stickerWarnEvery", "kickDelaySec", "words", "welcome", "goodbye", "floodGuard", "floodCount", "floodWindowSec", "repeatGuard", "autoReKick", "whitelist", "quiet", "blockedDomains", "allowedDomains", "dailyReport", "dailyReportHour"]) {
      if (key in patch) allowed[key] = patch[key];
    }
    return { groupId, config: publicGuardConfig(groupGuard.updateGroupConfig(uid, groupId, allowed)) };
  }));
  // ═══ [DEPUTY v8.32.0] نواب المشرفين: صلاحيات لكل عضو + حدّ طرد محفوظ ═══
  app.get('/api/fw/groups/deputies', guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const deputy = await import("./lib/deputy-admins.mjs");
    return { groupId, ...deputy.overview(uid, groupId) };
  }));
  app.post('/api/fw/groups/deputies', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const deputy = await import("./lib/deputy-admins.mjs");
    const action = String(req.body?.action || "").trim();
    const jid = String(req.body?.jid || "").trim();
    const target = jid && !jid.includes("@")
      ? (String(req.body?.lid || "").trim() || `${String(jid).replace(/\D/g, "")}@s.whatsapp.net`)
      : jid;
    if (action === "add") {
      if (!target.includes("@")) throw new Error("اختر عضواً أو أدخل رقمه بالدولة");
      const before = deputy.isDeputy(uid, groupId, target);
      deputy.addDeputy(uid, groupId, target, { name: String(req.body?.name || "").slice(0, 80), addedBy: String(uid) });
      if (!before) deputy.setDeputyPerms(uid, groupId, target, req.body?.perms || {});
      return { groupId, ok: true, ...deputy.overview(uid, groupId) };
    }
    if (action === "remove") {
      if (!deputy.removeDeputy(uid, groupId, target)) throw new Error("هذا العضو ليس نائب مشرف");
      return { groupId, ok: true, ...deputy.overview(uid, groupId) };
    }
    if (action === "perms") {
      deputy.setDeputyPerms(uid, groupId, target, req.body?.perms || {});
      return { groupId, ok: true, ...deputy.overview(uid, groupId) };
    }
    if (action === "reset-quota") {
      deputy.resetKickUsage(uid, groupId, target);
      return { groupId, ok: true, ...deputy.overview(uid, groupId) };
    }
    if (action === "settings") {
      deputy.setGroupSettings(uid, groupId, req.body?.settings || {});
      return { groupId, ok: true, ...deputy.overview(uid, groupId) };
    }
    throw new Error("إجراء غير معروف");
  }));
  app.post('/api/fw/groups/guard/card', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    return { ok: true, config: publicGuardConfig(groupGuard.saveCardImage(uid, groupId, String(req.body?.kind || ""), req.body?.dataUrl)) };
  }));
  // ═══ [AI-CARD] كرت ردود الذكاء الاصطناعي ═══
  // ═══ [COMMANDS-WINDOW v8.29.0] نافذة أوامر مستقلة (بحث/أقسام/نسخ) ═══
  app.get('/commands-web.js',(_req,res)=>{ servePublicJs(res, 'commands-web.js'); });
  app.get('/api/fw/commands', guard(async (uid) => {
    const hc = await import("./help-center.mjs");
    const isDev = String(uid) === String(process.env.DEVELOPER_ID || process.env.OWNER_ID || "");
    const data = await hc.catalogForWeb(isDev);
    return { ...data, isDev };
  }));
  app.get('/ai-card-web.js',(_req,res)=>{ servePublicJs(res, 'ai-card-web.js'); });
  app.get('/api/ai/card', guard(async () => {
    const config = aiCard.getAiCardConfig();
    return { enabled: config.enabled, custom: config.custom, exists: config.exists, version: config.version };
  }));
  app.get('/api/ai/card/image', guard(async (_uid, _req, res) => {
    const file = aiCard.aiCardFile();
    if (!file || !existsSync(file)) throw new Error("لا يوجد كرت");
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(file));
  }));
  app.post('/api/ai/card', parseJson, guard(async (_uid, req) => {
    let config;
    if (req.body?.reset) config = aiCard.resetAiCardImage();
    else if (req.body?.dataUrl) config = aiCard.saveAiCardImage(req.body.dataUrl);
    else if (typeof req.body?.enabled === "boolean") config = aiCard.setAiCardEnabled(req.body.enabled);
    else throw new Error("طلب غير صالح");
    return { enabled: config.enabled, custom: config.custom, exists: config.exists, version: config.version };
  }));

  app.post('/api/fw/groups/guard/readd', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    return webGuardReAdd(uid, groupId, String(req.body?.jid || ""), req.body?.phoneNumber || null);
  }));
  app.post('/api/fw/groups/guard/kick', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    return webGuardKick(uid, groupId, String(req.body?.jid || ""), req.body?.phoneNumber || null, String(req.body?.reason || ""));
  }));
  app.post('/api/fw/groups/guard/kick-offenders', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    return webGuardKickOffenders(uid, groupId, req.body?.phoneNumber || null);
  }));
  app.post('/api/fw/groups/guard/whitelist', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const cfg = groupGuard.getGroupConfig(uid, groupId);
    const jid = String(req.body?.jid || "").trim();
    const action = String(req.body?.action || "add").toLowerCase();
    if (!/(@s\.whatsapp\.net|@lid)$/.test(jid)) throw new Error("معرّف العضو غير صالح");
    const list = Array.isArray(cfg.whitelist) ? cfg.whitelist : [];
    const next = action === "remove" ? list.filter((item) => item !== jid) : [...list, jid];
    return { groupId, config: publicGuardConfig(groupGuard.updateGroupConfig(uid, groupId, { whitelist: next })) };
  }));
  app.post('/api/fw/groups/guard/kicked/remove', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const left = groupGuard.removeKicked(uid, groupId, String(req.body?.jid || ""));
    return { ok: true, kicked: left };
  }));
  app.post('/api/fw/groups/guard/test-welcome', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    return webGuardTestWelcome(uid, groupId, req.body?.phoneNumber || null, Array.isArray(req.body?.jids) ? req.body.jids : []);
  }));
  // [MEMBERS-VIEW] أعضاء المجموعة: الاسم + الرقم الكامل + عدد الرسائل (قائمة مطويّة في الواجهة)
  app.get('/api/fw/groups/guard/members', guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    return webGuardDirectory(uid, groupId, req.query?.phoneNumber || null, {
      search: req.query?.q || '',
      limit: req.query?.limit || 400,
    });
  }));
  // [MEMBERS-ACTIONS] ترقية/تنزيل مشرف، إزالة عضو، إضافة عضو — من داخل قائمة الأعضاء
  app.post('/api/fw/groups/guard/members/action', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    return webGuardMemberAction(uid, groupId, req.body?.phoneNumber || null, req.body || {});
  }));
  // ═══ [GENERAL] إعدادات عامة تسري على كل البوت + صحة النظام + بحث شامل ═══
  app.get('/api/fw/general', guard(async (uid) => {
    const { getGeneralSettings, describeGeneralSettings, globalReplyCount, GENERAL_PRESET_MINUTES } = await import('../services/general-settings.mjs');
    const settings = getGeneralSettings(uid);
    let healthData = null;
    try { healthData = typeof health === 'function' ? health(uid) : null; } catch (e) { healthData = { error: String(e?.message || e) }; }
    return {
      settings,
      pause: describeGeneralSettings(uid),
      usedToday: globalReplyCount(uid),
      presetMinutes: [...GENERAL_PRESET_MINUTES],
      health: healthData,
      replyStats: (() => { try { const list = reply().list(uid).replies || []; return { total: list.length, active: list.filter(r => r.isActive).length }; } catch { return { total: 0, active: 0 }; } })(),
    };
  }));
  app.post('/api/fw/general', parseJson, guard(async (uid, req) => {
    const { saveGeneralSettings, describeGeneralSettings } = await import('../services/general-settings.mjs');
    const settings = saveGeneralSettings(uid, req.body || {});
    return { ok: true, settings, pause: describeGeneralSettings(uid) };
  }));
  app.post('/api/fw/general/pause', parseJson, guard(async (uid, req) => {
    const { pauseAutoReplies, resumeAutoReplies, describeGeneralSettings } = await import('../services/general-settings.mjs');
    const minutes = Number(req.body?.minutes ?? 0);
    if (minutes > 0) pauseAutoReplies(uid, minutes, req.body?.reason || 'إيقاف مؤقت من اللوحة');
    else resumeAutoReplies(uid);
    return { ok: true, pause: describeGeneralSettings(uid) };
  }));
  // بحث شامل: ردود + حماية مجموعات + قوالب جاهزة + إعدادات عامة
  app.get('/api/fw/search', guard(async (uid, req) => {
    const { searchAll, describeSearchIndex } = await import('../services/general-search.mjs');
    const { listPresets } = await import('../services/wordlist-presets.mjs');
    const { getGeneralSettings } = await import('../services/general-settings.mjs');
    let replies = [];
    try { replies = reply().list(uid).replies || []; } catch { replies = []; }
    let guardData = {};
    try { guardData = groupGuard.exportGuardSettings(uid) || {}; } catch { guardData = {}; }
    const presets = listPresets();
    const general = getGeneralSettings(uid);
    const extra = [
      { kind: 'general', title: 'التذييل الافتراضي', subtitle: general.defaultFooter || '(فارغ)', tags: 'اعدادات عامة footer تذييل' },
      { kind: 'general', title: 'الحد اليومي العام', subtitle: String(general.dailyGlobalLimit || 'بلا حد'), tags: 'اعدادات عامة حد يومي limit' },
      { kind: 'general', title: 'صورة الافتراضية للردود', subtitle: general.defaultImageRef ? 'محددة' : '(بلا صورة)', tags: 'اعدادات عامة صورة image' },
    ];
    const result = searchAll(req.query?.q || '', { replies, guard: guardData, presets, extra });
    return { ...result, index: describeSearchIndex({ replies, guard: guardData, presets }) };
  }));
  // [WORDS-PRESET] قوائم كلمات ممنوعة جاهزة (شديدة جداً) تُحمَّل بضغطة
  app.get('/api/fw/groups/guard/words/presets', guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const { listPresets, describeGuardWords } = await import('../services/wordlist-presets.mjs');
    const config = groupGuard.getGroupConfig(uid, groupId);
    return { groupId, presets: listPresets(), active: config.wordPresets || [], stats: describeGuardWords(config), wordGuard: Boolean(config.wordGuard) };
  }));
  app.post('/api/fw/groups/guard/words/preset', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const { listPresets, describeGuardWords, normalizePresetKeys } = await import('../services/wordlist-presets.mjs');
    const presetId = String(req.body?.presetId || '').trim();
    if (!listPresets().some((preset) => preset.id === presetId)) throw new Error('قائمة الكلمات غير معروفة');
    const enable = req.body?.enable !== false;
    const config = groupGuard.getGroupConfig(uid, groupId);
    const current = normalizePresetKeys(config.wordPresets);
    const next = enable ? [...new Set([...current, presetId])] : current.filter((id) => id !== presetId);
    const patch = { wordPresets: next };
    // تشغيل فلتر الكلمات تلقائياً عند تحميل القائمة حتى تعمل فعلاً
    if (enable && !config.wordGuard) patch.wordGuard = true;
    groupGuard.updateGroupConfig(uid, groupId, patch);
    const updated = groupGuard.getGroupConfig(uid, groupId);
    return { ok: true, active: updated.wordPresets || [], wordGuard: Boolean(updated.wordGuard), stats: describeGuardWords(updated) };
  }));
  app.post('/api/fw/groups/guard/undo', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const result = groupGuard.undoWarning(uid, groupId, String(req.body?.jid || ""));
    return { ok: Boolean(result?.ok), count: Number(result?.count) || 0, warnings: groupGuard.listWarnings(uid, groupId) };
  }));
  app.post('/api/fw/groups/guard/reset', parseJson, guard(async (uid, req) => {
    const groupId = guardGroupId(req);
    const cleared = groupGuard.resetWarnings(uid, groupId, req.body?.memberJid || null);
    return { ok: true, cleared, warnings: groupGuard.listWarnings(uid, groupId) };
  }));

  // ═══ [SESSION-PORT] تصدير واستيراد جلسة واتساب كملف مضغوط ═══
  // [SESSION-PORT] مسار جلسات واتساب: كان يعتمد على process.cwd() فقط، ولو كان مجلد
  // التشغيل مختلفاً عن مجلد البوت تظهر «لا توجد جلسة» رغم وجودها. نجرّب عدة مسارات.
  const sessionRoot = () => {
    const explicit = process.env.WA_SESSIONS_ROOT || process.env.BOT_WA_SESSIONS_DIR;
    if (explicit) return explicit;
    const candidates = [
      join(process.cwd(), "wa-sessions"),
      process.env.BOT_BASE_DIR ? join(process.env.BOT_BASE_DIR, "wa-sessions") : "",
      "/home/container/alsmanu6/wa-sessions",
    ].filter(Boolean);
    for (const dir of candidates) { try { if (existsSync(dir)) return dir; } catch { } }
    return candidates[0] || "wa-sessions";
  };
  const sessionDirsFor = (uid) => {
    try {
      return readdirSync(sessionRoot()).filter((name) => {
        try { return statSync(join(sessionRoot(), name)).isDirectory() && (name === String(uid) || name.startsWith(`${uid}_`)); } catch { return false; }
      });
    } catch { return []; }
  };
  app.get('/api/session/list', guard(async (uid) => ({
    sessions: sessionDirsFor(uid).map((key) => ({ key, phone: key.includes("_") ? key.split("_").pop() : key })),
  })));
  app.get('/api/session/export', guard(async (uid, req, res) => {
    const dirs = sessionDirsFor(uid);
    if (!dirs.length) throw new Error("لا توجد جلسة محفوظة لهذا الحساب بعد");
    const wanted = String(req.query?.key || "");
    const key = dirs.includes(wanted) ? wanted : dirs[0];
    const base = join(sessionRoot(), key);
    const files = [];
    const walk = (dir, prefix) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(full, rel);
        else {
          try {
            if (statSync(full).size > 20 * 1024 * 1024) continue;
            files.push({ name: rel, data: readFileSync(full) });
          } catch { }
        }
      }
    };
    walk(base, "");
    if (!files.some((file) => file.name === "creds.json" || file.name.endsWith("/creds.json"))) {
      throw new Error("الجلسة غير مكتملة (creds.json مفقود) — أعد ربط الرقم أولاً");
    }
    const zip = createZip(files);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="wa-session-${key}.zip"`);
    res.setHeader("Cache-Control", "no-store");
    res.end(zip);
  }));
  // [SESSION-TELEGRAM] إرسال ملف الجلسة إلى محادثة تيليجرام (بدل تنزيل قد يُحجب في المتصفح)
  app.post('/api/session/send-telegram', parseJson, guard(async (uid, req) => {
    if (typeof sessionBridge?.sendExport !== "function") throw new Error("الإرسال إلى تيليجرام غير متاح في هذه النسخة");
    return await sessionBridge.sendExport(uid, req.body?.key || "");
  }));
  // [ANDROID-PAIRING] ربط جلسة Android companion مباشرة من قسم الربط،
  // مع إعادة كود WhatsApp إلى الواجهة بدلاً من إلزام المستخدم بفتح تيليجرام.
  app.post('/api/session/pair-android', parseJson, guard(async (uid, req) => {
    if (typeof sessionBridge?.pairAndroid !== "function") throw new Error("ربط Android برقم الهاتف غير متاح في هذه النسخة");
    return await sessionBridge.pairAndroid(uid, req.body?.phone || "");
  }));
  app.get('/api/session/pair-android/status', guard(async (uid, req) => {
    if (typeof sessionBridge?.pairAndroidStatus !== "function") throw new Error("حالة ربط Android غير متاحة في هذه النسخة");
    return await sessionBridge.pairAndroidStatus(uid, req.query?.key || "");
  }));
  app.post('/api/session/pair-android/cancel', parseJson, guard(async (uid, req) => {
    if (typeof sessionBridge?.cancelPairAndroid !== "function") throw new Error("إلغاء ربط Android غير متاح في هذه النسخة");
    return await sessionBridge.cancelPairAndroid(uid, req.body?.sessKey || req.body?.phone || "");
  }));
  app.post('/api/session/import', parseJson, guard(async (uid, req) => {
    const raw = String(req.body?.zipBase64 || "").replace(/^data:[^;]*;base64,/, "");
    if (!raw) throw new Error("لم يتم إرسال ملف الجلسة");
    const zipBuf = Buffer.from(raw, "base64");
    if (!zipBuf.length) throw new Error("الملف فارغ");
    if (zipBuf.length > 24 * 1024 * 1024) throw new Error("حجم الملف يتجاوز 24 ميغابايت");
    const entries = readZip(zipBuf);
    const creds = entries.find((entry) => entry.name === "creds.json" || entry.name.endsWith("/creds.json"));
    if (!creds) throw new Error("الملف لا يحتوي جلسة واتساب (creds.json مفقود)");
    let phone = String(req.body?.phone || "").replace(/\D/g, "");
    if (!phone) {
      try {
        const parsed = JSON.parse(creds.data.toString("utf8"));
        phone = String(parsed?.me?.id || "").split("@")[0].split(":")[0].replace(/\D/g, "");
      } catch { }
    }
    if (!phone || phone.length < 8) throw new Error("تعذر تحديد رقم الجلسة؛ اكتب الرقم مع رمز الدولة");
    const key = `${uid}_${phone}`;
    const target = join(sessionRoot(), key);
    try { if (existsSync(target)) rmSync(target, { recursive: true, force: true }); } catch { }
    mkdirSync(target, { recursive: true });
    let written = 0;
    for (const entry of entries) {
      const name = entry.name.replace(/\\/g, "/").replace(new RegExp("^[.]?/"), "");
      if (!name || name.includes("..") || name.startsWith("/")) continue;
      const dest = join(target, name);
      if (!dest.startsWith(target)) continue;
      mkdirSync(join(dest, ".."), { recursive: true });
      writeFileSync(dest, entry.data);
      written += 1;
    }
    if (!written) throw new Error("لم يُكتب أي ملف من الأرشيف");
    let reconnected = false;
    try {
      if (typeof sessionBridge?.reconnect === "function") {
        await sessionBridge.reconnect(uid);
        reconnected = true;
      }
    } catch (error) {
      return { ok: true, key, written, reconnected, warning: String(error?.message || error).slice(0, 160) };
    }
    return { ok: true, key, written, reconnected };
  }));

  const messagesWeb = () => {if(!messagesService)throw Error('قسم الرسائل غير جاهز');return messagesService;};
  app.get('/messages-web.js',(_req,res)=>{ servePublicJs(res, 'messages-web.js'); });
  app.get('/api/messages/overview',guard(async uid=>messagesWeb().overview(uid)));
  app.post('/api/messages/settings',parseJson,guard(async(uid,req)=>messagesWeb().save(uid,req.body?.settings)));
  app.post('/api/messages/list',parseJson,guard(async(uid,req)=>messagesWeb().list(uid,req.body?.type,req.body?.items)));
  app.post('/api/messages/broadcast/preview',parseJson,guard(async(uid,req)=>messagesWeb().preview(uid,req.body)));
  app.post('/api/messages/broadcast/send',parseJson,guard(async(uid,req)=>messagesWeb().send(uid,req.body?.id)));

  const myMsgsWeb = () => {if(!myMsgsService)throw Error('قسم رسائلي غير جاهز');return myMsgsService;};
  app.get('/my-msgs-web.js',(_req,res)=>{ servePublicJs(res, 'my-msgs-web.js'); });
  app.get('/api/my-msgs/overview',guard(async(uid,req)=>myMsgsWeb().overview(uid,req.query?.phone)));
  // [RC-PICKER v8.21.2] قائمة مجموعات حقيقية لاختيار المصدر/الهدف من لوحة الويب
  app.get('/api/my-msgs/groups',guard(async(uid,req)=>myMsgsWeb().groups(uid,req.query?.phone)));
  app.post('/api/my-msgs/feature',parseJson,guard(async(uid,req)=>myMsgsWeb().feature(uid,req.body?.phone,req.body?.id,req.body||{})));
  app.post('/api/my-msgs/custom',parseJson,guard(async(uid,req)=>myMsgsWeb().custom(uid,req.body?.phone,req.body||{})));
  app.post('/api/my-msgs/delete',parseJson,guard(async(uid,req)=>myMsgsWeb().remove(uid,req.body?.phone,req.body?.id)));
  app.post('/api/my-msgs/group',parseJson,guard(async(uid,req)=>myMsgsWeb().group(uid,req.body?.phone,req.body?.jid)));
  app.post('/api/my-msgs/react-copy',parseJson,guard(async(uid,req)=>myMsgsWeb().reactCopy(uid,req.body?.phone,req.body||{})));
  // [RC-DIAG v8.22.1] تشخيص: لماذا لا تُنسخ التفاعلات
  app.get('/api/my-msgs/react-copy/diag',guard(async(uid,req)=>myMsgsWeb().reactCopyDiag(uid,req.query?.phone)));
  // ═══ [NUMBER-INFO v8.67.0] معلومات الرقم + حساب تروكولر ═══
  app.get('/number-info-web.js',(_req,res)=>{ servePublicJs(res, 'number-info-web.js'); });
  app.get('/api/my-msgs/number-info',guard(async(uid,req)=>myMsgsWeb().numberInfo(uid,req.query?.phone,{number:req.query?.number,defaultCountry:req.query?.cc})));
  app.get('/api/my-msgs/number-info/text',guard(async(uid,req)=>myMsgsWeb().numberInfoText(uid,req.query?.phone,{number:req.query?.number,defaultCountry:req.query?.cc})));
  app.get('/api/my-msgs/truecaller',guard(async(uid)=>myMsgsWeb().truecallerOverview(uid)));
  app.post('/api/my-msgs/truecaller/start',parseJson,guard(async(uid,req)=>myMsgsWeb().truecallerStart(uid,req.body||{})));
  app.post('/api/my-msgs/truecaller/verify',parseJson,guard(async(uid,req)=>myMsgsWeb().truecallerVerify(uid,req.body||{})));
  app.post('/api/my-msgs/truecaller/token',parseJson,guard(async(uid,req)=>myMsgsWeb().truecallerToken(uid,req.body||{})));
  app.post('/api/my-msgs/truecaller/logout',parseJson,guard(async(uid)=>myMsgsWeb().truecallerLogout(uid)));
  // [TRUECALLER v8.68.0] فحص ذاتي حيّ: DNS + حياة النقاط + قبول clientsecret — بلا إرسال أي رمز
  app.get('/api/my-msgs/truecaller/selftest',guard(async(uid,req)=>myMsgsWeb().truecallerSelfTest(req.query?.probe||'')));
  // [TRUECALLER v8.69.0] تصدير/استعادة الجلسة ككود نصي (TC1-…)
  app.get('/api/my-msgs/truecaller/export',guard(async(uid)=>myMsgsWeb().truecallerExport(uid)));
  app.post('/api/my-msgs/truecaller/import',parseJson,guard(async(uid,req)=>myMsgsWeb().truecallerImport(uid,req.body||{})));
  app.post('/api/my-msgs/pair',parseJson,guard(async(uid,req)=>{if(typeof sessionBridge?.pairAndroid!=='function')throw Error('ربط Android غير متاح في هذه النسخة');return await sessionBridge.pairAndroid(uid,req.body?.phone||'')}));
  app.post('/api/my-msgs/ai-image',parseJson,guard(async(uid,req)=>myMsgsWeb().aiImage(uid,req.body?.phone,req.body||{})));

  const aiWeb = () => { if (!aiService) throw Error("خدمة الذكاء غير جاهزة"); return aiService; };
  app.get('/ai-web.js',(_req,res)=>{ servePublicJs(res, 'ai-web.js'); });
  app.get('/api/ai/overview',guard(async uid=>aiWeb().overview(uid)));
  app.get('/api/ai/models',guard(async (uid,req)=>aiWeb().models(uid,{refresh:req.query?.refresh==='1'})));
  app.get('/api/ai/scan-status',guard(async uid=>aiWeb().scanStatus(uid)));
  app.post('/api/ai/scan',parseJson,guard(async uid=>aiWeb().scan(uid)));
  app.post('/api/ai/key',parseJson,guard(async(uid,req)=>aiWeb().saveKey(uid,req.body?.key)));
  app.post('/api/ai/key/delete',parseJson,guard(async uid=>aiWeb().deleteKey(uid)));
  app.post('/api/ai/model',parseJson,guard(async(uid,req)=>aiWeb().select(uid,req.body?.id)));
  app.post('/api/ai/settings',parseJson,guard(async(uid,req)=>aiWeb().settings(uid,req.body||{})));
  app.post('/api/ai/number',parseJson,guard(async(uid,req)=>aiWeb().saveNumber(uid,req.body?.id,req.body||{})));
  app.post('/api/ai/test',parseJson,guard(async(uid,req)=>aiWeb().test(uid,req.body?.text)));
  app.post('/api/ai/memory/clear',parseJson,guard(async uid=>aiWeb().clear(uid)));
  app.post('/api/ai/meta',parseJson,guard(async(uid,req)=>aiWeb().metaAi(uid,!!req.body?.enabled)));
  app.post('/api/ai/meta/test',parseJson,guard(async uid=>aiWeb().metaAiTest(uid)));

  const reply = () => { if (!replyService) throw new Error('خدمة الردود غير جاهزة'); return replyService; };
  app.get('/auto-replies.js',(_req,res)=>{ servePublicJs(res, 'auto-replies.js'); });
  app.get('/auto-replies.css', (_req, res) => { res.setHeader('Content-Type','text/css; charset=utf-8'); res.setHeader('Cache-Control','no-store'); res.end(readFileSync(fileURLToPath(new URL('../public/auto-replies.css', import.meta.url)))); });
  app.get('/api/replies/list', guard(async uid => ({replies:reply().list(uid), numbers:reply().numbers(uid)})));
  app.post('/api/replies/save', parseJson, guard(async (uid, req) => reply().save(uid, req.body || {})));
  app.post('/api/replies/delete', parseJson, guard(async (uid, req) => reply().delete(uid, req.body?.id)));
  app.post('/api/replies/toggle', parseJson, guard(async (uid, req) => reply().toggle(uid, req.body?.id, req.body?.enabled)));
  app.post('/api/replies/all', parseJson, guard(async (uid, req) => reply().all(uid, req.body?.enabled)));
  app.post('/api/replies/duplicate', parseJson, guard(async (uid, req) => reply().duplicate(uid, req.body?.id)));
  app.post('/api/replies/import', parseJson, guard(async (uid, req) => reply().import(uid, req.body?.replies)));
  app.post('/api/replies/upload', parseJson, guard(async (uid, req) => await reply().upload(uid, req.body || {})));
  // [REPLY-TEST] اختبار فعلي لرد (بطاقة/أزرار/نص) مع إرجاع الطريقة الناجحة أو الخطأ الحقيقي
  app.post('/api/replies/test', parseJson, guard(async (uid, req) => {
    const id = String(req.body?.id || '');
    const rule = reply().list(uid).find(r => String(r.id) === id);
    if (!rule) throw new Error('الرد غير موجود');
    const { webReplyTest } = await import('./reply-test.mjs');
    return webReplyTest(uid, rule, { groupId: req.body?.groupId || null, phoneNumber: req.body?.phoneNumber || null });
  }));
  // [REPLY-IMAGE] معاينة صورة محفوظة داخل محرر الردود (لا يخرج عن مجلد صاحب الحساب)
  app.get('/api/replies/image', guard(async (uid, req, res) => {
    const { readImageRef } = await import('../services/reply-media.mjs');
    const image = await readImageRef(uid, req.query?.ref || '');
    if (!image) throw new Error('لا توجد صورة بهذا المرجع');
    res.setHeader('Content-Type', image.mimetype);
    res.setHeader('Cache-Control', 'private, max-age=120');
    res.end(image.buffer);
  }));
  // ═══ [v8.98.9] 🛡️ حرس البيانات الدائمة — عرض/لقطة/استعادة ═══
  // سبب الحاجة: bot-data وdata/auto-reply-media وdata/channel-images محجوبة عن git
  // ⇒ أي إعادة بناء للمجلد تمسح القنوات والردود وصورها. هذه المسارات تمنح
  // المستخدم إدارةً كاملة للنسخ الاحتياطية من الويب آب بلا سطر أوامر.
  const PG = () => import('../services/persist-guard.mjs');
  app.get('/api/data-guard/status', guard(async () => {
    const m = await PG();
    const latest = m.latestSnapshotOnDisk();
    const fs = await import('node:fs');
    let bytes = 0, at = 0;
    if (latest) { try { const st = fs.statSync(latest); bytes = st.size; at = st.mtimeMs; } catch { } }
    return {
      ok: true,
      protectedDirs: [...m.PROTECTED_DIRS],
      backupsDir: m.backupsDirFor(),
      latest: latest ? { file: String(latest).split('/').pop(), bytes, at } : null,
    };
  }));
  app.post('/api/data-guard/snapshot', parseJson, guard(async () => {
    const m = await PG();
    const snap = m.buildSnapshot({ rootDir: process.cwd() });
    if (!snap.ok) throw new Error(snap.error || 'لا توجد بيانات لحفظها');
    const saved = m.saveSnapshotToDisk(snap.payload, { keep: 5 });
    if (!saved.ok) throw new Error(saved.error || 'تعذّر حفظ اللقطة');
    return { ok: true, files: snap.files, bytes: snap.bytes, dirs: snap.dirs, file: String(saved.file).split('/').pop(), savedAt: snap.at };
  }));
  app.post('/api/data-guard/restore', parseJson, guard(async (uid, req) => {
    const m = await PG();
    const fs = await import('node:fs');
    const want = String(req.body?.file || '').trim();
    const target = want ? String(m.backupsDirFor()).replace(/\/+$/, '') + '/' + want.replace(/[^\w.-]/g, '') : m.latestSnapshotOnDisk();
    if (!target || !fs.existsSync(target)) throw new Error('لا توجد لقطة بهذا الاسم');
    const res = m.restoreSnapshot(fs.readFileSync(target), { rootDir: process.cwd() });
    return { ok: true, ...res, file: String(target).split('/').pop() };
  }));
  // [FACILITATIONS-L3] قوالب جاهزة + عمليات جماعية على الردود
  app.get('/api/replies/templates', guard(async () => reply().templates()));
  app.post('/api/replies/template', parseJson, guard(async (uid, req) => reply().applyTemplate(req.body?.id)));
  app.post('/api/replies/bulk', parseJson, guard(async (uid, req) => reply().bulk(uid, req.body || {})));
  // ═══ [v8.98.9] 🚫 استثناء مجموعات/أشخاص من رد بعينه ═══
  // الميزة لم تكن موجودة في الويب آب إطلاقاً (المحرّك يدعمها عبر blockedChats).
  app.get('/api/replies/exclusions', guard(async (uid, req) => reply().exclusions(uid, req.query?.id)));
  app.post('/api/replies/exclusions', parseJson, guard(async (uid, req) => reply().setExclusions(uid, req.body?.id, req.body?.chats)));
  app.post('/api/replies/exclusions/add', parseJson, guard(async (uid, req) => reply().addExclusion(uid, req.body?.id, req.body?.chat)));
  app.post('/api/replies/exclusions/remove', parseJson, guard(async (uid, req) => reply().removeExclusion(uid, req.body?.id, req.body?.chat)));
  app.get('/api/replies/typing',guard(async uid=>reply().typing(uid)));
  // ══ [SITE-PROJECTS v8.94.0] 📦 مشاريع مواقع على القرص + معاينة + استيراد رابط ══
  const SP = () => import('../services/site-projects.mjs');
  app.get('/api/sites/list', guard(async (uid) => ({ projects: await (await SP()).listProjects(uid) })));
  app.post('/api/sites/create', parseJson, guard(async (uid, req) => (await SP()).createProject(uid, req.body || {})));
  app.post('/api/sites/from-html', parseJson, guard(async (uid, req) => (await SP()).createFromHtml(uid, req.body?.html, { name: req.body?.name, projectId: req.body?.projectId || null })));
  app.post('/api/sites/import', parseJson, guard(async (uid, req) => (await SP()).importFromUrl(uid, req.body?.url, { name: req.body?.name })));
  app.get('/api/sites/files', guard(async (uid, req) => ({ projectId: req.query?.projectId, files: await (await SP()).listProjectFiles(uid, req.query?.projectId) })));
  app.get('/api/sites/file', guard(async (uid, req, res) => {
    const out = await (await SP()).readProjectFile(uid, req.query?.projectId, req.query?.name);
    res.setHeader('Content-Type', out.mime);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // لا تُنفَّذ صفحات المشروع في أصل اللوحة: عرض فقط داخل sandbox
    if (out.text !== null) res.end(out.text); else res.end(out.buffer);
  }));
  app.post('/api/sites/file', parseJson, guard(async (uid, req) => (await SP()).writeProjectFile(uid, req.body?.projectId, req.body?.name, req.body?.content, { base64: req.body?.base64 === true })));
  app.post('/api/sites/file/delete', parseJson, guard(async (uid, req) => (await SP()).deleteProjectFile(uid, req.body?.projectId, req.body?.name)));
  app.post('/api/sites/delete', parseJson, guard(async (uid, req) => (await SP()).deleteProject(uid, req.body?.projectId)));
  app.get('/api/sites/preview', guard(async (uid, req, res) => {
    const doc = await (await SP()).buildProjectDocument(uid, req.query?.projectId);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline' data:; script-src 'unsafe-inline'; font-src data:;");
    res.end(doc);
  }));

  app.post('/api/replies/typing',parseJson,guard(async(uid,req)=>reply().saveTyping(uid,req.body)));
  app.post('/api/replies/delay', parseJson, guard(async (uid, req) => reply().delay(uid, req.body?.id, req.body?.enabled)));

  app.get("/api/fw/overview", guard(async (uid) => webGetOverview(uid)));

  // [FORWARD-V2 v8.81.0] 📊 إحصاءات كل قاعدة + سجل النشاط الحيّ
  app.get("/api/fw/stats", guard(async (uid) => webForwardStats(uid)));

  // [GROUP-PIN v8.21.0] تثبيت/إزالة تثبيت مجموعة من لوحة الويب
  app.post("/api/fw/groups/pin", parseJson, guard(async (uid, req) => webToggleGroupPin(uid, req.body?.groupId)));

  app.post("/api/fw/channel/preview", parseJson, guard(async (uid, req) => {
    return await webPreviewChannel(uid, req.body?.input);
  }));

  app.post("/api/fw/channel/add", parseJson, guard(async (uid, req) => {
    return webAddChannel(uid, req.body || {});
  }));

  // ── [v8.98.7] 👥 إضافة مجموعات برابط الدعوة ───────────────────────────────
  app.post("/api/fw/groups/add-by-invite", parseJson, guard(async (uid, req) => {
    return await webAddGroupByInvite(uid, req.body || {});
  }));

  // 📥 عدة مجموعات دفعة واحدة
  app.post("/api/fw/groups/add-bulk", parseJson, guard(async (uid, req) => {
    return await webAddGroupsBulk(uid, req.body || {});
  }));

  // 📥 عدة قنوات دفعة واحدة (روابط متعددة)
  app.post("/api/fw/channels/add-bulk", parseJson, guard(async (uid, req) => {
    return await webAddChannelsBulk(uid, req.body || {});
  }));

  app.post("/api/fw/channel/delete", parseJson, guard(async (uid, req) => {
    return webDeleteChannel(uid, req.body?.id);
  }));

  // [CH-SEARCH v8.95.0] 🔎 بحث قنوات واتساب العامة (whatschan.com) + صورها المحلية
  app.post("/api/fw/channels/search", parseJson, guard(async (uid, req) => {
    // [v8.98.7] 🔴 كان MAX_RESULTS=40 يقتطع نتائج whatschan (الذي يُرجع 48-60).
    //    الآن: page/limit + نتائج إضافية من تصنيفات مطابقة + إشارة hasMore.
    return await webSearchChannels(uid, req.body?.q || req.body?.query || "", {
      page: Number(req.body?.page) || 0,
      limit: Number(req.body?.limit) || 60,
      deep: req.body?.deep !== false,
    });
  }));

  app.post("/api/fw/channels/preview", parseJson, guard(async (uid, req) => {
    return await webPreviewChannelFromSearch(uid, req.body || {});
  }));

  app.get("/api/fw/channel/image/:name", async (req, res) => {
    try {
      const img = await webChannelImage(req.params?.name);
      if (!img) return res.status(404).send("no-image");
      res.setHeader("content-type", img.mime);
      res.setHeader("cache-control", "public, max-age=604800, immutable");
      res.send(img.buffer);
    } catch { res.status(404).send("no-image"); }
  });

  app.post("/api/fw/channels/repair-images", parseJson, guard(async (uid) => {
    return await webEnsureChannelImages(uid);
  }));

  // [FW-BACKUP v8.95.0] 📦 تصدير/استرجاع كل إعدادات التحويل
  app.get("/api/fw/config/export", guard(async (uid) => {
    return webExportForwardConfig(uid);
  }));

  app.post("/api/fw/config/import", parseJson, guard(async (uid, req) => {
    return await webImportForwardConfig(uid, req.body?.data, { phoneNumber: req.body?.phoneNumber || null });
  }));

  app.post("/api/fw/groups/refresh", parseJson, guard(async (uid, req) => {
    return await webRefreshGroups(uid, req.body?.number);
  }));

  app.post("/api/fw/groups/send", parseJson, guard(async (uid, req) => {
    return await webSendGroupMessage(uid, req.body?.id, req.body?.text, req.body?.phoneNumber);
  }));

  app.post("/api/fw/groups/detail", parseJson, guard(async (uid, req) => {
    return await getWebGroupDetails(uid, req.body?.id, req.body?.phoneNumber);
  }));

  app.post("/api/fw/groups/invite", parseJson, guard(async (uid, req) => {
    return await getWebGroupInvite(uid, req.body?.id, req.body?.phoneNumber);
  }));

  app.post("/api/fw/groups/settings", parseJson, guard(async (uid, req) => {
    return await setWebGroupSetting(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.setting,
      req.body?.enabled,
    );
  }));

  app.post("/api/fw/groups/link-warning", parseJson, guard(async (uid, req) => {
    return await saveWebGroupLinkWarningMessage(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.message,
    );
  }));

  app.post("/api/fw/groups/word-filter", parseJson, guard(async (uid, req) => {
    return await saveWebGroupWordFilterSettings(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body || {},
    );
  }));

  app.post("/api/fw/groups/messages", parseJson, guard(async (uid, req) => {
    return await saveWebGroupMessageSettings(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body || {},
    );
  }));

  app.post("/api/fw/groups/lock-schedule", parseJson, guard(async (uid, req) => {
    return await saveWebGroupLockSchedule(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body || {},
    );
  }));

  app.post("/api/fw/groups/reminders/save", parseJson, guard(async (uid, req) => {
    return await saveWebGroupReminder(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      {
        reminderId: req.body?.reminderId,
        message: req.body?.message,
        time: req.body?.time,
        days: req.body?.days,
      },
    );
  }));

  app.post("/api/fw/groups/reminders/toggle", parseJson, guard(async (uid, req) => {
    return await setWebGroupReminderEnabled(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.reminderId,
      req.body?.enabled,
    );
  }));

  app.post("/api/fw/groups/reminders/delete", parseJson, guard(async (uid, req) => {
    return await deleteWebGroupReminder(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.reminderId,
    );
  }));

  app.post("/api/fw/groups/action", parseJson, guard(async (uid, req) => {
    return await applyWebGroupAction(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.action,
      req.body?.value,
    );
  }));

  app.post("/api/fw/groups/autopost/save", parseJson, guard(async (uid, req) => {
    return await saveWebGroupAutoPost(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      {
        id: req.body?.autoPostId,
        topic: req.body?.topic,
        times: req.body?.times,
        excerptLength: req.body?.excerptLength,
        excerptMode: req.body?.excerptMode,
        aiPrompt: req.body?.aiPrompt,
      },
    );
  }));

  app.post("/api/fw/groups/autopost/toggle", parseJson, guard(async (uid, req) => {
    return await setWebGroupAutoPostEnabled(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.autoPostId,
      req.body?.enabled,
    );
  }));

  app.post("/api/fw/groups/autopost/delete", parseJson, guard(async (uid, req) => {
    return await deleteWebGroupAutoPost(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.autoPostId,
    );
  }));

  app.post("/api/fw/groups/autopost/test", parseJson, guard(async (uid, req) => {
    return await previewWebGroupAutoPost(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.autoPostId,
    );
  }));

  app.post("/api/fw/groups/autopost/publish", parseJson, guard(async (uid, req) => {
    return await publishWebGroupAutoPostNow(
      uid,
      req.body?.id,
      req.body?.phoneNumber,
      req.body?.autoPostId,
    );
  }));

  app.post("/api/fw/rule/create", parseJson, guard(async (uid, req) => {
    return webCreateRule(uid, req.body || {});
  }));

  app.post("/api/fw/rule/update", parseJson, guard(async (uid, req) => {
    return webUpdateRule(uid, req.body?.id, req.body?.patch || {});
  }));

  app.post("/api/fw/rule/delete", parseJson, guard(async (uid, req) => {
    return webDeleteRule(uid, req.body?.id);
  }));

  app.get("/api/fw/pic", guard(async (uid, req, res) => {
    const url = await webChatPicture(uid, String(req.query.jid || ""));
    res.json({ url: url || null });
  }));

  // ── [GROUP-CHAT v8.39.0] «فتح المحادثة»: عرض رسائل المجموعة بكل أنواعها + الردّ على أي رسالة ──
  // [HACKER-UI v8.57.0] خلفية الواجهة (لا يوجد express.static في هذا المشروع)
  app.get("/hacker-bg.jpg", (_req, res) => {
    try {
      const buffer = readFileSync(fileURLToPath(new URL("../public/hacker-bg.jpg", import.meta.url)));
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.end(buffer);
    } catch { res.status(404).end(); }
  });
  // [AUTO-JOIN v8.56.0] واجهة قسم الانضمام التلقائي (ملف عام يُقرأ عند الطلب)
  app.get("/auto-join-web.js", (_req, res) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fileURLToPath(new URL("../public/auto-join-web.js", import.meta.url))));
  });
  app.get("/group-chat-web.js", (_req, res) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fileURLToPath(new URL("../public/group-chat-web.js", import.meta.url))));
  });
  // [CHATS v8.58.0] واجهة قسم «الشات» (المحادثات الفردية)
  app.get("/chats-web.js", (_req, res) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fileURLToPath(new URL("../public/chats-web.js", import.meta.url))));
  });
  // [CHATS v8.58.0] الدردشة الفردية صارت مسموحة بجانب المجموعة
  const isChatJid = (jid) => /@g\.us$/i.test(String(jid || "")) || /@s\.whatsapp\.net$/i.test(String(jid || "")) || /@lid$/i.test(String(jid || ""));
  const chatKind = (jid) => (/@g\.us$/i.test(String(jid || "")) ? "group" : "direct");
  const canonChatJid = (value) => {
    const raw = String(value || "").trim();
    const at = raw.lastIndexOf("@");
    if (at < 1) return raw;
    let left = raw.slice(0, at).replace(/:(?:device|\d+)$/i, "");
    const domain = raw.slice(at + 1).toLowerCase();
    if (domain === "g.us") return `${left}@g.us`;
    if (domain === "c.us" || domain === "s.whatsapp.net") return `${left}@s.whatsapp.net`;
    if (domain === "lid") return `${left}@lid`;
    if (domain === "newsletter") return `${left}@newsletter`;
    return raw;
  };
  // [PROFILE-PIC v8.60.0] رقم مقروء من أي معرّف (يعمل مع @lid)
  const ContactNumberOf = (jid) => Contacts.displayNumber(jid);
  const overviewGroupFor = (uid, jid) => {
    try {
      return (webGetOverview(uid).groups || []).find((group) => canonChatJid(group.id) === jid) || null;
    } catch { return null; }
  };

  // ══════════ [LIVE-HUB v8.55.0] لماذا تأخّرت/ضاعت رسائل الأعضاء؟ ══════════
  // ① SSE وحده كان بلا ذاكرة: أي حدث لا يصل = ضاع نهائياً بلا أن يعرف العميل.
  //    الآن كل حدث يأخذ seq ويُخزَّن في حلقة رام ⇒ العميل يعيد الاتصال بـ«آخر seq»
  //    فيُعاد إليه ما فاته (at-least-once، بلا فجوة).
  // ② المطابقة كانت بمُعرّف المستخدم الخام؛ البوت يكتب بمُعرّف داخلي والويب يقرأ
  //    بمُعرّف تيليجرام ⇒ الأحداث تُسقَط بصمت. الآن المطابقة بمجموعة أسماء
  //    (الخام + المُوحَّد + مُعرّف المالك) فلا تختفي رسالة اختلافُ مُعرّف.
  // ③ SSE قد يُخزَّن خلف وسيط/نفق ⇒ أُضيف long-poll على نفس الحلقة: يعمل خلف
  //    أي وسيط ويُرجع فور وصول الرسالة.
  const _liveOwnerIds = () => {
    const out = [];
    try { if (globalThis.__OWNER_UID__) out.push(globalThis.__OWNER_UID__); } catch { }
    for (const key of ["DEVELOPER_ID", "OWNER_ID", "OWNER_UID"]) {
      try { if (process.env[key]) out.push(process.env[key]); } catch { }
    }
    try { out.push(ownerUid()); } catch { }
    return out.filter(Boolean);
  };
  const _liveCanonUid = (uid) => {
    try { if (typeof globalThis.__UID_CANON__ === "function") return String(globalThis.__UID_CANON__(uid) || uid); } catch { }
    return String(uid || "");
  };
  const sameLiveUid = makeSameBucket(_liveCanonUid, _liveOwnerIds());
  const liveHub = createLiveHub({ max: 1200, ttlMs: 10 * 60 * 1000 });
  let _liveAttached = false;
  const liveAttach = () => {
    if (_liveAttached) return;
    _liveAttached = true;
    try {
      const events = CL().chatEvents;
      if (!events || typeof events.on !== "function") { _liveAttached = false; return; }
      events.on("entry", (payload = {}) => {
        try {
          // [CHAT-INTERACT v8.59.0] تحديث رسالة قائمة (تفاعل/حذف-لدي) يجب أن
          // يصل فوراً للواجهة بدل انتظار التحميل الكامل.
          const kind = payload.entry?.updated ? "update" : "message";
          liveHub.push({ kind, uid: String(payload.uid || ""), jid: canonChatJid(payload.jid), message: payload.entry });
        } catch { }
      });
      events.on("ack", (payload = {}) => {
        try { liveHub.push({ kind: "ack", uid: String(payload.uid || ""), jid: canonChatJid(payload.jid), id: payload.id, ack: payload.ack }); } catch { }
      });
      // [TYPING v8.63.0] «فلان يكتب…» يصل فوراً بدون إعادة تحميل
      events.on("typing", (payload = {}) => {
        try {
          liveHub.push({ kind: "typing", uid: String(payload.uid || ""), jid: canonChatJid(payload.jid), typing: payload.typing || [] });
        } catch { }
      });
      // [RECEIPTS v8.57.0] إيصال عضو أو حالة مجمّعة ⇒ حدث لحظي للواجهة
      events.on("receipt", (payload = {}) => {
        try {
          liveHub.push({
            kind: "receipt", uid: String(payload.uid || ""), jid: canonChatJid(payload.jid), id: payload.id,
            receipt: { ack: payload.ack, label: payload.label, delivered: payload.delivered, read: payload.read, played: payload.played },
          });
        } catch { }
      });
    } catch { _liveAttached = false; }
  };
  const liveMatch = (uid, jid) => (event) => event && event.jid === jid && sameLiveUid(event.uid, uid);
  const liveEncode = (event) => {
    if (event.kind === "ack") return { type: "ack", id: event.id, ack: event.ack, seq: event.seq };
    if (event.kind === "receipt") return { type: "receipt", id: event.id, receipt: event.receipt, seq: event.seq };
    if (event.kind === "update") return { type: "update", message: event.message, seq: event.seq };
    if (event.kind === "typing") return { type: "typing", typing: event.typing || [], seq: event.seq };
    return { type: "message", message: event.message, seq: event.seq };
  };
  // ما فات العميل منذ آخر seq رآه (يعيده SSE عند إعادة الاتصال أو long-poll)
  const liveCatch = (uid, jid, afterSeq, limit = 80) => liveHub
    .since(Number(afterSeq) || 0, liveMatch(uid, jid))
    .filter((event) => event.kind === "message" || event.kind === "update" || event.kind === "ack" || event.kind === "receipt")
    .slice(-limit)
    .map(liveEncode);

  app.get("/api/wa/chat/messages", guard(async (uid, req) => {
    liveAttach();
    const jid = canonChatJid(req.query?.jid);
    if (!isChatJid(jid)) throw new Error("اختر مجموعة أو محادثة أولاً");
    const isDirect = chatKind(jid) === "direct";
    const limit = Math.min(150, Math.max(10, Number(req.query?.limit) || 80));
    // [LIVE-HUB v8.55.0] since=millis ⇒ نُرجع فقط ما هو أحدث (تسوية رخيصة
    // يستخدمها العميل كشبكة أمان إذا انقطع البث بلا إشعار).
    const since = Number(req.query?.since) || 0;
    const info = CL().groupInfo(uid, jid);
    const saved = overviewGroupFor(uid, jid);
    // [CHATS v8.59.0] الرقم المختار يحكم اختيار السوكت عند تعدد الأرقام
    const requestedPhone = String(req.query?.phoneNumber || "").trim();
    let messages = CL().listMessages(uid, jid, since > 0 ? Math.min(150, Math.max(limit, 60)) : limit);
    if (since > 0) messages = messages.filter((message) => Number(message.ts || 0) > since);
    const lastTs = messages.reduce((max, message) => Math.max(max, Number(message.ts || 0)), 0);
    // [CHATS v8.58.0] للمحادثة الفردية: الاسم المخصّص ثم pushName ثم الرقم
    const contact = isDirect ? Contacts.getContact(uid, jid) : null;
    const lastEntry = isDirect ? (CL().listMessages(uid, jid, 1)[0] || null) : null;
    const directNumber = isDirect ? Contacts.numberFromJid(jid) : null;
    return {
      kind: chatKind(jid),
      group: {
        jid,
        name: isDirect
          ? (contact?.name || lastEntry?.name || (directNumber ? "+" + directNumber : null))
          : (info.name || saved?.name || null),
        customName: isDirect ? (contact?.name || null) : null,
        contactName: isDirect ? (lastEntry?.name || null) : null,
        number: directNumber,
        phoneNumber: isDirect ? directNumber : (info.phoneNumber || saved?.phoneNumber || null),
        count: info.count,
        connected: Boolean(CL().sockFor(uid, jid, requestedPhone || null) || saved?.phoneNumber || (isDirect && DmSend.resolveDirectSock(uid, jid))),
      },
      messages,
      since,
      cursor: liveHub.seq,
      lastTs,
      receipts: (() => { try { return Receipts.snapshot(uid, jid, messages.map((m) => m.id)); } catch { return {}; } })(),
    };
  }));
  // ══════════ [CHAT-OPTIONS v8.60.0] ترجمة الرسائل + السبام ══════════
  const chatJidOf = (value) => {
    const jid = canonChatJid(value);
    if (!isChatJid(jid)) throw new Error("اختر محادثة أولاً");
    return jid;
  };

  // اللغات المتاحة للواجهة (مصدر واحد)
  app.get("/api/wa/chat/languages", guard(async () => ({ ok: true, languages: Translate.LANGUAGES })));

  // إعدادات المحادثة: ترجمة واردة، ترجمة صادرة (عدة لغات)، آخر سبام
  app.get("/api/wa/chat/options", guard(async (uid, req) => {
    const jid = chatJidOf(req.query?.jid);
    return { ok: true, jid, options: ChatOptions.getOptions(uid, jid), languages: Translate.LANGUAGES };
  }));

  app.post("/api/wa/chat/options", parseJson, guard(async (uid, req) => {
    const jid = chatJidOf(req.body?.jid);
    const patch = {};
    if (req.body?.incoming) patch.incoming = req.body.incoming;
    if (req.body?.outgoing) patch.outgoing = req.body.outgoing;
    const options = ChatOptions.patchOptions(uid, jid, patch);
    return { ok: true, jid, options };
  }));

  // ترجمة فورية لنص أو لرسالة موجودة (للتجربة قبل تفعيل التلقائي)
  app.post("/api/wa/chat/translate", parseJson, guard(async (uid, req) => {
    const lang = String(req.body?.lang || "").trim().toLowerCase();
    if (!Translate.isLanguage(lang)) throw new Error("اختر لغة صحيحة");
    const jid = req.body?.jid ? chatJidOf(req.body.jid) : null;
    let source = String(req.body?.text || "").trim();
    let messageId = null;
    if (!source && jid && req.body?.id) {
      const entry = CL().getMessage(uid, jid, String(req.body.id));
      if (!entry) throw new Error("الرسالة غير موجودة في السجل");
      source = String(entry.text || "");
      messageId = String(req.body.id);
    }
    if (!source) throw new Error("لا يوجد نص لترجمته");
    const out = await Translate.translateText(source, lang);
    if (messageId && out.ok && out.translated) {
      try { CL().setTranslated?.(uid, jid, messageId, { text: out.text, lang, detected: out.detected, source }); } catch { }
    }
    return { ok: out.ok, jid, lang, text: out.text, translated: out.translated, detected: out.detected, error: out.error || null };
  }));

  // السبام: نفس الرسالة عدداً محدوداً (يخدم الفردي والمجموعة)
  app.post("/api/wa/chat/spam", parseJson, guard(async (uid, req) => {
    const jid = chatJidOf(req.body?.jid);
    const text = String(req.body?.text || "").trim();
    const count = Number(req.body?.count) || 0;
    const delayMs = Number(req.body?.delayMs) || 800;
    if (!text) throw new Error("اكتب الرسالة التي تريد تكرارها");
    if (count < ChatOptions.LIMITS.spamMin || count > ChatOptions.LIMITS.spamMax) {
      throw new Error(`العدد من ${ChatOptions.LIMITS.spamMin} إلى ${ChatOptions.LIMITS.spamMax} رسالة`);
    }
    let sock = chatKind(jid) === "direct" ? DmSend.resolveDirectSock(uid, jid) : CL().sockFor(uid, jid, String(req.body?.phoneNumber || "").trim() || null);
    if (!sock) {
      try {
        sock = (await webResolveGroupSocket(uid, jid, req.body?.phoneNumber || undefined))?.sock || null;
      } catch { sock = null; }
    }
    if (!sock) throw new Error("واتساب غير متصل لهذه المحادثة");
    const out = await DmSend.sendSpam({ uid, jid, text, count, delayMs, sock });
    try { ChatOptions.patchOptions(uid, jid, { spam: { lastCount: out.sent, lastText: text } }); } catch { }
    return { ok: out.ok, jid, sent: out.sent, requested: out.requested, delayMs: out.delayMs, errors: out.errors, translations: out.translations };
  }));

  // ══════════ [PROFILE-PIC v8.60.0] تنزيل/إرسال صورة البروفايل ══════════
  // كان هذا متاحاً في إعدادات الشخص فقط (قسم الشات)، وبروفايل المجموعة لم
  // يكن له زر تنزيل. الآن مسار واحد يخدم الفردي والمجموعة.
  app.get("/api/wa/chat/profile/pic", async (req, res) => {
    try {
      const uid = resolveUid(req);
      if (!uid) { res.status(401).json({ error: "غير مصرح" }); return; }
      const jid = canonChatJid(req.query?.jid);
      const isGroup = jid.endsWith("@g.us");
      if (!isGroup && !/@s\.whatsapp\.net$/i.test(jid) && !/@lid$/i.test(jid)) { res.status(400).json({ error: "معرّف غير صالح" }); return; }
      const phoneNumber = String(req.query?.phoneNumber || "").trim() || null;
      let pic = null;
      if (isGroup) {
        const sock = CL().sockFor(uid, jid, phoneNumber) || (await (async () => {
          try { return (await webResolveGroupSocket(uid, jid, phoneNumber || undefined))?.sock || null; } catch { return null; }
        })());
        pic = await GroupProfile.groupPicture(sock, { uid, jid, phoneNumber });
      } else {
        const sock = DmSend.resolveDirectSock(uid, jid) || (await (async () => { try { return await DmSend.resolveDirectSockAsync(uid, jid); } catch { return null; } })());
        if (sock) pic = await MemberCard.memberPicture(sock, jid, jid);
      }
      if (!pic?.buffer?.length) { res.status(404).json({ error: "لا توجد صورة بروفايل ظاهرة لهذا الحساب" }); return; }
      const filename = (isGroup ? "group-" : "profile-") + String(jid).split("@")[0] + ".jpg";
      res.setHeader("Content-Type", pic.mimetype || "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=600");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.end(pic.buffer);
    } catch (error) {
      try { res.status(404).json({ error: String(error?.message || error) }); } catch { }
    }
  });

  // إرسال صورة البروفايل إلى تيليجرام (فردي أو مجموعة)
  app.post("/api/wa/chat/profile/pic/telegram", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    const isGroup = jid.endsWith("@g.us");
    if (!isGroup && !/@s\.whatsapp\.net$/i.test(jid) && !/@lid$/i.test(jid)) throw new Error("معرّف غير صالح");
    const phoneNumber = String(req.body?.phoneNumber || "").trim() || null;
    const name = String(req.body?.name || "").trim();
    let pic = null;
    if (isGroup) {
      const sock = CL().sockFor(uid, jid, phoneNumber) || (await (async () => {
        try { return (await webResolveGroupSocket(uid, jid, phoneNumber || undefined))?.sock || null; } catch { return null; }
      })());
      pic = await GroupProfile.groupPicture(sock, { uid, jid, phoneNumber });
    } else {
      const sock = DmSend.resolveDirectSock(uid, jid) || (await (async () => { try { return await DmSend.resolveDirectSockAsync(uid, jid); } catch { return null; } })());
      if (sock) pic = await MemberCard.memberPicture(sock, jid, jid);
    }
    const label = name || (isGroup ? "مجموعة" : "+" + ContactNumberOf(jid));
    const caption = `${isGroup ? "👥 *صورة مجموعة*" : "👤 *صورة بروفايل*"}\n` +
      `الاسم: ${label}\n` +
      `المعرّف: ${jid}` +
      (isGroup ? "" : `\nالرقم: +${ContactNumberOf(jid)}`);
    let sent = false;
    if (pic?.buffer?.length) {
      try { sent = Boolean(await sendTelegramPhoto(uid, pic.buffer, caption)); } catch { sent = false; }
    }
    if (!sent) {
      try { sent = Boolean(await sendTelegramText(uid, caption + (pic?.buffer?.length ? "" : "\n\n(لا توجد صورة بروفايل ظاهرة للأصل)"))); } catch { sent = false; }
    }
    if (!sent) throw new Error("تعذّر الإرسال إلى تيليجرام — افتح البوت وأرسل /start أولاً");
    return { ok: true, sent: true, hadPicture: Boolean(pic?.buffer?.length), message: "أُرسلت صورة البروفايل إلى تيليجرام ✅" };
  }));

  // ══════════ [GROUP-PROFILE v8.59.0] بروفايل المجموعة + خياراتها ══════════
  // الرأس كان جمجمة ثابتة بلا أي مفتاح للخيارات. هنا: بطاقة المجموعة (اسم،
  // وصف، أعضاء، مشرفون، رابط دعوة) + خيارات واتساب الحقيقية + الحماية.
  const _groupPicCache = new Map(); // `${uid}|${jid}` → { at, buffer, type }
  const GROUP_PIC_TTL = 10 * 60 * 1000;

  app.post("/api/wa/chat/group/profile", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    if (!jid.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
    const phoneNumber = String(req.body?.phoneNumber || "").trim() || null;
    const sock = await (async () => {
      try {
        const selected = await webResolveGroupSocket(uid, jid, phoneNumber || undefined, { preferredSock: CL().sockFor(uid, jid) });
        return selected?.sock || null;
      } catch { return CL().sockFor(uid, jid) || null; }
    })();
    const profile = await GroupProfile.groupProfile({ uid, jid, phoneNumber, sock, guard: _memberGuard() });
    profile.phoneNumber = phoneNumber;
    profile.connected = Boolean(sock);
    return profile;
  }));

  app.get("/api/wa/chat/group/pic", async (req, res) => {
    try {
      const uid = resolveUid(req);
      if (!uid) { res.status(401).json({ error: "غير مصرح" }); return; }
      const jid = canonChatJid(req.query?.jid);
      if (!jid.endsWith("@g.us")) { res.status(400).json({ error: "معرّف غير صالح" }); return; }
      const phoneNumber = String(req.query?.phoneNumber || "").trim() || null;
      const key = uid + "|" + jid + "|" + String(phoneNumber || "");
      const hit = _groupPicCache.get(key);
      if (hit && Date.now() - hit.at < GROUP_PIC_TTL) {
        res.setHeader("Content-Type", hit.type);
        res.setHeader("Cache-Control", "private, max-age=600");
        res.end(hit.buffer);
        return;
      }
      const sock = CL().sockFor(uid, jid) || (await (async () => {
        try { return (await webResolveGroupSocket(uid, jid, phoneNumber || undefined))?.sock || null; } catch { return null; }
      })());
      const pic = await GroupProfile.groupPicture(sock, { uid, jid, phoneNumber });
      if (!pic?.buffer?.length) { res.status(404).json({ error: "لا توجد صورة" }); return; }
      if (_groupPicCache.size > 120) _groupPicCache.clear();
      _groupPicCache.set(key, { at: Date.now(), buffer: pic.buffer, type: pic.mimetype || "image/jpeg" });
      res.setHeader("Content-Type", pic.mimetype || "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=600");
      res.end(pic.buffer);
    } catch (error) {
      try { res.status(404).json({ error: String(error?.message || error) }); } catch { }
    }
  });

  app.post("/api/wa/chat/group/action", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    if (!jid.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
    const action = String(req.body?.action || "").trim().toLowerCase();
    const phoneNumber = String(req.body?.phoneNumber || "").trim() || null;
    const sock = CL().sockFor(uid, jid) || (await (async () => {
      try { return (await webResolveGroupSocket(uid, jid, phoneNumber || undefined))?.sock || null; } catch { return null; }
    })());
    if (!sock) throw new Error("واتساب غير متصل لهذه المجموعة");
    return GroupProfile.groupAction({ uid, jid, action, sock, payload: req.body || {} });
  }));

  // ══════════ [CHAT-INTERACT v8.59.0] تفاعل بإيموجي على رسالة ══════════
  // كان أي تفاعل يصل كرسالة فارغة في الواجهة. الآن يُرسل من هنا ويُطبَّق على
  // السجل مباشرة، فيظهر تحت الرسالة الأصلية (والقلب أول الإيموجيات).
  app.post("/api/wa/chat/react", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    if (!isChatJid(jid)) throw new Error("معرّف المحادثة غير صالح");
    const messageId = String(req.body?.id || "").trim();
    const emoji = String(req.body?.emoji || "").trim();
    const entry = (() => { try { return CL().getMessage(uid, jid, messageId); } catch { return null; } })();
    if (!entry) throw new Error("الرسالة غير موجودة في السجل");
    if (chatKind(jid) === "direct") {
      const out = await DmSend.sendReaction({
        uid, jid, messageId, emoji,
        fromMe: Boolean(entry.fromMe),
        participant: entry.participant || null,
      });
      return { ...out, jid, reactions: (() => { try { return CL().getMessage(uid, jid, messageId)?.reactions || []; } catch { return []; } })() };
    }
    const reactionPhone = String(req.body?.phoneNumber || "").trim() || null;
    const sock = CL().sockFor(uid, jid, reactionPhone) || (await (async () => {
      try { return (await webResolveGroupSocket(uid, jid, reactionPhone || undefined))?.sock || null; } catch { return null; }
    })());
    if (!sock?.sendMessage) throw new Error("واتساب غير متصل لهذه المجموعة");
    const key = { remoteJid: jid, id: messageId, fromMe: Boolean(entry.fromMe), ...(entry.participant ? { participant: entry.participant } : {}) };
    await sock.sendMessage(jid, { react: { text: emoji, key } });
    try { CL().setReaction?.(uid, jid, messageId, { emoji, sender: "me", fromMe: true }); } catch { }
    return { ok: true, jid, id: messageId, emoji, reactions: (() => { try { return CL().getMessage(uid, jid, messageId)?.reactions || []; } catch { return []; } })() };
  }));

  // ══════════ [EDIT v8.59.1] تعديل رسالة من الواجهة ══════════
  // واتساب يقبل التعديل على الرسائل الصادرة؛ والمعدّلة تظهر بفوقها الجديد
  // [PROFILE-PIC v8.60.0] إرسال تيليجرام متاح لكل مسارات المحادثة (كان معرّفاً أسفل الملف)
  const sendTelegramText = (uid, text) => TgSend.sendText(uid, text).catch(() => false);
  const sendTelegramPhoto = (uid, buf, caption) => (buf?.length ? TgSend.sendPhoto(uid, buf, caption).catch(() => false) : Promise.resolve(false));
  // وتحتها القديم في نفس الفقاعة (لا رسالة ثانية).
  app.post("/api/wa/chat/edit", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    if (!isChatJid(jid)) throw new Error("معرّف المحادثة غير صالح");
    const messageId = String(req.body?.id || "").trim();
    const text = String(req.body?.text || "").trim();
    const entry = (() => { try { return CL().getMessage(uid, jid, messageId); } catch { return null; } })();
    if (!entry) throw new Error("الرسالة غير موجودة في السجل");
    const out = await DmSend.editMessage({
      uid, jid, messageId, text,
      fromMe: Boolean(entry.fromMe),
      participant: entry.participant || null,
      sock: chatKind(jid) === "direct" ? null : (CL().sockFor(uid, jid) || null),
    });
    return { ...out, jid, edited: true, originalText: (() => { try { return CL().getMessage(uid, jid, messageId)?.originalText || null; } catch { return null; } })() };
  }));

  // ══════════ [v8.51.0] بطاقة العضو: بيانات + إجراءات ══════════
  const _memberGuard = () => {
    try { return globalThis.__GROUP_GUARD__ || groupGuard || null; } catch { return null; }
  };

  app.get("/api/wa/chat/member", guard(async (uid, req) => {
    const jid = String(req.query?.jid || "").trim();
    const id = String(req.query?.id || "").trim();
    if (!jid.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
    if (!id) throw new Error("معرّف العضو مطلوب");
    const sock = CL().sockFor(uid, jid);
    if (!sock) throw new Error("واتساب غير متصل");
    const card = await MemberCard.getMemberCard({ uid, jid, id, sock, guard: _memberGuard() });
    // صورة البروفايل بمسار مستقل حتى تبقى البطاقة خفيفة وسريعة
    if (card.hasPicture) card.pictureUrl = `/api/wa/chat/member/pic?jid=${encodeURIComponent(jid)}&id=${encodeURIComponent(id)}&v=${card.pictureId || ""}`;
    return card;
  }));

  app.get("/api/wa/chat/member/pic", guard(async (uid, req, res) => {
    const jid = String(req.query?.jid || "").trim();
    const id = String(req.query?.id || "").trim();
    const sock = CL().sockFor(uid, jid);
    if (!sock) { res.status(404).json({ error: "واتساب غير متصل" }); return; }
    const pic = await MemberCard.memberPicture(sock, jid, id);
    if (!pic?.buffer?.length) { res.status(404).json({ error: "لا توجد صورة" }); return; }
    res.setHeader("Content-Type", pic.mimetype || "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=600");
    res.end(pic.buffer);
  }));

  app.post("/api/wa/chat/member/action", parseJson, guard(async (uid, req) => {
    const jid = String(req.body?.jid || "").trim();
    const id = String(req.body?.id || "").trim();
    const action = String(req.body?.action || "").trim().toLowerCase();
    if (!jid.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
    if (!id) throw new Error("معرّف العضو مطلوب");
    const sock = CL().sockFor(uid, jid);
    if (!sock) throw new Error("واتساب غير متصل");
    const guard = _memberGuard();
    const card = await MemberCard.getMemberCard({ uid, jid, id, sock, guard });

    if (action === "kick" || action === "promote" || action === "demote") {
      const r = await MemberCard.memberAction({ uid, jid, id, action, sock, guard });
      const label = action === "kick" ? "تم الطرد" : action === "promote" ? "تم رفع العضو مشرفاً" : "تم تنزيل العضو من الإشراف";
      return { ok: true, action, message: label, card: { ...card, isAdmin: action === "promote" ? true : action === "demote" ? false : card.isAdmin } };
    }

    if (action === "to-telegram") {
      const buf = await MemberCard.pictureBuffer(sock, jid, id);
      const caption =
        `👤 *بطاقة عضو*\n` +
        `الاسم: ${card.name || "—"}\n` +
        `الرقم: +${card.number || "—"}\n` +
        `الحالة: ${card.isSuperAdmin ? "مالك المجموعة" : card.isAdmin ? "مشرف" : "عضو"}\n` +
        `المخالفات: ${card.warnings || 0}${card.violations?.length ? ` (آخرها: ${card.violations[0].reason || card.violations[0].kind})` : ""}\n` +
        (card.about ? `الوصف: ${card.about}\n` : "");
      let sent = false;
      try { sent = Boolean(await sendTelegramPhoto(uid, buf, caption)); } catch { sent = false; }
      if (!sent) sent = Boolean(await sendTelegramText(uid, caption + (buf ? "" : "\n\n(لا توجد صورة بروفايل ظاهرة)")));
      if (!sent) throw new Error("تعذّر الإرسال إلى تيليجرام — أرسل /start للبوت أولاً");
      return { ok: true, action, message: "أُرسل البروفايل إلى تيليجرام ✅" };
    }

    if (action === "copy-pic") {
      const r = await MemberCard.copyProfilePicture({ jid, id, sock });
      return { ok: true, action, message: `تم نسخ صورته إلى صورة البوت ✅ (${Math.round(r.bytes / 1024)} ك.ب)` };
    }

    if (action === "copy-name") {
      const r = await MemberCard.copyProfileName({ jid, id, sock, card });
      return { ok: true, action, message: `تم نسخ اسمه إلى اسم البوت: ${r.name} ✅` };
    }

    throw new Error("إجراء غير معروف: " + action);
  }));

  // ══════════ [LIVE-HUB v8.55.0] بثّ لحظي لا يضيع رسالة (SSE + long-poll) ══════════
  // لكل حدث seq؛ والعميل يرسل آخر seq رآه (?since= أو Last-Event-ID) فيُعاد إليه
  // ما فاته قبل الالتحاق بالبث الحي ⇒ لا فجوة عند إعادة الاتصال ولا عند انقطاع النفق.
  app.get("/api/wa/chat/stream", (req, res) => {
    liveAttach();
    const uid = resolveUid(req);
    if (!uid) { res.status(401).json({ error: "غير مصرح" }); return; }
    const jid = canonChatJid(req.query?.jid);
    if (!isChatJid(jid)) { res.status(400).json({ error: "اختر مجموعة أو محادثة أولاً" }); return; }
    const lastEventId = Number(req.headers?.["last-event-id"]) || 0;
    let cursor = Number(req.query?.since) || lastEventId || 0;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    try { res.flushHeaders?.(); } catch { }
    // حشوة أولى: تمنع وسطاء/أنفاقاً من تخزين الاستجابة حتى تمتلئ (سبب شائع لتأخّر SSE)
    try { res.write(": " + " ".repeat(2048) + "\n\n"); } catch { }
    try { req.socket?.setNoDelay?.(true); } catch { }
    const send = (obj, id) => {
      try { res.write((id ? "id: " + id + "\n" : "") + "data: " + JSON.stringify(obj) + "\n\n"); } catch { }
    };
    const match = liveMatch(uid, jid);
    send({ type: "hello", jid, at: Date.now(), cursor: liveHub.seq });
    // ① إعادة ما فات قبل الالتحاق (بلا فجوة)
    for (const event of liveCatch(uid, jid, cursor)) {
      send(event, event.seq);
      cursor = Math.max(cursor, Number(event.seq) || 0);
    }
    // ② الالتحاق بالحي
    const sub = liveHub.subscribe(match, (event) => {
      const payload = liveEncode(event);
      send(payload, event.seq);
      cursor = Math.max(cursor, event.seq);
    });
    // ③ نبض «data» لا تعليق: العميل يقيس به حياة القناة (وليس مجرد اتصال مفتوح)
    const hb = setInterval(() => {
      try { send({ type: "ping", at: Date.now(), cursor: liveHub.seq }); } catch { }
    }, 5000);
    try { hb.unref?.(); } catch { }
    const done = () => {
      clearInterval(hb);
      try { sub.unsubscribe(); } catch { }
      try { res.end(); } catch { }
    };
    req.on("close", done);
    req.on("error", done);
  });

  // [LIVE-HUB v8.55.0] long-poll: نفس الحلقة لكن عبر طلب HTTP عادي
  // (يعمل خلف أي وسيط يخزّن SSE، ويُرجع فور وصول الرسالة بدل انتظار انتهاء الطلب)
  app.get("/api/wa/chat/wait", async (req, res) => {
    liveAttach();
    const uid = resolveUid(req);
    if (!uid) { res.status(401).json({ error: "غير مصرح" }); return; }
    const jid = canonChatJid(req.query?.jid);
    if (!isChatJid(jid)) { res.status(400).json({ error: "اختر مجموعة أو محادثة أولاً" }); return; }
    const cursor = Number(req.query?.since) || 0;
    const timeoutMs = Math.min(25000, Math.max(2000, Number(req.query?.timeout) || 20000));
    try {
      const out = await liveHub.wait({ after: cursor, match: liveMatch(uid, jid), timeoutMs });
      const events = out.events.filter((event) => ["message", "update", "ack", "receipt", "typing"].includes(event.kind)).map(liveEncode);
      if (!res.headersSent) res.json({ ok: true, events, cursor: out.seq, timedOut: out.timedOut, now: Date.now() });
    } catch (error) {
      if (!res.headersSent) res.status(500).json({ error: String(error?.message || error) });
    }
  });

  // ══════════ [TRANSLATE v8.64.0] تشخيص حقيقي للترجمة والمفتاح ══════════
  // يجيب على سؤال «لماذا لا تصل الرسائل/الترجمة؟» برقم لا بتخمين:
  // هل يوجد سجل تحت هذا المُعرّف؟ هل الإعدادات تحت نفس المفتاح؟ ما لغة الواردة؟
  app.get("/api/wa/chat/diag", guard(async (uid, req) => {
    const jid = canonChatJid(req.query?.jid);
    if (!isChatJid(jid)) throw new Error("اختر محادثة أولاً");
    const canonUid = (() => { try { return String(globalThis.__UID_CANON__?.(uid) || uid); } catch { return String(uid); } })();
    let exists = false;
    try { exists = Boolean(CL().chatExists?.(uid, jid)); } catch { }
    const list = (() => { try { return CL().listMessages(uid, jid, 3); } catch { return []; } })();
    const options = ChatOptions.getOptions(uid, jid);
    return {
      ok: true, jid,
      requestUid: String(uid), canonUid,
      ownerUid: (() => { try { return ownerUid(); } catch { return null; } })(),
      canonFn: typeof globalThis.__UID_CANON__ === "function",
      chatExists: exists,
      lastMessages: list.map((row) => ({ id: row.id, fromMe: row.fromMe, text: String(row.text || "").slice(0, 40), translated: Boolean(row.translated) })),
      incomingLanguage: ChatOptions.incomingLanguage(uid, jid),
      outgoingLanguages: ChatOptions.outgoingLanguages(uid, jid),
      options,
      translateProvider: { maxText: 4000 },
    };
  }));

  // ══════════ [TYPING v8.63.0] مؤشر الكتابة ══════════
  // يُستدعى من الواجهة أثناء الكتابة (throttled في العميل) ⇒ يرى الطرف الآخر «يكتب…»
  app.post("/api/wa/chat/typing", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    if (!isChatJid(jid)) throw new Error("اختر محادثة أولاً");
    const state = String(req.body?.state || "composing").toLowerCase() === "paused" ? "paused" : "composing";
    const phoneNumber = String(req.body?.phoneNumber || "").trim() || null;
    let sock = chatKind(jid) === "direct" ? DmSend.resolveDirectSock(uid, jid) : CL().sockFor(uid, jid, phoneNumber);
    if (!sock) { try { sock = (await webResolveGroupSocket(uid, jid, phoneNumber || undefined))?.sock || null; } catch { } }
    if (!sock) return { ok: false, state, error: "واتساب غير متصل" };
    const out = await Typing.sendTyping({ uid, jid, sock, state });
    return { ok: out.ok !== false, state, skipped: Boolean(out.skipped), error: out.error || null };
  }));

  // من يكتب الآن (يستخدمه العميل عند فتح المحادثة كشبكة أمان)
  app.get("/api/wa/chat/typing", guard(async (uid, req) => {
    const jid = canonChatJid(req.query?.jid);
    if (!isChatJid(jid)) throw new Error("اختر محادثة أولاً");
    return { ok: true, typing: Typing.typingIn(uid, jid) };
  }));

  app.post("/api/wa/chat/send", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    const text = String(req.body?.text || "").trim();
    const replyTo = String(req.body?.replyTo || "").trim();
    const requestedPhone = String(req.body?.phoneNumber || "").trim();
    if (!isChatJid(jid)) throw new Error("معرّف المحادثة غير صالح");
    if (!text) throw new Error("اكتب رسالة أولاً");
    // [CHATS v8.58.0] محادثة فردية: مسار إرسال مستقل ثم تسجيل فوري في السجل
    if (chatKind(jid) === "direct") {
      const quotedEntry = replyTo ? CL().getMessage(uid, jid, replyTo) : null;
      const out = await DmSend.sendDirectText({ uid, jid, text, quoted: quotedEntry?.raw || null });
      const saved = out.id ? CL().getMessage(uid, jid, out.id) : null;
      const pubSaved = saved ? Object.fromEntries(Object.entries(saved).filter(([k]) => k !== "raw")) : null;
      return {
        sent: true, jid, kind: "direct", quoted: Boolean(quotedEntry),
        message: pubSaved ? { ...pubSaved, time: new Date(pubSaved.ts).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Khartoum" }) } : null,
      };
    }
    const info = CL().groupInfo(uid, jid);
    const savedGroup = overviewGroupFor(uid, jid);
    const quotedEntry = replyTo ? CL().getMessage(uid, jid, replyTo) : null;
    const out = await webSendGroupMessage(
      uid,
      jid,
      text,
      requestedPhone || info.phoneNumber || savedGroup?.phoneNumber || "",
      {
        quoted: quotedEntry?.raw || null,
        chat: true,
        preferredSock: CL().sockFor(uid, jid),
      },
    );
    try {
      CL().recordMessage(uid, jid, {
        key: out?.key || { id: `local-${Date.now()}`, remoteJid: jid, fromMe: true },
        message: { conversation: text },
        messageTimestamp: Math.floor(Date.now() / 1000),
        pushName: "أنت",
      }, { sock: out?.sock || null, groupName: out?.groupName || savedGroup?.name || null });
    } catch { }
    const saved = out?.key?.id ? CL().getMessage(uid, jid, out.key.id) : null;
    const pubSaved = saved ? Object.fromEntries(Object.entries(saved).filter(([k]) => k !== "raw")) : null;
    return {
      sent: true, jid, quoted: Boolean(quotedEntry), phoneNumber: out.phoneNumber || null,
      message: pubSaved ? { ...pubSaved, time: new Date(pubSaved.ts).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Khartoum" }) } : null,
    };
  }));
  // [v8.50.0] مُحلّل جسم خام للوسائط (في الرام فقط — لا قرص، حد 16MB)
  function expressRaw(req, res, next) {
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > 16 * 1024 * 1024) { aborted = true; try { req.destroy(); } catch {} return; }
      chunks.push(c);
    });
    req.on("end", () => { if (aborted) return; req.body = Buffer.concat(chunks); next(); });
    req.on("error", () => { if (!aborted) next(); });
  }

  // [v8.54.0] إرسال صورة/فيديو/صوت/ملف من الويب آب (في الرام فقط — لا قرص)
  app.post("/api/wa/chat/send-media", expressRaw, guard(async (uid, req, res) => {
    const jid = canonChatJid(req.query?.jid);
    const kind = String(req.query?.kind || "image").toLowerCase();
    const caption = String(req.query?.caption || "").slice(0, 900);
    const replyTo = String(req.query?.replyTo || "").trim();
    const phoneNumber = String(req.query?.phoneNumber || "").trim();
    const fileName = String(req.headers["x-file-name"] || "").slice(0, 180);
    if (!isChatJid(jid)) throw new Error("معرّف المحادثة غير صالح");
    const buffer = req.body;
    if (!buffer?.length) throw new Error("لم يُرسل أي ملف");
    if (buffer.length > 16 * 1024 * 1024) throw new Error("الحجم أكبر من 16 ميجابايت");
    // [CHATS v8.58.0] وسائط المحادثة الفردية
    if (chatKind(jid) === "direct") {
      const out = await DmSend.sendDirectMedia({
        uid, jid, buffer, kind,
        caption,
        fileName,
        mime: String(req.headers["x-mime"] || ""),
      });
      return { sent: true, jid, kind: "direct", id: out.id || null };
    }
    const selected = await webResolveGroupSocket(uid, jid, phoneNumber, { preferredSock: CL().sockFor(uid, jid) });
    const sock = selected.sock;
    const quotedEntry = replyTo ? CL().getMessage(uid, jid, replyTo) : null;
    const quoted = quotedEntry?.raw ? { quoted: quotedEntry.raw } : undefined;
    const mime = String(req.headers["x-mime"] || "").trim();
    const isVoice = kind === "ptt" || kind === "voice" || mime.startsWith("audio/");
    const isVideo = kind === "video" || mime.startsWith("video/");
    const isImage = kind === "image" || mime.startsWith("image/");
    const isDocument = kind === "document" || (!isVoice && !isVideo && !isImage);
    const actualKind = isVoice ? (kind === "ptt" ? "ptt" : "audio") : isVideo ? "video" : isDocument ? "document" : "image";
    const payload = isVoice
      ? { audio: buffer, mimetype: mime || "audio/ogg; codecs=opus", ptt: kind === "ptt" }
      : isVideo
        ? { video: buffer, caption: caption || undefined, mimetype: mime || "video/mp4" }
        : isDocument
          ? { document: buffer, fileName: fileName || "ملف", caption: caption || undefined, mimetype: mime || "application/octet-stream" }
          : { image: buffer, caption: caption || undefined, mimetype: mime || "image/jpeg" };
    const out = await sock.sendMessage(jid, payload, quoted);
    const id = out?.key?.id || null;
    if (id) {
      try { voRam.setMedia(jid, id, buffer, { kind: actualKind, mimetype: mime || null }); } catch {}
      try {
        const message = isVoice
          ? { audioMessage: { mimetype: mime || "audio/ogg; codecs=opus", ptt: kind === "ptt" } }
          : isVideo
            ? { videoMessage: { mimetype: mime || "video/mp4", caption: caption || null, fileLength: buffer.length } }
            : isDocument
              ? { documentMessage: { mimetype: mime || "application/octet-stream", fileName: fileName || "ملف", caption: caption || null, fileLength: buffer.length } }
              : { imageMessage: { mimetype: mime || "image/jpeg", caption: caption || null, fileLength: buffer.length } };
        CL().recordMessage(uid, jid, {
          key: out.key,
          status: 1,
          message,
          messageTimestamp: Math.floor(Date.now() / 1000),
          pushName: "أنت",
        }, { sock, groupName: selected.group?.name || null });
      } catch {}
      const saved = CL().getMessage(uid, jid, id);
      const pubSaved = saved ? Object.fromEntries(Object.entries(saved).filter(([k]) => k !== "raw")) : null;
      res.json({ sent: true, jid, id, kind: actualKind, bytes: buffer.length, phoneNumber: selected.phoneNumber, message: pubSaved });
      return;
    }
    res.json({ sent: true, jid, id: null, kind: actualKind, bytes: buffer.length, phoneNumber: selected.phoneNumber, message: null });
  }));

  // [NO-DISK v8.54.0] بثّ الوسائط عند الطلب: من الرام → store قديم → تنزيل لحظي من واتساب
  async function fetchChatMedia(uid, jid, id) {
    jid = canonChatJid(jid);
    const entry = CL().getMessage(uid, jid, id);
    if (!entry) return { error: "الرسالة غير مسجّلة في سجل الويب آب — أعد فتح المجموعة بعد وصولها" };
    let buffer = voRam.getMedia(jid, id)?.buffer || null;
    const canonUid = (() => { try { return String(globalThis.__UID_CANON__?.(uid) || uid); } catch { return String(uid); } })();
    if (!buffer) {
      for (const candidate of [...new Set([String(uid), canonUid])]) {
        try { buffer = reactCopyStore.loadMedia(candidate, jid, id); } catch { }
        if (buffer?.length) break;
      }
    }
    if (!buffer) {
      try {
        const ram = voRam.getMessage(jid, id);
        const entryRaw = entry.raw?.message
          ? entry.raw
          : null;
        const entryClass = entryRaw ? CL().classifyMessage(entryRaw.message) : null;
        const ramRaw = ram?.message
          ? { key: ram.key || { id, remoteJid: jid }, message: ram.message }
          : null;
        // النسخة الموجودة في voRam قد تكون أغنى من stub سجل المحادثة؛
        // نفضّلها عندما تحمل عقدة وسائط كاملة أو عندما لا تحمل النسخة الأولى شيئاً.
        const raw = ramRaw && (!entryClass?.node || CL().classifyMessage(ramRaw.message)?.node)
          ? ramRaw
          : entryRaw;
        if (raw) {
          const cls = CL().classifyMessage(raw.message);
          let sock = CL().sockFor(uid, jid);
          if (!sock) { try { sock = (await webResolveGroupSocket(uid, jid, null)).sock; } catch { } }
          buffer = await reactCopyMod.downloadWithFallbacks(sock, null, { key: raw.key, message: raw.message, sourceJid: jid }, cls?.node);
          if (buffer?.length) voRam.setMedia(jid, id, buffer, { kind: entry.type, mimetype: entry.mimetype });
        }
      } catch { }
    }
    if (!buffer?.length) return { error: "تعذّر جلب الوسائط من واتساب — قد تكون انتهت أو لم تُنزَّل بعد", entry };
    return { buffer, entry };
  }

  app.get("/api/wa/chat/media", guard(async (uid, req, res) => {
    const jid = canonChatJid(req.query?.jid);
    const id = String(req.query?.id || "").trim();
    const out = await fetchChatMedia(uid, jid, id);
    if (out.error) { res.status(404).json({ error: out.error }); return; }
    const mime = out.entry?.mimetype || (out.entry?.type === "image" ? "image/jpeg" : out.entry?.type === "video" ? "video/mp4" : out.entry?.type === "audio" || out.entry?.type === "ptt" ? "audio/ogg" : "application/octet-stream");
    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Disposition", `${req.query?.dl === "1" ? "attachment" : "inline"}; filename="${encodeURIComponent(out.entry?.fileName || out.entry?.id || "media")}"`);
    res.setHeader("Cache-Control", "no-store");
    res.end(out.buffer);
  }));

  // زر «تنزيل» في الويب آب ⇒ يُرسل الوسيط إلى محادثة تيليجرام الخاصة بالمالك
  app.post("/api/wa/chat/to-telegram", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    const id = String(req.body?.id || "").trim();
    const out = await fetchChatMedia(uid, jid, id);
    if (out.error) throw new Error(out.error);
    const bridge = globalThis.__ALSMANU_TG__;
    if (!bridge?.sendMedia) throw new Error("جسر تيليجرام غير جاهز — أعد تشغيل البوت");
    const kind = out.entry?.viewOnce && (out.entry?.type === "image" || out.entry?.type === "video") ? out.entry.type : (out.entry?.type || "document");
    const caption = `📥 من الويب آب — «${out.entry?.name || ""}»${out.entry?.viewOnce ? " · 👁️ عرض مرة واحدة (بدون غلاف)" : ""}\n${new Date().toLocaleString("ar", { timeZone: "Africa/Khartoum" })}`;
    const res = await bridge.sendMedia(uid, out.buffer, kind === "ptt" ? "audio" : kind, caption, out.entry?.mimetype || null, out.entry?.fileName || null);
    if (!res?.ok) throw new Error((res?.errors || ["فشل الإرسال"]).slice(0, 2).join(" | "));
    return { sent: true, via: res.method, bytes: out.buffer.length };
  }));

  // 🩺 فحص ذاتي: يُثبت هل الرسائل تُسجَّل فعلاً وهل الصنبور يعمل
  app.get("/api/wa/chat/selftest", guard(async (uid) => {
    const store = CL();
    const chats = store.listChats(uid).slice(0, 10);
    const first = chats[0];
    return {
      sameModule: Boolean(globalThis.__CHATLOG__),
      chats: chats.map((c) => ({ jid: c.jid, name: c.name, count: c.count, lastTs: c.lastTs })),
      totalMessages: chats.reduce((n, c) => n + (c.count || 0), 0),
      sample: first ? store.listMessages(uid, first.jid, 5).map((m) => ({ id: m.id, type: m.type, viewOnce: m.viewOnce, text: (m.text || "").slice(0, 40), ts: m.ts })) : [],
      tap: typeof globalThis.__WA_TAP_STATS__ === "function" ? globalThis.__WA_TAP_STATS__() : null,
      live: (() => { try { liveAttach(); return { ...liveHub.snapshot(), attached: _liveAttached, canonUid: _liveCanonUid(uid), aliases: _liveOwnerIds() }; } catch { return null; } })(),
      receipts: (() => { try { return Receipts.stats_(); } catch { return null; } })(),
    };
  }));

  // ══════════ [CHATS v8.58.0] قسم «الشات»: كل من راسلك + إضافة برقم + اسم مخصّص ══════════
  // مصدر المحادثات = سجل الرسائل (يسجّل كل رسالة واردة تلقائياً)، ويضيف عليه
  // دفتر الجهات: اسم مخصّص، جهات مضافة يدوياً، وإخفاء محادثة بلا حذفها.
  const _chatPicCache = new Map(); // jid → { at, buffer, type }
  const CHAT_PIC_TTL = 10 * 60 * 1000;

  app.get("/api/wa/chats", guard(async (uid) => {
    const store = CL();
    // [CHATS v8.59.0] مصدر «متصل» الحقيقي هو سجل أرقام forward.mjs، لا سجل
    // المحادثة وحده (فارغ بعد إعادة التشغيل) ⇒ كانت النقطة الخضراء تكذب.
    const liveSockets = await (async () => {
      try {
        const mod = await import("./lib/chat-sockets.mjs");
        return await mod.forwardSockets(uid);
      } catch { return []; }
    })();
    const hasLive = (jid) => {
      try { if (DmSend.resolveDirectSock(uid, jid)) return true; } catch { }
      return liveSockets.some((entry) => Boolean(entry?.sock?.sendMessage));
    };
    const chats = (() => { try { return store.listChats(uid) || []; } catch { return []; } })();
    const book = Contacts.listContacts(uid);
    const bookMap = new Map(book.map((entry) => [entry.jid, entry]));
    const rows = [];
    const seen = new Set();
    for (const chat of chats) {
      const jid = canonChatJid(chat?.jid);
      // [CHATS v8.59.1] @lid معرّف فردي حقيقي — استبعاده كان يُخفي المرسلين
      if (!/@s\.whatsapp\.net$/i.test(jid) && !/@lid$/i.test(jid)) continue;
      seen.add(jid);
      const contact = bookMap.get(jid);
      if (contact?.hidden) continue;
      const last = (() => { try { return (store.listMessages(uid, jid, 1) || [])[0] || null; } catch { return null; } })();
      const number = Contacts.displayNumber(jid);
      rows.push({
        jid,
        kind: "direct",
        number,
        isLid: /@lid$/i.test(jid),
        name: contact?.name || last?.name || ("+" + number),
        customName: contact?.name || null,
        pushName: last?.name || null,
        manual: Boolean(contact?.manual),
        preview: last ? String(last.text || last.type || "") : "",
        fromMe: Boolean(last?.fromMe),
        lastTs: Number(last?.ts || chat?.lastTs || 0),
        count: Number(chat?.count || 0),
        hasLiveSocket: hasLive(jid),
      });
    }
    // جهات مضافة يدوياً بلا أي رسالة بعد
    for (const contact of book) {
      const jid = String(contact?.jid || "");
      if (seen.has(jid) || contact?.hidden) continue;
      if (!/@s\.whatsapp\.net$/i.test(jid) && !/@lid$/i.test(jid)) continue;
      const number = Contacts.displayNumber(jid);
      rows.push({
        jid, kind: "direct", number,
        name: contact.name || ("+" + number),
        customName: contact.name || null, pushName: null, manual: true,
        preview: "", fromMe: false, lastTs: 0, count: 0,
        hasLiveSocket: hasLive(jid),
      });
    }
    rows.sort((a, b) => Number(b.lastTs || 0) - Number(a.lastTs || 0));
    return { ok: true, chats: rows, total: rows.length };
  }));

  // إضافة شخص برقمه — يُنشئ محادثة فارغة قابلة للفتح والإرسال فوراً
  app.post("/api/wa/chats/add", parseJson, guard(async (uid, req) => {
    const phone = String(req.body?.phone || "").trim();
    const name = String(req.body?.name || "").trim();
    // [CHATS v8.59.1] قبل الإضافة نتأكد أن الرقم على واتساب فعلاً ونطبّعه
    // إلى صيغة واتساب (249… بلا + وبلا صفر). رقم غير مسجّل كان يُضاف كjid
    // صامت لا يُرسل إليه شيء ⇒ «أضفت الرقم ولا يصير شي».
    const verified = await (async () => {
      const normalized = Contacts.normalizePhone(phone);
      if (!/^\d{7,15}$/.test(normalized)) throw new Error("رقم غير صالح — اكتب الرقم مع رمز الدولة");
      let sock = null;
      try { sock = await DmSend.resolveDirectSockAsync(uid, `${normalized}@s.whatsapp.net`); } catch { sock = null; }
      // بعض الأرقام تُرسل بصيغة @lid؛ نحاول التحقق من الاثنين
      const candidates = [`${normalized}@s.whatsapp.net`];
      if (typeof sock?.onWhatsApp === "function") {
        try {
          const rows = await sock.onWhatsApp(...candidates);
          const hit = (rows || []).find((row) => row?.exists);
          if (hit?.jid) return { jid: canonChatJid(hit.jid), verified: true };
        } catch { }
      }
      try {
        if (sock?.onWhatsApp) {
          const rows = await sock.onWhatsApp(normalized);
          const hit = (rows || []).find((row) => row?.exists);
          if (hit?.jid) return { jid: canonChatJid(hit.jid), verified: true };
        }
      } catch { }
      return { jid: candidates[0], verified: false };
    })();
    const contact = Contacts.upsertContact(uid, verified.jid, { name, manual: true, hidden: false });
    const number = Contacts.displayNumber(contact.jid);
    return {
      ok: true,
      verified: verified.verified,
      message: verified.verified
        ? "تمت الإضافة ✅"
        : "أُضيف الرقم، لكن واتساب لم يؤكّد وجوده الآن — تأكد من رمز الدولة ثم أرسل أول رسالة",
      chat: {
        jid: contact.jid, kind: "direct", number,
        name: contact.name || ("+" + number),
        customName: contact.name || null, pushName: null, manual: true,
        preview: "", fromMe: false, lastTs: Date.now(), count: 0,
        hasLiveSocket: Boolean(DmSend.resolveDirectSock(uid, contact.jid)),
      },
    };
  }));

  // تغيير اسم الشخص/الجهة (اسم مخصّص يتقدّم على اسم واتساب)
  app.post("/api/wa/chats/name", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    if (!/@s\.whatsapp\.net$/i.test(jid) && !/@lid$/i.test(jid)) throw new Error("معرّف المحادثة غير صالح");
    const name = String(req.body?.name || "").trim();
    if (name.length > 60) throw new Error("الاسم أطول من 60 حرفاً");
    const contact = Contacts.setName(uid, jid, name);
    return { ok: true, jid, name: contact.name || null, number: Contacts.numberFromJid(jid) };
  }));

  // إخفاء محادثة من القائمة (لا يمسح الرسائل ولا يحجب الشخص)
  app.post("/api/wa/chats/hide", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    if (!/@s\.whatsapp\.net$/i.test(jid) && !/@lid$/i.test(jid)) throw new Error("معرّف المحادثة غير صالح");
    const hidden = req.body?.hidden !== false;
    Contacts.hideChat(uid, jid, hidden);
    return { ok: true, jid, hidden };
  }));

  // ملف الشخص: الاسم، الرقم، الاسم المخصّص، وحالة توفّر الصورة
  app.get("/api/wa/chats/profile", guard(async (uid, req) => {
    const jid = canonChatJid(req.query?.jid);
    if (!/@s\.whatsapp\.net$/i.test(jid) && !/@lid$/i.test(jid)) throw new Error("معرّف المحادثة غير صالح");
    const contact = Contacts.getContact(uid, jid);
    const last = (() => { try { return (CL().listMessages(uid, jid, 1) || [])[0] || null; } catch { return null; } })();
    const sock = DmSend.resolveDirectSock(uid, jid);
    let about = null;
    try {
      if (sock?.fetchStatus) {
        const status = await sock.fetchStatus(jid);
        about = status?.status || null;
      }
    } catch { }
    return {
      ok: true, jid, kind: "direct",
      number: Contacts.numberFromJid(jid),
      name: contact?.name || last?.name || ("+" + Contacts.numberFromJid(jid)),
      customName: contact?.name || null,
      pushName: last?.name || null,
      about,
      manual: Boolean(contact?.manual),
      hasLiveSocket: Boolean(sock),
      pictureUrl: `/api/wa/chats/pic?jid=${encodeURIComponent(jid)}&v=${Number(contact?.updatedAt || last?.ts || 0)}`,
      totalMessages: (() => { try { return (CL().listMessages(uid, jid, 150) || []).length; } catch { return 0; } })(),
    };
  }));

  // صورة بروفايل الشخص (تُجلب من واتساب وتُخدم من الخادم ⇒ تعمل داخل الويب آب)
  // [CHATS v8.59.0] الصورة الفردية كانت تُخزَّن بمفتاح uid|jid وهذا صحيح، لكن
  // تحميلها يتكرر عند كل فتح للقائمة. أضفنا also تحويل «الرقم» فقط ⇒ نفس المفتاح.
  app.get("/api/wa/chats/pic", async (req, res) => {
    try {
      const uid = resolveUid(req);
      if (!uid) { res.status(401).json({ error: "غير مصرح" }); return; }
      const jid = canonChatJid(req.query?.jid);
      if (!/@s\.whatsapp\.net$/i.test(jid) && !/@lid$/i.test(jid)) { res.status(400).json({ error: "معرّف غير صالح" }); return; }
      const cacheKey = uid + "|" + jid;
      const hit = _chatPicCache.get(cacheKey);
      if (hit && Date.now() - hit.at < CHAT_PIC_TTL) {
        res.setHeader("Content-Type", hit.type);
        res.setHeader("Cache-Control", "private, max-age=600");
        res.end(hit.buffer);
        return;
      }
      const sock = DmSend.resolveDirectSock(uid, jid);
      if (!sock) { res.status(404).json({ error: "واتساب غير متصل" }); return; }
      const pic = await MemberCard.memberPicture(sock, jid, jid);
      if (!pic?.buffer?.length) { res.status(404).json({ error: "لا توجد صورة" }); return; }
      if (_chatPicCache.size > 200) _chatPicCache.clear();
      _chatPicCache.set(cacheKey, { at: Date.now(), buffer: pic.buffer, type: pic.mimetype || "image/jpeg" });
      res.setHeader("Content-Type", pic.mimetype || "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=600");
      res.end(pic.buffer);
    } catch (error) {
      try { res.status(404).json({ error: String(error?.message || error) }); } catch { }
    }
  });

  // ══════════ [AUTO-JOIN v8.56.0] قسم الانضمام التلقائي: إعدادات + معالجة + سجل ══════════
  // المحرّك يعيش في services/wa-auto-join.mjs (سياسة + قرار + سجل)، وهذا القسم
  // يعرضه ويمرّر إليه السوكت الحيّ الذي التقطه البوت من رسالة واردة.
  app.get("/api/wa/auto-join/settings", guard(async (uid) => {
    return AutoJoinRT.snapshot(uid);
  }));

  app.post("/api/wa/auto-join/settings", parseJson, guard(async (uid, req) => {
    const body = req.body || {};
    const patch = {};
    if (body.enabled !== undefined) patch.enabled = body.enabled === true || body.enabled === "true";
    if (body.dailyLimit !== undefined) patch.dailyLimit = Number(body.dailyLimit) || 0;
    if (body.memberThreshold !== undefined) patch.memberThreshold = Number(body.memberThreshold) || 0;
    // ── [v8.98.8] 🔴 سبب «أحفظ فيرجع الحد للصفر» ──────────────────────────
    // الواجهة تُرسل `minMembers` (الحد الأدنى للأعضاء) — والمحرّك يدعمه تماماً
    // في normalizeAutoJoinSettings. لكن **هذا المسار لم يكن يقرأه** فكان يُسقطه
    // بصمت، فيعود الحقل إلى 0 (قيمته الافتراضية) عند كل حفظ.
    // هذا هو العطل الكلاسيكي: الحقل موجود في الواجهة والمحرّك، وغائب في الرابط.
    if (body.minMembers !== undefined) patch.minMembers = Number(body.minMembers) || 0;
    // [v8.98.8] نفس الثغرة في أسماء بديلة كانت تُهمل
    if (body.minMemberCount !== undefined && body.minMembers === undefined) patch.minMembers = Number(body.minMemberCount) || 0;
    if (body.dailyLimit !== undefined && Number(body.dailyLimit) < 0) patch.dailyLimit = 0;
    if (body.requireJoinRequest !== undefined) patch.requireJoinRequest = body.requireJoinRequest === true || body.requireJoinRequest === "true";
    if (body.notifyTelegram !== undefined) patch.notifyTelegram = body.notifyTelegram === true || body.notifyTelegram === "true";
    // [v8.98.8] 🎉 خيارات الترحيب (ميزة v8.98.8)
    if (body.welcomeEnabled !== undefined) patch.welcomeEnabled = body.welcomeEnabled === true || body.welcomeEnabled === "true";
    if (body.welcomeText !== undefined) patch.welcomeText = String(body.welcomeText || "").slice(0, 1000);
    if (body.welcomeCount !== undefined) patch.welcomeCount = Math.max(1, Math.min(200, Number(body.welcomeCount) || 50));
    if (body.welcomeDelayMs !== undefined) patch.welcomeDelayMs = Math.max(0, Math.min(2000, Number(body.welcomeDelayMs) || 0));
    AutoJoinRT.engine.saveAutoJoinSettings(uid, patch);
    return { ok: true, ...AutoJoinRT.snapshot(uid) };
  }));

  // «انضم الآن»: نص يحتوي رابط دعوة أو رمزاً مباشراً
  // ── [v8.98.8] 🎉 مسارات الترحيب المتكرر ──────────────────────────────────
  // إرسال تجريبي مباشر إلى مجموعة (للاختبار أو لطلب معلّق قُبل لاحقاً)
  app.post("/api/wa/auto-join/welcome/test", parseJson, guard(async (uid, req) => {
    const raw = String(req.body?.groupId || "").trim();
    const count = req.body?.count != null ? Number(req.body.count) : null;
    const text = req.body?.text != null ? String(req.body.text) : null;
    if (!raw) throw new Error("أرسل معرّف المجموعة (@g.us) أو رابط دعوة");

    // رابط دعوة ⇒ نحلّه أولاً (نفس منطق الإضافة)
    let gid = raw;
    if (!gid.endsWith("@g.us")) {
      const m = raw.match(new RegExp("chat[.]whatsapp[.]com/(?:invite/)?([A-Za-z0-9_-]{6,80})"));
      if (!m) throw new Error("معرّف غير صالح — الصق معرّفاً ينتهي بـ@g.us أو رابط دعوة");
      const info = await AutoJoinRT.engine.inspectInvite(
        AutoJoinRT.sockForUid ? AutoJoinRT.sockForUid(uid) : null, m[1]
      ).catch(() => null);
      if (info?.id) gid = info.id;
      else {
        // نجرب عبر محرك الانضمام للتحقق
        const pv = await AutoJoinRT.processNow({ uid, text: raw, welcome: false }).catch(() => null);
        const acc = pv?.accepted?.[0];
        if (acc?.jid) gid = acc.jid;
        else throw new Error("تعذّر تحويل الرابط إلى معرّف مجموعة — انضم إليها أولاً");
      }
    }

    const run = await AutoJoinRT.sendWelcomeNow({ uid, groupId: gid, count, text });
    return {
      ok: !!run.ok, sent: run.sent, failed: run.failed,
      error: run.error || null, stoppedEarly: !!run.stoppedEarly,
      groupId: gid, ...AutoJoinRT.snapshot(uid),
    };
  }));

  // آخر سجلات الترحيب
  app.get("/api/wa/auto-join/welcome/log", guard(async (uid) => {
    const s = AutoJoinRT.engine.getAutoJoinSettings(String(uid));
    return { log: Array.isArray(s.welcomeLog) ? s.welcomeLog.slice(-50).reverse() : [] };
  }));

  app.post("/api/wa/auto-join/process", parseJson, guard(async (uid, req) => {
    const raw = String(req.body?.text || req.body?.code || "").trim();
    if (!raw) throw new Error("ألصق رابط الدعوة أو رمزه أولاً");
    const text = /^[A-Za-z0-9_-]{6,80}$/.test(raw) ? ("chat.whatsapp.com/" + raw) : raw;
    const out = await AutoJoinRT.processNow({ uid, text });
    if (!out.ok) throw new Error(out.error || "تعذّر تنفيذ الانضمام");
    return { ok: true, accepted: out.accepted || [], skipped: out.skipped || [], failed: out.failed || [], ...AutoJoinRT.snapshot(uid) };
  }));

  app.get("/api/wa/auto-join/history", guard(async (uid, req) => {
    const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 200));
    const rows = AutoJoinRT.engine.getAutoJoinHistory(uid, { limit, status: String(req.query?.status || "") });
    const counts = { joined: 0, pending: 0, skipped: 0, failed: 0 };
    for (const row of AutoJoinRT.engine.getAutoJoinHistory(uid, { limit: 500 })) if (counts[row.status] !== undefined) counts[row.status] += 1;
    return { ok: true, rows, counts, total: rows.length };
  }));

  app.post("/api/wa/auto-join/history/clear", parseJson, guard(async (uid) => {
    return { ok: true, ...AutoJoinRT.engine.clearAutoJoinHistory(uid), ...AutoJoinRT.snapshot(uid) };
  }));

  // معاينة دعوة قبل الانضمام (عدد الأعضاء + هل تتطلب موافقة)
  app.get("/api/wa/auto-join/preview", guard(async (uid, req) => {
    const raw = String(req.query?.code || "").trim();
    if (!raw) throw new Error("رمز الدعوة مطلوب");
    const sock = AutoJoinRT.sockForUid(uid);
    if (!sock) throw new Error("واتساب غير متصل — لا يوجد سوكت حيّ بعد. أرسل رسالة واحدة من البوت لتثبيته.");
    const out = await AutoJoinRT.engine.inspectInvite(sock, raw);
    if (!out.ok) throw new Error(out.error || "تعذّر جلب معاينة الدعوة");
    return { ok: true, metadata: out.metadata, skip: AutoJoinRT.engine.joinSkipReason(AutoJoinRT.engine.getAutoJoinSettings(uid), out.metadata) };
  }));

  // [v8.49.0] تشخيص المصادقة: افتح /api/webapp/whoami?token=… لتعرف السبب بالضبط
  app.get("/api/webapp/whoami", (req, res) => {
    try {
      const raw = String(req.query?.token || req.headers?.["x-webapp-token"] || "");
      const uid = userForToken(raw);
      let open = true;
      try { open = webappOpenWithoutToken(); } catch {}
      res.json({
        ok: true,
        tokenPresent: Boolean(raw),
        tokenLength: raw.length,
        tokenValid: Boolean(uid),
        uid: uid || null,
        openWithoutToken: open,
        effectiveUid: resolveUid(req),
        isolation: "strict", // [v8.80.0] كل مستخدم يرى بياناته فقط
        hint: uid ? "التوكن صالح" : "التوكن غير معروف ⇒ مرفوض 401 (لا تُمنح هوية أحد بلا توكن)",
      });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  // تشخيص الرابط الموحّد — لا يعرض أي أساس محلي أو IP:PORT.
  app.get("/api/webapp/link", async (_req, res) => {
    const out = { ok: true, base: null, provider: null, verified: false, probe: null };
    try {
      const T = await import("./tunnel.mjs");
      out.provider = T.tunnelProvider?.() || null;
      out.base = webappBaseUrl();
      out.verified = Boolean(out.base && T.tunnelHealth?.().verified === true);
    } catch (e) { out.error = String(e?.message || e); }
    if (out.base && out.verified) {
      try {
        const t0 = Date.now();
        const r = await fetch(out.base + "/healthz", { signal: AbortSignal.timeout(8000) });
        const body = await r.json().catch(() => null);
        out.probe = { status: r.status, ok: body?.ok === true, ms: Date.now() - t0 };
        if (!r.ok || body?.ok !== true) { out.base = null; out.verified = false; }
      } catch (e) { out.base = null; out.verified = false; out.probe = { error: String(e?.message || e) }; }
    }
    res.json(out);
  });

  // [v8.53.0] تشخيص سجل المحادثة — يكشف فوراً إن كانت الرسائل تُخزَّن بمُعرّف آخر
  app.get("/api/wa/chat/debug", guard(async (uid, req) => {
    const jid = String(req.query?.jid || "").trim();
    const CLx = CL();
    const uids = CLx.listUids ? CLx.listUids() : [];
    const perUid = uids.map((u) => ({
      uid: String(u),
      isOwner: String(u) === String(uid),
      chats: CLx.listChats ? (CLx.listChats(u) || []).length : null,
      messages: jid ? (CLx.listMessages(u, jid, 5) || []).length : null,
      last: jid ? (CLx.listMessages(u, jid, 1)[0]?.text || null) : null,
    }));
    return {
      ok: true,
      jid: jid || null,
      requestedUid: String(uid),
      canonActive: typeof globalThis.__UID_CANON__ === "function",
      canonOfRequest: (() => { try { return String(globalThis.__UID_CANON__?.(uid) || uid); } catch { return null; } })(),
      ownerUid: globalThis.__OWNER_UID__ || null,
      tapInstalled: typeof globalThis.__WA_RAW_TAP__ === "function",
      uids: perUid,
      hint: perUid.length === 0
        ? "لا شيء مسجّل بعد — تأكد أن البوت متصل وأن رسالة وصلت بعد التشغيل"
        : "إذا كانت الرسائل تحت uid مختلف عن requestedUid فالمشكلة توحيد المُعرّف",
    };
  }));

  registerGroupWorldWebApp(app, parseJson, guard);

  console.log("[WEBAPP] ✅ واجهة إدارة التحويلات جاهزة على /webapp");
}

// ═══════════════════════════════════════════════════════════════════
// صفحة الويب — واجهة عربية RTL احترافية مناسبة للهاتف
// ═══════════════════════════════════════════════════════════════════
const HTML_PAGE = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#171331">
<title>لوحة البوت</title>
<script>window.__TG_READY__=0;</script>
<script async src="https://telegram.org/js/telegram-web-app.js" onload="window.__TG_READY__=1" onerror="window.__TG_READY__=1"></script>
<link rel="stylesheet" href="/auto-replies.css">
<script defer src="/sitegen-web.js"></script>
<script defer src="/member-manager.js" onload="if (typeof TAB !== 'undefined' && TAB === 'members') render()"></script>
<script defer src="/messages-web.js" onload="if (typeof TAB !== 'undefined' && TAB === 'messages') render()"></script>
<script defer src="/number-info-web.js?v=8.94.2"></script>
<script defer src="/my-msgs-web.js?v=8.94.2" onload="if (typeof TAB !== 'undefined' && TAB === 'mymsgs') render()"></script>
<script defer src="/ai-web.js" onload="if (typeof TAB !== 'undefined' && TAB === 'ai') render()"></script>
<script defer src="/status-web.js" onload="if (typeof TAB !== 'undefined' && TAB === 'status') render()"></script>
<script defer src="/auto-join-web.js?v=8.94.2" onload="if (typeof TAB !== 'undefined' && TAB === 'autoJoin') render()"></script>
<script defer src="/auto-replies.js" onload="if (typeof TAB !== 'undefined' && TAB === 'replies') render()"></script>
<style>
:root{
  --bg:#0a0e1a;--card:#141927;--card2:#1c2436;--line:#252e45;
  --txt:#eef2fa;--mut:#94a3c0;--acc:#34d399;--accD:#052e22;
  --ok:#34d399;--warn:#fbbf24;--del:#f87171;--r:16px;
}
*{margin:0;padding:0;box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{background:var(--bg);color:var(--txt);font-family:-apple-system,'Segoe UI',Tahoma,Arial,sans-serif;min-height:100%}
body{padding-bottom:88px;font-size:15px;line-height:1.5}
.hdr{position:sticky;top:0;z-index:20;background:rgba(10,14,26,.92);backdrop-filter:blur(12px);padding:16px 18px 10px;border-bottom:1px solid var(--line)}
.hdr h1{font-size:18px;font-weight:800;display:flex;align-items:center;gap:8px;letter-spacing:-.2px}
.hdr .sub{color:var(--mut);font-size:12.5px;margin-top:3px}
.dot{width:9px;height:9px;border-radius:50%;display:inline-block;flex-shrink:0}
.dot.on{background:var(--ok);box-shadow:0 0 0 3px rgba(52,211,153,.18)}
.dot.off{background:var(--del);box-shadow:0 0 0 3px rgba(248,113,113,.15)}
.srch{margin:14px 18px 0;position:relative}
.srch input{width:100%;background:var(--card);border:1.5px solid var(--line);border-radius:var(--r);padding:13px 44px 13px 14px;color:var(--txt);font-size:14.5px;outline:none;transition:border-color .18s}
.srch input::placeholder{color:#5b6a8a}
.srch input:focus{border-color:var(--acc)}
.srch .ic{position:absolute;right:15px;top:50%;transform:translateY(-50%);color:var(--mut);font-size:15px;pointer-events:none}
.container{padding:0 18px}
/* [AJ-OVERFLOW v8.61.0] أي قسم يعرض بيانات طويلة (روابط/أسماء) يجب ألا يوسّع الصفحة */
#view,#view>*{min-width:0;max-width:100%}
#view{overflow-x:clip}
#view table{max-width:100%}
#view td,#view th{overflow-wrap:anywhere}
#view pre,#view code{overflow-x:auto;max-width:100%}
.tabs{display:flex;gap:4px;margin:12px 18px 14px;background:var(--card);border-radius:var(--r);padding:4px;border:1px solid var(--line)}
.tab{flex:1;text-align:center;padding:10px 4px;border-radius:12px;color:var(--mut);font-size:13.5px;font-weight:700;cursor:pointer;transition:background .15s,color .15s;border:none;background:none}
.tab.act{background:var(--acc);color:var(--accD)}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:14px 15px;margin-bottom:10px;transition:border-color .15s}
.card:active{border-color:#31405f}
.row{display:flex;align-items:center;gap:13px}
.avatar{width:48px;height:48px;border-radius:14px;background:var(--card2);display:flex;align-items:center;justify-content:center;font-size:21px;flex-shrink:0;overflow:hidden;border:1px solid var(--line)}
.avatar img{width:100%;height:100%;object-fit:cover}
.grow{flex:1;min-width:0}
.nm{font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.1px}
.meta{color:var(--mut);font-size:12.5px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:5px}
.btn{border:none;border-radius:13px;padding:11px 16px;font-size:14px;font-weight:700;cursor:pointer;transition:opacity .15s,transform .1s;display:inline-flex;align-items:center;justify-content:center;gap:6px}
.btn:active{transform:scale(.97);opacity:.9}
.btn-p{background:var(--acc);color:var(--accD)}
.btn-s{background:var(--card2);color:var(--txt);border:1px solid var(--line)}
.btn-d{background:rgba(248,113,113,.12);color:var(--del)}
.btn-sm{padding:8px 13px;font-size:13px;border-radius:11px}
.btn-ic{width:42px;height:42px;padding:0;border-radius:13px;font-size:17px;flex-shrink:0}
.btn:disabled{opacity:.45;pointer-events:none}
.fab{position:fixed;bottom:18px;left:18px;right:18px;z-index:25}
.fab .btn{width:100%;padding:15px;font-size:15.5px;border-radius:var(--r);box-shadow:0 10px 30px rgba(52,211,153,.28)}
.empty{text-align:center;color:var(--mut);padding:52px 24px;font-size:14px;line-height:2}
.empty .big{font-size:44px;margin-bottom:10px;opacity:.85}
.sw{position:relative;width:48px;height:28px;flex-shrink:0}
.sw input{opacity:0;width:0;height:0}
.sw .sl{position:absolute;inset:0;background:var(--card2);border:1px solid var(--line);border-radius:28px;cursor:pointer;transition:background .18s,border-color .18s}
.sw .sl:before{content:"";position:absolute;width:20px;height:20px;right:3px;top:3px;background:var(--mut);border-radius:50%;transition:transform .18s,background .18s}
.sw input:checked+.sl{background:rgba(52,211,153,.22);border-color:var(--ok)}
.sw input:checked+.sl:before{background:var(--ok);transform:translateX(-19px)}
.sheet-bg{position:fixed;inset:0;background:rgba(4,7,14,.68);z-index:40;opacity:0;pointer-events:none;transition:opacity .22s}
.sheet-bg.open{opacity:1;pointer-events:auto}
.sheet{position:fixed;bottom:0;left:0;right:0;z-index:50;background:var(--card);border-radius:24px 24px 0 0;max-height:88vh;overflow-y:auto;transform:translateY(105%);transition:transform .28s cubic-bezier(.32,.9,.35,1);padding:10px 18px 28px;border-top:1px solid var(--line)}
.sheet.open{transform:translateY(0)}
.sheet .grip{width:42px;height:4.5px;background:var(--line);border-radius:4px;margin:8px auto 16px}
.sheet h2{font-size:17px;font-weight:800;margin-bottom:16px;letter-spacing:-.2px}
.fld{margin-bottom:15px}
.fld label{display:block;color:var(--mut);font-size:12.5px;margin-bottom:7px;font-weight:700}
.fld input[type=text]{width:100%;background:var(--card2);border:1.5px solid var(--line);border-radius:13px;padding:12px 14px;color:var(--txt);font-size:14.5px;outline:none;transition:border-color .18s}
.fld input[type=text]:focus{border-color:var(--acc)}
.fld textarea{width:100%;min-height:140px;resize:vertical;background:var(--card2);border:1.5px solid var(--line);border-radius:13px;padding:12px 14px;color:var(--txt);font:inherit;font-size:14.5px;outline:none;transition:border-color .18s}
.fld textarea:focus{border-color:var(--acc)}
.pick{max-height:230px;overflow-y:auto;background:var(--card2);border:1px solid var(--line);border-radius:13px}
.pick .it{display:flex;align-items:center;gap:11px;padding:12px 14px;border-bottom:1px solid var(--line);cursor:pointer;font-size:14px;transition:background .12s}
.pick .it:last-child{border-bottom:none}
.pick .it .chk{width:21px;height:21px;border-radius:7px;border:2px solid #37456a;display:flex;align-items:center;justify-content:center;font-size:12px;flex-shrink:0;color:transparent;transition:background .15s,border-color .15s}
.pick .it.sel .chk{background:var(--acc);border-color:var(--acc);color:var(--accD)}
.pick .it.sel{color:var(--acc);background:rgba(52,211,153,.06)}
.flags{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.flag{display:flex;align-items:center;gap:8px;background:var(--card2);border:1.5px solid var(--line);border-radius:13px;padding:11px 13px;font-size:13px;cursor:pointer;transition:border-color .15s,color .15s}
.flag.on{border-color:var(--acc);color:var(--acc);background:rgba(52,211,153,.06)}
.toast{position:fixed;bottom:98px;left:50%;transform:translateX(-50%) translateY(16px);background:#202b42;border:1px solid #31405f;color:var(--txt);padding:12px 20px;border-radius:14px;font-size:14px;z-index:99;opacity:0;transition:opacity .22s,transform .22s;max-width:88vw;text-align:center;box-shadow:0 10px 34px rgba(0,0,0,.5)}
.toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
.badge{font-size:11px;padding:3px 10px;border-radius:20px;font-weight:800}
.badge.on{background:rgba(52,211,153,.14);color:var(--ok)}
.badge.off{background:rgba(248,113,113,.12);color:var(--del)}
.prev{border:1.5px dashed var(--acc);background:rgba(52,211,153,.05)}
.spin{display:inline-block;width:15px;height:15px;border:2px solid rgba(148,163,192,.4);border-top-color:var(--acc);border-radius:50%;animation:sp .7s linear infinite;vertical-align:middle}
@keyframes sp{to{transform:rotate(360deg)}}
.group-message-toggle{display:flex;align-items:center;gap:9px;margin:12px 0;color:var(--txt);font-size:13px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:9px}
.chip{background:var(--card2);border:1px solid var(--line);border-radius:20px;padding:4px 11px;font-size:11.5px;color:var(--mut);font-weight:600}
.hide{display:none!important}
.sechead{display:flex;align-items:center;justify-content:space-between;margin:2px 0 12px;gap:10px}
.sechead .t{font-size:13.5px;font-weight:800;color:var(--mut)}
.cnt{display:inline-flex;align-items:center;gap:4px;background:var(--card2);border:1px solid var(--line);border-radius:20px;padding:2px 10px;font-size:11.5px;color:var(--mut);font-weight:700;flex-shrink:0}
.group-card{cursor:pointer}
.group-detail-block{background:var(--card2);border:1px solid var(--line);border-radius:14px;padding:13px;margin:0 0 12px}
.group-detail-title{font-size:13px;font-weight:800;margin-bottom:8px}
.group-detail-line{font-size:13px;color:var(--mut);line-height:1.8;overflow-wrap:anywhere}
.group-option{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-top:1px solid var(--line)}
.group-member-list{max-height:230px;overflow:auto}
.group-member{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--line);font-size:13px}
.group-invite-value{font-size:12px;color:var(--mut);overflow-wrap:anywhere;line-height:1.7;margin-top:8px}
.group-card:hover,.group-card:focus-visible{border-color:var(--acc);outline:none}
.auto-post-item{background:rgba(10,14,26,.45);border:1px solid var(--line);border-radius:13px;padding:12px;margin-top:9px}
.auto-post-actions{display:flex;flex-wrap:wrap;gap:7px;margin-top:10px}
.auto-post-actions .btn{flex:1 1 auto}
.auto-post-form{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}
.auto-post-preview{font-size:12px;line-height:1.8;overflow-wrap:anywhere;margin-top:8px;color:var(--mut)}
.auto-post-preview a{color:var(--acc);text-decoration:underline}
.auto-post-error{color:var(--del);font-size:12px;margin-top:6px;overflow-wrap:anywhere}

/* A calmer, brighter interface with comfortable touch targets. */
:root{--bg:#100f23;--card:#1d1a38;--card2:#272341;--line:#40395d;--txt:#f8f5ff;--mut:#b6aecf;--acc:#b8a1ff;--accD:#211546;--ok:#65e0bd;--r:18px}
html,body{background:var(--bg)}
body{background:radial-gradient(ellipse at 5% 0%,rgba(192,141,255,.18),transparent 28rem),radial-gradient(ellipse at 95% 26%,rgba(65,196,191,.09),transparent 30rem),var(--bg);background-attachment:fixed}
.hdr{background:rgba(25,20,48,.92);padding:15px 18px 12px;border-bottom:1px solid rgba(191,167,255,.18)}
.brandline{display:flex;align-items:center;gap:11px}.brandicon{display:grid;place-items:center;width:43px;height:43px;border-radius:15px;background:linear-gradient(135deg,#f1b3dc,#a894ff);color:#28153e;font-size:24px;box-shadow:0 8px 28px #9c75ef4d}
.brandeyebrow{font-size:11px;color:#d5b5ff;letter-spacing:.03em}.hdr h1{font-size:19px}.header-refresh{margin-inline-start:auto;border:1px solid var(--line);background:var(--card2);color:var(--txt);width:42px;height:42px;border-radius:14px;font-size:23px;cursor:pointer}
.srch input{box-shadow:0 10px 28px #06041722}.tabs{gap:5px;background:#1d1936;border-radius:18px}.tab{min-height:46px}.tab.act{background:linear-gradient(135deg,#c2aaff,#9f8df3);color:#241642;box-shadow:0 4px 15px #9679ef55}
.card{background:linear-gradient(135deg,#25203f,#1d1a36);box-shadow:0 10px 28px #08041336;transition:transform .18s,border-color .18s}.card:hover{border-color:#806fb5;transform:translateY(-2px)}
.btn{min-height:44px}.btn-p{background:linear-gradient(135deg,#d3b3ff,#a894ff);color:#211438}.btn-s{background:#302a4d}.fab{max-width:620px;margin:auto}.fab .btn{box-shadow:0 10px 30px #9470ef55}
.sheet{background:#1c1935;box-shadow:0 -18px 70px #05031099;scroll-behavior:smooth}.group-detail-block{background:#25213d;box-shadow:0 8px 22px #0603172b;scroll-margin-top:14px}.group-detail-title{color:#eee5ff}.auto-post-item{background:#1c1a34}
.group-shortcuts{display:flex;gap:8px;overflow-x:auto;padding:6px 0 14px;scrollbar-width:thin}.group-shortcuts button{flex:none;min-height:38px;padding:8px 12px;background:#373052;color:#e9e0ff;border:1px solid #5a4e80;border-radius:999px;font-size:12px;cursor:pointer}.group-shortcuts button:focus-visible,.btn:focus-visible,.tab:focus-visible{outline:3px solid #efc7ff;outline-offset:2px}
.group-description{white-space:pre-wrap}.group-detail-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:8px}
.fld select,.fld input[type=number]{width:100%;background:var(--card2);border:1.5px solid var(--line);border-radius:13px;padding:12px;color:var(--txt);font:inherit}
@media(min-width:760px){.hdr,.srch,.tabs,.container{padding-left:max(24px,calc((100% - 1000px)/2));padding-right:max(24px,calc((100% - 1000px)/2))}.srch,.tabs{margin-left:0;margin-right:0}.sheet{left:50%;right:auto;width:min(760px,96vw);transform:translate(-50%,105%)}.sheet.open{transform:translate(-50%,0)}}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{scroll-behavior:auto!important;animation-duration:.01ms!important;transition-duration:.01ms!important}}

.dash-card{text-align:right;color:var(--txt);cursor:pointer;font:inherit}.dash-card strong,.dash-card small{display:block}.dash-card small{margin-top:8px;opacity:.75}.msg-hero,.msg-links,.msg-actions{display:flex;gap:12px;flex-wrap:wrap;align-items:center;justify-content:space-between;margin:14px 0}.msg-grid,.msg-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:14px}.msg-panel{background:var(--card,#1c2536);border:1px solid #ffffff22;border-radius:16px;padding:16px;margin:12px 0}.msg-panel h2{font-size:18px}.msg-field,.msg-toggle{display:flex;gap:8px;margin:12px 0}.msg-field{flex-direction:column}.msg-field textarea,.msg-field input,.msg-field select{width:100%;padding:10px;background:#101827;color:#fff;border:1px solid #ffffff33;border-radius:9px}.msg-toggle{justify-content:space-between}.msg-toggle small,.msg-list-item small{display:block;opacity:.7}.msg-list-item{display:flex;justify-content:space-between;gap:10px;padding:10px;border-bottom:1px solid #ffffff22;overflow-wrap:anywhere}
.tabs{overflow-x:auto;overscroll-behavior-inline:contain;max-width:calc(100% - 36px);scrollbar-width:thin}.tab{flex:0 0 auto;white-space:nowrap;padding-inline:12px}@media(min-width:760px){.tabs{max-width:100%}}
.mm-summary,.mm-actions,.mm-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.mm-head{justify-content:space-between}.mm-summary span,.mm-status{padding:7px 10px;border-radius:999px;background:#ffffff12;font-size:12px}.mm-caution{line-height:1.7;color:#e7d3a4;font-size:12px}.mm-confirm{display:flex;gap:10px;align-items:center;margin:14px 0}.mm-row{display:flex;justify-content:space-between;gap:10px;padding:10px;border-bottom:1px solid #ffffff18;overflow-wrap:anywhere}.mm-search{width:100%;padding:10px;margin-top:12px;border-radius:10px;background:#111426;color:#fff;border:1px solid #ffffff33}.mm-job{padding:14px;margin:10px 0;border:1px solid #ffffff20;border-radius:14px}.mm-job progress{width:100%;margin:10px 0;accent-color:#bea6ff}.mm-job small{color:#bdb5d2}.mm-job p{font-size:12px;color:#e1cf9d}.mm-actions .btn{min-height:39px}
</style>
</head>
<body>
<div class="hdr">
  <div class="brandline"><span class="brandicon">✦</span><div><span class="brandeyebrow">لوحة البوت</span><h1>إدارة واتساب <span class="dot off" id="waDot"></span></h1></div><button class="header-refresh" type="button" onclick="load()" aria-label="تحديث البيانات">↻</button></div>
  <div class="sub" id="subTitle">جارٍ التحميل…</div>
</div>

<div class="srch">
  <input id="srchIn" type="text" placeholder="ابحث عن مجموعة أو قناة أو قاعدة…" autocomplete="off">
  <span class="ic">🔍</span>
</div>

<div class="tabs">
  <button class="tab" data-tab="dashboard">🏠 الرئيسية</button>
  <button class="tab act" data-tab="rules">📋 القواعد</button>
  <button class="tab" data-tab="channels">📺 القنوات</button>
  <button class="tab" data-tab="status">📸 الحالات</button>
  <button class="tab" data-tab="members">👥 مركز الأعضاء</button>
  <button class="tab" data-tab="groups">👥 المجموعات</button>
  <button class="tab" data-tab="chats">💬 الشات</button>
  <button class="tab" data-tab="replies">💬 الردود</button>
  <button class="tab" data-tab="ai">✦ الذكاء</button>
  <button class="tab" data-tab="messages">💬 الرسائل</button>
  <button class="tab" data-tab="mymsgs">📨 رسائلي</button>
  <button class="tab" data-tab="autoJoin">🔗 الانضمام التلقائي</button>
  <button class="tab" data-tab="sessions">🔗 ربط الجلسة</button>
</div>

<div class="container">
  <div id="chPreview" class="hide"></div>
  <div id="view"></div>
</div>

<div class="fab" id="fab">
  <button class="btn btn-p" onclick="openRuleSheet()">➕ قاعدة تحويل جديدة</button>
</div>

<div class="sheet-bg" id="sheetBg" onclick="closeSheet()"></div>
<div class="sheet" id="sheet"></div>
<div class="toast" id="toast"></div>

<style>
/* ═══ مركز المجموعات v8.54 — RTL / mobile-first ═══ */
.gg-shell{display:grid;gap:15px;padding-bottom:22px}
.gg-hero{position:relative;overflow:hidden;border:1px solid #ffffff18;border-radius:25px;padding:21px 20px;background:radial-gradient(120% 180% at 100% 0%,#2563eb35,transparent 48%),linear-gradient(135deg,#17243e,#12182a 58%,#211b3d);box-shadow:0 18px 42px #02061766}
.gg-hero:after{content:"";position:absolute;width:190px;height:190px;left:-75px;bottom:-110px;border-radius:50%;background:#34d39918;filter:blur(4px);pointer-events:none}
.gg-hero-content{position:relative;z-index:1;display:flex;align-items:flex-start;justify-content:space-between;gap:15px}
.gg-eyebrow{color:#93c5fd;font-size:11px;font-weight:800;letter-spacing:.35px;margin-bottom:5px}
.gg-hero h2{font-size:22px;line-height:1.25;letter-spacing:-.5px}
.gg-hero p{margin-top:7px;color:#b6c4dc;font-size:12.5px;max-width:560px}
.gg-connection{display:inline-flex;align-items:center;gap:7px;padding:8px 11px;border-radius:999px;background:#02061755;border:1px solid #ffffff1d;color:#dbeafe;font-size:11px;font-weight:800;white-space:nowrap}
.gg-connection .dot{width:8px;height:8px}
.gg-stats{position:relative;z-index:1;display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:18px}
.gg-stat{min-width:0;padding:10px 11px;border:1px solid #ffffff14;border-radius:15px;background:#ffffff0d}
.gg-stat b{display:block;font-size:18px;line-height:1.1;color:#f8fbff}
.gg-stat span{display:block;margin-top:4px;color:#9fb0cb;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gg-toolbar{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.gg-actions-main{display:flex;gap:8px;flex-wrap:wrap;flex:1}
.gg-pill{display:inline-flex;align-items:center;justify-content:center;gap:7px;border:1px solid #ffffff1b;background:linear-gradient(180deg,#ffffff14,#ffffff08);color:inherit;border-radius:13px;padding:10px 13px;font:inherit;font-size:12px;font-weight:800;cursor:pointer;transition:transform .15s,border-color .15s,box-shadow .15s;box-shadow:0 4px 14px #0000001f}
.gg-pill b{font-size:15px;line-height:1}
.gg-pill:hover{transform:translateY(-1px);border-color:#7dd3fc66;box-shadow:0 8px 20px #00000030}
.gg-pill:active{transform:translateY(0)}
.gg-pill.primary{background:linear-gradient(135deg,#34d399,#22c55e);color:#052e22;border-color:#6ee7b7;box-shadow:0 9px 22px #10b9812e}
.gg-pill:disabled{opacity:.55;pointer-events:none}
.gg-count{margin-inline-start:auto;color:#a9b8d0;font-size:12px;font-weight:700;white-space:nowrap}
.gg-filters{display:flex;gap:7px;overflow-x:auto;padding:1px 0 2px;scrollbar-width:none}
.gg-filters::-webkit-scrollbar{display:none}
.gg-filter{border:1px solid #ffffff18;background:#ffffff08;color:#9fb0cb;border-radius:999px;padding:8px 12px;font:inherit;font-size:11.5px;font-weight:800;white-space:nowrap;cursor:pointer}
.gg-filter.active{background:#2563eb2e;border-color:#60a5fa88;color:#dbeafe}
.gc-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,330px),1fr));gap:13px;align-items:start}
.gc-card{box-sizing:border-box;width:100%;max-width:540px;border-radius:22px;border:1px solid #ffffff18;background:linear-gradient(150deg,#ffffff0e,#ffffff05 60%,#0f172a66);overflow:hidden;transition:transform .2s,border-color .2s,box-shadow .2s;box-shadow:0 9px 25px #02061738}
.gc-card:hover{transform:translateY(-2px);border-color:#60a5fa55;box-shadow:0 17px 35px #00000042}
.gc-card.open{max-width:100%;border-color:#60a5faa8;box-shadow:0 17px 40px #00000052}
.gc-head{display:flex;align-items:center;gap:12px;padding:16px 16px 13px;cursor:pointer;user-select:none}
.gc-head:hover{background:#ffffff08}
.gc-pic{position:relative;width:54px;height:54px;border-radius:17px;overflow:hidden;display:grid;place-items:center;font-size:25px;background:linear-gradient(135deg,#1e3a5f,#31235b);border:1px solid #ffffff25;flex:0 0 auto;box-shadow:inset 0 1px 0 #ffffff22}
.gc-pic img{width:100%;height:100%;object-fit:cover;display:block}
.gc-meta{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.gc-name{font-size:14.5px;font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#f3f7ff}
.gc-sub{display:flex;align-items:center;gap:6px;min-width:0;color:#91a4c1;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gc-sub .gc-count{font-size:10.5px;font-weight:800;padding:2px 7px;border-radius:999px;background:#3b82f628;color:#bfdbfe;border:1px solid #3b82f64d;flex:0 0 auto}
.gc-status{display:inline-flex;align-items:center;gap:4px;color:#86efac;font-weight:800}
.gc-status.off{color:#fca5a5}
.gc-status i{width:6px;height:6px;border-radius:50%;background:#34d399;display:inline-block}
.gc-status.off i{background:#f87171}
.gc-head-actions{display:flex;align-items:center;gap:5px;flex:0 0 auto}
.gc-pin,.gc-caret{width:31px;height:31px;display:grid;place-items:center;border-radius:10px;border:1px solid #ffffff14;background:#ffffff08;color:#9fb0cb;font-size:15px;cursor:pointer}
.gc-pin.on{color:#fcd34d;background:#f59e0b1c;border-color:#f59e0b55}
.gc-caret{border:0;background:transparent;font-size:20px;opacity:.55;transition:transform .22s ease}
.gc-card.open .gc-caret{transform:rotate(180deg);opacity:.95}
.gc-body{max-height:0;overflow:hidden;transition:max-height .3s ease;border-top:1px solid transparent}
.gc-card.open .gc-body{max-height:260px;border-color:#ffffff14}
.gc-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:13px 15px 15px}
.gc-act{display:flex;align-items:center;justify-content:center;gap:6px;min-height:39px;border:1px solid #ffffff1c;background:linear-gradient(180deg,#ffffff14,#ffffff07);color:#dbeafe;border-radius:12px;padding:8px 9px;font:inherit;font-size:11.5px;font-weight:800;cursor:pointer;transition:transform .14s,border-color .14s,background .14s}
.gc-act:hover{transform:translateY(-1px);border-color:#7dd3fc77;background:#1e3a5f66}
.gc-act.chat{color:#a7f3d0;border-color:#34d39955;background:#064e3b33}
.gc-act.manage{color:#bfdbfe;border-color:#60a5fa55}
.gg-error{display:flex;align-items:flex-start;gap:10px;padding:14px 15px;border:1px solid #f8717144;border-radius:17px;background:#7f1d1d22;color:#fecaca;font-size:13px;line-height:1.7}
.gg-error b{font-size:21px;line-height:1}
.gg-skeleton{height:112px;border-radius:20px;background:linear-gradient(90deg,#ffffff07 25%,#ffffff14 40%,#ffffff07 65%);background-size:300% 100%;animation:gg-shimmer 1.4s infinite}
@keyframes gg-shimmer{to{background-position:-300% 0}}
@media(max-width:560px){.gg-hero{padding:18px 15px;border-radius:21px}.gg-hero h2{font-size:19px}.gg-hero-content{gap:8px}.gg-connection{padding:7px 8px;font-size:10px}.gg-stats{margin-top:14px}.gc-head{padding:14px 13px 12px}.gc-pic{width:48px;height:48px;font-size:22px}.gc-actions{grid-template-columns:1fr 1fr;padding:11px 12px 13px}.gc-act{font-size:10.5px;padding-inline:6px}}
@media(min-width:900px){.gg-shell{max-width:1060px;margin:0 auto}.gc-list{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style>
<script src="/groups-guard-web.js"></script>
<script src="/ai-card-web.js"></script>
<script src="/commands-web.js"></script>
<script>
const TG = window.Telegram?.WebApp;
if (TG) { try { TG.ready(); TG.expand(); } catch(e){} }

const qs = new URLSearchParams(location.search);
const TOKEN = qs.get("token") || localStorage.getItem("fw_token") || "";
if (qs.get("token")) localStorage.setItem("fw_token", qs.get("token"));

let ST = { numbers:[], channels:[], groups:[], rules:[], waConnected:false };
let TAB = ["dashboard","messages","groups","chats","members","replies","channels","ai","mymsgs","autoJoin","status","sessions"].includes(qs.get("section")) ? qs.get("section") : "rules";
let Q = "";
let GROUP_FILTER = "all";
let GROUPS_LOADING = false;
let GROUPS_ERROR = "";
const picCache = {};

function api(path, body){
  // [v8.98.9] ⏱ مهلة صارمة: كان fetch بلا مهلة إطلاقاً. إن علّق السيرفر
  // على أي نقطة تُصبح الواجهة عالقة على «جارٍ التحميل» للأبد بلا أي رسالة.
  // الآن بعد 20 ثانية نُطلق استثناءً صريحاً يُظهر السبب ويُعلّق زر الإعادة.
  const _ctrl = new AbortController();
  const _timer = setTimeout(()=>_ctrl.abort(), 20000);
  const opt = body
    ? { method:"POST", headers:{ "Content-Type":"application/json", "x-webapp-token":TOKEN }, body: JSON.stringify(body), signal:_ctrl.signal }
    : { headers:{ "x-webapp-token":TOKEN }, signal:_ctrl.signal };
  return fetch(path, opt).then(async r => {
    clearTimeout(_timer);
    const txt = await r.text();
    let j = {};
    try { j = JSON.parse(txt); } catch {}
    if (!r.ok) {
      // [v8.49.0] نُظهر السبب الحقيقي (حالة HTTP + نص السيرفر) بدل «تأكد من فتح الرابط»
      const why = j.error || (txt ? txt.slice(0, 120) : "بلا محتوى");
      const e = new Error(why + " — HTTP " + r.status);
      e.status = r.status;
      throw e;
    }
    return j;
  }).catch(e => {
    clearTimeout(_timer);
    throw e.name === "AbortError" ? new Error("انتهت المهلة (20 ثانية) — السيرفر لم يستجب") : e;
  });
}
// ── [v8.98.6] ⏱ api بنَفس مهلة (AbortController) ────────────────────────────
// سبب «بضغط إضافة بنتظر زي 5 دقايق»: fetch كان بلا مهلة إطلاقاً. إذا علّق
// واتساب على نداء newsletterMetadata، يبقى المتصفح منتظراً بلا حد.
// الآن: كل طلب له سقف زمني، ورسالة صريحة عند التجاوز بدل التعليق الصامت.
async function apiT(path, body, ms){
  const ctrl = new AbortController();
  const limit = Number(ms) || 20000;
  const timer = setTimeout(() => ctrl.abort(), limit);
  const opt = body
    ? { method:"POST", headers:{ "Content-Type":"application/json", "x-webapp-token":TOKEN }, body: JSON.stringify(body), signal: ctrl.signal }
    : { headers:{ "x-webapp-token":TOKEN }, signal: ctrl.signal };
  try {
    const r = await fetch(path, opt);
    const txt = await r.text();
    let j = {};
    try { j = JSON.parse(txt); } catch {}
    if (!r.ok) {
      const why = j.error || (txt ? txt.slice(0, 160) : "بلا محتوى");
      const e = new Error(why + " — HTTP " + r.status);
      e.status = r.status;
      throw e;
    }
    return j;
  } catch (err) {
    if (err && (err.name === "AbortError" || err.code === 20)) {
      throw new Error("انتهت المهلة (" + Math.round(limit/1000) + "ث) — واتساب لم يستجب. أعد المحاولة أو تأكد أن الرقم متصل");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function toast(msg){
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(()=>t.classList.remove("show"), 2600);
}
function esc(s){ return String(s??"").replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function nameOf(id){
  const all = [...ST.channels, ...ST.groups];
  const f = all.find(x=>x.id===id);
  if (f) return f.name;
  if (String(id).endsWith("@s.whatsapp.net")) return "👤 +" + String(id).split("@")[0];
  return String(id).split("@")[0].slice(-8) + "…";
}
function isChannelJid(id){ return String(id).endsWith("@newsletter"); }

async function load(){
  try {
    ST = await api("/api/fw/overview");
    GROUPS_ERROR = "";
    document.getElementById("waDot").className = "dot " + (ST.waConnected ? "on" : "off");
    document.getElementById("subTitle").textContent =
      (ST.waConnected ? "واتساب متصل" : "واتساب غير متصل") +
      " · " + ST.rules.length + " قاعدة · " + ST.channels.length + " قناة · " + ST.groups.length + " مجموعة";
    // لا نعيد رسم الأقسام التي تحتوي نماذج يحررها المستخدم؛ إعادة الرسم التلقائي
    // كل 30 ثانية كانت تمسح مدخلات «رسائلي» وخصوصاً إعدادات النسخ بالتفاعل.
    if(!((TAB === "messages" && document.getElementById("messagesForm")) || TAB === "members" || TAB === "status" || (TAB === "mymsgs" && document.querySelector("#view .mm"))))render();
  } catch(e){
    document.getElementById("subTitle").textContent = "⚠️ " + e.message;
    if (TAB === "groups") { GROUPS_ERROR = e.message || "تعذّر تحميل المجموعات"; render(); }
    else if (TAB === "mymsgs" && document.querySelector("#view .mm")) {
      // إبقاء مدخلات «رسائلي» كما هي حتى عند فشل تحديث الملخص العام مؤقتاً.
    } else if (TAB === "replies" || TAB === "ai" || TAB === "mymsgs" || TAB === "messages" || TAB === "members" || TAB === "status") render();
    else document.getElementById("view").innerHTML = '<div class="empty"><div class="big">🔒</div>' + esc(e.message) + '<br>افتح الرابط من داخل البوت مجدداً.</div>';
  }
}

// ─── بحث موحّد: أسماء محلية + روابط قنوات واتساب ─────────────────
let srchTimer = null;
document.getElementById("srchIn").addEventListener("input", (e)=>{
  Q = e.target.value.trim();
  clearTimeout(srchTimer);
  const looksLikeChannel = Q.includes("whatsapp.com/channel/") || Q.endsWith("@newsletter");
  if (looksLikeChannel && TAB === "channels") {
    srchTimer = setTimeout(()=>previewChannel(Q), 450);
  } else {
    document.getElementById("chPreview").classList.add("hide");
    // البحث العام لا يعيد رسم «رسائلي» أثناء الكتابة؛ حتى لا تُفقد
    // القيم غير المحفوظة في بطاقة نسخ بالتفاعل.
    if(TAB==="chats"){ if(window.ChatsUI&&window.ChatsUI.setFilter) window.ChatsUI.setFilter(Q); }
    else if(TAB!=="messages" && TAB!=="members" && !(TAB==="mymsgs" && document.querySelector("#view .mm")))render();
  }
});

async function previewChannel(input){
  const box = document.getElementById("chPreview");
  box.classList.remove("hide");
  box.innerHTML = '<div class="card prev"><div class="row"><span class="spin"></span><span style="color:var(--mut);font-size:14px">جارٍ جلب معلومات القناة من واتساب…</span></div></div>';
  try {
    const p = await api("/api/fw/channel/preview", { input });
    const subs = p.subscribers ? Number(p.subscribers).toLocaleString("ar") + " مشترك" : "";
    box.innerHTML =
      '<div class="card prev"><div class="row">' +
      '<div class="avatar">' + (p.picture ? '<img src="'+esc(linkWithToken(p.picture))+'" alt="" onerror="this.remove()">' : "📺") + '</div>' +
      '<div class="grow"><div class="nm">' + esc(p.name) + (p.verified ? " ✅" : "") + '</div>' +
      '<div class="meta">' + esc(subs) + (p.description ? " · " + esc(p.description.slice(0,60)) : "") + '</div></div>' +
      (p.alreadySaved
        ? '<span class="badge on">محفوظة ✓</span>'
        : '<button class="btn btn-p btn-ic" title="إضافة ومتابعة" onclick="addChannel(&quot;' + esc(JSON.stringify({id:p.id,name:p.name,picture:p.picture||null,subscribers:p.subscribers||null,inviteCode:p.inviteCode||null,slug:p.slug||null})).replace(/"/g,'&quot;') + '&quot;)">+</button>') +
      '</div></div>';
  } catch(e){
    box.innerHTML = '<div class="card prev"><div class="meta">❌ ' + esc(e.message) + '</div></div>';
  }
}

// [FORWARD-V2 v8.81.0] فحص رابط قناة من صندوق الإضافة
async function previewChannelUrl(){
  const box = document.getElementById("chPreview");
  const input = (document.getElementById("chUrl")?.value || "").trim();
  if (!input) return toast("⚠️ الصق رابط القناة أولاً");
  box.classList.remove("hide");
  box.innerHTML = '<div class="card prev"><div class="row"><span class="spin"></span>' +
    '<span style="color:var(--mut);font-size:14px">جارٍ فحص القناة…</span></div></div>';
  try {
    const p = await api("/api/fw/channel/preview", { input });
    const subs = p.subscribers ? Number(p.subscribers).toLocaleString("ar") + " مشترك" : "";
    box.innerHTML =
      '<div class="card prev"><div class="row">' +
      '<div class="avatar">' + (p.picture ? '<img src="'+esc(linkWithToken(p.picture))+'" alt="" onerror="this.remove()">' : "📺") + '</div>' +
      '<div class="grow"><div class="nm">' + esc(p.name) + (p.verified ? " ✅" : "") + '</div>' +
      '<div class="meta">' + esc(subs) + (p.description ? " · " + esc(String(p.description).slice(0,60)) : "") + '</div></div>' +
      (p.alreadySaved
        ? '<span class="badge on">محفوظة ✓</span>'
        : '<button class="btn btn-p" onclick="addChannelNow()">➕ إضافة</button>') +
      '</div></div>';
    window.__chPending = input;
    window.__chPreview = { input, id: p.id, name: p.name, picture: p.picture || null, subscribers: p.subscribers || null, inviteCode: p.inviteCode || null, slug: p.slug || null };
  } catch(e){
    box.innerHTML = '<div class="card prev"><div class="meta">❌ ' + esc(e.message) + '</div></div>';
  }
}
async function addChannelNow(){
  const input = window.__chPending || (document.getElementById("chUrl")?.value || "").trim();
  if (!input) return toast("⚠️ لا يوجد رابط");
  try {
    const pic = (window.__chPreview && window.__chPreview.input === input) ? window.__chPreview : null;
    const r = await api("/api/fw/channel/add", pic
      ? { id: pic.id, name: pic.name, picture: pic.picture || null, subscribers: pic.subscribers || null, inviteCode: pic.inviteCode || null, slug: pic.slug || null }
      : { input });
    toast(r.already ? "ℹ️ القناة محفوظة بالفعل" : "✅ تمت إضافة القناة: " + (r.name || ""));
    const el = document.getElementById("chUrl"); if (el) el.value = "";
    const pv = document.getElementById("chPreview"); if (pv) pv.classList.add("hide");
    Q = ""; const si = document.getElementById("srchIn"); if (si) si.value = "";
    await load();
  } catch(e){ toast("❌ " + e.message); }
}

async function addChannel(jsonStr){
  try {
    const ch = JSON.parse(jsonStr);
    await api("/api/fw/channel/add", ch);
    toast("✅ تمت إضافة القناة: " + (ch.name || ""));
    const si = document.getElementById("srchIn"); if (si) si.value = "";
    Q = "";
    const pv = document.getElementById("chPreview"); if (pv) pv.classList.add("hide");
    await load();
  } catch(e){ toast("❌ " + e.message); }
}

// ─── التبويبات ──────────────────────────────────────────────────
function selectTab(tab, shouldRender=true){
  TAB = ["dashboard", "messages", "groups", "chats", "members", "channels", "replies", "ai", "mymsgs", "autoJoin", "status", "sessions"].includes(tab) ? tab : "rules";
  document.querySelectorAll(".tab").forEach(t=>t.classList.toggle("act", t.dataset.tab===TAB));
  document.getElementById("fab").style.display = TAB==="rules" ? "" : "none";
  document.getElementById("srchIn").placeholder = TAB==="chats" ? "ابحث باسم الشخص أو رقمه…" : TAB==="groups"
    ? "ابحث باسم المجموعة أو معرّفها…"
    : TAB==="channels" ? "ابحث بالاسم… أو الصق رابط قناة واتساب" : TAB==="replies" ? "ابحث عن رد أو مفتاح…" : TAB==="ai" ? "ابحث عن نموذج أو رقم…" : TAB==="mymsgs" ? "ابحث عن ميزة…" : "ابحث باسم القاعدة…";
  const title = document.querySelector(".hdr h1");
  if (title?.firstChild) title.firstChild.nodeValue = TAB==="status" ? "📸 الحالات " : TAB==="groups" ? "👥 إدارة المجموعات " : TAB==="chats" ? "💬 الشات " : TAB==="replies" ? "💬 الردود التلقائية " : TAB==="ai" ? "✦ الذكاء الاصطناعي " : TAB==="mymsgs" ? "📨 رسائلي " : TAB==="autoJoin" ? "🔗 الانضمام التلقائي " : "📡 إدارة التحويلات ";
  if (shouldRender) render();
}

document.querySelectorAll(".tab").forEach(t=>{
  t.addEventListener("click", ()=>{
    selectTab(t.dataset.tab);
  });
});
selectTab(TAB, false);

function nrmSearch(value){
  return String(value==null?"":value)
    .replace(/[\u064B-\u0652\u0670\u0640\u06D6-\u06ED]/g,"")
    .replace(/[\u0622\u0623\u0625\u0671]/g,"\u0627")
    .replace(/\u0649/g,"\u064A").replace(/\u0629/g,"\u0647")
    .replace(/[\u0624\u0626]/g,"\u0648")
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g,"")
    .replace(/\u0640+/g,"")
    .replace(/\s+/g," ")
    .trim()
    .toLowerCase();
}

function filt(arr){
  if (!Q || Q.includes("whatsapp.com/") || Q.endsWith("@newsletter")) return arr;
  const q = nrmSearch(Q);
  if (!q) return arr;
  const compact = q.replace(/\s+/g,"");
  return arr.filter(x => {
    const name = nrmSearch(x.name);
    const id = nrmSearch(x.id);
    return name.includes(q) || id.includes(q) || name.replace(/\s+/g,"").includes(compact);
  });
}

function render(){
  const v = document.getElementById("view");
  if (TAB === "status") return window.StatusUI ? window.StatusUI.render(v) : (v.innerHTML='<div class="empty">جارٍ تحميل الحالات…</div>');
  if (TAB === "members") return window.MemberManagerUI ? window.MemberManagerUI.render(v) : (v.innerHTML='<div class="empty">جارٍ تحميل مركز الأعضاء…</div>');
  if (TAB === "dashboard") return renderDashboard(v);
  if (TAB === "rules") return renderRules(v);
  if (TAB === "channels") return renderChannels(v);
  if (TAB === "messages") return window.MessagesUI ? window.MessagesUI.render(v) : (v.innerHTML = '<div class="empty">جارٍ تحميل الرسائل…</div>');
  if (TAB === "mymsgs") return window.MyMsgsUI ? window.MyMsgsUI.render(v, Q) : (v.innerHTML = '<div class="empty">جارٍ تحميل رسائلي…</div>');
  if (TAB === "ai") return window.AiUI ? window.AiUI.render(v, Q) : (v.innerHTML = '<div class="empty">جارٍ تحميل قسم الذكاء…</div>');
  if (TAB === "replies") return window.RepliesUI ? window.RepliesUI.render(v, Q) : (v.innerHTML = '<div class="empty">جارٍ تحميل قسم الردود…</div>');
  if (TAB === "autoJoin") return window.AutoJoinUI ? window.AutoJoinUI.render(v) : (v.innerHTML = '<div class="empty">جارٍ تحميل الانضمام التلقائي…</div>');
  if (TAB === "sessions") return window.SessionUI ? window.SessionUI.render(v) : (v.innerHTML = '<div class="empty">جارٍ تحميل قسم الجلسات…</div>');
  if (TAB === "chats") return window.ChatsUI ? window.ChatsUI.render(v) : (v.innerHTML = '<div class="empty">جارٍ تحميل قسم الشات…</div>');
  renderGroups(v);
}

function renderDashboard(v){
 const active=ST.rules.filter(r=>r.isActive!==false && r.enabled!==false).length;
 const entries=[['rules','📋 قواعد التحويل',ST.rules.length+' قاعدة · '+active+' مفعلة تقريباً'],['channels','📺 القنوات',ST.channels.length+' قناة'],['groups','👥 المجموعات',ST.groups.length+' مجموعة'],['members','👥 مركز الأعضاء','القوائم والمهام'],['replies','💬 الردود التلقائية','إدارة الردود'],['messages','✉️ الرسائل','الإعدادات والإرسال الجماعي'],['mymsgs','📨 رسائلي','ميزات الرقم'],['ai','✦ الذكاء','النماذج والإعدادات']];
 const q=Q.trim().toLowerCase(), visible=entries.filter(x=>!q||x.slice(1).join(' ').toLowerCase().includes(q));
 v.innerHTML='<div class="msg-hero"><div><h2>لوحة التحكم</h2><p>حالة واتساب: '+(ST.waConnected?'متصل':'غير متصل')+' · ملخص البيانات المحمّلة</p></div><button class="btn btn-s" onclick="load()">↻ تحديث</button></div><div class="msg-grid">'+visible.map(x=>'<button type="button" class="msg-panel dash-card" data-go="'+x[0]+'"><strong>'+esc(x[1])+'</strong><small>'+esc(x[2])+'</small></button>').join('')+'</div>'+(visible.length?'':'<div class="empty">لا توجد أقسام مطابقة</div>');
 v.querySelectorAll('[data-go]').forEach(button=>button.addEventListener('click',()=>{Q='';document.getElementById('srchIn').value='';selectTab(button.dataset.go)}));
}

// ─── القواعد ────────────────────────────────────────────────────
function renderRules(v){
  const rules = !Q ? ST.rules : ST.rules.filter(r => (r.name||"").toLowerCase().includes(Q.toLowerCase()));
  // [FORWARD-V2 v8.81.0] ملخص حيّ أعلى القائمة
  const st = window.__fwStats || { rules: [], total: { sent: 0, skipped: 0, failed: 0 }, active: 0 };
  const statOf = (id) => (st.rules || []).find(x => x.id === id) || {};
  const active = ST.rules.filter(r => r.isActive !== false && r.enabled !== false).length;

  if (!ST.rules.length) {
    v.innerHTML =
      '<div class="empty"><div class="big">📋</div>' +
      'لا توجد قواعد تحويل بعد<br><br>' +
      '<button class="btn btn-p" onclick="openRuleSheet()">➕ أنشئ أول قاعدة</button>' +
      '<div class="meta" style="margin-top:14px;line-height:1.8">' +
      'القاعدة = مصدر (مجموعة أو قناة) ← وجهة.<br>' +
      'يمكنك اختيار <b>عدة مصادر</b> في نفس القاعدة، وعدة قواعد في نفس الوقت.</div></div>';
    return;
  }

  v.innerHTML =
    // ملخص
    '<div class="card" style="margin-bottom:12px">' +
      '<div class="row" style="gap:14px;flex-wrap:wrap">' +
        '<div class="grow"><div class="nm">📊 ' + active + ' قاعدة مفعّلة من ' + ST.rules.length + '</div>' +
        '<div class="meta">✅ ' + (st.total?.sent || 0) + ' محوَّلة · ⏭️ ' + (st.total?.skipped || 0) + ' متخطّاة · ❌ ' + (st.total?.failed || 0) + ' فاشلة</div></div>' +
        '<button class="btn btn-p" onclick="openRuleSheet()">➕ قاعدة جديدة</button>' +
      '</div>' +
    '</div>' +

    rules.map(r => {
      const s = statOf(r.id);
      const on = (r.isActive !== false && r.enabled !== false);
      const last = s.lastAt ? new Date(s.lastAt).toLocaleString("ar", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "لم تُنفَّذ بعد";
      return '<div class="card"><div class="row">' +
        '<div class="grow" onclick="openRuleSheet(&quot;'+esc(r.id)+'&quot;)" style="cursor:pointer">' +
        '<div class="nm">' + esc(r.name) + (on ? "" : ' <span class="chip">⏸ موقوفة</span>') + '</div>' +
        '<div class="meta">📥 ' + (r.sources || []).length + ' مصدر ← 📤 ' + esc(nameOf(r.destination)) +
        (r.sourceNumber ? ' · 📱 ' + esc(r.sourceNumber) : "") + '</div>' +
        '<div class="meta" style="margin-top:4px">' +
          '✅ ' + (s.sent||0) + ' · ⏭️ ' + (s.skipped||0) + ' · ❌ ' + (s.failed||0) +
          ' · 🕒 ' + esc(last) +
        '</div>' +
        (s.lastError ? '<div class="meta" style="color:#f87171;margin-top:2px">⚠️ ' + esc(String(s.lastError).slice(0,70)) + '</div>' : "") +
        '<div class="chips">' +
        (r.blockLinks?'<span class="chip">🚫 روابط</span>':"") +
        (r.blockImages?'<span class="chip">🚫 صور</span>':"") +
        (r.blockVideos?'<span class="chip">🚫 فيديو</span>':"") +
        (r.blockAudios?'<span class="chip">🚫 صوت</span>':"") +
        (r.noForward?'<span class="chip">↩️ بدون علامة</span>':"") +
        '</div></div>' +
        '<div style="display:flex;flex-direction:column;gap:6px;align-items:center">' +
          '<label class="sw"><input type="checkbox" ' + (on ? "checked" : "") +
            ' onchange="toggleRule(&quot;'+r.id+'&quot;,this.checked)"><span class="sl"></span></label>' +
          '<button class="btn btn-ic" onclick="cloneRule(&quot;'+esc(r.id)+'&quot;)" title="نسخ القاعدة">📄</button>' +
        '</div>' +
        '</div></div>';
    }).join("");

  // جلب الإحصاءات في الخلفية (لا يعطّل الواجهة)
  loadFwStats();
}

// [FORWARD-V2] جلب الإحصاءات وتحديث العرض
async function loadFwStats(){
  try {
    const r = await api("/api/fw/stats", {});
    if (!r) return;
    window.__fwStats = r;
    if (typeof TAB !== "undefined" && TAB === "rules") {
      const v = document.getElementById("view") || document.querySelector(".view");
      if (v) { const sc = v.scrollTop; renderRules(v); v.scrollTop = sc; }
    }
  } catch { }
}

// [FORWARD-V2] نسخ قاعدة سريعاً (نفس المصادر بخيارات مختلفة)
async function cloneRule(id){
  const r = ST.rules.find(x => x.id === id);
  if (!r) return;
  openRuleSheet();
  SHEET.srcSel = [...(r.sources || [])];
  // [MULTI-DEST v8.85.0] الوجهات المتعددة — مع دعم الحقل القديم
  SHEET.dstSel = Array.isArray(r.destinations) && r.destinations.length ? [...r.destinations] : (r.destination ? [r.destination] : []);
  SHEET.dst = SHEET.dstSel[0] || null;
  SHEET.num = r.sourceNumber || SHEET.num;
  SHEET.flags = {
    blockLinks: !!r.blockLinks, blockImages: !!r.blockImages,
    blockVideos: !!r.blockVideos, blockAudios: !!r.blockAudios, noForward: !!r.noForward,
  };
  SHEET.name = (r.name || "") + " (نسخة)";
  drawSheet();
}

async function toggleRule(id, on){
  try { await api("/api/fw/rule/update", { id, patch:{ enabled:on } }); toast(on?"✅ تم تفعيل القاعدة":"⏸️ تم إيقاف القاعدة"); await load(); }
  catch(e){ toast("❌ "+e.message); load(); }
}

// ─── القنوات ────────────────────────────────────────────────────
// يُضيف توكن الواجهة لروابط الصور المحلية
function linkWithToken(u){
  const v=String(u||"");
  if(!v) return "";
  if(v.startsWith("/api/")) return v + (v.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(TOKEN);
  return v;
}

// [CH-SEARCH v8.95.0] 🔎 قسم القنوات: بحث في نت + قائمة بصور + متابعة + تصدير/استرجاع
let CHSR = { q: "", loading: false, results: null, error: "", busy: null, showSaved: true, page: 0, hasMore: false, total: 0, loadingMore: false, sources: null };

// رابط صورة القناة المحفوظة (يعمل مع توكن الواجهة)
function chImg(c){
  const f = c && c.pictureFile;
  if (f) return "/api/fw/channel/image/" + encodeURIComponent(f) + "?token=" + encodeURIComponent(TOKEN);
  const p = c && c.picture ? String(c.picture) : "";
  if (!p) return "";
  if (p.startsWith("/api/fw/channel/image/")) return p + (p.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(TOKEN);
  return p;
}
function chAvatar(src, size){
  const px = size || 44;
  if (!src) return '<div class="chava" style="width:'+px+'px;height:'+px+'px;font-size:'+Math.round(px/2)+'px">📺</div>';
  return '<img class="chava" src="'+esc(src)+'" alt="" loading="lazy" style="width:'+px+'px;height:'+px+'px" onerror="this.replaceWith(Object.assign(document.createElement(&quot;div&quot;),{className:&quot;chava&quot;,textContent:&quot;📺&quot;,style:&quot;width:'+px+'px;height:'+px+'px;font-size:'+Math.round(px/2)+'px&quot;}))">';
}
function fmtFol(n){
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "";
  if (v >= 1e6) return (v/1e6).toFixed(v%1e6?1:0)+"M مشترك";
  if (v >= 1e3) return (v/1e3).toFixed(v%1e3?1:0)+"K مشترك";
  return v.toLocaleString("ar")+" مشترك";
}

function ensureChStyles(){
  if (document.getElementById("chStyles")) return;
  const st = document.createElement("style");
  st.id = "chStyles";
  st.textContent = [
    ".chava{border-radius:50%;object-fit:cover;background:#1e2b33;display:flex;align-items:center;justify-content:center;flex:0 0 auto}",
    ".chrow{display:flex;gap:10px;align-items:center}",
    ".chres{display:flex;flex-direction:column;gap:8px}",
    ".chcard{border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:10px;background:var(--card,#141d23)}",
    ".chcard .nm{font-weight:700;font-size:14px;line-height:1.35}",
    ".chcard .meta{font-size:12px;color:var(--mut,#8fa3ad)}"
  ].join("");
  document.head.appendChild(st);
}

function renderChannels(v){
  ensureChStyles();
  const saved = filt(ST.channels || []);
  const total = (ST.channels || []).length;
  const noPic = (ST.channels || []).filter(c => !c.pictureFile && !c.picture).length;
  // ── [v8.98.6] ⑰ إصلاح تلقائي لمرة واحدة عند فتح القسم ────────────────────
  // القنوات التي أُضيفت قبل الإصلاح محفوظة بأسماء رقمية وبلا صور. بدل مطالبة
  // المستخدم بالضغط على زر إصلاح، نُشغّله مرة واحدة بهدوء عند الدخول.
  // throttle: مرة كل 6 ساعات لكل مستخدم (لا نُثقل واتساب في كل تنقل).
  try {
    const _rk = "chAutoRepairAt:" + String(window.__uid || "");
    const _last = Number(sessionStorage.getItem(_rk) || 0);
    const _needs = (ST.channels || []).some(c => !c.pictureFile || /^\d+$/.test(String(c.name || "")));
    if (_needs && Date.now() - _last > 6 * 3600 * 1000) {
      sessionStorage.setItem(_rk, String(Date.now()));
      setTimeout(() => {
        apiT("/api/fw/channels/repair-images", {}, 90000)
          .then(r => {
            if (r && (r.namesFixed || r.imagesFixed)) {
              toast("🔧 أُصلحت " + (r.namesFixed || 0) + " اسم و" + (r.imagesFixed || 0) + " صورة تلقائياً");
              load();
            }
          })
          .catch(() => {});
      }, 1200);
    }
  } catch {}
  let html = "";

  // ───── ① صندوق البحث في النت ─────
  html +=
    '<div class="card addbox">' +
      '<div class="nm" style="margin-bottom:4px">🔎 ابحث عن قنوات واتساب في النت</div>' +
      '<div class="meta" style="margin-bottom:10px">اكتب اسم القناة — أجيب لك قائمة بصورها وعدد متابعيها، وبزر إضافة يتابعها فعلياً</div>' +
      '<div style="display:flex;gap:8px">' +
        '<input type="text" id="chSearchIn" placeholder="مثال: مقهى الأدب العربي" value="'+esc(CHSR.q)+'" style="flex:1" onkeydown="if(event.key===&quot;Enter&quot;)chSearch()">' +
        '<button class="btn btn-p" onclick="chSearch()">بحث</button>' +
      '</div>' +
      '<div id="chSearchOut" style="margin-top:10px"></div>' +
      (CHSR.q ? '' : '<div class="meta" style="margin-top:8px">أو الصق رابط قناة واتساب مباشرة:</div>' +
        (!CHSR.q ? '<div style="display:flex;gap:8px;margin-top:6px">' +
          '<input type="text" id="chUrl" placeholder="https://whatsapp.com/channel/0029Va..." style="flex:1" onkeydown="if(event.key===&quot;Enter&quot;)previewChannelUrl()">' +
          '<button class="btn" onclick="previewChannelUrl()">🔍 فحص</button></div>' : '')) +
      '<div id="chPreview" class="hide" style="margin-top:10px"></div>' +
    '</div>' +

  // ───── [v8.98.7] ①-ب إضافة عدة روابط دفعة واحدة ─────
  '<div class="card addbox" style="margin-top:10px">' +
    '<div class="nm" style="margin-bottom:4px">📥 إضافة عدة قنوات بروابط متعددة</div>' +
    '<div class="meta" style="margin-bottom:10px">الصق رابطاً في كل سطر — أجيب اسم كل قناة وصورتها وأضيفها كلها مرة واحدة</div>' +
    '<textarea id="chBulkIn" rows="4" placeholder="https://whatsapp.com/channel/0029Va...&#10;https://whatsapp.com/channel/0029Vb...&#10;https://whatsapp.com/channel/0029Vc..." ' +
      'style="width:100%;font-family:monospace;font-size:12px;direction:ltr;padding:8px;border-radius:8px;border:1px solid #ddd"></textarea>' +
    '<div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">' +
      '<button class="btn btn-p" id="chBulkBtn" onclick="chAddBulk()">📥 إضافة الكل</button>' +
      '<span class="meta" id="chBulkCount" style="align-self:center"></span>' +
    '</div>' +
    '<div id="chBulkOut" style="margin-top:10px"></div>' +
  '</div>';

  // ───── ② أدوات: تصدير/استرجاع/إصلاح صور ─────
  html +=
    '<div class="card" style="margin-top:10px">' +
      '<div class="row" style="gap:8px;flex-wrap:wrap">' +
        '<button class="btn" onclick="chExport()">📤 تصدير JSON</button>' +
        '<button class="btn" onclick="chImportPrompt()">📥 استرجاع JSON</button>' +
        (noPic ? '<button class="btn" onclick="chRepair()">🖼 إصلاح صور ('+noPic+')</button>' : '') +
      '</div>' +
      '<div id="chBackupOut" style="margin-top:10px"></div>' +
    '</div>';

  // ───── ③ القنوات المحفوظة ─────
  html += '<div class="sechead"><span class="t">القنوات المحفوظة (' + total + ')</span></div>';
  if (!saved.length) {
    html += '<div class="empty"><div class="big">📺</div>لا توجد قنوات' + (Q?' مطابقة للبحث':'') +
      '<br>ابحث بالأعلى أو الصق رابط قناة واتساب لإضافتها</div>';
  } else {
    html += '<div class="chres">' + saved.map(c => {
      const pic = chImg(c);
      const fol = fmtFol(c.subscribers);
      return '<div class="chcard"><div class="chrow">' +
        chAvatar(pic, 46) +
        '<div class="grow" style="min-width:0">' +
          '<div class="nm">' + esc(c.name || String(c.id).split("@")[0]) + '</div>' +
          '<div class="meta">' + (fol ? esc(fol) : 'قناة واتساب') +
            (c.inviteCode ? ' · <a href="https://whatsapp.com/channel/'+esc(c.inviteCode)+'" target="_blank" rel="noopener">فتح في واتساب</a>' : '') +
          '</div>' +
        '</div>' +
        '<button class="btn btn-d btn-ic" onclick="delChannel(&quot;'+esc(c.id)+'&quot;)">🗑</button>' +
      '</div></div>';
    }).join("") + '</div>';
  }

  v.innerHTML = html;
  if (CHSR.loading) chRenderSearchBox();
  else if (CHSR.error) chRenderSearchBox();
  else if (CHSR.results) chRenderSearchBox();
}

// يرسم نتيجة البحث (قائمة بصور + زر إضافة)
function chRenderSearchBox(){
  const out = document.getElementById("chSearchOut");
  if (!out) return;
  if (CHSR.loading) {
    out.innerHTML = '<div class="card prev"><div class="row"><span class="spin"></span>' +
      '<span style="color:var(--mut);font-size:14px">جبنا لك القنوات… لحظة</span></div></div>';
    return;
  }
  if (CHSR.error) {
    out.innerHTML = '<div class="card prev"><div class="meta">❌ ' + esc(CHSR.error) + '</div></div>';
    return;
  }
  const list = Array.isArray(CHSR.results) ? CHSR.results : [];
  if (!list.length) {
    out.innerHTML = '<div class="card prev"><div class="meta">لا نتائج لهذا الاسم — جرّب كلمة أقصر أو بالإنجليزية</div></div>';
    return;
  }
  // ── [v8.98.7] 🔎 عرض النتائج + عدّاد إجمالي + زر «المزيد» ──────────────
  const shown = list.length;
  const total = CHSR.total || shown;
  const more = CHSR.hasMore
    ? '<div style="margin-top:12px;text-align:center">' +
        '<button class="btn btn-p" style="min-width:200px" ' + (CHSR.loadingMore ? 'disabled' : '') +
          ' onclick="chMore()">' +
          (CHSR.loadingMore ? '⏳ جارٍ جلب المزيد…' : '⬇️ المزيد (' + (total - shown) + ' متبقية)') +
        '</button>' +
        '<div class="meta" style="margin-top:6px">عرض ' + shown + ' من ' + total + '</div>' +
      '</div>'
    : '<div class="meta" style="margin-top:10px;text-align:center">✅ عرضت كل النتائج (' + shown + ')</div>';

  const srcLine = CHSR.sources
    ? '<span style="opacity:.7"> · مصادر: ' +
      Object.entries(CHSR.sources).filter(([,v]) => v > 0).map(([k,v]) => k + ':' + v).join(' · ') + '</span>'
    : '';

  out.innerHTML =
    '<div class="meta" style="margin-bottom:8px">' + shown + ' من ' + total + ' نتيجة لـ «' + esc(CHSR.q) + '»' + srcLine + '</div>' +
    '<div class="chres">' + list.map((r, i) => {
      const busy = CHSR.busy === i;
      const btn = r.already || r.done
        ? '<span class="badge on">مضافة ✓</span>'
        : '<button class="btn btn-p" ' + (busy ? 'disabled' : '') + ' onclick="chAddFromSearch(' + i + ')">' +
            (busy ? '…' : '➕ إضافة') + '</button>';
      return '<div class="chcard"><div class="chrow">' +
        chAvatar(r.imageUrl, 48) +
        '<div class="grow" style="min-width:0">' +
          '<div class="nm">' + esc(r.name) + '</div>' +
          '<div class="meta">' + esc(fmtFol(r.followers) || fmtFol(r.subscribers) || 'عدد المتابعين غير معروف') + '</div>' +
        '</div>' + btn +
      '</div></div>';
    }).join("") + '</div>' + more;
}

async function chSearch(){
  const el = document.getElementById("chSearchIn");
  const q = (el?.value || "").trim();
  if (q.length < 2) return toast("⚠️ اكتب حرفين على الأقل");
  // ── [v8.98.7] 🔎 بحث موسّع + «المزيد» ──────────────────────────────────
  // كان: طلب واحد بلا page ولا limit ⇒ 40 نتيجة كحد أقصى (اقتطاع من 48-60)،
  // ولا طريقة لرؤية المزيد إطلاقاً.
  CHSR.q = q; CHSR.loading = true; CHSR.error = ""; CHSR.results = null;
  CHSR.page = 0; CHSR.hasMore = false; CHSR.total = 0; CHSR.sources = null;
  chRenderSearchBox();
  try {
    const r = await apiT("/api/fw/channels/search", { q, page: 0, limit: 60, deep: true }, 45000);
    CHSR.results = r.results || [];
    CHSR.total = r.total || CHSR.results.length;
    CHSR.hasMore = !!r.hasMore;
    CHSR.page = 0;
    CHSR.sources = r.sources || null;
    CHSR.loading = false;
    chRenderSearchBox();
  } catch(e){
    CHSR.loading = false; CHSR.error = e.message || "تعذّر البحث"; chRenderSearchBox();
  }
}

// ═══ [v8.98.7] 📥 إضافة عدة قنوات بروابط متعددة ═══════════════════════════
async function chAddBulk(){
  const ta = document.getElementById("chBulkIn");
  const out = document.getElementById("chBulkOut");
  const btn = document.getElementById("chBulkBtn");
  const text = (ta?.value || "").trim();
  if (!text) return toast("⚠️ الصق رابطاً واحداً على الأقل");
  const count = (text.match(new RegExp("[w]hatsapp[.]com/channel/", "gi")) || []).length
             + (text.match(/[\d]{8,}@newsletter/gi) || []).length;
  if (!count) return toast("⚠️ لم أجد أي رابط قناة صالح في النص");

  if (btn) { btn.disabled = true; btn.textContent = "⏳ جارٍ الإضافة…"; }
  if (out) out.innerHTML = '<div class="card prev"><div class="row"><span class="spin"></span>' +
    '<span style="color:var(--mut)">أحلّ ' + count + ' رابطاً وأجلب الأسماء والصور… (' + count + ' قناة)</span></div></div>';

  try {
    const r = await apiT("/api/fw/channels/add-bulk", { input: text }, Math.max(60000, count * 12000));
    const rows = (r.results || []).map(x => {
      if (x.ok) {
        return '<div style="padding:6px 0;border-bottom:1px solid #eee">' +
          '<span style="color:#0a0">✅</span> <b>' + esc(x.name || x.id) + '</b> ' +
          (x.already ? '<span class="badge">مضافة مسبقاً</span>' : '<span class="badge on">جديدة</span>') +
          (x.warn ? '<div class="meta" style="color:#c80">⚠️ ' + esc(x.warn) + '</div>' : '') +
        '</div>';
      }
      return '<div style="padding:6px 0;border-bottom:1px solid #eee">' +
        '<span style="color:#c00">❌</span> <span class="meta" style="direction:ltr;display:inline-block">' +
        esc(String(x.input).slice(0, 42)) + '</span>' +
        '<div class="meta" style="color:#c00">' + esc(x.error || 'فشل') + '</div></div>';
    }).join("");
    if (out) out.innerHTML =
      '<div class="card prev"><div class="nm" style="margin-bottom:6px">' +
        '✅ ' + (r.added || 0) + ' جديدة · ' + (r.already || 0) + ' مضافة مسبقاً · ' + (r.failed || 0) + ' فشلت' +
      '</div>' + rows + '</div>';
    toast("✅ أكملت: " + (r.ok || 0) + "/" + (r.total || 0));
    if (ta) ta.value = "";
    updateBulkCount();
    await load();
  } catch(e) {
    if (out) out.innerHTML = '<div class="card prev"><div class="meta" style="color:#c00">❌ ' + esc(e.message) + '</div></div>';
    toast("❌ " + (e.message || "تعذّرت الإضافة"));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "📥 إضافة الكل"; }
  }
}

function updateBulkCount(){
  const ta = document.getElementById("chBulkIn");
  const el = document.getElementById("chBulkCount");
  if (!ta || !el) return;
  const t = ta.value || "";
  const n = (t.match(new RegExp("[w]hatsapp[.]com/channel/", "gi")) || []).length
          + (t.match(/[\d]{8,}@newsletter/gi) || []).length;
  el.textContent = n ? "🔗 " + n + " رابط" : "";
}
document.addEventListener("input", (e) => {
  if (e.target && e.target.id === "chBulkIn") updateBulkCount();
});

// ═══ [v8.98.7] «المزيد» — يجلب الصفحة التالية ويُلحقها ═══════════════════
async function chMore(){
  if (CHSR.loadingMore || !CHSR.hasMore) return;
  CHSR.loadingMore = true;
  chRenderSearchBox();
  try {
    const r = await apiT("/api/fw/channels/search",
      { q: CHSR.q, page: (CHSR.page || 0) + 1, limit: 60, deep: true }, 45000);
    const add = r.results || [];
    // دمج بلا تكرار (by slug/pageUrl/name)
    const seen = new Set((CHSR.results || []).map(x => String(x.slug || x.pageUrl || x.name || "").toLowerCase()));
    for (const it of add) {
      const k = String(it.slug || it.pageUrl || it.name || "").toLowerCase();
      if (!seen.has(k)) { seen.add(k); (CHSR.results = CHSR.results || []).push(it); }
    }
    CHSR.page = r.page ?? ((CHSR.page || 0) + 1);
    CHSR.hasMore = !!r.hasMore;
    CHSR.total = r.total || CHSR.results.length;
    toast("➕ أُضيفت " + add.length + " نتيجة — الإجمالي " + CHSR.results.length);
  } catch(e){
    toast("❌ " + (e.message || "تعذّر جلب المزيد"));
  } finally {
    CHSR.loadingMore = false;
    chRenderSearchBox();
  }
}

// ➕ إضافة نتيجة بحث: نحلّ صفحة القناة ⇒ كود الدعوة ⇒ متابعة حقيقية
async function chAddFromSearch(i){
  const r = (CHSR.results || [])[i];
  if (!r) return;
  CHSR.busy = i; chRenderSearchBox();
  // ── [v8.98.6] 🔴 سبب «بتنضاف بعد 5 دقايق وبلا اسم/صورة» ──────────────────
  //
  // ① البطء: كان يستدعي /channels/preview ثم /channel/add بالتتابع، وكل واحد
  //    ينادي newsletterMetadata على واتساب **بلا مهلة** ⇒ إن علّق واتساب
  //    ينتظر الطلب عشرات الثواني × 3 نداءات ⇒ الزر يبدو ميتاً دقائق.
  //    الحل: مهلة على مستوى المتصفح (AbortController) + عرض تقدم صريح.
  //
  // ② الاسم/الصورة: عند غياب id كان يبني رابطاً من inviteCode فارغ
  //    ⇒ رابط فارغ بلا كود ⇒ تفشل الإضافة أو تُحفظ
  //    بقيم ناقصة. وكان يرسل name/picture **داخل** هذا الفرع فقط.
  //    الحل: نمرّر دائماً name وpicture والناتج من البحث كخطة احتياطية،
  //    ولا نبني رابطاً فارغاً أبداً.
  //
  // ③ الصورة: نمرّرها من نتيجة البحث مباشرة (imageUrl) حتى لو فشلت المعاينة.
  try {
    let id = null, inviteCode = null;
    let name = r.name || null;                 // اسم نتيجة البحث — مرجع مضمون
    let picture = r.imageUrl || r.picture || null;
    let subs = r.followers ?? null;
    CHSR.stage = "جارٍ قراءة القناة…"; chRenderSearchBox();

    // ① معاينة (بمهلة 12 ثانية — لا تنتظر واتساب أكثر)
    try {
      const p = await apiT("/api/fw/channels/preview", { slug: r.slug, url: r.pageUrl }, 12000);
      id = p.id || null;
      // لا نستبدل اسماً جيداً بأرقام
      if (p.name && !/^\d+$/.test(String(p.name).trim())) name = p.name;
      picture = p.picture || picture;
      inviteCode = p.inviteCode || r.inviteCode || null;
      subs = p.subscribers ?? subs;
      if (p.warn) toast("⚠️ " + p.warn);
    } catch(e){ /* نكمل ببيانات نتيجة البحث */ }

    CHSR.stage = "جارٍ الحفظ…"; chRenderSearchBox();

    // ② نبني الحمولة دائماً بالاسم والصورة من البحث كخطة احتياطية
    const payload = {
      name: name || null,
      picture: picture || null,
      subscribers: subs,
      inviteCode: inviteCode || null,
      slug: r.slug || null,
      channelKey: r.channelKey || null,
    };
    if (id) {
      payload.id = id;
    } else if (inviteCode) {
      payload.input = "https://whatsapp.com/channel/" + inviteCode;
    } else if (r.slug) {
      // معرّف غير متاح بعد — نُرسل الصفحة ليحلّها الخادم
      payload.input = r.pageUrl || ("https://whatschan.com/channel/" + r.slug + "/");
    } else {
      throw new Error("لا يمكن تحديد القناة — لم أجد كود دعوة ولا معرّفاً");
    }

    const res = await apiT("/api/fw/channel/add", payload, 30000);
    r.done = true;
    if (res.warn) toast("⚠️ " + res.warn);
    else toast(res.already ? "ℹ️ القناة مضافة بالفعل" : "✅ تمت إضافة القناة والاشتراك فيها");
    await load();
    chRenderSearchBox();
  } catch(e){
    toast("❌ " + (e.message || "تعذّرت الإضافة"));
  } finally {
    CHSR.busy = null; CHSR.stage = "";
    if (document.getElementById("chSearchOut")) chRenderSearchBox();
  }
}

// 🖼 إصلاح صور القنوات القديمة
async function chRepair(){
  try {
    // [v8.98.6] ⑯ الإصلاح صار يشمل **الأسماء** لا الصور فقط.
    // كان الزر يقول «أُصلحت صور N قناة» بينما الأرقام مكان الأسماء تبقى.
    const r = await apiT("/api/fw/channels/repair-images", {}, 60000);
    const parts = [];
    if (r.namesFixed) parts.push("أسماء " + r.namesFixed);
    if (r.imagesFixed) parts.push("صور " + r.imagesFixed);
    if (!parts.length) {
      // لو لم يجد شيئاً نُصلحه، نُبلغ بالعدد المنتظر بدل «لم أجد»
      toast(r.pending ? "ℹ️ تم إصلاح دفعة — بقي " + r.pending + " قناة، اضغط مرة أخرى" : "ℹ️ كل القنوات مكتملة الاسم والصورة");
    } else {
      toast("✅ أُصلح: " + parts.join(" · ") + (r.pending ? " — بقي " + r.pending + "، اضغط مرة أخرى" : ""));
    }
    await load();
  } catch(e){ toast("❌ " + e.message); }
}

// 📤 تصدير كل الإعدادات كنص JSON
async function chExport(){
  const out = document.getElementById("chBackupOut");
  try {
    const data = await api("/api/fw/config/export");
    const txt = JSON.stringify(data, null, 2);
    if (out) {
      out.innerHTML =
        '<div class="meta" style="margin-bottom:6px">' + data.counts.channels + ' قناة · ' +
        data.counts.groups + ' مجموعة · ' + data.counts.rules + ' قاعدة</div>' +
        '<textarea id="chBackupTxt" readonly style="width:100%;height:150px;font-family:monospace;font-size:11px;direction:ltr">' + esc(txt) + '</textarea>' +
        '<div class="row" style="gap:8px;margin-top:6px;flex-wrap:wrap">' +
          '<button class="btn btn-p" onclick="chCopyBackup()">📋 نسخ الكل</button>' +
          '<button class="btn" onclick="chDownloadBackup()">💾 تنزيل ملف</button>' +
        '</div>';
      window.__chBackupTxt = txt;
    }
  } catch(e){ toast("❌ " + e.message); }
}
function chCopyBackup(){
  const txt = window.__chBackupTxt || "";
  if (!txt) return;
  const ta = document.getElementById("chBackupTxt");
  try { ta.select(); ta.setSelectionRange(0, txt.length); } catch {}
  const done = () => toast("📋 نُسخ JSON — احفظه عندك");
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).then(done).catch(()=>{ document.execCommand("copy"); done(); });
  else { document.execCommand("copy"); done(); }
}
function chDownloadBackup(){
  try {
    const blob = new Blob([window.__chBackupTxt || ""], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "forward-config-" + new Date().toISOString().slice(0,10) + ".json";
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href), 4000);
  } catch(e){ toast("❌ " + e.message); }
}

// 📥 استرجاع
function chImportPrompt(){
  const out = document.getElementById("chBackupOut");
  if (!out) return;
  out.innerHTML =
    '<div class="meta" style="margin-bottom:6px">الصق نص JSON (تصديرنا أو قائمة روابط) ثم اضغط استرجاع — لا يحذف شيئاً، يُضيف الناقص فقط</div>' +
    '<textarea id="chImportTxt" dir="ltr" placeholder="الصق نص JSON هنا" style="width:100%;height:130px;font-family:monospace;font-size:11px"></textarea>' +
    '<div class="row" style="gap:8px;margin-top:6px;flex-wrap:wrap">' +
      '<button class="btn btn-p" onclick="chDoImport()">📥 استرجاع</button>' +
      '<button class="btn" onclick="chPickFile()">📂 من ملف</button>' +
      '<input type="file" id="chImportFile" accept=".json,application/json,text/plain" class="hide" onchange="chReadFile(this)">' +
    '</div>' +
    '<div id="chImportOut" style="margin-top:8px"></div>';
}
function chPickFile(){ document.getElementById("chImportFile")?.click(); }
function chReadFile(inp){
  const f = inp?.files?.[0];
  if (!f) return;
  const fr = new FileReader();
  fr.onload = () => { const ta = document.getElementById("chImportTxt"); if (ta) ta.value = String(fr.result || ""); toast("📂 تم تحميل الملف — اضغط استرجاع"); };
  fr.readAsText(f);
}
async function chDoImport(){
  const ta = document.getElementById("chImportTxt");
  const txt = (ta?.value || "").trim();
  const out = document.getElementById("chImportOut");
  if (!txt) return toast("⚠️ الصق نص JSON أولاً");
  let data;
  try { data = JSON.parse(txt); } catch { return toast("❌ النص ليس JSON صالحاً"); }
  if (out) out.innerHTML = '<div class="meta">⏳ جارٍ الاسترجاع…</div>';
  try {
    const r = await api("/api/fw/config/import", { data });
    if (out) {
      const skipped = (r.skipped || []).map(x => "• " + (x.name||"؟") + " — " + x.reason).join("<br>");
      const errs = (r.errors || []).map(x => "• " + (x.name||"؟") + " — " + x.reason).join("<br>");
      out.innerHTML =
        '<div class="card prev"><div class="nm">♻️ نتيجة الاسترجاع</div>' +
        '<div class="meta">قنوات: ' + r.channels + ' · مجموعات: ' + r.groups + ' · قواعد: ' + r.rules + '</div>' +
        (skipped ? '<div class="meta" style="margin-top:6px">تُخطّي:<br>' + skipped + '</div>' : '') +
        (errs ? '<div class="meta" style="margin-top:6px">أخطاء:<br>' + errs + '</div>' : '') +
        '</div>';
    }
    toast("✅ اكتمل الاسترجاع");
    await load();
  } catch(e){
    if (out) out.innerHTML = '<div class="meta">❌ ' + esc(e.message) + '</div>';
    toast("❌ " + e.message);
  }
}

async function delChannel(id){
  if (!confirm("حذف هذه القناة من قائمتك؟")) return;
  try { await api("/api/fw/channel/delete", { id }); toast("🗑 تم حذف القناة"); await load(); }
  catch(e){ toast("❌ "+e.message); }
}

// ─── مركز المجموعات: حالة + بحث + إجراءات سريعة ─────────────────────
function renderGroups(v){
  const all = Array.isArray(ST.groups) ? ST.groups : [];
  const pinned = new Set(Array.isArray(ST.groupsPinned) ? ST.groupsPinned : []);
  const connectedNumbers = (ST.numbers || []).map(n => String(n).replace(/\D/g, ""));
  const isConnected = g => ST.waConnected && (g.phoneNumber ? connectedNumbers.includes(String(g.phoneNumber).replace(/\D/g, "")) : connectedNumbers.length === 1);
  let items = filt(all);
  if (GROUP_FILTER === "connected") items = items.filter(isConnected);
  if (GROUP_FILTER === "pinned") items = items.filter(g => pinned.has(g.id));
  if (GROUP_FILTER === "attention") items = items.filter(g => !isConnected(g));
  items = items.slice().sort((a,b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || String(a.name||a.id).localeCompare(String(b.name||b.id), 'ar'));

  const connectedCount = all.filter(isConnected).length;
  const attentionCount = all.length - connectedCount;
  let html = '<div class="gg-shell">' +
    '<section class="gg-hero"><div class="gg-hero-content"><div><div class="gg-eyebrow">مركز التحكم · واتساب</div><h2>إدارة مجموعاتك بوضوح</h2><p>افتح المحادثة، راقب الاتصال، وأدر الأعضاء والحماية من مكان واحد — مع اختيار الرقم المرتبط بكل مجموعة.</p></div>' +
    '<span class="gg-connection"><i class="dot '+(ST.waConnected?'on':'off')+'"></i>'+(ST.waConnected?'متصل الآن':'غير متصل')+'</span></div>' +
    '<div class="gg-stats"><div class="gg-stat"><b>'+all.length+'</b><span>إجمالي المجموعات</span></div><div class="gg-stat"><b>'+connectedCount+'</b><span>اتصال جاهز</span></div><div class="gg-stat"><b>'+attentionCount+'</b><span>تحتاج انتباهاً</span></div></div></section>' +
    // ── [v8.98.7] 👥➕ زر «إضافة برابط» — لم يكن موجوداً إطلاقاً.
    //    كان المصدر الوحيد للمجموعات هو «تحديث من واتساب» (التي أنت عضو فيها).
    '<div class="gg-toolbar"><div class="gg-actions-main"><button class="gg-pill primary" data-refresh-groups><b>↻</b> تحديث من واتساب</button>' +
    '<button class="gg-pill" data-add-group-invite><b>🔗</b> إضافة برابط</button>' +
    '<button class="gg-pill" data-open-guard><b>🛡️</b> الحماية</button><button class="gg-pill" data-open-docs><b>📖</b> دليل الأوامر</button></div><span class="gg-count">عرض '+items.length+' من '+all.length+'</span></div>' +
    '<div class="gg-filters"><button class="gg-filter '+(GROUP_FILTER==='all'?'active':'')+'" data-gfilter="all">الكل · '+all.length+'</button><button class="gg-filter '+(GROUP_FILTER==='connected'?'active':'')+'" data-gfilter="connected">🟢 متصلة · '+connectedCount+'</button><button class="gg-filter '+(GROUP_FILTER==='pinned'?'active':'')+'" data-gfilter="pinned">⭐ المثبتة · '+pinned.size+'</button><button class="gg-filter '+(GROUP_FILTER==='attention'?'active':'')+'" data-gfilter="attention">⚠️ تحتاج انتباهاً · '+attentionCount+'</button></div>';
  if (GROUPS_LOADING) {
    html += '<div class="gc-list"><div class="gg-skeleton"></div><div class="gg-skeleton"></div><div class="gg-skeleton"></div></div>';
  } else if (GROUPS_ERROR) {
    html += '<div class="gg-error"><b>⚠️</b><div><strong>تعذّر تحميل قائمة المجموعات</strong><br>'+esc(GROUPS_ERROR)+'<br><button class="gg-pill" data-refresh-groups style="margin-top:9px">حاول مرة أخرى</button></div></div>';
  } else if (!items.length) {
    html += '<div class="empty"><div class="big">👥</div>'+(all.length?'لا توجد مجموعة مطابقة لهذا البحث أو الفلتر':'لا توجد مجموعات محفوظة بعد')+'<br><small>حدّث القائمة من واتساب، ثم افتح أي بطاقة لإدارة تفاصيلها أو دردشتها.</small></div>';
  } else {
    // [v8.98.7] لوحة إضافة المجموعة بالرابط (تُعرض عند الضغط)
  html += '<div id="grInviteBox" style="display:none;margin:10px 0"></div>';
  html += '<div class="gc-list">'+items.map(g=>{
      const live = isConnected(g);
      const phone = g.phoneNumber ? '+'+String(g.phoneNumber).replace(/\D/g,'') : 'الرقم يُحدّد عند الاتصال';
      return '<article class="gc-card" data-card="'+esc(g.id)+'"><div class="gc-head" data-toggle="1" role="button" tabindex="0" aria-expanded="false">' +
        '<span class="gc-pic avatar" data-jid="'+esc(g.id)+'">👥</span><span class="gc-meta"><span class="gc-name">'+esc(g.name||'مجموعة بلا اسم')+'</span><span class="gc-sub"><span class="gc-count">'+(g.members?esc(g.members)+' عضو':'عدد الأعضاء غير متاح')+'</span><span>·</span><span>'+esc(phone)+'</span></span></span>' +
        '<span class="gc-head-actions"><button class="gc-pin '+(pinned.has(g.id)?'on':'')+'" data-pin="1" title="'+(pinned.has(g.id)?'إلغاء التثبيت':'تثبيت المجموعة')+'">'+(pinned.has(g.id)?'★':'☆')+'</button><span class="gc-status '+(live?'':'off')+'"><i></i><span>'+(live?'جاهزة':'غير جاهزة')+'</span></span><span class="gc-caret">⌄</span></span></div>' +
        '<div class="gc-body"><div class="gc-actions"><button class="gc-act chat" data-act="chat"><b>💬</b> فتح الدردشة</button><button class="gc-act manage" data-act="details"><b>⚙️</b> التفاصيل والإدارة</button><button class="gc-act" data-act="guard"><b>🛡️</b> الحماية والتحذيرات</button><button class="gc-act" data-act="docs"><b>📖</b> أوامر المجموعة</button></div></div></article>';
    }).join('')+'</div>';
  }
  html += '</div>';
  v.innerHTML = html;

  const refreshButtons = v.querySelectorAll('[data-refresh-groups]');
  refreshButtons.forEach(btn => btn.addEventListener('click', ()=>refreshGroups(btn)));
  // ── [v8.98.7] 👥➕ «إضافة برابط» ─────────────────────────────────────────
  v.querySelector('[data-add-group-invite]')?.addEventListener('click', ()=>openGroupInviteBox());
  v.querySelector('[data-open-guard]')?.addEventListener('click', ()=>window.GroupGuardUI&&window.GroupGuardUI.open());
  v.querySelector('[data-open-docs]')?.addEventListener('click', ()=>window.openCommands?window.openCommands():(window.GroupGuardUI&&window.GroupGuardUI.docs()));
  v.querySelectorAll('[data-gfilter]').forEach(btn=>btn.addEventListener('click',()=>{GROUP_FILTER=btn.dataset.gfilter;render();}));
  v.querySelectorAll('.gc-card').forEach(card=>{
    const head=card.querySelector('[data-toggle]');
    const toggle=()=>{const wasOpen=card.classList.contains('open');v.querySelectorAll(".gc-card.open").forEach(x=>{if(x!==card){x.classList.remove('open');x.querySelector('[data-toggle]')?.setAttribute('aria-expanded','false');}});card.classList.toggle("open", !wasOpen);head.setAttribute('aria-expanded',String(!wasOpen));};
    head.addEventListener('click',e=>{if(e.target.closest('[data-pin]'))return;toggle();});
    head.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle();}});
    card.querySelector('[data-pin]')?.addEventListener('click',async e=>{e.stopPropagation();const btn=e.currentTarget;btn.disabled=true;try{const out=await api('/api/fw/groups/pin',{groupId:card.dataset.card});ST.groupsPinned=out.pinned||[];toast('⭐ تم تحديث التثبيت');render();}catch(err){toast('❌ '+err.message);btn.disabled=false;}});
    card.querySelectorAll('[data-act]').forEach(btn=>btn.addEventListener('click',e=>{e.stopPropagation();const id=card.dataset.card;if(btn.dataset.act==='guard'&&window.GroupGuardUI)window.GroupGuardUI.openFor(id);else if(btn.dataset.act==='docs'){if(window.openCommands)window.openCommands();else if(window.GroupGuardUI)window.GroupGuardUI.docs();}else if(btn.dataset.act==='chat')openGroupChat(id);else if(btn.dataset.act==='details')openGroupDetails(id);}));
  });
  lazyPics();
}
function openGroupChat(groupId){
  const group = (ST.groups || []).find(item => item.id === groupId);
  // [GROUP-CHAT-CONTRACT] واجهة group-chat-web.js تستقبل كائناً واحداً
  // ({jid,name,phoneNumber}). النداء الموضعي القديم كان يمرّر نصاً فيفشل
  // التفكيك ويخرج open() صامتاً ⇒ زر «فتح الدردشة» لا يفعل شيئاً.
  if (window.ChatUI) window.ChatUI.open({ jid: groupId, name: group?.name || "", phoneNumber: group?.phoneNumber || "" });
  else toast("❌ واجهة المحادثة لم تُحمَّل — حدّث الصفحة");
}

// ═══ [v8.98.7] 👥 إضافة مجموعة برابط الدعوة ═══
function openGroupInviteBox(){
  const box = document.getElementById("grInviteBox");
  if (!box) return;
  if (box.style.display !== "none") { box.style.display = "none"; box.innerHTML = ""; return; }
  box.style.display = "block";
  const nums = (ST.numbers || []).map(n => String(n).replace(/\D/g, ""));
  box.innerHTML =
    '<div class="card addbox">' +
      '<div class="nm" style="margin-bottom:4px">🔗 إضافة مجموعة برابط الدعوة</div>' +
      '<div class="meta" style="margin-bottom:10px">الصق رابط دعوة واتساب — رابط واحد في كل سطر لإضافة عدة مجموعات</div>' +
      '<textarea id="grInviteIn" rows="3" placeholder="https://chat.whatsapp.com/XXXXXXXXXXXX&#10;https://chat.whatsapp.com/YYYYYYYYYYYY" ' +
        'style="width:100%;font-family:monospace;font-size:12px;direction:ltr;padding:8px;border-radius:8px;border:1px solid #ddd"></textarea>' +
      '<label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:13px">' +
        '<input type="checkbox" id="grJoinChk" checked> انضم للمجموعة تلقائياً إن لم أكن عضواً' +
      '</label>' +
      (nums.length > 1
        ? '<div class="meta" style="margin-top:8px">الرقم: <select id="grPhoneSel" style="padding:4px;border-radius:6px">' +
          nums.map(n => '<option value="' + n + '">+' + n + '</option>').join("") + '</select></div>'
        : '') +
      '<div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">' +
        '<button class="btn btn-p" id="grInviteBtn" onclick="grAddByInvite()">➕ إضافة</button>' +
        '<button class="btn" onclick="document.getElementById(&quot;grInviteBox&quot;).style.display=&quot;none&quot;">إلغاء</button>' +
      '</div>' +
      '<div id="grInviteOut" style="margin-top:10px"></div>' +
    '</div>';
}

async function grAddByInvite(){
  const ta = document.getElementById("grInviteIn");
  const out = document.getElementById("grInviteOut");
  const btn = document.getElementById("grInviteBtn");
  const join = !!document.getElementById("grJoinChk")?.checked;
  const phoneNumber = document.getElementById("grPhoneSel")?.value || null;
  const text = (ta?.value || "").trim();
  if (!text) return toast("⚠️ الصق رابطاً واحداً على الأقل");

  const links = (text.match(new RegExp("chat[.]whatsapp[.]com/(?:invite/)?[A-Za-z0-9]{10,40}", "gi")) || []);
  const jids = (text.match(/[\d-]{8,}@g\.us/gi) || []);
  const total = links.length + jids.length;
  if (!total) return toast("⚠️ لم أجد رابط دعوة صالحاً (chat.whatsapp.com/…)");

  if (btn) { btn.disabled = true; btn.textContent = "⏳ جارٍ الإضافة…"; }
  if (out) out.innerHTML = '<div class="row"><span class="spin"></span><span class="meta">أقرأ ' + total + ' رابطاً…</span></div>';

  try {
    if (total === 1) {
      const r = await apiT("/api/fw/groups/add-by-invite", { input: text, join, phoneNumber }, 60000);
      if (out) out.innerHTML = '<div class="card prev"><div class="nm">' +
        (r.joined ? "✅ انضممت وأُضيفت: " : "✅ أُضيفت: ") + esc(r.name || r.id) + '</div>' +
        '<div class="meta">' + (r.members ? "👥 " + r.members + " عضو · " : "") + '🆔 <span style="direction:ltr;display:inline-block">' + esc(r.id) + '</span></div>' +
        (r.already ? '<div class="meta">ℹ️ كانت محفوظة مسبقاً</div>' : '') +
        '</div>';
      toast(r.already ? "ℹ️ محفوظة مسبقاً" : "✅ أُضيفت المجموعة");
    } else {
      const r = await apiT("/api/fw/groups/add-bulk", { input: text, join, phoneNumber }, Math.max(90000, total * 25000));
      const rows = (r.results || []).map(x => x.ok
        ? '<div style="padding:5px 0;border-bottom:1px solid #eee">✅ <b>' + esc(x.name || x.id) + '</b> ' +
          (x.joined ? '<span class="badge on">انضممت</span>' : '') +
          (x.already ? '<span class="badge">مضافة مسبقاً</span>' : '') + '</div>'
        : '<div style="padding:5px 0;border-bottom:1px solid #eee">❌ <span class="meta" style="direction:ltr;display:inline-block">' +
          esc(String(x.input).slice(0, 40)) + '</span><div class="meta" style="color:#c00">' + esc(x.error || '') + '</div></div>'
      ).join("");
      if (out) out.innerHTML = '<div class="card prev"><div class="nm" style="margin-bottom:6px">✅ ' +
        (r.added || 0) + ' جديدة · ' + (r.joined || 0) + ' انضمام · ' + (r.failed || 0) + ' فشلت</div>' + rows + '</div>';
      toast("✅ " + (r.ok || 0) + "/" + (r.total || 0));
    }
    if (ta) ta.value = "";
    await load();
  } catch(e) {
    if (out) out.innerHTML = '<div class="card prev"><div class="meta" style="color:#c00">❌ ' + esc(e.message) + '</div></div>';
    toast("❌ " + (e.message || "تعذّرت الإضافة"));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "➕ إضافة"; }
  }
}

async function refreshGroups(btn){
  if (GROUPS_LOADING) return;
  GROUPS_LOADING = true; GROUPS_ERROR = "";
  if (TAB === "groups") render();
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> جارٍ جلب المجموعات…'; }
  try { await api("/api/fw/groups/refresh", {}); toast("✅ تم تحديث المجموعات"); await load(); }
  catch(e){ GROUPS_ERROR = e.message || "تعذّر التحديث"; toast("❌ "+GROUPS_ERROR); }
  finally { GROUPS_LOADING = false; if (TAB === "groups") render(); }
}

let GROUP_DETAIL = null;
let AUTO_POST_EDIT_ID = null;
let GROUP_REMINDER_EDIT_ID = null;
async function openGroupDetails(groupId){
  const group = ST.groups.find(item=>item.id===groupId);
  if (!group) return toast("❌ المجموعة غير موجودة في قائمتك");
  AUTO_POST_EDIT_ID = null;
  GROUP_REMINDER_EDIT_ID = null;
  GROUP_DETAIL = { ...group };
  const sh = document.getElementById("sheet");
  sh.innerHTML = '<div class="grip"></div><div class="empty"><span class="spin"></span><br>جارٍ جلب تفاصيل المجموعة…</div>';
  document.getElementById("sheetBg").classList.add("open");
  sh.classList.add("open");
  try {
    const detail = await api("/api/fw/groups/detail", {
      id: group.id,
      phoneNumber: group.phoneNumber || ""
    });
    GROUP_DETAIL = { ...group, ...detail };
    renderGroupDetails();
  } catch(e) {
    sh.innerHTML = '<div class="grip"></div><h2>⚠️ تعذّر فتح المجموعة</h2><div class="meta" style="white-space:normal">'+esc(e.message)+'</div><button class="btn btn-s" style="margin-top:16px" onclick="closeSheet()">إغلاق</button>';
  }
}

function renderGroupDetails(){
  if (!GROUP_DETAIL) return;
  const detail = GROUP_DETAIL;
  const sh = document.getElementById("sheet");
  const canManage = detail.isAdmin === true;
  // [GROUP-GUARD] زر الحماية داخل ورقة خيارات المجموعة (لا يفعّل الحماية، فقط يفتح الإعدادات)
  setTimeout(()=>{
    if (!sh.querySelector("[data-guard-sheet]")) {
      const bar = document.createElement("div");
      bar.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 12px";
      bar.innerHTML = '<button class="gg-pill" data-chat-sheet="1"><b>💬</b> فتح المحادثة</button>' +
        '<button class="gg-pill" data-guard-sheet="1"><b>🛡️</b> الحماية والتحذيرات</button>' +
        '<button class="gg-pill" data-guard-docs="1"><b>📖</b> أوامر المجموعات</button>';
      bar.querySelector("[data-chat-sheet]").onclick = ()=>{ closeSheet(); openGroupChat(detail.id); };
      bar.querySelector("[data-guard-sheet]").onclick = ()=>{ if(window.GroupGuardUI) window.GroupGuardUI.openFor(detail.id); };
      bar.querySelector("[data-guard-docs]").onclick = ()=>{ if(window.openCommands) window.openCommands(); else if(window.GroupGuardUI) window.GroupGuardUI.docs(); };
      sh.insertBefore(bar, sh.children[1] || null);
    }
  }, 0);
  const created = detail.createdAt ? new Date(detail.createdAt).toLocaleDateString("ar") : "غير متاح";
  const members = Array.isArray(detail.members) ? detail.members : [];
  const autoPosts = Array.isArray(detail.autoPosts) ? detail.autoPosts : [];
  // [AUTO-POST-AI-ALL v8.92.6] أوضاع الذكاء صارت صريحة بدل خيار واحد مضلِّل
  const AI_MODES = ["ai","ai-meta","ai-nvidia"];
  const editingAutoPost = autoPosts.find(item=>item.id===AUTO_POST_EDIT_ID) || null;
  const reminders = Array.isArray(detail.reminders) ? detail.reminders : [];
  const editingReminder = reminders.find(item=>item.id===GROUP_REMINDER_EDIT_ID) || null;
  const reminderDayNames = ["الأحد","الإثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];
  const memberRows = members.length
    ? members.map(member =>
        '<div class="group-member"><span>'+esc(member.label)+'</span><span class="meta">'+esc(member.role)+'</span></div>'
      ).join("")
    : '<div class="meta" style="white-space:normal">لا تتوفر بيانات الأعضاء حالياً.</div>';
  const settingRow = (key, label, enabled) =>
    '<div class="group-option"><div><div class="nm">'+label+'</div><div class="meta">'+(enabled?"مفعّل":"متوقف")+'</div></div>' +
    '<button class="btn '+(enabled?"btn-p":"btn-s")+'" data-group-setting="'+key+'">'+(enabled?"إيقاف":"تفعيل")+'</button></div>';
  const autoPostRows = autoPosts.length
    ? autoPosts.map(item =>
        '<div class="auto-post-item"><div class="row" style="align-items:flex-start">' +
        '<div class="grow"><div class="nm">'+esc(item.topic)+'</div>' +
        '<div class="meta">🕒 '+esc((item.times||[]).join("، "))+' · توقيت الخرطوم</div></div>' +
        '<span class="badge '+(item.enabled?"on":"off")+'">'+(item.enabled?"مفعّل":"متوقف")+'</span></div>' +
        (item.lastError?'<div class="auto-post-error">آخر خطأ: '+esc(item.lastError)+'</div>':
          item.lastSentAt?'<div class="meta" style="white-space:normal;margin-top:5px">آخر نشر: '+esc(new Date(item.lastSentAt).toLocaleString("ar"))+'</div>':
          '<div class="meta" style="margin-top:5px">لم يُنشر شيء بعد</div>') +
        '<div class="auto-post-actions">' +
        '<button class="btn btn-s btn-sm" data-auto-edit="'+esc(item.id)+'" '+(canManage?"":"disabled")+'>تعديل</button>' +
        '<button class="btn btn-s btn-sm" data-auto-test="'+esc(item.id)+'" '+(canManage?"":"disabled")+'>' +
        '<span>اختبار الجلب</span></button>' +
        '<button class="btn btn-p btn-sm" data-auto-publish="'+esc(item.id)+'" '+(canManage?"":"disabled")+'>' +
        '<span>نشر الآن</span></button>' +
        '<button class="btn btn-s btn-sm" data-auto-toggle="'+esc(item.id)+'" '+(canManage?"":"disabled")+'>' +
        (item.enabled?"إيقاف":"تفعيل")+'</button>' +
        '<button class="btn btn-d btn-sm" data-auto-delete="'+esc(item.id)+'" '+(canManage?"":"disabled")+'>حذف</button>' +
        '</div><div class="auto-post-preview" data-auto-preview="'+esc(item.id)+'"></div></div>'
      ).join("")
    : '<div class="meta" style="white-space:normal">لا توجد جداول نشر لهذه المجموعة بعد.</div>';
  const reminderRows = reminders.length
    ? reminders.map(item => {
        const dayLabels = (item.days||[]).map(Number)
          .filter(day=>Number.isInteger(day)&&day>=0&&day<reminderDayNames.length)
          .map(day=>reminderDayNames[day]);
        return '<div class="auto-post-item"><div class="row" style="align-items:flex-start">' +
          '<div class="grow"><div class="nm">'+esc(String(item.message||"").slice(0,90))+
          (String(item.message||"").length>90?"…":"")+'</div>' +
          '<div class="meta">🕒 '+esc(item.time)+' · '+esc(dayLabels.join("، "))+' · توقيت الخرطوم</div></div>' +
          '<span class="badge '+(item.enabled?"on":"off")+'">'+(item.enabled?"مفعّل":"متوقف")+'</span></div>' +
          (item.lastError?'<div class="auto-post-error">آخر خطأ: '+esc(item.lastError)+'</div>':
            item.lastSentAt?'<div class="meta" style="white-space:normal;margin-top:5px">آخر إرسال: '+esc(new Date(item.lastSentAt).toLocaleString("ar"))+'</div>':
            '<div class="meta" style="margin-top:5px">لم يُرسل بعد</div>') +
          '<div class="auto-post-actions">' +
          '<button class="btn btn-s btn-sm" data-reminder-edit="'+esc(item.id)+'" '+(canManage?"":"disabled")+'>تعديل</button>' +
          '<button class="btn btn-s btn-sm" data-reminder-toggle="'+esc(item.id)+'" '+(canManage?"":"disabled")+'>'+
          (item.enabled?"إيقاف":"استئناف")+'</button>' +
          '<button class="btn btn-d btn-sm" data-reminder-delete="'+esc(item.id)+'" '+(canManage?"":"disabled")+'>حذف</button>' +
          '</div></div>';
      }).join("")
    : '<div class="meta" style="white-space:normal">لا توجد تذكيرات لهذه المجموعة بعد.</div>';
  const reminderDayInputs = reminderDayNames.map((day,index) =>
    '<label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="groupReminderDay" value="'+index+'" style="width:16px;height:16px;margin:0" '+
    ((editingReminder?.days||[]).includes(index)?"checked":"")+' '+(canManage?"":"disabled")+'><span>'+day+'</span></label>'
  ).join("");

  sh.innerHTML =
    '<div class="grip"></div>' +
    '<h2>👥 '+esc(detail.name||detail.id)+'</h2>' +
    '<div class="group-detail-block"><div class="group-detail-title">تفاصيل المجموعة</div>' +
    '<div class="group-detail-line">الأعضاء: '+Number(detail.memberCount||0).toLocaleString("ar")+
    ' · المشرفون: '+Number(detail.adminCount||0).toLocaleString("ar")+'</div>' +
    '<div class="group-detail-line">تاريخ الإنشاء: '+created+'</div>' +
    '<div class="group-detail-line">إرسال الأعضاء: '+(detail.locked?"للمشرفين فقط":"مفتوح للأعضاء")+'</div>' +
    '<div class="group-detail-line group-description">الوصف: '+esc(detail.description||"لا يوجد وصف")+'</div>' +
    '<div class="group-detail-actions"><button class="btn btn-s btn-sm" type="button" data-copy-description '+(detail.description?"":"disabled")+'>📋 نسخ الوصف</button></div></div>' +
    '<div class="group-detail-block"><div class="group-detail-title">الأعضاء ('+members.length+(detail.membersTruncated?"+":"")+')</div>' +
    '<div class="group-member-list">'+memberRows+'</div>' +
    (detail.membersTruncated?'<div class="meta" style="white-space:normal">تُعرض أول 500 عضوية فقط.</div>':"")+'</div>' +
    '<div class="group-detail-block"><div class="group-detail-title">إعدادات الروابط</div>' +
    settingRow("antiLink","منع الروابط وحذفها عند توفر الصلاحية",detail.antiLinkEnabled) +
    settingRow("inspectInvite","فحص روابط دعوة واتساب",detail.inspectInviteEnabled) +
    '<div class="meta" style="white-space:normal;margin-top:8px">فحص روابط الدعوة يعمل دون صلاحية أدمن ما دام البوت عضواً في المجموعة. حذف رسالة شخص آخر يتطلب أن يكون البوت مشرفاً؛ إذا لم يكن مشرفاً، يحاول إرسال رسالة تنبيه مخصصة مع الإشارة إلى صاحب الرابط، بشرط أن تسمح المجموعة للأعضاء بالكتابة.</div>' +
    '<div class="fld" style="margin-top:12px"><label for="antiLinkWarningMessage">رسالة التنبيه عند تعذّر الحذف</label>' +
    '<textarea id="antiLinkWarningMessage" maxlength="1000" placeholder="مثال: الرجاء عدم إرسال الروابط هنا">'+
    esc(detail.groupMessages?.antiLinkWarningMessage||"")+'</textarea>' +
    '<div class="meta">إذا كان البوت مشرفاً وحذف الرابط بنجاح، لن يرسل تنبيهاً إضافياً.</div></div>' +
    '<button class="btn btn-s btn-sm" data-link-warning-save>حفظ رسالة التنبيه</button></div>' +
    '<div class="group-detail-block"><div class="group-detail-title">فلتر الكلمات الممنوعة</div>' +
    '<label class="group-message-toggle"><input id="bannedWordsEnabled" type="checkbox" style="width:18px;height:18px;margin:0" '+
    (detail.groupMessages?.bannedWordsEnabled?"checked":"")+'><span>تفعيل فلتر الكلمات السيئة العربية والإنجليزية</span></label>' +
    '<div class="fld"><label for="bannedWords">كلمات إضافية للمجموعة (اختياري)</label><textarea id="bannedWords" maxlength="2000" placeholder="كلمة أو عبارة في كل سطر">'+
    esc((detail.groupMessages?.bannedWords||[]).join("\\n"))+'</textarea><div class="meta">القاعدة العربية والإنجليزية المدمجة تعمل تلقائياً عند التفعيل. أضف حتى 50 كلمة أو عبارة اختيارية، سطراً لكل بند. الفلتر يعتمد على الكلمات لا السياق، وقد يخطئ أو يفوّت بعض الصيغ.</div></div>' +
    '<div class="fld"><label for="bannedWordWarningMessage">رسالة التنبيه عند تعذّر الحذف</label><textarea id="bannedWordWarningMessage" maxlength="1000" placeholder="مثال: الرجاء الالتزام بقواعد المجموعة">'+
    esc(detail.groupMessages?.bannedWordWarningMessage||"")+'</textarea></div>' +
    '<div class="meta" style="white-space:normal">إعداد الفلتر لا يتطلب أدمن. حذف رسالة عضو آخر يتطلب أن يكون البوت مشرفاً؛ وإلا يرسل التنبيه إذا سمحت المجموعة للأعضاء بالكتابة.</div>' +
    '<button class="btn btn-s btn-sm" data-word-filter-save>حفظ فلتر الكلمات</button></div>' +
    '<div class="group-detail-block"><div class="group-detail-title">رسائل الترحيب والوداع</div>' +
    '<label class="group-message-toggle"><input id="welcomeEnabled" type="checkbox" style="width:18px;height:18px;margin:0" '+
    (detail.groupMessages?.welcomeEnabled?"checked":"")+'><span>تفعيل رسالة الترحيب عند انضمام عضو</span></label>' +
    '<div class="fld"><label for="welcomeMessage">نص الترحيب</label><textarea id="welcomeMessage" maxlength="1000">'+
    esc(detail.groupMessages?.welcomeMessage||"")+'</textarea></div>' +
    '<label class="group-message-toggle"><input id="goodbyeEnabled" type="checkbox" style="width:18px;height:18px;margin:0" '+
    (detail.groupMessages?.goodbyeEnabled?"checked":"")+'><span>تفعيل رسالة الوداع عند مغادرة عضو</span></label>' +
    '<div class="fld"><label for="goodbyeMessage">نص الوداع</label><textarea id="goodbyeMessage" maxlength="1000">'+
    esc(detail.groupMessages?.goodbyeMessage||"")+'</textarea></div>' +
    '<div class="meta" style="white-space:normal">المتغيرات: <code>_nem</code> اسم العضو، <code>_time</code> الوقت بتوقيت الخرطوم، <code>_nemgrob</code> اسم المجموعة. اكتب المتغير كما هو مع الشرطة السفلية.</div>' +
    '<button class="btn btn-p btn-sm" data-group-messages-save>حفظ رسائل الترحيب والوداع</button></div>' +
    '<div class="group-detail-block"><div class="group-detail-title">🗓️ النشر التلقائي</div>' +
    '<div class="meta" style="white-space:normal">ينشر مقالاً من موضوع كاملاً أو مقتطفاً بالطول المحدد أو بالذكاء الاصطناعي، بدون رابط أو اسم الكاتب. القصص تُنشر كاملة عند اختيار الذكاء. الأوقات بتوقيت الخرطوم وسجل منع التكرار محفوظ للمجموعة.</div>' +
    autoPostRows +
    '<div class="auto-post-form"><div class="fld"><label for="autoPostTopic">نوع المحتوى أو موضوع البحث</label>' +
    '<input type="text" id="autoPostTopic" list="autoPostTopics" maxlength="60" '+
    'placeholder="مثال: قصص حب، قصص، نكات أو موضوع آخر" value="'+esc(editingAutoPost?.topic||"")+'" '+(canManage?"":"disabled")+'>' +
    '<datalist id="autoPostTopics"><option value="قصص حب"><option value="قصص"><option value="نكات"></datalist></div>' +
    '<div class="fld"><label for="autoPostTimes">مواعيد النشر اليومية</label>' +
    '<input type="text" id="autoPostTimes" maxlength="63" placeholder="08:30, 20:15" '+
    'value="'+esc((editingAutoPost?.times||[]).join(", "))+'" '+(canManage?"":"disabled")+'>' +
    '<div class="meta">أدخل حتى 8 أوقات بصيغة 24 ساعة، مفصولة بفواصل. الإعداد الجديد يبدأ متوقفاً.</div></div>' +
    '<div class="fld"><label for="autoPostMode">طريقة اختيار المقتطف</label>' +
    '<select id="autoPostMode" '+(canManage?"":"disabled")+'>' +
    '<option value="length" '+(!AI_MODES.includes(editingAutoPost?.excerptMode)?"selected":"")+'>عدد أحرف محدد (بلا ذكاء)</option>' +
    '<option value="ai-meta" '+(editingAutoPost?.excerptMode==="ai-meta"?"selected":"")+'>ذكاء ميتا دائماً — كل المواضيع بما فيها القصص</option>' +
    '<option value="ai-nvidia" '+(editingAutoPost?.excerptMode==="ai-nvidia"?"selected":"")+'>NVIDIA مع الرجوع لميتا عند الفشل</option>' +
    '<option value="ai" '+(editingAutoPost?.excerptMode==="ai"?"selected":"")+'>تلقائي (ميتا بلا مفتاح · NVIDIA إن وُجد مفتاح)</option>' +
    '<option value="full" '+(editingAutoPost?.excerptMode==="full"?"selected":"")+'>المقال كاملاً بدون اختصار</option></select></div>' +
    '<div class="fld" id="autoPostAiFields" style="display:'+(AI_MODES.includes(editingAutoPost?.excerptMode)?"block":"none")+'"><label for="autoPostAiPrompt">تعليمات الذكاء للنشر (اختياري)</label>' +
    '<textarea id="autoPostAiPrompt" maxlength="2000" placeholder="مثال: اختر أهم المعلومات ورتبها في نقاط" '+(canManage?"":"disabled")+'>'+esc(editingAutoPost?.aiPrompt||"")+'</textarea>' +
    '<div class="meta">يُرسل المقال كاملاً (حتى 12000 حرف) إلى ميتا مهما كان الموضوع أو الطول. اختر «ذكاء ميتا دائماً» ليمرّ كل منشور — قصص وغيرها — على الذكاء.</div></div>' +
    '<div class="fld" id="autoPostLengthFields" style="display:'+((editingAutoPost?.excerptMode && editingAutoPost?.excerptMode!=="length")?"none":"block")+'"><label for="autoPostLength">الحد الأقصى لأحرف المقتطف</label>' +
    '<input type="number" id="autoPostLength" min="50" max="12000" step="1" value="'+esc(editingAutoPost?.excerptLength||500)+'" '+(canManage?"":"disabled")+'>' +
    '<div class="meta">من 50 إلى 12000 حرف، الافتراضي 500 حرف.</div></div>' +
    '<button class="btn btn-p btn-sm" data-auto-save '+(canManage?"":"disabled")+'>' +
    (editingAutoPost?"حفظ التعديل":"إضافة جدول نشر")+'</button> '+
    (editingAutoPost?'<button class="btn btn-s btn-sm" data-auto-cancel-edit>إلغاء التعديل</button>':"")+
    (!canManage?'<div class="meta" style="white-space:normal;margin-top:8px">تتطلب إدارة النشر التلقائي أن يكون رقم واتساب المرتبط مشرفاً.</div>':"")+
    '</div></div>' +
    '<div class="group-detail-block"><div class="group-detail-title">⏰ تذكيرات المجموعة</div>' +
    '<div class="meta" style="white-space:normal">ترسل رسالة في الأيام والأوقات المحددة بتوقيت الخرطوم. يمكنك إيقافها أو استئنافها أو حذفها. يتطلب الإعداد أن يكون البوت مشرفاً.</div>' +
    reminderRows +
    '<div class="auto-post-form"><div class="fld"><label for="groupReminderMessage">رسالة التذكير</label>' +
    '<textarea id="groupReminderMessage" maxlength="1000" '+(canManage?"":"disabled")+'>'+
    esc(editingReminder?.message||"")+'</textarea><div class="meta">حتى 1000 حرف.</div></div>' +
    '<div class="fld"><label for="groupReminderTime">وقت الإرسال</label><input id="groupReminderTime" type="time" value="'+
    esc(editingReminder?.time||"09:00")+'" '+(canManage?"":"disabled")+'></div>' +
    '<div class="fld"><div class="meta">أيام الإرسال</div><div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">'+reminderDayInputs+'</div></div>' +
    '<button class="btn btn-p btn-sm" data-reminder-save '+(canManage?"":"disabled")+'>'+
    (editingReminder?"حفظ التذكير":"إضافة وتفعيل التذكير")+'</button> '+
    (editingReminder?'<button class="btn btn-s btn-sm" data-reminder-cancel>إلغاء التعديل</button>':"")+
    (!canManage?'<div class="meta" style="white-space:normal;margin-top:8px">إدارة التذكيرات متاحة عندما يكون رقم واتساب المرتبط مشرفاً في المجموعة.</div>':"")+
    '</div></div>' +
    '<div class="group-detail-block"><div class="group-detail-title">جدولة فتح وإغلاق الكتابة</div>' +
    '<label class="group-message-toggle"><input id="groupLockScheduleEnabled" type="checkbox" style="width:18px;height:18px;margin:0" '+
    (detail.lockSchedule?.enabled?"checked":"")+'><span>تفعيل الجدولة اليومية</span></label>' +
    '<div class="fld"><label for="groupLockCloseTime">وقت قفل الكتابة</label><input id="groupLockCloseTime" type="time" value="'+
    esc(detail.lockSchedule?.closeTime||"22:00")+'"></div>' +
    '<div class="fld"><label for="groupLockOpenTime">وقت فتح الكتابة</label><input id="groupLockOpenTime" type="time" value="'+
    esc(detail.lockSchedule?.openTime||"07:00")+'"></div>' +
    '<div class="meta" style="white-space:normal">الأوقات بتوقيت الخرطوم. يتطلب تفعيل الجدولة أن يكون البوت مشرفاً. يراجع البوت حالة المجموعة كل 30 ثانية، ويعيد ضبطها حسب الجدول حتى لو تغيرت يدوياً.</div>' +
    (detail.lockSchedule?.lastError?'<div class="meta" style="white-space:normal;color:var(--danger);margin-top:8px">تعذّر تطبيق الجدولة: '+esc(detail.lockSchedule.lastError)+'</div>':"")+
    '<button class="btn btn-p btn-sm" data-group-lock-schedule-save>حفظ جدول الفتح والإغلاق</button></div>' +
    '<div class="group-detail-block"><div class="group-detail-title">إدارة المجموعة</div>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
    '<button class="btn btn-s btn-sm" data-group-action="rename" '+(canManage?"":"disabled")+'>تغيير الاسم</button>' +
    '<button class="btn btn-s btn-sm" data-group-action="description" '+(canManage?"":"disabled")+'>تغيير الوصف</button>' +
    '<button class="btn btn-s btn-sm" data-group-action="'+(detail.locked?"unlock":"lock")+'" '+(canManage?"":"disabled")+'>'+
    (detail.locked?"فتح الإرسال للأعضاء":"قصر الإرسال على المشرفين")+'</button></div>' +
    '<div class="meta" style="white-space:normal;margin-top:8px">تتطلب هذه التعديلات صلاحية المشرف وتأكيداً قبل التنفيذ.</div></div>' +
    '<div class="group-detail-block"><div class="group-detail-title">رابط الدعوة</div>' +
    '<button class="btn btn-s btn-sm" data-group-invite '+(canManage?"":"disabled")+'>عرض رابط الدعوة</button>' +
    '<button class="btn btn-s btn-sm" data-copy-group-invite '+(detail.inviteLink?"":"disabled")+'>نسخ</button>' +
    '<div class="group-invite-value" id="groupInviteValue">'+esc(detail.inviteLink||"لا يظهر الرابط إلا بعد طلبه.")+'</div></div>' +
    '<div style="display:flex;gap:8px;margin-top:6px">' +
    '<button class="btn btn-p" style="flex:1" data-group-message>📨 إرسال رسالة واحدة</button>' +
    '<button class="btn btn-s" onclick="closeSheet()">إغلاق</button></div>';

  sh.querySelectorAll("[data-group-setting]").forEach(button=>{
    button.addEventListener("click", ()=>toggleGroupSetting(button.dataset.groupSetting));
  });
  sh.querySelector("[data-link-warning-save]")?.addEventListener("click", saveGroupLinkWarningMessage);
  sh.querySelector("[data-word-filter-save]")?.addEventListener("click", saveGroupWordFilterSettings);
  sh.querySelector("[data-group-messages-save]")?.addEventListener("click", saveGroupMessageTemplates);
  sh.querySelector("[data-group-lock-schedule-save]")?.addEventListener("click", saveGroupLockSchedule);
  sh.querySelector("[data-reminder-save]")?.addEventListener("click", saveGroupReminder);
  sh.querySelector("[data-reminder-cancel]")?.addEventListener("click", ()=>{
    GROUP_REMINDER_EDIT_ID = null;
    renderGroupDetails();
  });
  sh.querySelectorAll("[data-reminder-edit]").forEach(button=>
    button.addEventListener("click", ()=>editGroupReminder(button.dataset.reminderEdit))
  );
  sh.querySelectorAll("[data-reminder-toggle]").forEach(button=>
    button.addEventListener("click", ()=>toggleGroupReminder(button.dataset.reminderToggle))
  );
  sh.querySelectorAll("[data-reminder-delete]").forEach(button=>
    button.addEventListener("click", ()=>deleteGroupReminder(button.dataset.reminderDelete))
  );
  const blocks = Array.from(sh.querySelectorAll('.group-detail-block'));
  const shortcuts = document.createElement('nav');
  shortcuts.className = 'group-shortcuts';
  shortcuts.setAttribute('aria-label', 'الانتقال إلى إعدادات المجموعة');
  blocks.forEach(block => {
    const title = block.querySelector('.group-detail-title')?.textContent;
    if (!title) return;
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = title;
    button.addEventListener('click', () => block.scrollIntoView({behavior:'smooth',block:'start'}));
    shortcuts.appendChild(button);
  });
  if (blocks[0]) blocks[0].before(shortcuts);
  sh.querySelector('[data-copy-description]')?.addEventListener('click', copyGroupDescription);
  sh.querySelectorAll("[data-group-action]").forEach(button=>{
    button.addEventListener("click", ()=>runGroupAdminAction(button.dataset.groupAction));
  });
  sh.querySelector("[data-group-invite]")?.addEventListener("click", showGroupInvite);
  sh.querySelector("[data-copy-group-invite]")?.addEventListener("click", copyGroupInvite);
  sh.querySelector("[data-group-message]")?.addEventListener("click", ()=>openGroupMessageSheet(detail.id));
  sh.querySelector("[data-auto-save]")?.addEventListener("click", saveGroupAutoPost);
  sh.querySelector("[data-auto-cancel-edit]")?.addEventListener("click", ()=>{
    AUTO_POST_EDIT_ID = null;
    renderGroupDetails();
  });
  sh.querySelectorAll("[data-auto-edit]").forEach(button=>
    button.addEventListener("click", ()=>editGroupAutoPost(button.dataset.autoEdit))
  );
  sh.querySelectorAll("[data-auto-test]").forEach(button=>
    button.addEventListener("click", ()=>testGroupAutoPost(button.dataset.autoTest, button))
  );
  sh.querySelector("#autoPostMode")?.addEventListener("change", (event) => {
    const ai = AI_MODES.includes(event.target.value);
    sh.querySelector("#autoPostAiFields").style.display = ai ? "block" : "none";
    sh.querySelector("#autoPostLengthFields").style.display = event.target.value === "length" ? "block" : "none";
  });
  sh.querySelectorAll("[data-auto-publish]").forEach(button=>
    button.addEventListener("click", ()=>publishGroupAutoPost(button.dataset.autoPublish, button))
  );
  sh.querySelectorAll("[data-auto-toggle]").forEach(button=>
    button.addEventListener("click", ()=>toggleGroupAutoPost(button.dataset.autoToggle))
  );
  sh.querySelectorAll("[data-auto-delete]").forEach(button=>
    button.addEventListener("click", ()=>deleteGroupAutoPost(button.dataset.autoDelete))
  );
}

function editGroupAutoPost(autoPostId){
  if (!GROUP_DETAIL) return;
  AUTO_POST_EDIT_ID = autoPostId;
  renderGroupDetails();
  document.getElementById("autoPostTopic")?.focus();
}

async function saveGroupAutoPost(){
  if (!GROUP_DETAIL) return;
  const topic = String(document.getElementById("autoPostTopic")?.value||"").trim();
  const times = String(document.getElementById("autoPostTimes")?.value||"").trim();
  const excerptMode = String(document.getElementById("autoPostMode")?.value || "length");
  const aiPrompt = String(document.getElementById("autoPostAiPrompt")?.value || "").trim();
  const excerptLength = Number(document.getElementById("autoPostLength")?.value) || 500;
  if (excerptMode === "length" && (!Number.isInteger(excerptLength) || excerptLength < 50 || excerptLength > 12000)) return toast("⚠️ حدد طول المقتطف بين 50 و12000 حرف");
  if (!topic || !times) return toast("⚠️ أدخل نوع المحتوى ومواعيد النشر");
  const button = document.querySelector("[data-auto-save]");
  const editing = !!AUTO_POST_EDIT_ID;
  if (button) { button.disabled = true; button.textContent = "جارٍ الحفظ…"; }
  try {
    await api("/api/fw/groups/autopost/save", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      autoPostId: AUTO_POST_EDIT_ID,
      topic,
      times,
      excerptLength,
      excerptMode,
      aiPrompt
    });
    AUTO_POST_EDIT_ID = null;
    toast(editing?"✅ تم تحديث الجدول":"✅ تمت إضافة الجدول وهو متوقف");
    await openGroupDetails(GROUP_DETAIL.id);
  } catch(e) {
    toast("❌ "+e.message);
    if (button) { button.disabled = false; button.textContent = editing?"حفظ التعديل":"إضافة جدول نشر"; }
  }
}

async function toggleGroupAutoPost(autoPostId){
  if (!GROUP_DETAIL) return;
  const item = (GROUP_DETAIL.autoPosts||[]).find(entry=>entry.id===autoPostId);
  if (!item) return toast("❌ إعداد النشر غير موجود");
  const enabled = !item.enabled;
  if (!confirm(enabled
    ? "سينشر البوت عنوان المقال ومقتطفه بدون رابط أو اسم الكاتب من موضوع في الأوقات المحددة. هل تريد التفعيل؟"
    : "إيقاف النشر التلقائي لهذا الجدول؟")) return;
  try {
    await api("/api/fw/groups/autopost/toggle", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      autoPostId,
      enabled
    });
    toast(enabled?"✅ تم تفعيل الجدول":"⏸️ تم إيقاف الجدول");
    await openGroupDetails(GROUP_DETAIL.id);
  } catch(e) { toast("❌ "+e.message); }
}

async function testGroupAutoPost(autoPostId, button){
  if (!GROUP_DETAIL) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "جارٍ اختبار المصدر…";
  const preview = Array.from(document.querySelectorAll("[data-auto-preview]"))
    .find(element=>element.dataset.autoPreview===autoPostId);
  if (preview) preview.textContent = "جارٍ جلب المقال ونصه من موضوع…";
  try {
    const item = await api("/api/fw/groups/autopost/test", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      autoPostId
    });
    if (preview) preview.innerHTML = '<div><strong>'+esc(item.title)+'</strong></div><div style="white-space:pre-wrap;margin:7px 0">'+esc(String(item.content||""))+'</div><a href="'+esc(item.url)+'" target="_blank" rel="noopener noreferrer">فتح المصدر في موضوع</a>';
    toast("✅ نجح اختبار الجلب؛ لم تُرسل رسالة للمجموعة");
  } catch(e) {
    if (preview) preview.innerHTML = '<div class="auto-post-error">'+esc(e.message)+'</div>';
    toast("❌ "+e.message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function publishGroupAutoPost(autoPostId, button){
  if (!GROUP_DETAIL) return;
  if (!confirm("سيتم نشر عنوان المقال ومقتطفه بدون رابط أو اسم الكاتب في المجموعة الآن. هل تريد المتابعة؟")) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "جارٍ النشر…";
  try {
    const result = await api("/api/fw/groups/autopost/publish", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      autoPostId
    });
    toast("✅ تم نشر عنوان المقال ومقتطفه");
    await openGroupDetails(GROUP_DETAIL.id);
  } catch(e) {
    toast("❌ "+e.message);
    button.disabled = false;
    button.textContent = original;
  }
}

async function deleteGroupAutoPost(autoPostId){
  if (!GROUP_DETAIL || !confirm("حذف هذا الجدول؟ سيبقى سجل الروابط محفوظاً لمنع تكرارها.")) return;
  try {
    await api("/api/fw/groups/autopost/delete", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      autoPostId
    });
    if (AUTO_POST_EDIT_ID === autoPostId) AUTO_POST_EDIT_ID = null;
    toast("🗑 تم حذف الجدول");
    await openGroupDetails(GROUP_DETAIL.id);
  } catch(e) { toast("❌ "+e.message); }
}

async function toggleGroupSetting(setting){
  if (!GROUP_DETAIL) return;
  const current = setting === "antiLink" ? GROUP_DETAIL.antiLinkEnabled : GROUP_DETAIL.inspectInviteEnabled;
  try {
    const result = await api("/api/fw/groups/settings", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      setting,
      enabled: !current
    });
    GROUP_DETAIL = { ...GROUP_DETAIL, ...result };
    renderGroupDetails();
    toast("✅ تم تحديث إعداد المجموعة");
  } catch(e) {
    toast("❌ " + e.message);
  }
}

async function saveGroupLinkWarningMessage(){
  if (!GROUP_DETAIL) return;
  try {
    const result = await api("/api/fw/groups/link-warning", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      message: document.getElementById("antiLinkWarningMessage")?.value || ""
    });
    GROUP_DETAIL = {
      ...GROUP_DETAIL,
      groupMessages: { ...(GROUP_DETAIL.groupMessages||{}), ...result }
    };
    renderGroupDetails();
    toast("✅ تم حفظ رسالة تنبيه الروابط");
  } catch(e) {
    toast("❌ "+e.message);
  }
}

async function saveGroupWordFilterSettings(){
  if (!GROUP_DETAIL) return;
  try {
    const result = await api("/api/fw/groups/word-filter", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      enabled: !!document.getElementById("bannedWordsEnabled")?.checked,
      words: document.getElementById("bannedWords")?.value || "",
      warningMessage: document.getElementById("bannedWordWarningMessage")?.value || ""
    });
    GROUP_DETAIL = {
      ...GROUP_DETAIL,
      groupMessages: { ...(GROUP_DETAIL.groupMessages||{}), ...result }
    };
    renderGroupDetails();
    toast(result.bannedWordsEnabled ? "✅ تم تفعيل فلتر الكلمات" : "✅ تم إيقاف فلتر الكلمات");
  } catch(e) {
    toast("❌ "+e.message);
  }
}

async function saveGroupMessageTemplates(){
  if (!GROUP_DETAIL) return;
  try {
    const result = await api("/api/fw/groups/messages", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      welcomeEnabled: !!document.getElementById("welcomeEnabled")?.checked,
      welcomeMessage: document.getElementById("welcomeMessage")?.value || "",
      goodbyeEnabled: !!document.getElementById("goodbyeEnabled")?.checked,
      goodbyeMessage: document.getElementById("goodbyeMessage")?.value || ""
    });
    GROUP_DETAIL = {
      ...GROUP_DETAIL,
      groupMessages: { ...(GROUP_DETAIL.groupMessages||{}), ...result }
    };
    renderGroupDetails();
    toast("✅ تم حفظ رسائل الترحيب والوداع");
  } catch(e) {
    toast("❌ "+e.message);
  }
}

async function saveGroupLockSchedule(){
  if (!GROUP_DETAIL) return;
  try {
    const result = await api("/api/fw/groups/lock-schedule", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      enabled: !!document.getElementById("groupLockScheduleEnabled")?.checked,
      closeTime: document.getElementById("groupLockCloseTime")?.value || "",
      openTime: document.getElementById("groupLockOpenTime")?.value || ""
    });
    GROUP_DETAIL = { ...GROUP_DETAIL, lockSchedule: result };
    renderGroupDetails();
    toast(result.enabled ? "✅ تم تفعيل جدول فتح وإغلاق القروب" : "✅ تم إيقاف جدول المجموعة");
  } catch(e) {
    toast("❌ "+e.message);
  }
}

function editGroupReminder(reminderId){
  if (!GROUP_DETAIL) return;
  GROUP_REMINDER_EDIT_ID = reminderId;
  renderGroupDetails();
  document.getElementById("groupReminderMessage")?.focus();
}

async function saveGroupReminder(){
  if (!GROUP_DETAIL) return;
  const message = String(document.getElementById("groupReminderMessage")?.value||"").trim();
  const time = String(document.getElementById("groupReminderTime")?.value||"").trim();
  const days = Array.from(document.querySelectorAll('input[name="groupReminderDay"]:checked'))
    .map(input=>Number(input.value));
  if (!message) return toast("⚠️ اكتب رسالة التذكير");
  if (!days.length) return toast("⚠️ اختر يوماً واحداً على الأقل");
  const button = document.querySelector("[data-reminder-save]");
  const editing = !!GROUP_REMINDER_EDIT_ID;
  if (button) { button.disabled = true; button.textContent = "جارٍ الحفظ…"; }
  const groupId = GROUP_DETAIL.id;
  try {
    await api("/api/fw/groups/reminders/save", {
      id: groupId,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      reminderId: GROUP_REMINDER_EDIT_ID,
      message,
      time,
      days
    });
    GROUP_REMINDER_EDIT_ID = null;
    toast(editing?"✅ تم تحديث التذكير":"✅ تمت إضافة التذكير وتفعيله");
    await openGroupDetails(groupId);
  } catch(e) {
    toast("❌ "+e.message);
    if (button) { button.disabled = false; button.textContent = editing?"حفظ التذكير":"إضافة وتفعيل التذكير"; }
  }
}

async function toggleGroupReminder(reminderId){
  if (!GROUP_DETAIL) return;
  const item = (GROUP_DETAIL.reminders||[]).find(entry=>entry.id===reminderId);
  if (!item) return toast("❌ التذكير غير موجود");
  const enabled = !item.enabled;
  if (!confirm(enabled?"استئناف إرسال هذا التذكير؟":"إيقاف هذا التذكير؟")) return;
  const groupId = GROUP_DETAIL.id;
  try {
    await api("/api/fw/groups/reminders/toggle", {
      id: groupId,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      reminderId,
      enabled
    });
    toast(enabled?"✅ تم استئناف التذكير":"⏸️ تم إيقاف التذكير");
    await openGroupDetails(groupId);
  } catch(e) { toast("❌ "+e.message); }
}

async function deleteGroupReminder(reminderId){
  if (!GROUP_DETAIL || !confirm("حذف هذا التذكير نهائياً؟")) return;
  const groupId = GROUP_DETAIL.id;
  try {
    await api("/api/fw/groups/reminders/delete", {
      id: groupId,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      reminderId
    });
    if (GROUP_REMINDER_EDIT_ID === reminderId) GROUP_REMINDER_EDIT_ID = null;
    toast("🗑 تم حذف التذكير");
    await openGroupDetails(groupId);
  } catch(e) { toast("❌ "+e.message); }
}

async function runGroupAdminAction(action){
  if (!GROUP_DETAIL) return;
  let value = "";
  if (action === "rename") {
    value = window.prompt("اكتب الاسم الجديد (حتى 25 حرفاً):", GROUP_DETAIL.name||"");
    if (value === null) return;
  } else if (action === "description") {
    value = window.prompt("اكتب وصف المجموعة الجديد:", GROUP_DETAIL.description||"");
    if (value === null) return;
  } else {
    const promptText = action === "lock"
      ? "سيتم قصر إرسال الرسائل على المشرفين. هل تريد المتابعة؟"
      : "سيُسمح لجميع الأعضاء بإرسال الرسائل. هل تريد المتابعة؟";
    if (!confirm(promptText)) return;
  }
  try {
    await api("/api/fw/groups/action", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || "",
      action,
      value
    });
    toast("✅ تم تحديث إعداد المجموعة");
    await openGroupDetails(GROUP_DETAIL.id);
  } catch(e) {
    toast("❌ " + e.message);
  }
}

async function showGroupInvite(){
  if (!GROUP_DETAIL) return;
  const button = document.querySelector("[data-group-invite]");
  if (button) { button.disabled = true; button.textContent = "جارٍ جلب الرابط…"; }
  try {
    const result = await api("/api/fw/groups/invite", {
      id: GROUP_DETAIL.id,
      phoneNumber: GROUP_DETAIL.phoneNumber || ""
    });
    GROUP_DETAIL.inviteLink = result.link;
    const value = document.getElementById("groupInviteValue");
    if (value) value.textContent = result.link;
    const copyButton = document.querySelector("[data-copy-group-invite]");
    if (copyButton) copyButton.disabled = false;
  } catch(e) {
    toast("❌ " + e.message);
  } finally {
    if (button) { button.disabled = false; button.textContent = "عرض رابط الدعوة"; }
  }
}

async function copyGroupDescription(){
  const text = GROUP_DETAIL?.description;
  if (!text) return toast('لا يوجد وصف لنسخه');
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const input = document.createElement('textarea'); input.value = text;
      input.style.position = 'fixed'; input.style.opacity = '0'; document.body.appendChild(input);
      input.select(); const ok = document.execCommand('copy'); input.remove();
      if (!ok) throw new Error('copy failed');
    }
    toast('✅ تم نسخ وصف المجموعة');
  } catch { toast('تعذّر النسخ من هذا المتصفح'); }
}

async function copyGroupInvite(){
  if (!GROUP_DETAIL?.inviteLink || !navigator.clipboard?.writeText) return toast("تعذّر نسخ الرابط من هذا المتصفح");
  try {
    await navigator.clipboard.writeText(GROUP_DETAIL.inviteLink);
    toast("✅ تم نسخ رابط الدعوة");
  } catch(e) {
    toast("تعذّر نسخ الرابط من هذا المتصفح");
  }
}

let GROUP_MESSAGE = null;
function openGroupMessageSheet(groupId){
  const group = ST.groups.find(item=>item.id===groupId);
  if (!group) return toast("❌ المجموعة غير موجودة في قائمتك");
  GROUP_MESSAGE = { id:group.id, name:group.name||group.id, phoneNumber:group.phoneNumber||"" };
  const sh = document.getElementById("sheet");
  sh.innerHTML =
    '<div class="grip"></div>' +
    '<h2>📨 رسالة واحدة إلى المجموعة</h2>' +
    '<div class="meta" style="margin:-8px 0 16px">' + esc(GROUP_MESSAGE.name) + '</div>' +
    '<div class="fld"><label for="groupMessageText">نص الرسالة</label>' +
    '<textarea id="groupMessageText" maxlength="3500" placeholder="اكتب رسالتك للمجموعة"></textarea>' +
    '<div class="meta">إرسال يدوي واحد فقط. لا يوجد تكرار أو بث.</div></div>' +
    '<div style="display:flex;gap:8px;margin-top:6px">' +
    '<button class="btn btn-p" id="sendGroupMessageBtn" style="flex:1" onclick="sendGroupMessage()">إرسال</button>' +
    '<button class="btn btn-s" onclick="closeSheet()">إلغاء</button></div>';
  document.getElementById("sheetBg").classList.add("open");
  sh.classList.add("open");
  document.getElementById("groupMessageText").focus();
}

async function sendGroupMessage(){
  const text = String(document.getElementById("groupMessageText")?.value||"").trim();
  if (!GROUP_MESSAGE) return toast("❌ اختر مجموعة أولاً");
  if (!text || text.length > 3500) return toast("⚠️ اكتب رسالة من 1 إلى 3500 حرف");
  if (!confirm("إرسال رسالة واحدة إلى مجموعة " + GROUP_MESSAGE.name + "؟")) return;
  const button = document.getElementById("sendGroupMessageBtn");
  button.disabled = true;
  button.textContent = "جارٍ الإرسال…";
  try {
    await api("/api/fw/groups/send", {
      id: GROUP_MESSAGE.id,
      phoneNumber: GROUP_MESSAGE.phoneNumber,
      text
    });
    toast("✅ تم إرسال رسالة واحدة إلى المجموعة");
    closeSheet();
  } catch(e) {
    toast("❌ " + e.message);
    button.disabled = false;
    button.textContent = "إرسال";
  }
}

// صور الدردشات — كسولة ومخزّنة
function lazyPics(){
  document.querySelectorAll(".avatar[data-jid]").forEach(async el=>{
    const jid = el.dataset.jid;
    if (picCache[jid] === null) return;
    if (picCache[jid]) { el.innerHTML = '<img src="'+picCache[jid]+'">'; return; }
    try {
      const r = await api("/api/fw/pic?jid=" + encodeURIComponent(jid) + "&token=" + TOKEN);
      picCache[jid] = r.url || null;
      if (r.url) el.innerHTML = '<img src="'+r.url+'" onerror="this.remove()">';
    } catch(e){ picCache[jid] = null; }
  });
}

// ─── شاشة إنشاء/تعديل قاعدة ─────────────────────────────────────
let SHEET = { srcSel:[], dstSel:[], dst:null, flags:{}, editing:null, num:null };

function openRuleSheet(ruleId){
  const r = ruleId ? ST.rules.find(x=>x.id===ruleId) : null;
  SHEET = {
    editing: r ? r.id : null,
    srcSel: r ? [...(r.sources || [])] : [],
    // [FIX-SHEET v8.88.0] 🐞 نقطة واحدة: كانت هذه لا تُهيّئ dstSel إطلاقاً
    // ⇒ كل مسار يقرأ SHEET.dstSel.length يرمي «undefined.length» فيموت
    // الزر بلا أي رسالة. القاعدات القديمة لها destination واحد فقط.
    dstSel: r ? (Array.isArray(r.destinations) && r.destinations.length
      ? [...r.destinations]
      : (r.destination ? [r.destination] : [])) : [],
    dst: r ? r.destination : null,
    num: r ? r.sourceNumber : (ST.numbers[0] || null),
    flags: {
      blockLinks: !!r?.blockLinks, blockImages: !!r?.blockImages,
      blockVideos: !!r?.blockVideos, blockAudios: !!r?.blockAudios, noForward: !!r?.noForward,
    },
    name: r?.name || "",
  };
  drawSheet();
  document.getElementById("sheetBg").classList.add("open");
  document.getElementById("sheet").classList.add("open");
}
function closeSheet(){
  document.getElementById("sheetBg").classList.remove("open");
  document.getElementById("sheet").classList.remove("open");
}

function drawSheet(){
  const sh = document.getElementById("sheet");
  const all = [...ST.channels.map(c=>({...c,_t:"ch"})), ...ST.groups.map(g=>({...g,_t:"gr"}))];
  const dstAll = [...ST.groups.map(g=>({...g,_t:"gr"})), ...ST.channels.map(c=>({...c,_t:"ch"}))];
  const f = SHEET.flags;
  sh.innerHTML =
    '<div class="grip"></div>' +
    '<h2>' + (SHEET.editing ? "✏️ تعديل القاعدة" : "➕ قاعدة تحويل جديدة") + '</h2>' +

    (ST.numbers.length > 1 ?
      '<div class="fld"><label>📱 رقم الواتساب</label><div class="pick" style="max-height:130px">' +
      ST.numbers.map(n =>
        '<div class="it '+(SHEET.num===n?"sel":"")+'" onclick="SHEET.num=&quot;'+n+'&quot;;drawSheet()"><span class="chk">✓</span>'+esc(n)+'</div>'
      ).join("") + '</div></div>'
    : "") +

    '<div class="fld"><label>📥 المصادر — اختر واحداً أو أكثر ' +
      '<span class="chip" style="margin-inline-start:6px">' + SHEET.srcSel.length + ' محدد</span></label>' +
    '<div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap">' +
      '<button class="btn btn-sm" onclick="pickAll(&quot;src&quot;,true)">✓ الكل</button>' +
      '<button class="btn btn-sm" onclick="pickAll(&quot;src&quot;,false)">✕ لا شيء</button>' +
      '<button class="btn btn-sm" onclick="pickInvert(&quot;src&quot;)">⇄ عكس</button>' +
    '</div>' +
    '<input type="text" id="srcFilter" placeholder="🔍 ابحث بالاسم…" oninput="filterPick(this,&quot;srcPick&quot;)" style="margin-bottom:8px">' +
    '<div class="pick" id="srcPick">' +
    (all.length ? all.map(x =>
      '<div class="it '+(SHEET.srcSel.includes(x.id)?"sel":"")+'" data-nm="'+esc((x.name||"").toLowerCase())+'" onclick="togSrc(&quot;'+esc(x.id)+'&quot;)">' +
      '<span class="chk">✓</span>' + (x._t==="ch"?"📺 ":"👥 ") + esc(x.name) + '</div>'
    ).join("") : '<div class="it" style="color:var(--mut)">لا توجد عناصر — أضف قنوات أو حدّث المجموعات أولاً</div>') +
    '</div></div>' +

    '<div class="fld"><label>📤 الوجهات — اختر واحدة أو أكثر <span class="chip" style="margin-inline-start:6px">' + SHEET.dstSel.length + ' محدد</span></label>' +
    '<div style="display:flex;gap:6px;margin-bottom:8px">' +
      '<button type="button" class="btn btn-sm" onclick="pickAll(&quot;dst&quot;,true)">✓ الكل</button>' +
      '<button type="button" class="btn btn-sm" onclick="pickAll(&quot;dst&quot;,false)">✕ لا شيء</button>' +
      '<button type="button" class="btn btn-sm" onclick="pickInvert(&quot;dst&quot;)">⇄ عكس</button>' +
    '</div>' +
    '<input type="text" placeholder="🔍 فلترة سريعة…" oninput="filterPick(this,&quot;dstPick&quot;)" style="margin-bottom:8px">' +
    '<div class="pick" id="dstPick">' +
    (dstAll.length ? dstAll.map(x =>
      '<div class="it '+(SHEET.dstSel.includes(x.id)?"sel":"")+'" data-nm="'+esc((x.name||"").toLowerCase())+'" onclick="togDst(&quot;'+esc(x.id)+'&quot;)">' +
      '<span class="chk">✓</span>' + (x._t==="ch"?"📺 ":"👥 ") + esc(x.name) + '</div>'
    ).join("") : '<div class="it" style="color:var(--mut)">لا توجد عناصر</div>') +
    '</div>' +
    '<div style="margin-top:8px"><input type="text" id="dstPhone" placeholder="👤 أضف رقماً مباشرة: 9665XXXXXXXX (Enter)" onkeydown="if(event.key===&quot;Enter&quot;){event.preventDefault();addDstPhone(this.value);}"></div>' +
    (SHEET.dstSel.filter(x=>x.endsWith("@s.whatsapp.net")).length
      ? '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">' + SHEET.dstSel.filter(x=>x.endsWith("@s.whatsapp.net")).map(x=>
          '<span class="chip">👤 '+esc(x.split("@")[0])+' <b onclick="rmDst(&quot;'+esc(x)+'&quot;)" style="cursor:pointer">✕</b></span>').join("") + '</div>'
      : '') +
    '</div>' +

    '<div class="fld"><label>⚙️ خيارات التحويل</label><div class="flags">' +
    flagBtn("blockLinks","🚫 حذف الروابط") + flagBtn("noForward","↩️ بدون علامة توجيه") +
    flagBtn("blockImages","🚫 حذف الصور") + flagBtn("blockVideos","🚫 حذف الفيديو") +
    flagBtn("blockAudios","🚫 حذف الصوت") +
    '</div></div>' +

    '<div class="fld"><label>🏷️ اسم القاعدة (اختياري)</label>' +
    '<input type="text" id="ruleName" placeholder="يُولَّد تلقائياً إن تُرك فارغاً" value="'+esc(SHEET.name||"")+'"></div>' +

    '<div style="display:flex;gap:8px;margin-top:6px">' +
    '<button class="btn btn-p" style="flex:1" onclick="saveRule()">💾 ' + (SHEET.editing?"حفظ التعديلات":"إنشاء القاعدة") + '</button>' +
    (SHEET.editing ? '<button class="btn btn-d" onclick="delRule()">🗑 حذف</button>' : "") +
    '</div>';
}
function flagBtn(k, label){
  return '<div class="flag '+(SHEET.flags[k]?"on":"")+'" onclick="SHEET.flags.'+k+'=!SHEET.flags.'+k+';drawSheet()">' +
    '<span>'+(SHEET.flags[k]?"✅":"⬜")+'</span> '+label+'</div>';
}
// [FORWARD-V2 v8.81.0] اختيار جماعي للمصادر
function pickAll(kind, on){
  const all = [...ST.channels.map(c=>c.id), ...ST.groups.map(g=>g.id)];
  // [MULTI-DEST v8.85.0] اختيار جماعي للمصادر والوجهات
  if (kind === "src") { SHEET.srcSel = on ? [...all] : []; drawSheet(); }
  else if (kind === "dst") {
    // نُبقي الأرقام الشخصية المضافة يدوياً — «لا شيء» يمسح المعروض فقط
    const manual = SHEET.dstSel.filter(x => x.endsWith("@s.whatsapp.net"));
    SHEET.dstSel = on ? [...all] : [];
    if (!on) SHEET.dstSel = []; else SHEET.dstSel = [...new Set([...SHEET.dstSel, ...manual])];
    SHEET.dst = SHEET.dstSel[0] || null;
    drawSheet();
  }
}
function pickInvert(kind){
  const all = [...ST.channels.map(c=>c.id), ...ST.groups.map(g=>g.id)];
  if (kind === "src") {
    SHEET.srcSel = all.filter(id => !SHEET.srcSel.includes(id));
    drawSheet();
  } else if (kind === "dst") {
    SHEET.dstSel = all.filter(id => !SHEET.dstSel.includes(id));
    SHEET.dst = SHEET.dstSel[0] || null;
    drawSheet();
  }
}
// [MULTI-DEST v8.85.0] تبديل وجهة واحدة داخل قائمة متعددة
function togDst(id){
  const i = SHEET.dstSel.indexOf(id);
  if (i >= 0) SHEET.dstSel.splice(i, 1); else SHEET.dstSel.push(id);
  SHEET.dst = SHEET.dstSel[0] || null;
  drawSheet();
}
function rmDst(id){
  SHEET.dstSel = SHEET.dstSel.filter(x => x !== id);
  SHEET.dst = SHEET.dstSel[0] || null;
  drawSheet();
}
// إضافة رقم شخص يدوياً — «غير لازم تكون مالكه»
function addDstPhone(raw){
  const d = String(raw||"").replace(/\D/g,"");
  if (d.length < 7) return toast("⚠️ رقم غير صالح");
  const jid = d + "@s.whatsapp.net";
  if (!SHEET.dstSel.includes(jid)) SHEET.dstSel.push(jid);
  SHEET.dst = SHEET.dstSel[0] || null;
  drawSheet();
}

function togSrc(id){
  const i = SHEET.srcSel.indexOf(id);
  if (i>=0) SHEET.srcSel.splice(i,1); else SHEET.srcSel.push(id);
  drawSheet();
}
function dstFromPhone(v){
  const d = v.replace(/\\D/g,"");
  // [MULTI-DEST v8.85.0] الرقم يُضاف للوجهات لا يستبدلها
  if (d.length >= 7) {
    const jid = d + "@s.whatsapp.net";
    if (!SHEET.dstSel.includes(jid)) SHEET.dstSel.push(jid);
    SHEET.dst = SHEET.dstSel[0] || null;
  }
}
function filterPick(inp, pickId){
  const q = inp.value.trim().toLowerCase();
  document.querySelectorAll("#"+pickId+" .it").forEach(el=>{
    el.style.display = (!q || (el.dataset.nm||"").includes(q)) ? "" : "none";
  });
}

async function saveRule(){
  const name = document.getElementById("ruleName")?.value?.trim() || "";
  // [FORWARD-V2 v8.81.0] تحقق محلي قبل أي طلب — رسائل واضحة بلا أخطاء غامضة
  // [MULTI-DEST v8.85.0] 🎯 عدد حرّ من المصادر والوجهات — بلا شرط ملكية
  if (!SHEET.srcSel.length) return toast("⚠️ اختر مصدراً واحداً على الأقل (مجموعة أو قناة أو رقم)");
  if (!SHEET.dstSel.length) return toast("⚠️ اختر وجهة واحدة على الأقل");
  const _clash = SHEET.srcSel.filter(x => SHEET.dstSel.includes(x));
  if (_clash.length) return toast("⚠️ هذه العناصر مصدر ووجهة معاً: " + _clash[0].split("@")[0]);
  if (!SHEET.num && ST.numbers.length > 1) return toast("⚠️ اختر رقم الواتساب الناقل");
  // منع التكرار: نفس المصادر ونفس الوجهات تماماً
  const _dstKey = [...SHEET.dstSel].sort().join(",");
  const dup = ST.rules.find(r => {
    if (r.id === SHEET.editing) return false;
    const rd = (Array.isArray(r.destinations) && r.destinations.length ? r.destinations : (r.destination ? [r.destination] : []));
    if ([...rd].sort().join(",") !== _dstKey) return false;
    return Array.isArray(r.sources) && r.sources.length === SHEET.srcSel.length &&
      SHEET.srcSel.every(x => r.sources.includes(x));
  });
  if (dup) return toast("⚠️ توجد قاعدة مطابقة: " + (dup.name || ""));
  const btn = event?.target; if (btn) { btn.disabled = true; btn.textContent = "⏳ جارٍ الحفظ…"; }
  try {
    if (SHEET.editing) {
      await api("/api/fw/rule/update", { id: SHEET.editing, patch: {
        sources: SHEET.srcSel, destinations: SHEET.dstSel, destination: SHEET.dstSel[0], sourceNumber: SHEET.num,
        ...SHEET.flags, ...(name ? {name} : {}),
      }});
      toast("✅ تم حفظ التعديلات");
    } else {
      await api("/api/fw/rule/create", {
        sources: SHEET.srcSel, destinations: SHEET.dstSel, destination: SHEET.dstSel[0], sourceNumber: SHEET.num,
        ...SHEET.flags, ...(name ? {name} : {}),
      });
      toast("✅ تم إنشاء القاعدة");
    }
    closeSheet(); await load();
  } catch(e){ toast("❌ " + e.message); }
}

async function delRule(){
  if (!confirm("حذف هذه القاعدة نهائياً؟")) return;
  try { await api("/api/fw/rule/delete", { id: SHEET.editing }); toast("🗑 تم حذف القاعدة"); closeSheet(); await load(); }
  catch(e){ toast("❌ " + e.message); }
}

load();
setInterval(()=>{if(!document.hidden)load()}, 30000);
</script>
<script defer src="/chats-web.js?v=8.94.2" onload="if (typeof TAB !== 'undefined' && TAB === 'chats') render()"></script>
<script defer src="/group-chat-web.js?v=8.94.2"></script>
</body>
</html>`;
