/* auto-join-web.js — [AUTO-JOIN v8.56.0] واجهة «الانضمام التلقائي للمجموعات»
   إعدادات السياسة + معالجة رابط الآن + سجل النتائج (joined/pending/skipped/failed). */
(function () {
  'use strict';
  if (window.AutoJoinUI) return;

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let root = null;
  let state = { filter: '', data: null, busy: false, message: '' };

  const el = (id) => (root ? root.querySelector('#' + id) : null);
  const val = (id) => el(id)?.value || '';
  const checked = (id) => Boolean(el(id)?.checked);

  // [TOKEN-FIX v8.83.0] التوكن إلزامي: guard() يرفض أي طلب بلا x-webapp-token
  // ⇒ كان قسم الانضمام يعطي «غير مصرح — افتح الرابط من البوت» رغم فتحه من البوت.
  function tokenOf() {
    try {
      const q = new URLSearchParams(location.search).get('token');
      if (q) return q;
    } catch { }
    try {
      const h = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
      const fromHash = h.get('token');
      if (fromHash) return fromHash;
    } catch { }
    try { return localStorage.getItem('fw_token') || localStorage.getItem('wa_token') || window.TOKEN || window.WEB_TOKEN || ''; }
    catch { return window.TOKEN || window.WEB_TOKEN || ''; }
  }

  async function api(path, body) {
    const headers = { 'x-webapp-token': tokenOf() };
    let init = { headers };
    if (body) {
      headers['Content-Type'] = 'application/json';
      init = { method: 'POST', headers, body: JSON.stringify(body) };
    }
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

  const STATUS_LABEL = { joined: '✅ انضم', pending: '⏳ معلّق', skipped: '⏭️ تخطّي', failed: '❌ فشل' };
  const REASON_LABEL = {
    disabled: 'الانضمام غير مفعّل', dailyLimit: 'بلغ الحد اليومي', alreadySeen: 'رابط سبق التعامل معه',
    memberThreshold: 'عدد الأعضاء أكبر من الحد المسموح', 'already-seen': 'رابط سبق التعامل معه',
    'daily-limit': 'بلغ الحد اليومي', 'member-threshold': 'عدد الأعضاء أكبر من الحد المسموح',
  };

  function statsRow(data) {
    const s = data?.settings || {};
    const d = data?.decision || {};
    const c = data?.counts || {};
    const chip = (label, value, cls) => `<div class="aj-chip ${cls || ''}"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
    return `<div class="aj-stats">
      ${chip('الحالة', s.enabled ? 'مفعّل' : 'متوقف', s.enabled ? 'on' : 'off')}
      ${chip('استُخدم اليوم', `${d.used || 0}/${s.dailyLimit || 0}`)}
      ${chip('المتبقي', String(d.remaining ?? 0))}
      ${chip('انضم', String(c.joined || 0), 'ok')}
      ${chip('معلّق', String(c.pending || 0))}
      ${chip('تخطّي', String(c.skipped || 0))}
      ${chip('فشل', String(c.failed || 0), 'bad')}
      ${chip('السوكت الحيّ', data?.hasLiveSocket ? 'متصل' : 'غير متاح', data?.hasLiveSocket ? 'on' : 'bad')}
    </div>`;
  }

  function settingsCard(data) {
    const s = data?.settings || {};
    const limits = data?.limits || {};
    return `<div class="aj-card">
      <h3>⚙️ سياسة الانضمام</h3>
      <label class="aj-row"><input type="checkbox" id="aj-enabled" ${s.enabled ? 'checked' : ''}><span>تفعيل الانضمام التلقائي لروابط الدعوة</span></label>
      <div class="aj-grid">
        <label class="aj-field"><span>الحد اليومي</span><input id="aj-daily" type="number" min="0" max="${esc(limits.daily || 100)}" value="${esc(s.dailyLimit || 0)}"><small>0 = لا انضمام · أقصى ${esc(limits.daily || 100)}</small></label>
        <label class="aj-field"><span>أقصى عدد أعضاء (0 = بلا حد)</span><input id="aj-members" type="number" min="0" max="${esc(limits.members || 100000)}" value="${esc(s.memberThreshold || 0)}"><small>لا ينضم لمجموعة أكبر من هذا العدد</small></label>
        <label class="aj-field"><span>أقل عدد أعضاء مطلوب (0 = بلا حد)</span><input id="aj-min-members" type="number" min="0" max="${esc(limits.members || 100000)}" value="${esc(s.minMembers || 0)}"><small>⭐ لا ينضم إذا كانت المجموعة أصغر من هذا العدد — مثلاً 50 يعني يتجاهل المجموعات الصغيرة</small></label>
      </div>
      <label class="aj-row"><input type="checkbox" id="aj-request" ${s.requireJoinRequest ? 'checked' : ''}><span>استخدام طلب الانضمام بدل القبول المباشر</span></label>
      <label class="aj-row"><input type="checkbox" id="aj-notify" ${s.notifyTelegram ? 'checked' : ''}><span>إبلاغي في تيليجرام عند كل انضمام</span></label>
      <div class="aj-actions"><button class="aj-btn primary" id="aj-save" type="button">💾 حفظ الإعدادات</button></div>
      <p class="aj-hint">المصدر: روابط الدعوة التي تصل في الرسائل الجديدة. كل رابط يُعالَج مرة واحدة فقط، والعداد يُصفَّر يومياً (توقيت الخرطوم).</p>
    </div>`;
  }

  // ── [v8.98.8] 🎉 بطاقة الترحيب المتكرر ──────────────────────────────────
  function welcomeCard(data) {
    const s = data?.settings || {};
    const log = Array.isArray(s.welcomeLog) ? s.welcomeLog : [];
    const logRows = log.slice(-6).reverse().map((r) => {
      const when = r.at ? new Date(r.at).toLocaleString('ar-EG', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '—';
      const okCls = r.sent > 0 ? 'ok' : 'bad';
      return `<div class="aj-row" style="border-bottom:1px solid #eee;padding:6px 0;font-size:12px">
        <span class="${okCls}" style="min-width:60px">${r.sent > 0 ? '✅ ' + r.sent + '×' : '❌ 0'}</span>
        <span style="flex:1">${esc(r.groupName || r.groupId || '')}</span>
        <span style="opacity:.6">${esc(when)}</span>
      </div>${r.error ? `<div style="font-size:11px;color:#c00;padding:2px 0 6px">${esc(r.error)}</div>` : ''}`;
    }).join('');

    return `<div class="aj-card">
      <h3>🎉 رسالة الترحيب المتكررة</h3>
      <div class="aj-hint" style="margin-bottom:10px">
        بعد أن <b>ينضم البوت فعلياً</b> لمجموعة، يرسل رسالتك العدد الذي تحدده بأقصى سرعة.
        لا يُرسل شيئاً لمجموعة لم تنضم إليها، ولا لطلب معلّق قبل موافقة المشرف.
      </div>
      <label class="aj-row"><input type="checkbox" id="aj-welcome-enabled" ${s.welcomeEnabled ? 'checked' : ''}><span>تفعيل الترحيب التلقائي بعد كل انضمام</span></label>
      <label class="aj-field" style="margin-top:10px;display:block">
        <span>نص رسالة الترحيب</span>
        <textarea id="aj-welcome-text" rows="3" maxlength="1000" placeholder="مثال: أهلاً بكم جميعاً في المجموعة 🌹"
          style="width:100%;padding:8px;border-radius:8px;border:1px solid #ddd;font-family:inherit">${esc(s.welcomeText || '')}</textarea>
        <small>النص نفسه يُرسل في كل مرة — الرسالة المتكررة، وليست رسالة باسم كل عضو</small>
      </label>
      <div class="aj-grid" style="margin-top:10px">
        <label class="aj-field"><span>عدد المرات</span>
          <input id="aj-welcome-count" type="number" min="1" max="200" value="${esc(s.welcomeCount || 50)}">
          <small>افتراضي 50 · أقصى 200</small></label>
        <label class="aj-field"><span>فاصل بين الرسائل (مللي)</span>
          <input id="aj-welcome-delay" type="number" min="0" max="2000" value="${esc(s.welcomeDelayMs || 0)}">
          <small>0 = أقصى سرعة ممكنة</small></label>
      </div>
      <div class="aj-actions" style="margin-top:12px">
        <button class="aj-btn primary" id="aj-welcome-save" type="button">💾 حفظ الترحيب</button>
        <button class="aj-btn" id="aj-welcome-test" type="button">🧪 جرّب الآن</button>
      </div>
      <div id="aj-welcome-out" style="margin-top:10px"></div>
      ${logRows ? `<div style="margin-top:14px"><div style="font-size:12px;opacity:.7;margin-bottom:6px">آخر المحاولات</div>${logRows}</div>` : ''}
    </div>`;
  }

  function processCard() {
    return `<div class="aj-card">
      <h3>➕ انضم لرابط الآن</h3>
      <div class="aj-inline">
        <input id="aj-code" type="text" placeholder="الصق رابط chat.whatsapp.com/… أو رمز الدعوة">
        <button class="aj-btn primary" id="aj-join" type="button">انضم</button>
        <button class="aj-btn" id="aj-preview" type="button">👁️ معاينة</button>
      </div>
      <pre class="aj-out" id="aj-out"></pre>
    </div>`;
  }

  function historyCard(data) {
    const rows = data?.history || [];
    const list = rows.filter((row) => !state.filter || row.status === state.filter);
    const body = list.length
      ? list.map((row) => `<tr>
          <td>${esc(STATUS_LABEL[row.status] || row.status)}</td>
          <td><div class="aj-name">${esc(row.name || '—')}</div><small>${esc(row.code || '')}</small></td>
          <td>${row.members ? esc(row.members) : '—'}</td>
          <td>${esc(REASON_LABEL[row.reasonCode] || row.reason || row.error || '—')}</td>
          <td><small>${esc((row.processedAt || '').replace('T', ' ').slice(0, 16))}</small></td>
        </tr>`).join('')
      : '<tr><td colspan="5" class="aj-empty">لا يوجد سجل بعد — جرّب رابطاً أو انتظر رسالة تحتوي دعوة.</td></tr>';
    const tabs = [['', 'الكل'], ['joined', 'انضم'], ['pending', 'معلّق'], ['skipped', 'تخطّي'], ['failed', 'فشل']]
      .map(([id, label]) => `<button type="button" class="aj-tab ${state.filter === id ? 'on' : ''}" data-filter="${esc(id)}">${esc(label)}</button>`).join('');
    return `<div class="aj-card">
      <div class="aj-head-row"><h3>📜 السجل (${rows.length})</h3><button class="aj-btn danger" id="aj-clear" type="button">🗑️ مسح السجل</button></div>
      <div class="aj-tabs">${tabs}</div>
      <div class="aj-table-wrap"><table class="aj-table"><thead><tr><th>الحالة</th><th>المجموعة</th><th>الأعضاء</th><th>السبب/الخطأ</th><th>الوقت</th></tr></thead><tbody>${body}</tbody></table></div>
    </div>`;
  }

  const CSS = `
  /* [AJ-OVERFLOW v8.61.0] كانت بيانات السجل تمدّ الصفحة أفقياً فتظهر أكبر من
     حجمها. الحل: تقييد عرض كل عناصر الشبكة + تمرير الجدول داخل صندوقه. */
  .aj-wrap{display:grid;gap:14px;padding-bottom:26px;min-width:0;max-width:100%;overflow-x:clip}
  .aj-wrap>*{min-width:0;max-width:100%}
  .aj-head{display:flex;align-items:center;gap:10px;padding:16px 18px;border:1px solid #ffffff18;border-radius:20px;background:linear-gradient(135deg,#12243c,#0d1728)}
  .aj-head b{display:block;font-size:16px}.aj-head small{display:block;margin-top:3px;color:#93a7c0;font-size:11.5px}
  .aj-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:8px;min-width:0}
  .aj-chip{padding:10px;border:1px solid #ffffff16;border-radius:14px;background:#ffffff08;text-align:center}
  .aj-chip b{display:block;font-size:15px}.aj-chip span{display:block;margin-top:2px;color:#93a7c0;font-size:10.5px}
  .aj-chip.on b{color:#86efac}.aj-chip.off b{color:#fca5a5}.aj-chip.bad b{color:#fca5a5}.aj-chip.ok b{color:#86efac}
  .aj-head-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px}
  .aj-head-row h3{margin:0}
  .aj-card{border:1px solid #ffffff16;border-radius:18px;background:#0e1a2b;padding:15px;min-width:0;max-width:100%;overflow:hidden}
  .aj-card h3{margin:0 0 12px;font-size:13.5px;color:#dbeafe}
  .aj-row{display:flex;align-items:center;gap:9px;margin:9px 0;font-size:12.5px;color:#dbeafe}
  .aj-row input{width:18px;height:18px;accent-color:#22c55e}
  .aj-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0}
  .aj-field{display:block;font-size:12px;color:#c7d7ea}
  .aj-field span{display:block;margin-bottom:5px}
  .aj-field input,.aj-inline input{width:100%;box-sizing:border-box;border:1px solid #29415f;border-radius:11px;background:#071321;color:#eaf3ff;padding:10px;font:inherit;font-size:13px}
  .aj-field small{display:block;margin-top:4px;color:#7f96b5;font-size:10.5px}
  .aj-inline{display:flex;gap:8px;flex-wrap:wrap}.aj-inline input{flex:1;min-width:190px}
  .aj-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
  .aj-btn{border:1px solid #ffffff20;border-radius:11px;background:#ffffff10;color:#e7f1ff;padding:9px 13px;font:inherit;font-size:12px;font-weight:800;cursor:pointer}
  .aj-btn:hover{background:#ffffff18}.aj-btn.primary{background:linear-gradient(135deg,#34d399,#22c55e);color:#04231a;border:0}
  .aj-btn.danger{color:#fecaca;border-color:#f8717155;background:#7f1d1d22}
  .aj-btn:disabled{opacity:.5;cursor:wait}
  .aj-hint{margin:10px 0 0;color:#7f96b5;font-size:10.5px;line-height:1.7}
  .aj-out{margin:10px 0 0;padding:11px;min-height:18px;border:1px dashed #29415f;border-radius:12px;background:#06101d;color:#cbd5e1;font:11.5px ui-monospace,monospace;white-space:pre-wrap;direction:ltr;text-align:left}
  .aj-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
  .aj-tab{border:1px solid #ffffff18;border-radius:999px;background:#ffffff08;color:#c7d7ea;padding:6px 12px;font:inherit;font-size:11.5px;cursor:pointer}
  .aj-tab.on{background:#1d4ed833;border-color:#3b82f6aa;color:#dbeafe}
  .aj-table-wrap{overflow:auto;-webkit-overflow-scrolling:touch;max-width:100%;border:1px solid #ffffff12;border-radius:13px}
  .aj-table{width:100%;min-width:520px;border-collapse:collapse;font-size:11.5px;table-layout:fixed}
  .aj-table th,.aj-table td{padding:9px 10px;text-align:right;border-bottom:1px solid #ffffff0e;vertical-align:top;
    overflow-wrap:anywhere;word-break:break-word;white-space:normal}
  .aj-table th:nth-child(1),.aj-table td:nth-child(1){width:74px}
  .aj-table th:nth-child(3),.aj-table td:nth-child(3){width:62px}
  .aj-table th:nth-child(5),.aj-table td:nth-child(5){width:92px}
  .aj-name{overflow-wrap:anywhere}
  .aj-table td small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:ltr;text-align:right;opacity:.75}
  .aj-table th{background:#0a1424;color:#9fb2cb;font-weight:800;font-size:11px}
  .aj-name{font-weight:800;color:#e7f0fd}.aj-empty{text-align:center;color:#8fa5c1;padding:22px}
  @media(max-width:560px){
    .aj-grid{grid-template-columns:1fr}
    .aj-head{padding:13px 14px}
    .aj-card{padding:12px}
    /* الجدول يتحول لبطاقات عمودية: لا شيء يخرج عن الشاشة */
    .aj-table-wrap{border:0;border-radius:0;overflow:visible}
    .aj-table{min-width:0;display:block}
    .aj-table thead{display:none}
    .aj-table tbody,.aj-table tr,.aj-table td{display:block;width:auto !important}
    .aj-table tr{border:1px solid #ffffff14;border-radius:12px;background:#0a1424;margin-bottom:8px;padding:8px 10px}
    .aj-table td{border:0;padding:3px 0;text-align:right;font-size:11.5px}
    .aj-table td:first-child{font-weight:800;color:#9fb2cb}
  }
  `;

  async function load() {
    state.data = await api('/api/wa/auto-join/settings');
    return state.data;
  }

  function paint(view) {
    root = view;
    view.innerHTML = `<div class="aj-wrap">
      <style>${CSS}</style>
      <div class="aj-head"><span style="font-size:26px">🔗</span><div><b>الانضمام التلقائي للمجموعات</b><small>روابط chat.whatsapp.com التي تصل في الرسائل تُفحص وتُعالَج حسب السياسة — مرة واحدة لكل رابط وبحدّ يومي.</small></div></div>
      <div id="aj-stats">${statsRow(state.data)}</div>
      <div id="aj-settings">${settingsCard(state.data)}</div>
      <div id="aj-welcome">${welcomeCard(state.data)}</div>
      <div id="aj-process">${processCard()}</div>
      <div id="aj-history">${historyCard(state.data)}</div>
      ${state.message ? `<div class="aj-hint">${esc(state.message)}</div>` : ''}
    </div>`;
    wire();
  }

  function refreshRegions() {
    const s = el('aj-stats'); if (s) s.innerHTML = statsRow(state.data);
    const h = el('aj-history'); if (h) h.innerHTML = historyCard(state.data);
    const g = el('aj-settings'); if (g) g.innerHTML = settingsCard(state.data);
    const w = el('aj-welcome'); if (w) w.innerHTML = welcomeCard(state.data);
    wire();
  }

  function wire() {
    el('aj-save')?.addEventListener('click', save);
    el('aj-join')?.addEventListener('click', () => process(true));
    el('aj-preview')?.addEventListener('click', () => process(false));
    el('aj-clear')?.addEventListener('click', clearHistory);
    el('aj-welcome-save')?.addEventListener('click', saveWelcome);
    el('aj-welcome-test')?.addEventListener('click', testWelcome);
    root?.querySelectorAll('.aj-tab').forEach((button) => button.addEventListener('click', () => {
      state.filter = button.dataset.filter || '';
      refreshRegions();
    }));
  }

  // ── [v8.98.8] 🎉 حفظ إعدادات الترحيب ─────────────────────────────────────
  async function saveWelcome() {
    if (state.busy) return;
    state.busy = true;
    const btn = el('aj-welcome-save');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ جارٍ الحفظ…'; }
    try {
      const payload = {
        welcomeEnabled: !!checked('aj-welcome-enabled'),
        welcomeText: val('aj-welcome-text') || '',
        welcomeCount: Number(val('aj-welcome-count')) || 50,
        welcomeDelayMs: Number(val('aj-welcome-delay')) || 0,
      };
      // [v8.98.8] تحقق محلي — لا نُرسل إعداداً ناقصاً ثم نتعجّب من الفشل
      if (payload.welcomeEnabled && !String(payload.welcomeText).trim()) {
        throw new Error('اكتب نص رسالة الترحيب أولاً — لا معنى للتفعيل بنص فارغ');
      }
      state.data = await api('/api/wa/auto-join/settings', payload);
      state.message = '✅ حُفظ إعداد الترحيب';
      toast('✅ حُفظ إعداد الترحيب (' + payload.welcomeCount + ' مرة)');
      refreshRegions();
    } catch (error) {
      toast('❌ ' + error.message);
      const out = el('aj-welcome-out');
      if (out) out.innerHTML = '<div class="aj-hint" style="color:#c00">❌ ' + esc(error.message) + '</div>';
    } finally {
      state.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = '💾 حفظ الترحيب'; }
    }
  }

  // ── [v8.98.8] 🧪 إرسال تجريبي الآن إلى مجموعة محددة ───────────────────────
  async function testWelcome() {
    if (state.busy) return;
    const groupId = window.prompt('أرسل الترحيب التجريبي إلى أي مجموعة؟\n\nالصق معرّف المجموعة (ينتهي بـ @g.us)، أو رابط دعوة لتحويله:');
    if (!groupId || !groupId.trim()) return;
    const gid = groupId.trim();
    state.busy = true;
    const btn = el('aj-welcome-test');
    const out = el('aj-welcome-out');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ جارٍ الإرسال…'; }
    if (out) out.innerHTML = '<div class="aj-hint">⏳ جارٍ إرسال الترحيب…</div>';
    try {
      const r = await api('/api/wa/auto-join/welcome/test', {
        groupId: gid,
        count: Number(val('aj-welcome-count')) || 50,
        text: val('aj-welcome-text') || '',
      });
      if (out) out.innerHTML = r.ok
        ? '<div class="aj-hint" style="color:#0a0">✅ أُرسلت <b>' + r.sent + '</b> رسالة' +
          (r.failed ? ' · فشلت ' + r.failed : '') + '</div>'
        : '<div class="aj-hint" style="color:#c00">❌ ' + esc(r.error || 'فشل الإرسال') + '</div>';
      toast(r.ok ? '✅ أُرسلت ' + r.sent + ' رسالة' : '❌ ' + (r.error || 'فشل'));
    } catch (error) {
      if (out) out.innerHTML = '<div class="aj-hint" style="color:#c00">❌ ' + esc(error.message) + '</div>';
      toast('❌ ' + error.message);
    } finally {
      state.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = '🧪 جرّب الآن'; }
    }
  }

  async function save() {
    if (state.busy) return;
    state.busy = true;
    const button = el('aj-save'); if (button) { button.disabled = true; button.textContent = '⏳ جارٍ الحفظ…'; }
    try {
      state.data = await api('/api/wa/auto-join/settings', {
        enabled: checked('aj-enabled'),
        dailyLimit: Number(val('aj-daily')) || 0,
        memberThreshold: Number(val('aj-members')) || 0,
        minMembers: Number(val('aj-min-members')) || 0,
        requireJoinRequest: checked('aj-request'),
        notifyTelegram: checked('aj-notify'),
      });
      state.message = '✅ حُفظت الإعدادات';
      toast('✅ حُفظت إعدادات الانضمام');
      refreshRegions();
    } catch (error) {
      state.message = '❌ ' + error.message;
      toast('❌ ' + error.message);
      refreshRegions();
    } finally {
      state.busy = false;
      const btn = el('aj-save'); if (btn) { btn.disabled = false; btn.textContent = '💾 حفظ الإعدادات'; }
    }
  }

  async function process(doJoin) {
    if (state.busy) return;
    const text = val('aj-code').trim();
    const out = el('aj-out');
    if (!text) { if (out) out.textContent = '❌ ألصق رابط الدعوة أو رمزها أولاً'; return; }
    state.busy = true;
    const joinBtn = el('aj-join'); if (joinBtn) joinBtn.disabled = true;
    try {
      if (!doJoin) {
        const code = (text.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{6,80})/i) || [])[1] || text;
        const preview = await api('/api/wa/auto-join/preview?code=' + encodeURIComponent(code));
        const meta = preview.metadata || {};
        if (out) out.textContent = `المجموعة: ${meta.name || meta.jid || '—'}\nالأعضاء: ${meta.members || '—'}\nيتطلب موافقة: ${meta.joinApproval ? 'نعم' : 'لا'}\nقرار الحد: ${preview.skip ? '⛔ ' + (REASON_LABEL[preview.skip.reason] || preview.skip.reason) : '✅ مسموح'}`;
        return;
      }
      const result = await api('/api/wa/auto-join/process', { text });
      state.data = result;
      const parts = [];
      for (const item of result.accepted || []) parts.push(`✅ ${item.status === 'pending' ? 'طلب معلّق' : 'انضم'}: ${item.jid || item.code}`);
      for (const item of result.skipped || []) parts.push(`⏭️ ${item.code}: ${REASON_LABEL[item.reasonCode] || item.reasonCode || item.reason}`);
      for (const item of result.failed || []) parts.push(`❌ ${item.code}: ${item.error || 'فشل'}`);
      if (out) out.textContent = parts.join('\n') || 'لم يُعثر على رابط دعوة في النص';
      toast(parts[0] || 'تمت المعالجة');
      refreshRegions();
    } catch (error) {
      if (out) out.textContent = '❌ ' + error.message;
      toast('❌ ' + error.message);
    } finally {
      state.busy = false;
      const btn = el('aj-join'); if (btn) btn.disabled = false;
    }
  }

  async function clearHistory() {
    if (!window.confirm('مسح سجل الانضمام بالكامل؟')) return;
    try {
      state.data = await api('/api/wa/auto-join/history/clear', {});
      state.message = '🗑️ مُسح السجل';
      refreshRegions();
    } catch (error) { toast('❌ ' + error.message); }
  }

  window.AutoJoinUI = {
    async render(view) {
      root = view;
      view.innerHTML = '<div class="empty">جارٍ تحميل الانضمام التلقائي…</div>';
      try { await load(); paint(view); }
      catch (error) {
        view.innerHTML = `<div class="empty">❌ ${esc(error.message)}<br><br><button class="aj-btn" onclick="window.AutoJoinUI.render(document.getElementById('view'))">إعادة المحاولة</button></div>`;
      }
    },
    refresh() { return load().then(() => { if (root) refreshRegions(); }); },
  };
})();
