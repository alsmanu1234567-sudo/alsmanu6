(()=>{
 let host=null,groups=[],overview={lists:[],jobs:[]},busy=false,loaded=false,selected=null,pollTimer=null;
 const escm=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const fmt=x=>new Date(x).toLocaleString('ar',{hour12:true});
 const message=e=>toast('⚠️ '+e.message);
 async function refresh(withGroups=false){if(busy)return;busy=true;try{const [o,g]=await Promise.all([api('/api/member-manager/overview'),withGroups?api('/api/member-manager/groups').catch(e=>{toast('⚠️ المجموعات غير متاحة حالياً: '+e.message);return null}):Promise.resolve(null)]);overview=o;if(g)groups=g.groups;loaded=true;if(host&&TAB==='members')render(host)}catch(e){if(host&&TAB==='members')host.innerHTML='<div class="msg-panel">تعذر تحميل مركز الأعضاء: '+escm(e.message)+' <button class="btn btn-s" id="mmRetry">إعادة المحاولة</button></div>';host?.querySelector('#mmRetry')?.addEventListener('click',()=>refresh(true))}finally{busy=false}}
 function render(el){host=el;if(!loaded){host.innerHTML='<div class="msg-panel">جارٍ تحميل مركز الأعضاء…</div>';if(!busy)refresh(true);return}
 const listOptions=overview.lists.map(l=>`<option value="${escm(l.id)}" ${selected===l.id?'selected':''}>${escm(l.name)} · ${l.count}</option>`).join('');
 el.innerHTML=`<div class="msg-hero"><div><span>إدارة آمنة</span><h2>👥 مركز الأعضاء</h2><p>احفظ أعضاء مجموعة، واعمل على قائمة واضحة مع متابعة المهام في الخلفية.</p></div><button class="btn btn-s" id="mmRefresh">↻ تحديث المجموعات</button></div><div class="mm-summary"><span>📋 ${overview.lists.length} قائمة</span><span>⏳ ${overview.jobs.filter(j=>j.status==='running').length} مهمة جارية</span><span>📱 ${groups.length} مجموعة</span></div><p class="mm-caution">احفظ واستخدم بيانات الأعضاء بموافقتهم. الإضافة تحتاج صلاحية مشرف، وقد ترفضها إعدادات الخصوصية أو حدود واتساب. أرقام LID التي لا يظهر رقمها لا تُخمن.</p>
 <div class="msg-grid"><section class="msg-panel"><h2>١ · حفظ أعضاء مجموعة</h2><label class="msg-field"><span>ابحث عن المجموعة المصدر</span><input id="mmSourceSearch" placeholder="اسم المجموعة أو معرّفها"></label><label class="msg-field"><span>المجموعة المصدر</span><select id="mmSource"></select></label><label class="msg-field"><span>اسم القائمة</span><input id="mmName" maxlength="100" placeholder="مثال: أعضاء المجموعة"></label><label class="msg-field"><span>الحد الأقصى للأعضاء</span><input id="mmCount" type="number" min="1" max="5000" value="100"></label><button class="btn btn-p" id="mmExtract">حفظ القائمة</button></section>
 <section class="msg-panel"><h2>٢ · قوائمي</h2><label class="msg-field"><span>اختر قائمة</span><select id="mmList">${listOptions||'<option value="">لا توجد قوائم</option>'}</select></label><div class="mm-actions"><button class="btn btn-s" id="mmView">👁 عرض وبحث</button><button class="btn btn-s" id="mmExport">⬇️ تصدير CSV</button><button class="btn btn-s" id="mmDelete">🗑 حذف</button></div><div id="mmListResult"></div></section></div>
 <section class="msg-panel"><h2>٣ · تنفيذ مهمة</h2><p id="mmTaskHint">تُنفّذ على أول عدد تختاره من القائمة، وتُحفظ النتائج لكل عضو.</p><div class="msg-grid"><label class="msg-field"><span>نوع المهمة</span><select id="mmKind"><option value="add">إضافة إلى مجموعة</option><option value="profiles">إرسال صور البروفايل إلى تيليجرام</option></select></label><label class="msg-field"><span>عدد الأعضاء</span><input id="mmJobCount" type="number" min="1" max="5000" value="10"></label><label class="msg-field mm-add"><span>ابحث عن المجموعة المستهدفة</span><input id="mmTargetSearch" placeholder="ابحث بالاسم"></label><label class="msg-field mm-add"><span>المجموعة المستهدفة</span><select id="mmTarget"></select></label><label class="msg-field mm-add"><span>عدد الإضافات في الدفعة</span><input id="mmBatch" type="number" min="1" max="50" value="10"></label><label class="msg-field mm-add"><span>الفاصل بين الدفعات بالثواني</span><input id="mmInterval" type="number" min="30" max="86400" value="30"></label></div><label class="mm-confirm"><input id="mmConsent" type="checkbox"> أؤكد أن لدي إذناً لاستخدام بيانات هؤلاء الأعضاء وتنفيذ المهمة.</label><p id="mmTaskCaution" class="mm-caution">الإضافة تحتاج صلاحية مشرف وتلتزم بموافقة الأعضاء. الملفات والقوائم محفوظة على خادمك؛ احذفها عند عدم الحاجة.</p><button class="btn btn-p" id="mmStart">مراجعة وبدء المهمة</button></section>
 <section class="msg-panel"><div class="mm-head"><h2>٤ · تقدم المهام</h2><button class="btn btn-s" id="mmJobsRefresh">↻ تحديث</button></div><div id="mmJobs"></div><div id="mmDetail"></div></section>`;
 const by=id=>el.querySelector('#'+id),select=by('mmList');if(selected)select.value=selected;select.onchange=()=>{selected=select.value;by('mmListResult').innerHTML=''};
 function populate(input,sel){const prev=sel.value,q=input.value.trim().toLowerCase(),found=groups.filter(g=>`${g.name} ${g.id}`.toLowerCase().includes(q));sel.innerHTML=found.length?found.map(g=>`<option value="${escm(g.id)}">${escm(g.name)} · ${g.count}</option>`).join(''):'<option value="">لا توجد مجموعة مطابقة</option>';if(found.some(g=>g.id===prev))sel.value=prev}
 for(const [search,id] of [['mmSourceSearch','mmSource'],['mmTargetSearch','mmTarget']]){populate(by(search),by(id));by(search).oninput=()=>populate(by(search),by(id))}
 by('mmRefresh').onclick=()=>refresh(true);by('mmJobsRefresh').onclick=()=>refresh(false);
 by('mmExtract').onclick=async()=>{const b=by('mmExtract');b.disabled=true;try{const r=await api('/api/member-manager/extract',{groupId:by('mmSource').value,name:by('mmName').value,count:Number(by('mmCount').value)});selected=r.id;toast(`✅ حُفظ ${r.count} عضو · لم تتوفر أرقام ${r.unavailable}`);await refresh()}catch(e){message(e)}finally{b.disabled=false}};
 async function view(){if(!select.value)throw Error('اختر قائمة');return api('/api/member-manager/members?id='+encodeURIComponent(select.value))}
 by('mmView').onclick=async()=>{try{const r=await view(),box=by('mmListResult');box.innerHTML='<input class="mm-search" id="mmMemberSearch" placeholder="بحث بالاسم أو الرقم"><div id="mmMemberRows"></div>';function draw(){const q=box.querySelector('#mmMemberSearch').value.toLowerCase();const items=r.members.filter(m=>`${m.name} ${m.jid}`.toLowerCase().includes(q));box.querySelector('#mmMemberRows').innerHTML=items.slice(0,200).map(m=>`<div class="mm-row"><b>${escm(m.name)}</b><span dir="ltr">+${escm(m.jid.split('@')[0])}</span></div>`).join('')||'لا توجد نتائج';}box.querySelector('#mmMemberSearch').oninput=draw;draw()}catch(e){message(e)}};
 by('mmExport').onclick=async()=>{try{const r=await view(),csv='\ufeffالاسم,الرقم\r\n'+r.members.map(m=>[m.name,'+'+m.jid.split('@')[0]].map(v=>'"'+String(v).replace(/^[=+\-@]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='members.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(e){message(e)}};
 by('mmDelete').onclick=async()=>{if(!select.value||!confirm('حذف القائمة من الخادم؟'))return;try{await api('/api/member-manager/delete-list',{id:select.value});selected=null;await refresh()}catch(e){message(e)}};
 function updateKindUi(){
  const profiles=by('mmKind').value==='profiles';
  el.querySelectorAll('.mm-add').forEach(x=>x.hidden=profiles);
  by('mmTaskHint').textContent=profiles
    ? 'تُجلب صورة كل عضو على حدة وتُرسل إلى محادثتك الخاصة في تيليجرام؛ الصورة غير المتاحة تُتخطّى وتستمر بقية القائمة.'
    : 'تُنفّذ على أول عدد تختاره من القائمة، وتُحفظ النتائج لكل عضو.';
  by('mmTaskCaution').textContent=profiles
    ? 'لا تُرسل الصور إلا إلى تيليجرام الخاص بمالك الحساب. قد لا تتوفر بعض الصور؛ لا تُعاد محاولة النتيجة غير المؤكدة تلقائياً.'
    : 'الإضافة تحتاج صلاحية مشرف وتلتزم بموافقة الأعضاء. الملفات والقوائم محفوظة على خادمك؛ احذفها عند عدم الحاجة.';
  by('mmConsent').nextSibling.textContent=profiles
    ? ' أؤكد أن لدي إذناً لاستخدام بيانات هؤلاء الأعضاء وإرسال صورهم إلى تيليجرام الخاص بي.'
    : ' أؤكد أن لدي إذناً لاستخدام بيانات هؤلاء الأعضاء وتنفيذ المهمة.';
 }
 by('mmKind').onchange=updateKindUi;
 updateKindUi();
 by('mmStart').onclick=async()=>{
  const kind=by('mmKind').value,count=Number(by('mmJobCount').value),batch=Number(by('mmBatch').value),interval=Number(by('mmInterval').value);
  if(!by('mmConsent').checked)return toast('⚠️ أكد موافقة الأعضاء أولاً');
  if(!select.value)return toast('⚠️ اختر القائمة أولاً');
  const prompt=kind==='profiles'
    ? `تأكيد إرسال صور حتى ${count} عضو إلى تيليجرام الخاص بك؟`
    : `تأكيد إضافة حتى ${count} عضو، ${batch} كل ${interval} ثانية؟`;
  if(!confirm(prompt))return;
  const b=by('mmStart');b.disabled=true;
  try{
   await api('/api/member-manager/start',kind==='profiles'
    ? {listId:select.value,kind,count,confirmed:true}
    : {listId:select.value,kind,count,batch,interval,target:by('mmTarget').value,confirmed:true});
   toast(kind==='profiles'?'✅ بدأت مهمة الصور':'✅ بدأت المهمة');await refresh();
  }catch(e){message(e)}finally{b.disabled=false}
 };
 const jobs=by('mmJobs');function drawJobs(){jobs.innerHTML=overview.jobs.length?overview.jobs.map(j=>`<div class="mm-job"><div class="mm-head"><strong>${j.kind==='profiles'?'صور بروفايل إلى تيليجرام':'إضافة إلى مجموعة'} · ${escm(j.listName)}</strong><span class="mm-status">${escm(({running:'جارية',paused:'متوقفة',cancelled:'ملغية',completed:'مكتملة'})[j.status]||j.status)}</span></div><progress max="${j.total||1}" value="${j.index||0}"></progress><small>${j.index||0} / ${j.total} · ✅ ${j.success} · ❌ ${j.failed} · تخطّي ${j.skipped} · غير مؤكدة ${j.uncertain||0}</small><p>${escm(j.note||'')} ${j.status==='running'&&j.nextAt>Date.now()?'· الدفعة القادمة '+escm(fmt(j.nextAt)):''}</p><div class="mm-actions"><button class="btn btn-s" data-job="${escm(j.id)}" data-action="detail">التفاصيل</button>${j.status==='running'?`<button class="btn btn-s" data-job="${escm(j.id)}" data-action="pause">إيقاف مؤقت</button>`:''}${j.status==='paused'?`<button class="btn btn-s" data-job="${escm(j.id)}" data-action="resume">استئناف</button>`:''}${['running','paused'].includes(j.status)?`<button class="btn btn-s" data-job="${escm(j.id)}" data-action="cancel">إلغاء</button>`:`<button class="btn btn-s" data-job="${escm(j.id)}" data-action="delete">حذف السجل</button>`}</div></div>`).join(''):'<p>لا توجد مهام بعد.</p>';
 jobs.querySelectorAll('[data-action]').forEach(b=>b.onclick=async()=>{try{if(b.dataset.action==='detail'){const r=await api('/api/member-manager/job?id='+encodeURIComponent(b.dataset.job));by('mmDetail').innerHTML=`<h3>تفاصيل الأعضاء</h3>`+r.members.map(m=>`<div class="mm-row"><span>${escm(m.name)} · +${escm(m.jid.split('@')[0])}</span><small>${escm(m.detail||'بانتظار الدور')}</small></div>`).join('');return}if(['cancel','delete'].includes(b.dataset.action)&&!confirm('تأكيد الإجراء؟'))return;await api('/api/member-manager/control',{id:b.dataset.job,action:b.dataset.action});await refresh()}catch(e){message(e)}});}
 drawJobs();clearInterval(pollTimer);pollTimer=setInterval(async()=>{if(TAB!=='members'||!jobs.isConnected||document.hidden)return;try{overview=await api('/api/member-manager/overview');drawJobs()}catch{}},4000);
 }
 window.MemberManagerUI={render};
})();
