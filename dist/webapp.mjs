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
import * as TgSend from "./lib/tg-send.mjs";
import {
  webGetOverview,
  refreshUserChannelMetadata,
  webToggleGroupPin,
  webPreviewChannel,
  webAddChannel,
  webDeleteChannel,
  webRefreshGroups,
  webResolveGroupSocket,
  webSendGroupMessage,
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

// Member lists contain phone/JID data and long-running actions, so this
// surface requires the per-user web-app token even though the legacy web app
// owner fallback remains enabled for the older panels.
function strictGuard(handler) {
  return async (req, res) => {
    const token = req?.query?.token
      || req?.headers?.["x-webapp-token"]
      || (req?.headers?.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token || !userForToken(token)) {
      return res.status(401).json({ error: "غير مصرح — أرسل رمز الويب آب" });
    }
    return guard(handler)(req, res);
  };
}

const PERSONS_HTML = String.raw`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>الأشخاص والانضمام التلقائي</title><style>
:root{color-scheme:dark;--bg:#0b1020;--card:#151c30;--line:#2b3858;--txt:#edf3ff;--mut:#9eacce;--ok:#34d399;--warn:#fbbf24;--bad:#fb7185}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.6 system-ui,Tahoma,Arial;padding:18px;max-width:1100px;margin-inline:auto}h1{font-size:24px;margin:0 0 4px}.mut{color:var(--mut);font-size:13px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;margin-top:16px}.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:15px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.row>*{flex:1;min-width:120px}label{display:flex;gap:8px;align-items:center;margin:8px 0}input,select{width:100%;background:#0f172a;color:var(--txt);border:1px solid var(--line);border-radius:9px;padding:9px;font:inherit}input[type=checkbox]{width:auto;accent-color:var(--ok)}button{border:0;border-radius:9px;padding:9px 12px;background:var(--ok);color:#06251a;font-weight:700;cursor:pointer}button.danger{background:var(--bad);color:#360611}button.secondary{background:#293858;color:var(--txt)}button:disabled{opacity:.55;cursor:wait}.person{border-top:1px solid var(--line);padding:11px 0}.person:first-child{border-top:0}.person-head{display:flex;justify-content:space-between;gap:10px;align-items:center}.person small{display:block;color:var(--mut);direction:ltr;text-align:right}.person-tools{display:flex;gap:10px;flex-wrap:wrap;margin-top:7px;font-size:13px}.person-tools label{margin:0}.status{min-height:25px;color:var(--ok);margin-top:8px}.error{color:var(--bad)}a{color:var(--ok)}.pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 8px;color:var(--mut);font-size:12px}.list{max-height:520px;overflow:auto}.empty{padding:20px 0;color:var(--mut)}details{margin-top:8px}summary{cursor:pointer;color:var(--ok)}.wide{grid-column:1/-1}</style></head><body><h1>👥 الأشخاص المعروفون</h1><div class="mut">المصدر التلقائي هو جهات اتصال WhatsApp الفعلية فقط. لا يتحول مرسل الرسالة أو عضو المجموعة إلى شخص معروف لمجرد ظهوره، والقائمة المحفوظة هي مصدر الحقيقة لتحديد المجهولين.</div><p><a href="/webapp" onclick="location.href='/webapp'+location.search;return false">← العودة إلى الويب آب</a></p><div class="grid"><section class="card"><div class="row"><h2 style="margin:0;flex:2">القائمة <span id="count" class="pill">0</span></h2><button id="sync" class="secondary">🔄 مزامنة WhatsApp</button></div><div class="row" style="margin-top:8px"><select id="syncPhone"><option value="">الرقم النشط تلقائياً</option></select></div><div class="mut">المزامنة تقرأ جهات الاتصال المعروفة من الرقم المحدد أو الرقم النشط، ولا تقرأ جلسة WhatsApp أو تحفظها.</div><div class="row" style="margin-top:10px"><input id="jid" inputmode="tel" placeholder="رقم مع رمز الدولة، مثال 249912345678"><input id="name" placeholder="الاسم الاختياري"><button id="add">إضافة يدوية</button></div><div id="people" class="list"><div class="empty">جارٍ التحميل…</div></div><div id="peopleStatus" class="status"></div></section><section class="card"><h2>سياسة الشخص المجهول</h2><div class="mut">تؤثر على الهدف «شخص غير معروف» وعلى إجراءات التحويل من شخص غير مسجل.</div><label><input id="blockReply" type="checkbox"> منع الردود الآلية عن الأشخاص غير المعروفين</label><label><input id="blockTg" type="checkbox" checked> منع تحويل رسائل الشخص المجهول إلى Telegram</label><button id="savePolicy">حفظ السياسة</button><div id="policyStatus" class="status"></div><details><summary>طريقة الاستخدام</summary><p class="mut">من محرر الردود اختر «شخص غير معروف». يعمل في الخاص فقط، والكلمة الفارغة تطابق أي رسالة، والتطابق غير حساس لحالة الأحرف. تتم مقارنة المرسل بهذه القائمة قبل تسجيل الرسالة.</p></details></section><section class="card"><h2>الانضمام التلقائي للمجموعات</h2><div class="mut">يعمل فقط عند التفعيل، ويفحص عدد الأعضاء قبل الانضمام. عند تفعيل طلب الانضمام أو وجود موافقة مشرف، تظهر الحالة «معلّق» بدلاً من ادعاء الانضمام.</div><label><input id="ajEnabled" type="checkbox"> تفعيل</label><label>الحد اليومي<input id="ajLimit" type="number" min="0" max="100" value="0"></label><label>تخطي المجموعات الأكبر من<input id="ajThreshold" type="number" min="0" max="100000" value="0"></label><label><input id="ajRequest" type="checkbox"> إرسال طلب انضمام عند الحاجة</label><label><input id="ajNotify" type="checkbox"> إرسال بطاقة المجموعة إلى Telegram</label><button id="saveAj">حفظ إعدادات الانضمام</button><div id="ajStatus" class="status"></div></section><section class="card wide"><h2>جهات الاتصال التي رآها WhatsApp</h2><div class="mut">هذه معاينة للمصدر الفعلي قبل اعتماد الأشخاص. الإضافة اليدوية أو المزامنة هي التي تغيّر مصدر الحقيقة.</div><div id="contacts" class="row"></div></section></div><script>
const $=id=>document.getElementById(id);const api=async(url,body)=>{const r=await fetch(url+(location.search||''),{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'فشل الطلب');return d};function show(id,text,ok=true){$(id).textContent=text;$(id).className=ok?'status':'status error'}
function personRow(p){const row=document.createElement('div');row.className='person';const head=document.createElement('div');head.className='person-head';const info=document.createElement('div');info.textContent=p.name||p.jid;const sub=document.createElement('small');sub.textContent=p.jid;info.appendChild(sub);const del=document.createElement('button');del.className='danger';del.textContent='حذف';del.onclick=async()=>{try{await api('/api/persons/known',{action:'remove',jid:p.jid});await load()}catch(e){show('peopleStatus',e.message,false)}};head.append(info,del);row.appendChild(head);const tools=document.createElement('div');tools.className='person-tools';[['autoReply','رد خاص للشخص'],['blocked','حظر إعدادات الشخص'],['notify','إشعار']].forEach(pair=>{const label=document.createElement('label');const box=document.createElement('input');box.type='checkbox';box.checked=p.settings?.[pair[0]]===true;box.onchange=async()=>{try{await api('/api/persons/settings',{jid:p.jid,[pair[0]]:box.checked});show('peopleStatus','✅ تم حفظ إعدادات '+(p.name||p.jid))}catch(e){box.checked=!box.checked;show('peopleStatus',e.message,false)}};label.append(box,document.createTextNode(pair[1]));tools.appendChild(label)});row.appendChild(tools);return row}
async function load(){try{const d=await api('/api/persons/overview');const box=$('people');box.innerHTML='';const people=d.people||[];$('count').textContent=String(people.length);people.forEach(p=>box.appendChild(personRow(p)));if(!people.length)box.innerHTML='<div class="empty">لا توجد أسماء معروفة بعد. اضغط مزامنة أو أضف رقماً يدوياً.</div>';const sp=$('syncPhone');const previous=sp.value;sp.innerHTML='<option value="">الرقم النشط تلقائياً</option>';(d.numbers||[]).forEach(n=>{const value=String(n.number||n.phone||'');if(!value)return;const option=document.createElement('option');option.value=value;option.textContent=value+(n.status==='active'?' · نشط':'');sp.appendChild(option)});sp.value=previous||((d.numbers||[]).find(n=>n.status==='active')||{}).number||'';const c=$('contacts');c.innerHTML='';(d.contacts||[]).slice(0,120).forEach(p=>{const span=document.createElement('span');span.className='pill';span.textContent=(p.name||p.jid)+' · '+p.jid;c.appendChild(span)});if(!(d.contacts||[]).length)c.textContent='لا توجد جهات اتصال محلية بعد.';$('blockReply').checked=d.policy?.blockUnknownAutoReplies===true;$('blockTg').checked=d.policy?.blockUnknownWaToTelegram!==false;const a=d.autoJoin||{};$('ajEnabled').checked=a.enabled===true;$('ajLimit').value=a.dailyLimit||0;$('ajThreshold').value=a.memberThreshold||0;$('ajRequest').checked=a.requireJoinRequest===true;$('ajNotify').checked=a.notifyTelegram===true}catch(e){show('peopleStatus',e.message,false)}}
$('sync').onclick=async()=>{const b=$('sync');b.disabled=true;try{const d=await api('/api/persons/sync',{phoneNumber:$('syncPhone').value});show('peopleStatus','✅ تمت مزامنة '+(d.count||0)+' جهة اتصال · الإجمالي '+(d.available||0)+(d.phoneNumber?' · الرقم '+d.phoneNumber:''));await load()}catch(e){show('peopleStatus',e.message,false)}finally{b.disabled=false}};
$('add').onclick=async()=>{try{const jid=$('jid').value.trim();if(!jid)throw Error('أدخل الرقم');await api('/api/persons/known',{action:'add',jid,name:$('name').value.trim()||jid});$('jid').value='';$('name').value='';await load()}catch(e){show('peopleStatus',e.message,false)}};
$('savePolicy').onclick=async()=>{try{await api('/api/persons/policy',{blockUnknownAutoReplies:$('blockReply').checked,blockUnknownWaToTelegram:$('blockTg').checked});show('policyStatus','✅ تم حفظ السياسة')}catch(e){show('policyStatus',e.message,false)}};
$('saveAj').onclick=async()=>{try{await api('/api/wa/auto-join',{enabled:$('ajEnabled').checked,dailyLimit:Number($('ajLimit').value),memberThreshold:Number($('ajThreshold').value),requireJoinRequest:$('ajRequest').checked,notifyTelegram:$('ajNotify').checked});show('ajStatus','✅ تم حفظ إعدادات الانضمام')}catch(e){show('ajStatus',e.message,false)}};load();
</script></body></html>`;

// ─── التسجيل في تطبيق Express ──────────────────────────────────────
export function registerWebApp(app, { replyService, aiService, myMsgsService, siteGenService, messagesService, memberService, statusService, devDiag, sessionBridge, health, personsService } = {}) {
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
    const navigation = '<a class="btn btn-s btn-sm" style="margin-top:10px;text-decoration:none" href="/group-world" onclick="location.href=\'/group-world\'+location.search;return false">🌍 عالم المجموعات</a>\n  <a class="btn btn-s btn-sm" style="margin-top:10px;text-decoration:none" href="/persons" onclick="location.href=\'/persons\'+location.search;return false">👥 الأشخاص والانضمام</a>\n  <a class="btn btn-s btn-sm" style="margin-top:10px;text-decoration:none" href="/dev-diag" onclick="location.href=\'/dev-diag\'+location.search;return false">🩺 تشخيص الرد</a>';
    res.end(HTML_PAGE.replace('<div class="hdr">', `<div class="hdr">\n  ${navigation}`));
  });

  app.get("/persons", (_req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(PERSONS_HTML);
  });
  const personsWeb = () => {
    if (!personsService) throw new Error("قسم الأشخاص غير جاهز");
    return personsService;
  };
  app.get("/api/persons/overview", guard(async (uid) => ({
    people: personsWeb().list(uid),
    contacts: personsWeb().contacts?.(uid) || [],
    numbers: personsWeb().numbers?.(uid) || [],
    policy: personsWeb().policy(uid),
    autoJoin: personsWeb().autoJoin(uid),
  })));
  app.post("/api/persons/sync", parseJson, guard(async (uid, req) => {
    if (typeof personsWeb().sync !== "function") throw new Error("مزامنة جهات الاتصال غير متاحة");
    return personsWeb().sync(uid, req.body?.phoneNumber || '');
  }));
  app.post("/api/persons/known", parseJson, guard(async (uid, req) => {
    const action = String(req.body?.action || "add");
    if (action === "remove") return personsWeb().remove(uid, req.body?.jid);
    return personsWeb().add(uid, { jid: req.body?.jid, name: req.body?.name });
  }));
  app.get("/api/persons/settings", guard(async (uid, req) => personsWeb().settings?.(uid, req.query?.jid) || {}));
  app.post("/api/persons/settings", parseJson, guard(async (uid, req) => {
    if (typeof personsWeb().saveSettings !== "function") throw new Error("إعدادات الأشخاص غير متاحة");
    return personsWeb().saveSettings(uid, req.body?.jid, req.body || {});
  }));
  app.post("/api/persons/policy", parseJson, guard(async (uid, req) => personsWeb().savePolicy(uid, req.body || {})));
  app.get("/api/wa/auto-join", guard(async (uid) => personsWeb().autoJoin(uid)));
  app.post("/api/wa/auto-join", parseJson, guard(async (uid, req) => personsWeb().saveAutoJoin(uid, req.body || {})));
  app.get("/api/wa/auto-join/history", guard(async (uid, req) => ({
    history: personsWeb().autoJoinHistory?.(uid, {
      limit: req.query?.limit,
      status: req.query?.status || '',
    }) || [],
  })));
  app.post("/api/wa/auto-join/history/clear", parseJson, guard(async (uid) => {
    if (typeof personsWeb().clearAutoJoinHistory !== "function") throw new Error("سجل الانضمام غير متاح");
    return personsWeb().clearAutoJoinHistory(uid);
  }));
  app.post("/api/wa/auto-join/process", parseJson, guard(async (uid, req) => {
    if (typeof personsWeb().autoJoinProcess !== "function") throw new Error("معالجة روابط الانضمام غير متاحة");
    const text = String(req.body?.text || '').trim();
    if (!text) throw new Error("الصق رابط دعوة WhatsApp أولاً");
    return personsWeb().autoJoinProcess(uid, text, req.body?.phoneNumber || '');
  }));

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
  app.get('/sitegen-web.js',(_req,res)=>{res.setHeader('Content-Type','application/javascript; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(readFileSync(fileURLToPath(new URL('../public/sitegen-web.js',import.meta.url))));});
  app.get('/api/sitegen/overview',guard(async uid=>siteWeb().overview(uid)));
  app.post('/api/sitegen/start',parseJson,guard(async(uid,req)=>siteWeb().start(uid,req.body||{})));
  app.post('/api/sitegen/stop',parseJson,guard(async(uid,req)=>siteWeb().stop(uid,req.body?.code)));

  const membersWeb=()=>{if(!memberService)throw Error('مركز الأعضاء غير جاهز');return memberService;};
  app.get('/member-manager.js',(_req,res)=>{res.setHeader('Content-Type','application/javascript; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(readFileSync(fileURLToPath(new URL('../public/member-manager.js',import.meta.url))));});
  app.get('/api/member-manager/overview',strictGuard(async uid=>membersWeb().overview(uid)));
  app.get('/api/member-manager/groups',strictGuard(async uid=>({groups:await membersWeb().groups(uid)})));
  app.get('/api/member-manager/members',strictGuard(async(uid,req)=>membersWeb().members(uid,req.query?.id,req.query?.q)));
  app.get('/api/member-manager/job',strictGuard(async(uid,req)=>membersWeb().jobDetail(uid,req.query?.id)));
  app.post('/api/member-manager/extract',parseJson,strictGuard(async(uid,req)=>membersWeb().extract(uid,req.body)));
  app.post('/api/member-manager/delete-list',parseJson,strictGuard(async(uid,req)=>membersWeb().removeList(uid,req.body?.id)));
  app.post('/api/member-manager/start',parseJson,strictGuard(async(uid,req)=>membersWeb().createJob(uid,req.body)));
  app.post('/api/member-manager/control',parseJson,strictGuard(async(uid,req)=>membersWeb().control(uid,req.body?.id,req.body?.action)));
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
  app.get('/groups-guard-web.js', (_req, res) => { res.setHeader('Content-Type', 'application/javascript; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(readFileSync(fileURLToPath(new URL("../public/groups-guard-web.js", import.meta.url)))); });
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
  app.get('/commands-web.js', (_req, res) => { res.setHeader('Content-Type', 'application/javascript; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(readFileSync(fileURLToPath(new URL("../public/commands-web.js", import.meta.url)))); });
  app.get('/api/fw/commands', guard(async (uid) => {
    const hc = await import("./help-center.mjs");
    const isDev = String(uid) === String(process.env.DEVELOPER_ID || process.env.OWNER_ID || "");
    const data = await hc.catalogForWeb(isDev);
    return { ...data, isDev };
  }));
  app.get('/ai-card-web.js', (_req, res) => { res.setHeader('Content-Type', 'application/javascript; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(readFileSync(fileURLToPath(new URL("../public/ai-card-web.js", import.meta.url)))); });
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
      const name = entry.name.replace(/\\/g, "/").replace(/^\.?\//, "");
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
  app.get('/messages-web.js',(_req,res)=>{res.setHeader('Content-Type','application/javascript; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(readFileSync(fileURLToPath(new URL('../public/messages-web.js',import.meta.url))));});
  app.get('/api/messages/overview',guard(async uid=>messagesWeb().overview(uid)));
  app.post('/api/messages/settings',parseJson,guard(async(uid,req)=>messagesWeb().save(uid,req.body?.settings)));
  app.post('/api/messages/list',parseJson,guard(async(uid,req)=>messagesWeb().list(uid,req.body?.type,req.body?.items)));
  app.post('/api/messages/broadcast/preview',parseJson,guard(async(uid,req)=>messagesWeb().preview(uid,req.body)));
  app.post('/api/messages/broadcast/send',parseJson,guard(async(uid,req)=>messagesWeb().send(uid,req.body?.id)));

  const myMsgsWeb = () => {if(!myMsgsService)throw Error('قسم رسائلي غير جاهز');return myMsgsService;};
  app.get('/my-msgs-web.js',(_req,res)=>{res.setHeader('Content-Type','application/javascript; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(readFileSync(fileURLToPath(new URL('../public/my-msgs-web.js',import.meta.url))));});
  app.get('/api/my-msgs/overview',guard(async(uid,req)=>myMsgsWeb().overview(uid,req.query?.phone)));
  // [RC-PICKER v8.21.2] قائمة مجموعات حقيقية لاختيار المصدر/الهدف من لوحة الويب
  app.get('/api/my-msgs/groups',guard(async(uid,req)=>myMsgsWeb().groups(uid,req.query?.phone)));
  app.post('/api/my-msgs/feature',parseJson,guard(async(uid,req)=>myMsgsWeb().feature(uid,req.body?.phone,req.body?.id,req.body||{})));
  app.post('/api/my-msgs/custom',parseJson,guard(async(uid,req)=>myMsgsWeb().custom(uid,req.body?.phone,req.body||{})));
  app.post('/api/my-msgs/delete',parseJson,guard(async(uid,req)=>myMsgsWeb().remove(uid,req.body?.phone,req.body?.id)));
  app.post('/api/my-msgs/group',parseJson,guard(async(uid,req)=>myMsgsWeb().group(uid,req.body?.phone,req.body?.jid)));
  app.post('/api/my-msgs/ai-image',parseJson,guard(async(uid,req)=>myMsgsWeb().aiImage(uid,req.body?.phone,req.body||{})));
  app.post('/api/my-msgs/react-copy',parseJson,guard(async(uid,req)=>myMsgsWeb().reactCopy(uid,req.body?.phone,req.body||{})));
  // [RC-DIAG v8.22.1] تشخيص: لماذا لا تُنسخ التفاعلات
  app.get('/api/my-msgs/react-copy/diag',guard(async(uid,req)=>myMsgsWeb().reactCopyDiag(uid,req.query?.phone)));
  app.post('/api/my-msgs/pair',parseJson,guard(async(uid,req)=>myMsgsWeb().pairing(uid,req.body?.phone)));

  const aiWeb = () => { if (!aiService) throw Error("خدمة الذكاء غير جاهزة"); return aiService; };
  app.get('/ai-web.js', (_req,res)=>{res.setHeader('Content-Type','application/javascript; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(readFileSync(fileURLToPath(new URL('../public/ai-web.js',import.meta.url))));});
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
  // Native Bot is tested through /api/ai/meta/test after its @bot JID is confirmed.

  const reply = () => { if (!replyService) throw new Error('خدمة الردود غير جاهزة'); return replyService; };
  app.get('/auto-replies.js', (_req, res) => { res.setHeader('Content-Type','application/javascript; charset=utf-8'); res.setHeader('Cache-Control','no-store'); res.end(readFileSync(fileURLToPath(new URL('../public/auto-replies.js', import.meta.url)))); });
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
  // [FACILITATIONS-L3] قوالب جاهزة + عمليات جماعية على الردود
  app.get('/api/replies/templates', guard(async () => reply().templates()));
  app.post('/api/replies/template', parseJson, guard(async (uid, req) => reply().applyTemplate(req.body?.id)));
  app.post('/api/replies/bulk', parseJson, guard(async (uid, req) => reply().bulk(uid, req.body || {})));
  app.get('/api/replies/typing',guard(async uid=>reply().typing(uid)));
  app.post('/api/replies/typing',parseJson,guard(async(uid,req)=>reply().saveTyping(uid,req.body)));
  app.post('/api/replies/delay', parseJson, guard(async (uid, req) => reply().delay(uid, req.body?.id, req.body?.enabled)));

  app.get("/api/fw/overview", guard(async (uid) => {
    await refreshUserChannelMetadata(uid);
    return webGetOverview(uid);
  }));

  // [GROUP-PIN v8.21.0] تثبيت/إزالة تثبيت مجموعة من لوحة الويب
  app.post("/api/fw/groups/pin", parseJson, guard(async (uid, req) => webToggleGroupPin(uid, req.body?.groupId)));

  app.post("/api/fw/channel/preview", parseJson, guard(async (uid, req) => {
    return await webPreviewChannel(uid, req.body?.input, req.body?.phoneNumber || null);
  }));

  app.post("/api/fw/channel/add", parseJson, guard(async (uid, req) => {
    return await webAddChannel(uid, req.body || {});
  }));

  app.post("/api/fw/channel/delete", parseJson, guard(async (uid, req) => {
    return webDeleteChannel(uid, req.body?.id, req.body?.phoneNumber);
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
    const url = await webChatPicture(uid, String(req.query.jid || ""), req.query.phoneNumber || null);
    res.json({ url: url || null });
  }));

  // ── [GROUP-CHAT v8.39.0] «فتح المحادثة»: عرض رسائل المجموعة بكل أنواعها + الردّ على أي رسالة ──
  app.get("/group-chat-web.js", (_req, res) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fileURLToPath(new URL("../public/group-chat-web.js", import.meta.url))));
  });
  const canonChatJid = (value) => {
    const raw = String(value || "").trim();
    const at = raw.lastIndexOf("@");
    if (at < 1) return raw;
    let left = raw.slice(0, at).replace(/:(?:device|\d+)$/i, "");
    const domain = raw.slice(at + 1).toLowerCase();
    if (domain === "g.us") return `${left}@g.us`;
    if (domain === "c.us" || domain === "s.whatsapp.net") return `${left}@s.whatsapp.net`;
    if (domain === "newsletter") return `${left}@newsletter`;
    return raw;
  };
  const overviewGroupFor = async (uid, jid) => {
    try {
      const overview = webGetOverview(uid);
      return (overview.groups || []).find((group) => canonChatJid(group.id) === jid) || null;
    } catch { return null; }
  };

  app.get("/api/wa/chat/messages", guard(async (uid, req) => {
    const jid = canonChatJid(req.query?.jid);
    if (!jid.endsWith("@g.us")) throw new Error("اختر مجموعة أولاً");
    const limit = Math.min(150, Math.max(10, Number(req.query?.limit) || 80));
    const info = CL().groupInfo(uid, jid);
    const saved = await overviewGroupFor(uid, jid);
    return {
      group: {
        jid,
        name: info.name || saved?.name || null,
        phoneNumber: info.phoneNumber || saved?.phoneNumber || null,
        count: info.count,
        connected: Boolean(info.sock || saved?.phoneNumber),
      },
      messages: CL().listMessages(uid, jid, limit),
    };
  }));
  // ══════════ [v8.51.0] بطاقة العضو: بيانات + إجراءات ══════════
  const _memberGuard = () => {
    try { return globalThis.__GROUP_GUARD__ || groupGuard || null; } catch { return null; }
  };
  const sendTelegramText = (uid, text) => TgSend.sendText(uid, text).catch(() => false);
  const sendTelegramPhoto = (uid, buf, caption) => (buf?.length ? TgSend.sendPhoto(uid, buf, caption).catch(() => false) : Promise.resolve(false));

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
    // Gate the Telegram action before building the card: getMemberCard may
    // fetch the member's profile picture, which must not happen for a blocked
    // unknown participant. Other member actions remain independent.
    const memberJid = /@/.test(id) ? id : `${String(id).replace(/\D/g, "")}@s.whatsapp.net`;
    if (action === "to-telegram" && personsService?.canForwardWaToTelegram && !personsService.canForwardWaToTelegram(uid, memberJid)) {
      return personsService.unknownForwardResult?.(uid, memberJid, id) || { ok: false, sent: false, disabled: true, reason: "تحويل WA→Telegram للأشخاص غير المعروفين معطّل" };
    }
    const card = await MemberCard.getMemberCard({ uid, jid, id, sock, guard });

    if (action === "kick" || action === "promote" || action === "demote") {
      const r = await MemberCard.memberAction({ uid, jid, id, action, sock, guard });
      const label = action === "kick" ? "تم الطرد" : action === "promote" ? "تم رفع العضو مشرفاً" : "تم تنزيل العضو من الإشراف";
      return { ok: true, action, message: label, card: { ...card, isAdmin: action === "promote" ? true : action === "demote" ? false : card.isAdmin } };
    }

    if (action === "to-telegram") {
      // The gate above intentionally runs before fetching the profile picture;
      // profile-copy actions below remain independent.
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

  // [v8.50.0] بثّ لحظي (SSE): البوت يدفع كل رسالة/حالة قراءة فوراً للويب آب
  app.get("/api/wa/chat/stream", (req, res) => {
    const uid = resolveUid(req);
    if (!uid) { res.status(401).json({ error: "غير مصرح" }); return; }
    const jid = canonChatJid(req.query?.jid);
    if (!jid.endsWith("@g.us")) { res.status(400).json({ error: "اختر مجموعة أولاً" }); return; }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    try { res.flushHeaders?.(); } catch {}
    const send = (obj) => { try { res.write("data: " + JSON.stringify(obj) + "\n\n"); } catch {} };
    send({ type: "hello", jid, at: Date.now() });
    const sameUid = (a, b) => {
      if (String(a) === String(b)) return true;
      try { const f = globalThis.__UID_CANON__; return f ? String(f(a)) === String(f(b)) : false; } catch { return false; }
    };
    const onEntry = (p) => {
      if (String(p.jid) !== jid) return;
      if (!sameUid(p.uid, uid)) return;
      send({ type: "message", message: p.entry });
    };
    const onAck = (p) => {
      if (String(p.jid) !== jid) return;
      if (!sameUid(p.uid, uid)) return;
      send({ type: "ack", id: p.id, ack: p.ack });
    };
    let alive = true;
    try {
      CL().chatEvents.on("entry", onEntry);
      CL().chatEvents.on("ack", onAck);
    } catch {}
    const hb = setInterval(() => { if (alive) { try { res.write(": ping\n\n"); } catch {} } }, 25000);
    try { hb.unref?.(); } catch {}
    const done = () => {
      alive = false;
      clearInterval(hb);
      try { CL().chatEvents.off("entry", onEntry); CL().chatEvents.off("ack", onAck); } catch {}
      try { res.end(); } catch {}
    };
    req.on("close", done);
    req.on("error", done);
  });

  app.post("/api/wa/chat/send", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    const text = String(req.body?.text || "").trim();
    const replyTo = String(req.body?.replyTo || "").trim();
    const requestedPhone = String(req.body?.phoneNumber || "").trim();
    if (!jid.endsWith("@g.us")) throw new Error("معرّف المجموعة غير صالح");
    if (!text) throw new Error("اكتب رسالة أولاً");
    const info = CL().groupInfo(uid, jid);
    const savedGroup = await overviewGroupFor(uid, jid);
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

  // زر «تنزيل» في الويب آب ⇒ يُرسل الوسيط إلى محادثة تيليجرام الخاصة بالمالك
  app.post("/api/wa/chat/to-telegram", parseJson, guard(async (uid, req) => {
    const jid = canonChatJid(req.body?.jid);
    const id = String(req.body?.id || "").trim();
    // Keep the copy/viewer endpoint available, but apply the unknown-person
    // policy before downloading media. View-once delivery has its own
    // capture/audit path and remains independent of this forwarding switch.
    const entry = CL().getMessage(uid, jid, id);
    if (!entry) throw new Error("الرسالة غير مسجّلة في سجل الويب آب — أعد فتح المجموعة بعد وصولها");
    if (!entry.viewOnce && personsService?.canForwardWaToTelegram && !personsService.canForwardWaToTelegram(uid, jid)) {
      return personsService.unknownForwardResult?.(uid, jid, id) || { ok: false, sent: false, disabled: true, reason: "تحويل WA→Telegram للأشخاص غير المعروفين معطّل" };
    }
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
        hint: uid ? "التوكن صالح" : open ? "التوكن غير معروف لكن الفتح الحر مفعّل ⇒ سيُستخدم حساب المالك" : "التوكن غير معروف والفتح الحر مغلق ⇒ 401",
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
<script defer src="/my-msgs-web.js" onload="if (typeof TAB !== 'undefined' && TAB === 'mymsgs') render()"></script>
<script defer src="/ai-web.js" onload="if (typeof TAB !== 'undefined' && TAB === 'ai') render()"></script>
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
.tabs{display:flex;gap:4px;margin:12px 18px 14px;background:var(--card);border-radius:var(--r);padding:4px;border:1px solid var(--line)}
.tab{flex:1;text-align:center;padding:10px 4px;border-radius:12px;color:var(--mut);font-size:13.5px;font-weight:700;cursor:pointer;transition:background .15s,color .15s;border:none;background:none}
.tab.act{background:var(--acc);color:var(--accD)}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:14px 15px;margin-bottom:10px;transition:border-color .15s}
.card:active{border-color:#31405f}
.aj-shell{display:grid;gap:12px;max-width:1080px;margin:0 auto;padding-bottom:28px}
.aj-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(285px,1fr));gap:12px}
.aj-card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:15px}
.aj-card h2,.aj-card h3{margin:0 0 7px}
.aj-help{color:var(--mut);font-size:12.5px;line-height:1.75}
.aj-form{display:grid;gap:10px}
.aj-form label{display:flex;align-items:center;gap:8px;color:var(--txt);font-size:13.5px}
.aj-form input[type=number],.aj-form textarea,.aj-form select{width:100%;background:var(--card2);border:1px solid var(--line);border-radius:11px;color:var(--txt);padding:10px;font:inherit}
.aj-form textarea{min-height:84px;resize:vertical;direction:ltr;text-align:left}
.aj-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
.aj-summary{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.aj-stat{background:var(--card2);border:1px solid var(--line);border-radius:12px;padding:8px 11px;font-size:12px;color:var(--mut)}
.aj-stat b{display:block;color:var(--txt);font-size:16px}
.aj-history{overflow:auto;border:1px solid var(--line);border-radius:12px}
.aj-table{width:100%;border-collapse:collapse;min-width:760px;font-size:12.5px}
.aj-table th,.aj-table td{padding:10px 9px;border-bottom:1px solid var(--line);vertical-align:top;text-align:right}
.aj-table th{color:var(--mut);background:var(--card2);font-weight:700;position:sticky;top:0}
.aj-table tr:last-child td{border-bottom:0}
.aj-url{direction:ltr;text-align:left;color:#9ee7c9;word-break:break-all;max-width:220px}
.aj-sub{color:var(--mut);font-size:11px;margin-top:3px;line-height:1.5}
.aj-badge{display:inline-block;border-radius:999px;padding:3px 8px;font-size:11px;font-weight:800;white-space:nowrap}
.aj-joined{background:#064e3b;color:#a7f3d0}.aj-pending{background:#713f12;color:#fde68a}.aj-skipped{background:#334155;color:#cbd5e1}.aj-failed{background:#7f1d1d;color:#fecaca}
.aj-preview{background:#0f172a;border:1px dashed var(--line);border-radius:11px;padding:9px;color:var(--mut);font-size:12px;line-height:1.7;direction:rtl}
@media(max-width:650px){.aj-table{min-width:680px}.aj-card{padding:13px}.aj-grid{grid-template-columns:1fr}}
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
  <button class="tab" data-tab="members">👥 مركز الأعضاء</button>
  <button class="tab" data-tab="groups">👥 المجموعات</button>
  <button class="tab" data-tab="replies">💬 الردود</button>
  <button class="tab" data-tab="autoJoin">🔗 الانضمام التلقائي</button>
  <button class="tab" data-tab="ai">✦ الذكاء</button>
  <button class="tab" data-tab="messages">💬 الرسائل</button>
  <button class="tab" data-tab="mymsgs">📨 رسائلي</button>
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
let TAB = ["dashboard","messages","groups","members","replies","autoJoin","channels","ai","mymsgs","sessions"].includes(qs.get("section")) ? qs.get("section") : "rules";
let Q = "";
let GROUP_FILTER = "all";
let GROUPS_LOADING = false;
let GROUPS_ERROR = "";
const picCache = {};

function api(path, body){
  const opt = body
    ? { method:"POST", headers:{ "Content-Type":"application/json", "x-webapp-token":TOKEN }, body: JSON.stringify(body) }
    : { headers:{ "x-webapp-token":TOKEN } };
  return fetch(path, opt).then(async r => {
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
  });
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
    if(!((TAB === "messages" && document.getElementById("messagesForm")) || TAB === "members" || (TAB === "mymsgs" && document.querySelector("#view .mm"))))render();
  } catch(e){
    document.getElementById("subTitle").textContent = "⚠️ " + e.message;
    if (TAB === "groups") { GROUPS_ERROR = e.message || "تعذّر تحميل المجموعات"; render(); }
    else if (TAB === "mymsgs" && document.querySelector("#view .mm")) {
      // إبقاء مدخلات «رسائلي» كما هي حتى عند فشل تحديث الملخص العام مؤقتاً.
    } else if (TAB === "replies" || TAB === "autoJoin" || TAB === "ai" || TAB === "mymsgs" || TAB === "messages" || TAB === "members") render();
    else document.getElementById("view").innerHTML = '<div class="empty"><div class="big">🔒</div>' + esc(e.message) + '<br>افتح الرابط من داخل البوت مجدداً.</div>';
  }
}

// ─── بحث موحّد: أسماء محلية + روابط قنوات واتساب ─────────────────
let srchTimer = null;
document.getElementById("srchIn").addEventListener("input", (e)=>{
  Q = e.target.value.trim();
  clearTimeout(srchTimer);
  const looksLikeChannel = /(?:https?:\\/\\/)?(?:www\\.)?whatsapp\\.com\\/channel\\//i.test(Q) || /@newsletter$/i.test(Q);
  if (looksLikeChannel && TAB === "channels") {
    srchTimer = setTimeout(()=>previewChannel(Q), 450);
  } else {
    document.getElementById("chPreview").classList.add("hide");
    // البحث العام لا يعيد رسم «رسائلي» أثناء الكتابة؛ حتى لا تُفقد
    // القيم غير المحفوظة في بطاقة نسخ بالتفاعل.
    if(TAB!=="messages" && TAB!=="members" && !(TAB==="mymsgs" && document.querySelector("#view .mm")))render();
  }
});

async function previewChannel(input, phoneNumber = ''){
  const box = document.getElementById("chPreview");
  box.classList.remove("hide");
  box.innerHTML = '<div class="card prev"><div class="row"><span class="spin"></span><span style="color:var(--mut);font-size:14px">جارٍ جلب معلومات القناة من واتساب…</span></div></div>';
  try {
    const p = await api("/api/fw/channel/preview", { input, phoneNumber: phoneNumber || null });
    const subs = p.subscribers ? Number(p.subscribers).toLocaleString("ar") + " مشترك" : "";
    const phoneOptions = Array.isArray(p.phoneOptions) ? p.phoneOptions : [];
    const phonePicker = phoneOptions.length > 1
      ? '<label class="meta" style="display:block;margin-top:10px">📱 المعاينة والمتابعة من الرقم<select id="chPhone" onchange="previewChannel(document.getElementById(\'srchIn\').value,this.value)" style="margin-inline-start:8px">' + phoneOptions.map(n=>'<option value="'+esc(n)+'" '+(p.phoneNumber && String(n).replace(/\\D/g,'')===String(p.phoneNumber).replace(/\\D/g,'')?'selected':'')+'>'+esc(n)+'</option>').join('') + '</select></label>'
      : '';
    const channelPayload = JSON.stringify(JSON.stringify({
      id:p.id, name:p.name, picture:p.picture || null, description:p.description || '',
      subscribers:p.subscribers || 0, verified:p.verified === true,
    }));
    box.innerHTML =
      '<div class="card prev"><div class="row">' +
      '<div class="avatar">' + (p.picture ? '<img src="'+esc(p.picture)+'" onerror="this.parentNode.textContent=\\'📺\\'">' : "📺") + '</div>' +
      '<div class="grow"><div class="nm">' + esc(p.name) + (p.verified ? " ✅" : "") + '</div>' +
      '<div class="meta">' + esc(subs) + (p.description ? " · " + esc(p.description.slice(0,60)) : "") + '</div></div>' +
      (p.alreadySaved
        ? '<span class="badge on">محفوظة ✓</span>'
        : '<button class="btn btn-p btn-ic" onclick=\\'addChannel(' + channelPayload + ')\\'>＋ إضافة</button>') +
      '</div>' + phonePicker + '</div>';
  } catch(e){
    box.innerHTML = '<div class="card prev"><div class="meta">❌ ' + esc(e.message) + '</div></div>';
  }
}

async function addChannel(jsonStr){
  try {
    const ch = JSON.parse(jsonStr);
    const phone = document.getElementById('chPhone')?.value || '';
    if (phone) ch.phoneNumber = phone;
    await api("/api/fw/channel/add", ch);
    toast("✅ تمت إضافة القناة: " + ch.name);
    document.getElementById("srchIn").value = ""; Q = "";
    document.getElementById("chPreview").classList.add("hide");
    await load();
  } catch(e){ toast("❌ " + e.message); }
}

// ─── التبويبات ──────────────────────────────────────────────────
function selectTab(tab, shouldRender=true){
  TAB = ["dashboard", "messages", "groups", "members", "channels", "replies", "autoJoin", "ai", "mymsgs", "sessions"].includes(tab) ? tab : "rules";
  document.querySelectorAll(".tab").forEach(t=>t.classList.toggle("act", t.dataset.tab===TAB));
  document.getElementById("fab").style.display = TAB==="rules" ? "" : "none";
  document.getElementById("srchIn").placeholder = TAB==="groups"
    ? "ابحث باسم المجموعة أو معرّفها…"
    : TAB==="channels" ? "ابحث بالاسم… أو الصق رابط قناة واتساب" : TAB==="replies" ? "ابحث عن رد أو مفتاح…" : TAB==="autoJoin" ? "فلترة سجل روابط الدعوة…" : TAB==="ai" ? "ابحث عن نموذج أو رقم…" : TAB==="mymsgs" ? "ابحث عن ميزة…" : "ابحث باسم القاعدة…";
  const title = document.querySelector(".hdr h1");
  if (title?.firstChild) title.firstChild.nodeValue = TAB==="groups" ? "👥 إدارة المجموعات " : TAB==="replies" ? "💬 الردود التلقائية " : TAB==="autoJoin" ? "🔗 الانضمام التلقائي " : TAB==="ai" ? "✦ الذكاء الاصطناعي " : TAB==="mymsgs" ? "📨 رسائلي " : "📡 إدارة التحويلات ";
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
  if (!Q || /whatsapp\\.com\\//i.test(Q) || /@newsletter$/i.test(Q)) return arr;
  const q = nrmSearch(Q);
  if (!q) return arr;
  const compact = q.replace(/\\s+/g,"");
  return arr.filter(x => {
    const name = nrmSearch(x.name);
    const id = nrmSearch(x.id);
    return name.includes(q) || id.includes(q) || name.replace(/\s+/g,"").includes(compact);
  });
}

function render(){
  const v = document.getElementById("view");
  if (TAB === "members") return window.MemberManagerUI ? window.MemberManagerUI.render(v) : (v.innerHTML='<div class="empty">جارٍ تحميل مركز الأعضاء…</div>');
  if (TAB === "dashboard") return renderDashboard(v);
  if (TAB === "rules") return renderRules(v);
  if (TAB === "channels") return renderChannels(v);
  if (TAB === "messages") return window.MessagesUI ? window.MessagesUI.render(v) : (v.innerHTML = '<div class="empty">جارٍ تحميل الرسائل…</div>');
  if (TAB === "mymsgs") return window.MyMsgsUI ? window.MyMsgsUI.render(v, Q) : (v.innerHTML = '<div class="empty">جارٍ تحميل رسائلي…</div>');
  if (TAB === "ai") return window.AiUI ? window.AiUI.render(v, Q) : (v.innerHTML = '<div class="empty">جارٍ تحميل قسم الذكاء…</div>');
  if (TAB === "replies") return window.RepliesUI ? window.RepliesUI.render(v, Q) : (v.innerHTML = '<div class="empty">جارٍ تحميل قسم الردود…</div>');
  if (TAB === "autoJoin") return renderAutoJoin(v);
  if (TAB === "sessions") return window.SessionUI ? window.SessionUI.render(v) : (v.innerHTML = '<div class="empty">جارٍ تحميل قسم الجلسات…</div>');
  renderGroups(v);
}

let AJ = { loaded:false, loading:false, settings:null, history:[], status:'' };

function autoJoinStatusLabel(status){
  return ({ joined:'تم الانضمام', pending:'معلّق', skipped:'تم التخطي', failed:'فشل' })[status] || status || 'غير معروف';
}
function autoJoinDate(value){
  try { return value ? new Date(value).toLocaleString('ar-SD') : '—'; } catch { return String(value || '—'); }
}
function autoJoinPhoneOptions(){
  const rows = Array.isArray(ST.numbers) ? ST.numbers : [];
  return '<option value="">الرقم النشط تلقائياً</option>' + rows.map((row) => {
    const value = String(row?.number || row?.phone || '').trim();
    if (!value) return '';
    const label = value + (row?.status === 'active' ? ' · نشط' : '');
    return '<option value="' + esc(value) + '">' + esc(label) + '</option>';
  }).join('');
}
async function loadAutoJoinData(){
  if (AJ.loading) return;
  AJ.loading = true;
  try {
    const pair = await Promise.all([api('/api/wa/auto-join'), api('/api/wa/auto-join/history?limit=200')]);
    AJ.settings = pair[0] || {};
    AJ.history = Array.isArray(pair[1]?.history) ? pair[1].history : [];
    AJ.loaded = true;
  } catch (error) {
    AJ.loaded = false;
    const v = document.getElementById('view');
    if (TAB === 'autoJoin' && v) v.innerHTML = '<div class="empty"><div class="big">⚠️</div>' + esc(error.message) + '<br><button class="btn btn-s" onclick="refreshAutoJoin()">إعادة المحاولة</button></div>';
  } finally {
    AJ.loading = false;
  }
  if (TAB === 'autoJoin') renderAutoJoin(document.getElementById('view'));
}
function refreshAutoJoin(){ AJ.loaded = false; loadAutoJoinData(); }
function autoJoinHistoryRows(){
  const filter = AJ.status || '';
  const query = nrmSearch(Q || '');
  return (AJ.history || []).filter((row) => {
    if (filter && row.status !== filter) return false;
    if (!query) return true;
    return [row.name,row.jid,row.url,row.reason,row.error,row.code].some((value) => nrmSearch(value).includes(query));
  });
}
function autoJoinHistoryHtml(){
  const rows = autoJoinHistoryRows();
  if (!rows.length) return '<div class="empty" style="padding:30px 14px">لا توجد روابط معالجة بهذه الفلترة بعد.</div>';
  return '<div class="aj-history"><table class="aj-table"><thead><tr><th>الحالة</th><th>المجموعة ومعرّفها</th><th>الأعضاء</th><th>الرابط الموحّد</th><th>السبب</th><th>وقت المعالجة</th></tr></thead><tbody>' + rows.map((row) => {
    const status = ['joined','pending','skipped','failed'].includes(row.status) ? row.status : 'failed';
    const group = '<b>' + esc(row.name || 'مجموعة غير معروفة') + '</b>' + (row.jid ? '<div class="aj-sub" dir="ltr">' + esc(row.jid) + '</div>' : '');
    const reason = row.reason || row.error || (status === 'joined' ? 'تم التنفيذ' : '—');
    const members = Number(row.members) > 0 ? String(row.members) : '—';
    return '<tr><td><span class="aj-badge aj-' + status + '">' + status + ' · ' + autoJoinStatusLabel(status) + '</span>' + (row.request ? '<div class="aj-sub">طلب موافقة</div>' : '') + '</td><td>' + group + (row.description ? '<div class="aj-sub">' + esc(row.description) + '</div>' : '') + '</td><td>' + esc(members) + '</td><td class="aj-url"><a href="' + esc(row.url || '#') + '" target="_blank" rel="noopener">' + esc(row.url || '—') + '</a></td><td>' + esc(reason) + '</td><td>' + esc(autoJoinDate(row.processedAt)) + '</td></tr>';
  }).join('') + '</tbody></table></div>';
}
function renderAutoJoin(v){
  if (!v) return;
  if (!AJ.loaded) {
    v.innerHTML = '<div class="empty"><div class="big">🔗</div>جارٍ تحميل إعدادات وسجل الانضمام…</div>';
    if (!AJ.loading) loadAutoJoinData();
    return;
  }
  const a = AJ.settings || {};
  const used = Number(a.usedToday) || 0;
  const limit = Number(a.dailyLimit) || 0;
  const history = AJ.history || [];
  v.innerHTML = '<div class="aj-shell">' +
    '<div class="aj-card"><div class="row" style="justify-content:space-between;align-items:flex-start"><div><h2>🔗 الانضمام التلقائي</h2><div class="aj-help">يعالج النظام روابط دعوة WhatsApp بعد استخراجها وتوحيدها، ثم يقرأ معاينة المجموعة وعدد الأعضاء قبل القرار. لا تظهر حالة نجاح إلا عند تنفيذ الانضمام، أما طلب الموافقة فيظهر «معلّق».</div></div><button class="btn btn-s btn-sm" onclick="refreshAutoJoin()">↻ تحديث البيانات</button></div><div class="aj-summary"><div class="aj-stat"><b>' + (a.enabled ? 'مفعّل' : 'متوقف') + '</b>الحالة</div><div class="aj-stat"><b>' + esc(used + ' / ' + limit) + '</b>المستخدم اليوم</div><div class="aj-stat"><b>' + esc(Number(a.memberThreshold) > 0 ? Number(a.memberThreshold) : 'بدون حد') + '</b>حد الأعضاء</div><div class="aj-stat"><b>' + esc(history.length) + '</b>سجل محفوظ</div></div></div>' +
    '<div class="aj-grid"><section class="aj-card"><h3>الإعدادات</h3><div class="aj-form"><label><input id="ajEnabledWeb" type="checkbox" ' + (a.enabled ? 'checked' : '') + '> تفعيل المعالجة التلقائية</label><label>الحد اليومي<input id="ajLimitWeb" type="number" min="0" max="100" value="' + esc(a.dailyLimit || 0) + '"></label><label>تخطي المجموعة إذا تجاوزت<input id="ajThresholdWeb" type="number" min="0" max="100000" value="' + esc(a.memberThreshold || 0) + '"> عضواً</label><label><input id="ajRequestWeb" type="checkbox" ' + (a.requireJoinRequest ? 'checked' : '') + '> استخدم طلب الانضمام عند الحاجة</label><label><input id="ajNotifyWeb" type="checkbox" ' + (a.notifyTelegram ? 'checked' : '') + '> أرسل نتيجة العملية إلى Telegram</label><button class="btn btn-p" onclick="saveAutoJoinFromWeb()">💾 حفظ الإعدادات</button><div id="ajSettingsStatus" class="aj-help"></div></div></section>' +
    '<section class="aj-card"><h3>معالجة رابط من المتصفح</h3><div class="aj-help">يمكنك تجربة رابط واحد أو عدة روابط في النص. سيُحفظ كل قرار في السجل مع اسم المجموعة ومعرّفها وعدد أعضائها وسبب التخطي أو الفشل.</div><div class="aj-form"><textarea id="ajLinkInput" placeholder="https://chat.whatsapp.com/xxxxxxxx">' + esc(window.AJ_DRAFT || '') + '</textarea><label>جلسة WhatsApp<select id="ajPhoneWeb">' + autoJoinPhoneOptions() + '</select></label><div class="aj-actions"><button class="btn btn-p" onclick="processAutoJoinFromWeb()">▶ معالجة الرابط</button><button class="btn btn-s" onclick="clearAutoJoinInput()">مسح</button></div><div id="ajProcessStatus" class="aj-help"></div></div></section></div>' +
    '<section class="aj-card"><div class="row" style="justify-content:space-between;flex-wrap:wrap"><div><h3>سجل روابط الدعوة</h3><div class="aj-help">السجل مستقل عن إعدادات السياسة ويعرض النتائج الصريحة: joined أو pending أو skipped أو failed.</div></div><div class="aj-actions"><select id="ajStatusFilter" onchange="setAutoJoinStatus(this.value)"><option value="">كل الحالات</option><option value="joined" ' + (AJ.status === 'joined' ? 'selected' : '') + '>joined · تم الانضمام</option><option value="pending" ' + (AJ.status === 'pending' ? 'selected' : '') + '>pending · معلّق</option><option value="skipped" ' + (AJ.status === 'skipped' ? 'selected' : '') + '>skipped · تم التخطي</option><option value="failed" ' + (AJ.status === 'failed' ? 'selected' : '') + '>failed · فشل</option></select><button class="btn btn-d btn-sm" onclick="clearAutoJoinFromWeb()">مسح السجل</button></div></div>' + autoJoinHistoryHtml() + '</section></div>';
}
function clearAutoJoinInput(){ const input=document.getElementById('ajLinkInput'); if(input) input.value=''; }
function setAutoJoinStatus(value){ AJ.status=String(value||''); renderAutoJoin(document.getElementById('view')); }
async function saveAutoJoinFromWeb(){
  const status = document.getElementById('ajSettingsStatus');
  try {
    const out = await api('/api/wa/auto-join', { enabled:document.getElementById('ajEnabledWeb').checked, dailyLimit:Number(document.getElementById('ajLimitWeb').value), memberThreshold:Number(document.getElementById('ajThresholdWeb').value), requireJoinRequest:document.getElementById('ajRequestWeb').checked, notifyTelegram:document.getElementById('ajNotifyWeb').checked });
    AJ.settings = out; if (status) status.textContent = '✅ تم حفظ الإعدادات'; renderAutoJoin(document.getElementById('view'));
  } catch (error) { if (status) status.textContent = '❌ ' + error.message; }
}
async function processAutoJoinFromWeb(){
  const textEl = document.getElementById('ajLinkInput');
  const status = document.getElementById('ajProcessStatus');
  const text = textEl?.value?.trim() || '';
  if (!text) { if (status) status.textContent = '❌ الصق رابط دعوة أولاً'; return; }
  window.AJ_DRAFT = text;
  try {
    const out = await api('/api/wa/auto-join/process', { text, phoneNumber:document.getElementById('ajPhoneWeb')?.value || '' });
    const results = [...(out.accepted || []), ...(out.skipped || []), ...(out.failed || [])];
    const summary = results.map((row) => autoJoinStatusLabel(row.status || (out.accepted?.includes(row) ? 'joined' : 'failed'))).join('، ') || 'لا توجد روابط صالحة في النص';
    if (status) status.textContent = '✅ النتيجة: ' + summary;
    await loadAutoJoinData();
    window.AJ_DRAFT = '';
  } catch (error) { if (status) status.textContent = '❌ ' + error.message; }
}
async function clearAutoJoinFromWeb(){
  if (!confirm('مسح سجل روابط الانضمام لهذا الحساب؟')) return;
  try { await api('/api/wa/auto-join/history/clear', {}); AJ.history=[]; renderAutoJoin(document.getElementById('view')); }
  catch (error) { toast('❌ ' + error.message); }
}

function renderDashboard(v){
 const active=ST.rules.filter(r=>r.isActive!==false && r.enabled!==false).length;
 const entries=[['rules','📋 قواعد التحويل',ST.rules.length+' قاعدة · '+active+' مفعلة تقريباً'],['channels','📺 القنوات',ST.channels.length+' قناة'],['groups','👥 المجموعات','إدارة المجموعات'],['members','👥 مركز الأعضاء','القوائم والمهام'],['replies','💬 الردود التلقائية','إدارة الردود'],['autoJoin','🔗 الانضمام التلقائي','الإعدادات وسجل روابط الدعوة'],['messages','✉️ الرسائل','الإعدادات والإرسال الجماعي'],['mymsgs','📨 رسائلي','ميزات الرقم'],['ai','✦ الذكاء','النماذج والإعدادات']];
 const q=Q.trim().toLowerCase(), visible=entries.filter(x=>!q||x.slice(1).join(' ').toLowerCase().includes(q));
 v.innerHTML='<div class="msg-hero"><div><h2>لوحة التحكم</h2><p>حالة واتساب: '+(ST.waConnected?'متصل':'غير متصل')+' · ملخص البيانات المحمّلة</p></div><button class="btn btn-s" onclick="load()">↻ تحديث</button></div><div class="msg-grid">'+visible.map(x=>'<button type="button" class="msg-panel dash-card" data-go="'+x[0]+'"><strong>'+esc(x[1])+'</strong><small>'+esc(x[2])+'</small></button>').join('')+'</div>'+(visible.length?'':'<div class="empty">لا توجد أقسام مطابقة</div>');
 v.querySelectorAll('[data-go]').forEach(button=>button.addEventListener('click',()=>{Q='';document.getElementById('srchIn').value='';selectTab(button.dataset.go)}));
}

// ─── القواعد ────────────────────────────────────────────────────
function renderRules(v){
  const rules = !Q ? ST.rules : ST.rules.filter(r => (r.name||"").toLowerCase().includes(Q.toLowerCase()));
  if (!rules.length) {
    v.innerHTML = '<div class="empty"><div class="big">📋</div>لا توجد قواعد تحويل بعد<br>اضغط "قاعدة تحويل جديدة" للبدء</div>';
    return;
  }
  v.innerHTML = rules.map(r =>
    '<div class="card"><div class="row">' +
    '<div class="grow" onclick="openRuleSheet(\\''+r.id+'\\')" style="cursor:pointer">' +
    '<div class="nm">' + esc(r.name) + '</div>' +
    '<div class="meta">📥 ' + r.sources.length + ' مصدر ← 📤 ' +
    esc((r.destinations || (r.destination ? [r.destination] : [])).map(nameOf).join(' + ')) +
    (r.sourceNumber ? ' · 📱 ' + esc(r.sourceNumber) : "") + '</div>' +
    '<div class="chips">' +
    (r.blockLinks?'<span class="chip">🚫 روابط</span>':"") +
    (r.blockImages?'<span class="chip">🚫 صور</span>':"") +
    (r.blockVideos?'<span class="chip">🚫 فيديو</span>':"") +
    (r.blockAudios?'<span class="chip">🚫 صوت</span>':"") +
    (r.noForward?'<span class="chip">↩️ بدون علامة</span>':"") +
    '</div></div>' +
    '<label class="sw"><input type="checkbox" '+(r.enabled?"checked":"")+' onchange="toggleRule(\\''+r.id+'\\',this.checked)"><span class="sl"></span></label>' +
    '</div></div>'
  ).join("");
}

async function toggleRule(id, on){
  try { await api("/api/fw/rule/update", { id, patch:{ enabled:on } }); toast(on?"✅ تم تفعيل القاعدة":"⏸️ تم إيقاف القاعدة"); await load(); }
  catch(e){ toast("❌ "+e.message); load(); }
}

// ─── القنوات ────────────────────────────────────────────────────
function renderChannels(v){
  const items = filt(ST.channels);
  let html = '<div class="sechead"><span class="t">القنوات المحفوظة (' + ST.channels.length + ')</span><button class="btn btn-p" id="addChannelLink">＋ إضافة قناة برابط</button></div>';
  if (!items.length) {
    html += '<div class="empty"><div class="big">📺</div>لا توجد قنوات' + (Q?' مطابقة للبحث':'') + '<br>الصق رابط قناة واتساب في البحث بالأعلى لإضافتها</div>';
  } else {
    html += items.map(c =>
      '<div class="card"><div class="row">' +
      '<div class="avatar" data-jid="'+esc(c.id)+'" data-phone="'+esc(c.phoneNumber||'')+'">📺</div>' +
      '<div class="grow"><div class="nm">' + esc(c.name) + '</div>' +
      '<div class="meta">📺 قناة واتساب</div></div>' +
      '<button class="btn btn-d btn-ic" onclick="delChannel(\\''+esc(c.id)+'\\',\\''+esc(c.phoneNumber||'')+'\\')">🗑</button>' +
      '</div></div>'
    ).join("");
  }
  v.innerHTML = html;
  v.querySelector('#addChannelLink')?.addEventListener('click', addChannelFromLink);
  lazyPics();
}

async function addChannelFromLink(){
  const input = window.prompt('الصق رابط قناة WhatsApp، ويمكن أن يحتوي على query parameters:', 'https://whatsapp.com/channel/');
  if (!input?.trim()) return;
  Q = input.trim();
  const search = document.getElementById('srchIn');
  if (search) search.value = Q;
  await previewChannel(Q);
}

async function delChannel(id, phoneNumber=''){
  if (!confirm("حذف هذه القناة من قائمتك؟")) return;
  try { await api("/api/fw/channel/delete", { id, phoneNumber: phoneNumber || null }); toast("🗑 تم حذف القناة"); await load(); }
  catch(e){ toast("❌ "+e.message); }
}

// ─── مركز المجموعات: حالة + بحث + إجراءات سريعة ─────────────────────
function renderGroups(v){
  const all = Array.isArray(ST.groups) ? ST.groups : [];
  const pinned = new Set(Array.isArray(ST.groupsPinned) ? ST.groupsPinned : []);
  const connectedNumbers = (ST.numbers || []).map(n => String(n).replace(/\\D/g, ""));
  const isConnected = g => ST.waConnected && (g.phoneNumber ? connectedNumbers.includes(String(g.phoneNumber).replace(/\\D/g, "")) : connectedNumbers.length === 1);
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
    '<div class="gg-toolbar"><div class="gg-actions-main"><button class="gg-pill primary" data-refresh-groups><b>↻</b> تحديث من واتساب</button>' +
    '<button class="gg-pill" data-open-guard><b>🛡️</b> الحماية</button><button class="gg-pill" data-open-docs><b>📖</b> دليل الأوامر</button></div><span class="gg-count">عرض '+items.length+' من '+all.length+'</span></div>' +
    '<div class="gg-filters"><button class="gg-filter '+(GROUP_FILTER==='all'?'active':'')+'" data-gfilter="all">الكل · '+all.length+'</button><button class="gg-filter '+(GROUP_FILTER==='connected'?'active':'')+'" data-gfilter="connected">🟢 متصلة · '+connectedCount+'</button><button class="gg-filter '+(GROUP_FILTER==='pinned'?'active':'')+'" data-gfilter="pinned">⭐ المثبتة · '+pinned.size+'</button><button class="gg-filter '+(GROUP_FILTER==='attention'?'active':'')+'" data-gfilter="attention">⚠️ تحتاج انتباهاً · '+attentionCount+'</button></div>';
  if (GROUPS_LOADING) {
    html += '<div class="gc-list"><div class="gg-skeleton"></div><div class="gg-skeleton"></div><div class="gg-skeleton"></div></div>';
  } else if (GROUPS_ERROR) {
    html += '<div class="gg-error"><b>⚠️</b><div><strong>تعذّر تحميل قائمة المجموعات</strong><br>'+esc(GROUPS_ERROR)+'<br><button class="gg-pill" data-refresh-groups style="margin-top:9px">حاول مرة أخرى</button></div></div>';
  } else if (!items.length) {
    html += '<div class="empty"><div class="big">👥</div>'+(all.length?'لا توجد مجموعة مطابقة لهذا البحث أو الفلتر':'لا توجد مجموعات محفوظة بعد')+'<br><small>حدّث القائمة من واتساب، ثم افتح أي بطاقة لإدارة تفاصيلها أو دردشتها.</small></div>';
  } else {
    html += '<div class="gc-list">'+items.map(g=>{
      const live = isConnected(g);
      const phone = g.phoneNumber ? '+'+String(g.phoneNumber).replace(/\\D/g,'') : 'الرقم يُحدّد عند الاتصال';
      return '<article class="gc-card" data-card="'+esc(g.id)+'"><div class="gc-head" data-toggle="1" role="button" tabindex="0" aria-expanded="false">' +
        '<span class="gc-pic avatar" data-jid="'+esc(g.id)+'" data-phone="'+esc(g.phoneNumber||'')+'">👥</span><span class="gc-meta"><span class="gc-name">'+esc(g.name||'مجموعة بلا اسم')+'</span><span class="gc-sub"><span class="gc-count">'+(g.members?esc(g.members)+' عضو':'عدد الأعضاء غير متاح')+'</span><span>·</span><span>'+esc(phone)+'</span></span></span>' +
        '<span class="gc-head-actions"><button class="gc-pin '+(pinned.has(g.id)?'on':'')+'" data-pin="1" title="'+(pinned.has(g.id)?'إلغاء التثبيت':'تثبيت المجموعة')+'">'+(pinned.has(g.id)?'★':'☆')+'</button><span class="gc-status '+(live?'':'off')+'"><i></i><span>'+(live?'جاهزة':'غير جاهزة')+'</span></span><span class="gc-caret">⌄</span></span></div>' +
        '<div class="gc-body"><div class="gc-actions"><button class="gc-act chat" data-act="chat"><b>💬</b> فتح الدردشة</button><button class="gc-act manage" data-act="details"><b>⚙️</b> التفاصيل والإدارة</button><button class="gc-act" data-act="guard"><b>🛡️</b> الحماية والتحذيرات</button><button class="gc-act" data-act="docs"><b>📖</b> أوامر المجموعة</button></div></div></article>';
    }).join('')+'</div>';
  }
  html += '</div>';
  v.innerHTML = html;

  const refreshButtons = v.querySelectorAll('[data-refresh-groups]');
  refreshButtons.forEach(btn => btn.addEventListener('click', ()=>refreshGroups(btn)));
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
  // ChatUI.open has an object contract.  Passing positional arguments leaves
  // jid undefined and makes the chat silently refuse to open.  Prefer the
  // number stored with the group; a single connected number is a safe legacy
  // fallback for old rows that predate per-number binding.
  const phoneNumber = group?.phoneNumber || ((ST.numbers || []).length === 1 ? ST.numbers[0] : "");
  if (window.ChatUI) window.ChatUI.open({
    jid: group?.id || groupId,
    name: group?.name || groupId,
    phoneNumber,
  });
  else toast("❌ واجهة المحادثة لم تُحمَّل — حدّث الصفحة");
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
    '<div class="fld"><label for="bannedWords">الكلمات والعبارات الممنوعة الإضافية (اختياري)</label><textarea id="bannedWords" maxlength="2000" placeholder="كلمة أو عبارة في كل سطر">'+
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
    '<option value="length" '+(editingAutoPost?.excerptMode!=="ai"?"selected":"")+'>عدد أحرف محدد</option>' +
    '<option value="ai" '+(editingAutoPost?.excerptMode==="ai"?"selected":"")+'>الذكاء الاصطناعي (النموذج المختار في قسم الذكاء)</option>' +
    '<option value="full" '+(editingAutoPost?.excerptMode==="full"?"selected":"")+'>المقال كاملاً بدون اختصار</option></select></div>' +
    '<div class="fld" id="autoPostAiFields" style="display:'+(editingAutoPost?.excerptMode==="ai"?"block":"none")+'"><label for="autoPostAiPrompt">تعليمات الذكاء للنشر (اختياري)</label>' +
    '<textarea id="autoPostAiPrompt" maxlength="2000" placeholder="مثال: اختر أهم المعلومات ورتبها في نقاط" '+(canManage?"":"disabled")+'>'+esc(editingAutoPost?.aiPrompt||"")+'</textarea>' +
    '<div class="meta">يُستخدم مع الذكاء للمقالات العادية. للقصص تُنشر كاملة كما هي دون برومبت حتى لا تُختصر.</div></div>' +
    '<div class="fld" id="autoPostLengthFields" style="display:'+(editingAutoPost?.excerptMode && editingAutoPost?.excerptMode!=="length"?"none":"block")+'"><label for="autoPostLength">الحد الأقصى لأحرف المقتطف</label>' +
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
    const ai = event.target.value === "ai";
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
  const excerptLength = Number(document.getElementById("autoPostLength")?.value);
  if (!Number.isInteger(excerptLength) || excerptLength < 50 || excerptLength > 12000) return toast("⚠️ حدد طول المقتطف بين 50 و12000 حرف");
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
    const phone = el.dataset.phone || '';
    const cacheKey = jid + '|' + phone;
    if (picCache[cacheKey] === null) return;
    if (picCache[cacheKey]) { el.innerHTML = '<img src="'+picCache[cacheKey]+'">'; return; }
    try {
      const r = await api("/api/fw/pic?jid=" + encodeURIComponent(jid) + "&phoneNumber=" + encodeURIComponent(phone));
      picCache[cacheKey] = r.url || null;
      if (r.url) el.innerHTML = '<img src="'+r.url+'" onerror="this.remove()">';
    } catch(e){ picCache[cacheKey] = null; }
  });
}


// ─── شاشة إنشاء/تعديل قاعدة ─────────────────────────────────────
let SHEET = { srcSel:[], dstSel:[], flags:{}, editing:null, num:null };

function openRuleSheet(ruleId){
  const r = ruleId ? ST.rules.find(x=>x.id===ruleId) : null;
  SHEET = {
    editing: r ? r.id : null,
    srcSel: r ? [...(r.sources || [])] : [],
    dstSel: r ? [...(r.destinations || (r.destination ? [r.destination] : []))] : [],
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
        '<div class="it '+(SHEET.num===n?"sel":"")+'" onclick="SHEET.num=\\''+n+'\\';drawSheet()"><span class="chk">✓</span>'+esc(n)+'</div>'
      ).join("") + '</div></div>'
    : "") +

    '<div class="fld"><label>📥 المصادر — اختر واحداً أو أكثر (' + SHEET.srcSel.length + ' محدد)</label>' +
    '<input type="text" id="srcFilter" placeholder="🔍 فلترة سريعة…" oninput="filterPick(this,\\'srcPick\\')" style="margin-bottom:8px">' +
    '<div class="pick" id="srcPick">' +
    (all.length ? all.map(x =>
      '<div class="it '+(SHEET.srcSel.includes(x.id)?"sel":"")+'" data-nm="'+esc((x.name||"").toLowerCase())+'" onclick="togSrc(\\''+esc(x.id)+'\\')">' +
      '<span class="chk">✓</span>' + (x._t==="ch"?"📺 ":"👥 ") + esc(x.name) + '</div>'
    ).join("") : '<div class="it" style="color:var(--mut)">لا توجد عناصر — أضف قنوات أو حدّث المجموعات أولاً</div>') +
    '</div></div>' +

    '<div class="fld"><label>📤 المستلمون — اختر واحداً أو أكثر بعلامات الصح (' + SHEET.dstSel.length + ' محدد)</label>' +
    '<input type="text" placeholder="🔍 فلترة سريعة…" oninput="filterPick(this,\\'dstPick\\')" style="margin-bottom:8px">' +
    '<div class="pick" id="dstPick">' +
    (dstAll.length ? dstAll.map(x =>
      '<div class="it '+(SHEET.dstSel.includes(x.id)?"sel":"")+'" data-nm="'+esc((x.name||"").toLowerCase())+'" onclick="togDst(\\''+esc(x.id)+'\\')">' +
      '<span class="chk">✓</span>' + (x._t==="ch"?"📺 ":"👥 ") + esc(x.name) + '</div>'
    ).join("") : '<div class="it" style="color:var(--mut)">لا توجد عناصر</div>') +
    '</div>' +
    '<div style="margin-top:8px"><input type="text" id="dstPhones" placeholder="👤 أرقام أشخاص مباشرة، افصل بينها بفاصلة أو مسافة" value="' +
    SHEET.dstSel.filter(id=>String(id).endsWith("@s.whatsapp.net")).map(id=>esc(id.split("@")[0])).join(", ") + '" oninput="dstFromPhones(this.value)"></div></div>' +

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
function togSrc(id){
  const i = SHEET.srcSel.indexOf(id);
  if (i>=0) SHEET.srcSel.splice(i,1); else SHEET.srcSel.push(id);
  drawSheet();
}
function togDst(id){
  const i = SHEET.dstSel.indexOf(id);
  if (i >= 0) SHEET.dstSel.splice(i, 1); else SHEET.dstSel.push(id);
  drawSheet();
}
function dstFromPhones(value){
  const phones = String(value || '').split(/[,،\\s]+/).map(x=>x.replace(/\\D/g,''))
    .filter(x=>x.length >= 7 && x.length <= 15);
  const nonPrivate = SHEET.dstSel.filter(id=>!String(id).endsWith("@s.whatsapp.net"));
  SHEET.dstSel = [...new Set([...nonPrivate, ...phones.map(x=>x+"@s.whatsapp.net")])];
}
function filterPick(inp, pickId){
  const q = inp.value.trim().toLowerCase();
  document.querySelectorAll("#"+pickId+" .it").forEach(el=>{
    el.style.display = (!q || (el.dataset.nm||"").includes(q)) ? "" : "none";
  });
}

async function saveRule(){
  const name = document.getElementById("ruleName")?.value?.trim() || "";
  if (!SHEET.srcSel.length) return toast("⚠️ اختر مصدراً واحداً على الأقل");
  if (!SHEET.dstSel.length) return toast("⚠️ اختر مستلماً واحداً على الأقل");
  try {
    const route = {
      sources: SHEET.srcSel,
      destinations: SHEET.dstSel,
      // Compatibility for older server processes and imported rules.
      destination: SHEET.dstSel[0],
      sourceNumber: SHEET.num,
      ...SHEET.flags, ...(name ? {name} : {}),
    };
    if (SHEET.editing) {
      await api("/api/fw/rule/update", { id: SHEET.editing, patch: route });
      toast("✅ تم حفظ التعديلات");
    } else {
      await api("/api/fw/rule/create", route);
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
<script defer src="/group-chat-web.js?v=8.54.0"></script>
</body>
</html>`;
