/* public/number-info-web.js — [NUMBER-INFO v8.67.0]
   لوحة «معلومات الرقم» + ربط حساب تروكولر.
   بلا مكتبات خارجية، بلا شبكة خارجية: كل شيء من نفس السيرفر.
   تصميم «hacker» داكن مع تدرّجات، SVG مضمّن، عربي RTL، وحركة خفيفة. */
(function () {
  'use strict';
  if (window.NumberInfoUI) return;

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let root = null;
  let phone = '';
  let state = { tc: null, loading: false, report: null, step: 'search', error: '' };

  // [TOKEN-FIX v8.83.0] x-webapp-token إلزامي لـ guard()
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
  const toast = (m) => { if (typeof window.toast === 'function') window.toast(m); };
  const q = (sel) => root && root.querySelector(sel);
  const val = (sel) => q(sel)?.value || '';

  const SOURCE_BADGE = {
    contact: ['#12d18e', 'جهات الاتصال'],
    contacts: ['#12d18e', 'جهات الاتصال'],
    whatsapp: ['#25d366', 'واتساب'],
    truecaller: ['#0f8bff', 'Truecaller'],
    saved: ['#9b8cff', 'دفتر الأسماء'],
  };

  function svgRadar() {
    return `<svg viewBox="0 0 120 120" width="78" height="78" aria-hidden="true">
      <defs><linearGradient id="ni-g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#31d0aa"/><stop offset="1" stop-color="#7b6cff"/></linearGradient></defs>
      <circle cx="60" cy="60" r="46" fill="none" stroke="#31d0aa33" stroke-width="1.5"/>
      <circle cx="60" cy="60" r="30" fill="none" stroke="#31d0aa55" stroke-width="1.5"/>
      <circle cx="60" cy="60" r="14" fill="none" stroke="#7b6cff88" stroke-width="1.5"/>
      <path d="M60 14v92M14 60h92" stroke="#31d0aa22" stroke-width="1"/>
      <path d="M60 60 L95 35" stroke="url(#ni-g)" stroke-width="2.5" stroke-linecap="round"><animateTransform attributeName="transform" type="rotate" from="0 60 60" to="360 60 60" dur="4s" repeatCount="indefinite"/></path>
      <circle cx="60" cy="60" r="4.5" fill="url(#ni-g)"/>
    </svg>`;
  }

  function confidenceRing(score, label) {
    const pct = Math.max(0, Math.min(100, Number(score) || 0));
    const color = pct >= 80 ? '#31d0aa' : pct >= 55 ? '#f6c352' : pct >= 30 ? '#ff9d5c' : '#6b7385';
    return `<div class="ni-ring" style="--p:${pct};--c:${color}">
      <div class="ni-ring-in"><b>${pct}%</b><small>${esc(label || '')}</small></div></div>`;
  }

  function nameCard(report) {
    if (report.name) {
      const [color, label] = SOURCE_BADGE[report.name.source] || ['#8a8fa3', report.name.sourceLabel || 'مصدر'];
      return `<div class="ni-name">
        <div class="ni-avatar">${esc(String(report.name.value).trim().charAt(0))}</div>
        <div class="ni-name-body">
          <div class="ni-name-val">${esc(report.name.value)}</div>
          <div class="ni-name-meta"><span class="ni-pill" style="--c:${color}">${esc(report.name.sourceLabel || label)}</span>
          ${report.whatsapp?.photo ? '<span class="ni-pill" style="--c:#25d366">صورة متاحة</span>' : ''}</div>
        </div>
        ${confidenceRing(report.confidence?.score, report.confidence?.label)}
      </div>`;
    }
    return `<div class="ni-name ni-name-empty">
      <div class="ni-avatar ni-avatar-x">?</div>
      <div class="ni-name-body">
        <div class="ni-name-val">لا يوجد اسم في أي مصدر</div>
        <div class="ni-name-meta">${report.truecaller?.linked ? '<span class="ni-pill" style="--c:#0f8bff">تروكولر لم يجد اسماً</span>' : '<span class="ni-pill" style="--c:#8a8fa3">تروكولر غير مربوط</span>'}</div>
      </div>
      ${confidenceRing(0, 'لا اسم')}
    </div>`;
  }

  function factsGrid(report) {
    const c = report.country || {};
    const wa = report.whatsapp || {};
    const tc = report.truecaller || {};
    const facts = [
      ['🌍 الدولة', `${c.flag || ''} ${c.name || '—'}${c.iso ? ' · ' + c.iso : ''}`, c.capital ? `العاصمة: ${c.capital} · ${c.tz || ''}` : ''],
      ['📱 نوع الخط', report.line?.label || '—', ''],
      ['💬 واتساب', wa.exists === true ? 'مسجّل ✅' : wa.exists === false ? 'غير مسجّل ❌' : 'لم يُتحقق', wa.about ? `الوصف: ${wa.about}` : ''],
      ['🏢 حساب أعمال', wa.business ? (wa.business.category || 'نعم') : 'لا', wa.business?.description || ''],
      ['🔗 تروكولر', tc.linked ? (tc.found ? 'وجد اسماً' : 'لا اسم') : 'غير مربوط', tc.spam?.score ? `سمعة: ${tc.spam.score}` : ''],
      ['🕓 التوقيت', `${c.tz || '—'}`, ''],
    ];
    return `<div class="ni-facts">${facts.map(([k, v, sub]) => `
      <div class="ni-fact"><span class="ni-fact-k">${esc(k)}</span><span class="ni-fact-v">${esc(v)}</span>${sub ? `<span class="ni-fact-s">${esc(sub)}</span>` : ''}</div>`).join('')}</div>`;
  }

  // [NUMBER-INFO v8.74.0] شرح مباشر: الكود الذي تكتبه في واتساب مع الرقم
  const USAGE_CSS = `.ni-usage{margin-top:12px;border:1px solid #2b3a4d;border-radius:12px;padding:12px;background:#0d1620}
.ni-usage-t{font-size:12.5px;font-weight:700;margin-bottom:8px;color:#9fd9ff}
.ni-usage-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:11.5px;color:#8494a8}
.ni-usage-row code{background:#08101a;border:1px solid #24384d;border-radius:7px;padding:5px 9px;color:#31d0aa;font-family:ui-monospace,Menlo,monospace}
.ni-usage-h{margin-top:8px;font-size:11px;color:#8494a8;line-height:1.8}
.ni-usage-h code{background:#08101a;border:1px solid #24384d;border-radius:5px;padding:1px 5px;color:#f6c352}`;
  function usageCard() {
    return `<div class="ni-usage">
      <div class="ni-usage-t">📲 كيف تطلب معلومات أي رقم من واتساب</div>
      <div class="ni-usage-row"><code dir="ltr">/من +249114375739</code><span>أو</span><code dir="ltr">/من 0912345678</code></div>
      <div class="ni-usage-h">الكود قابل للتغيير من بطاقة «معلومات الرقم» في قائمة الميزات أدناه — اكتب مثلاً <code dir="ltr">/رقم</code> بدل <code dir="ltr">/من</code>.</div>
    </div>`;
  }

  function tcPanel(tc, status) {
    if (status?.linked) {
      return `<div class="ni-tc ni-tc-on">
        <div class="ni-tc-head"><span class="ni-dot"></span> حساب تروكولر مربوط</div>
        <div class="ni-tc-rows">
          <div><span>الرقم</span><b dir="ltr">${esc(status.phone || '—')}</b></div>
          <div><span>التوكن</span><b dir="ltr">${esc(status.maskedToken || '—')}</b></div>
          <div><span>عمليات بحث</span><b>${Number(status.searches) || 0}</b></div>
        </div>
        <div class="ni-row">
          <button class="ni-btn alt" id="ni-tc-selftest" type="button">🩺 فحص الاتصال</button>
          <button class="ni-btn alt" id="ni-tc-refresh" type="button">↻ تحديث الحالة</button>
          <button class="ni-btn danger" id="ni-tc-logout" type="button">فصل الحساب</button>
        </div>
        <div class="ni-sess">
          <div class="ni-sess-head">🔐 نسخة الجلسة ككود</div>
          <p class="ni-hint">احفظ هذا الكود في مكان آمن. يستعيد الجلسة على أي سيرفر أو بعد إعادة التثبيت — بلا رقم وبلا رمز تحقق.</p>
          <div class="ni-row">
            <button class="ni-btn alt" id="ni-sess-export" type="button">⤓ استخراج كود الجلسة</button>
            <button class="ni-btn alt" id="ni-sess-copy" type="button" hidden>⧉ نسخ</button>
          </div>
          <textarea class="ni-input ni-textarea" id="ni-sess-out" readonly hidden dir="ltr" placeholder="سيظهر الكود هنا"></textarea>
          <p class="ni-hint">داخل واتساب: <code dir="ltr">/جلسة تصدير</code> يعطيك نفس الكود، و<code dir="ltr">/جلسة استعادة &lt;الكود&gt;</code> يستعيده.</p>
        </div>
      </div>`;
    }
    if (status?.pending) {
      return `<div class="ni-tc ni-tc-code">
        <div class="ni-tc-head"><span class="ni-dot amber"></span> أدخل رمز التحقق</div>
        <p class="ni-hint">أرسلنا رمزاً إلى <b dir="ltr">${esc(status.pending.phone)}</b>. الصقه هنا خلال 10 دقائق.</p>
        <div class="ni-row">
          <input class="ni-input ni-code" id="ni-tc-code" inputmode="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="رمز التحقق" maxlength="10" dir="ltr">
          <button class="ni-btn" id="ni-tc-verify" type="button">تأكيد الرمز</button>
        </div>
        <div class="ni-row"><button class="ni-btn alt" id="ni-tc-restart" type="button">إرسال رمز جديد</button></div>
      </div>`;
    }
    return `<div class="ni-tc">
      <div class="ni-tc-head"><span class="ni-dot off"></span> حساب تروكولر غير مربوط</div>
      <div class="ni-row"><button class="ni-btn alt" id="ni-tc-selftest" type="button">🩺 فحص الاتصال بتروكولر أولاً</button></div>
      <div id="ni-tc-selftest-out"></div>
      <p class="ni-hint">اربط حسابك ليظهر الاسم في كل بحث. تُخزَّن الجلسة مشفّرة على السيرفر ولا تُعرض كاملة أبداً.</p>
      <div class="ni-tabs" role="tablist">
        <button class="ni-tab is-on" data-tc-tab="otp" type="button">رمز التحقق</button>
        <button class="ni-tab" data-tc-tab="token" type="button">لصق توكن</button>
        <button class="ni-tab" data-tc-tab="restore" type="button">استعادة جلسة</button>
      </div>
      <div class="ni-tc-body" data-tc-body="otp">
        <div class="ni-row">
          <input class="ni-input" id="ni-tc-phone" placeholder="+249912345678" dir="ltr" autocomplete="tel">
          <button class="ni-btn" id="ni-tc-send" type="button">إرسال الرمز</button>
        </div>
        <p class="ni-hint">إن لم يصل الرمز، تقدر تلصق توكن الجلسة من تبويب «لصق توكن».</p>
      </div>
      <div class="ni-tc-body" data-tc-body="token" hidden>
        <textarea class="ni-input ni-textarea" id="ni-tc-token" placeholder="الصق installationId أو accessToken" dir="ltr"></textarea>
        <div class="ni-row"><button class="ni-btn" id="ni-tc-save" type="button">حفظ التوكن</button></div>
      </div>
      <div class="ni-tc-body" data-tc-body="restore" hidden>
        <p class="ni-hint">الصق كود الجلسة الذي حصلت عليه سابقاً من <code dir="ltr">/جلسة تصدير</code> أو من هذه البطاقة.</p>
        <textarea class="ni-input ni-textarea" id="ni-sess-in" placeholder="TC1-…" dir="ltr"></textarea>
        <div class="ni-row"><button class="ni-btn" id="ni-sess-import" type="button">استعادة الجلسة</button></div>
      </div>
    </div>`;
  }

  function reportPanel(report) {
    return `<div class="ni-result ni-enter">
      <div class="ni-result-head">
        <div><div class="ni-num" dir="ltr">${esc(report.pretty)}</div>
        <div class="ni-sub">${esc(report.country?.name || '')} · ${esc(report.line?.label || '')}${report.cached ? ' · من الذاكرة' : ''}</div></div>
        <button class="ni-btn alt" id="ni-copy" type="button">⧉ نسخ النص</button>
      </div>
      ${nameCard(report)}
      ${factsGrid(report)}
      ${usageCard()}
      ${report.candidates?.length > 1 ? `<div class="ni-alt"><b>مصادر أخرى:</b> ${report.candidates.map((c) => `<span>${esc(c.name)} <i>${esc(c.sourceLabel)}</i></span>`).join('')}</div>` : ''}
      ${report.truecaller?.message && !report.truecaller.found ? `<div class="ni-warn">${esc(report.truecaller.message)}</div>` : ''}
    </div>`;
  }

  function shell() {
    return `<style>${USAGE_CSS}

      .ni{--bg:#0b0f14;--card:#111823;--line:#1e2a38;--txt:#dbe6f2;--mut:#8494a8;--acc:#31d0aa;--acc2:#7b6cff;
        direction:rtl;color:var(--txt);font-family:'Segoe UI',Tahoma,system-ui,sans-serif;display:grid;gap:14px;padding-bottom:34px}
      .ni *{box-sizing:border-box}
      .ni-hero{position:relative;overflow:hidden;border-radius:20px;padding:22px;display:flex;gap:16px;align-items:center;
        background:radial-gradient(120% 140% at 90% 0%,#1b2b44 0%,#0d1420 55%,#0a0e14 100%);border:1px solid var(--line)}
      .ni-hero:before{content:'';position:absolute;inset:0;background-image:linear-gradient(#31d0aa10 1px,transparent 1px),linear-gradient(90deg,#31d0aa10 1px,transparent 1px);background-size:26px 26px;mask-image:radial-gradient(70% 90% at 20% 10%,#000,transparent)}
      .ni-hero h2{margin:0 0 6px;font-size:20px;letter-spacing:.2px}
      .ni-hero p{margin:0;color:var(--mut);font-size:12.5px;line-height:1.8;max-width:62ch}
      .ni-hero .ni-svg{filter:drop-shadow(0 0 14px #31d0aa55);flex:0 0 auto}
      .ni-card{background:linear-gradient(180deg,#121a26,#0e141d);border:1px solid var(--line);border-radius:16px;padding:16px}
      .ni-card h3{margin:0 0 10px;font-size:14.5px;display:flex;align-items:center;gap:8px}
      .ni-card h3:after{content:'';flex:1;height:1px;background:linear-gradient(90deg,var(--line),transparent)}
      .ni-search{display:flex;gap:8px;flex-wrap:wrap}
      .ni-input{flex:1;min-width:180px;background:#0a0f16;border:1px solid #24384d;border-radius:11px;padding:12px 14px;color:var(--txt);font:inherit;font-size:15px;transition:.18s}
      .ni-input:focus{outline:none;border-color:var(--acc);box-shadow:0 0 0 3px #31d0aa22}
      .ni-input.ni-code{letter-spacing:.22em;text-align:center;font-size:18px;max-width:230px;font-family:ui-monospace,Menlo,monospace}
      .ni-textarea{min-height:88px;resize:vertical;font-size:13px}
      .ni-btn{border:0;border-radius:11px;padding:12px 18px;font:inherit;font-weight:600;cursor:pointer;color:#04110d;
        background:linear-gradient(135deg,#3ae0b6,#31d0aa);box-shadow:0 8px 22px #31d0aa33;transition:.18s}
      .ni-btn:hover{transform:translateY(-1px);box-shadow:0 10px 26px #31d0aa44}
      .ni-btn:disabled{opacity:.55;cursor:progress;transform:none}
      .ni-btn.alt{background:#18222f;color:var(--txt);border:1px solid #26374a;box-shadow:none}
      .ni-btn.danger{background:#2a1520;color:#ff8f9e;border:1px solid #4a2230;box-shadow:none}
      .ni-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
      .ni-hint{color:var(--mut);font-size:12px;line-height:1.8;margin:8px 0 0}
      .ni-result{display:grid;gap:12px;animation:ni-in .35s ease}
      .ni-enter{animation:ni-in .35s ease}
      @keyframes ni-in{from{opacity:0;transform:translateY(9px)}to{opacity:1;transform:none}}
      .ni-result-head{display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap}
      .ni-num{font-size:22px;font-weight:700;letter-spacing:.5px;background:linear-gradient(90deg,#5ff0cd,#9d8bff);-webkit-background-clip:text;background-clip:text;color:transparent}
      .ni-sub{color:var(--mut);font-size:12px;margin-top:3px}
      .ni-name{display:flex;align-items:center;gap:14px;padding:16px;border-radius:16px;background:linear-gradient(135deg,#0f2a26,#131a2b);border:1px solid #1d3a38}
      .ni-name-empty{background:linear-gradient(135deg,#161a22,#12161d);border-color:#242c38}
      .ni-avatar{width:52px;height:52px;border-radius:15px;display:grid;place-items:center;font-size:23px;font-weight:700;
        background:linear-gradient(135deg,#31d0aa,#7b6cff);color:#06110e;flex:0 0 auto}
      .ni-avatar-x{background:#222c3a;color:#7d8b9e}
      .ni-name-body{flex:1;min-width:0}
      .ni-name-val{font-size:18px;font-weight:700;overflow-wrap:anywhere}
      .ni-name-meta{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
      .ni-pill{--c:#8a8fa3;font-size:11px;padding:3px 9px;border-radius:999px;border:1px solid color-mix(in srgb,var(--c) 45%,transparent);color:color-mix(in srgb,var(--c) 85%,#fff 15%);background:color-mix(in srgb,var(--c) 14%,transparent)}
      .ni-ring{--p:0;--c:#31d0aa;width:74px;height:74px;border-radius:50%;flex:0 0 auto;display:grid;place-items:center;
        background:conic-gradient(var(--c) calc(var(--p)*1%),#1c2634 0);position:relative}
      .ni-ring:after{content:'';position:absolute;inset:6px;border-radius:50%;background:#0d141d}
      .ni-ring-in{position:relative;text-align:center;line-height:1.15}
      .ni-ring-in b{display:block;font-size:15px}
      .ni-ring-in small{font-size:8.5px;color:var(--mut)}
      .ni-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:9px}
      .ni-fact{background:#0d1520;border:1px solid #1b2735;border-radius:12px;padding:11px 13px;display:grid;gap:3px}
      .ni-fact-k{font-size:11.5px;color:var(--mut)}
      .ni-fact-v{font-size:14px;font-weight:600}
      .ni-fact-s{font-size:11px;color:#6e7f94;overflow-wrap:anywhere}
      .ni-alt{font-size:12px;color:var(--mut);display:flex;gap:10px;flex-wrap:wrap;align-items:center}
      .ni-alt span{background:#101a26;border:1px solid #1d2a3a;border-radius:9px;padding:5px 10px;color:var(--txt)}
      .ni-alt i{opacity:.6;font-style:normal;font-size:10.5px}
      .ni-warn{font-size:12px;color:#ffbf7a;background:#241a0f;border:1px solid #3d2a14;border-radius:11px;padding:10px 12px}
      .ni-tc{border-radius:16px;padding:15px;border:1px solid var(--line);background:linear-gradient(180deg,#101823,#0c1219)}
      .ni-tc-on{border-color:#1c4136;background:linear-gradient(180deg,#0e2320,#0c1419)}
      .ni-tc-code{border-color:#3d3115;background:linear-gradient(180deg,#1d1809,#0e1319)}
      .ni-tc-head{display:flex;align-items:center;gap:8px;font-weight:700;font-size:14px}
      .ni-dot{width:9px;height:9px;border-radius:50%;background:#31d0aa;box-shadow:0 0 0 4px #31d0aa22;animation:ni-pulse 2s infinite}
      .ni-dot.amber{background:#f6c352;box-shadow:0 0 0 4px #f6c35222}
      .ni-dot.off{background:#59677a;box-shadow:none;animation:none}
      @keyframes ni-pulse{50%{box-shadow:0 0 0 8px #31d0aa0f}}
      .ni-tc-rows{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-top:11px}
      .ni-tc-rows>div{background:#0a1119;border:1px solid #1b2735;border-radius:11px;padding:9px 11px;display:grid;gap:2px}
      .ni-tc-rows span{font-size:10.5px;color:var(--mut)}
      .ni-tabs{display:flex;gap:6px;margin:12px 0 8px}
      .ni-tab{background:#111a25;border:1px solid #22303f;color:var(--mut);border-radius:9px;padding:7px 13px;cursor:pointer;font:inherit;font-size:12.5px}
      .ni-tab.is-on{background:#16283a;color:var(--txt);border-color:#2d4a63}
      .ni-busy{display:flex;align-items:center;gap:10px;color:var(--acc);font-size:13px}
      .ni-sess{margin-top:12px;padding-top:12px;border-top:1px dashed #24384d}
      .ni-sess-head{font-size:12.5px;font-weight:700;margin-bottom:4px;color:#9d8bff}
      .ni-selftest{margin-top:11px;border:1px solid #1d2a3a;border-radius:12px;padding:11px;background:#0a1119}
      .ni-st-head{font-size:12.5px;font-weight:700;margin-bottom:8px}
      .ni-st-head.ok{color:#31d0aa}.ni-st-head.bad{color:#ff9d9d}
      .ni-st-rows{display:grid;gap:6px}
      .ni-st-row{display:grid;grid-template-columns:16px auto 1fr;gap:7px;align-items:baseline;font-size:11.5px}
      .ni-st-row span.ok{color:#31d0aa}.ni-st-row span.bad{color:#ff9d9d}
      .ni-st-row b{font-weight:600;color:var(--txt)}
      .ni-st-row i{font-style:normal;color:var(--mut);overflow-wrap:anywhere;direction:ltr;text-align:left}
      .ni-spin{width:16px;height:16px;border-radius:50%;border:2px solid #31d0aa33;border-top-color:var(--acc);animation:ni-sp .8s linear infinite}
      @keyframes ni-sp{to{transform:rotate(360deg)}}
      @media(max-width:560px){.ni-hero{flex-direction:column;text-align:center}.ni-hero p{max-width:none}.ni-num{font-size:19px}}
    </style>
    <div class="ni">
      <header class="ni-hero">
        <div class="ni-svg">${svgRadar()}</div>
        <div>
          <h2>🛰️ معلومات الرقم</h2>
          <p>أدخل أي رقم ليظهر الاسم من مصادرك: جهات الاتصال، واتساب، ثم تروكولر. الدولة ونوع الخط يُحسبان فوراً بلا شبكة، وكل نتيجة تظهر مع نسبة ثقة ومصدرها — بلا تخمين.</p>
        </div>
      </header>

      <section class="ni-card">
        <h3>🔍 بحث</h3>
        <div class="ni-search">
          <input class="ni-input" id="ni-num" inputmode="tel" placeholder="+249912345678 أو 0912345678" dir="ltr" autocomplete="tel">
          <button class="ni-btn" id="ni-go" type="button">تحليل الرقم</button>
        </div>
        <p class="ni-hint">يقبل الصيغ: <code dir="ltr">+249…</code> · <code dir="ltr">00249…</code> · <code dir="ltr">09…</code> · أرقام عربية ٠١٢…</p>
        <div id="ni-status"></div>
      </section>

      <section id="ni-out">${state.report ? reportPanel(state.report) : ''}</section>

      <section class="ni-card">
        <h3>🔗 حساب تروكولر</h3>
        <div id="ni-tc">${state.tc ? tcPanel(state.tc.status, state.tc.status) : '<div class="ni-busy"><span class="ni-spin"></span>جارٍ قراءة حالة الحساب…</div>'}</div>
      </section>
    </div>`;
  }

  function drawStatus(message, busy) {
    const box = q('#ni-status');
    if (!box) return;
    box.innerHTML = message ? `<div class="ni-row ${busy ? 'ni-busy' : ''}">${busy ? '<span class="ni-spin"></span>' : ''}<span style="color:${busy ? '#31d0aa' : '#ff9d9d'};font-size:13px">${esc(message)}</span></div>` : '';
  }

  async function search() {
    const number = val('#ni-num').trim();
    if (!number) { drawStatus('أدخل رقماً أولاً'); return; }
    const btn = q('#ni-go');
    btn.disabled = true;
    drawStatus('جارٍ التحليل عبر المصادر…', true);
    try {
      const report = await api('/api/my-msgs/number-info?phone=' + encodeURIComponent(phone) + '&number=' + encodeURIComponent(number));
      state.report = report;
      q('#ni-out').innerHTML = reportPanel(report);
      drawStatus('');
      wireResult();
      await loadTc();
    } catch (error) {
      drawStatus('❌ ' + error.message);
    } finally { btn.disabled = false; }
  }

  function wireResult() {
    q('#ni-copy')?.addEventListener('click', async () => {
      try {
        const data = await api('/api/my-msgs/number-info/text?phone=' + encodeURIComponent(phone) + '&number=' + encodeURIComponent(state.report.number || val('#ni-num')));
        await navigator.clipboard.writeText(data.text);
        toast('📋 تم نسخ التقرير');
      } catch (error) { toast('❌ ' + error.message); }
    });
  }

  async function loadTc() {
    try {
      state.tc = await api('/api/my-msgs/truecaller');
      q('#ni-tc').innerHTML = tcPanel(state.tc.status, state.tc.status);
      wireTc();
    } catch (error) {
      q('#ni-tc').innerHTML = `<div class="ni-warn">${esc(error.message)}</div>`;
    }
  }

  function wireTc() {
    root.querySelectorAll('[data-tc-tab]').forEach((tab) => tab.addEventListener('click', () => {
      root.querySelectorAll('[data-tc-tab]').forEach((t) => t.classList.toggle('is-on', t === tab));
      root.querySelectorAll('[data-tc-body]').forEach((body) => { body.hidden = body.dataset.tcBody !== tab.dataset.tcTab; });
    }));

    q('#ni-tc-send')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      try {
        const res = await api('/api/my-msgs/truecaller/start', { phoneNumber: val('#ni-tc-phone') });
        toast('📨 ' + (res.message || 'أُرسل الرمز'));
        await loadTc();
      } catch (error) {
        // [TRUECALLER v8.70.0] رفض المزوّد ⇒ نعرض السبب ونقترح البديل فوراً
        toast('❌ ' + error.message);
        const box = q('#ni-tc') || q('#ni-tc-selftest-out');
        if (box) {
          const warn = document.createElement('div');
          warn.className = 'ni-warn';
          warn.style.marginTop = '10px';
          warn.innerHTML = `⚠️ ${esc(error.message)}<br><span style="opacity:.85">جرّب تبويب <b>«لصق توكن»</b> أو <b>«استعادة جلسة»</b> — الربط بالرقم محجوب من تروكولر مؤقتاً.</span>`;
          box.appendChild(warn);
        }
        await loadTc();
      }
      finally { btn.disabled = false; }
    });

    q('#ni-tc-verify')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      try {
        await api('/api/my-msgs/truecaller/verify', { code: val('#ni-tc-code') });
        toast('✅ تم ربط حساب تروكولر');
        await loadTc();
      } catch (error) { toast('❌ ' + error.message); }
      finally { btn.disabled = false; }
    });

    q('#ni-tc-restart')?.addEventListener('click', async () => {
      try { await api('/api/my-msgs/truecaller/start', { phoneNumber: state.tc?.status?.pending?.phone || val('#ni-tc-phone') || '' }); toast('📨 أُرسل رمز جديد'); await loadTc(); }
      catch (error) { toast('❌ ' + error.message); }
    });

    q('#ni-tc-save')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      try { await api('/api/my-msgs/truecaller/token', { token: val('#ni-tc-token') }); toast('✅ حُفظ التوكن'); await loadTc(); }
      catch (error) { toast('❌ ' + error.message); }
      finally { btn.disabled = false; }
    });

    q('#ni-sess-export')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      try {
        const r = await api('/api/my-msgs/truecaller/export');
        const out = q('#ni-sess-out');
        out.hidden = false; out.value = r.code;
        q('#ni-sess-copy').hidden = false;
        toast('🔐 كود الجلسة جاهز');
      } catch (error) { toast('❌ ' + error.message); }
      finally { btn.disabled = false; }
    });
    q('#ni-sess-copy')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(q('#ni-sess-out').value); toast('📋 نُسخ الكود'); }
      catch { toast('انسخه يدوياً من الصندوق'); }
    });
    q('#ni-sess-import')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      try {
        await api('/api/my-msgs/truecaller/import', { code: val('#ni-sess-in') });
        toast('✅ استُعيدت الجلسة');
        await loadTc();
      } catch (error) { toast('❌ ' + error.message); }
      finally { btn.disabled = false; }
    });

    q('#ni-tc-logout')?.addEventListener('click', async () => {
      if (!window.confirm('فصل حساب تروكولر؟')) return;
      try { await api('/api/my-msgs/truecaller/logout', {}); toast('تم الفصل'); await loadTc(); }
      catch (error) { toast('❌ ' + error.message); }
    });

    q('#ni-tc-refresh')?.addEventListener('click', () => loadTc());

    q('#ni-tc-selftest')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      const box = q('#ni-tc-selftest-out') || q('#ni-tc');
      btn.disabled = true;
      const holder = document.createElement('div');
      holder.className = 'ni-selftest';
      holder.innerHTML = '<div class="ni-busy"><span class="ni-spin"></span>جارٍ فحص DNS ونقاط تروكولر من السيرفر…</div>';
      box.appendChild(holder);
      try {
        const probe = state.tc?.status?.pending?.phone || val('#ni-tc-phone') || '';
        const r = await api('/api/my-msgs/truecaller/selftest' + (probe ? '?probe=' + encodeURIComponent(probe) : ''));
        holder.innerHTML = `<div class="ni-st-head ${r.ok ? 'ok' : 'bad'}">${r.ok ? '✅' : '❌'} ${esc(r.verdict || '')}</div>
          ${r.otpDelivery === false ? '<div class="ni-warn" style="margin-bottom:8px">🚫 تروكولر <b>لم يقبل إرسال رمز</b> فعلياً — الربط بالرقم متوقف من جهتهم. استخدم «لصق توكن» أو «استعادة جلسة».</div>' : ''}
          <div class="ni-st-rows">${(r.steps || []).map((st) => `<div class="ni-st-row"><span class="${st.ok ? 'ok' : 'bad'}">${st.ok ? '✓' : '✗'}</span><b>${esc(st.name)}</b><i dir="auto">${esc(st.detail)}</i></div>`).join('')}</div>
          <div class="ni-hint">النقاط: <code dir="ltr">${esc(r.base?.account || '')}</code> · <code dir="ltr">${esc(r.base?.search || '')}</code></div>`;
      } catch (error) {
        holder.innerHTML = `<div class="ni-warn">❌ ${esc(error.message)}</div>`;
      } finally { btn.disabled = false; }
    });
  }

  function mount(host, options = {}) {
    root = host;
    phone = String(options.phone || '');
    root.innerHTML = shell();
    q('#ni-go')?.addEventListener('click', search);
    q('#ni-num')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
    if (options.number) { q('#ni-num').value = options.number; search(); }
    else loadTc();
  }

  window.NumberInfoUI = { mount, search };
})();
