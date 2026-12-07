/* group-chat-web.js — سجل نصي للمجموعة، الرد على رسالة، وبطاقة العضو */
(function () {
  'use strict';
  if (window.ChatUI) return;

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const token = () => new URLSearchParams(location.search).get('token') || localStorage.getItem('fw_token') || '';
  const api = async (path, options = {}) => {
    const headers = { 'x-webapp-token': token(), ...(options.headers || {}) };
    const response = await fetch(path, { ...options, headers });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.error) throw Error(json.error || `HTTP ${response.status}`);
    return json;
  };

  const state = {
    jid: '', name: '', phoneNumber: '', messages: [], filter: '', reply: null,
    stream: null, sending: false, memberRequest: 0,
  };

  function close() {
    try { state.stream?.close(); } catch {}
    state.stream = null;
    document.getElementById('gcw-bg')?.remove();
    document.getElementById('gcw-member-bg')?.remove();
  }

  function shell() {
    close();
    const bg = document.createElement('div');
    bg.id = 'gcw-bg';
    bg.dir = 'rtl';
    bg.innerHTML = `<style>
      #gcw-bg{position:fixed;inset:0;z-index:9998;display:flex;flex-direction:column;background:#07101d;color:#edf5ff;font-family:system-ui,sans-serif}#gcw-head{display:flex;align-items:center;gap:10px;padding:14px;border-bottom:1px solid #203149;background:#0d1a2d}#gcw-head .title{flex:1;min-width:0}#gcw-head b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#gcw-head small{display:block;margin-top:3px;color:#9db1ca}#gcw-close,#gcw-send{border:0;border-radius:10px;padding:9px 13px;background:#ffffff14;color:inherit;cursor:pointer}#gcw-body{flex:1;overflow:auto;padding:16px;display:flex;flex-direction:column;gap:8px;background:#07101d}#gcw-empty{text-align:center;color:#93a7c0;padding:44px 12px;line-height:1.8}.gcw-msg{max-width:min(82%,650px);align-self:flex-start;padding:9px 11px;border:1px solid #20344e;border-radius:14px 14px 14px 5px;background:#14263d;cursor:pointer;line-height:1.55;word-break:break-word}.gcw-msg.me{align-self:flex-end;border-color:#16654f;background:#0c4c3a;border-radius:14px 14px 5px 14px}.gcw-msg:hover{border-color:#38bdf8}.gcw-who{font-size:11px;color:#67e8f9;font-weight:800;margin-bottom:3px}.gcw-msg.me .gcw-who{color:#a7f3d0}.gcw-text{white-space:pre-wrap}.gcw-meta{display:block;margin-top:6px;color:#91a7c4;font-size:10px;direction:ltr}.gcw-reply{margin-bottom:6px;padding:5px 8px;border-right:3px solid #38bdf8;color:#a9bfd8;background:#071321aa;border-radius:8px;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gcw-foot{border-top:1px solid #203149;background:#0d1a2d;padding:10px}.gcw-replybar{display:none;gap:8px;align-items:center;margin-bottom:8px;padding:7px 9px;border-radius:9px;background:#08243a;color:#c5d9ee;font-size:12px}.gcw-replybar.on{display:flex}.gcw-replybar span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gcw-replybar button{border:0;background:#ffffff14;color:inherit;border-radius:7px;padding:4px 8px}.gcw-row{display:flex;gap:7px;align-items:flex-end}.gcw-input{flex:1;min-height:42px;max-height:130px;resize:none;border:1px solid #29415f;border-radius:12px;background:#071321;color:inherit;padding:10px;font:inherit}.gcw-note{margin-top:6px;text-align:center;color:#8ca3bf;font-size:11px;min-height:16px}.gcw-member{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:15px;background:#020617bb}.gcw-member-card{width:min(430px,100%);max-height:90vh;overflow:auto;border-radius:18px;padding:17px;background:#13253b;color:#eef6ff;border:1px solid #ffffff22}.gcw-member-card h3{margin:0 0 6px}.gcw-member-card p{color:#b9cbe0;font-size:12px;line-height:1.7}.gcw-actions{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px}.gcw-actions button{border:1px solid #ffffff20;border-radius:10px;background:#ffffff10;color:inherit;padding:9px;cursor:pointer}.gcw-actions button.danger{color:#fecaca;border-color:#f8717155}.gcw-actions button:disabled{opacity:.5}
    </style><header id="gcw-head"><div class="title"><b>${esc(state.name || state.jid)}</b><small>${esc(state.jid)} · سجل نصي</small></div><button id="gcw-close" type="button">✕</button></header><main id="gcw-body"><div id="gcw-empty">جارٍ تحميل السجل…</div></main><footer class="gcw-foot"><div id="gcw-replybar" class="gcw-replybar"><span></span><button id="gcw-reply-cancel" type="button">✕</button></div><div class="gcw-row"><textarea id="gcw-input" class="gcw-input" rows="1" placeholder="اكتب رسالة… Enter للإرسال"></textarea><button id="gcw-send" type="button">إرسال</button></div><div id="gcw-note" class="gcw-note"></div></footer>`;
    document.body.appendChild(bg);
    document.getElementById('gcw-close').onclick = close;
    document.getElementById('gcw-send').onclick = send;
    document.getElementById('gcw-reply-cancel').onclick = () => setReply(null);
    document.getElementById('gcw-input').addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } });
    return bg;
  }

  function textOf(message) {
    const text = String(message?.text || '').trim();
    return text;
  }

  function visibleMessages() {
    const q = state.filter.trim().toLocaleLowerCase();
    return state.messages.filter((message) => {
      const text = textOf(message);
      return text && (!q || text.toLocaleLowerCase().includes(q));
    });
  }

  function renderMessages() {
    const body = document.getElementById('gcw-body');
    if (!body) return;
    const list = visibleMessages();
    if (!list.length) {
      body.innerHTML = '<div id="gcw-empty">لا توجد رسائل نصية مسجلة لهذه المجموعة.</div>';
      return;
    }
    body.innerHTML = list.map((message) => {
      const reply = message.replyTo ? `<div class="gcw-reply">↩ ${esc(message.replyPreview || message.replyTo)}</div>` : '';
      const ack = message.fromMe ? (Number(message.ack) >= 3 ? '✓✓' : '✓') : '';
      return `<article class="gcw-msg ${message.fromMe ? 'me' : ''}" data-id="${esc(message.id)}" data-preview="${esc(textOf(message).slice(0, 120))}"><div class="gcw-who">${esc(message.fromMe ? 'أنت' : (message.name || 'عضو'))}</div>${reply}<div class="gcw-text">${esc(textOf(message))}</div><span class="gcw-meta">${esc(message.time || '')} ${ack}</span></article>`;
    }).join('');
    body.querySelectorAll('.gcw-msg').forEach((node) => node.addEventListener('click', () => setReply({ id: node.dataset.id, preview: node.dataset.preview })));
    body.scrollTop = body.scrollHeight;
  }

  function setReply(message) {
    state.reply = message;
    const bar = document.getElementById('gcw-replybar');
    if (!bar) return;
    bar.classList.toggle('on', Boolean(message));
    bar.querySelector('span').textContent = message ? '↩ ردّ على: ' + message.preview : '';
    if (message) document.getElementById('gcw-input')?.focus();
  }

  function note(text, kind = '') {
    const node = document.getElementById('gcw-note');
    if (node) { node.textContent = text; node.className = 'gcw-note ' + kind; }
  }

  async function load() {
    try {
      const query = new URLSearchParams({ jid: state.jid, limit: '100' });
      if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
      const result = await api('/api/wa/chat/messages?' + query.toString());
      state.name = result.group?.name || state.name;
      state.phoneNumber = result.group?.phoneNumber || state.phoneNumber;
      state.messages = (result.messages || []).filter((message) => textOf(message));
      const title = document.querySelector('#gcw-head .title b');
      if (title) title.textContent = state.name || state.jid;
      renderMessages();
      note(result.group?.connected ? 'متصل' : 'السجل المحلي — واتساب غير متصل', result.group?.connected ? 'ok' : '');
      stream();
    } catch (error) { note('❌ ' + error.message, 'err'); }
  }

  function stream() {
    try { state.stream?.close(); } catch {}
    const query = new URLSearchParams({ jid: state.jid });
    if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
    if (token()) query.set('token', token());
    const source = new EventSource('/api/wa/chat/stream?' + query.toString());
    state.stream = source;
    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === 'message' && payload.message && textOf(payload.message)) {
          const incoming = payload.message;
          const index = state.messages.findIndex((item) => item.id === incoming.id);
          if (index >= 0) state.messages[index] = { ...state.messages[index], ...incoming };
          else state.messages.push(incoming);
          state.messages = state.messages.slice(-150);
          renderMessages();
        } else if (payload.type === 'ack') {
          const message = state.messages.find((item) => item.id === payload.id);
          if (message) { message.ack = payload.ack; renderMessages(); }
        }
      } catch {}
    };
    source.onerror = () => note('السجل يعمل دون بث حي حالياً', 'warn');
  }

  async function send() {
    if (state.sending) return;
    const input = document.getElementById('gcw-input');
    const text = input?.value.trim() || '';
    if (!text) return;
    state.sending = true;
    document.getElementById('gcw-send').disabled = true;
    try {
      const result = await api('/api/wa/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jid: state.jid, phoneNumber: state.phoneNumber, text, replyTo: state.reply?.id || '' }) });
      input.value = '';
      setReply(null);
      if (result.message && textOf(result.message)) state.messages.push(result.message);
      renderMessages();
      note('تم الإرسال ✓', 'ok');
    } catch (error) { note('❌ ' + error.message, 'err'); }
    finally { state.sending = false; document.getElementById('gcw-send').disabled = false; }
  }

  async function member(id, hintName) {
    const request = ++state.memberRequest;
    const layer = document.createElement('div');
    layer.id = 'gcw-member-bg'; layer.className = 'gcw-member'; layer.innerHTML = '<div class="gcw-member-card">جارٍ تحميل بطاقة العضو…</div>';
    document.body.appendChild(layer);
    try {
      const query = new URLSearchParams({ jid: state.jid, id, name: hintName || '' });
      if (state.phoneNumber) query.set('phoneNumber', state.phoneNumber);
      const card = await api('/api/wa/chat/member?' + query.toString());
      if (request !== state.memberRequest) return;
      layer.querySelector('.gcw-member-card').innerHTML = `<button id="gcw-member-x" type="button">✕</button><h3>${esc(card.name || hintName || id)}</h3><p>المعرّف: ${esc(id)}<br>الدور: ${card.isAdmin ? 'مشرف' : 'عضو'}${card.isBot ? '<br>حساب بوت' : ''}</p><div class="gcw-actions"><button data-action="promote">ترقية لمشرف</button><button data-action="demote">تنزيل من الإشراف</button><button data-action="copy-name">نسخ الاسم</button><button data-action="kick" class="danger">طرد العضو</button></div>`;
      layer.querySelector('#gcw-member-x').onclick = () => layer.remove();
      layer.querySelectorAll('[data-action]').forEach((button) => button.onclick = () => memberAction(layer, card, button.dataset.action));
    } catch (error) { layer.querySelector('.gcw-member-card').textContent = '❌ ' + error.message; }
  }

  async function memberAction(layer, card, action) {
    const button = layer.querySelector(`[data-action="${action}"]`);
    if (button) button.disabled = true;
    try {
      const result = await api('/api/wa/chat/member/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jid: state.jid, id: card.id, phoneNumber: state.phoneNumber, action }) });
      note(result.message || 'تم التنفيذ ✓', 'ok');
      if (action === 'kick') layer.remove();
    } catch (error) { note('❌ ' + error.message, 'err'); }
    finally { if (button) button.disabled = false; }
  }

  window.ChatUI = {
    // يقبل الشكل الكائني ({jid,name,phoneNumber}) والشكل الموضعي القديم
    // (jid, name, phoneNumber) حتى لا يتعطّل الزر مرة أخرى.
    open(first = {}, nameArg, phoneArg) {
      const options = (first && typeof first === 'object') ? first : { jid: first, name: nameArg, phoneNumber: phoneArg };
      const { jid, name, phoneNumber } = options;
      if (!String(jid || '').endsWith('@g.us')) return;
      state.jid = String(jid); state.name = String(name || jid); state.phoneNumber = String(phoneNumber || ''); state.messages = []; state.reply = null;
      shell(); load();
    },
    close,
    setFilter(value) { state.filter = String(value || ''); renderMessages(); },
    openMember: member,
  };
})();
