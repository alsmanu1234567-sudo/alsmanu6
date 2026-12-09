/* public/status-web.js — [STATUS-UI v8.95.3]
   واجهة قسم «الحالات» في الويب آب.

   🐞 لماذا هذا الملف جديد: الصفحة كانت تُحمّل <script src="/status-web.js">
   و`render()` تنتظر window.StatusUI، لكن **الملف لم يكن موجوداً في المستودع
   إطلاقاً** ⇒ الطلب 404 ⇒ لا StatusUI ⇒ الشاشة تبقى «جارٍ تحميل الحالات…» للأبد.

   كل شيء من نفس السيرفر: لا مكتبات، لا شبكة خارجية، RTL، بلا localStorage
   (الصفحة تعمل داخل sandbox="allow-scripts"). */
(function () {
  'use strict';
  if (window.StatusUI) return;

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAX_BYTES = 20 * 1024 * 1024;

  let root = null;
  let busy = false;
  const S = { loaded: false, loading: false, error: '', data: null, mode: 'text', audience: new Set(), filter: '', showHistory: true, privacy: null, privBusy: false };

  // x-webapp-token إلزامي لـ guard()
  function tokenOf() {
    try { const q = new URLSearchParams(location.search).get('token'); if (q) return q; } catch { }
    try { const h = new URLSearchParams(String(location.hash || '').replace(/^#/, '')); const t = h.get('token'); if (t) return t; } catch { }
    try { return localStorage.getItem('fw_token') || localStorage.getItem('wa_token') || window.TOKEN || window.WEB_TOKEN || ''; }
    catch { return window.TOKEN || window.WEB_TOKEN || ''; }
  }

  async function api(path, body) {
    const res = await fetch(path, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-webapp-token': tokenOf() }, body: JSON.stringify(body) }
      : { headers: { 'x-webapp-token': tokenOf() } });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.error) throw Error(json.error || ('HTTP ' + res.status));
    return json;
  }
  const toast = (m) => { if (typeof window.toast === 'function') window.toast(m); else console.log(m); };
  const q = (sel) => root && root.querySelector(sel);

  function styles() {
    if (document.getElementById('stStyles')) return;
    const st = document.createElement('style');
    st.id = 'stStyles';
    st.textContent = [
      '.st-hero{border:1px solid rgba(255,255,255,.09);border-radius:18px;padding:16px;margin-bottom:12px;background:linear-gradient(135deg,rgba(37,211,102,.10),rgba(30,41,59,.35))}',
      '.st-hero h2{margin:0 0 4px;font-size:16px}',
      '.st-hero p{margin:0;color:var(--mut,#8fa3ad);font-size:12.5px;line-height:1.7}',
      '.st-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:8px;margin-top:12px}',
      '.st-stat{background:rgba(0,0,0,.22);border:1px solid rgba(255,255,255,.07);border-radius:12px;padding:9px 10px;text-align:center}',
      '.st-stat b{display:block;font-size:17px;line-height:1.2}',
      '.st-stat span{font-size:10.5px;color:var(--mut,#8fa3ad)}',
      '.st-pill{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;padding:4px 10px;border-radius:20px;border:1px solid}',
      '.st-pill.on{background:#12301f;border-color:#245c36;color:#6fe39a}',
      '.st-pill.off{background:#331b1b;border-color:#5c2a2a;color:#ff9d9d}',
      '.st-tabs{display:flex;gap:6px;margin:12px 0 10px;flex-wrap:wrap}',
      '.st-tab{background:#16222a;border:1px solid rgba(255,255,255,.08);color:#cfe;border-radius:10px;padding:8px 13px;font-size:12.5px;cursor:pointer;font-family:inherit}',
      '.st-tab.act{background:#25d366;border-color:#25d366;color:#06230f;font-weight:700}',
      '.st-card{background:var(--card,#141d23);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:12px;margin-bottom:10px}',
      '.st-card .nm{font-weight:700;font-size:13.5px;margin-bottom:6px}',
      '.st-card .meta{font-size:11.5px;color:var(--mut,#8fa3ad);line-height:1.7}',
      '.st-in,.st-ta{width:100%;background:#0e171d;border:1px solid rgba(255,255,255,.1);border-radius:10px;color:#e8f0f4;padding:10px;font-size:13px;font-family:inherit}',
      '.st-ta{min-height:90px;resize:vertical;line-height:1.7}',
      '.st-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.st-btn{background:#1c2a33;border:1px solid rgba(255,255,255,.1);color:#e8f0f4;border-radius:10px;padding:9px 14px;font-size:12.5px;cursor:pointer;font-family:inherit;white-space:nowrap}',
      '.st-btn.p{background:#25d366;border-color:#25d366;color:#06230f;font-weight:700}',
      '.st-btn:disabled{opacity:.55;cursor:not-allowed}',
      '.st-people{max-height:270px;overflow:auto;border:1px solid rgba(255,255,255,.08);border-radius:12px;margin-top:8px}',
      '.st-person{display:flex;gap:9px;align-items:center;padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.05);font-size:12.5px}',
      '.st-person:last-child{border-bottom:0}',
      '.st-person input{width:17px;height:17px;accent-color:#25d366}',
      '.st-person .jid{direction:ltr;color:var(--mut,#8fa3ad);font-size:11px}',
      '.st-hist{display:flex;flex-direction:column;gap:7px}',
      '.st-hrow{display:flex;gap:9px;align-items:flex-start;background:#111a20;border:1px solid rgba(255,255,255,.07);border-radius:11px;padding:9px 11px}',
      '.st-hrow .ic{font-size:15px}',
      '.st-hrow .tx{flex:1;min-width:0;font-size:12.5px;word-break:break-word}',
      '.st-hrow .dt{font-size:10.5px;color:var(--mut,#8fa3ad);white-space:nowrap}',
      '.st-warn{background:#3a2b1c;border:1px solid #5c452a;color:#ffcf8b;border-radius:11px;padding:9px 11px;font-size:12px;line-height:1.7;margin-top:8px}',
      '.st-err{background:#331b1b;border:1px solid #5c2a2a;color:#ff9d9d;border-radius:11px;padding:11px;font-size:12.5px;line-height:1.8}',
      '.st-empty{text-align:center;color:var(--mut,#8fa3ad);padding:38px 20px;font-size:13px;line-height:2}',
      '.st-prev{margin-top:10px;border-radius:12px;overflow:hidden;border:1px solid rgba(255,255,255,.1);background:#0b1116;display:none}',
      '.st-prev.on{display:block}',
      '.st-prev .cap{padding:10px 12px;font-size:13px;line-height:1.8;word-break:break-word}',
      '.st-prev img,.st-prev video{width:100%;max-height:280px;object-fit:contain;display:block;background:#000}',
      '.st-color{width:34px;height:34px;border-radius:50%;border:2px solid transparent;cursor:pointer;padding:0}',
      '.st-color.act{border-color:#25d366}',
      '.st-mode{display:flex;gap:8px;align-items:flex-start;border:1px solid rgba(255,255,255,.09);border-radius:11px;padding:9px 11px;margin-bottom:7px;cursor:pointer}',
      '.st-mode.act{border-color:#25d366;background:rgba(37,211,102,.08)}',
      '.st-mode input{margin-top:3px;accent-color:#25d366}',
      '.st-mode b{font-size:12.5px;display:block}',
      '.st-mode small{font-size:11px;color:var(--mut,#8fa3ad);line-height:1.6}',
      '.st-note{background:#12222b;border:1px solid #1d4457;color:#9fdcf5;border-radius:11px;padding:9px 11px;font-size:11.5px;line-height:1.8;margin-top:8px}'
    ].join('');
    document.head.appendChild(st);
  }

  const COLORS = ['#0a5c36', '#1d4ed8', '#7c2d12', '#4c1d95', '#0f766e', '#831843'];
  const MODES = { text: '📝 نص', image: '🖼 صورة', video: '🎬 فيديو' };
  function iconOf(type) { return type === 'image' ? '🖼' : type === 'video' ? '🎬' : '📝'; }
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleString('ar'); } catch { return String(iso || ''); }
  }

  function pvLabel(pv) {
    if (!pv) return '…';
    if (!pv.connected) return 'غير متصل';
    const m = (pv.modes || []).find((x) => x.mode === pv.mode);
    return m ? m.label : 'غير معروف';
  }

  async function loadPrivacy() {
    try {
      S.privacy = await api('/api/status/privacy');
    } catch (e) {
      S.privacy = { connected: false, error: e.message || 'تعذّر قراءة الخصوصية', modes: [], mode: '' };
    }
    return S.privacy;
  }

  async function applyPrivacy(mode) {
    const btn = q('#stSavePriv');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ جارٍ التطبيق…'; }
    try {
      const body = { mode };
      if (mode === 'contact_blacklist') body.excludeJids = [...S.audience];
      const r = await api('/api/status/privacy', body);
      S.privacy = Object.assign({}, S.privacy, { mode: r.mode, label: r.label });
      toast('✅ خصوصية الحالة: ' + (r.label || r.mode) + (r.excluded ? ' · ' + r.excluded + ' مستثنى' : ''));
      await loadPrivacy();
      render();
    } catch (e) {
      toast('❌ ' + e.message);
      if (btn) { btn.disabled = false; btn.textContent = '💾 تطبيق الخصوصية'; }
    }
  }

  function loadingShell() {
    return '<div class="st-card"><div class="st-row"><span class="spin"></span>' +
      '<span class="meta">جارٍ تحميل الحالات…</span></div></div>';
  }

  function shell() {
    const d = S.data || {};
    const hist = Array.isArray(d.history) ? d.history : [];
    const contacts = Array.isArray(d.contacts) ? d.contacts : [];
    const audience = (d.audience && d.audience.length) ? d.audience.map(String) : [];
    const connected = Boolean(d.connected);

    let html = '';

    // ─── ترويسة + إحصاءات ───
    html += '<div class="st-hero">' +
      '<div class="st-row" style="justify-content:space-between">' +
        '<div><h2>📸 الحالات</h2><p>انشر حالة نصية أو بصورة/فيديو، واختر من يراها.</p></div>' +
        '<span class="st-pill ' + (connected ? 'on' : 'off') + '"><i>●</i>' + (connected ? 'متصل ' + esc(d.active || '') : 'غير متصل') + '</span>' +
      '</div>' +
      '<div class="st-stats">' +
        '<div class="st-stat"><b>' + hist.length + '</b><span>حالة مرسلة</span></div>' +
        '<div class="st-stat"><b>' + audience.length + '</b><span>مستثنى</span></div>' +
        '<div class="st-stat"><b>' + esc(pvLabel(S.privacy)) + '</b><span>خصوصية الحالة</span></div>' +
      '</div>' +
      (connected ? '' : '<div class="st-warn">⚠️ واتساب غير متصل — لا يمكن النشر الآن. اربط الرقم من البوت أولاً.</div>') +
    '</div>';

    // ─── التبويبات ───
    html += '<div class="st-tabs">' +
      '<button class="st-tab ' + (S.mode === 'text' ? 'act' : '') + '" data-mode="text">📝 نص</button>' +
      '<button class="st-tab ' + (S.mode === 'image' ? 'act' : '') + '" data-mode="image">🖼 صورة</button>' +
      '<button class="st-tab ' + (S.mode === 'video' ? 'act' : '') + '" data-mode="video">🎬 فيديو</button>' +
      '<button class="st-tab ' + (S.showHistory ? 'act' : '') + '" data-hist="1">📋 السجل</button>' +
    '</div>';

    // ─── محرّر الحالة ───
    if (S.mode === 'text') {
      html += '<div class="st-card"><div class="nm">📝 حالة نصية</div>' +
        '<textarea class="st-ta" id="stText" maxlength="700" placeholder="اكتب نص الحالة (حتى 700 حرف)…"></textarea>' +
        '<div class="st-row" style="margin-top:8px">' +
          '<span class="meta">الخلفية:</span>' +
          COLORS.map((c) => '<button class="st-color" data-color="' + c + '" style="background:' + c + '" title="' + c + '"></button>').join('') +
        '</div></div>';
    } else {
      const isImg = S.mode === 'image';
      html += '<div class="st-card"><div class="nm">' + (isImg ? '🖼 حالة صورة' : '🎬 حالة فيديو') + '</div>' +
        '<div class="meta">اختر ملفاً من جهازك (' + (isImg ? 'JPG / PNG / WebP' : 'MP4') + ' — حتى 20 ميغابايت)</div>' +
        '<input type="file" id="stFile" accept="' + (isImg ? 'image/jpeg,image/png,image/webp' : 'video/mp4') + '" style="margin-top:8px;color:#cfe;font-size:12px">' +
        '<textarea class="st-ta" id="stCaption" maxlength="700" placeholder="تعليق على الحالة (اختياري)" style="margin-top:8px"></textarea>' +
        '<div class="st-prev" id="stPrev"></div></div>';
    }

    // ─── زر النشر ───
    html += '<div class="st-row" style="margin-bottom:12px">' +
      '<button class="st-btn p" id="stPublish" ' + (connected ? '' : 'disabled') + '>🚀 نشر الحالة</button>' +
      '<button class="st-btn" id="stAudience">🌍 خصوصية الحالة</button>' +
      '<button class="st-btn" id="stReload">↻ تحديث</button>' +
    '</div>';

    // ─── خصوصية الحالة (هذا ما يحدد من يراها فعلاً) ───
    const pv = S.privacy || {};
    const modes = Array.isArray(pv.modes) ? pv.modes : [];
    html += '<div class="st-card"><div class="nm">🌍 من يرى حالاتك؟</div>' +
      '<div class="meta">واتساب لا يسمح باختيار أشخاص لكل حالة — الحالتان تُنشران حسب ' +
      '<b>خصوصية الحالة</b> في حسابك. اختر الوضع هنا وسيُطبَّق على واتساب فعلياً.</div>';
    if (!pv.connected) {
      html += '<div class="st-warn">⚠️ واتساب غير متصل — لا يمكن قراءة الخصوصية الآن.</div>';
    } else if (!modes.length) {
      html += '<div class="st-warn">تعذّر قراءة إعداد الخصوصية' + (pv.error ? ': ' + esc(pv.error) : '') + '</div>';
    } else {
      html += '<div style="margin-top:9px">' + modes.map((m) =>
        '<label class="st-mode ' + (pv.mode === m.mode ? 'act' : '') + '">' +
        '<input type="radio" name="stPriv" value="' + esc(m.mode) + '"' + (pv.mode === m.mode ? ' checked' : '') + '>' +
        '<span><b>' + esc(m.label) + '</b><small>' + esc(m.note) + '</small></span></label>').join('') + '</div>';
      if (pv.mode === 'contact_blacklist' || (!pv.mode && pv.excluded?.length)) {
        const cm = (S.data && S.data.contactsMeta) || {};
      html += '<div class="meta" style="margin-top:8px">المستثنون حالياً: <b>' + (pv.excluded || []).length + '</b> شخص · ' +
        'جهات الاتصال المتاحة: <b>' + (cm.total || 0) + '</b>' +
        (cm.total ? ' <span style="opacity:.7">(دفتر الهاتف ' + (cm.phone || 0) + ' · محادثات ' + (cm.chat || 0) + ')</span>' : '') + '</div>' +
          '<input class="st-in" id="stFilter" placeholder="ابحث باسم أو رقم لاستثنائه…" value="' + esc(S.filter) + '" style="margin-top:8px">' +
          '<div class="st-people" id="stPeople"></div>' +
          '<div class="st-row" style="margin-top:8px">' +
            '<button class="st-btn" id="stAll">استثناء الكل</button>' +
            '<button class="st-btn" id="stNone">إلغاء الاستثناءات</button>' +
          '</div>';
      }
      html += '<div class="row" style="margin-top:9px"><button class="st-btn p" id="stSavePriv">💾 تطبيق الخصوصية</button></div>';
      html += '<div class="st-note">🔒 هذه هي الطريقة الوحيدة في واتساب. لو أردت «نشراً لشخص واحد»، ' +
        'اختر <b>جهات الاتصال ما عدا…</b> ثم استثنِ الكل. تبقى الحالة في سجلك أنت.</div>';
    }
    html += '</div>';

    // ─── السجل ───
    if (S.showHistory) {
      html += '<div class="st-card"><div class="nm">📋 سجل الحالات (' + hist.length + ')</div>';
      if (!hist.length) {
        html += '<div class="st-empty">لم تنشر حالة بعد من هنا.</div>';
      } else {
        html += '<div class="st-hist">' + hist.map((h) => {
          const type = String(h.type || 'text');
          return '<div class="st-hrow"><span class="ic">' + iconOf(type) + '</span>' +
            '<span class="tx">' + (String(h.text || '').trim() ? esc(String(h.text).slice(0, 160)) : '<i style="color:#8fa3ad">بلا نص</i>') +
            '<br><span class="meta">' + esc(h.recipients || 0) + ' مستلم · ' + esc(h.account || '') + '</span></span>' +
            '<span class="dt">' + esc(fmtDate(h.date)) + '</span></div>';
        }).join('') + '</div>';
      }
      html += '</div>';
    }

    return html;
  }

  // [STATUS-PRIVACY v8.95.4] القائمة هنا = **مستثنون** لا «جمهور»،
  // لأن واتساب لا يسمح بتوجيه حالة إلى أفراد.
  function drawPeople() {
    const box = q('#stPeople');
    if (!box) return;
    const contacts = (S.data?.contacts || []).filter(Boolean);
    const audience = (S.data?.audience || []).map(String);
    // [STATUS-PRIVACY v8.95.4] لا نُحدّد أحداً افتراضياً: هذه قائمة **استثناء**،
    // وتحديد الكل = لا أحد يرى الحالة (عكس ما يتوقعه المستخدم).
    const f = String(S.filter || '').trim().toLowerCase();
    const list = contacts.filter((c) => !f
      || String(c.name || '').toLowerCase().includes(f)
      || String(c.jid || '').includes(f));
    if (!list.length) {
      box.innerHTML = '<div class="st-empty" style="padding:22px">لا جهات اتصال مطابقة' +
        (contacts.length ? '' : '<br>لم يجد البوت جهات اتصال على الرقم النشط') + '</div>';
      return;
    }
    box.innerHTML = list.map((c) => {
      const jid = String(c.jid);
      const on = S.audience.has(jid);
      return '<label class="st-person"><input type="checkbox" data-jid="' + esc(jid) + '"' + (on ? ' checked' : '') + '>' +
        '<span style="flex:1">' + esc(c.name || 'بلا اسم') + '</span>' +
        '<span class="jid">' + esc(jid.split('@')[0]) + '</span></label>';
    }).join('');
    box.querySelectorAll('input[data-jid]').forEach((inp) => {
      inp.onchange = () => {
        const jid = inp.dataset.jid;
        if (inp.checked) S.audience.add(jid); else S.audience.delete(jid);
      };
    });
  }

  async function load(force) {
    if (S.loading) return;
    if (S.loaded && !force) return;
    S.loading = true; S.error = '';
    root.innerHTML = loadingShell();
    try {
      const data = await api('/api/status/overview');
      S.data = data || {};
      // الخصوصية إلزامية للعرض — ولا تُفشل الصفحة إن تعذّرت
      await loadPrivacy();
      S.loaded = true;
      S.audience = new Set((S.data.audience || []).map(String));
      S.loading = false;
      render();
    } catch (e) {
      S.loading = false;
      S.error = e.message || 'تعذّر تحميل قسم الحالات';
      drawError();
    }
  }

  function drawError() {
    root.innerHTML = '<div class="st-err"><b>⚠️ تعذّر تحميل قسم الحالات</b><br>' + esc(S.error) +
      '<br><button class="st-btn" id="stRetry" style="margin-top:9px">حاول مرة أخرى</button></div>';
    q('#stRetry')?.addEventListener('click', () => load(true));
  }

  function render() {
    if (!root) return;
    styles();
    if (S.loading) { root.innerHTML = loadingShell(); return; }
    if (S.error) { drawError(); return; }
    root.innerHTML = shell();

    // التبويبات
    root.querySelectorAll('[data-mode]').forEach((b) => {
      b.onclick = () => { S.mode = b.dataset.mode; render(); };
    });
    root.querySelectorAll('[data-hist]').forEach((b) => {
      b.onclick = () => { S.showHistory = !S.showHistory; render(); };
    });
    // نمط الخلفية
    root.querySelectorAll('[data-color]').forEach((b) => {
      b.onclick = () => {
        root.querySelectorAll('[data-color]').forEach((x) => x.classList.remove('act'));
        b.classList.add('act');
        S.color = b.dataset.color;
      };
    });
    if (S.color) root.querySelector('[data-color="' + S.color + '"]')?.classList.add('act');

    // ملف + معاينة
    const file = q('#stFile');
    if (file) file.onchange = () => previewFile(file.files?.[0]);

    // الخصوصية (تحديد الأفراد = استثناء فقط)
    drawPeople();
    const filter = q('#stFilter');
    if (filter) filter.oninput = () => { S.filter = filter.value; drawPeople(); };
    q('#stAll')?.addEventListener('click', () => {
      (S.data?.contacts || []).forEach((c) => S.audience.add(String(c.jid)));
      drawPeople();
    });
    q('#stNone')?.addEventListener('click', () => { S.audience.clear(); drawPeople(); });
    root.querySelectorAll('input[name="stPriv"]').forEach((r) => {
      r.onchange = () => {
        S.pendingMode = r.value;
        // إعادة الرسم لإظهار قائمة الاستثناءات عند اختيار «ما عدا…»
        const pv = Object.assign({}, S.privacy, { mode: r.value });
        S.privacy = pv;
        render();
      };
    });
    q('#stSavePriv')?.addEventListener('click', () => applyPrivacy(S.pendingMode || S.privacy?.mode || 'contacts'));
    q('#stAudience')?.addEventListener('click', () => q('input[name="stPriv"]')?.focus());
    q('#stReload')?.addEventListener('click', () => { S.loaded = false; load(true); });
    q('#stPublish')?.addEventListener('click', publish);
  }

  let pickedFile = null;
  function previewFile(f) {
    const box = q('#stPrev');
    if (!box) return;
    pickedFile = f || null;
    if (!f) { box.classList.remove('on'); box.innerHTML = ''; return; }
    if (f.size > MAX_BYTES) {
      pickedFile = null;
      box.classList.add('on');
      box.innerHTML = '<div class="cap" style="color:#ff9d9d">❌ الملف أكبر من 20 ميغابايت — اختر ملفاً أصغر.</div>';
      return;
    }
    const url = URL.createObjectURL(f);
    box.classList.add('on');
    box.innerHTML = (S.mode === 'video'
      ? '<video src="' + url + '" controls muted></video>'
      : '<img src="' + url + '" alt="">') +
      '<div class="cap">' + esc(f.name) + ' · ' + (f.size / 1024 / 1024).toFixed(2) + ' م.ب</div>';
  }

  function readAsBase64(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => {
        const s = String(fr.result || '');
        resolve(s.slice(s.indexOf(',') + 1));
      };
      fr.onerror = () => reject(Error('تعذّر قراءة الملف'));
      fr.readAsDataURL(file);
    });
  }

  async function publish() {
    if (busy) return;
    const body = { type: S.mode };
    if (S.mode === 'text') {
      body.text = String(q('#stText')?.value || '').trim();
      if (!body.text) return toast('⚠️ اكتب نص الحالة أولاً');
      if (S.color) body.color = S.color;
    } else {
      if (!pickedFile) return toast('⚠️ اختر ' + (S.mode === 'image' ? 'صورة' : 'فيديو') + ' أولاً');
      if (pickedFile.size > MAX_BYTES) return toast('❌ الملف أكبر من 20 ميغابايت');
      body.caption = String(q('#stCaption')?.value || '').trim();
      try { body.data = await readAsBase64(pickedFile); }
      catch (e) { return toast('❌ ' + e.message); }
    }
    const btn = q('#stPublish');
    busy = true;
    if (btn) { btn.disabled = true; btn.textContent = '⏳ جارٍ النشر…'; }
    try {
      const r = await api('/api/status/publish', body);
      const v = r.verification || null;
      const okLine = v
        ? (v.delivered ? '✅ واتساب استلم الحالة (ack ' + v.ack + ')' : '⚠️ أُرسلت لكن لم يصل تأكيد الاستلام خلال ' + Math.round((v.checkedMs || 0) / 1000) + 'ث')
        : '✅ أُرسلت إلى واتساب';
      toast(okLine + ' · ' + (r.scope || 'حسب خصوصية الحالة') + (r.excluded ? ' (' + r.recipients + ' مستثنى)' : ''));
      if (S.data) S.verifyNote = {
        at: new Date().toISOString(),
        messageId: r.messageId,
        ack: v ? v.ack : null,
        delivered: v ? v.delivered : null,
      };
      pickedFile = null;
      S.loaded = false;
      await load(true);
    } catch (e) {
      toast('❌ ' + e.message);
    } finally {
      busy = false;
      const b2 = q('#stPublish');
      if (b2) { b2.disabled = false; b2.textContent = '🚀 نشر الحالة'; }
    }
  }

  function mount(host) {
    root = host;
    styles();
    // نعرض هيكلاً فورياً بدل شاشة فارغة، ثم نحمّل
    if (!S.loaded) {
      root.innerHTML = loadingShell();
      const t = setTimeout(() => {
        if (root && !S.loaded && !S.error && !S.loading) {
          S.error = 'تأخر رد السيرفر — اضغط «حاول مرة أخرى»';
          drawError();
        }
      }, 20000);
      setTimeout(() => clearTimeout(t), 21000);
      load(true);
      return;
    }
    render();
  }

  window.StatusUI = { mount, render: mount, reload: () => { S.loaded = false; return load(true); } };
})();
