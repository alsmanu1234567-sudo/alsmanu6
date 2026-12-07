// public/group-chat-web.js — [GROUP-CHAT v8.54.0]
// واجهة دردشة عربية RTL كاملة: سجل حي، اختيار سوكت المجموعة، وسائط view-once،
// ردود، إرسال ملفات/صوت، وإعادة اتصال SSE بلا حفظ وسائط مؤقتة على القرص.
(function () {
  'use strict';
  if (window.ChatUI) return;

  const STYLE_ID = 'gcw-style';
  const CSS = `
  .gcw-bg{position:fixed;inset:0;z-index:9998;display:none;flex-direction:column;background:#07101d;color:#edf5ff;direction:rtl;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Tahoma,Arial,sans-serif}
  .gcw-bg.open{display:flex;animation:gcw-in .18s ease-out}
  @keyframes gcw-in{from{opacity:0}to{opacity:1}}
  .gcw-head{display:flex;align-items:center;gap:10px;padding:13px max(14px,calc((100vw - 1040px)/2));border-bottom:1px solid #203149;background:linear-gradient(180deg,#11223aee,#0d1a2ddd);box-shadow:0 8px 26px #02061755;flex:none}
  .gcw-head .t{flex:1;min-width:0}.gcw-head .t b{display:block;font-size:16px;font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gcw-head .t span{display:block;margin-top:3px;font-size:11px;color:#91a7c4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .gcw-head .group-mark{width:39px;height:39px;display:grid;place-items:center;flex:none;border-radius:13px;background:linear-gradient(135deg,#2563eb,#7c3aed);font-size:19px;box-shadow:0 7px 20px #2563eb38}
  .gcw-state{display:inline-flex;align-items:center;gap:6px;max-width:126px;padding:7px 9px;border-radius:999px;border:1px solid #ffffff18;background:#ffffff0a;color:#b9c9df;font-size:10.5px;font-weight:800;white-space:nowrap}.gcw-state i{width:7px;height:7px;border-radius:50%;background:#fbbf24;box-shadow:0 0 0 3px #fbbf2420}.gcw-state.live{color:#a7f3d0;border-color:#34d3994d}.gcw-state.live i{background:#34d399;box-shadow:0 0 0 3px #34d39922}.gcw-state.bad{color:#fecaca;border-color:#f871714d}.gcw-state.bad i{background:#f87171;box-shadow:0 0 0 3px #f8717122}
  .gcw-x{display:grid;place-items:center;width:36px;height:36px;flex:none;border:1px solid #ffffff14;background:#ffffff0b;color:#e7f0ff;border-radius:12px;font-size:16px;cursor:pointer;transition:transform .14s,background .14s}.gcw-x:hover{background:#ffffff18}.gcw-x:active{transform:scale(.94)}
  .gcw-tools{display:flex;align-items:center;gap:7px;padding:9px max(14px,calc((100vw - 1040px)/2));background:#0c192a;border-bottom:1px solid #1a2b43;flex:none}.gcw-find{flex:1;min-width:0;border:1px solid #243854;border-radius:12px;background:#071321;color:#eaf3ff;padding:9px 11px;font:inherit;font-size:12px;outline:none}.gcw-find:focus{border-color:#38bdf8}.gcw-tools .hint{font-size:11px;color:#7f96b5;white-space:nowrap}
  .gcw-body{width:min(100%,1040px);margin:0 auto;flex:1;overflow-y:auto;overscroll-behavior:contain;padding:20px max(14px,calc((100vw - 1040px)/2)) 26px;display:flex;flex-direction:column;gap:9px;background:radial-gradient(80% 50% at 50% 0%,#12305220,transparent 70%),#07101d;scroll-behavior:smooth}
  .gcw-empty{width:100%;text-align:center;color:#8fa5c1;padding:54px 14px;font-size:13px;line-height:1.9}.gcw-empty .empty-icon{font-size:42px;display:block;margin-bottom:7px}.gcw-empty .empty-title{font-weight:900;color:#dbeafe;font-size:15px}.gcw-empty button{margin-top:14px}
  .gcw-msg{position:relative;max-width:min(84%,640px);align-self:flex-start;padding:10px 12px 7px;border:1px solid #20344e;border-radius:18px 18px 18px 6px;background:linear-gradient(150deg,#14263d,#101d30);box-shadow:0 7px 18px #0206172e;font-size:14px;line-height:1.55;color:#e7f0fd;word-wrap:break-word;cursor:pointer;touch-action:pan-y;user-select:none;transition:transform .12s,filter .12s,border-color .12s}.gcw-msg.me{align-self:flex-end;border-color:#16654f;background:linear-gradient(150deg,#0c4c3a,#0d332c);border-radius:18px 18px 6px 18px}.gcw-msg:hover{border-color:#3b82f666}.gcw-msg.pending{opacity:.58}.gcw-msg.failed{border-color:#f87171aa;background:#4c1d2544}.gcw-msg.pressing{transform:scale(.975);filter:brightness(1.18);box-shadow:0 0 0 2px #34d39988}
  .mbr-card>.mbr-shell-x{position:absolute;top:12px;left:12px;z-index:3;display:grid;place-items:center;width:36px;height:36px;border-radius:12px;background:#ffffff12;border:1px solid #ffffff2b;color:#f8fbff;font-size:18px;font-weight:900;box-shadow:0 6px 18px #02061766}.mbr-card>.mbr-shell-x:hover{background:#ffffff24;transform:rotate(90deg)}
  .mbr-kicker{margin-bottom:5px;color:#67e8f9;font-size:10px;font-weight:900;letter-spacing:.04em}.mbr-name{padding-left:34px}.gcw-msg .who{margin-bottom:3px;color:#67e8f9;font-size:11px;font-weight:900}.gcw-msg.me .who{color:#a7f3d0}.gcw-msg .tm{display:flex;align-items:center;justify-content:flex-start;gap:6px;margin-top:7px;color:#86a0bd;font-size:10px;direction:ltr;min-height:16px}.gcw-msg .kind{display:inline-flex;align-items:center;gap:5px;margin-bottom:6px;padding:4px 8px;border:1px solid #fbbf2438;border-radius:8px;background:#f59e0b16;color:#fcd34d;font-size:11px;font-weight:800}.gcw-msg .kind.vo{border-color:#fb718555;background:#be123c24;color:#fecdd3}.gcw-msg .rep{max-width:100%;margin-bottom:7px;padding:5px 8px;border-right:3px solid #38bdf8;border-radius:9px;background:#071321aa;color:#9cb1ca;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gcw-msg .txt{white-space:normal}.gcw-tick{display:inline-block;font-size:12px;color:#a4b5c9;letter-spacing:-2px}.gcw-tick.read{color:#55c7f3}
  .gcw-media{display:block;max-width:min(330px,70vw);max-height:330px;margin-top:7px;border-radius:13px;border:1px solid #ffffff16;object-fit:cover;background:#020617;cursor:zoom-in}.gcw-media.audio{width:min(290px,68vw);height:39px;cursor:default}.gcw-media.video{cursor:zoom-in}.gcw-file{display:flex;align-items:center;gap:9px;min-width:min(270px,64vw);margin-top:7px;padding:11px;border-radius:13px;background:#07132199;border:1px solid #ffffff16}.gcw-file .file-info{flex:1;min-width:0}.gcw-file b{display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gcw-file span{display:block;margin-top:2px;color:#8da3bf;font-size:10.5px}.gcw-file .gcw-dl{margin:0}.gcw-vo{display:flex;align-items:center;gap:10px;min-width:min(300px,72vw);margin-top:7px;padding:11px;border-radius:15px;background:linear-gradient(135deg,#4c1d3a88,#1e293b99);border:1px solid #fb718555;box-shadow:inset 0 1px 0 #ffffff12}.gcw-vo .vo-icon{width:43px;height:43px;display:grid;place-items:center;flex:none;border-radius:13px;background:#be123c33;color:#fecdd3;font-size:22px}.gcw-vo .vo-info{flex:1;min-width:0}.gcw-vo b{display:block;color:#ffe4e6;font-size:12px}.gcw-vo span{display:block;margin-top:3px;color:#fda4af;font-size:10.5px;line-height:1.5}.gcw-vo-thumb{width:42px;height:42px;border-radius:11px;object-fit:cover;flex:none}.gcw-dl{border:1px solid #34d39966;background:#064e3b66;color:#a7f3d0;border-radius:9px;padding:7px 9px;font:inherit;font-size:10.5px;font-weight:900;cursor:pointer;white-space:nowrap}.gcw-dl:hover{background:#05966966}.gcw-dl:disabled{opacity:.55;cursor:wait}
  .gcw-foot{width:min(100%,1040px);margin:0 auto;border-top:1px solid #203149;background:linear-gradient(180deg,#0e1b2c,#0b1727);padding:9px max(12px,calc((100vw - 1040px)/2)) 13px;flex:none;box-shadow:0 -12px 28px #02061744}.gcw-replybar{display:none;align-items:center;gap:8px;margin-bottom:8px;padding:8px 10px;border:1px solid #38bdf855;border-radius:12px;background:#08243a;color:#bdd4eb;font-size:11.5px}.gcw-replybar.on{display:flex}.gcw-replybar span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gcw-replybar button{width:27px;height:27px;border:0;border-radius:8px;background:#ffffff12;color:#e5efff;cursor:pointer}.gcw-row{display:flex;align-items:flex-end;gap:7px}.gcw-in{flex:1;min-width:0;min-height:44px;max-height:130px;resize:none;border:1px solid #29415f;border-radius:14px;background:#071321;color:#eff7ff;padding:11px 12px;font:inherit;font-size:14px;line-height:1.45;outline:none}.gcw-in:focus{border-color:#38bdf8;box-shadow:0 0 0 3px #38bdf81a}.gcw-send{height:44px;padding:0 17px;border:0;border-radius:13px;background:linear-gradient(135deg,#34d399,#22c55e);color:#042f24;font:inherit;font-size:13px;font-weight:900;cursor:pointer;box-shadow:0 8px 20px #10b98135}.gcw-send:disabled{opacity:.5;cursor:wait}.gcw-ico{width:44px;height:44px;display:grid;place-items:center;flex:none;border:1px solid #ffffff18;border-radius:13px;background:#ffffff0a;color:#e7f1ff;font-size:18px;cursor:pointer}.gcw-ico:hover{background:#ffffff16}.gcw-ico.rec{background:#7f1d1d;border-color:#ef4444;animation:gcw-pulse 1s infinite}.gcw-note{text-align:center;margin-top:7px;color:#7f96b5;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gcw-note.ok{color:#86efac}.gcw-note.err{color:#fda4af}.gcw-note.warn{color:#fcd34d}
  .gcw-toast{position:fixed;right:50%;bottom:22px;z-index:10010;max-width:calc(100% - 28px);transform:translate(50%,18px);opacity:0;pointer-events:none;padding:11px 15px;border:1px solid #ffffff20;border-radius:13px;background:#10233aee;color:#ecf5ff;box-shadow:0 14px 30px #020617aa;font-size:12px;font-weight:800;transition:opacity .2s,transform .2s}.gcw-toast.on{opacity:1;transform:translate(50%,0)}
  @keyframes gcw-pulse{0%,100%{opacity:1}50%{opacity:.48}}
  .gcw-lb{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:14px;background:#02040aee}.gcw-lb>*{max-width:100%;max-height:92vh;border-radius:15px;box-shadow:0 20px 70px #000}.gcw-lb video{background:#000}
  .mbr-bg{position:fixed;inset:0;z-index:10001;display:none;align-items:center;justify-content:center;padding:16px;background:#020617aa;backdrop-filter:blur(14px);direction:rtl;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Tahoma,Arial,sans-serif}.mbr-bg.open{display:flex;animation:gcw-in .16s ease-out}.mbr-card{position:relative;width:min(450px,100%);max-height:90vh;overflow:auto;border:1px solid #ffffff20;border-radius:24px;background:linear-gradient(160deg,#17283e,#0c1728 65%,#101a31);color:#e7f0fd;box-shadow:0 30px 85px #00000099}.mbr-top{display:flex;align-items:flex-start;gap:12px;padding:19px 17px 14px}.mbr-av{width:70px;height:70px;flex:none;padding:3px;border-radius:23px;background:conic-gradient(#34d399,#38bdf8,#a78bfa,#34d399)}.mbr-av img,.mbr-av .ph{width:100%;height:100%;display:grid;place-items:center;border-radius:19px;object-fit:cover;background:#081321;color:#8fa5c1;font-size:28px}.mbr-id{flex:1;min-width:0}.mbr-name{font-size:17px;font-weight:900;word-break:break-word}.mbr-num{margin-top:3px;color:#99aec9;font-size:12px;direction:ltr;text-align:right}.mbr-badges{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}.mbr-badge{padding:3px 8px;border:1px solid #ffffff18;border-radius:999px;background:#ffffff0b;color:#cbd9eb;font-size:10.5px;font-weight:800}.mbr-badge.admin{color:#a7f3d0;background:#34d3991b;border-color:#34d39955}.mbr-badge.super{color:#ddd6fe;background:#8b5cf61f;border-color:#a78bfa66}.mbr-badge.warn{color:#fde68a;background:#f59e0b1c;border-color:#fbbf2455}.mbr-x{width:32px;height:32px;border:1px solid #ffffff18;background:#ffffff0b;border-radius:10px;color:#e5efff;cursor:pointer}.mbr-sec{margin:5px 15px 0;padding:11px 12px;border:1px solid #ffffff12;border-radius:15px;background:#ffffff08}.mbr-sec h4{display:flex;justify-content:space-between;margin:0 0 6px;color:#9fb2cb;font-size:11px}.mbr-about{color:#dfebfa;font-size:12.5px;line-height:1.65;white-space:pre-wrap}.mbr-empty{color:#8fa5c1;font-size:12px}.mbr-vio{display:flex;gap:7px;padding:7px 0;border-top:1px dashed #ffffff14;color:#dbeafe;font-size:11.5px}.mbr-vio:first-of-type{border-top:0}.mbr-vio b{color:#fca5a5}.mbr-vio span{color:#8296b0;font-size:10px}.mbr-acts{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:13px 15px 17px}.mbr-btn{min-height:42px;border:1px solid #ffffff18;border-radius:12px;background:#ffffff0b;color:#e9f2ff;font:inherit;font-size:11px;font-weight:800;cursor:pointer}.mbr-btn:hover{background:#ffffff15}.mbr-btn.tg{color:#bae6fd;border-color:#38bdf855}.mbr-btn.pic{color:#ddd6fe;border-color:#a78bfa55}.mbr-btn.name{color:#a7f3d0;border-color:#34d39955}.mbr-btn.kick{grid-column:1/-1;color:#fecaca;border-color:#f8717155;background:#7f1d1d22}.mbr-btn:disabled{opacity:.5}.mbr-msg{display:none;margin:0 15px 11px;padding:9px 11px;border-radius:11px;font-size:11.5px;line-height:1.55}.mbr-msg.on{display:block}.mbr-msg.ok{color:#a7f3d0;background:#064e3b55;border:1px solid #34d39955}.mbr-msg.err{color:#fecaca;background:#7f1d1d55;border:1px solid #f8717155}.mbr-load{display:flex;align-items:center;justify-content:center;gap:9px;min-height:180px;padding:25px;color:#a9bad0;font-size:12px}.mbr-spin{width:18px;height:18px;border:2px solid #ffffff25;border-top-color:#34d399;border-radius:50%;animation:gcw-rotate .8s linear infinite}@keyframes gcw-rotate{to{transform:rotate(360deg)}}
  @media(max-width:560px){.gcw-head{padding-inline:10px}.gcw-head .t b{font-size:14px}.gcw-state{max-width:92px}.gcw-state span{max-width:55px;overflow:hidden;text-overflow:ellipsis}.gcw-tools{padding-inline:10px}.gcw-tools .hint{display:none}.gcw-body{padding-top:14px}.gcw-msg{max-width:91%;font-size:13.5px}.gcw-media{max-width:74vw}.gcw-row{gap:5px}.gcw-ico{width:40px;height:40px}.gcw-send{height:40px;padding-inline:13px}.gcw-in{min-height:40px}.mbr-acts{grid-template-columns:1fr}.mbr-btn.kick{grid-column:auto}}
  `;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const normalizeJid = (value) => {
    const raw = String(value || '').trim();
    const at = raw.lastIndexOf('@');
    if (at < 1) return raw;
    const left = raw.slice(0, at).replace(/:(?:device|\d+)$/i, '');
    const domain = raw.slice(at + 1).toLowerCase();
    return domain === 'g.us' ? left + '@g.us' : raw;
  };
  const tokenOf = () => {
    try { return new URLSearchParams(location.search).get('token') || localStorage.getItem('fw_token') || window.TOKEN || ''; }
    catch { return window.TOKEN || ''; }
  };

  async function api(path, body) {
    if (typeof window.api === 'function') return window.api(path, body);
    const headers = { 'x-webapp-token': tokenOf() };
    const opts = body
      ? { method:'POST', headers:{...headers, 'content-type':'application/json'}, body:JSON.stringify(body) }
      : { headers };
    const response = await fetch(path, opts);
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.error) throw new Error(json.error || ('HTTP ' + response.status));
    return json;
  }

  const KIND_ICON = {
    image:'🖼️ صورة', video:'🎬 فيديو', audio:'🎧 صوت', ptt:'🎙️ رسالة صوتية', sticker:'🧩 ملصق',
    document:'📄 ملف', location:'📍 موقع', contact:'👤 جهة اتصال', poll:'📊 استبيان', reaction:'❤️ تفاعل',
    text:'💬 نص', album:'🖼️ ألبوم صور', product:'🛍️ منتج', interactive:'🔘 أزرار/قائمة', system:'⚙️ نظام',
    event:'📅 مناسبة', media:'📎 وسائط', 'view-once':'👁️ عرض مرة واحدة', unknown:'❔ نوع آخر', empty:'␀ فارغة'
  };
  const labelOf = (message) => {
    const base = KIND_ICON[message.type] || ('❔ ' + (message.type || 'نوع آخر'));
    return (message.type === 'unknown' || !KIND_ICON[message.type]) && (message.rawKeys || []).length
      ? base + ' · ' + message.rawKeys.join(', ')
      : base;
  };

  const state = {
    jid:'', name:'', phoneNumber:'', reply:null, messages:[], filter:'', lastCount:-1,
    loading:false, sending:false, es:null, streamTimer:null, reconnectDelay:1200, streamGeneration:0,
    pollTimer:null, rec:null, pending:new Map(), memberRequest:0,
    // [LIVE v8.55.0] مؤشرات التسليم: آخر حدث فعلي، آخر seq، وحالة البث البديل
    cursor:0, lastEventAt:0, lpBusy:false, watchdog:null, catchUps:0, lastCatch:0
  };
  const el = (id) => document.getElementById(id);
  const isAudio = (m) => m.type === 'audio' || m.type === 'ptt' || String(m.mimetype || '').startsWith('audio/');
  const isImage = (m) => m.type === 'image' || m.type === 'sticker' || String(m.mimetype || '').startsWith('image/');
  const isVideo = (m) => m.type === 'video' || m.type === 'ptv' || String(m.mimetype || '').startsWith('video/');
  const isMedia = (m) => isAudio(m) || isImage(m) || isVideo(m) || m.type === 'document';
  const nowTime = () => new Date().toLocaleTimeString('ar', { hour:'2-digit', minute:'2-digit' });
  const quality = (m) => Number(Boolean(m?.text)) + Number(Boolean(m?.hasMedia)) * 3 + Number(Boolean(m?.thumb)) * 2 + Number(Boolean(m?.mimetype)) + Number(Boolean(m?.viewOnce)) * 2;

  function notify(message, kind) {
    if (typeof window.toast === 'function') { window.toast(message); return; }
    let node = el('gcw-toast');
    if (!node) { node = document.createElement('div'); node.id = 'gcw-toast'; node.className = 'gcw-toast'; document.body.appendChild(node); }
    node.textContent = message; node.className = 'gcw-toast on';
    clearTimeout(node._timer); node._timer = setTimeout(() => node.classList.remove('on'), 3000);
  }
  function setNote(text, kind) {
    const node = el('gcw-note'); if (!node) return;
    node.textContent = text; node.className = 'gcw-note' + (kind ? ' ' + kind : '');
  }
  function setState(text, kind) {
    const node = el('gcw-state'); if (!node) return;
    node.className = 'gcw-state ' + (kind || ''); node.innerHTML = '<i></i><span>' + esc(text) + '</span>';
  }
  function mediaUrl(message, download) {
    const query = new URLSearchParams({ jid: message.jid || state.jid, id: message.id });
    if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
    if (download) query.set('dl', '1');
    const token = tokenOf(); if (token) query.set('token', token);
    return '/api/wa/chat/media?' + query.toString();
  }
  function fileKindLabel(m) { return m.type === 'document' ? 'ملف' : (KIND_ICON[m.type] || 'وسيط'); }

  function build() {
    if (el('gcw-bg')) return;
    const bg = document.createElement('div'); bg.id = 'gcw-bg'; bg.className = 'gcw-bg';
    bg.innerHTML =
      '<div class="gcw-head"><button class="gcw-x" id="gcw-close" aria-label="إغلاق">✕</button><span class="group-mark">👥</span>' +
      '<div class="t"><b id="gcw-title">المحادثة</b><span id="gcw-sub">تهيئة المحادثة…</span></div>' +
      '<span class="gcw-state" id="gcw-state"><i></i><span>جارٍ الاتصال</span></span><button class="gcw-x" id="gcw-test" title="فحص السجل">🩺</button><button class="gcw-x" id="gcw-reload" title="تحديث الرسائل">↻</button></div>' +
      '<div class="gcw-tools"><input class="gcw-find" id="gcw-find" type="search" placeholder="ابحث داخل الرسائل…"><span class="hint">اضغط اسم العضو أو اضغط مطوّلاً على رسالته لفتح بطاقته</span></div>' +
      '<div class="gcw-body" id="gcw-body"><div class="gcw-empty"><span class="empty-icon">💬</span><span class="empty-title">جارٍ تحميل المحادثة</span></div></div>' +
      '<div class="gcw-foot"><div class="gcw-replybar" id="gcw-replybar"><span id="gcw-replytxt"></span><button id="gcw-replycancel" aria-label="إلغاء الرد">✕</button></div>' +
      '<div class="gcw-row"><button class="gcw-ico" id="gcw-pic" title="إرسال صورة أو فيديو أو ملف">📎</button><button class="gcw-ico" id="gcw-mic" title="تسجيل رسالة صوتية">🎤</button><textarea class="gcw-in" id="gcw-in" rows="1" placeholder="اكتب رسالة… Enter للإرسال"></textarea><button class="gcw-send" id="gcw-send">إرسال</button></div>' +
      '<input type="file" id="gcw-file" accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip" style="display:none"><div class="gcw-note" id="gcw-note">🟡 يبدأ البث اللحظي عند فتح المحادثة · لا تُحفظ الوسائط المؤقتة على القرص</div></div>';
    document.body.appendChild(bg);
    el('gcw-close').onclick = close;
    el('gcw-reload').onclick = () => load(true);
    el('gcw-test').onclick = () => selftest(true);
    el('gcw-replycancel').onclick = () => setReply(null);
    el('gcw-send').onclick = send;
    el('gcw-pic').onclick = () => el('gcw-file').click();
    el('gcw-file').onchange = (event) => { const file = event.target.files && event.target.files[0]; event.target.value = ''; if (file) uploadFile(file); };
    el('gcw-mic').onclick = recordVoice;
    el('gcw-find').oninput = (event) => { state.filter = event.target.value.trim().toLowerCase(); render(state.messages, true); };
    el('gcw-in').addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } });
    el('gcw-in').addEventListener('input', () => { const node = el('gcw-in'); node.style.height = 'auto'; node.style.height = Math.min(130, node.scrollHeight) + 'px'; });
    bg.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !el('mbr-bg')?.classList.contains('open')) close(); });
    // لا نعتمد على تركيز عنصر داخل البطاقة: Escape يجب أن يغلقها حتى لو كان
    // التركيز بقي على الرسالة أو على حقل البحث.
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const sheet = el('mbr-bg');
      if (sheet?.classList.contains('open')) { event.preventDefault(); event.stopPropagation(); closeMemberSheet(); }
      else if (el('gcw-bg')?.classList.contains('open')) { event.preventDefault(); close(); }
    }, true);
  }

  function setReply(message) {
    state.reply = message || null;
    const bar = el('gcw-replybar'); if (!bar) return;
    if (!state.reply) { bar.classList.remove('on'); el('gcw-replytxt').textContent = ''; return; }
    bar.classList.add('on'); el('gcw-replytxt').textContent = '↩ ردّ على: ' + (state.reply.preview || KIND_ICON[state.reply.type] || 'رسالة'); el('gcw-in').focus();
  }

  function viewOnceBlock(message) {
    const thumb = message.thumb ? '<img class="gcw-vo-thumb" src="data:image/jpeg;base64,' + esc(message.thumb) + '" alt="">' : '<div class="vo-icon">👁️</div>';
    const kind = fileKindLabel(message);
    return '<div class="gcw-vo">' + thumb + '<div class="vo-info"><b>عرض مرة واحدة · ' + esc(kind) + '</b><span>الوسيط لا يُفتح كرابط مكسور. اضغط للاستلام وإرساله إلى محادثة المالك في تيليجرام.</span></div><button class="gcw-dl" data-dl="' + esc(message.id) + '" data-vo="1">استلام</button></div>';
  }

  function mediaBlock(message) {
    if (message.localUrl) {
      if (isAudio(message)) return '<audio controls class="gcw-media audio" src="' + esc(message.localUrl) + '"></audio>';
      if (isVideo(message)) return '<video controls class="gcw-media video" src="' + esc(message.localUrl) + '"></video>';
      if (isImage(message)) return '<img class="gcw-media" data-media="1" data-kind="img" src="' + esc(message.localUrl) + '" alt="">';
      return '<div class="gcw-file"><span>📄</span><div class="file-info"><b>' + esc(message.fileName || 'ملف') + '</b><span>جارٍ الإرسال…</span></div></div>';
    }
    if (message.viewOnce) return viewOnceBlock(message);
    if (!message.hasMedia && !message.thumb && message.type !== 'document') return '';
    const src = mediaUrl(message, false);
    if (isAudio(message)) return '<audio controls class="gcw-media audio" preload="none" data-media="1" src="' + esc(src) + '"></audio>';
    if (isImage(message)) return '<img class="gcw-media" data-media="1" data-kind="img" data-id="' + esc(message.id) + '" loading="lazy" src="' + esc(src) + '" alt="صورة">';
    if (isVideo(message)) return '<video controls class="gcw-media video" preload="metadata" data-media="1" data-kind="video" data-id="' + esc(message.id) + '" src="' + esc(src) + '"></video>';
    return '<div class="gcw-file"><span>📄</span><div class="file-info"><b>' + esc(message.fileName || 'ملف مرفق') + '</b><span>' + esc(message.mimetype || 'ملف') + '</span></div><button class="gcw-dl" data-dl="' + esc(message.id) + '">تيليجرام</button></div>';
  }

  function bubble(message) {
    const mine = message.fromMe ? ' me' : '';
    const kindLabel = message.type && message.type !== 'text' ? esc(labelOf(message)) + (message.fileName ? ' · ' + esc(message.fileName) : '') + (message.seconds ? ' · ' + esc(message.seconds) + 'ث' : '') : '';
    const kind = (kindLabel || message.viewOnce) ? '<div class="kind' + (message.viewOnce ? ' vo' : '') + '">' + (message.viewOnce ? '👁️ ' : '') + (kindLabel || 'وسائط') + '</div>' : '';
    const reply = message.replyTo ? '<div class="rep">↩ ' + esc(message.replyPreview || message.replyTo) + '</div>' : '';
    const text = message.text ? '<div class="txt">' + esc(message.text).replace(/\n/g, '<br>') + '</div>' : '';
    const who = !message.fromMe && message.name
      ? '<div class="who" data-member="' + esc(message.id) + '" title="اضغط لفتح بطاقة العضو">' + esc(message.name) + ' ↗</div>'
      : '';
    const media = mediaBlock(message);
    const canSendToTelegram = !message.viewOnce && (message.hasMedia || message.type === 'document');
    const tick = message.fromMe ? '<span class="gcw-tick' + (Number(message.ack) >= 3 ? ' read' : '') + '" data-tick="' + esc(message.id) + '" title="' + (Number(message.ack) >= 3 ? 'قُرئت' : Number(message.ack) >= 2 ? 'وصلت' : 'أُرسلت') + '">' + (Number(message.ack) >= 2 ? '✓✓' : '✓') + '</span>' : '';
    const dl = canSendToTelegram ? '<button class="gcw-dl" data-dl="' + esc(message.id) + '">تيليجرام</button>' : '';
    return '<div class="gcw-msg' + mine + (message.pending ? ' pending' : '') + (message.failed ? ' failed' : '') + '" data-id="' + esc(message.id) + '" data-preview="' + esc((message.text || labelOf(message) || '').slice(0, 100)) + '">' + who + reply + kind + text + media + '<div class="tm">' + tick + esc(message.time || '') + (dl ? ' ' + dl : '') + '</div></div>';
  }

  function visibleMessages(messages) {
    if (!state.filter) return messages;
    const needle = state.filter;
    return messages.filter((message) => [message.text, message.name, message.type, message.fileName].filter(Boolean).join(' ').toLowerCase().includes(needle));
  }
  function render(messages, preserveScroll) {
    const body = el('gcw-body'); if (!body) return;
    const beforeBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 130;
    state.messages = Array.isArray(messages) ? messages : [];
    const visible = visibleMessages(state.messages);
    if (!visible.length) {
      body.innerHTML = state.messages.length ? '<div class="gcw-empty"><span class="empty-icon">🔎</span><span class="empty-title">لا توجد نتائج</span><br>جرّب كلمة بحث أخرى.</div>' : '<div class="gcw-empty"><span class="empty-icon">💬</span><span class="empty-title">لا توجد رسائل مسجّلة بعد</span><br>ستظهر رسائل الأعضاء هنا فور وصولها، ويمكنك بدء المحادثة الآن.</div>';
      state.lastCount = state.messages.length; return;
    }
    body.innerHTML = visible.map(bubble).join('');
    body.querySelectorAll('.gcw-msg').forEach((node) => {
      const message = state.messages.find((item) => String(item.id) === String(node.dataset.id));
      if (message) wireMessage(node, message);
    });
    body.querySelectorAll('img[data-media]').forEach((image) => image.addEventListener('error', () => { image.alt = 'تعذّر تحميل الوسيط — اضغط تيليجرام للاستلام'; image.style.opacity = '.45'; }));
    const shouldBottom = !preserveScroll || beforeBottom || state.lastCount < 0 || state.messages.length > state.lastCount;
    if (shouldBottom) { const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0); raf(() => { body.scrollTop = body.scrollHeight; }); }
    state.lastCount = state.messages.length;
    const sub = el('gcw-sub'); if (sub) sub.textContent = state.messages.length + ' رسالة · ' + (state.phoneNumber ? '+' + String(state.phoneNumber).replace(/\D/g, '') : 'الرقم يُحدّد تلقائياً');
  }

  function wireMessage(node, message) {
    longPress(node, message);
    node.onclick = (event) => {
      if (node.dataset.skip || event.target.closest('[data-media]') || event.target.closest('[data-dl]') || event.target.closest('audio') || event.target.closest('video')) return;
      setReply({ id:message.id, preview:node.dataset.preview, type:message.type });
    };
    // [MEMBER-CARD] الضغط على الاسم يفتح البطاقة مباشرة (بلا انتظار ضغط مطوّل)
    node.querySelectorAll('[data-member]').forEach((label) => label.addEventListener('click', (event) => {
      event.stopPropagation(); node.dataset.skip = '1'; openMemberSheet(message); setTimeout(() => { delete node.dataset.skip; }, 400);
    }));
    node.querySelectorAll('[data-media][data-kind]').forEach((media) => media.addEventListener('click', (event) => { event.stopPropagation(); openLightbox(media.getAttribute('src'), media.dataset.kind); }));
    node.querySelectorAll('[data-dl]').forEach((button) => button.addEventListener('click', (event) => { event.stopPropagation(); sendToTelegram(button, message.id); }));
  }

  async function sendToTelegram(button, id) {
    if (!button || button.disabled) return;
    button.disabled = true; const old = button.textContent; button.textContent = 'جارٍ الاستلام…';
    try { await api('/api/wa/chat/to-telegram', { jid:state.jid, id, phoneNumber:state.phoneNumber }); button.textContent = '✅ أُرسل للمالك'; setNote('✅ تم استرجاع الوسيط وإرساله إلى محادثة المالك في تيليجرام', 'ok'); }
    catch (error) { button.textContent = '❌ تعذّر'; setNote('❌ ' + error.message, 'err'); notify('تعذّر استرجاع الوسيط: ' + error.message); }
    setTimeout(() => { if (button.isConnected) { button.textContent = old; button.disabled = false; } }, 3000);
  }

  function openLightbox(src, kind) {
    if (!src) return;
    const box = document.createElement('div'); box.className = 'gcw-lb';
    const node = document.createElement(kind === 'video' ? 'video' : 'img'); node.src = src; node.alt = ''; if (kind === 'video') node.controls = true;
    box.appendChild(node); box.onclick = () => box.remove(); document.body.appendChild(box);
  }

  function appendOptimistic(message) {
    state.messages.push(message); render(state.messages, true); return message;
  }
  function replacePending(tempId, message) {
    const index = state.messages.findIndex((item) => item.id === tempId);
    if (index >= 0) state.messages.splice(index, 1, message); else state.messages.push(message);
    render(state.messages, true);
  }
  function removeMessage(id) { state.messages = state.messages.filter((item) => item.id !== id); render(state.messages, true); }
  // دمج نتيجة التحميل مع ما وصل عبر SSE أثناء بقاء الطلب مفتوحاً؛ إعادة
  // الرسم من نتيجة HTTP وحدها كانت تمحو رسالة وصلت في نفس اللحظة.
  function mergeMessages(current, incoming) {
    const map = new Map();
    const put = (item) => {
      if (!item || !item.id) return;
      const key = String(item.id), old = map.get(key);
      if (!old) { map.set(key, item); return; }
      const preferred = item.updated || quality(item) >= quality(old) ? item : old;
      const merged = { ...old, ...preferred };
      merged.ack = Math.max(Number(old.ack || 0), Number(item.ack || 0));
      if (old.pending && !item.pending) merged.pending = false;
      map.set(key, merged);
    };
    (Array.isArray(current) ? current : []).forEach(put);
    (Array.isArray(incoming) ? incoming : []).forEach(put);
    return [...map.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
  }

  function markLive() { state.lastEventAt = Date.now(); setState('متصل مباشرة', 'live'); }
  function lastTsOf() { return state.messages.reduce((max, item) => Math.max(max, Number(item.ts || 0)), 0); }
  function onIncoming(message) {
    if (!message || !message.id) return;
    markLive();
    if (normalizeJid(message.jid || state.jid) !== state.jid) return;
    // messages.upsert قد يرسل نسخة حقيقية بعد optimistic bubble أو stub ثم نسخة غنية.
    const pending = state.messages.find((item) => item.pending && item.fromMe && message.fromMe && item.text === message.text);
    if (pending) { state.pending.delete(pending.id); replacePending(pending.id, message); return; }
    const index = state.messages.findIndex((item) => String(item.id) === String(message.id));
    if (index >= 0) {
      if (message.updated || quality(message) > quality(state.messages[index])) { state.messages.splice(index, 1, message); render(state.messages, true); }
      return;
    }
    state.messages.push(message); render(state.messages, false);
  }
  function applyAck(id, ack) {
    const message = state.messages.find((item) => String(item.id) === String(id));
    if (message && Number(ack) > Number(message.ack || 0)) { message.ack = Number(ack); render(state.messages, true); }
  }

  // ══════════ [LIVE v8.55.0] ثلاث قنوات لتسليم فوري لا يضيع رسالة ══════════
  // ① SSE يحمل seq لكل حدث + نبض data كل ١٠ ثوانٍ ⇒ نعرف أن القناة حيّة فعلاً
  //    (لا مجرد اتصال مفتوح يخزّنه وسيط).
  // ② long-poll على /api/wa/chat/wait يحلّ محلّ SSE لحظياً إذا مات أو تجمّد.
  // ③ شبكة أمان: تسوية صامتة بـ since= آخر ts ⇒ أسوأ حالة تأخير ثوانٍ معدودة
  //    حتى لو انقطع كل شيء بلا إشعار.
  function closeStream(clearTimer) {
    state.streamGeneration++;
    if (state.es) { try { state.es.close(); } catch {} state.es = null; }
    if (clearTimer !== false && state.streamTimer) { clearTimeout(state.streamTimer); state.streamTimer = null; }
  }
  function stopWatchdog() { if (state.watchdog) { clearInterval(state.watchdog); state.watchdog = null; } }
  function scheduleReconnect(generation) {
    if (!state.jid || generation !== state.streamGeneration || state.streamTimer) return;
    const wait = state.reconnectDelay;
    state.reconnectDelay = Math.min(20000, Math.round(state.reconnectDelay * 1.7));
    state.streamTimer = setTimeout(() => { state.streamTimer = null; connectStream(); }, wait);
  }

  async function catchUp() {
    if (!state.jid || state.loading) return;
    const since = lastTsOf();
    try {
      const query = new URLSearchParams({ jid: state.jid, limit: '60' });
      if (since) query.set('since', String(Math.max(0, since - 1)));
      if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
      if (tokenOf()) query.set('token', tokenOf());
      const out = await api('/api/wa/chat/messages?' + query.toString());
      state.catchUps++;
      if (Number(out.cursor || 0) > state.cursor) state.cursor = Number(out.cursor);
      const incoming = out.messages || [];
      if (incoming.length) {
        const liveNow = state.messages.filter((item) => !item.pending);
        render(mergeMessages(liveNow, incoming), true);
        markLive();
      }
    } catch { setState('السجل فقط', 'bad'); }
  }

  async function longPollLoop(generation) {
    if (state.lpBusy) return;
    state.lpBusy = true;
    try {
      while (state.jid && generation === state.streamGeneration) {
        const query = new URLSearchParams({ jid: state.jid, since: String(state.cursor || 0), timeout: '20000' });
        if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
        if (tokenOf()) query.set('token', tokenOf());
        let out = null;
        try { out = await api('/api/wa/chat/wait?' + query.toString()); }
        catch (error) { await new Promise((done) => setTimeout(done, 1500)); continue; }
        if (generation !== state.streamGeneration) break;
        const events = out.events || [];
        for (const item of events) {
          if (item.seq) state.cursor = Math.max(state.cursor, Number(item.seq));
          if (item.type === 'message') onIncoming(item.message);
          else if (item.type === 'ack') applyAck(item.id, item.ack);
        }
        if (events.length) markLive();
        else if (Number(out.cursor || 0) > state.cursor) state.cursor = Number(out.cursor);
      }
    } finally { state.lpBusy = false; }
  }
  function startLongPoll() {
    if (state.lpBusy || !state.jid) return;
    setNote('🟡 المسار المباشر غير متاح — البث البديل يعمل الآن (بدون تأخير)', 'warn');
    longPollLoop(state.streamGeneration);
  }

  function startWatchdog() {
    stopWatchdog();
    if (typeof setInterval !== 'function') return;
    state.watchdog = setInterval(() => {
      if (!state.jid || document.hidden) return;
      const idle = Date.now() - (state.lastEventAt || 0);
      const open = Boolean(state.es && state.es.readyState === 1);
      // النبض كل ١٠ ثوانٍ على القناة السليمة، فالعتبة ١٢ث: لا نلمس شيئاً وهي حيّة
      if (open && idle < 12000) return;
      if (!open && idle > 5000) startLongPoll();  // لا اتصال ⇒ بديل فوراً
      if (open && idle > 16000) startLongPoll();  // اتصال مفتوح بلا نبض ⇒ مخزَّن عند وسيط
      const now = Date.now();
      if (now - (state.lastCatch || 0) < 4000) return;   // لا نُغرق الخادم بتسويات
      state.lastCatch = now;
      catchUp();                                   // تسوية صامتة مع السجل
    }, 2500);
    try { state.watchdog.unref?.(); } catch {}
  }

  function connectStream() {
    if (!state.jid) return;
    closeStream(false);
    const generation = state.streamGeneration;
    const query = new URLSearchParams({ jid: state.jid });
    if (state.cursor) query.set('since', String(state.cursor));
    if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
    if (tokenOf()) query.set('token', tokenOf());
    let stream;
    try { stream = new EventSource('/api/wa/chat/stream?' + query.toString()); } catch { startLongPoll(); return; }
    state.es = stream;
    stream.onopen = () => {
      if (generation !== state.streamGeneration) return;
      state.reconnectDelay = 1200;
      markLive();
      setNote('🟢 متصل مباشرة بواتساب — رسائل الأعضاء تظهر لحظياً', 'ok');
      if (!state.messages.length) load(false); else catchUp();
    };
    stream.onmessage = (event) => {
      let data; try { data = JSON.parse(event.data); } catch { return; }
      markLive();
      if (data.seq) state.cursor = Math.max(state.cursor, Number(data.seq));
      if (data.type === 'message') onIncoming(data.message);
      else if (data.type === 'ack') applyAck(data.id, data.ack);
      else if (data.type === 'hello' && !state.cursor && data.cursor) state.cursor = Number(data.cursor) || 0;
    };
    stream.onerror = () => {
      if (generation !== state.streamGeneration) return;
      try { stream.close(); } catch {}
      if (state.es === stream) state.es = null;
      setState('إعادة الاتصال', '');
      startLongPoll();                 // البديل يعمل الآن: لا نترك المستخدم بلا بث
      scheduleReconnect(generation);
    };
  }

  async function load(force) {
    if (!state.jid || state.loading) return;
    state.loading = true;
    if (!state.messages.length) { const body = el('gcw-body'); if (body) body.innerHTML = '<div class="gcw-empty"><span class="empty-icon">⏳</span><span class="empty-title">جارٍ تحميل الرسائل</span></div>'; }
    try {
      const out = await api('/api/wa/chat/messages?jid=' + encodeURIComponent(state.jid) + '&limit=150' + (state.phoneNumber ? '&phoneNumber=' + encodeURIComponent(state.phoneNumber) : ''));
      if (out.group) { state.name = out.group.name || state.name; state.phoneNumber = out.group.phoneNumber || state.phoneNumber; if (el('gcw-title')) el('gcw-title').textContent = state.name || 'المحادثة'; }
      const liveMessages = state.messages.slice();
      const merged = mergeMessages(liveMessages, out.messages || []);
      render(merged, Boolean(liveMessages.length && !force));
      if (out.group?.connected === false) { setState('الرقم غير جاهز', 'bad'); setNote('⚠️ المجموعة محفوظة، لكن الرقم المرتبط بها غير متصل حالياً', 'warn'); }
    } catch (error) {
      const body = el('gcw-body'); if (body) body.innerHTML = '<div class="gcw-empty"><span class="empty-icon">⚠️</span><span class="empty-title">تعذّر تحميل المحادثة</span><br>' + esc(error.message) + '<br><button class="gcw-send" id="gcw-retry">إعادة المحاولة</button></div>';
      el('gcw-retry')?.addEventListener('click', () => load(true)); setState('فشل التحميل', 'bad'); setNote('❌ ' + error.message, 'err');
    } finally { state.loading = false; }
  }

  async function send() {
    if (state.sending) return;
    const input = el('gcw-in'); const text = input.value.trim(); if (!text || !state.jid) return;
    state.sending = true; el('gcw-send').disabled = true;
    const tempId = 'tmp-' + Date.now() + '-' + Math.random().toString(16).slice(2);
    const temp = { id:tempId, jid:state.jid, fromMe:true, type:'text', text, time:nowTime(), ts:Date.now(), ack:0, pending:true };
    appendOptimistic(temp); state.pending.set(tempId, temp); input.value = ''; input.style.height = 'auto'; const replyId = state.reply?.id || null; setReply(null);
    try {
      const out = await api('/api/wa/chat/send', { jid:state.jid, phoneNumber:state.phoneNumber, text, replyTo:replyId });
      if (out.message) { state.pending.delete(tempId); replacePending(tempId, out.message); } else { const found = state.messages.find((item) => item.id === tempId); if (found) found.pending = false; render(state.messages, true); }
      setNote('🟢 أُرسلت الرسالة من الرقم المرتبط بالمجموعة', 'ok');
    } catch (error) { state.pending.delete(tempId); removeMessage(tempId); notify('تعذّر الإرسال: ' + error.message); setNote('❌ ' + error.message, 'err'); }
    state.sending = false; el('gcw-send').disabled = false;
  }

  function kindFromFile(file) {
    const mime = String(file.type || '').toLowerCase();
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'document';
  }
  async function uploadFile(file) {
    if (file.size > 16 * 1024 * 1024) { notify('الحجم أكبر من 16 ميجابايت'); return; }
    const kind = kindFromFile(file); await uploadBlob(file, kind, file.name || 'ملف');
  }
  async function uploadBlob(blob, kind, fileName) {
    if (!state.jid) return;
    const id = 'tmp-' + Date.now() + '-' + Math.random().toString(16).slice(2); const localUrl = URL.createObjectURL(blob);
    const local = { id, jid:state.jid, fromMe:true, type:kind === 'audio' ? 'audio' : kind, text:'', time:nowTime(), ts:Date.now(), ack:0, pending:true, hasMedia:true, mimetype:blob.type, localUrl, fileName:fileName || 'وسيط' };
    appendOptimistic(local); state.pending.set(id, local);
    const params = new URLSearchParams({ jid:state.jid, phoneNumber:state.phoneNumber, kind, caption:'', replyTo:state.reply?.id || '' });
    try {
      const headers = { 'content-type':'application/octet-stream', 'x-mime':blob.type || '', 'x-file-name':fileName || '', 'x-webapp-token':tokenOf() };
      const response = await fetch('/api/wa/chat/send-media?' + params.toString(), { method:'POST', headers, body:blob });
      const out = await response.json().catch(() => ({})); if (!response.ok || out.error) throw new Error(out.error || ('HTTP ' + response.status));
      URL.revokeObjectURL(localUrl); state.pending.delete(id); if (out.message) replacePending(id, out.message); else removeMessage(id); setReply(null); setNote('🟢 تم إرسال الوسيط من اتصال المجموعة', 'ok');
    } catch (error) { URL.revokeObjectURL(localUrl); state.pending.delete(id); removeMessage(id); notify('تعذّر إرسال الملف: ' + error.message); setNote('❌ ' + error.message, 'err'); }
  }

  async function recordVoice() {
    const button = el('gcw-mic');
    if (state.rec?.state === 'recording') { try { state.rec.stop(); } catch {} return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) { notify('المتصفح لا يدعم التسجيل الصوتي — استخدم كروم'); return; }
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio:true }); } catch (error) { notify('تعذّر الوصول للميكروفون: ' + error.message); return; }
    const types = ['audio/ogg;codecs=opus','audio/webm;codecs=opus','audio/mp4','audio/webm']; const mime = types.find((type) => { try { return MediaRecorder.isTypeSupported(type); } catch { return false; } }) || '';
    const recorder = new MediaRecorder(stream, mime ? { mimeType:mime } : undefined); const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
    recorder.onstop = async () => { try { stream.getTracks().forEach((track) => track.stop()); } catch {} button.textContent='🎤'; button.classList.remove('rec'); state.rec=null; const blob=new Blob(chunks,{type:mime||'audio/webm'}); if(blob.size<900){notify('التسجيل قصير جداً');return;} await uploadBlob(blob,'ptt','رسالة صوتية'); };
    state.rec=recorder; recorder.start(); button.textContent='⏹'; button.classList.add('rec'); setNote('🔴 جارٍ التسجيل… اضغط ⏹ للإرسال', 'warn');
  }

  async function selftest(show) {
    let result, error; try { result = await api('/api/wa/chat/selftest'); } catch (e) { error = e.message; }
    if (!show) return result;
    const lines = ['🩺 فحص الويب آب · سجل المحادثة', '—'.repeat(28)];
    if (error) lines.push('❌ ' + error);
    if (result) { lines.push('السجل المشترك: ' + (result.sameModule ? '✅' : '❌')); lines.push('المحادثات: ' + result.chats.length + ' · الرسائل: ' + result.totalMessages); if (result.tap) { lines.push('الصنبور: ' + (result.tap.tapInstalled ? '✅' : '❌') + ' · notify: ' + result.tap.types.notify + ' · append: ' + result.tap.types.append); lines.push('آخر ما وصل: ' + ((result.tap.last || []).slice(-3).map((x) => x.type + ':' + (x.keys || []).join(',')).join(' | ') || 'لا شيء')); } lines.push(result.totalMessages ? '✅ السجل يستقبل رسائل واردة وصادرة.' : '⚠️ لا توجد رسالة مسجّلة بعد — أرسل رسالة في المجموعة ثم أعد الفحص.'); }
    const body = el('gcw-body'); if (body) body.innerHTML = '<pre style="direction:ltr;text-align:left;white-space:pre-wrap;line-height:1.75;color:#cbd5e1;background:#06101d;border:1px solid #203149;border-radius:14px;padding:14px;font:12px ui-monospace,monospace">' + esc(lines.join('\n')) + '</pre>';
    return result;
  }

  function memberSheetShell(inner) {
    let bg = el('mbr-bg');
    if (!bg) { bg = document.createElement('div'); bg.id='mbr-bg'; bg.className='mbr-bg'; document.body.appendChild(bg); bg.addEventListener('click',(event)=>{if(event.target===bg)closeMemberSheet();}); }
    // زر الإغلاق جزء من غلاف البطاقة نفسه، لذلك يبقى موجوداً أثناء التحميل
    // وحتى عند ظهور رسالة خطأ — لا تتحول البطاقة إلى نافذة بلا مخرج.
    bg.innerHTML = '<div class="mbr-card" role="dialog" aria-modal="true" aria-label="بطاقة العضو"><button class="mbr-x mbr-shell-x" id="mbr-close" aria-label="إغلاق بطاقة العضو" title="إغلاق">✕</button>' + inner + '</div>';
    bg.classList.add('open');
    const closeButton = el('mbr-close');
    closeButton?.addEventListener('click', closeMemberSheet);
    try { closeButton?.focus({ preventScroll: true }); } catch { closeButton?.focus?.(); }
    return bg;
  }
  function closeMemberSheet() { state.memberRequest += 1; el('mbr-bg')?.classList.remove('open'); }
  function fmtDate(ts) { try { const n=Number(ts); const date=new Date(Number.isFinite(n)&&n>0&&n<1e12?n*1000:ts); return date.toLocaleDateString('ar',{day:'2-digit',month:'short'})+' · '+date.toLocaleTimeString('ar',{hour:'2-digit',minute:'2-digit'}); } catch { return ''; } }
  const VIO_LABEL = { warned:'تحذير', kicked:'طرد', deleted:'حذف رسالة', join:'انضمام', left:'خروج' };
  function memberCardHTML(card) {
    const picture = card.pictureUrl ? '<img src="' + esc(card.pictureUrl) + '" alt="" onerror="this.outerHTML=\'<div class=\"ph\">👤</div>\'>' : '<div class="ph">👤</div>';
    const badge=(text,cls)=>'<span class="mbr-badge '+(cls||'')+'">'+esc(text)+'</span>';
    const badges=(card.isSuperAdmin?badge('👑 مالك المجموعة','super'):card.isAdmin?badge('🛡️ مشرف','admin'):badge('عضو'))+(card.isMe?badge('هذا أنت'):'')+(card.warnings?badge('⚠️ '+card.warnings+' تحذير','warn'):'');
    const violations=(card.violations||[]).length?(card.violations||[]).map((item)=>'<div class="mbr-vio"><b>'+esc(VIO_LABEL[item.kind]||item.kind||'حدث')+'</b><div style="flex:1">'+esc(item.reason||item.text||'—')+'</div><span>'+esc(fmtDate(item.at))+'</span></div>').join(''):'<div class="mbr-empty">لا مخالفات مسجّلة على هذا العضو ✅</div>';
    const number = card.number ? '+' + card.number : 'المعرّف: ' + (card.id || 'غير متاح');
    const groupMeta = [card.subject, card.size ? card.size + ' عضواً' : '', card.joinedAt ? 'انضم: ' + fmtDate(card.joinedAt) : ''].filter(Boolean).join(' · ');
    return '<div class="mbr-top"><div class="mbr-av">'+picture+'</div><div class="mbr-id"><div class="mbr-kicker">بطاقة عضو حقيقية · WhatsApp</div><div class="mbr-name">'+esc(card.name||'عضو')+'</div><div class="mbr-num">'+esc(number)+'</div><div class="mbr-badges">'+badges+'</div></div></div>'+(groupMeta?'<div class="mbr-sec"><h4><span>المجموعة</span><span>'+esc(groupMeta)+'</span></h4></div>':'')+(card.about?'<div class="mbr-sec"><h4>الوصف / الحالة</h4><div class="mbr-about">'+esc(card.about)+'</div></div>':'')+'<div class="mbr-sec"><h4><span>المخالفات وسجل الحماية</span><span>'+((card.violations||[]).length)+'</span></h4>'+violations+(card.kickedBefore?'<div class="mbr-empty" style="margin-top:7px;color:#fecaca">سبق تسجيل طرد هذا العضو من المجموعة</div>':'')+'</div><div class="mbr-msg" id="mbr-msg"></div><div class="mbr-acts"><button class="mbr-btn tg" data-act="to-telegram">📩 إرسال البروفايل لتيليجرام</button><button class="mbr-btn pic" data-act="copy-pic">🖼️ نسخ صورته إلى صورتي</button><button class="mbr-btn name" data-act="copy-name">✏️ نسخ اسمه إلى اسمي</button>'+(card.isAdmin&&!card.isSuperAdmin?'<button class="mbr-btn" data-act="demote">⬇️ تنزيل من الإشراف</button>':'<button class="mbr-btn" data-act="promote">⬆️ رفع مشرف</button>')+'<button class="mbr-btn kick" data-act="kick">🚪 طرد من المجموعة</button></div>';
  }
  function sheetMsg(text, kind) { const node=el('mbr-msg'); if(!node)return; node.className='mbr-msg on '+(kind==='err'?'err':'ok'); node.textContent=text; }
  function wireMemberCard(card) {
    el('mbr-bg').querySelectorAll('[data-act]').forEach((button)=>button.onclick=async()=>{const action=button.dataset.act;if(action==='kick'&&!confirm('طرد '+(card.name||'العضو')+' من المجموعة؟'))return;const old=button.textContent;button.disabled=true;button.textContent='⏳ جارٍ التنفيذ…';try{const out=await api('/api/wa/chat/member/action',{jid:state.jid,id:card.id,phoneNumber:state.phoneNumber,action});sheetMsg(out.message||'تم التنفيذ ✅','ok');if(['promote','demote','kick'].includes(action)&&action==='kick')setTimeout(closeMemberSheet,1200);}catch(error){sheetMsg(error.message||'فشل الإجراء','err');}button.disabled=false;button.textContent=old;});
  }
  async function openMemberSheet(message) {
    if (!message || message.fromMe) { if(message?.fromMe) notify('هذه رسالتك — بطاقة العضو متاحة لرسائل الآخرين'); return; }
    const id=message.participant||message.author; if(!id){notify('لا يمكن تحديد صاحب الرسالة');return;}
    const request=++state.memberRequest;
    memberSheetShell('<div class="mbr-load"><span class="mbr-spin"></span> جارٍ تحميل بطاقة العضو…</div>');
    try {
      const hintName=message.name&&message.name!==id?message.name:'';
      const query='/api/wa/chat/member?jid='+encodeURIComponent(state.jid)+'&id='+encodeURIComponent(id)+(state.phoneNumber?'&phoneNumber='+encodeURIComponent(state.phoneNumber):'')+(hintName?'&name='+encodeURIComponent(hintName):'');
      const card=await api(query);
      if(request!==state.memberRequest||!state.jid)return;
      card.id=id; if(hintName&&!card.name)card.name=hintName; if(card.pictureUrl){card.pictureUrl += (card.pictureUrl.includes('?')?'&':'?')+'token='+encodeURIComponent(tokenOf());} memberSheetShell(memberCardHTML(card)); wireMemberCard(card);
    } catch(error) {
      if(request!==state.memberRequest)return;
      memberSheetShell('<div class="mbr-load">⚠️ '+esc(error.message||'تعذّر تحميل البطاقة')+'</div>');
    }
  }
  function longPress(node, message) {
    let timer = null, fired = false, pointerId = null, startX = 0, startY = 0;
    const markSkipClick = () => {
      node.dataset.skip = '1';
      clearTimeout(node._skipTimer);
      node._skipTimer = setTimeout(() => { delete node.dataset.skip; }, 650);
    };
    const cancel = () => {
      clearTimeout(timer); timer = null; pointerId = null;
      node.classList.remove('pressing');
    };
    const open = (event) => {
      fired = true;
      node.classList.add('pressing');
      markSkipClick();
      try { event?.preventDefault?.(); } catch {}
      try { navigator.vibrate?.(18); } catch {}
      openMemberSheet(message);
    };
    const start = (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      cancel(); fired = false; pointerId = event.pointerId;
      startX = event.clientX || 0; startY = event.clientY || 0;
      timer = setTimeout(() => open(event), 460);
    };
    const move = (event) => {
      if (pointerId !== null && event.pointerId !== pointerId) return;
      const dx = (event.clientX || 0) - startX, dy = (event.clientY || 0) - startY;
      if (Math.hypot(dx, dy) > 12) cancel();
    };
    const end = (event) => {
      if (pointerId !== null && event.pointerId !== pointerId) return;
      const wasLong = fired;
      cancel();
      if (wasLong) { markSkipClick(); try { event.preventDefault(); } catch {} }
    };
    node.addEventListener('pointerdown', start);
    node.addEventListener('pointermove', move, { passive: true });
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', cancel);
    node.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') cancel(); });
    node.addEventListener('contextmenu', (event) => {
      event.preventDefault(); cancel(); fired = true; markSkipClick(); openMemberSheet(message);
    });
  }

  // [GROUP-CHAT-CONTRACT] يستقبل الشكل الكائني ({jid,name,phoneNumber}) من الويب آب
  // والشكل الموضعي القديم (jid,name,phoneNumber) — أي اختلاف بينهما أسقط الزر سابقاً.
  function open(first = {}, nameArg, phoneArg) {
    const options = (first && typeof first === 'object') ? first : { jid: first, name: nameArg, phoneNumber: phoneArg };
    const jid = options.jid, name = options.name, phoneNumber = options.phoneNumber;
    if (!String(jid || '').endsWith('@g.us')) return;
    ensureStyle(); build(); closeMemberSheet();
    state.jid=normalizeJid(jid); state.name=name||''; state.phoneNumber=phoneNumber||''; state.messages=[]; state.lastCount=-1; state.filter=''; state.reconnectDelay=1200; state.loading=false; setReply(null);
    el('gcw-title').textContent=state.name||'المحادثة'; el('gcw-find').value=''; el('gcw-bg').classList.add('open'); setState('جارٍ الاتصال',''); setNote('🟡 جارٍ تحميل سجل الرسائل…');
    state.cursor=0; state.lastEventAt=Date.now(); state.catchUps=0;
    load(true); connectStream(); startWatchdog();
    // استئناف فوري عند عودة التبويب أو الشبكة: لا انتظار لدورة المراقب
    try { document.addEventListener?.('visibilitychange', () => { if (!document.hidden && state.jid) catchUp(); }); } catch {}
    try { window.addEventListener?.('online', () => { if (state.jid) catchUp(); }); } catch {}
  }
  function close() {
    el('gcw-bg')?.classList.remove('open'); closeMemberSheet(); closeStream(true); stopWatchdog(); state.lpBusy=false; try{if(state.rec?.state==='recording')state.rec.stop();}catch{} state.rec=null; state.jid=''; state.messages=[]; state.pending.clear();
  }

  window.ChatUI = { open, close, load, openMemberSheet };
})();
