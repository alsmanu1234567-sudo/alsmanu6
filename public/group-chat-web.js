/* group-chat-web.js — [HACKER-UI v8.60.0] نفس الواجهة تخدم المجموعة والمحادثة الفردية
   إعادة بناء كاملة: دردشة بطابع «هاكر» (أحمر دم + أخضر حمضي + خلفية هكر)،
   بطاقة عضو تملأ الشاشة، وعلامات صح حقيقية مبنية على إيصالات واتساب
   (messages.update + message-receipt.update) لا على قيمة ابتدائية. */
(function () {
  'use strict';
  if (window.ChatUI) return;

  const BG_IMAGE = '/hacker-bg.jpg';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tokenOf = () => {
    try { return new URLSearchParams(location.search).get('token') || localStorage.getItem('fw_token') || window.TOKEN || ''; }
    catch { return window.TOKEN || ''; }
  };
  const nowTime = () => { try { return new Date().toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

  async function api(path, body) {
    const headers = { 'x-webapp-token': tokenOf() };
    const init = body
      ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : { headers };
    const response = await fetch(path, init);
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.error) throw Error(json.error || ('HTTP ' + response.status));
    return json;
  }

  const state = {
    jid: '', name: '', phoneNumber: '', kind: 'group', messages: [], receipts: {}, filter: '', reply: null,
    sending: false, loading: false, es: null, streamTimer: null, streamGeneration: 0,
    reconnectDelay: 1200, cursor: 0, lastEventAt: 0, lpBusy: false, watchdog: null,
    lastCatch: 0, memberRequest: 0, pending: new Map(), rec: null,
    // [CHAT-INTERACT v8.59.0] تفاعلات + بروفايل المجموعة + الصور
    reactionTarget: null, quickNode: null, groupProfile: null, avatarKey: '', seen: new Set(),
    // [EMPTY-BUBBLE v8.94.1] إخفاء أحداث واتساب غير المرئية افتراضياً
    showSilent: false,
  };

  /* ────────────────────────── الثيم ────────────────────────── */
  const CSS = `
  :root{--ink:#05070a;--blood:#ff2038;--blood-2:#8d0d1f;--acid:#8bff3d;--bone:#f4ece8;--smoke:#a98f95}
  #hck-bg{position:fixed;inset:0;z-index:9990;display:flex;flex-direction:column;background:#04060a;color:var(--bone);direction:rtl;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Tahoma,Arial,sans-serif;overflow:hidden}
  #hck-bg::before{content:"";position:absolute;inset:0;background-image:url(${BG_IMAGE});background-size:cover;background-position:center;
    opacity:.42;filter:saturate(1.25) contrast(1.15);z-index:0}
  #hck-bg::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;
    background:linear-gradient(180deg,rgba(4,4,8,.86),rgba(10,3,8,.94) 55%,rgba(3,3,6,.97)),
      repeating-linear-gradient(180deg,rgba(255,32,56,.045) 0 1px,transparent 1px 3px)}
  .hck-layer{position:relative;z-index:2;display:flex;flex-direction:column;flex:1;min-height:0}

  /* الرأس */
  .hck-head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid #ff20382e;
    background:linear-gradient(180deg,rgba(24,4,10,.92),rgba(8,4,8,.86));backdrop-filter:blur(6px);flex:none}
  .hck-av{width:44px;height:44px;flex:none;border-radius:12px;display:grid;place-items:center;font-size:21px;
    background:radial-gradient(circle at 30% 20%,#ff2038,#3a0510 70%);border:1px solid #ff203866;
    box-shadow:0 0 18px #ff203855,inset 0 0 12px #00000088}
  .hck-title{flex:1;min-width:0}
  .hck-title b{display:block;font-size:15.5px;font-weight:900;letter-spacing:.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
    text-shadow:0 0 12px #ff203899,0 0 26px #ff203844}
  .hck-title small{display:block;margin-top:3px;font-family:ui-monospace,Consolas,monospace;font-size:10px;color:#ff8b99;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;direction:ltr;text-align:right}
  .hck-pill{display:inline-flex;align-items:center;gap:6px;padding:6px 9px;border-radius:8px;font-size:10px;font-weight:900;
    border:1px solid #ff20384d;background:#1a0308;color:#ff9aa6;white-space:nowrap}
  .hck-pill i{width:6px;height:6px;border-radius:50%;background:var(--blood);box-shadow:0 0 8px var(--blood);animation:hck-pulse 1.5s infinite}
  .hck-pill.live{color:#a9ff7a;border-color:#8bff3d4d;background:#0a1805}.hck-pill.live i{background:var(--acid);box-shadow:0 0 8px var(--acid)}
  .hck-pill.bad{color:#ffb3b3;border-color:#ff20388c;background:#25040a}
  @keyframes hck-pulse{0%,100%{opacity:1}50%{opacity:.25}}
  .hck-av img{width:100%;height:100%;object-fit:cover;border-radius:11px}
  .hck-title{cursor:pointer}
  .hck-ico{width:38px;height:38px;flex:none;display:grid;place-items:center;border-radius:10px;cursor:pointer;font-size:16px;
    border:1px solid #ff203833;background:#14040988;color:#ffd9de}
  .hck-ico:hover{background:#2a0710;border-color:#ff203880}

  /* أدوات */
  .hck-tools{display:flex;gap:8px;padding:9px 12px;flex:none;background:#0a0509cc;border-bottom:1px solid #ff20381f}
  .hck-find{flex:1;min-width:0;padding:9px 11px;border-radius:9px;font:inherit;font-size:12px;outline:none;
    border:1px solid #ff203830;background:#08050a;color:#f4ece8;font-family:ui-monospace,monospace}
  .hck-find:focus{border-color:#ff2038aa;box-shadow:0 0 0 3px #ff20381f}

  /* الجسم */
  .hck-body{flex:1;min-height:0;overflow-y:auto;padding:14px 12px 20px;display:flex;flex-direction:column;gap:10px;overscroll-behavior:contain}
  .hck-body::-webkit-scrollbar{width:7px}.hck-body::-webkit-scrollbar-thumb{background:#ff20386b;border-radius:9px}
  .hck-empty{text-align:center;color:#b58f96;padding:60px 16px;font-size:13px;line-height:2}
  .hck-empty b{display:block;font-size:17px;color:#ffd6dc;margin-bottom:6px;text-shadow:0 0 18px #ff203888}

  /* فقاعة الرسالة */
  .hck-msg{position:relative;max-width:min(86%,660px);align-self:flex-start;padding:10px 12px 8px;cursor:pointer;
    border:1px solid #ff203836;border-right:3px solid var(--blood);border-radius:4px 14px 14px 14px;
    background:linear-gradient(165deg,rgba(38,6,14,.9),rgba(9,5,9,.93));
    box-shadow:0 8px 22px #00000066,inset 0 1px 0 #ff20381f;user-select:none;touch-action:pan-y;transition:transform .12s,border-color .12s}
  .hck-msg:hover{border-color:#ff2038aa}
  .hck-msg.me{align-self:flex-end;border-right-color:#8bff3d55;border-right-width:1px;border-left:3px solid var(--acid);
    border-radius:14px 4px 14px 14px;background:linear-gradient(165deg,rgba(6,22,8,.92),rgba(6,5,8,.94))}
  .hck-msg.pressing{transform:scale(.975);border-color:var(--acid);box-shadow:0 0 0 2px #8bff3d55}
  .hck-msg.pending{opacity:.6}
  #hck-showhidden.on{border-color:#8bff3d;color:#8bff3d}
  .hck-msg.failed{border-color:#ff2038cc;background:#3a0510cc}
  .hck-who{display:inline-flex;align-items:center;gap:5px;margin-bottom:4px;font-family:ui-monospace,monospace;font-size:10.5px;
    font-weight:900;color:#ff8b99;letter-spacing:.3px}
  .hck-msg.me .hck-who{color:#a9ff7a}
  .hck-who:hover{color:#fff;text-shadow:0 0 10px var(--blood)}
  .hck-txt{font-size:14px;line-height:1.62;color:#f6efec;word-break:break-word;white-space:pre-wrap}
  .hck-rep{margin-bottom:6px;padding:5px 8px;border-right:2px solid var(--acid);border-radius:4px;background:#00000055;
    color:#b9c9bb;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .hck-kind{display:inline-flex;align-items:center;gap:5px;margin-bottom:5px;padding:3px 7px;border-radius:4px;
    border:1px solid #ff203855;background:#2a030c;color:#ffb3bd;font-family:ui-monospace,monospace;font-size:10px;font-weight:900}
  .hck-meta{display:flex;align-items:center;gap:7px;margin-top:6px;font-family:ui-monospace,monospace;font-size:9.5px;
    color:#9d7f86;direction:ltr}
  .hck-meta .hck-ticks{margin-left:auto;display:inline-flex;align-items:center;gap:3px;font-size:11px;letter-spacing:-1.5px;color:#9d7f86}
  .hck-ticks.delivered{color:#efe4e2}
  .hck-ticks.read{color:#5ec8ff;text-shadow:0 0 8px #5ec8ff77}
  .hck-ticks.played{color:#8bff3d;text-shadow:0 0 8px #8bff3d66}
  .hck-count{font-family:ui-monospace,monospace;font-size:9px;letter-spacing:0;color:#8f7a80;margin-left:4px}

  /* وسائط */
  .hck-media{display:block;max-width:min(330px,72vw);max-height:330px;margin-top:7px;border-radius:10px;
    border:1px solid #ff203833;object-fit:cover;background:#000;cursor:zoom-in}
  .hck-media.audio{width:min(290px,68vw);height:38px;cursor:default}
  .hck-file{display:flex;align-items:center;gap:9px;min-width:min(250px,62vw);margin-top:7px;padding:10px;border-radius:10px;
    background:#00000066;border:1px solid #ff203830}
  .hck-file .fi{flex:1;min-width:0}.hck-file b{display:block;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .hck-file span{display:block;margin-top:2px;color:#a1838a;font-size:10px;direction:ltr}
  .hck-dl{border:1px solid #8bff3d55;background:#0d2007;color:#a9ff7a;border-radius:6px;padding:6px 8px;font:inherit;
    font-size:10px;font-weight:900;cursor:pointer;white-space:nowrap}
  .hck-dl:disabled{opacity:.5;cursor:wait}

  /* الإدخال */
  .hck-foot{flex:none;padding:9px 11px 12px;border-top:1px solid #ff20382e;background:linear-gradient(180deg,rgba(12,4,9,.95),rgba(4,4,7,.98));
    backdrop-filter:blur(6px)}
  .hck-reply{display:none;align-items:center;gap:8px;margin-bottom:8px;padding:7px 9px;border-radius:8px;
    border-right:2px solid var(--acid);background:#0b1a08;color:#c9d8c9;font-size:11px}
  .hck-reply.on{display:flex}.hck-reply span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .hck-reply button{width:26px;height:26px;border:0;border-radius:6px;background:#ffffff12;color:#eee;cursor:pointer}
  .hck-row{display:flex;align-items:flex-end;gap:7px}
  .hck-in{flex:1;min-width:0;min-height:44px;max-height:120px;resize:none;padding:11px 12px;border-radius:10px;font:inherit;
    font-size:14px;line-height:1.45;outline:none;border:1px solid #ff20383d;background:#070509;color:#f6efec}
  .hck-in:focus{border-color:#ff2038b3;box-shadow:0 0 0 3px #ff20381f}
  .hck-send{height:44px;padding:0 18px;border:0;border-radius:10px;cursor:pointer;font:inherit;font-size:13px;font-weight:900;
    color:#0a0507;background:linear-gradient(135deg,#ff2038,#ff5a3c);box-shadow:0 8px 22px #ff203855}
  .hck-send:disabled{opacity:.5;cursor:wait}
  #hck-sub.typing{color:#8bff3d;font-weight:800;animation:hck-typing 1.4s ease-in-out infinite}
  @keyframes hck-typing{0%,100%{opacity:.65}50%{opacity:1}}
  .hck-note{margin-top:7px;text-align:center;font-family:ui-monospace,monospace;font-size:10px;color:#8b7077;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .hck-note.ok{color:#a9ff7a}.hck-note.err{color:#ff9aa6}.hck-note.warn{color:#ffd166}

  /* توست */
  .hck-toast{position:fixed;right:50%;bottom:22px;z-index:10020;max-width:calc(100% - 28px);transform:translate(50%,18px);opacity:0;
    pointer-events:none;padding:10px 15px;border-radius:9px;border:1px solid #ff203866;background:#120309f2;color:#ffe3e7;
    font-size:12px;font-weight:800;box-shadow:0 16px 36px #000000cc;transition:opacity .2s,transform .2s}
  .hck-toast.on{opacity:1;transform:translate(50%,0)}

  /* معاينة الصورة */
  .hck-lb{position:fixed;inset:0;z-index:10015;display:flex;align-items:center;justify-content:center;padding:14px;
    background:#000000f2}.hck-lb>*{max-width:100%;max-height:92vh;border-radius:12px}

  /* ══════ بطاقة العضو: تملأ الشاشة — طابع هاكر ══════ */
  /* [CHAT-OPTIONS v8.62.0] كانت القاعدة #hck-member,#hck-group تُكتب في CSS
     بينما العقدة تُنشأ بعد الحقن ⇒ القاعدة لا تصل للـDOM إطلاقاً، والضغط على
     ⋯ أو ⚙ لا يظهر شيئاً. الآن الحاوية تحمل class ثابت .hm-overlay دائماً. */
  .hm-overlay{position:fixed;inset:0;z-index:10050;display:none;direction:rtl;color:var(--bone);overflow:hidden;
    background:#04060a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Tahoma,Arial,sans-serif}
  .hm-overlay.open{display:block !important;animation:hck-fade .2s ease-out}
  #hck-member,#hck-group,#hck-chatopts{position:fixed;inset:0;z-index:10050;display:none;direction:rtl;color:var(--bone);overflow:hidden;
    background:#04060a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Tahoma,Arial,sans-serif}
  #hck-member.open,#hck-group.open,#hck-chatopts.open{display:block !important;animation:hck-fade .2s ease-out}
  @keyframes hck-fade{from{opacity:0}to{opacity:1}}
  .hm-overlay::before,#hck-member::before,#hck-group::before,#hck-chatopts::before{content:"";position:absolute;inset:0;background-image:url(${BG_IMAGE});background-size:cover;
    background-position:center;opacity:.5;filter:saturate(1.4) contrast(1.2)}
  .hm-overlay::after,#hck-member::after,#hck-group::after,#hck-chatopts::after{content:"";position:absolute;inset:0;
    background:radial-gradient(120% 80% at 50% 0%,rgba(255,32,56,.22),transparent 60%),linear-gradient(180deg,rgba(4,4,8,.9),rgba(6,2,6,.97)),
      repeating-linear-gradient(180deg,rgba(255,32,56,.05) 0 1px,transparent 1px 3px)}
  body.hck-sheet-open{overflow:hidden}
  .hm-shell{position:relative;z-index:2;height:100%;display:grid;grid-template-rows:auto 1fr auto;min-height:0}
  .hm-top{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid #ff20383d;
    background:linear-gradient(180deg,rgba(30,3,10,.9),transparent)}
  .hm-top .hm-tag{flex:1;font-family:ui-monospace,monospace;font-size:10.5px;color:#ff8b99;letter-spacing:.6px}
  .hm-x{width:38px;height:38px;border-radius:10px;border:1px solid #ff203855;background:#1a0308;color:#ffd9de;
    font-size:17px;cursor:pointer}
  .hm-x:hover{background:#2c0510;transform:rotate(90deg);transition:transform .2s}
  .hm-scroll{overflow-y:auto;padding:16px 14px 20px;display:flex;flex-direction:column;gap:13px;min-height:0}
  .hm-hero{display:flex;flex-direction:column;align-items:center;text-align:center;gap:9px;padding:6px 0 2px}
  .hm-ring{position:relative;width:132px;height:132px;display:grid;place-items:center;border-radius:50%;
    background:conic-gradient(from 140deg,var(--blood),#5a0714,var(--blood),#2a0309,var(--blood));
    padding:4px;box-shadow:0 0 34px #ff203866,inset 0 0 22px #000000aa;animation:hck-spin 9s linear infinite}
  @keyframes hck-spin{to{transform:rotate(360deg)}}
  .hm-ring>.hm-face{width:100%;height:100%;border-radius:50%;overflow:hidden;display:grid;place-items:center;
    background:#08050a;font-size:46px;color:#ff6b7d;animation:hck-spin 9s linear infinite reverse}
  .hm-face img{width:100%;height:100%;object-fit:cover}
  .hm-name{font-size:20px;font-weight:900;letter-spacing:.3px;text-shadow:0 0 16px #ff2038aa,2px 0 #8bff3d55,-2px 0 #ff203855}
  .hm-num{font-family:ui-monospace,monospace;font-size:12px;color:#ffb3bd;direction:ltr}
  .hm-badges{display:flex;flex-wrap:wrap;gap:6px;justify-content:center}
  .hm-badge{padding:4px 9px;border-radius:5px;font-family:ui-monospace,monospace;font-size:10px;font-weight:900;
    border:1px solid #ff20384d;background:#1a0308;color:#ffb3bd}
  .hm-badge.ok{color:#a9ff7a;border-color:#8bff3d55;background:#0a1805}
  .hm-badge.gold{color:#ffd166;border-color:#ffd16655;background:#1f1603}
  .hm-badge.bad{color:#ff8b99;border-color:#ff2038aa;background:#2a040b}
  .hm-sec{border:1px solid #ff20382e;border-radius:10px;background:rgba(6,4,8,.72);padding:12px}
  .hm-sec h4{margin:0 0 8px;display:flex;justify-content:space-between;gap:8px;font-family:ui-monospace,monospace;
    font-size:10px;letter-spacing:.7px;color:#ff8b99;font-weight:900}
  .hm-sec h4 span:last-child{color:#8b7077;font-weight:400}
  .hm-about{font-size:12.5px;line-height:1.75;color:#eadfdc;white-space:pre-wrap}
  .hm-kv{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-top:1px dashed #ff203822;font-size:12px}
  .hm-kv:first-of-type{border-top:0}.hm-kv b{color:#f4ece8;font-weight:800}.hm-kv span{color:#a1838a;font-family:ui-monospace,monospace;direction:ltr}
  .hm-vio{display:flex;gap:8px;padding:7px 0;border-top:1px dashed #ff203822;font-size:11.5px}
  .hm-vio:first-of-type{border-top:0}.hm-vio b{color:#ff8b99;white-space:nowrap}.hm-vio span{margin-right:auto;color:#8b7077;font-size:10px}
  .hm-empty{color:#8b7077;font-size:12px}
  .hm-acts{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:12px 14px 16px;border-top:1px solid #ff20383d;
    background:linear-gradient(0deg,rgba(24,3,9,.95),rgba(6,3,7,.9))}
  .hm-btn{min-height:44px;border-radius:9px;border:1px solid #ff203840;background:#14040999;color:#f4ece8;
    font:inherit;font-size:11.5px;font-weight:800;cursor:pointer;transition:background .15s,border-color .15s}
  .hm-btn:hover{background:#26060f;border-color:#ff2038aa}
  .hm-btn:disabled{opacity:.45;cursor:wait}
  .hm-btn.acid{color:#a9ff7a;border-color:#8bff3d55;background:#0a1805}
  .hm-btn.kick{grid-column:1/-1;color:#ffd0d6;border-color:#ff2038cc;background:linear-gradient(135deg,#3a0510,#1a0207)}
  .hm-load{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;min-height:52vh;
    font-family:ui-monospace,monospace;font-size:12px;color:#ff8b99}
  .hm-scan{width:78%;height:2px;background:linear-gradient(90deg,transparent,var(--blood),transparent);animation:hck-scan 1.2s infinite}
  @keyframes hck-scan{0%{transform:translateX(-40%)}100%{transform:translateX(40%)}}
  .hm-msg{display:none;margin:0 14px 10px;padding:9px 11px;border-radius:8px;font-size:11.5px;line-height:1.6}
  .hm-msg.on{display:block}
  .hm-msg.ok{color:#a9ff7a;background:#0a1805;border:1px solid #8bff3d44}
  .hm-msg.err{color:#ffb3bd;background:#2a040b;border:1px solid #ff203866}
  /* ══════ [CHAT-INTERACT v8.59.0] تفاعل · حذف-لدي · دائرة صاحب الرسالة ══════ */
  .hck-av{cursor:pointer;overflow:hidden;position:relative}
  .hck-av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:11px}
  .hck-av:active{transform:scale(.96)}
  .hck-headline{display:flex;align-items:center;gap:8px;margin-bottom:5px}
  .hck-pf{width:30px;height:30px;flex:none;border-radius:50%;overflow:hidden;display:grid;place-items:center;position:relative;
    background:radial-gradient(circle at 30% 20%,#3a0510,#0b0709);border:1px solid #ff203866;cursor:pointer;
    font-size:13px;color:#ffb3bd;transition:transform .14s,border-color .14s}
  .hck-pf:hover{transform:scale(1.08);border-color:#8bff3d}
  .hck-pf img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
  .hck-msg.revoked{border-style:dashed;background:linear-gradient(165deg,rgba(22,9,13,.92),rgba(8,6,9,.94))}
  .hck-rev{display:inline-flex;align-items:center;gap:6px;margin-top:6px;padding:3px 8px;border-radius:6px;
    border:1px dashed #ff203866;background:#2a040b88;font-size:11px;color:#ffc2ca}
  .hck-rev b{color:#ff8b99;font-weight:900}
  .hck-orig{margin-top:6px;padding:6px 8px;border-radius:6px;border-right:2px solid #ffd166;
    background:#00000055;color:#b9a98f;font-size:11.5px;line-height:1.6;text-decoration:line-through;white-space:pre-wrap}
  .hck-orig span{display:block;margin-bottom:3px;font-family:ui-monospace,monospace;font-size:9px;
    letter-spacing:.5px;color:#ffd166;text-decoration:none}
  .hck-edited{font-family:ui-monospace,monospace;font-size:9px;color:#ffd166;opacity:.9}
  .hm-input{width:100%;margin:6px 0 10px;padding:10px 12px;border-radius:8px;background:#0b0409;
    border:1px solid #ff203855;color:#f5e9ec;font-family:inherit;font-size:13px;direction:rtl}
  .hm-input:focus{outline:none;border-color:#8bff3d;box-shadow:0 0 0 2px #8bff3d22}
  .hm-lbl{display:block;margin-top:8px;font-size:11.5px;color:#ffb3bd;font-family:ui-monospace,monospace}
  .hm-hint{margin-top:6px;font-size:11px;color:#9aa0a6;line-height:1.7}
  select.hm-input[multiple]{height:auto}
  .hck-tr{margin-top:5px;padding:6px 8px;border-radius:6px;border-right:2px solid #8bff3d;
    background:#0a180566;color:#d9ffc4;font-size:12.5px;line-height:1.7;white-space:pre-wrap}
  .hck-tr span,.hck-origtrans span{display:block;margin-bottom:3px;font-family:ui-monospace,monospace;
    font-size:9px;letter-spacing:.5px;color:#8bff3d;opacity:.85}
  .hck-origtrans{margin-top:4px;font-size:10.5px;color:#9aa0a6;opacity:.75;white-space:pre-wrap;line-height:1.6}
  .hck-origtrans[hidden]{display:none}
  .hck-origbtn{margin-top:5px;padding:2px 8px;border-radius:999px;cursor:pointer;font-size:10px;
    border:1px solid #8bff3d44;background:#0a180533;color:#8bff3d;font-family:ui-monospace,monospace}
  .hck-reactrow{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}
  .hck-react{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;cursor:pointer;
    border:1px solid #ff203855;background:#1b0410;color:#ffe3e7;font-size:13px;line-height:1.2}
  .hck-react:hover{border-color:#8bff3d;box-shadow:0 0 0 2px #8bff3d22}
  .hck-react.mine{border-color:#8bff3d88;background:#0a1805}
  .hck-react .n{font-family:ui-monospace,monospace;font-size:10px;color:#ffb3bd}
  .hck-react.mine .n{color:#a9ff7a}
  .hck-rbtn{width:24px;height:24px;display:grid;place-items:center;border-radius:50%;cursor:pointer;font-size:12px;
    border:1px solid #ff203836;background:#16040999;color:#ffd9de;opacity:.7;transition:opacity .12s,transform .12s}
  .hck-rbtn:hover{opacity:1;transform:scale(1.12);border-color:#8bff3d}
  .hck-quick{position:fixed;z-index:10025;display:flex;gap:3px;padding:6px;border-radius:999px;direction:ltr;
    border:1px solid #ff2038aa;background:#120309f5;box-shadow:0 16px 40px #000000dd;animation:hck-pop .14s ease-out}
  @keyframes hck-pop{from{opacity:0;transform:scale(.85)}to{opacity:1;transform:scale(1)}}
  .hck-quick button{width:33px;height:33px;border:0;border-radius:50%;cursor:pointer;font-size:18px;background:#1e0510;color:#fff}
  .hck-quick button:hover{background:#3a0714;transform:scale(1.12)}
  #hck-emojis{position:fixed;inset:0;z-index:10035;display:none;align-items:center;justify-content:center;padding:14px;
    background:#000000cc;backdrop-filter:blur(6px);direction:rtl}
  #hck-emojis.open{display:flex}
  .he-card{width:min(420px,100%);max-height:88vh;overflow:auto;border-radius:18px;padding:15px;
    border:1px solid #ff203855;background:linear-gradient(165deg,#1b0410,#0a060c);box-shadow:0 26px 70px #000000cc}
  .he-card h3{margin:0 0 3px;font-size:15px;color:#ffe3e7}
  .he-card .he-sub{margin:0 0 10px;font-family:ui-monospace,monospace;font-size:10.5px;color:#ff8b99;direction:ltr;text-align:right}
  .he-prev{margin:0 0 11px;padding:8px 10px;border-radius:8px;border-right:2px solid #8bff3d;
    background:#00000066;color:#b9c9bb;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .he-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(46px,1fr));gap:7px}
  .he-grid button{aspect-ratio:1;display:grid;place-items:center;font-size:22px;border-radius:11px;cursor:pointer;
    border:1px solid #ff203836;background:#16040999;transition:transform .12s,border-color .12s}
  .he-grid button:hover{transform:scale(1.1);border-color:#8bff3d;background:#0d2007}
  .he-grid button.first{border-color:#ff203899;background:linear-gradient(160deg,#3a0510,#1a0207);box-shadow:0 0 16px #ff203855}
  .he-acts{display:grid;grid-template-columns:1fr;gap:8px;margin-top:12px}
  .hm-toggle{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;
    border-top:1px dashed #ff203822;font-size:12.5px}
  .hm-toggle:first-of-type{border-top:0}
  .hm-toggle small{display:block;margin-top:2px;font-size:10px;color:#8b7077}
  .hm-sw{width:46px;height:26px;flex:none;border-radius:999px;border:1px solid #ff203855;background:#1a0308;
    position:relative;cursor:pointer;transition:background .16s,border-color .16s}
  .hm-sw::after{content:"";position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:50%;
    background:#ff8b99;transition:transform .16s,background .16s}
  .hm-sw.on{border-color:#8bff3d88;background:#0a1805}
  .hm-sw.on::after{transform:translateX(20px);background:#8bff3d}
  @media(min-width:760px){.hm-shell{max-width:720px;margin:0 auto;border-inline:1px solid #ff20382e}}
  @media(max-width:560px){.hck-msg{max-width:92%;font-size:13.5px}.hck-av{width:40px;height:40px}.hm-acts{grid-template-columns:1fr}.hm-btn.kick{grid-column:auto}}
  `;

  function ensureStyle() {
    if (document.getElementById('hck-style')) return;
    const style = document.createElement('style');
    style.id = 'hck-style';
    style.textContent = CSS;
    (document.head || document.body)?.appendChild(style);
  }

  const el = (id) => { try { return document.getElementById(id); } catch { return null; } };
  const q = (sel) => { try { return document.querySelector(sel); } catch { return null; } };

  function toast(message) {
    try {
      if (typeof window.toast === 'function') { window.toast(message); return; }
      let node = el('hck-toast');
      if (!node) {
        node = document.createElement('div');
        node.id = 'hck-toast'; node.className = 'hck-toast';
        document.body.appendChild(node);
      }
      node.textContent = message;
      node.className = 'hck-toast on';
      clearTimeout(node._t);
      node._t = setTimeout(() => { node.className = 'hck-toast'; }, 2800);
    } catch { }
  }
  // [TYPING v8.63.0] مؤشر الكتابة الصادر: مرة كل ~2.5 ثانية أثناء الكتابة،
  // و«paused» بعد توقّف 4 ثوانٍ أو عند الإرسال/الخروج.
  let typingTimer = null;
  let typingLast = 0;
  let typingOn = false;
  function notifyTyping(active) {
    if (!state.jid) return;
    if (!active) {
      if (!typingOn) { if (typingTimer) { clearTimeout(typingTimer); typingTimer = null; } return; }
      typingOn = false;
      typingLast = 0;
      if (typingTimer) { clearTimeout(typingTimer); typingTimer = null; }
      api('/api/wa/chat/typing', { jid: state.jid, state: 'paused', phoneNumber: state.phoneNumber }).catch(() => { });
      return;
    }
    const now = Date.now();
    if (now - typingLast > 2500) {
      typingLast = now;
      typingOn = true;
      api('/api/wa/chat/typing', { jid: state.jid, state: 'composing', phoneNumber: state.phoneNumber }).catch(() => { });
    }
    if (typingTimer) clearTimeout(typingTimer);
    typingTimer = setTimeout(() => { typingTimer = null; notifyTyping(false); }, 4000);
  }

  // [TYPING v8.63.0] مؤشر الكتابة الوارد: «فلان يكتب…» في الترويسة
  let typingList = [];
  let typingClearTimer = null;
  function setIncomingTyping(list) {
    typingList = Array.isArray(list) ? list.filter((row) => row && (row.name || row.id)) : [];
    paintTyping();
    if (typingClearTimer) clearTimeout(typingClearTimer);
    if (typingList.length) typingClearTimer = setTimeout(() => { typingList = []; paintTyping(); }, 7000);
  }
  function paintTyping() {
    const sub = el('hck-sub');
    if (!sub) return;
    const isDirect = state.kind === 'direct';
    const number = String(state.jid || '').split('@')[0] || '';
    const base = (isDirect ? '// DM · +' + number : '// ' + state.jid) + (state.phoneNumber && !isDirect ? ' · +' + state.phoneNumber : '');
    if (!typingList.length) { sub.textContent = base; sub.classList.remove('typing'); return; }
    const names = typingList.slice(0, 3).map((row) => row.name || ('+' + String(row.id).split('@')[0]));
    const label = names.length === 1 ? names[0] + ' يكتب الآن…' : names.join('، ') + ' يكتبون الآن…';
    sub.textContent = '✎ ' + label;
    sub.classList.add('typing');
  }

  function setNote(text, kind) {
    const node = el('hck-note');
    if (node) { node.textContent = text; node.className = 'hck-note' + (kind ? ' ' + kind : ''); }
  }
  function setState(text, kind) {
    const node = el('hck-state');
    if (node) node.className = 'hck-pill' + (kind ? ' ' + kind : '');
    const label = q('#hck-state span');
    if (label) label.textContent = text;
    else if (node) node.innerHTML = '<i></i><span>' + esc(text) + '</span>';
  }

  /* ─────────────────────── علامات الصح الحقيقية ─────────────────────── */
  const TICK_LABEL = { 0: '⏳', 1: '✓', 2: '✓✓', 3: '✓✓', 4: '✓✓' };
  function receiptOf(message) {
    return state.receipts[String(message?.id)] || message?.receipt || null;
  }
  function ticksFor(message) {
    if (!message?.fromMe) return '';
    const receipt = receiptOf(message);
    const ack = Math.max(Number(message.ack) || 0, Number(receipt?.ack) || 0);
    const cls = ack >= 4 ? 'played' : ack >= 3 ? 'read' : ack >= 2 ? 'delivered' : '';
    const title = ack >= 4 ? 'شُغّلت' : ack >= 3 ? 'قُرئت' : ack >= 2 ? 'وصلت' : ack >= 1 ? 'أُرسلت' : 'قيد الإرسال';
    // الأعداد تأتي من إيصالات الأعضاء الحقيقية فقط (لا تخمين)
    const counts = receipt && (receipt.read || receipt.delivered)
      ? `<span class="hck-count">${receipt.read ? 'قرأ ' + receipt.read : ''}${receipt.read && receipt.delivered ? ' · ' : ''}${receipt.delivered ? 'وصل ' + receipt.delivered : ''}</span>`
      : '';
    return `<span class="hck-ticks ${cls}" title="${title}">${TICK_LABEL[Math.min(4, ack)] || '✓'}</span>${counts}`;
  }

  /* ───────────────────────────── الوسائط ───────────────────────────── */
  const isAudio = (m) => m.type === 'audio' || m.type === 'ptt' || String(m.mimetype || '').startsWith('audio/');
  const isImage = (m) => m.type === 'image' || m.type === 'sticker' || String(m.mimetype || '').startsWith('image/');
  const isVideo = (m) => m.type === 'video' || String(m.mimetype || '').startsWith('video/');
  const KIND = { image: 'صورة', video: 'فيديو', audio: 'صوت', ptt: 'رسالة صوتية', sticker: 'ملصق', document: 'ملف', viewOnce: 'عرض مرة', 'view-once': 'عرض مرة', location: 'موقع', contact: 'جهة اتصال', text: 'نص' };
  const labelOf = (m) => KIND[m.type] || (m.type ? m.type : 'وسائط');
  function mediaUrl(message) {
    const query = new URLSearchParams({ jid: message.jid || state.jid, id: message.id });
    if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
    if (tokenOf()) query.set('token', tokenOf());
    return '/api/wa/chat/media?' + query.toString();
  }
  function mediaBlock(m) {
    if (!m.hasMedia && !m.thumb && m.type !== 'document') return '';
    const src = mediaUrl(m);
    if (isAudio(m)) return `<audio controls preload="none" class="hck-media audio" src="${esc(src)}"></audio>`;
    if (isImage(m)) return `<img class="hck-media" data-media="1" data-kind="img" loading="lazy" src="${esc(src)}" alt="صورة" onerror="this.style.opacity=.35">`;
    if (isVideo(m)) return `<video controls preload="metadata" class="hck-media" data-media="1" data-kind="video" src="${esc(src)}"></video>`;
    return `<div class="hck-file"><span>📄</span><div class="fi"><b>${esc(m.fileName || 'ملف مرفق')}</b><span>${esc(m.mimetype || 'ملف')}</span></div><button class="hck-dl" data-dl="${esc(m.id)}">تيليجرام</button></div>`;
  }

  // [CHAT-INTERACT v8.59.0] تجميع التفاعلات: كل شخص تفاعل واحد، ونعرض الرمز + العدد
  function reactionsBlock(m) {
    const list = Array.isArray(m.reactions) ? m.reactions : [];
    if (!list.length) return '';
    const groups = new Map();
    for (const item of list) {
      const emoji = String(item?.emoji || '').trim();
      if (!emoji) continue;
      const row = groups.get(emoji) || { emoji, count: 0, mine: false, names: [] };
      row.count += 1;
      if (item.fromMe) row.mine = true;
      if (item.name) row.names.push(item.name);
      groups.set(emoji, row);
    }
    if (!groups.size) return '';
    const chips = [...groups.values()].map((row) => `<span class="hck-react${row.mine ? ' mine' : ''}" data-react="${esc(row.emoji)}" title="${esc(row.names.join(' · ') || 'تفاعل')}">${esc(row.emoji)}<span class="n">${row.count}</span></span>`).join('');
    return `<div class="hck-reactrow">${chips}</div>`;
  }

  // دائرة بروفايل صاحب الرسالة (بدل الاسم الميت)
  function profileCircle(m) {
    const who = m.participant || m.senderKey || (m.fromMe ? state.jid : '');
    if (!who && !m.name) return '';
    const label = m.fromMe ? 'أنت' : (m.name || '');
    return `<div class="hck-pf" data-pf="${esc(m.id)}" data-member="${esc(m.id)}" title="${esc(label || 'البروفايل')}">${esc((label || '☠').trim().slice(0, 1) || '☠')}</div>`;
  }

  function bubble(m) {
    const mine = m.fromMe ? ' me' : '';
    const revoked = Boolean(m.revoked);
    const edited = Boolean(m.edited);
    const kind = (m.type && m.type !== 'text') ? `<div class="hck-kind">◈ ${esc(labelOf(m))}${m.seconds ? ' · ' + esc(m.seconds) + 'ث' : ''}</div>` : '';
    const reply = m.replyTo ? `<div class="hck-rep">↩ ${esc(m.replyPreview || m.replyTo)}</div>` : '';
    // [EDIT v8.59.1] النص الجديد فوق، والنص القديم تحته في نفس الرسالة
    const original = edited && m.originalText && m.originalText !== m.text
      ? `<div class="hck-orig" title="النص قبل التعديل"><span>قبل التعديل</span>${esc(m.originalText)}</div>`
      : '';
    const editedTag = edited ? `<span class="hck-edited" title="${esc(new Date(Number(m.editedAt) || Date.now()).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' }))}">✎ عُدّلت</span>` : '';
    // [TRANSLATE v8.64.0] كانت الفقاعة تُفرَّغ تماماً عند تفعيل الترجمة:
    // m.translated موجود لكن النص فارغ (رسالة قديمة/ترجمة لم تُحفظ) ⇒
    // «الرسالة بتروح وفي الشات بتختفي النص». الآن:
    //   • الترجمة تُعرض إن وُجد نصها، وإلا يُعرض النص الأصلي كما هو.
    //   • لا تُفرَّغ الفقاعة أبداً طالما هناك أي نص.
    const translatedText = String(m.translated?.text || '').trim();
    const hasTranslation = Boolean(m.translated && (translatedText || String(m.text || '').trim()));
    const translatedOf = hasTranslation
      ? `<div class="hck-tr" title="مترجمة تلقائياً"><span>🌐 ${esc(langLabel(m.translated.lang || 'auto'))}</span>${esc(translatedText || m.text || '')}</div>`
      : '';
    // الفقاعة: الترجمة إن وُجدت، وإلا النص الأصلي — ولا حالة فراغ
    const text = hasTranslation
      ? ''
      : (m.text ? `<div class="hck-txt">${esc(m.text)}</div>${original}` : original);
    const translated = translatedOf;
    // احتياط أخير: رسالة نصية بلا أي نص معروض ⇒ نعرض النص الخام بدل فقاعة فارغة
    const fallbackText = (!hasTranslation && !m.text && !original && m.replyPreview)
      ? `<div class="hck-txt">${esc(m.replyPreview)}</div>`
      : '';
    // الرسالة المحذوفة تبقى كما هي + سطر «حُذفت» فقط
    const deletedLine = revoked
      ? `<div class="hck-rev">🚫 <b>حُذفت هذه الرسالة</b></div>`
      : '';
    const who = (!m.fromMe && m.name)
      ? `<div class="hck-who" data-pf="${esc(m.id)}" data-member="${esc(m.id)}" title="اضغط لفتح بروفايل العضو">◤ ${esc(m.name)}</div>`
      : '';
    const dl = (!revoked && !m.fromMe && (m.hasMedia || m.type === 'document')) ? `<button class="hck-dl" data-dl="${esc(m.id)}">⇩ تيليجرام</button>` : '';
    const reactBtn = revoked ? '' : `<button class="hck-rbtn" data-reactbtn="${esc(m.id)}" title="تفاعل بإيموجي">😊</button>`;
    // [EDIT v8.59.1] تعديل رسالتي أنا فقط (واتساب لا يقبل تعديل رسائل الآخرين)
    const editBtn = (m.fromMe && !revoked)
      ? `<button class="hck-rbtn" data-editbtn="${esc(m.id)}" title="تعديل الرسالة">✎</button>`
      : '';
    return `<article class="hck-msg${mine}${m.pending ? ' pending' : ''}${revoked ? ' revoked' : ''}" data-id="${esc(m.id)}" data-preview="${esc((m.text || labelOf(m) || '').slice(0, 110))}">
      <div class="hck-headline">${profileCircle(m)}<div style="flex:1;min-width:0">${who}${reply}${kind}</div></div>
      ${text}${translated}${fallbackText}${deletedLine}${mediaBlock(m)}${revoked ? '' : reactionsBlock(m)}
      <div class="hck-meta"><span>${esc(m.time || nowTime())}</span>${editedTag}${dl}${editBtn}${reactBtn}${ticksFor(m)}</div>
    </article>`;
  }

  /* ───────────────────────────── العرض ───────────────────────────── */
  // [EMPTY-BUBBLE v8.94.1] سجل الشات كان يعرض كل حدث واتساب كفقاعة، فتظهر
  // فقاعات فارغة (ACK، رسائل مقموعة، أحداث بروتوكول). الآن تُخفى الأحداث غير
  // المرئية، ويبقى زر «عرض الأحداث المخفية» لمن يريد رؤية كل شيء.
  const isSilentEvent = (m) => Boolean(m && m.silent) && !m.revoked && !m.hasMedia && !m.thumb;
  function visible() {
    const needle = String(state.filter || '').toLowerCase();
    const base = state.showSilent === true ? state.messages : state.messages.filter((m) => !isSilentEvent(m));
    if (!needle) return base;
    return base.filter((m) => [m.text, m.name, m.type, m.fileName].filter(Boolean).join(' ').toLowerCase().includes(needle));
  }
  /** عدد الأحداث المخفية — لعرضه في زر الشريط */
  function hiddenCount() {
    return state.messages.filter((m) => isSilentEvent(m)).length;
  }
  function render(messages, preserveScroll) {
    const body = el('hck-body');
    if (!body) return;
    const beforeBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 140;
    if (Array.isArray(messages)) state.messages = messages;
    const list = visible();
    if (!list.length) {
      body.innerHTML = state.messages.length
        ? '<div class="hck-empty"><b>∅ لا نتائج</b>جرّب كلمة بحث أخرى.</div>'
        : '<div class="hck-empty"><b>// لا رسائل بعد</b>ستظهر رسائل الأعضاء هنا فور وصولها.<br>أرسل أول رسالة لبدء الاقتحام.</div>';
      return;
    }
    const counter = el('hck-hidden-count');
    if (counter) counter.textContent = String(hiddenCount());
    body.innerHTML = list.map(bubble).join('');
    body.querySelectorAll('.hck-msg').forEach((node) => {
      const message = state.messages.find((m) => String(m.id) === String(node.dataset.id));
      if (message) wireMessage(node, message);
    });
    const bottom = !preserveScroll || beforeBottom;
    if (bottom) {
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
      raf(() => { try { body.scrollTop = body.scrollHeight; } catch { } });
    }
  }

  /* ═════════ [CHAT-INTERACT v8.59.0] نافذة الإيموجيات: القلب أولاً ═════════ */
  const REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🙏', '🔥', '💯', '👏', '🤝', '🤔', '😍', '😡', '🥰', '🎉', '💔', '👌', '🤯', '😴', '✅', '❌', '☠️', '💀', '🖤'];

  function openReactionSheet(message) {
    if (!message) return;
    state.reactionTarget = message;
    let bg = el('hck-emojis');
    if (!bg) {
      bg = document.createElement('div');
      bg.id = 'hck-emojis';
      document.body.appendChild(bg);
      bg.addEventListener('click', (event) => { if (event.target === bg) closeReactionSheet(); });
    }
    const mine = (Array.isArray(message.reactions) ? message.reactions : []).find((r) => r.fromMe);
    const preview = String(message.text || labelOf(message) || 'رسالة').slice(0, 90);
    bg.innerHTML = `<div class="he-card">
      <h3>تفاعل بإيموجي</h3>
      <p class="he-sub">// PICK_REACTION · ${esc(message.name || (message.fromMe ? 'أنت' : ''))}</p>
      <div class="he-prev">${esc(preview)}</div>
      <div class="he-grid">${REACTIONS.map((emoji, index) => `<button data-emoji="${esc(emoji)}" class="${index === 0 ? 'first' : ''}" title="${index === 0 ? 'القلب — الأكثر استخداماً' : emoji}">${esc(emoji)}</button>`).join('')}</div>
      <div class="he-acts">
        ${mine ? `<button class="hck-dl" id="he-remove" style="min-height:42px">✕ إزالة تفاعلي (${esc(mine.emoji)})</button>` : ''}
      </div>
    </div>`;
    bg.className = 'open';
    bg.querySelectorAll('[data-emoji]').forEach((button) => {
      button.onclick = () => sendReaction(message, button.dataset.emoji);
    });
    el('he-remove')?.addEventListener('click', () => sendReaction(message, ''));
  }

  function closeReactionSheet() {
    const bg = el('hck-emojis');
    if (bg) bg.className = '';
    state.reactionTarget = null;
  }

  async function editMessage(message) {
    if (!message || !message.fromMe) { toast('يمكنك تعديل رسائلك فقط'); return; }
    const current = String(message.text || '');
    const next = window.prompt('النص الجديد للرسالة:', current);
    if (next == null) return;
    const body = String(next).trim();
    if (!body || body === current) return;
    try {
      const out = await api('/api/wa/chat/edit', { jid: state.jid, id: message.id, text: body, phoneNumber: state.phoneNumber });
      const updated = state.messages.find((m) => String(m.id) === String(message.id));
      if (updated) {
        if (!updated.edited) updated.originalText = current || updated.text || null;
        updated.text = body;
        updated.edited = true;
        updated.editedAt = Date.now();
      }
      render(state.messages, true);
      setNote(out.synced ? '🟢 عُدّلت الرسالة على واتساب' : '🟡 ' + (out.message || 'حُفظ التعديل هنا'), out.synced ? 'ok' : 'warn');
    } catch (error) { toast('تعذّر التعديل: ' + error.message); }
  }

  async function sendReaction(message, emoji) {
    if (!message) return;
    const target = message;
    closeReactionSheet();
    // تفاؤلي: نحدّث الرسالة فوراً حتى لا يبدو الزر ميتاً
    const list = Array.isArray(target.reactions) ? target.reactions.filter((r) => !r.fromMe) : [];
    if (emoji) list.push({ emoji, fromMe: true, at: Date.now() });
    target.reactions = list;
    render(state.messages, true);
    try {
      const out = await api('/api/wa/chat/react', { jid: state.jid, id: target.id, emoji, phoneNumber: state.phoneNumber });
      if (Array.isArray(out.reactions)) { target.reactions = out.reactions; render(state.messages, true); }
      setNote(emoji ? '🟢 أُرسل التفاعل ' + emoji : '🟡 أُزيل تفاعلك', 'ok');
    } catch (error) {
      target.reactions = (Array.isArray(target.reactions) ? target.reactions : []).filter((r) => !r.fromMe);
      render(state.messages, true);
      toast('تعذّر التفاعل: ' + error.message);
      setNote('❌ ' + error.message, 'err');
    }
  }

  function wireMessage(node, message) {
    longPress(node, message);
    node.onclick = (event) => {
      if (node.dataset.skip) return;
      if (event.target.closest?.('[data-media]') || event.target.closest?.('[data-dl]') || event.target.closest?.('[data-reactbtn]') || event.target.closest?.('[data-pf]') || event.target.closest?.('.hck-react')) return;
      setReply({ id: message.id, preview: node.dataset.preview, type: message.type });
    };
    // [EDIT v8.59.1] تعديل رسالتي: نكتب النص الجديد ويبقى القديم ظاهراً تحته
    node.querySelectorAll('[data-editbtn]').forEach((button) => button.addEventListener('click', (event) => {
      event.stopPropagation();
      node.dataset.skip = '1';
      editMessage(message);
      setTimeout(() => { delete node.dataset.skip; }, 420);
    }));
    // زر التفاعل السريع داخل الفقاعة
    node.querySelectorAll('[data-reactbtn]').forEach((button) => button.addEventListener('click', (event) => {
      event.stopPropagation();
      node.dataset.skip = '1';
      openReactionSheet(message);
      setTimeout(() => { delete node.dataset.skip; }, 420);
    }));
    // الضغط على التفاعل الظاهر = تفاعل/إزالة سريعة بنفس الإيموجي
    node.querySelectorAll('[data-react]').forEach((chip) => chip.addEventListener('click', (event) => {
      event.stopPropagation();
      const emoji = chip.dataset.react || '';
      const mine = (Array.isArray(message.reactions) ? message.reactions : []).some((r) => r.fromMe && r.emoji === emoji);
      sendReaction(message, mine ? '' : emoji);
    }));
    // دائرة البروفايل بجانب الرسالة
    node.querySelectorAll('[data-pf]').forEach((label) => label.addEventListener('click', (event) => {
      event.stopPropagation();
      node.dataset.skip = '1';
      openMemberSheet(message);
      setTimeout(() => { delete node.dataset.skip; }, 420);
    }));
    node.querySelectorAll('[data-media][data-kind]').forEach((media) => media.addEventListener('click', (event) => {
      event.stopPropagation();
      openLightbox(media.getAttribute('src'), media.dataset.kind);
    }));
    node.querySelectorAll('[data-dl]').forEach((button) => button.addEventListener('click', (event) => {
      event.stopPropagation();
      sendToTelegram(button, message.id);
    }));
  }

  function longPress(node, message) {
    let timer = null, fired = false, startX = 0, startY = 0, pointerId = null;
    const open = () => { fired = true; try { openMemberSheet(message); } catch { } };
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const start = (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      cancel(); fired = false; pointerId = event.pointerId;
      startX = event.clientX || 0; startY = event.clientY || 0;
      timer = setTimeout(open, 440);
    };
    const move = (event) => {
      if (pointerId !== null && event.pointerId !== pointerId) return;
      if (Math.hypot((event.clientX || 0) - startX, (event.clientY || 0) - startY) > 12) cancel();
    };
    const end = (event) => {
      if (pointerId !== null && event.pointerId !== pointerId) return;
      const wasLong = fired;
      cancel();
      if (wasLong) { node.dataset.skip = '1'; setTimeout(() => { delete node.dataset.skip; }, 400); try { event.preventDefault(); } catch { } }
    };
    node.addEventListener('pointerdown', start);
    node.addEventListener('pointermove', move, { passive: true });
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', cancel);
    node.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') cancel(); });
    node.addEventListener('contextmenu', (event) => { event.preventDefault(); cancel(); fired = true; openMemberSheet(message); });
  }

  function openLightbox(src, kind) {
    if (!src) return;
    try {
      const box = document.createElement('div');
      box.className = 'hck-lb';
      const node = document.createElement(kind === 'video' ? 'video' : 'img');
      node.src = src;
      if (kind === 'video') node.controls = true;
      box.appendChild(node);
      box.onclick = () => box.remove();
      document.body.appendChild(box);
    } catch { }
  }

  /* ───────────────────────── بطاقة العضو ───────────────────────── */
  const VIO = { warned: 'تحذير', kicked: 'طرد', deleted: 'حذف رسالة', join: 'انضمام', left: 'خروج' };
  function fmtDate(ts) {
    try {
      const n = Number(ts);
      const d = new Date(Number.isFinite(n) && n > 0 && n < 1e12 ? n * 1000 : ts);
      return d.toLocaleDateString('ar', { day: '2-digit', month: 'short' }) + ' · ' + d.toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' });
    } catch { return ''; }
  }
  // [CHAT-OPTIONS v8.62.0] يربط زراً في الترويسة مباشرةً + تفويضاً على الحاوية،
  // ويُرجع دالة لإعادة الربط. لا يفشل لو كان العنصر مفقوداً وقت البناء.
  function bindHeaderButton(id, handler) {
    const attach = () => {
      const node = el(id) || document.getElementById(id);
      if (!node) return false;
      node.onclick = (event) => { try { event?.preventDefault?.(); } catch { } handler(); };
      node.style.pointerEvents = 'auto';
      return true;
    };
    if (!attach()) setTimeout(attach, 120);
    const layer = document.querySelector('.hck-head') || document;
    if (layer && layer.addEventListener) {
      layer.addEventListener('click', (event) => {
        const hit = event?.target?.closest?.('#' + id);
        if (hit) handler();
      });
    }
    return attach;
  }

  function memberShell(inner, shellId = 'hck-member', tag = 'MEMBER_INTEL') {
    let bg = el(shellId);
    if (!bg) {
      bg = document.createElement('div');
      bg.id = shellId;
      document.body.appendChild(bg);
    }
    // [CHAT-OPTIONS v8.62.0] class ثابت + display صريح: البطاقة تظهر حتى لو
    // فشل أي CSS خارجي أو تغيّر ترتيب الحقن.
    bg.classList.add('hm-overlay');
    bg.style.display = 'block';
    try { document.body.classList.add('hck-sheet-open'); } catch { }
    bg.innerHTML = `<div class="hm-shell">
      <div class="hm-top"><button class="hm-x" data-close="${esc(shellId)}" aria-label="إغلاق">✕</button>
        <div class="hm-tag">// ${esc(tag)} · WhatsApp</div><span style="font-size:15px">◈</span></div>
      <div class="hm-scroll" id="${esc(shellId)}-scroll">${inner}</div>
      <div class="hm-acts" id="${esc(shellId)}-acts"></div>
    </div>`;
    bg.className = 'open';
    bg.querySelectorAll('[data-close]').forEach((button) => {
      button.addEventListener('click', () => {
        if (button.dataset.close === 'hck-group') closeGroupSheet();
        else if (button.dataset.close === 'hck-chatopts') closeOptionsSheet();
        else closeMemberSheet();
      });
    });
    return bg;
  }
  function closeMemberSheet() { state.memberRequest += 1; const bg = el('hck-member'); if (bg) { bg.className = 'hm-overlay'; bg.style.display = 'none'; } releaseBody(); }
  // [GROUP-PROFILE v8.59.0] بطاقة المجموعة مستقلة عن بطاقة العضو
  function closeGroupSheet() { const bg = el('hck-group'); if (bg) { bg.className = 'hm-overlay'; bg.style.display = 'none'; } releaseBody(); }
  function releaseBody() {
    const anyOpen = ['hck-member', 'hck-group', 'hck-chatopts'].some((id) => el(id)?.style?.display === 'block');
    if (!anyOpen) { try { document.body.classList.remove('hck-sheet-open'); } catch { } }
  }
  // [CHAT-OPTIONS v8.60.0] ورقة خيارات المحادثة (ترجمة/سبام/صورة البروفايل)
  function closeOptionsSheet() { const bg = el('hck-chatopts'); if (bg) { bg.className = 'hm-overlay'; bg.style.display = 'none'; } releaseBody(); }

  // إجراءات صورة البروفايل من ورقة الخيارات — تعمل للفردي والمجموعة
  async function chatOptionsAction(action, button) {
    const disabled = Boolean(button?.disabled);
    if (disabled) return;
    if (button) button.disabled = true;
    try {
      if (action === 'pic-telegram') {
        const out = await api('/api/wa/chat/profile/pic/telegram', { jid: state.jid, phoneNumber: state.phoneNumber, name: state.name });
        sheetMsg(out.message || '✅ أُرسلت صورة البروفايل', 'ok', 'hck-opts-msg');
      } else if (action === 'diag') {
        const out = await api('/api/wa/chat/diag?jid=' + encodeURIComponent(state.jid));
        const lines = [
          `المحادثة: ${out.jid}`,
          `chatExists: ${out.chatExists ? 'نعم' : 'لا'}`,
          `requestUid: ${out.requestUid} · canonUid: ${out.canonUid} · owner: ${out.ownerUid}`,
          `canonFn: ${out.canonFn ? 'موجود' : 'مفقود'}`,
          `لغة الواردة: ${out.incomingLanguage || 'معطّلة'}`,
          `لغات الصادرة: ${(out.outgoingLanguages || []).join(', ') || 'معطّلة'}`,
          `آخر ${out.lastMessages?.length || 0} رسالة:`,
          ...(out.lastMessages || []).map((row) => `  • ${row.fromMe ? 'أنا' : 'هم'} | ${row.translated ? 'مترجمة' : 'أصلية'} | ${row.text || '(بلا نص)'}`),
        ];
        toast(lines.join('\n'));
      } else if (action === 'pic-download') {
        const url = '/api/wa/chat/profile/pic?jid=' + encodeURIComponent(state.jid) +
          '&token=' + encodeURIComponent(tokenOf()) + '&v=' + Date.now() +
          (state.phoneNumber ? '&phoneNumber=' + encodeURIComponent(state.phoneNumber) : '');
        const response = await fetch(url, { headers: { 'x-webapp-token': tokenOf() } });
        if (!response.ok) throw Error('لا توجد صورة بروفايل ظاهرة لهذا الحساب');
        const blob = await response.blob();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'profile-' + String(state.jid).split('@')[0] + '.jpg';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 4000);
        sheetMsg('✅ جارٍ تنزيل الصورة', 'ok', 'hck-opts-msg');
      }
    } catch (error) { sheetMsg('❌ ' + error.message, 'err', 'hck-opts-msg'); }
    finally { if (button) button.disabled = false; }
  }

  function memberBody(card, id) {
    const face = card.pictureUrl
      ? `<img src="${esc(card.pictureUrl)}" alt="">`
      : '<span>☠</span>';
    const badge = (text, cls) => `<span class="hm-badge ${cls || ''}">${esc(text)}</span>`;
    const badges = [
      card.isSuperAdmin ? badge('👑 OWNER · مالك', 'gold') : card.isAdmin ? badge('🛡 ADMIN · مشرف', 'ok') : badge('◇ MEMBER · عضو'),
      card.isMe ? badge('أنت', 'ok') : '',
      card.isBot ? badge('BOT', 'bad') : '',
      card.warnings ? badge('⚠ ' + card.warnings + ' تحذير', 'bad') : '',
    ].filter(Boolean).join('');
    const number = card.number ? '+' + card.number : (card.id || id || '—');
    const violations = (card.violations || []).length
      ? card.violations.map((v) => `<div class="hm-vio"><b>${esc(VIO[v.kind] || v.kind || 'حدث')}</b><div style="flex:1">${esc(v.reason || v.text || '—')}</div><span>${esc(fmtDate(v.at))}</span></div>`).join('')
      : '<div class="hm-empty">لا سجل مخالفات — الملف نظيف ✔</div>';
    return `
      <div class="hm-hero">
        <div class="hm-ring"><div class="hm-face">${face}</div></div>
        <div class="hm-name">${esc(card.name || 'عضو مجهول')}</div>
        <div class="hm-num">${esc(number)}</div>
        <div class="hm-badges">${badges}</div>
      </div>
      <div class="hm-sec">
        <h4><span>◇ IDENT</span><span>${esc(card.jid || state.jid)}</span></h4>
        <div class="hm-kv"><b>المعرّف</b><span>${esc(id || card.id || '—')}</span></div>
        <div class="hm-kv"><b>الانضمام</b><span>${esc(card.joinedAt ? fmtDate(card.joinedAt) : '—')}</span></div>
        <div class="hm-kv"><b>حجم المجموعة</b><span>${esc(card.size || '—')}</span></div>
      </div>
      ${card.about ? `<div class="hm-sec"><h4><span>◇ STATUS</span><span>الوصف</span></h4><div class="hm-about">${esc(card.about)}</div></div>` : ''}
      <div class="hm-sec"><h4><span>◇ RECORD</span><span>${(card.violations || []).length}</span></h4>${violations}
        ${card.kickedBefore ? '<div class="hm-empty" style="margin-top:8px;color:#ff8b99">سبق تسجيل طرد هذا العضو</div>' : ''}</div>
      <div class="hm-msg" id="hm-msg"></div>`;
  }
  function memberActions(card) {
    return `
      <button class="hm-btn acid" data-act="to-telegram">📩 أرسل البروفايل لتيليجرام</button>
      <button class="hm-btn" data-act="copy-pic">🖼️ انسخ صورته لي</button>
      <button class="hm-btn" data-act="copy-name">✏️ انسخ اسمه لي</button>
      ${card.isAdmin && !card.isSuperAdmin ? '<button class="hm-btn" data-act="demote">⬇️ أنزل من الإشراف</button>' : '<button class="hm-btn" data-act="promote">⬆️ ارفع مشرفاً</button>'}
      <button class="hm-btn kick" data-act="kick">🚪 اطرد من المجموعة</button>`;
  }
  function sheetMsg(text, kind, target = 'hm-msg') {
    const node = el(target);
    if (!node) return;
    node.className = 'hm-msg on ' + (kind === 'err' ? 'err' : 'ok');
    node.textContent = text;
  }
  /* ═════════ [GROUP-PROFILE v8.59.0] بروفايل المجموعة + خياراتها ═════════ */
  // فوق مكان «الهيك العظمي» تظهر صورة المجموعة، والضغط عليها يفتح هذه البطاقة:
  // خيارات واتساب الحقيقية (إرسال/تعديل معلومات المجموعة، قبول الأعضاء،
  // الوصف، رابط الدعوة) + الحماية + قائمة الأعضاء + مغادرة المجموعة.
  async function openGroupProfile() {
    if (!state.jid) return;
    if (state.kind === 'direct') {
      if (window.ChatsUI && window.ChatsUI.openSettings) window.ChatsUI.openSettings(state.jid);
      return;
    }
    state.groupProfileRequest = (state.groupProfileRequest || 0) + 1;
    const request = state.groupProfileRequest;
    memberShell('<div class="hm-load"><div class="hm-scan"></div><div>// جارٍ قراءة بروفايل المجموعة…</div></div>', 'hck-group', 'GROUP_PROFILE');
    try {
      const out = await api('/api/wa/chat/group/profile', { jid: state.jid, phoneNumber: state.phoneNumber });
      if (request !== state.groupProfileRequest) return;
      state.groupProfile = out;
      memberShell(groupProfileBody(out), 'hck-group', 'GROUP_PROFILE');
      const acts = el('hck-group-acts');
      if (acts) acts.innerHTML = groupProfileActions(out);
      acts?.querySelectorAll('[data-act]').forEach((button) => {
        button.onclick = () => groupProfileAction(button.dataset.act, button, out);
      });
      const scroll = el('hck-group-scroll');
      scroll?.querySelectorAll('[data-toggle]').forEach((node) => {
        node.onclick = () => toggleGroupOption(node, out);
      });
      scroll?.querySelectorAll('[data-member-id]').forEach((node) => {
        node.onclick = () => {
          closeMemberSheet();
          const message = state.messages.find((m) => (m.participant || m.senderKey) === node.dataset.memberId);
          if (message) openMemberSheet(message);
          else toast('لا توجد رسالة من هذا العضو بعد — أرسل له داخل القائمة');
        };
      });
    } catch (error) {
      if (request !== state.groupProfileRequest) return;
      memberShell(`<div class="hm-sec"><h4><span>◇ ERROR</span><span>فشل</span></h4><div class="hm-empty" style="color:#ff8fb0">${esc(error.message)}</div></div>`, 'hck-group', 'GROUP_PROFILE');
    }
  }

  // [TRANSLATE v8.60.0] اسم عربي قصير للغة
  const LANG_NAMES = { ar: 'العربية', en: 'الإنجليزية', fr: 'الفرنسية', de: 'الألمانية', es: 'الإسبانية',
    it: 'الإيطالية', pt: 'البرتغالية', tr: 'التركية', ru: 'الروسية', zh: 'الصينية', ja: 'اليابانية',
    ko: 'الكورية', hi: 'الهندية', ur: 'الأردية', fa: 'الفارسية', id: 'الإندونيسية', sw: 'السواحيلية',
    am: 'الأمهرية', so: 'الصومالية', bn: 'البنغالية' };
  const langLabel = (code) => LANG_NAMES[String(code || '').toLowerCase()] || String(code || '—');

  /* [CHAT-OPTIONS v8.60.0] «خيارات المحادثة»: ترجمة الرسائل الواردة بلغة واحدة،
     وترجمة رسائلي الصادرة إلى لغة أو أكثر، وزر السبام. تعمل في الفردي والمجموعة
     لأنها تعتمد على jid فقط. */
  let optionsState = null;
  async function openChatOptions() {
    if (!state.jid) return;
    optionsState = { langs: [], incoming: { enabled: false, lang: null }, outgoing: { enabled: false, langs: [] }, spam: { count: 5, text: '' } };
    memberShell('<div class="hm-load"><div class="hm-scan"></div><div>// جارٍ قراءة إعدادات المحادثة…</div></div>', 'hck-chatopts', 'CHAT_OPTIONS');
    try {
      const out = await api('/api/wa/chat/options?jid=' + encodeURIComponent(state.jid));
      optionsState.langs = out.languages || [];
      optionsState.incoming = out.options.incoming || optionsState.incoming;
      optionsState.outgoing = out.options.outgoing || optionsState.outgoing;
      optionsState.spam.count = out.options.spam?.lastCount || 5;
      optionsState.spam.text = out.options.spam?.lastText || '';
    } catch (error) { toast('❌ ' + error.message); return; }
    renderChatOptions();
  }

  function renderChatOptions() {
    const st = optionsState;
    const langSelect = (id, value, multiple) => `<select id="${id}" ${multiple ? 'multiple size="6"' : ''} class="hm-input">
      ${st.langs.map((row) => `<option value="${esc(row.code)}" ${(multiple ? st.outgoing.langs.includes(row.code) : value === row.code) ? 'selected' : ''}>${esc(row.name || langLabel(row.code))}</option>`).join('')}
    </select>`;
    memberShell(`
      <div class="hm-sec"><h4><span>◇ TRANSLATE_IN</span><span>ترجمة الواردة</span></h4>
        ${toggleRow('in.on', 'ترجمة الرسائل الواردة', 'كل رسالة غير لغتك تصل مترجمة', st.incoming.enabled)}
        <label class="hm-lbl">اللغة التي أريد استلام الرسائل بها</label>
        ${langSelect('in-lang', st.incoming.lang, false)}
        <div class="hm-hint">عند التفعيل: الرسالة غير العربية تُترجم قبل عرضها، ويظهر الأصل تحتها.</div>
      </div>
      <div class="hm-sec"><h4><span>◇ TRANSLATE_OUT</span><span>ترجمة رسائلي</span></h4>
        ${toggleRow('out.on', 'ترجمة رسائلي قبل الإرسال', 'تُرسل بلغات مختارة (حتى 4)', st.outgoing.enabled)}
        <label class="hm-lbl">لغات الإرسال (اضغط Ctrl لاختيار أكثر من لغة)</label>
        ${langSelect('out-langs', null, true)}
      </div>
      <div class="hm-sec"><h4><span>◇ SPAM</span><span>تكرار رسالة</span></h4>
        <label class="hm-lbl">العدد (1 – 50)</label>
        <input id="spam-count" class="hm-input" type="number" min="1" max="50" value="${esc(String(st.spam.count || 5))}">
        <label class="hm-lbl">الرسالة</label>
        <textarea id="spam-text" class="hm-input" rows="3">${esc(st.spam.text || '')}</textarea>
        <button class="hm-btn acid" id="spam-send">🚀 أرسل الرسالة بالعدد المطلوب</button>
      </div>
      <div class="hm-msg" id="hck-opts-msg"></div>`,
      'hck-chatopts', 'CHAT_OPTIONS');
    const root = el('hck-chatopts');
    if (!root) return;
    const acts = el('hck-chatopts-acts');
    if (acts) {
      acts.innerHTML = [
        '<button class="hm-btn acid" id="opts-save">💾 حفظ إعدادات الترجمة</button>',
        '<button class="hm-btn" id="opts-close">✕ إغلاق</button>',
        '<button class="hm-btn" data-act="pic-telegram">📩 أرسل صورة البروفايل لتيليجرام</button>',
        '<button class="hm-btn" data-act="pic-download">⬇ تنزيل صورة البروفايل</button>',
        '<button class="hm-btn" data-act="diag">🩺 فحص الترجمة والرسائل</button>',
      ].join('');
      const saveBtn = acts.querySelector('#opts-save');
      if (saveBtn) saveBtn.onclick = () => saveChatOptions();
      const closeBtn = acts.querySelector('#opts-close');
      if (closeBtn) closeBtn.onclick = () => closeOptionsSheet();
      acts.querySelectorAll('[data-act]').forEach((button) => {
        button.onclick = () => chatOptionsAction(button.dataset.act, button);
      });
    }
    // [CHAT-OPTIONS v8.62.0] أي عنصر مفقود لا يوقف بناء البطاقة
    const pick = (selector) => { try { return root.querySelector(selector); } catch { return null; } };
    const inToggle = pick('[data-toggle="in.on"]');
    if (inToggle) inToggle.onclick = (event) => {
      optionsState.incoming.enabled = !optionsState.incoming.enabled;
      event.currentTarget.classList.toggle('on', optionsState.incoming.enabled);
    };
    const outToggle = pick('[data-toggle="out.on"]');
    if (outToggle) outToggle.onclick = (event) => {
      optionsState.outgoing.enabled = !optionsState.outgoing.enabled;
      event.currentTarget.classList.toggle('on', optionsState.outgoing.enabled);
    };
    const inLang = pick('#in-lang');
    if (inLang) inLang.onchange = (event) => { optionsState.incoming.lang = event.target.value; };
    const outLangs = pick('#out-langs');
    if (outLangs) outLangs.onchange = (event) => {
      optionsState.outgoing.langs = Array.from(event.target.selectedOptions).map((o) => o.value).slice(0, 4);
    };
    const spamBtn = pick('#spam-send');
    if (spamBtn) spamBtn.onclick = () => runSpam(root);
  }

  async function saveChatOptions() {
    try {
      const out = await api('/api/wa/chat/options', {
        jid: state.jid,
        incoming: { enabled: optionsState.incoming.enabled, lang: optionsState.incoming.lang },
        outgoing: { enabled: optionsState.outgoing.enabled, langs: optionsState.outgoing.langs },
      });
      sheetMsg('✅ حُفظت إعدادات الترجمة', 'ok', 'hck-opts-msg');
      optionsState.incoming = out.options.incoming;
      optionsState.outgoing = out.options.outgoing;
    } catch (error) { sheetMsg('❌ ' + error.message, 'err', 'hck-opts-msg'); }
  }

  async function runSpam(root) {
    const count = Number(root.querySelector('#spam-count')?.value || 0);
    const text = String(root.querySelector('#spam-text')?.value || '').trim();
    if (!text) { sheetMsg('❌ اكتب الرسالة أولاً', 'err', 'hck-opts-msg'); return; }
    if (!count || count < 1 || count > 50) { sheetMsg('❌ العدد من 1 إلى 50', 'err', 'hck-opts-msg'); return; }
    const button = root.querySelector('#spam-send');
    button.disabled = true;
    button.textContent = '⏳ جارٍ الإرسال…';
    try {
      const out = await api('/api/wa/chat/spam', { jid: state.jid, text, count, phoneNumber: state.phoneNumber });
      sheetMsg(`✅ أُرسلت ${out.sent} من ${out.requested} رسالة`, 'ok', 'hck-opts-msg');
      optionsState.spam = { count, text };
      load(true);
    } catch (error) { sheetMsg('❌ ' + error.message, 'err', 'hck-opts-msg'); }
    finally {
      if (button) { button.disabled = false; button.textContent = '🚀 أرسل الرسالة بالعدد المطلوب'; }
    }
  }

  function toggleRow(key, label, hint, on) {
    return `<div class="hm-toggle"><div><b>${esc(label)}</b><small>${esc(hint || '')}</small></div>
      <div class="hm-sw${on ? ' on' : ''}" data-toggle="${esc(key)}" role="switch" aria-checked="${on ? 'true' : 'false'}"></div></div>`;
  }

  function groupProfileBody(profile) {
    const name = profile.name || state.name || 'المجموعة';
    const picture = `/api/wa/chat/group/pic?jid=${encodeURIComponent(state.jid)}&token=${encodeURIComponent(tokenOf())}&v=${Date.now()}`;
    const admins = (profile.members || []).filter((m) => m.isAdmin).slice(0, 12);
    const badge = (text, cls) => `<span class="hm-badge ${cls || ''}">${esc(text)}</span>`;
    const memberRows = (profile.members || []).slice(0, 60).map((member) => `
      <div class="hm-kv" data-member-id="${esc(member.id)}" style="cursor:pointer">
        <b>${esc(member.name || ('+' + member.number))}</b>
        <span>${member.isSuperAdmin ? '👑' : member.isAdmin ? '🛡' : '+' + esc(member.number)}</span>
      </div>`).join('') || '<div class="hm-empty">لا أعضاء ظاهرين</div>';
    return `
      <div class="hm-hero">
        <div class="hm-ring"><div class="hm-face" id="hm-group-face"><span style="font-size:44px">☠</span></div></div>
        <div class="hm-name">${esc(name)}</div>
        <div class="hm-num">${esc(profile.memberCount || 0)} عضو · ${esc(profile.adminCount || 0)} مشرف</div>
        <div class="hm-badges">
          ${profile.isAdmin ? badge('🛡 أنت مشرف', 'ok') : badge('◇ عضو')}
          ${profile.connected === false ? badge('⚠ غير متصل', 'bad') : badge('LIVE', 'ok')}
          ${profile.approvalMode ? badge('موافقة المشرف', 'gold') : ''}
        </div>
      </div>
      ${profile.description ? `<div class="hm-sec"><h4><span>◇ DESC</span><span>الوصف</span></h4><div class="hm-about">${esc(profile.description)}</div></div>` : ''}
      <div class="hm-sec"><h4><span>◇ OPTIONS</span><span>خيارات المجموعة</span></h4>
        ${toggleRow('announcement', 'إرسال الرسائل', 'المشرفون فقط يرسلون عند التشغيل', profile.announcement)}
        ${toggleRow('locked', 'تعديل معلومات المجموعة', 'المشرفون فقط يعدّلون الاسم والوصف', profile.locked)}
        ${toggleRow('approvalMode', 'قبول الأعضاء الجدد', 'يتطلب موافقة مشرف', profile.approvalMode)}
      </div>
      ${profile.guard ? `<div class="hm-sec"><h4><span>◇ GUARD</span><span>الحماية</span></h4>
        ${toggleRow('guard.enabled', 'حماية المجموعة', 'الحذف/التحذير/الطرد الآلي', profile.guard.enabled)}
        ${toggleRow('guard.linkGuard', 'منع الروابط', 'حذف روابط واتساب والدعوات', profile.guard.linkGuard)}
        ${toggleRow('guard.wordGuard', 'منع الكلمات', 'الكلمات الممنوعة في قائمة الحماية', profile.guard.wordGuard)}
        ${toggleRow('guard.stickerGuard', 'منع الملصقات', 'حذف الملصقات غير المسموحة', profile.guard.stickerGuard)}
        ${toggleRow('guard.reactionGuard', 'منع تفاعلات معيّنة', 'مثل 🖕 — يُحذف التفاعل ويُحذَّر صاحبه', profile.guard.reactionGuard)}
        <div class="hm-kv"><b>تحذيرات</b><span>${esc(profile.guard.warnings || 0)}</span></div>
        <div class="hm-kv"><b>مطرودون مسجّلون</b><span>${esc(profile.guard.kicked || 0)}</span></div>
      </div>` : ''}
      <div class="hm-sec"><h4><span>◇ ADMINS</span><span>${admins.length}</span></h4>
        ${admins.map((m) => `<div class="hm-kv" data-member-id="${esc(m.id)}" style="cursor:pointer"><b>${esc(m.name || ('+' + m.number))}</b><span>${m.isSuperAdmin ? '👑 مالك' : '🛡 مشرف'}</span></div>`).join('') || '<div class="hm-empty">لا مشرفين ظاهرين</div>'}
      </div>
      <div class="hm-sec"><h4><span>◇ MEMBERS</span><span>${esc(profile.memberCount || 0)}</span></h4>${memberRows}</div>
      ${profile.inviteLink ? `<div class="hm-sec"><h4><span>◇ INVITE</span><span>رابط الدعوة</span></h4><div class="hm-about" style="direction:ltr;text-align:left">${esc(profile.inviteLink)}</div></div>` : ''}
      <div class="hm-msg" id="hck-group-msg"></div>`;
  }

  function groupProfileActions(profile) {
    return `
      <button class="hm-btn acid" data-act="pic-telegram">📩 أرسل صورة البروفايل لتيليجرام</button>
      <button class="hm-btn" data-act="pic-download">⬇ تنزيل صورة البروفايل</button>
      <button class="hm-btn" data-act="invite">🔗 ${profile.inviteLink ? 'انسخ رابط الدعوة' : 'اجلب رابط الدعوة'}</button>
      <button class="hm-btn" data-act="rename">✏️ غيّر اسم المجموعة</button>
      <button class="hm-btn" data-act="desc">📝 عدّل الوصف</button>
      <button class="hm-btn" data-act="refresh">↻ تحديث البيانات</button>
      <button class="hm-btn" data-act="guard-open">🛡 إعدادات الحماية الكاملة</button>
      <button class="hm-btn kick" data-act="leave">🚪 مغادرة المجموعة</button>`;
  }

  async function toggleGroupOption(node, profile) {
    const key = String(node.dataset.toggle || '');
    if (!key) return;
    const on = !node.classList.contains('on');
    if (key.startsWith('guard.')) {
      const field = key.slice(6);
      node.classList.toggle('on', on);
      try {
        const out = await api('/api/wa/chat/group/action', { jid: state.jid, action: 'guard', phoneNumber: state.phoneNumber, patch: { [field]: on } });
        sheetMsg(out.message || '✅ تم', 'ok', 'hck-group-msg');
      } catch (error) { node.classList.toggle('on', !on); sheetMsg('❌ ' + error.message, 'err', 'hck-group-msg'); }
      return;
    }
    node.classList.toggle('on', on);
    try {
      const out = await api('/api/wa/chat/group/action', { jid: state.jid, action: 'settings', phoneNumber: state.phoneNumber, [key]: on });
      sheetMsg(out.message || '✅ تم تحديث الخيار', 'ok', 'hck-group-msg');
    } catch (error) {
      node.classList.toggle('on', !on);
      sheetMsg('❌ ' + error.message, 'err', 'hck-group-msg');
    }
  }

  async function groupProfileAction(action, button, profile) {
    if (action === 'pic-telegram') {
      button.disabled = true;
      try {
        const out = await api('/api/wa/chat/profile/pic/telegram', { jid: state.jid, phoneNumber: state.phoneNumber, name: profile?.name || state.name });
        sheetMsg(out.message || '✅ أُرسلت', 'ok', 'hck-group-msg');
      } catch (error) { sheetMsg('❌ ' + error.message, 'err', 'hck-group-msg'); }
      finally { button.disabled = false; }
      return;
    }
    if (action === 'pic-download') {
      try {
        const url = '/api/wa/chat/profile/pic?jid=' + encodeURIComponent(state.jid) +
          '&token=' + encodeURIComponent(tokenOf()) + '&v=' + Date.now() +
          (state.phoneNumber ? '&phoneNumber=' + encodeURIComponent(state.phoneNumber) : '');
        const response = await fetch(url, { headers: { 'x-webapp-token': tokenOf() } });
        if (!response.ok) throw Error('لا توجد صورة بروفايل ظاهرة');
        const blob = await response.blob();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'group-' + String(state.jid).split('@')[0] + '.jpg';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 4000);
        sheetMsg('✅ جارٍ تنزيل الصورة', 'ok', 'hck-group-msg');
      } catch (error) { sheetMsg('❌ ' + error.message, 'err', 'hck-group-msg'); }
      return;
    }
    if (action === 'invite') {
      if (profile?.inviteLink) { try { await navigator.clipboard.writeText(profile.inviteLink); sheetMsg('✅ نُسخ رابط الدعوة', 'ok', 'hck-group-msg'); } catch { sheetMsg('🔗 ' + profile.inviteLink, 'ok', 'hck-group-msg'); } return; }
      try {
        const out = await api('/api/wa/chat/group/action', { jid: state.jid, action: 'revoke-invite', phoneNumber: state.phoneNumber });
        sheetMsg(out.inviteLink ? '🔗 ' + out.inviteLink : '✅ تم', 'ok', 'hck-group-msg');
      } catch (error) { sheetMsg('❌ ' + error.message, 'err', 'hck-group-msg'); }
      return;
    }
    if (action === 'refresh') { closeGroupSheet(); openGroupProfile(); return; }
    if (action === 'guard-open') {
      closeGroupSheet();
      if (window.GroupGuardUI && window.GroupGuardUI.openFor) window.GroupGuardUI.openFor(state.jid);
      else toast('إعدادات الحماية الكاملة في تبويب المجموعات');
      return;
    }
    if (action === 'leave') {
      if (!window.confirm('مغادرة المجموعة نهائياً؟')) return;
      try {
        await api('/api/wa/chat/group/action', { jid: state.jid, action: 'leave', phoneNumber: state.phoneNumber });
        sheetMsg('✅ خرجت من المجموعة', 'ok', 'hck-group-msg');
        setTimeout(close, 900);
      } catch (error) { sheetMsg('❌ ' + error.message, 'err', 'hck-group-msg'); }
      return;
    }
    if (action === 'rename' || action === 'desc') {
      const isName = action === 'rename';
      const current = isName ? (profile?.name || state.name || '') : (profile?.description || '');
      const value = window.prompt(isName ? 'اسم المجموعة الجديد:' : 'وصف المجموعة الجديد:', current);
      if (value == null || !String(value).trim()) return;
      button.disabled = true;
      try {
        const out = await api('/api/wa/chat/group/action', { jid: state.jid, action: isName ? 'subject' : 'description', phoneNumber: state.phoneNumber, subject: String(value), description: String(value) });
        sheetMsg(out.message || '✅ تم', 'ok', 'hck-group-msg');
        if (isName) { state.name = String(value).trim(); const title = q('#hck-title b'); if (title) title.textContent = state.name; }
      } catch (error) { sheetMsg('❌ ' + error.message, 'err', 'hck-group-msg'); }
      finally { button.disabled = false; }
    }
  }

  async function openMemberSheet(message) {
    // [CHATS v8.58.0] في المحادثة الفردية تُفتح بطاقة الشخص (اسم/بروفايل/تنزيل/إخفاء)
    if (state.kind === 'direct') {
      if (window.ChatsUI && window.ChatsUI.openSettings) { window.ChatsUI.openSettings(state.jid); return; }
      return;
    }
    if (!message) return;
    if (message.fromMe) { toast('هذه رسالتك — افتح بطاقة أي عضو آخر'); return; }
    const id = message.participant || message.author;
    if (!id) { toast('لا يمكن تحديد صاحب الرسالة'); return; }
    const request = ++state.memberRequest;
    memberShell('<div class="hm-load"><div class="hm-scan"></div><div>// جارٍ اختراق بطاقة العضو…</div></div>');
    try {
      const query = new URLSearchParams({ jid: state.jid, id, name: message.name || '' });
      if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
      if (tokenOf()) query.set('token', tokenOf());
      const card = await api('/api/wa/chat/member?' + query.toString());
      if (request !== state.memberRequest) return;
      memberShell(memberBody(card, id));
      const acts = el('hm-acts');
      if (acts) acts.innerHTML = memberActions(card);
      acts?.querySelectorAll('[data-act]').forEach((button) => {
        button.onclick = () => memberAction(card, button.dataset.act, button);
      });
    } catch (error) {
      if (request !== state.memberRequest) return;
      memberShell(`<div class="hm-sec"><h4><span>◇ ERROR</span><span>فشل</span></h4><div class="hm-empty" style="color:#ff8fb0">${esc(error.message)}</div></div>`);
    }
  }
  async function memberAction(card, action, button) {
    if (action === 'kick' && !window.confirm('طرد ' + (card.name || 'العضو') + ' من المجموعة؟')) return;
    const old = button.textContent;
    button.disabled = true;
    button.textContent = '⏳ تنفيذ…';
    try {
      const out = await api('/api/wa/chat/member/action', { jid: state.jid, id: card.id, phoneNumber: state.phoneNumber, action });
      sheetMsg(out.message || '✅ تم التنفيذ', 'ok');
      if (action === 'kick') setTimeout(closeMemberSheet, 1100);
    } catch (error) { sheetMsg('❌ ' + error.message, 'err'); }
    finally { button.disabled = false; button.textContent = old; }
  }

  /* ───────────────────────── النقل اللحظي ───────────────────────── */
  function markLive() { state.lastEventAt = Date.now(); setState('LIVE', 'live'); }
  function lastTsOf() { return state.messages.reduce((max, m) => Math.max(max, Number(m.ts || 0)), 0); }
  function mergeReceipts(map) {
    if (!map || typeof map !== 'object') return;
    Object.assign(state.receipts, map);
  }
  // [FAST v8.59.0] أي رسالة تصل تُحدّث قائمة قسم الشات فوراً بدل انتظار
  // المؤقّت الدوري (30 ثانية) — وهو السبب الأكبر في إحساس «الرسائل بطيئة».
  let _listRefreshTimer = null;
  function pokeChatsList() {
    try {
      if (!window.ChatsUI || typeof window.ChatsUI.refresh !== 'function') return;
      if (_listRefreshTimer) return;
      _listRefreshTimer = setTimeout(() => {
        _listRefreshTimer = null;
        try { window.ChatsUI.refresh(true); } catch { }
      }, 400);
    } catch { }
  }

  function onIncoming(message) {
    if (!message || !message.id) return;
    if (message.jid && String(message.jid) !== state.jid) return;
    markLive();
    pokeChatsList();
    noteNewMessages([message]);
    const pending = state.messages.find((m) => m.pending && m.fromMe && m.text === message.text);
    if (pending) {
      state.pending.delete(pending.id);
      const i = state.messages.findIndex((m) => m.id === pending.id);
      if (i >= 0) state.messages.splice(i, 1, message); else state.messages.push(message);
      render(state.messages, true);
      return;
    }
    const index = state.messages.findIndex((m) => String(m.id) === String(message.id));
    if (index >= 0) {
      const current = state.messages[index];
      // [CHAT-INTERACT v8.59.0] التفاعلات و«حُذفت» لا تُفقد عند تحديث الرسالة،
      // وإلا اختفى التفاعل بعد أي إيصال أو إعادة تحميل.
      const reactions = (Array.isArray(message.reactions) && message.reactions.length)
        ? message.reactions
        : (current.reactions || []);
      state.messages.splice(index, 1, {
        ...current, ...message, reactions,
        revoked: Boolean(message.revoked ?? current.revoked),
        edited: Boolean(message.edited ?? current.edited),
        originalText: message.originalText ?? current.originalText ?? null,
        editedAt: message.editedAt ?? current.editedAt ?? null,
        ack: Math.max(Number(current.ack || 0), Number(message.ack || 0)),
      });
      render(state.messages, true);
      return;
    }
    state.messages.push(message);
    render(state.messages, false);
  }
  function onReceipt(payload) {
    if (!payload || !payload.id) return;
    const id = String(payload.id);
    const next = { ...(state.receipts[id] || {}), ...(payload.receipt || {}), ack: Math.max(Number(state.receipts[id]?.ack || 0), Number(payload.receipt?.ack || 0), Number(payload.ack || 0)) };
    state.receipts[id] = next;
    const message = state.messages.find((m) => String(m.id) === id);
    if (message) { message.receipt = next; message.ack = Math.max(Number(message.ack || 0), Number(next.ack || 0)); render(state.messages, true); }
  }
  function onAck(payload) {
    pokeChatsList();
    const message = state.messages.find((m) => String(m.id) === String(payload.id));
    if (message && Number(payload.ack) > Number(message.ack || 0)) {
      message.ack = Number(payload.ack);
      state.receipts[String(message.id)] = { ...(state.receipts[String(message.id)] || {}), ack: Number(payload.ack) };
      render(state.messages, true);
    }
  }

  // [FAST v8.59.0] علامة خفيفة للرسائل الجديدة (بلا صوت مزعج): تُظهر شارة في
  // العنوان فقط عند وصول رسالة لم تكن ظاهرة، حتى لا يشعر المستخدم بالبطء.
  function noteNewMessages(list) {
    try {
      let fresh = 0;
      for (const message of list) {
        if (!message?.id || state.seen.has(String(message.id))) continue;
        state.seen.add(String(message.id));
        if (!message.fromMe) fresh += 1;
      }
      if (state.seen.size > 1200) state.seen.clear();
      if (!fresh || typeof document === 'undefined' || document.hidden) return;
      setNote('🟢 ' + fresh + ' رسالة جديدة وصلت الآن', 'ok');
    } catch { }
  }

  function closeStream(clearTimer) {
    state.streamGeneration += 1;
    if (state.es) { try { state.es.close(); } catch { } state.es = null; }
    if (clearTimer !== false && state.streamTimer) { clearTimeout(state.streamTimer); state.streamTimer = null; }
  }
  function stopWatchdog() { if (state.watchdog) { clearInterval(state.watchdog); state.watchdog = null; } }
  function scheduleReconnect(generation) {
    if (!state.jid || generation !== state.streamGeneration || state.streamTimer) return;
    const wait = state.reconnectDelay;
    state.reconnectDelay = Math.min(15000, Math.round(state.reconnectDelay * 1.6));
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
      if (Number(out.cursor || 0) > state.cursor) state.cursor = Number(out.cursor);
      mergeReceipts(out.receipts);
      const incoming = out.messages || [];
      if (incoming.length) {
        render(mergeLists(state.messages.filter((m) => !m.pending), incoming), true);
        markLive();
        pokeChatsList();
        // [FAST v8.59.0] الرسائل التي ظهرت توّاً فقط (لا وميض للقائمة)
        noteNewMessages(incoming);
      }
    } catch { setState('سجل فقط', 'bad'); }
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
        catch { await new Promise((r) => setTimeout(r, 1500)); continue; }
        if (generation !== state.streamGeneration) break;
        const events = out.events || [];
        for (const item of events) {
          if (item.seq) state.cursor = Math.max(state.cursor, Number(item.seq));
          if (item.type === 'message') onIncoming(item.message);
          else if (item.type === 'update') onIncoming(item.message);
          else if (item.type === 'ack') onAck(item);
          else if (item.type === 'receipt') onReceipt(item);
          else if (item.type === 'typing') setIncomingTyping(item.typing);
        }
        if (!events.length && Number(out.cursor || 0) > state.cursor) state.cursor = Number(out.cursor);
        if (events.length) markLive();
      }
    } finally { state.lpBusy = false; }
  }
  function startLongPoll() {
    if (state.lpBusy || !state.jid) return;
    setNote('🟡 المسار المباشر غير متاح — البث البديل يعمل', 'warn');
    longPollLoop(state.streamGeneration);
  }
  function startWatchdog() {
    stopWatchdog();
    if (typeof setInterval !== 'function') return;
    state.watchdog = setInterval(() => {
      if (!state.jid || document.hidden) return;
      const idle = Date.now() - (state.lastEventAt || 0);
      const open = Boolean(state.es && state.es.readyState === 1);
      // [FAST v8.59.0] الشبكة صارت أسرع: نعتبر البث ميتاً بعد 7 ثوانٍ صمت
      // بدل 12، ونسأل عن الفارق كل 2.5 ثانية بدل 4.
      if (open && idle < 7000) return;
      if (!open && idle > 2500) startLongPoll();
      if (open && idle > 9000) startLongPoll();
      if (Date.now() - (state.lastCatch || 0) < 2500) return;
      state.lastCatch = Date.now();
      catchUp();
    }, 1500);
    try { state.watchdog.unref?.(); } catch { }
  }

  function connectStream() {
    if (!state.jid) return;
    closeStream(false);
    const generation = state.streamGeneration;
    const query = new URLSearchParams({ jid: state.jid, retry: '600' });
    if (state.cursor) query.set('since', String(state.cursor));
    if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
    if (tokenOf()) query.set('token', tokenOf());
    let source = null;
    try { source = new EventSource('/api/wa/chat/stream?' + query.toString()); }
    catch { startLongPoll(); return; }
    state.es = source;
    source.onopen = () => {
      if (generation !== state.streamGeneration) return;
      state.reconnectDelay = 900;
      markLive();
      setNote('🟢 بث مباشر — الرسائل تظهر لحظياً', 'ok');
      catchUp();
    };
    source.onmessage = (event) => {
      let data = null;
      try { data = JSON.parse(event.data); } catch { return; }
      markLive();
      if (data.seq) state.cursor = Math.max(state.cursor, Number(data.seq));
      if (data.type === 'message') onIncoming(data.message);
      else if (data.type === 'update') onIncoming(data.message);
      else if (data.type === 'ack') onAck(data);
      else if (data.type === 'receipt') onReceipt(data);
      else if (data.type === 'typing') setIncomingTyping(data.typing);
      else if (data.type === 'hello' && !state.cursor && data.cursor) state.cursor = Number(data.cursor) || 0;
    };
    source.onerror = () => {
      if (generation !== state.streamGeneration) return;
      try { source.close(); } catch { }
      if (state.es === source) state.es = null;
      setState('إعادة اتصال', '');
      startLongPoll();
      scheduleReconnect(generation);
    };
  }

  function mergeLists(current, incoming) {
    const map = new Map();
    const put = (item) => {
      if (!item || !item.id) return;
      const key = String(item.id);
      const old = map.get(key);
      if (!old) { map.set(key, item); return; }
      map.set(key, {
        ...old, ...item,
        // التفاعلات و«حُذفت» تبقى حتى لو جاء السجل بلا هذه الحقول
        reactions: (Array.isArray(item.reactions) && item.reactions.length) ? item.reactions : (old.reactions || []),
        revoked: Boolean(item.revoked ?? old.revoked),
        edited: Boolean(item.edited ?? old.edited),
        originalText: item.originalText ?? old.originalText ?? null,
        editedAt: item.editedAt ?? old.editedAt ?? null,
        ack: Math.max(Number(old.ack || 0), Number(item.ack || 0)),
      });
    };
    (current || []).forEach(put);
    (incoming || []).forEach(put);
    return [...map.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
  }

  /* ─────────────────────────── التحميل والإرسال ─────────────────────────── */
  async function load(force) {
    if (!state.jid || state.loading) return;
    state.loading = true;
    if (!state.messages.length) {
      const body = el('hck-body');
      if (body) body.innerHTML = '<div class="hck-empty"><b>// INITIALIZING</b>جارٍ تحميل سجل المجموعة…</div>';
    }
    try {
      const query = new URLSearchParams({ jid: state.jid, limit: '150' });
      if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
      if (tokenOf()) query.set('token', tokenOf());
      const out = await api('/api/wa/chat/messages?' + query.toString());
      if (out.group) {
        state.name = out.group.name || state.name;
        state.phoneNumber = out.group.phoneNumber || state.phoneNumber;
        const title = q('#hck-title b');
        if (title) title.textContent = state.name || 'المحادثة';
      }
      mergeReceipts(out.receipts);
      if (Number(out.cursor || 0) > state.cursor) state.cursor = Number(out.cursor);
      const live = state.messages.slice();
      render(mergeLists(live, out.messages || []), Boolean(live.length && !force));
      if (out.group?.connected === false) { setState('غير متصل', 'bad'); setNote('⚠️ المجموعة محفوظة لكن الرقم غير متصل', 'warn'); }
    } catch (error) {
      const body = el('hck-body');
      if (body) body.innerHTML = `<div class="hck-empty"><b>⚠ فشل التحميل</b>${esc(error.message)}<br><br><button class="hck-send" id="hck-retry">إعادة المحاولة</button></div>`;
      el('hck-retry')?.addEventListener('click', () => load(true));
      setState('فشل', 'bad'); setNote('❌ ' + error.message, 'err');
    } finally { state.loading = false; }
  }

  function setReply(reply) {
    state.reply = reply || null;
    const bar = el('hck-reply');
    if (!bar) return;
    if (!state.reply) { bar.className = 'hck-reply'; const t = q('#hck-reply span'); if (t) t.textContent = ''; return; }
    bar.className = 'hck-reply on';
    const t = q('#hck-reply span');
    if (t) t.textContent = '↩ ردّ على: ' + (state.reply.preview || KIND[state.reply.type] || 'رسالة');
    el('hck-in')?.focus?.();
  }

  async function send() {
    if (state.sending || !state.jid) return;
    const input = el('hck-in');
    const text = (input?.value || '').trim();
    if (!text) return;
    try { notifyTyping(false); } catch { }   // [TYPING v8.63.0] توقّف عن «يكتب» عند الإرسال
    state.sending = true;
    const button = el('hck-send');
    if (button) button.disabled = true;
    const tempId = 'tmp-' + Date.now() + '-' + Math.random().toString(16).slice(2);
    const temp = { id: tempId, jid: state.jid, fromMe: true, type: 'text', text, ts: Date.now(), time: nowTime(), ack: 0, pending: true };
    state.messages.push(temp);
    state.pending.set(tempId, temp);
    render(state.messages, true);
    if (input) input.value = '';
    const replyId = state.reply?.id || null;
    setReply(null);
    try {
      const out = await api('/api/wa/chat/send', { jid: state.jid, phoneNumber: state.phoneNumber, text, replyTo: replyId });
      const index = state.messages.findIndex((m) => m.id === tempId);
      if (out.message) { if (index >= 0) state.messages.splice(index, 1, out.message); else state.messages.push(out.message); }
      else if (index >= 0) state.messages[index].pending = false;
      state.pending.delete(tempId);
      render(state.messages, true);
      setNote('🟢 أُرسلت — بانتظار الإيصال', 'ok');
      setTimeout(() => catchUp(), 900);
    } catch (error) {
      const index = state.messages.findIndex((m) => m.id === tempId);
      if (index >= 0) state.messages.splice(index, 1);
      state.pending.delete(tempId);
      render(state.messages, true);
      toast('تعذّر الإرسال: ' + error.message);
      setNote('❌ ' + error.message, 'err');
    } finally {
      state.sending = false;
      if (button) button.disabled = false;
    }
  }

  async function sendToTelegram(button, id) {
    if (!button || button.disabled) return;
    const old = button.textContent;
    button.disabled = true;
    button.textContent = '…';
    try {
      await api('/api/wa/chat/to-telegram', { jid: state.jid, id, phoneNumber: state.phoneNumber });
      button.textContent = '✅';
      setNote('✅ أُرسل الوسيط إلى تيليجرام', 'ok');
      setTimeout(() => { button.textContent = old; button.disabled = false; }, 2200);
    } catch (error) { button.textContent = '❌'; toast(error.message); button.disabled = false; }
  }

  function kindOfFile(file) {
    const mime = String(file.type || '').toLowerCase();
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'document';
  }
  async function uploadBlob(blob, kind, name) {
    try {
      setNote('⏳ جارٍ الإرسال…', 'warn');
      const query = new URLSearchParams({ jid: state.jid, kind, phoneNumber: state.phoneNumber || '', caption: name || '' });
      if (tokenOf()) query.set('token', tokenOf());
      const response = await fetch('/api/wa/chat/send-media?' + query.toString(), {
        method: 'POST',
        headers: { 'x-webapp-token': tokenOf(), 'content-type': blob.type || 'application/octet-stream' },
        body: blob,
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || json.error) throw Error(json.error || 'HTTP ' + response.status);
      setNote('🟢 أُرسل الوسيط', 'ok');
      setTimeout(() => catchUp(), 700);
    } catch (error) { setNote('❌ ' + error.message, 'err'); toast(error.message); }
  }
  async function uploadFile(file) {
    if (file.size > 16 * 1024 * 1024) { toast('الحجم أكبر من 16 ميجابايت'); return; }
    await uploadBlob(file, kindOfFile(file), file.name || 'ملف');
  }
  async function recordVoice(button) {
    if (state.rec) { try { state.rec.stop(); } catch { } return; }
    if (!navigator?.mediaDevices?.getUserMedia) { toast('التسجيل غير مدعوم في هذا المتصفح'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const types = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'];
      const mime = types.find((t) => { try { return window.MediaRecorder?.isTypeSupported?.(t); } catch { return false; } }) || '';
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
      recorder.onstop = async () => {
        try { stream.getTracks().forEach((t) => t.stop()); } catch { }
        if (button) { button.textContent = '🎤'; button.classList.remove('rec'); }
        state.rec = null;
        const blob = new Blob(chunks, { type: mime || 'audio/webm' });
        if (blob.size < 900) { toast('التسجيل قصير جداً'); return; }
        await uploadBlob(blob, 'ptt', 'رسالة صوتية');
      };
      state.rec = recorder;
      recorder.start();
      if (button) { button.textContent = '⏹'; button.classList.add('rec'); }
      setNote('🔴 جارٍ التسجيل… اضغط ⏹ للإرسال', 'warn');
    } catch (error) { toast('تعذّر الوصول للميكروفون: ' + error.message); }
  }

  async function selftest(show) {
    let result = null, error = null;
    try { result = await api('/api/wa/chat/selftest'); } catch (e) { error = e.message; }
    if (!show) return result;
    const lines = ['// DIAGNOSTICS · chat log + live + receipts', '─'.repeat(34)];
    if (error) lines.push('❌ ' + error);
    if (result) {
      lines.push('shared log: ' + (result.sameModule ? 'OK' : 'NO'));
      lines.push('chats: ' + (result.chats || []).length + ' · messages: ' + result.totalMessages);
      if (result.live) {
        lines.push('live: seq=' + result.live.seq + ' subs=' + result.live.subscribers + ' ring=' + result.live.size + ' attached=' + result.live.attached);
        lines.push('uid: ' + result.live.canonUid + ' aliases: ' + (result.live.aliases || []).join(','));
      }
      if (result.receipts) lines.push('receipts: status=' + result.receipts.statusUpdates + ' member=' + result.receipts.receipts + ' entries=' + result.receipts.entries);
      if (result.tap) lines.push('tap: ' + (result.tap.tapInstalled ? 'OK' : 'OFF') + ' notify=' + result.tap.types.notify + ' append=' + result.tap.types.append);
    }
    const body = el('hck-body');
    if (body) body.innerHTML = `<pre style="direction:ltr;text-align:left;white-space:pre-wrap;line-height:1.8;color:#ffb3bd;background:#08050a;border:1px solid #ff203844;border-radius:10px;padding:13px;font:11.5px ui-monospace,monospace">${esc(lines.join('\n'))}</pre>`;
    return result;
  }

  /* ───────────────────────────── الهيكل ───────────────────────────── */
  function build() {
    if (el('hck-bg')) return;
    ensureStyle();
    const bg = document.createElement('div');
    bg.id = 'hck-bg';
    bg.innerHTML = `<div class="hck-layer">
      <header class="hck-head">
        <div class="hck-av" id="hck-av">☠</div>
        <div class="hck-title"><b id="hck-title">المحادثة</b><small id="hck-sub">// SECURE_CHANNEL</small></div>
        <span class="hck-pill" id="hck-state"><i></i><span>جارٍ الاتصال</span></span>
        <button class="hck-ico" id="hck-chatopts-btn" title="خيارات المحادثة: ترجمة · سبام · صورة البروفايل">⋯</button>
        <button class="hck-ico" id="hck-settings" title="إعدادات الشخص" style="display:none">⚙</button>
        <button class="hck-ico" id="hck-test" title="فحص">🩺</button>
        <button class="hck-ico" id="hck-reload" title="تحديث">↻</button>
        <button class="hck-ico" id="hck-close" title="إغلاق">✕</button>
      </header>
      <div class="hck-tools">
        <input class="hck-find" id="hck-find" type="search" placeholder="// ابحث داخل الرسائل…">
        <button class="hck-ico" id="hck-showhidden" title="عرض/إخفاء أحداث واتساب غير المرئية (ACK · رسائل مقموعة)">👁 <span id="hck-hidden-count">0</span></button>
      </div>
      <main class="hck-body" id="hck-body"><div class="hck-empty"><b>// INITIALIZING</b>جارٍ الاتصال بالقناة…</div></main>
      <footer class="hck-foot">
        <div class="hck-reply" id="hck-reply"><span></span><button id="hck-replycancel" aria-label="إلغاء">✕</button></div>
        <div class="hck-row">
          <button class="hck-ico" id="hck-pic" title="صورة/فيديو/ملف">📎</button>
          <button class="hck-ico" id="hck-mic" title="رسالة صوتية">🎤</button>
          <textarea class="hck-in" id="hck-in" rows="1" placeholder="// اكتب رسالة… Enter للإرسال"></textarea>
          <button class="hck-send" id="hck-send">إرسال</button>
        </div>
        <input type="file" id="hck-file" accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip" style="display:none">
        <div class="hck-note" id="hck-note">🟡 يبدأ البث اللحظي عند فتح المحادثة</div>
      </footer>
    </div>`;
    document.body.appendChild(bg);
    el('hck-close').onclick = close;
    // [CHAT-OPTIONS v8.62.0] أزرار الترويسة — ربط مباشر + مستمع على الحاوية
    // حتى لو أُعيد بناء الترويسة أو أُضيف الزر بعد البناء.
    bindHeaderButton('hck-chatopts-btn', () => openChatOptions());
    bindHeaderButton('hck-settings', () => {
      if (state.kind === 'group') openGroupProfile();
      else openChatOptions();
    });
    // [GROUP-PROFILE v8.59.0] الضغط على الاسم أو على الصورة فوق «الهيك» يفتح
    // بروفايل المجموعة وخياراتها (وفي الفردي يفتح إعدادات الشخص).
    el('hck-title').onclick = () => {
      if (state.kind === 'direct') { if (window.ChatsUI && window.ChatsUI.openSettings) window.ChatsUI.openSettings(state.jid); }
      else openGroupProfile();
    };
    el('hck-av').onclick = () => {
      if (state.kind === 'direct') { if (window.ChatsUI && window.ChatsUI.openSettings) window.ChatsUI.openSettings(state.jid); }
      else openGroupProfile();
    };
    el('hck-reload').onclick = () => load(true);
    el('hck-test').onclick = () => selftest(true);
    el('hck-replycancel').onclick = () => setReply(null);
    el('hck-send').onclick = send;
    el('hck-pic').onclick = () => el('hck-file')?.click?.();
    el('hck-file').onchange = (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) uploadFile(file);
    };
    el('hck-mic').onclick = () => recordVoice(el('hck-mic'));
    el('hck-find').oninput = (event) => { state.filter = event.target.value.trim().toLowerCase(); render(state.messages, true); };
    // [EMPTY-BUBBLE v8.94.1] مفتاح إظهار الأحداث المخفية
    el('hck-showhidden') && (el('hck-showhidden').onclick = () => {
      state.showSilent = state.showSilent !== true;
      el('hck-showhidden').classList.toggle('on', state.showSilent);
      render(state.messages, true);
    });
    el('hck-in').addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } });
    el('hck-in').addEventListener('input', () => {
      const node = el('hck-in');
      if (!node) return;
      node.style.height = 'auto';
      node.style.height = Math.min(120, node.scrollHeight) + 'px';
      // [TYPING v8.63.0] إبلاغ واتساب أنك تكتب ⇒ يظهر «يكتب…» للطرف الآخر
      notifyTyping(String(node.value || '').trim().length > 0);
    });
    el('hck-in').addEventListener('blur', () => notifyTyping(false));
    try {
      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        const groupSheet = el('hck-group');
        if (groupSheet?.classList?.contains('open')) { event.preventDefault(); closeGroupSheet(); return; }
        const sheet = el('hck-member');
        if (sheet?.classList?.contains('open')) { event.preventDefault(); closeMemberSheet(); }
        else if (el('hck-bg')) { event.preventDefault(); close(); }
      }, true);
    } catch { }
  }

  // [GROUP-PROFILE v8.59.0] صورة المجموعة (أو الشخص) في الرأس فوق «الهيك».
  // الجمجمة تبقى احتياطاً فقط عند غياب الصورة أو فشل تحميلها.
  function paintAvatar(isDirect) {
    const avatar = el('hck-av');
    if (!avatar) return;
    const jid = state.jid;
    const key = (isDirect ? 'dm:' : 'group:') + jid;
    if (state.avatarKey === key) return;
    state.avatarKey = key;
    avatar.textContent = '☠';
    const pic = (isDirect ? '/api/wa/chats/pic?jid=' : '/api/wa/chat/group/pic?jid=') + encodeURIComponent(jid) +
      '&token=' + encodeURIComponent(tokenOf()) + '&v=' + Date.now() + (state.phoneNumber ? '&phoneNumber=' + encodeURIComponent(state.phoneNumber) : '');
    if (typeof Image !== 'function') return;
    const image = new Image();
    image.alt = 'بروفايل';
    image.onload = () => { try { if (state.jid === jid) { avatar.textContent = ''; avatar.appendChild(image); } } catch { } };
    image.onerror = () => { try { if (state.jid === jid) avatar.textContent = '☠'; } catch { } };
    image.src = pic;
  }

  function open(first = {}, nameArg, phoneArg) {
    // [GROUP-CHAT-CONTRACT] يقبل {jid,name,phoneNumber} والشكل الموضعي القديم
    const options = (first && typeof first === 'object') ? first : { jid: first, name: nameArg, phoneNumber: phoneArg };
    const { jid, name, phoneNumber } = options;
    const rawJid = String(jid || '');
    // [CHATS v8.59.1] @lid = محادثة فردية أيضاً (شكل شائع للمرسلين الجدد)
    const isDirect = /@s\.whatsapp\.net$/i.test(rawJid) || /@lid$/i.test(rawJid);
    if (!isDirect && !rawJid.endsWith('@g.us')) return;
    ensureStyle();
    build();
    closeMemberSheet();
    state.jid = String(jid);
    state.kind = isDirect ? 'direct' : 'group';
    state.name = String(name || jid);
    state.phoneNumber = String(phoneNumber || '');
    state.messages = [];
    state.receipts = {};
    state.filter = '';
    state.cursor = 0;
    state.lastEventAt = Date.now();
    state.pending.clear();
    const title = q('#hck-title b');
    if (title) title.textContent = state.name || 'المحادثة';
    const sub = el('hck-sub');
    const number = String(state.jid).split('@')[0] || '';
    if (sub) sub.textContent = (isDirect ? '// DM · +' + number : '// ' + state.jid) + (state.phoneNumber && !isDirect ? ' · +' + state.phoneNumber : '');
    paintAvatar(isDirect);
    const settingsBtn = el('hck-settings');
    if (settingsBtn) settingsBtn.style.display = isDirect ? '' : 'none';
    const find = el('hck-find');
    if (find) find.value = '';
    el('hck-bg')?.classList?.add?.('open');
    setState('جارٍ الاتصال', '');
    setNote('🟡 جارٍ تحميل السجل…');
    load(true);
    connectStream();
    startWatchdog();
    try { document.addEventListener('visibilitychange', () => { if (!document.hidden && state.jid) catchUp(); }); } catch { }
    try { window.addEventListener('online', () => { if (state.jid) catchUp(); }); } catch { }
  }

  function close() {
    try { notifyTyping(false); } catch { }
    el('hck-bg')?.remove?.();
    closeMemberSheet();
    closeStream(true);
    stopWatchdog();
    state.lpBusy = false;
    try { if (state.rec?.state === 'recording') state.rec.stop(); } catch { }
    state.rec = null;
    state.jid = '';
    state.kind = 'group';
    state.messages = [];
    state.pending.clear();
    state.avatarKey = '';
    state.groupProfile = null;
    state.seen.clear();
    closeReactionSheet();
  }

  window.ChatUI = {
    open, close, load, openMemberSheet, openGroupProfile, openChatOptions,
    react: (message, emoji) => (emoji ? sendReaction(message, emoji) : openReactionSheet(message)),
    setFilter: (value) => { state.filter = String(value || '').toLowerCase(); render(state.messages, true); },
  };
})();
