(()=>{
 'use strict';let token=location.hash.slice(1);history.replaceState(null,'',location.pathname);let overview=null,page='home',repo='',path='',branch='',file=null;const view=document.getElementById('view'),title=document.getElementById('title');const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const el=id=>document.getElementById(id);const v=id=>el(id)?.value||'';
 const api=async(path,body)=>{const r=await fetch('/api/developer/'+path,{method:body?'POST':'GET',headers:{'x-developer-token':token,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'});const data=await r.json();if(!r.ok)throw Error(data.error||'فشل الطلب');return data};
 async function action(button,fn){if(button)button.disabled=true;try{await fn()}catch(e){alert(e.message)}finally{if(button)button.disabled=false}}
 function show(p){if(window.__waTimer)clearTimeout(window.__waTimer);page=p;document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('on',b.dataset.page===p));title.textContent=({home:'نظرة عامة',users:'المستخدمون',system:'النظام والعمال',economy:'الاقتصاد والقنوات',broadcast:'البث',github:'GitHub والملفات',ai:'مساعد الكود',texts:'نصوص البوت',sites:'المواقع المؤقتة',diagnostics:'تشخيص السيرفر',serverfiles:'ملفات السيرفر',shell:'الشِل',replydiag:'تشخيص الرد',backup:'نسخ إعدادات المستخدمين',medialib:'مكتبة التنزيل',vault:'خزنة الجلسات'})[p];if(p==='home')return home();if(p==='users')return users();if(p==='system')return system();if(p==='economy')return economy();if(p==='broadcast')return broadcast();if(p==='github')return github();if(p==='ai')return ai();if(p==='texts')return texts();if(p==='sites')return sites();if(p==='diagnostics')return diagnostics();if(p==='serverfiles')return serverfiles();if(p==='replydiag')return replydiag();if(p==='backup')return backupPage();if(p==='medialib')return medialib();if(p==='vault')return vault();shell()}
 function home(){const st=overview.stats||{},w=st.workers||{};view.innerHTML=`<div class="hero"><h2>أهلاً بك في مركز القيادة ✦</h2><p>إدارة منفصلة للمطوّر فقط. افتح GitHub، راجع الملفات، اسأل مساعد الكود أو شغّل أمرك في الشِل.</p></div><div class="grid"><div class="card"><div class="label">المستخدمون</div><div class="metric">${esc(st.users)}</div><div class="note">إجمالي الحسابات</div></div><div class="card"><div class="label">Workers النشطة</div><div class="metric">${esc(w.running??'—')}</div><div class="note">من نظام البوت</div></div><div class="card"><div class="label">ذاكرة العملية</div><div class="metric">${esc(st.memoryMB)} <small>MB</small></div></div><div class="card"><div class="label">GitHub</div><div class="metric">${overview.githubConfigured?'متصل':'غير مضبوط'}</div><div class="note">التوكن لا يُعرض في المتصفح</div></div></div><div class="card"><h3>✦ نموذج مساعد الكود</h3><div class="note">يستخدم النموذج الحالي من قسم الذكاء: ${esc(overview.model)}. المساعد يقترح ولا يحفظ أي ملف تلقائياً.</div></div>`}
 async function users(){view.innerHTML=`<section class="card"><h2>♙ المستخدمون</h2><div class="note">البحث بالاسم أو المعرّف. يمكنك تعديل النقاط والفئة أو الحظر؛ لا تُعرض مفاتيح أو بيانات جلسات.</div><div class="row"><input class="grow" id="user-search" placeholder="ابحث عن مستخدم"><button class="primary" id="user-find">بحث</button></div><div id="user-list" class="list"></div></section>`;async function load(){const items=await api('users?q='+encodeURIComponent(v('user-search'))),box=el('user-list');box.replaceChildren();for(const u of items){const d=document.createElement('details');d.className='card';const summary=document.createElement('summary');summary.textContent=`${u.name||u.username||'مستخدم'} · ${u.id} · ${u.points} نقطة`;d.append(summary);const info=document.createElement('p');info.className='note';info.textContent=`الفئة: ${u.tier} · الأرقام: ${u.numbers} · ${u.banned?'محظور':'نشط'}`;d.append(info);const amount=document.createElement('input');amount.type='number';amount.placeholder='النقاط: قيمة موجبة للإضافة أو سالبة للخصم';d.append(amount);const row=document.createElement('div');row.className='row';const points=document.createElement('button');points.className='secondary';points.textContent='تعديل النقاط';points.onclick=()=>action(points,async()=>{if(!confirm('تعديل نقاط هذا المستخدم؟'))return;await api('users',{id:u.id,action:'points',amount:Number(amount.value)});await load()});const tier=document.createElement('select');for(const name of ['free','pro','promax','khariq','khariqpro','mizaj']){const opt=document.createElement('option');opt.value=name;opt.textContent=name;opt.selected=name===u.tier;tier.append(opt)}tier.style.width='auto';const tierBtn=document.createElement('button');tierBtn.className='secondary';tierBtn.textContent='تغيير الفئة';tierBtn.onclick=()=>action(tierBtn,async()=>{if(!confirm('تغيير فئة المستخدم؟'))return;await api('users',{id:u.id,action:'tier',tier:tier.value});await load()});const ban=document.createElement('button');ban.className='secondary';ban.textContent=u.banned?'إلغاء الحظر':'حظر';ban.onclick=()=>action(ban,async()=>{if(!confirm('تغيير حالة حظر المستخدم؟'))return;await api('users',{id:u.id,action:'ban',banned:!u.banned});await load()});row.append(points,tier,tierBtn,ban);d.append(row);box.append(d)}if(!items.length)box.textContent='لا توجد نتائج.'}el('user-find').onclick=e=>action(e.currentTarget,load);await load()}
 async function system(){view.innerHTML='<section class="card">جارٍ تحميل حالة النظام…</section>';try{const workers=await api('workers');if(page!=='system')return;view.innerHTML=`<section class="card"><h2>◉ النظام والعمال</h2><div class="note">حالة الاتصال كما يسجّلها البوت. إعادة الاتصال طلب وليست ضماناً لنجاحها.</div><div class="row"><button class="secondary" id="maintenance-on">تفعيل الصيانة</button><button class="secondary" id="maintenance-off">إيقاف الصيانة</button><button class="secondary" id="workers-refresh">تحديث</button></div><div id="worker-list" class="list"></div></section>`;for(const w of workers){const item=document.createElement('div');item.className='card';const label=document.createElement('div');label.textContent=`${w.userId} · ${w.status} · واتساب ${w.whatsappConnected?'متصل':'غير متصل'}`;item.append(label);const errors=document.createElement('div');errors.className='note';errors.textContent=(w.errors||[]).join(' | ');item.append(errors);const b=document.createElement('button');b.className='secondary';b.textContent='طلب إعادة الاتصال';b.onclick=()=>action(b,async()=>{if(!confirm('طلب إعادة الاتصال؟'))return;const result=await api('workers/restart',{id:w.userId});alert(result.message)});item.append(b);el('worker-list').append(item)}el('maintenance-on').onclick=e=>action(e.currentTarget,async()=>{if(confirm('تفعيل الصيانة؟')){await api('maintenance',{enabled:true});alert('تم تفعيل الصيانة في الذاكرة')}});el('maintenance-off').onclick=e=>action(e.currentTarget,async()=>{await api('maintenance',{enabled:false});alert('تم إيقاف الصيانة')});el('workers-refresh').onclick=()=>system()}catch(e){view.innerHTML=`<div class="card">${esc(e.message)}</div>`}}
 async function economy(){view.innerHTML='<section class="card">جارٍ تحميل الإعدادات…</section>';try{const [prices,guard]=await Promise.all([api('economy'),api('guard')]);if(page!=='economy')return;view.innerHTML=`<section class="card"><h2>◈ أسعار الفئات</h2><div class="note">أدخل صفراً لإعادة السعر الافتراضي.</div><div id="price-list" class="list"></div></section><section class="card"><h2>◈ الاشتراك الإجباري</h2><div class="note">الحالة: ${guard.enabled?'مفعّل':'معطّل'}</div><div class="row"><button id="guard-toggle" class="secondary">${guard.enabled?'تعطيل':'تفعيل'}</button></div><div id="guard-list" class="list"></div><label>معرّف القناة</label><input id="g-id" placeholder="@channel أو -100…" dir="ltr"><label>اسم القناة</label><input id="g-name"><label>الرابط</label><input id="g-url" placeholder="https://t.me/..." dir="ltr"><div class="row"><button id="g-add" class="primary">إضافة القناة</button></div><label>رسالة الاشتراك الإجباري — استخدم {channels}</label><textarea id="g-msg">${esc(guard.message)}</textarea><button id="g-save" class="secondary">حفظ الرسالة</button></section>`;for(const p of prices){const row=document.createElement('div');row.className='row';const name=document.createElement('span');name.textContent=p.label;const input=document.createElement('input');input.type='number';input.value=p.price;input.style.width='130px';const b=document.createElement('button');b.className='secondary';b.textContent='حفظ';b.onclick=()=>action(b,async()=>{if(!confirm('تغيير السعر؟'))return;await api('economy',{key:p.key,price:Number(input.value)});alert('تم الحفظ')});row.append(name,input,b);el('price-list').append(row)}for(const c of guard.channels){const row=document.createElement('div');row.className='row';const name=document.createElement('span');name.textContent=c.name+' · '+c.id;const b=document.createElement('button');b.className='secondary';b.textContent='حذف';b.onclick=()=>action(b,async()=>{if(confirm('حذف القناة من الاشتراك الإجباري؟')){await api('guard',{action:'remove',id:c.id});await economy()}});row.append(name,b);el('guard-list').append(row)}el('guard-toggle').onclick=e=>action(e.currentTarget,async()=>{await api('guard',{action:'toggle',enabled:!guard.enabled});await economy()});el('g-add').onclick=e=>action(e.currentTarget,async()=>{await api('guard',{action:'add',id:v('g-id'),name:v('g-name'),url:v('g-url')});await economy()});el('g-save').onclick=e=>action(e.currentTarget,async()=>{await api('guard',{action:'message',message:v('g-msg')});alert('تم الحفظ')})}catch(e){view.innerHTML=`<div class="card">${esc(e.message)}</div>`}}
 async function broadcast(){view.innerHTML=`<section class="card"><h2>✉ إرسال جماعي عبر تيليجرام</h2><div class="warn">يرسل رسالة نصية للمستخدمين أو الفئة المختارة. الإرسال يتوقف عند إعادة تشغيل البوت؛ تأكد من المحتوى قبل البدء.</div><label>الفئة</label><select id="bc-tier"><option value="">كل المستخدمين</option><option value="free">free</option><option value="pro">pro</option><option value="promax">promax</option><option value="khariq">khariq</option><option value="khariqpro">khariqpro</option><option value="mizaj">mizaj</option></select><label>الرسالة</label><textarea id="bc-text" maxlength="4000"></textarea><div class="row"><button id="bc-send" class="primary">بدء الإرسال</button><button id="bc-refresh" class="secondary">تحديث الحالة</button></div><p id="bc-status" class="note"></p></section>`;async function refresh(){const r=await api('broadcast');if(el('bc-status'))el('bc-status').textContent=`${r.running?'جارٍ الإرسال':'لا يوجد إرسال جارٍ'} · الإجمالي ${r.total} · أُرسل ${r.sent} · فشل ${r.failed}`}el('bc-refresh').onclick=e=>action(e.currentTarget,refresh);el('bc-send').onclick=e=>action(e.currentTarget,async()=>{if(!confirm('إرسال هذه الرسالة للمستخدمين المحددين؟'))return;await api('broadcast',{text:v('bc-text'),tier:v('bc-tier')});await refresh()});await refresh()}
 async function github(){view.innerHTML='<section class="card">جارٍ تحميل المستودعات…</section>';try{const repos=await api('repos');if(page!=='github')return;if(!repos.length)throw Error('التوكن لا يرى أي مستودع. افتح صفحة النسخ ثم اضغط «تحديث القائمة» أو راجع صلاحيات التوكن.');view.innerHTML=`<section class="card"><h2>🗄 نسخ إعدادات المستخدمين</h2><p class="note">ارفع إعدادات المستخدمين (الردود · الرسائل · الذكاء · قسم رسائلي · حماية المجموعات) إلى مستودع GitHub، أو اجلبها منه إلى البوت. لا تُرفع الجلسات ولا الأرقام ولا المفاتيح.</p><div class="row"><button class="primary" id="go-backup">فتح صفحة النسخ</button><button class="secondary" id="reload-repos">🔄 تحديث المستودعات</button></div><p class="note">${repos.length} مستودع متاح${repos.some(r=>r.private)?' · منها '+repos.filter(r=>r.private).length+' خاص':''}</p></section><section class="card"><h2>⌘ المستودعات</h2><div class="note">تصفح ملفاتك وعدّلها، ثم احفظ بتأكيد منفصل. يستخدم الحساب توكن البوت الموجود.</div><label>المستودع</label><select id="repo"><option value="">اختر المستودع</option>${repos.map(r=>`<option value="${esc(r.name)}" data-branch="${esc(r.defaultBranch)}" ${repo===r.name?'selected':''}>${esc(r.name)} ${r.private?'🔒':''}</option>`).join('')}</select><div class="row"><div class="grow"><label>الفرع</label><input id="branch" value="${esc(branch)}" placeholder="الفرع الافتراضي" dir="ltr"></div><div class="grow"><label>المسار</label><input id="path" value="${esc(path)}" dir="ltr" placeholder="المجلد أو الملف"></div></div><div class="row"><button class="primary" id="browse">فتح المسار</button><button class="secondary" id="parent">المجلد الأعلى</button></div><div class="list" id="files"></div></section><section class="card hide" id="editor"><h3 id="file-title"></h3><textarea class="code" id="content" spellcheck="false"></textarea><label>رسالة الحفظ</label><input id="commit-message" value="Update file from developer console"><div class="row"><button class="primary" id="save-file">حفظ على GitHub</button><button class="secondary" id="ask-file">اسأل عن الملف</button></div><div class="warn">الحفظ ينشئ commit على الفرع المحدد. لا تشارك الأسرار مع مساعد الذكاء.</div></section>`;const _goBackup=el('go-backup');if(_goBackup)_goBackup.onclick=()=>show('backup');const _rr=el('reload-repos');if(_rr)_rr.onclick=e=>action(e.currentTarget,async()=>{await api('repos?refresh=1');await github()});el('repo').onchange=()=>{repo=v('repo');branch=el('repo').selectedOptions[0]?.dataset.branch||'';el('branch').value=branch;path='';el('path').value='';el('files').replaceChildren();el('editor').classList.add('hide')};el('browse').onclick=e=>action(e.currentTarget,openPath);el('parent').onclick=e=>action(e.currentTarget,async()=>{el('path').value=v('path').split('/').slice(0,-1).join('/');await openPath()});el('save-file').onclick=e=>action(e.currentTarget,async()=>{if(!file||!confirm('حفظ التغييرات في GitHub؟'))return;const r=await api('files',{repo,path:file.path,sha:file.sha,content:v('content'),message:v('commit-message'),branch:v('branch')});file.sha=r.sha;alert('تم حفظ الملف')});el('ask-file').onclick=()=>{const context=v('content');show('ai');el('context').value=context};if(repo)await openPath()}catch(err){view.innerHTML=`<div class="card">${esc(err.message)}</div>`}}
 async function openPath(){repo=v('repo');branch=v('branch');path=v('path');if(!repo)throw Error('اختر مستودعاً');const data=await api(`files?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}&ref=${encodeURIComponent(branch)}`);el('files').replaceChildren();el('editor').classList.add('hide');if(data.items){for(const item of data.items){const b=document.createElement('button');b.textContent=(item.type==='dir'?'📁 ':'📄 ')+item.name;b.onclick=()=>action(b,async()=>{el('path').value=item.path;await openPath()});el('files').append(b)}}else{file=data.file;el('file-title').textContent=file.path;el('content').value=file.content;el('editor').classList.remove('hide')}}
 function ai(){view.innerHTML=`<section class="card"><h2>✦ مساعد الكود</h2><div class="note">النموذج الحالي: ${esc(overview.model)} · المساعد لا ينفذ تغييرات تلقائياً. إرسال السؤال والسياق يرسلهما إلى NVIDIA؛ تجنب التوكنات والملفات السرية.</div><label>سؤالك</label><textarea id="question" placeholder="اشرح المشكلة أو التعديل المطلوب…"></textarea><label>سياق اختياري من الكود</label><textarea id="context" class="code" placeholder="الصق جزءاً ذا صلة فقط…"></textarea><div class="row"><button id="ask" class="primary">إرسال للمساعد</button></div><pre class="result hide" id="answer"></pre></section>`;el('ask').onclick=e=>action(e.currentTarget,async()=>{const out=el('answer');out.classList.remove('hide');out.textContent='يفكر…';try{const r=await api('ai',{question:v('question'),context:v('context')});out.textContent=r.reply+(r.finishReason==='length'?'\n\nانتهى الرد عند حد النموذج؛ اطلب متابعة الجزء الناقص.':'')}catch(err){out.textContent=err.message}})}
 function texts(){view.innerHTML=`<section class="card"><h2>✎ نصوص البوت</h2><div class="warn">حالياً النصوص المرتبطة فعلياً: الترحيب والمساعدة والحظر والاشتراك الإجباري ومقدمة رد الذكاء وربط الرقم. بقية المفاتيح القديمة قد لا تكون مربوطة بجميع مواضع البوت.</div><label>النص</label><select id="text-key">${overview.texts.map(k=>`<option value="${esc(k)}">${esc(k)}</option>`).join('')}</select><label>القيمة</label><textarea id="text-value"></textarea><div class="row"><button class="primary" id="text-save">حفظ</button><button class="secondary" id="text-reset">إعادة الافتراضي</button></div></section>`;async function load(){const r=await api('text?key='+encodeURIComponent(v('text-key')));el('text-value').value=r.value}el('text-key').onchange=()=>action(null,load);el('text-save').onclick=e=>action(e.currentTarget,async()=>{await api('text',{key:v('text-key'),value:v('text-value')});alert('تم الحفظ')});el('text-reset').onclick=e=>action(e.currentTarget,async()=>{if(!confirm('إعادة النص الافتراضي؟'))return;await api('text',{key:v('text-key'),reset:true});await load()});action(null,load)}
 async function sites(){view.innerHTML='<div class="card">جارٍ تحميل المواقع…</div>';try{const data=await api('sites');if(page!=='sites')return;view.innerHTML=`<section class="card"><h2>◇ المواقع المؤقتة</h2><div class="note">أنشئ نموذج تواصل أو استبيان أو طلب. تصل البيانات إلى المطوّر في تيليجرام، وتتوقف المواقع عند إعادة تشغيل البوت.</div><label>الكود</label><input id="site-code" dir="ltr" placeholder="promo1"><label>القالب</label><select id="site-template">${data.templates.map(t=>`<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('')}</select><label>اسم الموقع</label><input id="site-name" placeholder="نموذج تواصل"><div class="row"><button id="site-start" class="primary">تشغيل الموقع</button></div><div id="site-result" class="note"></div></section><section class="card"><h3>المواقع الشغالة</h3><div id="site-list" class="list"></div></section>`;const list=el('site-list');for(const site of data.sites){const row=document.createElement('div');row.className='row';const label=document.createElement('span');label.textContent=site.name+' · '+site.code;row.append(label);if(site.url){const link=document.createElement('a');link.href=site.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='فتح ↗';row.append(link)}const stop=document.createElement('button');stop.className='secondary';stop.textContent='إيقاف';stop.onclick=()=>action(stop,async()=>{if(!confirm('إيقاف الموقع؟'))return;await api('sites/stop',{code:site.code});await sites()});row.append(stop);list.append(row)}if(!data.sites.length)list.textContent='لا توجد مواقع شغالة.';el('site-start').onclick=e=>action(e.currentTarget,async()=>{const result=await api('sites/start',{code:v('site-code'),templateId:v('site-template'),siteName:v('site-name')});await sites();el('site-result').textContent='تم التشغيل: '+result.publicUrl})}catch(e){view.innerHTML=`<div class="card">${esc(e.message)}</div>`}}

// ═══ [MEDIA-TOOLS v8.96.0] مكتبة التنزيل: زر تنزيل + لوق حي + حالة الأوامر ═══
// اللوق يظهر سطراً سطراً حتى «تم ✅» ثم يُحدَّث الجدول تلقائياً.
const mlLog=(box,text,cls)=>{if(!box)return;const line=document.createElement('div');line.textContent=text;line.style.whiteSpace='pre-wrap';line.style.direction='rtl';line.style.padding='1px 0';if(cls)line.style.color=cls;box.append(line);box.scrollTop=box.scrollHeight};
// NDJSON reader: يقرأ كل سطر ويستدعي onEvent — لا يعتمد على fetch streaming في المتصفحات القديمة
async function mlStream(path,onEvent){
 const r=await fetch('/api/developer/'+path,{headers:{'x-developer-token':token},cache:'no-store'});
 if(!r.ok){let msg='فشل الطلب';try{msg=(await r.json()).error||msg}catch{}throw Error(msg)}
 const reader=r.body.getReader(),dec=new TextDecoder();let buf='';
 for(;;){const {done,value}=await reader.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;try{onEvent(JSON.parse(line))}catch{}}}
 if(buf.trim()){try{onEvent(JSON.parse(buf))}catch{}}
}
 function medialib(){
  clearTimeout(diagTimer);
  view.innerHTML=`<section class="card"><h2>⬇ مكتبة التنزيل</h2><p class="note">yt-dlp هي مكتبة تنزيل يوتيوب التي تعتمد عليها /vid و/song و/film. إن كانت مفقودة فكل أوامر التنزيل تفشل. التنزيل هنا يحفظها داخل مجلد البوت <code>bin/libraries/</code> فتُقرأ تلقائياً بعد أي إعادة تشغيل.</p>
   <div class="row"><button class="primary" id="ml-install">⬇ تنزيل المكتبة الآن</button><button class="secondary" id="ml-install-all">⬇ تنزيل الكل</button><button class="secondary" id="ml-test">🧪 اختبار تنزيل صوت + فيديو</button><button class="secondary" id="ml-refresh">↻ تحديث الحالة</button></div>
   <div class="note" id="ml-status" style="margin-top:8px">جارٍ قراءة الحالة…</div>
   <div class="result" id="ml-log" style="max-height:320px;font-family:ui-monospace,monospace;font-size:12px;display:none"></div>
   <div id="ml-verdict" class="note" style="margin-top:8px"></div>
  </section>
  <section class="card"><h3>حالة المكتبات على السيرفر</h3><div id="ml-libs" class="list"><div class="note">جارٍ القراءة…</div></div></section>
  <section class="card"><h3>جاهزية الأوامر</h3><div id="ml-ready" class="grid"></div></section>
  <section class="card" id="ml-cookie-card"><h3>🍪 كوكيز يوتيوب — الحل الجذري للحجب</h3>
    <div class="note">يوتيوب يرفض طلبات مراكز البيانات ويطلب «تسجيل دخول». الكوكيز من متصفحك المسجّل تُحلّ ذلك نهائياً. الملف يُحفظ على سيرفرك في <code dir="ltr">yt-cookies.txt</code> ويُقرأ فوراً بلا إعادة تشغيل، ولا يُرفع إلى GitHub.</div>
    <div class="note" id="ck-status" style="margin-top:8px">جارٍ قراءة حالة الكوكيز…</div>
    <label>الصق محتوى الكوكيز (ملف Netscape يبدأ بـ # Netscape HTTP Cookie File، أو أسطر name=value)</label>
    <textarea id="ck-input" class="code" style="min-height:150px" placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;1812369023&#9;__Secure-YNID&#9;...&#10;— أو —&#10;SID=...; HSID=...; SSID=..."></textarea>
    <div class="row" style="margin-top:10px">
      <button class="primary" id="ck-save">💾 حفظ الكوكيز</button>
      <button class="secondary" id="ck-test">🧪 اختبار الكوكيز فعلياً</button>
      <button class="secondary" id="ck-clear">🗑 مسح الكوكيز</button>
    </div>
    <div class="result" id="ck-log" style="display:none;max-height:260px;font-size:12px"></div>
    <div class="note" id="ck-verdict" style="margin-top:8px"></div>
    <details style="margin-top:12px"><summary class="note" style="cursor:pointer">كيف أصدّر الكوكيز؟</summary><div class="note" style="line-height:2">١. افتح يوتيوب في متصفح وسجّل الدخول.<br>٢. ثبّت إضافة «Get cookies.txt LOCALLY» (أو «cookies.txt»).<br>٣. من youtube.com اضغط الإضافة ← Export ← انسخ المحتوى كاملاً.<br>٤. الصقه في المربع أعلاه واضغط «حفظ الكوكيز» ثم «اختبار».<br>⚠️ لا تشارك هذا المحتوى مع أحد — هو بمثابة كلمة سر لحسابك.</div></details>
  </section>
  <section class="card"><h3>ماذا لو ظل يوتيوب يحجب؟</h3><div class="note">بعض عناوين السيرفرات (مراكز البيانات) يرفضها يوتيوب برسالة «Sign in to confirm you're not a bot». هذا ليس عطلاً في المكتبة. الحل الوحيد المعروف: صدّر كوكيز يوتيوب من متصفح مسجّل إلى ملف بصيغة Netscape باسم <code dir="ltr">yt-cookies.txt</code> في جذر المشروع، ثم اضغط «اختبار» — يعمل بلا إعادة تشغيل.</div></section>`;

  const drawState=st=>{
   const box=el('ml-libs');box.replaceChildren();
   for(const l of st.libs){
    const row=document.createElement('div');row.className='card';row.style.padding='12px';
    const head=document.createElement('div');head.style.fontWeight='700';
    head.textContent=(l.installed?'✅ ':'❌ ')+l.label;
    row.append(head);
    const meta=document.createElement('div');meta.className='note';
    meta.textContent=l.installed?`${l.path} · ${l.sizeMB||'?'} م.ب${l.version?' · '+l.version:''}${l.ok===false?' · ⚠️ لا تعمل':''}`:('غير مثبتة · '+(l.source||''));
    row.append(meta);
    if(l.note){const n=document.createElement('div');n.className='note';n.style.opacity='.75';n.textContent=l.note;row.append(n)}
    if(l.powers?.length){const p=document.createElement('div');p.className='note';p.style.opacity='.6';p.textContent='تشغّل: '+l.powers.join(' · ');row.append(p)}
    box.append(row);
   }
   const rr=el('ml-ready');rr.replaceChildren();
   const cmds=st.readiness.commands||{};
   for(const [cmd,ok] of Object.entries(cmds)){
    const c=document.createElement('div');c.className='card';c.style.padding='14px';
    c.innerHTML=`<div class="label" style="direction:ltr;text-align:left">${esc(cmd)}</div><div class="metric" style="font-size:18px;color:${ok?'#a6ffde':'#ff9dab'}">${ok?'✅ جاهز':'❌ غير جاهز'}</div>`;
    rr.append(c);
   }
   const s=el('ml-status');
   if(st.readiness.blockers?.length){s.innerHTML='<span class="warn">⚠️ '+st.readiness.blockers.map(esc).join(' — ')+'</span>'}
   else{s.innerHTML='<span style="color:#a6ffde">✅ كل ما يحتاجه التنزيل مثبت</span>'}
   const e=st.env||{};
   s.innerHTML+=`<br><span style="opacity:.7">بايثون: ${esc(e.python||'غير موجود')} · ffmpeg: ${esc(e.ffmpeg||'غير موجود')} · المجلد: <code dir="ltr">${esc(e.dir||'')}</code></span>`;
  };

  const loadState=async()=>{try{drawState(await api('media-lib'))}catch(e){el('ml-status').textContent='تعذر قراءة الحالة: '+e.message}};

  // ── 🍪 الكوكيز ──
  const ckLog=(text,cls)=>{const box=el('ck-log');if(!box)return;box.style.display='block';const d=document.createElement('div');d.textContent=text;d.style.whiteSpace='pre-wrap';if(cls)d.style.color=cls;box.append(d);box.scrollTop=box.scrollHeight};
  const drawCookies=ck=>{
   const s2=el('ck-status');if(!s2)return;
   if(!ck.installed){s2.innerHTML='<span class="warn">❌ لا يوجد ملف كوكيز — الصق المحتوى واحفظه</span>';return}
   const color=ck.hasAuth?(ck.expired>ck.lines/2?'#ffd479':'#a6ffde'):'#ffd479';
   s2.innerHTML=`<span style="color:${color}">${ck.hasAuth?'✅':'⚠️'} ${esc(ck.verdict)}</span> · ${ck.lines} سطر · ${ck.bytes} بايت · حُفظت ${esc(new Date(ck.savedAt).toLocaleString('ar-EG'))}<br><span style="opacity:.7;direction:ltr">${esc((ck.hosts||[]).join(' · '))}</span>`;
  };
  const loadCookies=async()=>{try{drawCookies(await api('media-lib/cookies'))}catch(e){el('ck-status').textContent='تعذر القراءة: '+e.message}};

  el('ck-save').onclick=e=>action(e.currentTarget,async()=>{
   const content=el('ck-input').value;
   if(!content.trim())return alert('الصق محتوى الكوكيز أولاً');
   const r=await api('media-lib/cookies',{content});
   el('ck-log').replaceChildren();el('ck-log').style.display='block';
   ckLog('✅ حُفظت '+r.stats.total+' كوكي ('+r.stats.youtube+' يوتيوب · '+r.stats.google+' جوجل · '+r.stats.auth+' تسجيل دخول)','#a6ffde');
   if(r.stats.skipped)ckLog('ℹ️ تم تجاهل '+r.stats.skipped+' سطر (نطاقات أخرى أو تنسيق غير صالح)','#9ba9be');
   ckLog('💾 الملف: '+r.path+' — يُقرأ فوراً بلا إعادة تشغيل','#a6ffde');
   el('ck-input').value='';
   el('ck-verdict').textContent='حُفظت. اضغط «اختبار الكوكيز فعلياً» للتأكد أنها تعمل.';
   await loadCookies();await loadState();
  });

  el('ck-test').onclick=async e=>{
   const btn=e.currentTarget;btn.disabled=true;
   const box=el('ck-log');box.style.display='block';box.replaceChildren();
   el('ck-verdict').textContent='';
   ckLog('▶ اختبار الكوكيز على يوتيوب…','#a6ffde');
   try{
    await mlStream('media-lib/cookies/test',ev=>{
     if(ev.type==='log')ckLog(ev.message);
     else if(ev.type==='error')ckLog('❌ '+ev.message,'#ff9dab');
     else if(ev.type==='done'){ckLog((ev.ok?'✅ ':'⚠️ ')+ev.message,ev.ok?'#a6ffde':'#ffd479');el('ck-verdict').textContent=ev.message||''}
    });
   }catch(err){ckLog('❌ '+err.message,'#ff9dab')}
   finally{btn.disabled=false;await loadCookies()}
  };

  el('ck-clear').onclick=e=>action(e.currentTarget,async()=>{
   if(!confirm('مسح ملف الكوكيز من السيرفر؟'))return;
   await api('media-lib/cookies',{action:'clear'});
   el('ck-log').replaceChildren();el('ck-input').value='';
   el('ck-verdict').textContent='تم مسح الكوكيز.';
   await loadCookies();await loadState();
  });
  action(null,loadCookies);

  const runStream=async(path,button,title)=>{
   const log=el('ml-log');log.style.display='block';log.replaceChildren();
   el('ml-verdict').textContent='';
   mlLog(log,'▶ '+title,'#a6ffde');
   if(button)button.disabled=true;
   try{
    await mlStream(path,ev=>{
     if(ev.type==='log')mlLog(log,ev.message);
     else if(ev.type==='start')mlLog(log,'… '+ev.message,'#9ba9be');
     else if(ev.type==='error')mlLog(log,'❌ '+ev.message,'#ff9dab');
     else if(ev.type==='result'&&ev.result)mlLog(log,(ev.result.ok?'✅ ':'⚠️ ')+`${ev.result.key||''} ${ev.result.version||''} ${ev.result.sizeMB?ev.result.sizeMB+' م.ب':''}`,ev.result.ok?'#a6ffde':'#ffd479');
     else if(ev.type==='result'&&ev.results)for(const x of ev.results){mlLog(log,(x.ok?'✅ ':'❌ ')+`${x.key} ${x.version||x.error||''}`,x.ok?'#a6ffde':'#ff9dab')}
     else if(ev.type==='test'&&ev.report){
      const rep=ev.report;
      mlLog(log,'— الصوت: '+(rep.results?.audio?.ok?'✅ '+rep.results.audio.sizeMB+' م.ب':'❌ '+(rep.results?.audio?.error||'فشل').slice(0,160)),rep.results?.audio?.ok?'#a6ffde':'#ff9dab');
      mlLog(log,'— الفيديو: '+(rep.results?.video?.ok?'✅ '+rep.results.video.sizeMB+' م.ب':'❌ '+(rep.results?.video?.error||'فشل').slice(0,160)),rep.results?.video?.ok?'#a6ffde':'#ff9dab');
      if(rep.results?.directDownload)mlLog(log,'— مسار التنزيل المباشر: '+(rep.results.directDownload.ok?'✅ يعمل '+rep.results.directDownload.sizeMB+' م.ب':'❌ فشل'),rep.results.directDownload.ok?'#a6ffde':'#ff9dab');
      if(rep.results?.metadata?.title)mlLog(log,'— العنوان: '+rep.results.metadata.title);
      if(rep.results?.metadata?.error)mlLog(log,'— الميتاداتا: '+String(rep.results.metadata.error).slice(0,200),'#ff9dab');
     }
     else if(ev.type==='state')drawState(ev.state);
     else if(ev.type==='done'){mlLog(log,(ev.ok?'✅ ':'⚠️ ')+ev.message,ev.ok?'#a6ffde':'#ffd479');el('ml-verdict').textContent=ev.message||''}
    });
   }catch(e){mlLog(log,'❌ '+e.message,'#ff9dab')}
   finally{if(button)button.disabled=false;await loadState()}
  };

  el('ml-install').onclick=e=>runStream('media-lib/install?key=yt-dlp',e.currentTarget,'تنزيل yt-dlp');
  el('ml-install-all').onclick=e=>runStream('media-lib/install-all',e.currentTarget,'تنزيل كل المكتبات');
  el('ml-test').onclick=e=>runStream('media-lib/test',e.currentTarget,'اختبار تنزيل حقيقي');
  el('ml-refresh').onclick=e=>action(e.currentTarget,loadState);
  action(null,loadState);
 }
 function serverfiles(){window.mountServerExplorer(view,api,async(path,name)=>{const full=path.startsWith('/api/')?path:'/api/developer/server-file/download?path='+encodeURIComponent(path);const r=await fetch(full,{headers:{'x-developer-token':token},cache:'no-store'});if(!r.ok){const e=await r.json();throw Error(e.error||'تعذر التنزيل')}const blob=await r.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)});}
 async function diagnostics(){view.innerHTML=`<section class="card"><h2>◉ تشخيص مباشر</h2><p class="note">لقطة من عملية البوت: حالة الطوابير والذاكرة وتأخر حلقة الأحداث والاتصالات. حدّثها أثناء المشكلة وقارنها بعد دقيقة. لا تحتوي على الرسائل أو التوكنات.</p><div class="row"><button class="primary" id="diag-refresh">تحديث</button><button class="secondary" id="diag-copy">نسخ التقرير</button></div><pre class="result" id="diag-result">جارٍ القراءة…</pre></section>`;const load=async()=>{const d=await api('diagnostics');el('diag-result').textContent=JSON.stringify(d,null,2)};el('diag-refresh').onclick=e=>action(e.currentTarget,load);el('diag-copy').onclick=e=>action(e.currentTarget,async()=>{await navigator.clipboard.writeText(el('diag-result').textContent);alert('تم نسخ التقرير؛ راجعه قبل مشاركته')});try{await load()}catch(e){el('diag-result').textContent=e.message}}

 let diagTimer=null,diagData=null;
 const diagWord={open:['🟢 متصل','#a6ffde'],connecting:['🟡 يتصل…','#ffd479'],closing:['🟠 يُغلق','#ffd479'],closed:['🔴 مغلق','#ff9dab'],none:['⚪ لا سوكت','#ff9dab']};
 const diagAgo=ms=>{if(!ms)return '—';const d=Date.now()-ms;if(d<0)return 'الآن';if(d<60000)return Math.round(d/1000)+' ث';if(d<3600000)return Math.round(d/60000)+' د';if(d<86400000)return Math.round(d/3600000)+' س';return Math.round(d/86400000)+' يوم'};
 const diagClock=t=>t?new Date(t).toLocaleTimeString('ar-EG',{hour12:false}):'—';
 async function replydiag(){
  clearTimeout(diagTimer);
  view.innerHTML=`<section class="card"><h2>🩺 تشخيص الرد</h2><p class="note">كل ما يحدث لرسائل واتساب: حالة السوكت، هل المعالجة متوقفة، نقطة القطع، الطوابير، وأدوات إصلاح فورية. تتحدّث تلقائياً كل 3 ثوانٍ.</p><div class="row"><button class="primary" id="rd-refresh">تحديث الآن</button><button class="secondary" id="rd-copy">نسخ التقرير</button><span class="note" id="rd-auto">تحديث تلقائي: مفعّل</span></div><div id="rd-body"><div class="note">جارٍ القراءة…</div></div><div id="rd-msg" class="note"></div></section>
  <section class="card"><h3>🛠 أدوات الإصلاح</h3><div class="row">
   <button class="primary" data-rd="reconnect">🔄 إعادة توصيل واتساب</button>
   <button class="secondary" data-rd="resume">▶️ تشغيل المعالجة</button>
   <button class="secondary" data-rd="pause">⏸ إيقاف المعالجة</button>
   <button class="secondary" data-rd="reset-cutoff">✂️ تصفير نقطة القطع</button>
   <button class="secondary" data-rd="clear-queues">🧹 إفراغ الطوابير</button>
   <button class="secondary" data-rd="clear-dedup">🗂 تفريغ ذاكرة التكرار</button>
   <button class="secondary" data-rd="refresh-groups">👥 اختبار قراءة المجموعات</button>
   <button class="secondary" data-rd="self-check">🩺 فحص شامل</button>
   <button class="primary" data-rd="fetch-history" title="يطلب من هاتفك إعادة إرسال تاريخ المحادثة">📥 طلب جلب الرسائل من الهاتف</button>
   <button class="secondary" data-rd="resync-state" title="إعادة مزامنة حالة التطبيق (المجموعات/الجهات)">🔄 إعادة مزامنة الحالة</button>
   <button class="secondary" data-rd="session-health" title="تشخيص مفاتيح التشفير والجلسة بأرقام">💊 صحة الجلسة</button>
   <button class="primary" data-rd="auto-connect">🔌 توصيل من الجلسة المحفوظة</button>
   <button class="secondary" data-rd="rescan-sockets">🧷 فحص وإصلاح السوكتات</button>
   <button class="secondary" data-rd="clear-trace">♻️ تفريغ السجل</button>
  </div><div id="rd-checks" class="list"></div></section>
  <section class="card"><h3>✉️ إرسال رسالة اختبار من الرقم المتصل</h3><div class="row"><input id="rd-to" placeholder="الرقم الدولي بدون +" dir="ltr" style="max-width:220px"><input id="rd-text" class="grow" value="✅ اختبار من لوحة التشخيص"><button class="primary" id="rd-send">إرسال</button></div><div class="note">إن وصلت الرسالة فالإرسال سليم والمشكلة في استقبال/توجيه الوارد.</div></section>
  <section class="card"><h3>📈 سجل الاتصال</h3><pre class="result" id="rd-conn" style="max-height:220px">—</pre></section>
  <section class="card"><h3>🔎 تتبّع الرسائل الواردة</h3><pre class="result" id="rd-trace" style="max-height:240px">—</pre></section>`;
  const draw=d=>{
   diagData=d;const [word,color]=diagWord[d.socket.state]||['⚪ غير معروف','#ff9dab'];
   const lane=d.pipeline.lanes?.notify||{};
   el('rd-body').innerHTML=`<div class="grid">
    <div class="card"><div class="label">حالة واتساب</div><div class="metric" style="color:${color};font-size:20px">${word}</div><div class="note">الرقم: ${esc(d.socket.me||'—')}</div></div>
    <div class="card"><div class="label">المعالجة</div><div class="metric" style="color:${d.processing.paused?'#ff9dab':'#a6ffde'};font-size:20px">${d.processing.paused?'⏸ متوقفة':'✅ تعمل'}</div><div class="note">آخر رسالة: ${d.processing.lastIncomingAt?diagAgo(d.processing.lastIncomingAt)+' مضت':'لا شيء بعد'}</div></div>
    <div class="card"><div class="label">استُقبلت / تجاهُلت</div><div class="metric">${d.processing.incoming}</div><div class="note">توقف ${d.processing.pausedDrops} · قطع ${d.processing.staleDrops}</div></div>
    <div class="card"><div class="label">الطابور</div><div class="metric">${lane.pending||0}</div><div class="note">تعمل ${lane.running||0} · مُهمَلة ${d.pipeline.dropped} · أخطاء ${d.pipeline.handlerErrors}</div></div>
    <div class="card"><div class="label">نقطة القطع</div><div class="metric" style="font-size:18px">${d.processing.cutoff?diagAgo(d.processing.cutoffAgeMs)+' مضت':'لا توجد'}</div><div class="note">${d.processing.cutoff?new Date(d.processing.cutoff).toLocaleString('ar'):'كل الرسائل مقبولة'}</div></div>
    <div class="card"><div class="label">البوت</div><div class="metric" style="font-size:18px">${d.bot.rssMB} MB</div><div class="note">PID ${d.bot.pid} · ${Math.floor(d.bot.uptimeSec/60)} دقيقة · ${esc(d.bot.node)}</div></div>
   </div>
   <div class="note" style="margin-top:10px">الجلسات: ${d.sessions.length?d.sessions.map(x=>`<code>${esc(x.key)}</code> ${esc(x.readyState)}${x.cancelled?' (ملغاة)':''}`).join(' · '):'لا توجد'}</div>`;
   el('rd-conn').textContent=d.conn.length?d.conn.map(e=>`${diagClock(e.t)}  ${e.connection||'—'}  ${e.statusCode??''}  ${e.reason?('· '+e.reason):''}`).join('\n'):'لا أحداث بعد';
   el('rd-trace').textContent=d.trace.length?d.trace.map(e=>`${diagClock(e.t)}  ${(e.jid||'—').slice(0,32)}  ${e.fromMe?'من نفسي':'واردة'}  →  ${e.action}${e.stage?' ('+e.stage+')':''}${e.message?' · '+e.message:''}`).join('\n'):'لا تتبّع بعد — أرسل رسالة واتساب ثم حدّث';
  };
  const load=async()=>{try{draw(await api('reply-diag/overview'));el('rd-auto').textContent='تحديث تلقائي: مفعّل'}catch(e){el('rd-auto').textContent='تعذر التحديث: '+e.message}};
  const loop=()=>{clearTimeout(diagTimer);diagTimer=setTimeout(async()=>{if(page!=='replydiag')return;await load();loop()},3000)};
  el('rd-refresh').onclick=e=>action(e.currentTarget,load);
  el('rd-copy').onclick=e=>action(e.currentTarget,async()=>{await navigator.clipboard.writeText(JSON.stringify(diagData,null,2));alert('تم نسخ التقرير؛ راجعه قبل مشاركته')});
  el('rd-send').onclick=e=>action(e.currentTarget,async()=>{const to=v('rd-to').replace(/\D/g,'');if(!to)return alert('أدخل الرقم');const r=await api('reply-diag/action',{name:'send-test',payload:{to,text:v('rd-text')}});el('rd-msg').textContent=r.message;await load()});
  view.querySelectorAll('[data-rd]').forEach(b=>b.onclick=()=>action(b,async()=>{
   const act=b.dataset.rd;
   if(['pause','clear-queues','reconnect'].includes(act)&&!confirm('تنفيذ: '+b.textContent.trim()+'؟'))return;
   el('rd-msg').textContent='جارٍ التنفيذ…';
   const r=await api('reply-diag/action',{name:act});
   el('rd-msg').textContent=r.message||'تم.';
   if(r.checks)el('rd-checks').innerHTML=r.checks.map(c=>`<div class="note">${c.ok?'✅':'❌'} ${esc(c.name)} — <code>${esc(c.detail)}</code></div>`).join('');
   await load();
  }));
  await load();loop();
 }
 function shell(){view.innerHTML=`<section class="card"><h2>▣ شِل المطوّر</h2><div class="warn">ينفّذ الأوامر بصلاحيات البوت الحقيقية؛ يستطيع قراءة الملفات والأسرار وحذفها. كل أمر مستقل؛ المهلة دقيقتان. لا تشارك الرابط، وألغِه فور الانتهاء. لا يمكن استرجاع الحذف أو إيقاف أمر بدأ دائماً.</div><p class="note">أمثلة للاستكشاف: pwd ، ls -lah ، free -h ، df -h ، tail -n 100 /path/to/log. قد تحتوي السجلات على رسائل وأسرار؛ راجعها قبل مشاركتها.</p><label>الأمر أو السكربت</label><textarea class="code" id="command" placeholder="pwd\nls -la" spellcheck="false"></textarea><div class="row"><button class="primary" id="run">تنفيذ الأمر</button></div><pre class="result hide" id="output"></pre></section><section class="card"><h3>تنزيل مستودع GitHub عام</h3><div class="note">تنزيل فقط إلى مجلد developer-downloads دون تنفيذ أو تثبيت تلقائي. لا يُستبدل مجلد موجود.</div><div class="row"><input class="grow" id="clone-url" placeholder="https://github.com/owner/repo"><button class="secondary" id="clone-repo">تنزيل</button></div><pre class="result hide" id="clone-result"></pre></section>`;el('clone-repo').onclick=e=>action(e.currentTarget,async()=>{if(!confirm("تنزيل المستودع العام إلى السيرفر؟"))return;const out=el("clone-result");out.classList.remove("hide");out.textContent="جارٍ التنزيل…";try{const r=await api("download-repo",{url:v("clone-url")});out.textContent=r.message+"\n"+r.path}catch(err){out.textContent=err.message}});el('run').onclick=e=>action(e.currentTarget,async()=>{if(!confirm('تنفيذ الأمر على خادم البوت؟'))return;const out=el('output');out.classList.remove('hide');out.textContent='جارٍ التنفيذ…';try{const r=await api('shell',{command:v('command')});out.textContent=(r.output||'(لا توجد مخرجات)')+`\n\n${r.timedOut?'انتهت المهلة':'رمز الخروج: '+(r.code??r.signal)}${r.truncated?' · اقتُطعت المخرجات':''}`}catch(err){out.textContent=err.message}})}
 // ═══ [v8.97.8] 📦 خزنة الجلسات — الواجهة ═══
// كل عملية هنا تمرّ بـ: تحقق → تنفيذ → تحقق. لا حذف قبل النجاح.
async function vault(){
 const msg=t=>{const m=el('vt-msg');if(m)m.textContent=t||''};
 view.innerHTML=`<section class="card"><h2>📦 خزنة الجلسات</h2>
 <p class="note">نسخة <b>كاملة</b> من مجلد الجلسة (creds + كل المفاتيح) في ملف ZIP موثّق ببصمات SHA-256.
 الاسترداد ينقل الجلسة الحالية إلى «الحجر» <b>بدل حذفها</b>، ويثبّت النسخة فقط بعد التحقق، وإن فشل أي شيء يعيد السابقة.
 <br>بيانات المستخدم (الردود، الإعدادات، السجلات) في مسار منفصل تماماً و<b>لا تُمس</b>.</p>
 <div class="row"><button class="primary" id="vt-refresh">🔄 تحديث</button><button class="secondary" id="vt-backup">⬇ إنشاء نسخة كاملة</button><button class="secondary" id="vt-verify-file">✔ تحقق من نسخة محفوظة</button></div>
 <div class="note" id="vt-msg"></div></section>
 <section class="card"><h3>الجلسات على السيرفر</h3><div class="note" id="vt-root" dir="ltr"></div><div id="vt-sessions" class="list"><div class="note">جارٍ القراءة…</div></div></section>
 <section class="card"><h3>النسخ المحفوظة (مجلد منفصل)</h3><div class="note" id="vt-bkdir" dir="ltr"></div><div id="vt-backups" class="list"></div></section>
 <section class="card"><h3>🗄️ الحجر — جلسات أُزيلت ولم تُحذف</h3><div class="note">هذه جلسات استُبدلت بالاسترداد أو عُزلت بعد 401. يمكن إرجاع أي منها.</div><div id="vt-quarantine" class="list"></div></section>`;

 async function load(){
  msg('');
  const d=await api('sessions');
  if(page!=='vault')return;
  el('vt-root').textContent='مجلد الجلسات: '+(d.sessionsRoot||'—');
  el('vt-bkdir').textContent='مجلد النسخ: '+(d.backupsDir||'—');
  const box=el('vt-sessions'); box.replaceChildren();
  if(!d.sessions?.length){ box.textContent='لا توجد جلسات.'; }
  for(const s of d.sessions||[]){
   const c=document.createElement('div'); c.className='card';
   const h=document.createElement('div'); h.innerHTML=`<b dir="ltr">${esc(s.phone||s.key)}</b> · ${s.files} ملف · ${(s.bytes/1024).toFixed(1)} KB `;
   const badge=document.createElement('span'); badge.className=s.healthy?'badge':'warn';
   badge.textContent=s.healthy?'✅ سليمة':'⚠️ بها تحذيرات';
   h.append(badge); c.append(h);
   const cnt=document.createElement('div'); cnt.className='note'; cnt.dir='ltr';
   cnt.textContent=`preKeys:${s.counts?.preKeys??0} · sessions:${s.counts?.sessions??0} · appState:${s.counts?.appStateKeys??0} · senderKeys:${s.counts?.senderKeys??0}`;
   c.append(cnt);
   if(s.problems?.length){ const p=document.createElement('div'); p.className='warn'; p.textContent='⛔ '+s.problems.join(' · '); c.append(p); }
   const row=document.createElement('div'); row.className='row';
   const bk=document.createElement('button'); bk.className='primary'; bk.textContent='⬇ نسخة كاملة';
   bk.onclick=()=>action(bk,async()=>{ const r=await api('sessions/backup',{phone:s.phone,label:'يدوي'}); download(r); await load(); });
   const sel=document.createElement('button'); sel.className='secondary'; sel.textContent='🔍 فحص';
   sel.onclick=()=>action(sel,async()=>{ const r=await api('sessions'); const one=r.sessions.find(x=>x.key===s.key); msg(one?`${one.phone}: ${one.files} ملف · تحذيرات ${one.warnings?.length||0}${one.problems?.length?' · مشاكل: '+one.problems.join(' , '):''}`:''); });
   row.append(bk,sel); c.append(row); box.append(c);
  }
  const bl=el('vt-backups'); bl.replaceChildren();
  if(!d.backups?.length) bl.textContent='لا توجد نسخ محفوظة بعد. اضغط «إنشاء نسخة كاملة».';
  for(const b of d.backups||[]){
   const c=document.createElement('div'); c.className='card';
   const h=document.createElement('div'); h.innerHTML=`<b dir="ltr">${esc(b.name)}</b> `;
   const badge=document.createElement('span'); badge.className=b.valid?'badge':'warn';
   badge.textContent=b.valid?'✅ صالحة':'❌ تالفة'; h.append(badge); c.append(h);
   const meta=document.createElement('div'); meta.className='note'; meta.textContent=`${(b.bytes/1024).toFixed(1)} KB · ${new Date(b.mtime).toLocaleString('ar')}`; c.append(meta);
   const row=document.createElement('div'); row.className='row';
   const rs=document.createElement('button'); rs.className='primary'; rs.textContent='♻️ استرداد هذه النسخة';
   rs.onclick=()=>action(rs,async()=>{
     if(!confirm('سحب: نفكّ إلى مجلد مؤقت → نتحقق → ننقل الجلسة الحالية إلى الحجر → نثبّت النسخة.\n\nلا تُحذف النسخة ولا بيانات المستخدم. متابعة؟'))return;
     msg('جارٍ الاسترداد…'); const r=await api('sessions/restore',{file:b.name,phone:(b.phone||'')});
     msg(r.message||(r.ok?'✅ تم':'❌ فشل'));
     if(!r.ok&&r.problems?.length)msg('⛔ '+r.problems.join(' · '));
     await load();
   });
   const vf=document.createElement('button'); vf.className='secondary'; vf.textContent='✔ تحقق';
   vf.onclick=()=>action(vf,async()=>{ const r=await api('sessions/verify',{file:b.name}); msg(r.ok?`✅ سليمة · ${r.files?.length} ملف · ${r.manifest?.fileCount} في البيان`:'❌ '+r.problems.join(' · ')); });
   const dl=document.createElement('button'); dl.className='secondary'; dl.textContent='⬇ تنزيل';
   dl.onclick=()=>action(dl,async()=>{ const r=await api('sessions/backup',{phone:b.phone||'',label:'إعادة تصدير'}); if(r?.dataBase64)download(r); });
   row.append(rs,vf,dl); c.append(row); bl.append(c);
  }
  const q=await api('sessions/quarantine');
  const qb=el('vt-quarantine'); qb.replaceChildren();
  if(!q.items?.length) qb.textContent='الحجر فارغ.';
  for(const it of q.items||[]){
   const c=document.createElement('div'); c.className='card';
   const h=document.createElement('div'); h.innerHTML=`<b dir="ltr">${esc(it.name)}</b> · ${it.files} ملف `;
   const badge=document.createElement('span'); badge.className=it.healthy?'badge':'warn';
   badge.textContent=it.healthy?'✅ مكتملة':'⚠️ ناقصة'; h.append(badge); c.append(h);
   const row=document.createElement('div'); row.className='row';
   const back=document.createElement('button'); back.className='secondary'; back.textContent='↩️ إرجاع هذه الجلسة';
   back.disabled=!it.healthy;
   back.onclick=()=>action(back,async()=>{
     if(!confirm('إرجاع هذه الجلسة من الحجر؟ الجلسة الحالية (إن وُجدت) تُنقل للحجر أيضاً.'))return;
     const r=await api('sessions/quarantine/restore',{name:it.name});
     msg(r.ok?`✅ أُرجع رقم ${r.phone}${r.reconnected?' وبدأ الاتصال':''}`:'❌ فشل الإرجاع');
     await load();
   });
   row.append(back); c.append(row); qb.append(c);
  }
 }

 // ═══ [v8.98.9] 🔴 إصلاح «جاري تنزيل بس ما بحصل شي» ═══
 // الكود القديم كان يُنزّل عبر <a download> داخل iframe معزول (sandbox) — وهو
 // محظور في متصفحات كثيرة ⇒ ينقر المستخدم ولا يحدث شيء. والأسوأ: كان يطبع
 // «✅ نُزّلت النسخة» بلا تحقق، ويُخفي نتيجة إرسال تيليجرام الموجودة في الرد.
 //
 // الإصلاح:
 //   ① نُظهر نتيجة تيليجرام أولاً — لأنها القناة المضمونة في وضع الويب آب
 //   ② نحاول التنزيل المحلي كخيار إضافي (may fail silently in sandbox)
 //   ③ نُخبر بوضوح: فشل التنزيل ≠ فشل التصدير — الملف عندك على تيليجرام
 function download(r){
  const info = (r && r.filename ? `${r.filename} · ${r.fileCount || 0} ملف · ${((r.bytes||0)/1024).toFixed(1)} KB` : '');
  // ① تيليجرام — القناة المضمونة
  const tg = r && r.telegram ? r.telegram : null;
  if (tg && tg.attempted && tg.ok) {
    msg(`✅ أُرسل الملف إلى تلجرام${r?.telegramNotice ? ' — ' + r.telegramNotice : ''}\n📦 ${info}\n📲 افتح محادثة البوت في تلجرام وحمّله من هناك.`);
    return;
  }
  if (tg && tg.attempted && !tg.ok) {
    msg(`⚠️ فشل الإرسال إلى تلجرام: ${tg.error || 'سبب غير معروف'}\n📦 ${info}${r?.savedOnDisk ? `\n💾 لكنه محفوظ على السيرفر: ${r.savedOnDisk.file}` : ''}`);
    // لا نعود — قد ينجح التنزيل المحلي
  }
  // ② محاولة التنزيل المحلي (قد تفشل في iframe معزول)
  try{
   const bin=atob(r.dataBase64), arr=new Uint8Array(bin.length);
   for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
   const blob=new Blob([arr],{type:'application/zip'});
   const url=URL.createObjectURL(blob);
   const a=document.createElement('a'); a.href=url; a.download=r.filename||'wa-session.zip'; a.rel='noopener';
   document.body.append(a); a.click();
   setTimeout(()=>{URL.revokeObjectURL(url);a.remove()},2000);
   // ③ تحقق فعلي: هل بدأ المتصفح التنزيل؟ لا نستطيع الجزم — لذا نُخبر بالحقيقة
   msg(`📦 ${info}\n${r?.savedOnDisk ? `💾 محفوظ على السيرفر: ${r.savedOnDisk.file}\n` : ''}ℹ️ إن لم يبدأ التنزيل تلقائياً (بعض المتصفحات تحظره داخل التطبيق)، فاستخدم زر «📲 أرسل إلى تلجرام» أو حمّل من محادثة البوت.`);
  }catch(e){
   msg(`⚠️ تعذّر التنزيل في هذا المتصفح: ${e.message}\n📦 ${info}${r?.savedOnDisk ? `\n💾 محفوظ على السيرفر: ${r.savedOnDisk.file}` : ''}\n📲 استخدم زر «أرسل إلى تلجرام».`);
  }
 }

 el('vt-refresh').onclick=e=>action(e.currentTarget,load);
 el('vt-backup').onclick=e=>action(e.currentTarget,async()=>{
  msg('جارٍ بناء النسخة والتحقق منها…');
  const r=await api('sessions/backup',{label:'يدوي'});
  download(r); await load();
 });
 el('vt-verify-file').onclick=e=>action(e.currentTarget,async()=>{
  const inp=document.createElement('input'); inp.type='file'; inp.accept='.zip';
  inp.onchange=async()=>{
   const f=inp.files?.[0]; if(!f)return;
   msg('جارٍ التحقق من '+f.name+' …');
   try{
    const b64=await new Promise((res,rej)=>{const fr=new FileReader();fr.onload=()=>res(String(fr.result).split(',')[1]);fr.onerror=rej;fr.readAsDataURL(f)});
    const v=await api('sessions/verify',{dataBase64:b64});
    if(v.ok){
     msg(`✅ ${f.name} سليمة · ${v.files.length} ملف · الرقم ${v.manifest?.phone||'—'}`);
     if(confirm('النسخة سليمة. تريد استردادها الآن؟\n\nستُنقل الجلسة الحالية إلى الحجر (لا تُحذف).')) {
      const r=await api('sessions/restore',{dataBase64:b64});
      msg(r.message||(r.ok?'✅ استُعيدت':'❌ فشل')); await load();
     }
    } else msg('❌ النسخة تالفة — لم يُلمس شيء. '+(v.problems||[]).join(' · '));
   }catch(e){ msg('تعذّر: '+e.message); }
  };
  inp.click();
 });
 await load();
}
document.querySelectorAll('#nav button').forEach(b=>b.onclick=()=>show(b.dataset.page));if(!token){view.innerHTML='<div class="card">افتح رابطاً جديداً من قسم المطور في البوت.</div>';return}api('overview').then(data=>{overview=data;show('home')}).catch(err=>{view.innerHTML=`<div class="card">${esc(err.message)}</div>`});

 // ═══ [SETTINGS-BACKUP] صفحة نسخ إعدادات المستخدمين (بدون بيانات شخصية) ═══
 let backupState={loaded:false,areas:['replies','messages','ai','myMsgs','groupGuard','forwarding','autoJoin','persons'],repos:[],result:''};
 const AREA_LABELS={replies:'الردود التلقائية',messages:'قسم الرسائل',ai:'الذكاء الاصطناعي',myMsgs:'قسم رسائلي',groupGuard:'حماية وإعدادات المجموعات',forwarding:'قواعد ومصادر التحويل بين واتساب',autoJoin:'الانضمام التلقائي للمجموعات',persons:'الأشخاص المعروفون وسياسة الأشخاص والتشغيلية',scheduled:'الرسائل المجدولة',prices:'الأسعار وقوائم الأسعار',contacts:'قوائم جهات الاتصال المخصّصة',autopost:'المنشورات التلقائية في المجموعات',imageTools:'أدوات الصور والفلاتر',search:'البحث العام وإعداداته',profanity:'كلمات الحماية والفلترة',guardLists:'قوائم المجموعات المحمية والمحظورة'};
 async function backupPage(){
  if(!backupState.loaded){
   view.innerHTML='<section class="card">جارٍ تحميل بيانات النسخ…</section>';
   try{const o=await api('backup/overview');backupState.overview=o;backupState.schedule=await api('backup/schedule');backupState.loaded=true}catch(e){view.innerHTML=`<div class="card">${esc(e.message)}</div>`;return}
  }
  const o=backupState.overview||{},c=o.counts||{},S=backupState.schedule||{};
  view.innerHTML=`<section class="card"><h2>🗄 نسخ إعدادات المستخدمين</h2>
   <p class="note">تُرفع الإعدادات ومصادر التحويل والبيانات التشغيلية القابلة للاستعادة فقط: الردود، الأشخاص، القواعد، القنوات، وتفضيلات الجسر.
   <b>لا تُرفع أبداً</b>: جلسات وربط واتساب، مفاتيح API، الرسائل، قوائم الأعضاء، التحذيرات والكاش الحي.</p>
   <div class="grid" style="margin:12px 0">
    <div class="card"><div class="label">المستخدمون</div><div class="metric">${esc(o.users??'—')}</div></div>
    <div class="card"><div class="label">الردود</div><div class="metric">${esc(c.replies??'—')}</div></div>
    <div class="card"><div class="label">مجموعات محمية</div><div class="metric">${esc(c.groups??'—')}</div></div>
    <div class="card"><div class="label">GitHub</div><div class="metric">${o.githubConfigured?'متصل':'غير مضبوط'}</div></div>
   </div>
   <label>الأقسام المضمّنة</label>
   <div class="row" id="bk-areas" style="flex-wrap:wrap;gap:10px">${Object.entries(AREA_LABELS).map(([id,label])=>`<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-area="${id}" ${backupState.areas.includes(id)?'checked':''}> ${esc(label)}</label>`).join('')}</div>
   <div class="row" style="margin-top:14px"><button class="primary" id="bk-download">⬇ إنشاء نسخة وتنزيلها</button><button class="secondary" id="bk-upload">⬆ استعادة من ملف</button><input type="file" id="bk-file" accept="application/json,.json" class="hide"></div>
   <div class="note">«استعادة من ملف» تدمج الإعدادات (لا تحذف شيئاً). الاستبدال الكامل متاح من خيار النمط أدناه لعملية GitHub.</div>
  </section>
  <section class="card"><h3>⌘ عبر GitHub</h3>
   <div class="note">اختر المستودع ثم ارفع النسخة إليه، أو اجلب نسخة منه واستعدها. الملف يُحفظ داخل مجلد <code>backups/</code> بمسار يمكنك تعديله.</div>
   <div class="row"><div class="grow"><label>المستودع</label><select id="bk-repo"><option value="">جارٍ تحميل المستودعات…</option></select></div><div class="grow"><label>الفرع</label><input id="bk-branch" placeholder="الافتراضي" dir="ltr"></div><div style="display:flex;align-items:end"><button class="secondary" id="bk-refresh">🔄 تحديث القائمة</button></div></div>
   <p class="note" id="bk-hint"></p>
   <div class="row"><div class="grow"><label>مسار ملف النسخة</label><input id="bk-path" dir="ltr" value="backups/${esc(o.suggestedName||'settings.json')}"></div><div class="grow"><label>النمط عند الجلب</label><select id="bk-mode"><option value="merge">دمج مع الحالي (آمن)</option><option value="replace">استبدال كامل لكل قسم</option></select></div></div>
   <div class="row"><button class="primary" id="bk-push">⬆ رفع إلى GitHub</button><button class="secondary" id="bk-pull">⬇ جلب من GitHub واستعادة</button><button class="secondary" id="bk-list">📁 عرض النسخ المحفوظة</button></div>
   <div class="list" id="bk-files"></div>
  </section>
  <section class="card"><h3>⏱ النسخ التلقائي المجدول <small style="opacity:.7">(المستوى 2)</small></h3>
   <div class="note">يعمل داخل البوت بلا حاجة لفتح هذه الصفحة. يحتفظ بآخر عدد تحدده من النسخ ويحذف الأقدم تلقائياً.</div>
   <div class="row" style="margin:8px 0"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="sc-enabled" ${S.enabled?'checked':''}> <b>تفعيل النسخ التلقائي</b></label>
    <span class="note">الحالة: <b>${esc(S.description||'متوقف')}</b>${S.nextRunAt?' · القادم: '+esc(new Date(S.nextRunAt).toLocaleString('ar')):''}${S.lastStatus?' · آخر نتيجة: '+esc(S.lastStatus):''}${S.lastError?' · <span style="color:#ff8a94">'+esc(S.lastError)+'</span>':''}</span></div>
   <div class="row"><div class="grow"><label>المستودع</label><select id="sc-repo"><option value="">اختر المستودع</option>${(backupState.repos||[]).map(r=>`<option value="${esc(r.name)}" data-branch="${esc(r.defaultBranch||'')}" ${S.repo===r.name?'selected':''}>${esc(r.name)} ${r.private?'🔒':''}</option>`).join('')}</select></div>
    <div class="grow"><label>الفرع</label><input id="sc-branch" value="${esc(S.branch||'')}" dir="ltr" placeholder="الافتراضي"></div></div>
   <div class="row"><div class="grow"><label>التكرار</label><select id="sc-kind">${(S.kinds||[]).map(k=>`<option value="${esc(k.kind)}" ${S.kind===k.kind?'selected':''}>${esc(k.label)}</option>`).join('')}</select></div>
    <div class="grow"><label>الساعة</label><select id="sc-hour">${Array.from({length:24},(_,h)=>`<option value="${h}" ${Number(S.hour)===h?'selected':''}>${String(h).padStart(2,'0')}:00</option>`).join('')}</select></div>
    <div class="grow"><label>اليوم (للأسبوعي)</label><select id="sc-weekday">${['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'].map((d,i)=>`<option value="${i}" ${Number(S.weekday)===i?'selected':''}>${d}</option>`).join('')}</select></div>
    <div class="grow"><label>عدد النسخ المحفوظة</label><input id="sc-keep" type="number" min="1" max="60" value="${esc(S.keep??7)}" dir="ltr"></div></div>
   <div class="row"><div class="grow"><label>مجلد النسخ في المستودع</label><input id="sc-dir" value="${esc(S.dir||'backups')}" dir="ltr"></div></div>
   <div class="row"><div class="grow"><label>الأقسام المضمّنة في التلقائي</label><div class="row" id="sc-areas" style="gap:10px">${Object.entries(AREA_LABELS).map(([id,label])=>`<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-scarea="${id}" ${(S.areas||[]).includes(id)?'checked':''}> ${esc(label)}</label>`).join('')}</div></div></div>
   <div class="row"><button class="primary" id="sc-save">💾 حفظ الجدولة</button><button class="secondary" id="sc-run">▶ تشغيل نسخة الآن</button></div>
   <div class="note">إذا فشل الرفع (شبكة/توكن) يُسجَّل السبب هنا ويُعاد في الموعد التالي تلقائياً.</div>
  </section>
  <section class="card hide" id="bk-result-card"><h3>النتيجة</h3><pre class="result" id="bk-result"></pre></section>`;
  const selectedAreas=()=>[...document.querySelectorAll('#bk-areas input[data-area]')].filter(x=>x.checked).map(x=>x.dataset.area);
  const showResult=t=>{const card=el('bk-result-card');card.classList.remove('hide');el('bk-result').textContent=typeof t==='string'?t:JSON.stringify(t,null,1)};
  el('bk-download').onclick=e=>action(e.currentTarget,async()=>{const areas=selectedAreas();if(!areas.length)throw Error('اختر قسماً واحداً على الأقل');const r=await api('backup/snapshot',{areas});const blob=new Blob([JSON.stringify(r.snapshot,null,1)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=r.fileName||'settings-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);showResult({جاهز:true,الملف:r.fileName,الحجم:((JSON.stringify(r.snapshot).length/1024).toFixed(1))+'KB',الأقسام:r.areas,العدادات:r.counts})});
  el('bk-upload').onclick=()=>el('bk-file').click();
  el('bk-file').onchange=e=>action(null,async()=>{const f=e.target.files?.[0];if(!f)return;const text=await f.text();if(!confirm('استعادة الإعدادات من الملف المحدد؟ لن تُحذف إعدادات حالية عند الدمج.'))return;const r=await api('backup/restore',{snapshot:text,mode:'merge'});showResult(r);e.target.value=''});
  // [GH-REPOS-UI] تعبئة قائمتَي المستودعات (النسخ + المجدول) مع زر تحديث ورسالة واضحة
  const repoOpts=(list,selected,label)=>`<option value="">${esc(label||'اختر المستودع')}</option>`+list.map(r=>`<option value="${esc(r.name)}" data-branch="${esc(r.defaultBranch||'')}" ${selected&&selected===r.name?'selected':''}>${esc(r.name)} ${r.private?'🔒':''}</option>`).join('');
  const fillRepos=async(force)=>{
    const bk=el('bk-repo'), sc=el('sc-repo'), hint=el('bk-hint');
    const fail=(msg)=>{ if(bk)bk.innerHTML=`<option value="">${esc(msg)}</option>`; if(sc)sc.innerHTML=`<option value="">${esc(msg)}</option>`; if(hint)hint.textContent='⚠️ '+msg; };
    if(!o.githubConfigured){ fail('أضف توكن GitHub أولاً من قسم GitHub في البوت'); return; }
    if(force) backupState.repos=[];
    if(!backupState.repos.length){
      if(hint)hint.textContent='جارٍ تحميل المستودعات…';
      // [BACKUP-REPOS v8.28.0] نفس مسار قسم GitHub العامل أولاً، ثم مسار النسخ الاحتياطي
      let firstError=null;
      for(const path of ['repos'+(force?'?refresh=1':''),'backup/github/repos'+(force?'?refresh=1':''),'repos?refresh=1']){
        try{ const list=await api(path); const arr=Array.isArray(list)?list:[]; if(arr.length){ backupState.repos=arr; break; } backupState.repos=arr; }
        catch(err){ firstError=firstError||err; }
      }
      if(!backupState.repos.length && firstError){ fail(firstError.message); return; }
    }
    const list=backupState.repos;
    if(!list.length){ fail('لا توجد مستودعات ظاهرة لهذا التوكن'); return; }
    if(bk)bk.innerHTML=repoOpts(list,'',`اختر المستودع (${list.length})`);
    if(sc)sc.innerHTML=repoOpts(list,S.repo);
    if(hint)hint.textContent='✅ '+list.length+' مستودع متاح'+(list.filter(r=>r.private).length?' · منها '+list.filter(r=>r.private).length+' خاص':'');
  };
  fillRepos();
  const _bkRefresh=el('bk-refresh'); if(_bkRefresh)_bkRefresh.onclick=e=>action(e.currentTarget,()=>fillRepos(true));
  el('bk-repo').onchange=()=>{const b=el('bk-repo').selectedOptions[0]?.dataset.branch||'';el('bk-branch').value=b};
  const needRepo=()=>{const r=v('bk-repo');if(!r)throw Error('اختر المستودع أولاً');return r};
  el('bk-push').onclick=e=>action(e.currentTarget,async()=>{const areas=selectedAreas();if(!areas.length)throw Error('اختر قسماً واحداً على الأقل');if(!confirm('رفع نسخة الإعدادات إلى GitHub؟'))return;showResult('جارٍ الرفع…');const r=await api('backup/github/push',{repo:needRepo(),path:v('bk-path'),branch:v('bk-branch'),areas});showResult(r)});
  el('bk-pull').onclick=e=>action(e.currentTarget,async()=>{if(!confirm('جلب النسخة من GitHub واستعادتها الآن؟'))return;showResult('جارٍ الجلب…');const r=await api('backup/github/pull',{repo:needRepo(),path:v('bk-path'),branch:v('bk-branch'),mode:v('bk-mode')});showResult(r)});
  const scAreas=()=>[...document.querySelectorAll('#sc-areas input[data-scarea]')].filter(x=>x.checked).map(x=>x.dataset.scarea);
  el('sc-save').onclick=e=>action(e.currentTarget,async()=>{
   const payload={enabled:el('sc-enabled').checked,repo:v('sc-repo'),branch:v('sc-branch'),kind:v('sc-kind'),hour:Number(v('sc-hour')),weekday:Number(v('sc-weekday')),keep:Number(v('sc-keep')),dir:v('sc-dir'),areas:scAreas()};
   const saved=await api('backup/schedule',payload);backupState.schedule=saved;backupState.loaded=false;showResult({محفوظ:true,الحالة:saved.description,القادم:saved.nextRunAt?new Date(saved.nextRunAt).toLocaleString('ar'):'—'});await backupPage()});
  el('sc-run').onclick=e=>action(e.currentTarget,async()=>{if(!v('sc-repo'))throw Error('اختر المستودع واحفظ الجدولة أولاً');if(!confirm('تشغيل نسخة احتياطية الآن ورفعها إلى GitHub؟'))return;showResult('جارٍ الرفع…');const r=await api('backup/schedule/run',{});backupState.loaded=false;showResult(r);await backupPage()});
  el('bk-list').onclick=e=>action(e.currentTarget,async()=>{const r=await api('backup/github/list?repo='+encodeURIComponent(needRepo())+'&branch='+encodeURIComponent(v('bk-branch'))+'&dir='+encodeURIComponent('backups'));const box=el('bk-files');box.innerHTML=(r.files&&r.files.length)?r.files.map(f=>`<div class="item"><div>${esc(f.name)}</div><div class="note">${(f.size/1024).toFixed(1)}KB</div><button class="secondary" data-pick="${esc(f.path)}">اختيار</button><button class="secondary" data-del="${esc(f.path)}" data-sha="${esc(f.sha||'')}" title="حذف هذه النسخة من GitHub">🗑 حذف</button></div>`).join(''):'<div class="note">لا توجد نسخ محفوظة بعد.</div>';box.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>{el('bk-path').value=b.dataset.pick;showResult('تم اختيار: '+b.dataset.pick)});
  // [v8.90.0] 🗑️ حذف نسخة مرفوعة — بلا رجعة، لذلك تأكيد صريح
  box.querySelectorAll('[data-del]').forEach(btn=>btn.onclick=()=>action(btn,async()=>{
    // [BACKUP-DELETE v8.95.0] 🐛 كان `b` غير معرّف داخل callback (اسم مختلف عن
    // معامل forEach) ⇒ استثناء قبل الطلب، فيبدو زر الحذف «لا يعمل». صار btn.
    const p=btn.dataset.del;
    if(!p) throw Error('مسار الملف غير معروف — أعد تحميل القائمة');
    if(!confirm('⚠️ حذف النسخة نهائياً من GitHub؟\n\n'+p+'\n\nلا يمكن التراجع.'))return;
    // sha قد يكون فارغاً — السيرفر يجلبه بنفسه الآن
    const r=await api('backup/github/delete',{repo:needRepo(),path:p,branch:v('bk-branch'),sha:btn.dataset.sha||''});
    showResult({محذوف:true,المسار:p,المستودع:r&&r.repo});
    btn.closest('.item')?.remove();
  }));});
 }

})();
