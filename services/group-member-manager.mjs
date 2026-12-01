import {mkdirSync,readFileSync,writeFileSync,renameSync,readdirSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {safeImageDownload} from './image-tools.mjs';

// Private, account-isolated lists and durable, explicitly confirmed operations.
const digitId=x=>{const s=String(x||'');if(!/@(?:s\.whatsapp\.net|c\.us)$/.test(s))return '';return s.split('@')[0].split(':')[0].replace(/\D/g,'')};
const jidOf=p=>{for(const x of [p?.pn,p?.phoneNumber]){const v=String(x||'');if(/^\+?\d{7,15}$/.test(v))return v.replace(/\D/g,'')+'@s.whatsapp.net'}for(const x of [p?.pn,p?.phoneNumber,p?.id,p?.jid]){const d=digitId(x);if(d.length>=7&&d.length<=15)return d+'@s.whatsapp.net'}return ''};
const alias=x=>String(x||'').replace(/:\d+(?=@)/,'').toLowerCase();
function isAdmin(sock,meta){const ids=[sock.user?.id,sock.user?.lid,sock.user?.jid,sock.user?.pn].filter(Boolean).map(alias),nums=ids.map(digitId).filter(Boolean);return (meta.participants||[]).some(p=>{const keys=[p.id,p.jid,p.pn,p.lid].filter(Boolean).map(alias);return keys.some(k=>ids.includes(k)||(digitId(k)&&nums.includes(digitId(k))))&&(p.admin==='admin'||p.admin==='superadmin'||p.isAdmin===true)});}
const int=(x,min,max,label)=>{const n=Number(x);if(!Number.isInteger(n)||n<min||n>max)throw Error(`${label} يجب أن يكون من ${min} إلى ${max}`);return n};
async function bounded(fn,ms=30000){let timer;try{return await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('انتهت مهلة الاتصال؛ راجع النتيجة')),ms);timer.unref?.()})])}finally{clearTimeout(timer)}}
const safeName=s=>String(s||'').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,100);
export function createGroupMemberManager({inMemoryDB,getUser,getBot,dataDir=fileURLToPath(new URL('../data/member-manager/',import.meta.url)),now=Date.now,download=safeImageDownload,autoStart=true}={}){
 const states=new Map(),running=new Set(),createLocks=new Set();let timer;
 mkdirSync(dataDir,{recursive:true,mode:0o700});
 const key=uid=>createHash('sha256').update(String(uid)).digest('hex');
 function persist(uid){const state=states.get(uid),file=join(dataDir,key(uid)+'.json'),tmp=file+'.tmp';writeFileSync(tmp,JSON.stringify(state),{mode:0o600});renameSync(tmp,file)}
 function get(uid){uid=String(uid);if(!states.has(uid)){let s;const file=join(dataDir,key(uid)+'.json');if(existsSync(file)){try{s=JSON.parse(readFileSync(file,'utf8'));if(String(s.uid)!==uid||!Array.isArray(s.lists)||!Array.isArray(s.jobs))throw Error('invalid')}catch{throw Error('تعذر قراءة بيانات القوائم؛ لم يتم استبدال الملف')}}else s={uid,lists:[],jobs:[]};s.lists=Array.isArray(s.lists)?s.lists:[];s.jobs=Array.isArray(s.jobs)?s.jobs:[];for(const j of s.jobs)if(j.inFlight){j.status='paused';j.note='توقفت أثناء عملية غير مؤكدة؛ راجع النتائج قبل الاستئناف';const m=j.members?.[j.inFlight.index];if(m){m.status='uncertain';m.detail='انقطع الاتصال أثناء الطلب؛ راجع النتيجة';j.index=Math.max(j.index||0,j.inFlight.index+1);j.uncertain=(j.uncertain||0)+1}j.inFlight=null}states.set(uid,s);persist(uid)}return states.get(uid)}
 function sockFor(uid){const value=inMemoryDB?.sessions?.get(String(uid)),s=value?.sock||value;if(!s?.user?.id||!s.groupMetadata)throw Error('واتساب غير متصل للرقم النشط');return s}
 function findList(uid,id){const a=get(uid).lists.find(x=>x.id===String(id));if(!a)throw Error('القائمة غير موجودة');return a}
 function findJob(uid,id){const a=get(uid).jobs.find(x=>x.id===String(id));if(!a)throw Error('المهمة غير موجودة');return a}
 function socketId(s){return alias(s.user?.pn||s.user?.id)}
 async function group(sock,id){if(!/^[\w.:-]+@g\.us$/.test(String(id||'')))throw Error('معرّف المجموعة غير صالح');const meta=await bounded(()=>sock.groupMetadata(id));if(!meta||meta.id&&meta.id!==id||!Array.isArray(meta.participants))throw Error('المجموعة غير متاحة');return meta}
 function overview(uid){const s=get(uid);return {lists:s.lists.map(({members,...v})=>({...v,count:members.length})),jobs:s.jobs.map(({members,inFlight,...j})=>({...j,total:members.length}))}}
 async function groups(uid){const s=sockFor(uid);if(typeof s.groupFetchAllParticipating!=='function')throw Error('تعذر تحميل المجموعات من واتساب');const all=await bounded(()=>s.groupFetchAllParticipating());return Object.values(all||{}).filter(g=>g?.id?.endsWith('@g.us')).map(g=>({id:g.id,name:safeName(g.subject)||'مجموعة',count:Number(g.size)||0})).sort((a,b)=>a.name.localeCompare(b.name,'ar'))}
 async function extract(uid,{groupId,name,count}={}){uid=String(uid);const s=get(uid);if(s.lists.length>=30)throw Error('الحد الأقصى 30 قائمة؛ احذف قائمة أولاً');const sock=sockFor(uid),meta=await group(sock,groupId),limit=int(count,1,5000,'العدد');const seen=new Set(),members=[];let unavailable=0;for(const p of meta.participants){const jid=jidOf(p);if(!jid){unavailable++;continue}if(seen.has(jid))continue;seen.add(jid);const known=sock.contacts?.[jid]||{};members.push({jid,name:safeName(p.notify||p.name||p.pushName||known.name||known.notify)||'عضو'});if(members.length>=limit)break}if(!members.length)throw Error('لم يوفّر واتساب أرقاماً متاحة لهذه المجموعة');const list={id:randomUUID(),name:safeName(name)||safeName(meta.subject)||'قائمة أعضاء',source:groupId,sourceName:safeName(meta.subject),sender:socketId(sock),createdAt:now(),unavailable,members};s.lists.push(list);persist(uid);return {id:list.id,count:members.length,unavailable}}
 function members(uid,id,q=''){const l=findList(uid,id),search=String(q).trim().toLowerCase().slice(0,100);return {name:l.name,members:l.members.filter(m=>!search||m.name.toLowerCase().includes(search)||m.jid.includes(search)).slice(0,5000)}}
 function removeList(uid,id){uid=String(uid);const s=get(uid),l=findList(uid,id);if(s.jobs.some(j=>j.listId===l.id&&(['running','paused'].includes(j.status)||j.inFlight)))throw Error('أوقف أو احذف مهام هذه القائمة أولاً');s.lists=s.lists.filter(x=>x!==l);persist(uid);return {ok:true}}
 async function createJob(uid,input={}){
  uid=String(uid);
  if(createLocks.has(uid))throw Error('توجد مهمة قيد الإنشاء؛ حاول مرة أخرى');
  createLocks.add(uid);
  try{
   const s=get(uid),list=findList(uid,input.listId);
   if(input.confirmed!==true)throw Error('يجب تأكيد موافقة المستلمين قبل البدء');
   if(s.jobs.some(j=>['running','paused'].includes(j.status)||j.inFlight))throw Error('توجد مهمة جارية أو متوقفة؛ أنهها أولاً');
   const sock=sockFor(uid);
   if(socketId(sock)!==list.sender)throw Error('اختر رقم واتساب نفسه الذي أنشأ القائمة');
   const kind=input.kind;
   if(!['add','profiles'].includes(kind))throw Error('نوع المهمة غير صالح');
   const count=int(input.count,1,Math.min(list.members.length,5000),'العدد');
   let target='';
   if(kind==='add'){
    target=String(input.target||'');
    const meta=await group(sock,target);
    if(!isAdmin(sock,meta))throw Error('يجب أن يكون الرقم مشرفاً في المجموعة المستهدفة');
   }else if(!getBot?.()||!getUser?.(uid)?.telegramChatId)throw Error('تيليجرام غير جاهز أو لم تبدأ البوت من حسابك');
   const batch=kind==='add'?int(input.batch,1,50,'حجم الدفعة'):1;
   const interval=kind==='add'?int(input.interval,30,86400,'الفاصل بالثواني'):2;
   // Re-check after the awaited validation: this keeps the invariant even if
   // another control path changed the account state while WhatsApp responded.
   if(s.jobs.some(j=>['running','paused'].includes(j.status)||j.inFlight))throw Error('توجد مهمة جارية أو متوقفة؛ أنهها أولاً');
   const chosen=list.members.slice(0,count).map(m=>({...m,status:'pending',detail:''}));
   const job={id:randomUUID(),kind,listId:list.id,listName:list.name,target,sender:list.sender,status:'running',createdAt:now(),nextAt:now(),batch,interval,index:0,success:0,failed:0,skipped:0,uncertain:0,note:'',inFlight:null,members:chosen};
   s.jobs.unshift(job);s.jobs=s.jobs.slice(0,50);persist(uid);return {id:job.id,total:count};
  }finally{createLocks.delete(uid)}
 }
 function jobDetail(uid,id){const {inFlight,...j}=findJob(uid,id);return {...j,members:j.members.map(m=>({...m}))}}
 function control(uid,id,action){uid=String(uid);const s=get(uid),j=findJob(uid,id);if(action==='pause'&&j.status==='running'){j.status='paused';j.note='أوقف المستخدم المهمة مؤقتاً'}else if(action==='resume'&&j.status==='paused'){if(j.inFlight)throw Error('انتظر اكتمال الطلب الحالي');j.status='running';j.nextAt=now();j.note=''}else if(action==='cancel'&&['running','paused'].includes(j.status)){j.status='cancelled';j.note='ألغى المستخدم المهمة'}else if(action==='delete'&&!['running','paused'].includes(j.status)&&!j.inFlight){s.jobs=s.jobs.filter(x=>x!==j)}else throw Error('الإجراء غير متاح في حالة المهمة');persist(uid);return {ok:true}}
 async function tick(uid,id){
  uid=String(uid);const lock=uid+':'+id;if(running.has(lock))return;
  const j=findJob(uid,id);if(j.kind!=='add'&&j.kind!=='profiles')throw Error('نوع المهمة غير صالح');
  if(j.status!=='running'||j.nextAt>now())return;running.add(lock);
  try{
    const sock=sockFor(uid);
    if(socketId(sock)!==j.sender)throw Error('تغير رقم واتساب النشط؛ أعد الرقم ثم استأنف');
    let meta;
    if(j.kind==='add'){
      meta=await group(sock,j.target);
      if(!isAdmin(sock,meta))throw Error('لم يعد الرقم مشرفاً في المجموعة');
    }
    const existing=new Set((meta?.participants||[]).map(jidOf).filter(Boolean));
    let processed=0;
    while(j.status==='running'&&j.index<j.members.length&&processed<j.batch){
      const m=j.members[j.index];
      if(m.status!=='pending'){j.index++;continue}
      if(j.kind==='add'&&existing.has(m.jid)){m.status='skipped';m.detail='موجود بالفعل';j.skipped++;j.index++;processed++;persist(uid);continue}
      j.inFlight={index:j.index,jid:m.jid};persist(uid);
      try{
        if(j.kind==='add'){
          const result=await bounded(()=>sock.groupParticipantsUpdate(j.target,[m.jid],'add'));
          const item=Array.isArray(result)?result[0]:null;const status=String(item?.status||item?.attrs?.status||'');
          if(!status){m.status='failed';m.detail='رد واتساب غير واضح';j.failed++;j.inFlight=null;j.index++;processed++;persist(uid);continue}
          if(status==='429'||status==='403'){m.status='skipped';m.detail='رفض أو تقييد من واتساب (رمز '+status+') — تم التخطي';j.skipped++;j.inFlight=null;j.index++;processed++;persist(uid);continue}
          if(status==='200'){m.status='success';m.detail='تمت الإضافة';j.success++;existing.add(m.jid)}
          else{m.status='failed';m.detail='رفض واتساب (رمز '+status+')';j.failed++}
        }else{
          let url;
          try{url=await bounded(()=>sock.profilePictureUrl(m.jid,'image'))}
          catch(e){const code=Number(e?.output?.statusCode||e?.statusCode||e?.status);if([401,403,404].includes(code)||/not[ -]?found|not[ -]?authorized/i.test(String(e?.message||'')))url=null;else throw e}
          if(!url){m.status='skipped';m.detail='الصورة غير متاحة';j.skipped++}
          else{
            const image=await download(url,{limit:5*1024*1024});
            await bounded(()=>getBot().sendPhoto(getUser(uid).telegramChatId,image,{caption:`${m.name}\n+${m.jid.split('@')[0]}`}));
            m.status='success';m.detail='أُرسلت إلى تيليجرام';j.success++
          }
        }
        j.inFlight=null;j.index++;processed++;persist(uid);
      }catch(e){
        // [UNCERTAIN-ON-FAIL] After a network/send failure the side effect may
        // already have happened. Mark the member uncertain and pause rather than
        // repeat it (persisted equivalent: m.status = "uncertain").
        const msg=String(e?.message||'تعذر تنفيذ الطلب'),was=j.inFlight;j.inFlight=null;
        if(was){m.status='uncertain';m.detail=('نتيجة غير مؤكدة: '+msg).slice(0,140);j.uncertain++;j.index++;j.note=msg.slice(0,180);if(j.status==='running')j.status='paused';persist(uid);break}
        if(/تغير رقم واتساب|لم يعد الرقم مشرف/u.test(msg)){j.status='paused';j.note=msg.slice(0,180);persist(uid);break}
        m.status='failed';m.detail=('تعذر التنفيذ: '+msg).slice(0,120);j.failed++;j.index++;processed++;j.note=msg.slice(0,180);persist(uid);continue
      }
    }
    if(j.index>=j.members.length&&j.status==='running'){j.status='completed';j.note='اكتملت المهمة'}else if(j.status==='running')j.nextAt=now()+j.interval*1000;persist(uid)
  }catch(e){j.status='paused';j.note=String(e?.message||'تعذر تشغيل المهمة').slice(0,180);persist(uid)}
  finally{running.delete(lock)}
 }
 async function tickAll(){for(const [uid,s] of states)for(const job of s.jobs)if(job.status==='running'&&job.nextAt<=now())await tick(uid,job.id)}
 // Load only files created by this service; restart uncertain in-flight work paused.
 for(const file of readdirSync(dataDir)){if(!/^[a-f0-9]{64}\.json$/.test(file))continue;try{const s=JSON.parse(readFileSync(join(dataDir,file),'utf8'));if(s.uid&&key(s.uid)+'.json'===file)get(s.uid)}catch{}}
 if(autoStart){timer=setInterval(()=>{void tickAll().catch(()=>{})},1000);timer.unref?.()}
 return {overview,groups,extract,members,removeList,createJob,jobDetail,control,tick,tickAll,close(){if(timer)clearInterval(timer)}};
}
