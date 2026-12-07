/* group-chat-web.js — [HACKER-UI v8.58.0] نفس الواجهة تخدم المجموعة والمحادثة الفردية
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
  #hck-member{position:fixed;inset:0;z-index:10030;display:none;direction:rtl;color:var(--bone);overflow:hidden;
    background:#04060a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Tahoma,Arial,sans-serif}
  #hck-member.open{display:block;animation:hck-fade .2s ease-out}
  @keyframes hck-fade{from{opacity:0}to{opacity:1}}
  #hck-member::before{content:"";position:absolute;inset:0;background-image:url(${BG_IMAGE});background-size:cover;
    background-position:center;opacity:.5;filter:saturate(1.4) contrast(1.2)}
  #hck-member::after{content:"";position:absolute;inset:0;
    background:radial-gradient(120% 80% at 50% 0%,rgba(255,32,56,.22),transparent 60%),linear-gradient(180deg,rgba(4,4,8,.9),rgba(6,2,6,.97)),
      repeating-linear-gradient(180deg,rgba(255,32,56,.05) 0 1px,transparent 1px 3px)}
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

  function bubble(m) {
    const mine = m.fromMe ? ' me' : '';
    const kind = m.type && m.type !== 'text' ? `<div class="hck-kind">◈ ${esc(labelOf(m))}${m.seconds ? ' · ' + esc(m.seconds) + 'ث' : ''}</div>` : '';
    const reply = m.replyTo ? `<div class="hck-rep">↩ ${esc(m.replyPreview || m.replyTo)}</div>` : '';
    const text = m.text ? `<div class="hck-txt">${esc(m.text)}</div>` : '';
    const who = !m.fromMe && m.name
      ? `<div class="hck-who" data-member="${esc(m.id)}" title="اضغط لفتح بطاقة العضو">◤ ${esc(m.name)}</div>`
      : '';
    const dl = (!m.fromMe && (m.hasMedia || m.type === 'document')) ? `<button class="hck-dl" data-dl="${esc(m.id)}">⇩ تيليجرام</button>` : '';
    return `<article class="hck-msg${mine}${m.pending ? ' pending' : ''}" data-id="${esc(m.id)}" data-preview="${esc((m.text || labelOf(m) || '').slice(0, 110))}">
      ${who}${reply}${kind}${text}${mediaBlock(m)}
      <div class="hck-meta"><span>${esc(m.time || nowTime())}</span>${dl}${ticksFor(m)}</div>
    </article>`;
  }

  /* ───────────────────────────── العرض ───────────────────────────── */
  function visible() {
    const needle = String(state.filter || '').toLowerCase();
    if (!needle) return state.messages;
    return state.messages.filter((m) => [m.text, m.name, m.type, m.fileName].filter(Boolean).join(' ').toLowerCase().includes(needle));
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

  function wireMessage(node, message) {
    longPress(node, message);
    node.onclick = (event) => {
      if (node.dataset.skip) return;
      if (event.target.closest?.('[data-media]') || event.target.closest?.('[data-dl]')) return;
      setReply({ id: message.id, preview: node.dataset.preview, type: message.type });
    };
    node.querySelectorAll('[data-member]').forEach((label) => label.addEventListener('click', (event) => {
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
  function memberShell(inner) {
    let bg = el('hck-member');
    if (!bg) {
      bg = document.createElement('div');
      bg.id = 'hck-member';
      document.body.appendChild(bg);
    }
    bg.innerHTML = `<div class="hm-shell">
      <div class="hm-top"><button class="hm-x" id="hm-close" aria-label="إغلاق">✕</button>
        <div class="hm-tag">// MEMBER_INTEL · WhatsApp</div><span style="font-size:15px">◈</span></div>
      <div class="hm-scroll" id="hm-scroll">${inner}</div>
      <div class="hm-acts" id="hm-acts"></div>
    </div>`;
    bg.className = 'open';
    el('hm-close')?.addEventListener('click', closeMemberSheet);
    return bg;
  }
  function closeMemberSheet() { state.memberRequest += 1; const bg = el('hck-member'); if (bg) bg.className = ''; }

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
  function sheetMsg(text, kind) {
    const node = el('hm-msg');
    if (!node) return;
    node.className = 'hm-msg on ' + (kind === 'err' ? 'err' : 'ok');
    node.textContent = text;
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
  function onIncoming(message) {
    if (!message || !message.id) return;
    if (message.jid && String(message.jid) !== state.jid) return;
    markLive();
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
      const better = Number(message.ts || 0) >= Number(current.ts || 0);
      state.messages.splice(index, 1, { ...current, ...message, ack: Math.max(Number(current.ack || 0), Number(message.ack || 0)) });
      if (better) render(state.messages, true);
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
    const message = state.messages.find((m) => String(m.id) === String(payload.id));
    if (message && Number(payload.ack) > Number(message.ack || 0)) {
      message.ack = Number(payload.ack);
      state.receipts[String(message.id)] = { ...(state.receipts[String(message.id)] || {}), ack: Number(payload.ack) };
      render(state.messages, true);
    }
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
      if (incoming.length) { render(mergeLists(state.messages.filter((m) => !m.pending), incoming), true); markLive(); }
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
          else if (item.type === 'ack') onAck(item);
          else if (item.type === 'receipt') onReceipt(item);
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
      if (open && idle < 12000) return;
      if (!open && idle > 4500) startLongPoll();
      if (open && idle > 16000) startLongPoll();
      if (Date.now() - (state.lastCatch || 0) < 4000) return;
      state.lastCatch = Date.now();
      catchUp();
    }, 2200);
    try { state.watchdog.unref?.(); } catch { }
  }

  function connectStream() {
    if (!state.jid) return;
    closeStream(false);
    const generation = state.streamGeneration;
    const query = new URLSearchParams({ jid: state.jid, retry: '1200' });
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
      else if (data.type === 'ack') onAck(data);
      else if (data.type === 'receipt') onReceipt(data);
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
      map.set(key, { ...old, ...item, ack: Math.max(Number(old.ack || 0), Number(item.ack || 0)) });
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
        <button class="hck-ico" id="hck-settings" title="إعدادات الشخص" style="display:none">⚙</button>
        <button class="hck-ico" id="hck-test" title="فحص">🩺</button>
        <button class="hck-ico" id="hck-reload" title="تحديث">↻</button>
        <button class="hck-ico" id="hck-close" title="إغلاق">✕</button>
      </header>
      <div class="hck-tools">
        <input class="hck-find" id="hck-find" type="search" placeholder="// ابحث داخل الرسائل…">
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
    el('hck-settings').onclick = () => { if (window.ChatsUI && window.ChatsUI.openSettings) window.ChatsUI.openSettings(state.jid); };
    el('hck-title').onclick = () => { if (state.kind === 'direct' && window.ChatsUI && window.ChatsUI.openSettings) window.ChatsUI.openSettings(state.jid); };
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
    el('hck-in').addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } });
    el('hck-in').addEventListener('input', () => {
      const node = el('hck-in');
      if (!node) return;
      node.style.height = 'auto';
      node.style.height = Math.min(120, node.scrollHeight) + 'px';
    });
    try {
      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        const sheet = el('hck-member');
        if (sheet?.classList?.contains('open')) { event.preventDefault(); closeMemberSheet(); }
        else if (el('hck-bg')) { event.preventDefault(); close(); }
      }, true);
    } catch { }
  }

  function open(first = {}, nameArg, phoneArg) {
    // [GROUP-CHAT-CONTRACT] يقبل {jid,name,phoneNumber} والشكل الموضعي القديم
    const options = (first && typeof first === 'object') ? first : { jid: first, name: nameArg, phoneNumber: phoneArg };
    const { jid, name, phoneNumber } = options;
    const rawJid = String(jid || '');
    const isDirect = /@s\.whatsapp\.net$/i.test(rawJid);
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
    const avatar = el('hck-av');
    if (avatar) {
      if (isDirect) {
        const pic = '/api/wa/chats/pic?jid=' + encodeURIComponent(state.jid) + '&token=' + encodeURIComponent(tokenOf()) + '&v=' + Date.now();
        avatar.textContent = '☠';
        if (typeof Image === 'function') {
          const profileImg = new Image();
          profileImg.alt = 'بروفايل';
          profileImg.onload = () => { try { avatar.textContent = ''; avatar.appendChild(profileImg); } catch { } };
          profileImg.src = pic;
        }
      } else { avatar.textContent = '☠'; }
    }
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
  }

  window.ChatUI = { open, close, load, openMemberSheet, setFilter: (value) => { state.filter = String(value || '').toLowerCase(); render(state.messages, true); } };
})();
