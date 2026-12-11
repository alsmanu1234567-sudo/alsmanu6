import {createServerFiles} from '../services/developer/server-files.mjs';
import {downloadPublicRepo} from '../services/developer/repository-download.mjs';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {runShell} from '../services/developer/shell.mjs';
import {askCodeAI} from '../services/developer/code-ai.mjs';
import {webappBaseUrl} from './webapp-auth.mjs';
// [MEDIA-TOOLS v8.96.0] مكتبة التنزيل: تنزيل/فحص yt-dlp + ffmpeg من اللوحة مع لوق حي
import * as mediaTools from '../services/developer/media-tools.mjs';
// [v8.97.8] 📦 خزنة الجلسات: نسخ كامل + استرداد آمن (تحقق قبل/بعد الكتابة،
// لا حذف قبل النجاح، وبيانات المستخدم في مسار منفصل تماماً).
import {createSessionRoutes} from './developer-session-routes.mjs';
import {readdirSync as _rdSess, statSync as _stSess} from 'node:fs';
import {join as _joinSess} from 'node:path';
export function createDeveloperWeb({developerId,github,ai,texts,stats,sites,admin,diagnostics,replyDiag,backup=null,sessionVault=null,clock=Date.now}){
 const tokens=new Map(),life=60*60*1000,serverFiles=createServerFiles();
 const check=uid=>{if(String(uid)!==String(developerId))throw Error('غير مصرح')};
 function issue(uid){check(uid);const base=webappBaseUrl();if(!base)throw Error('رابط HTTPS الموثّق غير جاهز بعد؛ سيُنشأ تلقائياً عند نجاح الفحص');for(const [key,expiry] of tokens)if(expiry<=clock())tokens.delete(key);tokens.clear();const token=randomBytes(32).toString('base64url');tokens.set(token,clock()+life);return `${base.replace(/\/+$/,'')}/developer-console#${token}`}
 function revoke(uid){check(uid);const count=tokens.size;tokens.clear();return count}
 function auth(req,res,next){const token=req.headers['x-developer-token'],expiry=tokens.get(token);res.setHeader('Cache-Control','no-store');if(!expiry||expiry<=clock()){if(token)tokens.delete(token);return res.status(401).json({error:'انتهت الجلسة؛ افتح رابطاً جديداً من البوت'});}if(req.method!=='GET'&&req.headers.origin){const origin=req.headers.origin;const host=req.headers.host;try{if(new URL(origin).host!==host) return res.status(403).json({error:'مصدر الطلب غير مصرح'})}catch{return res.status(403).json({error:'مصدر الطلب غير مصرح'})}}next()}
 const validRepo=x=>{x=String(x||'');if(!/^[\w.-]+\/[\w.-]+$/.test(x)||x.split('/').some(p=>p==='.'||p==='..'))throw Error('المستودع غير صالح');return x};
 const validPath=x=>{x=String(x||'').replace(/^\/+|\/+$/g,'');if(x.split('/').some(p=>p==='..'||p==='.')||x.length>1000)throw Error('المسار غير صالح');return x.split('/').map(encodeURIComponent).join('/')};
 const guarded=fn=>async(req,res)=>{try{res.json(await fn(req))}catch(e){res.status(400).json({error:String(e.message||'تعذر تنفيذ الطلب').slice(0,300)})}};
 function register(app){
  app.get('/developer-console',async(_req,res)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");res.type('html').send(await readFile(new URL('../public/developer-console.html',import.meta.url),'utf8'))});
  app.get('/developer-console.js',async(_req,res)=>{res.setHeader('Cache-Control','no-store');res.type('application/javascript').send(await readFile(new URL('../public/developer-console.js',import.meta.url),'utf8'))});
  app.get('/server-explorer.js',async(_req,res)=>{res.setHeader('Cache-Control','no-store');res.type('application/javascript').send(await readFile(new URL('../public/server-explorer.js',import.meta.url),'utf8'))});
  app.get('/api/developer/overview',auth,guarded(async()=>({stats:stats(),githubConfigured:github.hasToken(),model:ai.model(String(developerId)),texts:texts.list()})));
  app.post('/api/developer/shell',auth,guarded(async req=>runShell(req.body?.command)));
  app.get('/api/developer/diagnostics',auth,guarded(async()=>{if(!diagnostics)throw Error('التشخيص غير متاح');return diagnostics.snapshot()}));
  app.get('/api/developer/reply-diag/overview',auth,guarded(async()=>{if(!replyDiag)throw Error('تشخيص الرد غير متاح');return replyDiag.overview(developerId)}));
  app.post('/api/developer/reply-diag/action',auth,guarded(async req=>{if(!replyDiag)throw Error('تشخيص الرد غير متاح');return replyDiag.action(developerId,req.body?.name,req.body?.payload||{})}));
  // [DEV-WA-CONTROL] مركز واتساب الخام: المحادثات، الرسائل، الأحداث،
  // المسار الزمني، وإجراءات الإرسال/إعادة الطلب/الاستخراج — خلف نفس توكن المطوّر.
  if(replyDiag?.whatsappOverview){
   app.get('/api/developer/whatsapp/overview',auth,guarded(async()=>replyDiag.whatsappOverview(developerId)));
   app.get('/api/developer/whatsapp/chats',auth,guarded(async()=>replyDiag.whatsappOverview(developerId).then(x=>({chats:x.chats||[],groups:x.groups||[],privateChats:x.privateChats||[]}))));
   app.get('/api/developer/whatsapp/messages',auth,guarded(async req=>replyDiag.whatsappMessages(developerId,req.query?.jid,req.query?.limit)));
   app.get('/api/developer/whatsapp/events',auth,guarded(async req=>replyDiag.whatsappEvents(developerId,{jid:req.query?.jid,id:req.query?.id,limit:req.query?.limit})));
   app.post('/api/developer/whatsapp/action',auth,guarded(async req=>replyDiag.whatsappAction(developerId,req.body?.name,req.body?.payload||{})));
   app.get('/api/developer/whatsapp/media',auth,async(req,res)=>{try{const out=await replyDiag.whatsappMedia(developerId,req.query?.jid,req.query?.id);if(!out?.buffer?.length)return res.status(404).json({error:out?.meta?.errors?.join(' | ')||'الوسيط غير متاح'});res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type',out.meta?.mimetype||'application/octet-stream');res.setHeader('Content-Disposition',`inline; filename="diagnostic-${String(req.query?.id||'media').replace(/[^a-zA-Z0-9_.-]/g,'_')}"`);res.setHeader('X-Media-Source',String(out.via||'unknown'));res.end(out.buffer)}catch(e){res.status(400).json({error:String(e?.message||'تعذر تنزيل الوسيط').slice(0,300)})}});
  }
  // ═══ [MEDIA-TOOLS v8.96.0] مكتبة التنزيل ═══
  // حالة المكتبات + جاهزية /vid /song /film
  app.get('/api/developer/media-lib',auth,guarded(async()=>mediaTools.librariesOverview()));
  // تنزيل مكتبة مع **لوق حي** (NDJSON: سطر لكل حدث، ينتهي بـ done)
  app.get('/api/developer/media-lib/install',auth,async(req,res)=>{
   res.setHeader('Content-Type','application/x-ndjson; charset=utf-8');
   res.setHeader('Cache-Control','no-store');
   res.setHeader('X-Accel-Buffering','no');
   let closed=false;
   req.on('close',()=>{closed=true});
   const send=obj=>{if(closed)return;try{res.write(JSON.stringify(obj)+'\n')}catch{}};
   const key=String(req.query?.key||'yt-dlp');
   try{
    send({type:'start',key,at:Date.now(),message:'بدء تنزيل '+key});
    const result=await mediaTools.installLibrary(key,{onProgress:m=>send({type:'log',message:m,at:Date.now()})});
    send({type:'result',ok:result.ok,result});
    const overview=await mediaTools.librariesOverview();
    send({type:'state',state:overview});
    send({type:'done',ok:result.ok,message:result.ok?'تم ✅ المكتبة جاهزة وتعمل':'انتهى التنزيل لكن هناك تحذير'});
   }catch(e){
    send({type:'error',message:String(e?.message||e).slice(0,300)});
    send({type:'done',ok:false,message:'فشل التنزيل'});
   }
   try{res.end()}catch{}
  });
  // تنزيل كل ما هو قابل للتنزيل تلقائياً (yt-dlp + النسخة المستقلة)
  app.get('/api/developer/media-lib/install-all',auth,async(req,res)=>{
   res.setHeader('Content-Type','application/x-ndjson; charset=utf-8');
   res.setHeader('Cache-Control','no-store');
   res.setHeader('X-Accel-Buffering','no');
   let closed=false;req.on('close',()=>{closed=true});
   const send=obj=>{if(closed)return;try{res.write(JSON.stringify(obj)+'\n')}catch{}};
   try{
    const results=await mediaTools.installAll({onProgress:m=>send({type:'log',message:m,at:Date.now()})});
    send({type:'result',results});
    send({type:'state',state:await mediaTools.librariesOverview()});
    send({type:'done',ok:results.some(r=>r.ok),message:'انتهى تثبيت كل المكتبات'});
   }catch(e){send({type:'error',message:String(e?.message||e).slice(0,300)});send({type:'done',ok:false,message:'فشل'})}
   try{res.end()}catch{}
  });
  // اختبار حقيقي: تنزيل صوت + فيديو والتأكد من البايتات (SSE/NDJSON لوق حي)
  app.get('/api/developer/media-lib/test',auth,async(req,res)=>{
   res.setHeader('Content-Type','application/x-ndjson; charset=utf-8');
   res.setHeader('Cache-Control','no-store');
   res.setHeader('X-Accel-Buffering','no');
   let closed=false;req.on('close',()=>{closed=true});
   const send=obj=>{if(closed)return;try{res.write(JSON.stringify(obj)+'\n')}catch{}};
   try{
    send({type:'log',message:'🧪 بدء الاختبار: قراءة المكتبة…',at:Date.now()});
    const r=await mediaTools.selfTest({url:req.query?.url||undefined});
    send({type:'log',message:'النتيجة: '+(r.diagnosis||''),at:Date.now()});
    send({type:'test',report:r});
    send({type:'done',ok:Boolean(r.ok||r.pipelineOk),message:r.diagnosis||'انتهى الاختبار'});
   }catch(e){send({type:'error',message:String(e?.message||e).slice(0,300)});send({type:'done',ok:false,message:'فشل الاختبار'})}
   try{res.end()}catch{}
  });
  // 🍪 الكوكيز — الحل الجذري لحجب «Sign in to confirm you're not a bot»
  app.get('/api/developer/media-lib/cookies',auth,guarded(async()=>mediaTools.cookiesStatus()));
  app.post('/api/developer/media-lib/cookies',auth,guarded(async req=>{
    const body=req.body||{};
    if(body.action==='clear')return mediaTools.clearCookies();
    const payload=body.content||body.text||body.cookies;
    if(!payload)throw Error('الصق محتوى ملف الكوكيز أولاً');
    return mediaTools.saveCookies(payload);
  }));
  // اختبار الكوكيز فعلياً بلوق حي (يفتح فيديو وينزّل بايتات حقيقية)
  app.get('/api/developer/media-lib/cookies/test',auth,async(req,res)=>{
   res.setHeader('Content-Type','application/x-ndjson; charset=utf-8');
   res.setHeader('Cache-Control','no-store');
   res.setHeader('X-Accel-Buffering','no');
   let closed=false;req.on('close',()=>{closed=true});
   const send=obj=>{if(closed)return;try{res.write(JSON.stringify(obj)+'\n')}catch{}};
   try{
    const st=await mediaTools.cookiesStatus();
    if(!st.installed)throw Error('لا يوجد ملف كوكيز — الصق المحتوى واحفظه أولاً');
    send({type:'log',message:'📄 الكوكيز: '+st.lines+' سطر · '+st.bytes+' بايت · '+st.verdict,at:Date.now()});
    send({type:'log',message:'🌐 فتح فيديو تجريبي على يوتيوب…',at:Date.now()});
    const r=await mediaTools.testCookies({videoId:req.query?.videoId||undefined});
    for(const st2 of (r.steps||[]))send({type:'log',message:(st2.ok?'✅ ':'❌ ')+st2.step+(st2.title?' — '+st2.title:'')+(st2.formats?' — صيغ: '+st2.formats:'')+(st2.sizeMB?' — '+st2.sizeMB+' م.ب':'')+(st2.error?' — '+String(st2.error).slice(0,140):''),at:Date.now()});
    send({type:'cookietest',report:r});
    send({type:'done',ok:Boolean(r.ok),message:r.verdict||''});
   }catch(e){send({type:'error',message:String(e?.message||e).slice(0,300)});send({type:'done',ok:false,message:'فشل الاختبار'})}
   try{res.end()}catch{}
  });
  app.get('/api/developer/media-lib/diagnostics',auth,guarded(async()=>mediaTools.diagnostics()));
  app.get('/api/developer/server-files',auth,guarded(async req=>serverFiles.list(req.query?.path||undefined)));
  app.get('/api/developer/server-file',auth,guarded(async req=>serverFiles.read(req.query?.path)));
  app.post('/api/developer/server-file/save',auth,guarded(async req=>serverFiles.save(req.body?.path,req.body?.content,req.body?.hash)));
  app.post('/api/developer/server-file/delete',auth,guarded(async req=>serverFiles.remove(req.body?.path)));
  app.post('/api/developer/server-file/rename',auth,guarded(async req=>serverFiles.renameFile(req.body?.path,req.body?.name)));
  app.post('/api/developer/server-file/mkdir',auth,guarded(async req=>serverFiles.createFolder(req.body?.path,req.body?.name)));
  app.post('/api/developer/server-file/transfer',auth,guarded(async req=>serverFiles.transfer(req.body?.path,req.body?.directory,req.body?.mode)));
  // ═══ [RUN-FILE v8.98.9] ③ تشغيل ملف تنفيذي بضغطة من مدير الملفات ═══
  // يسمح بتشغيل .sh · .mjs · .js · .cjs · .py فقط (ليس أي ملف).
  // يمرّ عبر runShell الآمن: مهلة + حد مخرجات + بلا shell injection
  // (المسار يُهرب بـ JSON.stringify ويُستدعى بـ node/bash/python3 صراحةً).
  // ═══ [v8.98.9] 🚀 مسارات مدير الملفات الموسّع ═══
  app.get('/api/developer/server-file/stats',auth,guarded(async req=>serverFiles.dirStats(req.query?.path)));
  app.get('/api/developer/server-file/tree',auth,guarded(async req=>serverFiles.tree(req.query?.path,{depth:Number(req.query?.depth)||3})));
  app.get('/api/developer/server-file/search',auth,guarded(async req=>serverFiles.search(req.query?.path,req.query?.q,{inContent:req.query?.content==='1'})));
  app.post('/api/developer/server-file/remove-any',auth,guarded(async req=>{
    const p=String(req.body?.path||'').trim();
    if(!p) throw Error('حدد مساراً');
    return serverFiles.removeAny(p,{recursive:!!req.body?.recursive});
  }));
  app.get('/api/developer/server-file/zip',auth,async(req,res)=>{
    try{
      const r=await serverFiles.zipDir(req.query?.path);
      const fs=await import('node:fs');
      const os=await import('node:os');
      const path=await import('node:path');
      const name=(path.basename(r.path)||'folder').replace(/[^\w.-]/g,'_');
      const tmp=path.join(os.tmpdir(),'zip-'+Date.now()+'-'+name+'.zip');
      fs.writeFileSync(tmp,r.zip);
      res.setHeader('Content-Type','application/zip');
      res.setHeader('Content-Disposition','attachment; filename="'+name+'.zip"');
      res.setHeader('Content-Length',r.zip.length);
      const st=fs.createReadStream(tmp);
      st.pipe(res);
      st.on('close',()=>{try{fs.unlinkSync(tmp)}catch{}});
      st.on('error',()=>res.destroy());
    }catch(e){res.status(400).json({error:String(e.message||e).slice(0,300)})}
  });
  app.post('/api/developer/server-file/run',auth,guarded(async req=>{
    const raw=String(req.body?.path||'').trim();
    if(!raw) throw Error('حدد ملفاً لتشغيله');
    if(!/\.(sh|mjs|cjs|js|py)$/i.test(raw)) throw Error('التشغيل مسموح لملفات .sh · .mjs · .js · .cjs · .py فقط');
    const q=JSON.stringify(raw);
    let cmd;
    if(/\.sh$/i.test(raw)) cmd=`bash ${q}`;
    else if(/\.mjs$|\.cjs$|\.js$/i.test(raw)) cmd=`node ${q}`;
    else cmd=`python3 ${q}`;
    const result=await runShell(cmd,{timeoutMs:Number(req.body?.timeoutMs)||60000});
    return {ok:result.code===0,...result,command:cmd};
  }));
  app.get('/api/developer/server-file/download',auth,async(req,res)=>{try{const f=await serverFiles.download(req.query?.path);res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition',"attachment; filename=download; filename*=UTF-8''"+encodeURIComponent(f.name));res.setHeader('Content-Length',f.size);const stream=f.fd.createReadStream();stream.on('error',()=>res.destroy());stream.pipe(res)}catch(e){res.status(400).json({error:String(e.message||'تعذر التنزيل').slice(0,300)})}});
  app.post('/api/developer/download-repo',auth,guarded(async req=>{const directory=req.body?.directory;if(directory){const checked=await serverFiles.list(directory);return downloadPublicRepo(req.body?.url,{root:checked.path})}return downloadPublicRepo(req.body?.url)}));
  app.post('/api/developer/revoke',auth,guarded(async()=>({ok:true,revoked:revoke(developerId)})));
  app.post('/api/developer/text',auth,guarded(async req=>{const {key,value,reset}=req.body||{};if(!texts.list().includes(key))throw Error('النص غير معروف');if(reset)texts.reset(key);else {if(typeof value!=='string'||value.length>4000)throw Error('النص غير صالح');texts.set(key,value)}return {ok:true}}));
  app.get('/api/developer/text',auth,guarded(async req=>{const key=String(req.query.key||'');if(!texts.list().includes(key))throw Error('النص غير معروف');return {key,value:texts.get(key)}}));
  // ═══ [SETTINGS-BACKUP] نسخ إعدادات المستخدمين احتياطياً (بدون بيانات شخصية) ═══
  if(backup){
   app.get('/api/developer/backup/overview',auth,guarded(async()=>backup.overview()));
   app.post('/api/developer/backup/snapshot',auth,guarded(async req=>backup.snapshot(developerId,{areas:req.body?.areas})));
   app.post('/api/developer/backup/restore',auth,guarded(async req=>backup.restore(developerId,{snapshot:req.body?.snapshot,mode:req.body?.mode,areas:req.body?.areas,onlyExistingUsers:req.body?.onlyExistingUsers!==false})));
   // [v8.90.0] 🗑️ حذف نسخة مرفوعة على GitHub
   app.post('/api/developer/backup/github/delete',auth,guarded(async req=>backup.githubDelete(developerId,{repo:req.body?.repo,path:req.body?.path,branch:req.body?.branch,sha:req.body?.sha})));
   app.get('/api/developer/backup/github/list',auth,guarded(async req=>backup.githubList(developerId,{repo:req.query?.repo,dir:req.query?.dir,branch:req.query?.branch})));
   app.post('/api/developer/backup/github/push',auth,guarded(async req=>backup.githubPush(developerId,{repo:req.body?.repo,path:req.body?.path,branch:req.body?.branch,areas:req.body?.areas,message:req.body?.message})));
   app.post('/api/developer/backup/github/pull',auth,guarded(async req=>backup.githubPull(developerId,{repo:req.body?.repo,path:req.body?.path,branch:req.body?.branch,mode:req.body?.mode,areas:req.body?.areas,restore:req.body?.restore!==false})));
   app.get('/api/developer/backup/schedule',auth,guarded(async()=>backup.schedule()));
   app.post('/api/developer/backup/schedule',auth,guarded(async req=>backup.saveSchedule(developerId,req.body||{})));
   app.post('/api/developer/backup/schedule/run',auth,guarded(async()=>backup.runScheduleNow(developerId)));
   app.get('/api/developer/backup/github/repos',auth,guarded(async req=>backup.repos(String(req.query?.refresh||'')==='1').map(r=>({name:r.full_name,private:r.private,defaultBranch:r.default_branch}))));
  }
  app.get('/api/developer/github/status',auth,guarded(async()=>{if(typeof github.status==='function')return github.status();return {hasToken:github.hasToken(),error:github.hasToken()?null:'لا يوجد توكن'}}));
  app.get('/api/developer/repos',auth,guarded(async req=>{
    const force=String(req.query?.refresh||'')==='1';
    const shape=r=>({name:r.full_name||r.name,private:!!r.private,defaultBranch:r.default_branch||r.defaultBranch||'',url:r.html_url||r.url||''});
    if(!github.hasToken())throw Error('أضف توكن GitHub في البوت أولاً (قسم GitHub في البوت ← تغيير التوكن)');
    try{
      const list=await github.repos(force);
      return (Array.isArray(list)?list:[]).map(shape);
    }catch(primary){
      // [GH-REPOS-FALLBACK v8.21.0] مسار بديل: خدمة النسخ الاحتياطي (تستخدم نفس التوكن)
      try{const alt=backup?.repos?.(true)||[];if(Array.isArray(alt)&&alt.length)return alt.map(shape)}catch{}
      // تشخيص واضح بدل رسالة مبهمة
      let extra='';
      try{const st=github.status?await github.status():null;if(st)extra=` | توكن=${st.hasToken?'موجود ('+(st.tokenKind||'?')+')':'مفقود'} · الحساب=${st.login||'—'} · مستودعات=${st.repoCount??0} · خطأ=${st.error||'—'} · config=${st.configPath||'—'}`}catch{}
      throw Error(String(primary?.message||primary)+extra);
    }
  }));
  app.get('/api/developer/files',auth,guarded(async req=>{const repo=validRepo(req.query.repo),path=validPath(req.query.path),ref=String(req.query.ref||'');const data=await github.fetch(`/repos/${repo}/contents/${path}${ref?'?ref='+encodeURIComponent(ref):''}`);if(Array.isArray(data))return {items:data.map(x=>({name:x.name,path:x.path,type:x.type}))};if(data.type!=='file'||data.encoding!=='base64'||data.size>500000)throw Error('الملف غير مدعوم أو أكبر من 500 كيلوبايت');const bytes=Buffer.from(data.content,'base64'),content=bytes.toString('utf8');if(!Buffer.from(content,'utf8').equals(bytes)||content.includes('\0'))throw Error('هذا ملف ثنائي ولا يمكن تعديله من المحرر النصي');return {file:{path:data.path,sha:data.sha,content}}}));
  app.post('/api/developer/files',auth,guarded(async req=>{const {repo,path,sha,content,message,branch}=req.body||{};const p=validPath(path),r=validRepo(repo);if(!p||typeof content!=='string'||Buffer.byteLength(content)>500000||typeof sha!=='string'||!sha)throw Error('بيانات الملف غير صالحة');const body={message:String(message||'Update file from developer console').slice(0,200),content:Buffer.from(content).toString('base64'),sha};if(branch)body.branch=String(branch).slice(0,200);const result=await github.fetch(`/repos/${r}/contents/${p}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {ok:true,sha:result.content?.sha}}));
  const adminRequired=()=>{if(!admin)throw Error('إدارة البوت غير متاحة');return admin};
  app.get('/api/developer/users',auth,guarded(async req=>adminRequired().users(req.query?.q)));
  app.post('/api/developer/users',auth,guarded(async req=>adminRequired().updateUser(req.body||{})));
  app.get('/api/developer/workers',auth,guarded(async()=>adminRequired().workers()));
  app.post('/api/developer/workers/restart',auth,guarded(async req=>adminRequired().restart(req.body?.id)));
  app.post('/api/developer/maintenance',auth,guarded(async req=>adminRequired().maintenance(req.body?.enabled)));
  app.get('/api/developer/economy',auth,guarded(async()=>adminRequired().economy()));
  app.post('/api/developer/economy',auth,guarded(async req=>adminRequired().price(req.body?.key,req.body?.price)));
  app.get('/api/developer/guard',auth,guarded(async()=>adminRequired().guard()));
  app.post('/api/developer/guard',auth,guarded(async req=>adminRequired().setGuard(req.body||{})));
  app.get('/api/developer/broadcast',auth,guarded(async()=>adminRequired().broadcastStatus()));
  app.post('/api/developer/broadcast',auth,guarded(async req=>adminRequired().startBroadcast(req.body||{})));
  app.get('/api/developer/sites',auth,guarded(async()=>{if(!sites)throw Error('أداة المواقع غير متاحة');return sites.overview(String(developerId))}));
  app.post('/api/developer/sites/start',auth,guarded(async req=>{if(!sites)throw Error('أداة المواقع غير متاحة');return sites.start(String(developerId),req.body||{})}));
  app.post('/api/developer/sites/stop',auth,guarded(async req=>{if(!sites)throw Error('أداة المواقع غير متاحة');return sites.stop(String(developerId),req.body?.code)}));
  // [DEV-AI-NATIVE v8.95.0] 🐛 كان يمرّر `keyless` بينما askCodeAI يقرأ `native`
  // ⇒ المسار البديل (ذكاء ميتا) لا يُفعَّل أبداً وتظهر رسالة «أضف مفتاح NVIDIA»
  // رغم أنه موصول. الآن نمرّر native (ونُبقي keyless كاسم بديل للتوافق).
  app.post('/api/developer/ai',auth,guarded(async req=>{
    const nativeFn = typeof ai.native==='function' ? ai.native
      : (typeof ai.keyless==='function' ? ai.keyless : null);
    const out = await askCodeAI({
      apiKey: ai.key(String(developerId)),
      model: ai.model(String(developerId)),
      question: req.body?.question,
      context: req.body?.context,
      native: nativeFn,
      keyless: nativeFn,
    });
    return { ...out, engine: out.via==='native-bot' ? 'ذكاء ميتا (بلا مفتاح)' : (out.model||'NVIDIA') };
  }));
 
 // ═══ [v8.97.8] 📦 خزنة الجلسات ═══
 // تُسجَّل مساراتها داخل نفس `register` وبعد بوابة `auth` — لا وصول بلا توكن.
 if(sessionVault?.sessionsRoot){
  try{
   const routes=createSessionRoutes({
    sessionsRoot:sessionVault.sessionsRoot,
    backupsRoot:sessionVault.backupsRoot,
    getUserSessions:async uid=>{
     const root=sessionVault.sessionsRoot;
     let names=[];
     try{names=_rdSess(root)}catch{return []}
     return names.filter(d=>{try{return _stSess(_joinSess(root,d)).isDirectory()}catch{return false}})
      .filter(d=>!d.startsWith('.')&&!d.startsWith('_'))   // .staging- المؤقتة و_dead_sessions ليست جلسات
      // بلا uid ⇒ كل الجلسات على السيرفر (لوحة المطور)
      .filter(d=>!uid||d===String(uid)||d.startsWith(String(uid)+'_'))
      // [v8.97.8] الرقم = آخر مقطع رقمي في اسم المجلد — يعمل مع `uid_249…` و`249…`
      // و`_cod_249…`؛ الاشتقاق من uid وحده كان يُنتج رقماً فارغاً حين يكون uid فارغاً
      // فيُنشئ الاسترداد مجلداً جديداً بدل استبدال الجلسة القائمة.
      .map(d=>{const m=String(d).match(/(\d{8,})$/);return {key:d,dir:_joinSess(root,d),phone:m?m[1]:''}});
    },
    reconnect:sessionVault.reconnect,
    // [v8.98.5] 📤 جسر تلجرام — التصدير من الويب يجب أن يُرسل الملف للمستخدم
    sendToTelegram:sessionVault.sendToTelegram,
   });
   routes.register(app,{auth,guarded});
  }catch(e){try{console.error('[SESSION-VAULT] تعذّر تسجيل المسارات:',e?.message||e)}catch{}}
 }
 }
 return {issue,revoke,register};
}
