/* chats-web.js — [CHATS v8.59.1] قسم «الشات»: كل من راسلك على واتساب
   قائمة بطابع هاكر (أحمر/أخضر) بصور بروفايل، بحث، إضافة برقم، وإعدادات لكل شخص
   (تغيير الاسم، تنزيل صورة البروفايل، إخفاء، فتح المحادثة). */
(function () {
  'use strict';
  if (window.ChatsUI) return;

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tokenOf = () => {
    try { return new URLSearchParams(location.search).get('token') || localStorage.getItem('fw_token') || window.TOKEN || ''; }
    catch { return window.TOKEN || ''; }
  };
  let root = null;
  let state = { chats: [], filter: '', busy: false, message: '', refreshing: false, lastRefresh: 0 };

  // [CHATS v8.59.1] سبب «أضغط إضافة ولا يصير شي»: نافذة الإضافة/الإعدادات تُلحق
  // بـdocument.body لا بجذر التبويب، وكان el() يبحث داخل الجذر فقط ⇒ كل عناصر
  // النافذة (الرقم، الاسم، زر الإضافة) تُقرأ فارغة والزر لا يجد مستمعاً.
  const el = (id) => {
    try {
      const sheet = document.getElementById('ch-sheet');
      const inSheet = sheet && sheet.querySelector ? sheet.querySelector('#' + id) : null;
      if (inSheet) return inSheet;
    } catch { }
    return root ? root.querySelector('#' + id) : null;
  };
  const val = (id) => el(id)?.value || '';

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

  function toast(message) {
    const fn = window.toast;
    if (typeof fn === 'function') fn(message);
    else if (message) state.message = message;
  }

  function timeOf(ts) {
    if (!ts) return '';
    const date = new Date(Number(ts));
    const today = new Date();
    const sameDay = date.toDateString() === today.toDateString();
    try {
      return sameDay
        ? date.toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' })
        : date.toLocaleDateString('ar', { day: '2-digit', month: 'short' });
    } catch { return ''; }
  }

  const PIC = (jid) => `/api/wa/chats/pic?jid=${encodeURIComponent(jid)}&token=${encodeURIComponent(tokenOf())}`;
  const initial = (name, number) => esc(String(name || number || '?').replace(/^\+/, '').trim().charAt(0) || '?');

  function row(chat) {
    const who = chat.customName ? 'مُسمّى' : (chat.pushName ? 'اسم واتساب' : (chat.manual ? 'مضاف يدوياً' : 'غير مسمّى'));
    const preview = chat.preview ? (chat.fromMe ? 'أنت: ' + chat.preview : chat.preview) : 'لا رسائل بعد — ابدأ المحادثة';
    return `<article class="ch-row" data-jid="${esc(chat.jid)}">
      <div class="ch-av">
        <img src="${esc(PIC(chat.jid))}" alt="" loading="lazy" onerror="this.style.display='none';this.parentNode.classList.add('noimg')">
        <span class="ch-initial">${initial(chat.name, chat.number)}</span>
        ${chat.hasLiveSocket ? '<i class="ch-dot" title="السوكت متاح"></i>' : ''}
      </div>
      <div class="ch-main">
        <div class="ch-top"><b>${esc(chat.name)}</b><span class="ch-time">${esc(timeOf(chat.lastTs))}</span></div>
        <div class="ch-num">+${esc(chat.number || '')}</div>
        <div class="ch-prev">${esc(preview)}</div>
      </div>
      <div class="ch-side">
        ${chat.count ? `<span class="ch-count" title="عدد الرسائل المسجلة">${esc(chat.count)}</span>` : ''}
        <button class="ch-gear" data-gear="${esc(chat.jid)}" title="إعدادات الشخص">⚙</button>
      </div>
    </article>`;
  }

  function listHTML() {
    const needle = String(state.filter || '').toLowerCase();
    const rows = state.chats.filter((chat) => !needle
      || String(chat.name || '').toLowerCase().includes(needle)
      || String(chat.number || '').includes(needle)
      || String(chat.preview || '').toLowerCase().includes(needle));
    if (!rows.length) {
      return `<div class="ch-empty">${state.chats.length
        ? '<b>∅ لا نتائج</b>جرّب بحثاً آخر.'
        : '<b>// لا محادثات بعد</b>أي شخص يراسلك سيظهر هنا تلقائياً.<br>ويمكنك إضافة شخص برقمه من الزر أعلى.'}</div>`;
    }
    return rows.map(row).join('');
  }

  const CSS = `
  .ch-wrap{display:grid;gap:12px;padding-bottom:26px}
  .ch-head{display:flex;align-items:center;gap:10px;padding:15px 16px;border:1px solid #ff203833;border-radius:18px;
    background:linear-gradient(135deg,rgba(30,4,12,.95),rgba(6,4,8,.95));box-shadow:0 16px 40px #00000066}
  .ch-head .skull{width:46px;height:46px;flex:none;display:grid;place-items:center;font-size:23px;border-radius:12px;
    background:radial-gradient(circle at 30% 20%,#ff2038,#32040d 70%);border:1px solid #ff203866;box-shadow:0 0 20px #ff203855}
  .ch-head .tt{flex:1;min-width:0}
  .ch-head b{display:block;font-size:16px;color:#ffe3e7;text-shadow:0 0 14px #ff203888}
  .ch-head small{display:block;margin-top:3px;font-family:ui-monospace,monospace;font-size:10.5px;color:#ff8b99;direction:ltr;text-align:right}
  .ch-add{border:1px solid #8bff3d55;background:#0a1805;color:#a9ff7a;border-radius:10px;padding:10px 13px;
    font:inherit;font-size:12px;font-weight:900;cursor:pointer;white-space:nowrap}
  .ch-add:hover{background:#12290a}
  .ch-tools{display:flex;gap:8px}
  .ch-find{flex:1;min-width:0;padding:10px 12px;border-radius:10px;border:1px solid #ff203830;background:#08050a;
    color:#f4ece8;font:inherit;font-size:12.5px;font-family:ui-monospace,monospace;outline:none}
  .ch-find:focus{border-color:#ff2038aa;box-shadow:0 0 0 3px #ff20381f}
  .ch-list{display:grid;gap:8px}
  .ch-row{display:flex;align-items:center;gap:11px;padding:11px 12px;border-radius:14px;cursor:pointer;
    border:1px solid #ff203826;border-right:3px solid #ff203866;background:linear-gradient(150deg,rgba(26,4,11,.92),rgba(8,5,9,.94));
    transition:border-color .14s,transform .12s,background .14s}
  .ch-row:hover{border-color:#ff2038aa;transform:translateX(-2px);background:linear-gradient(150deg,rgba(44,6,17,.95),rgba(10,5,10,.96))}
  .ch-av{position:relative;width:50px;height:50px;flex:none;border-radius:14px;overflow:hidden;display:grid;place-items:center;
    background:radial-gradient(circle at 30% 20%,#3a0510,#0b0709);border:1px solid #ff203855}
  .ch-av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
  .ch-av .ch-initial{font-size:20px;font-weight:900;color:#ffb3bd}
  .ch-av img + .ch-initial{opacity:0}
  .ch-av.noimg img{display:none}.ch-av.noimg .ch-initial{opacity:1}
  .ch-dot{position:absolute;left:3px;bottom:3px;width:9px;height:9px;border-radius:50%;background:#8bff3d;
    box-shadow:0 0 8px #8bff3d;border:1px solid #04120a}
  .ch-main{flex:1;min-width:0}
  .ch-top{display:flex;align-items:baseline;gap:8px}
  .ch-top b{flex:1;min-width:0;font-size:14px;color:#ffe9ec;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .ch-time{font-family:ui-monospace,monospace;font-size:10px;color:#8f7077;white-space:nowrap}
  .ch-num{font-family:ui-monospace,monospace;font-size:10.5px;color:#ff8b99;direction:ltr;text-align:right;margin-top:2px}
  .ch-prev{margin-top:3px;font-size:11.5px;color:#b0939a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .ch-side{display:flex;flex-direction:column;align-items:center;gap:6px;flex:none}
  .ch-count{min-width:20px;padding:1px 6px;border-radius:999px;background:#ff203826;color:#ff9aa6;
    font-family:ui-monospace,monospace;font-size:10px;text-align:center}
  .ch-gear{width:32px;height:32px;border-radius:9px;border:1px solid #ff203833;background:#14040988;color:#ffd9de;
    font-size:14px;cursor:pointer}
  .ch-gear:hover{background:#2a0710;border-color:#ff203880;transform:rotate(35deg)}
  .ch-empty{text-align:center;color:#b58f96;padding:48px 16px;font-size:12.5px;line-height:2;
    border:1px dashed #ff203833;border-radius:16px;background:#08050a66}
  .ch-empty b{display:block;font-size:16px;color:#ffd6dc;margin-bottom:6px;text-shadow:0 0 16px #ff203888}

  /* نافذة (إضافة / إعدادات) */
  .ch-sheet{position:fixed;inset:0;z-index:10040;display:none;align-items:center;justify-content:center;padding:14px;
    background:#000000cc;backdrop-filter:blur(6px);direction:rtl}
  .ch-sheet.open{display:flex;animation:chfade .16s ease-out}
  @keyframes chfade{from{opacity:0}to{opacity:1}}
  .ch-card{width:min(460px,100%);max-height:92vh;overflow:auto;border-radius:18px;padding:16px;
    border:1px solid #ff203855;background:linear-gradient(165deg,#1b0410,#0a060c);color:#f4ece8;
    box-shadow:0 26px 70px #000000cc}
  .ch-card h3{margin:0 0 4px;font-size:15px;color:#ffe3e7}
  .ch-card .sub{margin:0 0 12px;font-size:11px;color:#ff8b99;font-family:ui-monospace,monospace;direction:ltr;text-align:right}
  .ch-field{display:block;margin-bottom:10px}
  .ch-field span{display:block;margin-bottom:5px;font-size:11.5px;color:#e2cfd3}
  .ch-field input{width:100%;box-sizing:border-box;padding:10px;border-radius:10px;border:1px solid #ff20383d;
    background:#070509;color:#f6efec;font:inherit;font-size:13px;outline:none}
  .ch-field input:focus{border-color:#ff2038b3;box-shadow:0 0 0 3px #ff20381f}
  .ch-acts{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
  .ch-btn{min-height:42px;border-radius:10px;border:1px solid #ff203840;background:#14040999;color:#f4ece8;
    font:inherit;font-size:11.5px;font-weight:800;cursor:pointer}
  .ch-btn:hover{background:#26060f;border-color:#ff2038aa}
  .ch-btn.primary{background:linear-gradient(135deg,#ff2038,#ff5a3c);color:#0a0507;border:0}
  .ch-btn.acid{color:#a9ff7a;border-color:#8bff3d55;background:#0a1805}
  .ch-btn.danger{grid-column:1/-1;color:#ffd0d6;border-color:#ff2038cc;background:linear-gradient(135deg,#3a0510,#1a0207)}
  .ch-btn:disabled{opacity:.5;cursor:wait}
  .ch-msg{margin-top:10px;font-size:11.5px;color:#ffb3bd;min-height:14px}
  .ch-prof{display:flex;align-items:center;gap:11px;margin-bottom:12px}
  .ch-prof .av{width:64px;height:64px;border-radius:16px;overflow:hidden;display:grid;place-items:center;flex:none;
    background:radial-gradient(circle at 30% 20%,#3a0510,#0b0709);border:1px solid #ff203866;position:relative}
  .ch-prof .av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
  .ch-prof .nm{flex:1;min-width:0}
  .ch-prof .nm b{display:block;font-size:15px;color:#ffe9ec}
  .ch-prof .nm span{display:block;margin-top:3px;font-family:ui-monospace,monospace;font-size:11px;color:#ff8b99;direction:ltr}
  .ch-prof .nm small{display:block;margin-top:4px;font-size:10.5px;color:#a1838a}
  `;

  function ensureStyle() {
    if (document.getElementById('ch-style')) return;
    const tag = document.createElement('style');
    tag.id = 'ch-style';
    tag.textContent = CSS;
    document.head.appendChild(tag);
  }

  function paint(view) {
    root = view;
    ensureStyle();
    view.innerHTML = `<div class="ch-wrap">
      <div class="ch-head">
        <div class="skull">💀</div>
        <div class="tt"><b>الشات</b><small>// DIRECT_CHANNELS · ${state.chats.length}</small></div>
        <button class="ch-add" id="ch-add">＋ إضافة رقم</button>
      </div>
      <div class="ch-tools"><input class="ch-find" id="ch-find" type="search" placeholder="// ابحث باسم أو رقم أو نص رسالة…" value="${esc(state.filter)}"></div>
      <div class="ch-list" id="ch-list">${listHTML()}</div>
      ${state.message ? `<div class="ch-msg">${esc(state.message)}</div>` : ''}
    </div>`;
    wire();
  }

  function repaintList() {
    const box = el('ch-list');
    if (box) box.innerHTML = listHTML();
    wire();
  }

  function wire() {
    el('ch-add')?.addEventListener('click', openAddSheet);
    const find = el('ch-find');
    if (find) {
      find.oninput = (event) => { state.filter = event.target.value.trim(); repaintList(); };
    }
    root?.querySelectorAll('.ch-row').forEach((node) => {
      node.onclick = (event) => {
        if (event.target.closest('[data-gear]')) return;
        openChat(node.dataset.jid);
      };
    });
    root?.querySelectorAll('[data-gear]').forEach((button) => {
      button.onclick = (event) => { event.stopPropagation(); openSettings(button.dataset.gear); };
    });
  }

  function openChat(jid) {
    const chat = state.chats.find((item) => item.jid === jid);
    if (!chat) return;
    if (!window.ChatUI?.open) { toast('واجهة الدردشة غير محمّلة'); return; }
    window.ChatUI.open({ jid: chat.jid, name: chat.name, phoneNumber: chat.number });
  }

  function sheet(inner) {
    ensureStyle();
    let bg = document.getElementById('ch-sheet');
    if (!bg) {
      bg = document.createElement('div');
      bg.id = 'ch-sheet';
      bg.className = 'ch-sheet';
      document.body.appendChild(bg);
      bg.addEventListener('click', (event) => { if (event.target === bg) closeSheet(); });
    }
    bg.innerHTML = `<div class="ch-card">${inner}</div>`;
    bg.className = 'ch-sheet open';
    return bg;
  }
  function closeSheet() { const bg = document.getElementById('ch-sheet'); if (bg) bg.className = 'ch-sheet'; }

  function openAddSheet() {
    sheet(`<h3>＋ إضافة شخص برقمه</h3>
      <p class="sub">// ADD_CONTACT</p>
      <label class="ch-field"><span>رقم واتساب (مع رمز الدولة بلا + أو مسافات)</span><input id="ch-phone" inputmode="numeric" placeholder="249xxxxxxxxx"></label>
      <label class="ch-field"><span>اسم تريده لهذا الشخص (اختياري)</span><input id="ch-name" placeholder="مثال: محمد من العمل"></label>
      <div class="ch-acts">
        <button class="ch-btn primary" id="ch-save-add">إضافة</button>
        <button class="ch-btn" id="ch-cancel-add">إلغاء</button>
      </div>
      <div class="ch-msg" id="ch-add-msg"></div>`);
    const msg = (text) => { const node = el('ch-add-msg'); if (node) node.textContent = text; };
    el('ch-cancel-add')?.addEventListener('click', closeSheet);
    el('ch-save-add')?.addEventListener('click', async () => {
      const phone = (val('ch-phone') || '').replace(/[^\d]/g, '');
      if (phone.length < 7) { msg('❌ اكتب الرقم مع رمز الدولة'); return; }
      const button = el('ch-save-add');
      if (button) { button.disabled = true; button.textContent = '⏳ جارٍ الإضافة…'; }
      msg('⏳ نتأكد من الرقم على واتساب ثم نضيفه…');
      try {
        const out = await api('/api/wa/chats/add', { phone, name: val('ch-name') || '' });
        state.chats = [out.chat, ...state.chats.filter((c) => c.jid !== out.chat.jid)];
        closeSheet();
        repaintList();
        // [CHATS v8.59.1] نُظهر نتيجة التحقق: مضاف ومؤكَّد، أو مضاف بلا تأكيد
        if (out.verified === false) toast('⚠️ أُضيف ' + out.chat.name + ' — واتساب لم يؤكّد الرقم');
        else toast('✅ أُضيف ' + out.chat.name);
        openSettings(out.chat.jid);
      } catch (error) { msg('❌ ' + (error.message || 'تعذّرت الإضافة')); }
      finally { if (button) { button.disabled = false; button.textContent = 'إضافة'; } }
    });
    // Enter في حقل الرقم = إضافة (كان لا يفعل شيئاً)
    el('ch-phone')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); el('ch-save-add')?.click?.(); }
    });
    el('ch-name')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); el('ch-save-add')?.click?.(); }
    });
    setTimeout(() => { try { el('ch-phone')?.focus?.(); } catch { } }, 60);
  }

  async function openSettings(jid) {
    const chat = state.chats.find((item) => item.jid === jid) || { jid, name: jid.split('@')[0], number: jid.split('@')[0] };
    sheet(`<h3>⚙ إعدادات الشخص</h3>
      <p class="sub">// CONTACT_SETTINGS</p>
      <div class="ch-prof">
        <div class="av"><img src="${esc(PIC(jid))}" alt="" onerror="this.style.display='none'"><span style="font-size:24px;color:#ffb3bd">☠</span></div>
        <div class="nm"><b id="ch-prof-name">${esc(chat.name)}</b><span>+${esc(chat.number || '')}</span>
          <small id="ch-prof-about">جارٍ تحميل الملف…</small></div>
      </div>
      <label class="ch-field"><span>الاسم الذي تريده (يتقدّم على اسم واتساب)</span><input id="ch-edit-name" value="${esc(chat.customName || '')}" placeholder="${esc(chat.pushName || chat.name || '')}"></label>
      <div class="ch-acts">
        <button class="ch-btn primary" id="ch-save-name">💾 حفظ الاسم</button>
        <button class="ch-btn acid" id="ch-open-chat">💬 فتح المحادثة</button>
        <button class="ch-btn" id="ch-download-pic">⬇ تنزيل البروفايل</button>
        <button class="ch-btn" id="ch-clear-name">✕ مسح الاسم المخصّص</button>
        <button class="ch-btn danger" id="ch-hide">🗑 إخفاء من القائمة</button>
      </div>
      <div class="ch-msg" id="ch-set-msg"></div>`);
    const msg = (text) => { const node = el('ch-set-msg'); if (node) node.textContent = text; };

    try {
      const profile = await api('/api/wa/chats/profile?jid=' + encodeURIComponent(jid));
      const about = el('ch-prof-about');
      if (about) about.textContent = (profile.about || 'لا يوجد وصف') + ' · ' + (profile.totalMessages || 0) + ' رسالة';
      const nameNode = el('ch-prof-name');
      if (nameNode) nameNode.textContent = profile.name;
    } catch { }

    el('ch-open-chat')?.addEventListener('click', () => { closeSheet(); openChat(jid); });
    el('ch-save-name')?.addEventListener('click', async () => {
      const name = val('ch-edit-name').trim();
      const button = el('ch-save-name');
      if (button) button.disabled = true;
      try {
        await api('/api/wa/chats/name', { jid, name });
        const chat2 = state.chats.find((item) => item.jid === jid);
        if (chat2) { chat2.customName = name || null; chat2.name = name || chat2.pushName || ('+' + chat2.number); }
        msg('✅ حُفظ الاسم');
        repaintList();
      } catch (error) { msg('❌ ' + error.message); }
      finally { if (button) button.disabled = false; }
    });
    el('ch-clear-name')?.addEventListener('click', async () => {
      try {
        await api('/api/wa/chats/name', { jid, name: '' });
        const chat2 = state.chats.find((item) => item.jid === jid);
        if (chat2) { chat2.customName = null; chat2.name = chat2.pushName || ('+' + chat2.number); }
        const input = el('ch-edit-name'); if (input) input.value = '';
        msg('✅ رجع لاسم واتساب'); repaintList();
      } catch (error) { msg('❌ ' + error.message); }
    });
    el('ch-download-pic')?.addEventListener('click', async () => {
      try {
        const response = await fetch(PIC(jid), { headers: { 'x-webapp-token': tokenOf() } });
        if (!response.ok) throw Error('لا توجد صورة بروفايل ظاهرة');
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'profile-' + (chat.number || 'contact') + '.jpg';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        msg('✅ جارٍ تنزيل الصورة');
      } catch (error) { msg('❌ ' + error.message); }
    });
    el('ch-hide')?.addEventListener('click', async () => {
      if (!window.confirm('إخفاء هذه المحادثة من القائمة؟ (لن تُحجب ولن تُمسح الرسائل)')) return;
      try {
        await api('/api/wa/chats/hide', { jid, hidden: true });
        state.chats = state.chats.filter((item) => item.jid !== jid);
        closeSheet(); repaintList(); toast('🗑 أُخفيت المحادثة');
      } catch (error) { msg('❌ ' + error.message); }
    });
  }

  window.ChatsUI = {
    async render(view) {
      window.ChatsUI.stopAutoRefresh();
      root = view;
      view.innerHTML = '<div class="ch-empty"><b>// SCANNING</b>جارٍ جلب المحادثات…</div>';
      try {
        const out = await api('/api/wa/chats');
        state.chats = out.chats || [];
        paint(view);
        window.ChatsUI.startAutoRefresh();
      } catch (error) {
        view.innerHTML = `<div class="ch-empty"><b>⚠ فشل</b>${esc(error.message)}<br><br><button class="ch-add" id="ch-retry">إعادة المحاولة</button></div>`;
        view.querySelector('#ch-retry')?.addEventListener('click', () => window.ChatsUI.render(view));
      }
    },
    // [FAST v8.59.0] تُنادى من واجهة المحادثة لحظة وصول رسالة، فلا تنتظر
    // القائمة المؤقّت الدوري (30 ثانية) حتى يظهر مرسل جديد أو نصه الأخير.
    // بلا وميض: نحدّث النموذج ثم نعيد رسم الصفوف فقط، ونتجاهل النداءات المتلاحقة.
    refresh(quiet) {
      const now = Date.now();
      if (state.refreshing) return Promise.resolve();
      if (quiet && now - (state.lastRefresh || 0) < 250) return Promise.resolve();
      state.lastRefresh = now;
      state.refreshing = true;
      return api('/api/wa/chats')
        .then((out) => {
          state.chats = out.chats || [];
          if (root) repaintList();
        })
        .catch(() => { })
        .finally(() => { state.refreshing = false; });
    },
    setFilter(value) {
      state.filter = String(value || '').trim();
      const find = el('ch-find');
      if (find && find.value !== state.filter) find.value = state.filter;
      if (root) repaintList();
    },
    openSettings,
    // [FAST v8.59.0] تحديث دوري خفيف أثناء فتح تبويب الشات (كل 12 ثانية)
    // بدل انتظار تحديث الصفحة العام كل 30 ثانية أو إعادة الرسم اليدوية.
    startAutoRefresh() {
      if (state.autoTimer || typeof setInterval !== 'function') return;
      state.autoTimer = setInterval(() => {
        try {
          if (typeof document !== 'undefined' && document.hidden) return;
          if (!root || !root.isConnected) return;
          window.ChatsUI.refresh(true);
        } catch { }
      }, 12000);
      try { state.autoTimer.unref?.(); } catch { }
    },
    stopAutoRefresh() {
      if (state.autoTimer) { clearInterval(state.autoTimer); state.autoTimer = null; }
    },
  };
})();
