import http from 'node:http';
import {existsSync} from 'node:fs';
import {readFile, open} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {timingSafeEqual, randomBytes} from 'node:crypto';
import {setDefaultResultOrder} from 'node:dns';
import {waitForReachable} from './tunnel-health.mjs';
setDefaultResultOrder('ipv4first');
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServerFiles} from './files.mjs';
import {downloadPublicRepo} from './repository-download.mjs';
import {startTunnel,tunnelPassword,tunnelProvider,stopTunnel} from './tunnel.mjs';
import {resolveWorkRoot,workRoots,readProjectMeta} from './root-detect.mjs';

const here=dirname(fileURLToPath(import.meta.url));
let started=false, secret='',expiry=0,base='',baseSource='',logPath='',closed=false;
// [PANEL-RAM-GUARD] مؤقتات خمول/ذاكرة: اللوحة كانت تبقى حية أياماً وتستهلك الرام
// (عملية Node + cloudflared) فيتوقف البوت على الاستضافات الصغيرة.
let lastActivity=Date.now(), idleMs=20*60*1000, memLimitMb=200, idleTimer=null;
const probePath='/_control-health/'+randomBytes(16).toString('hex');
const jobs=new Map();let nextId=0;
const reply=(res,code,data)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))};
const auth=req=>{const v=String(req.headers['x-control-token']||'');const a=Buffer.from(v),b=Buffer.from(secret);return Date.now()<expiry&&a.length===b.length&&a.length>0&&timingSafeEqual(a,b)};
function originOK(req){if(!req.headers.origin)return true;try{return new URL(req.headers.origin).host===req.headers.host}catch{return false}}
async function body(req){let chunks=[],n=0;for await(const chunk of req){n+=chunk.length;if(n>650000)throw Error('حجم الطلب كبير');chunks.push(chunk)}return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}')}
function job(command,mode){if(jobs.size>=16){for(const [id,j] of jobs)if(j.done){jobs.delete(id);break}}if(jobs.size>=16)throw Error('عدد المهام ممتلئ');const id=String(++nextId);let child;if(mode==='node'){if(typeof command!=='string'||!command.endsWith('.js')&&!command.endsWith('.mjs')&&!command.endsWith('.cjs'))throw Error('اختر ملف JavaScript');child=spawn(process.execPath,[command],{cwd:dirname(command),stdio:['ignore','pipe','pipe'],detached:true})}else{if(typeof command!=='string'||!command.trim()||command.length>10000)throw Error('الأمر غير صالح');child=spawn('/bin/bash',['-lc',command],{cwd:base,stdio:['ignore','pipe','pipe'],detached:true})}const state={id,output:'',done:false,code:null,child};jobs.set(id,state);const add=b=>{state.output=(state.output+b.toString()).slice(-200000)};child.stdout.on('data',add);child.stderr.on('data',add);child.on('error',e=>{add(Buffer.from('\n'+e.message));state.done=true});child.on('close',(code,signal)=>{state.done=true;state.code=code??signal});return {id}}
async function tail(){try{const f=await open(logPath,'r');try{const st=await f.stat(),length=Math.min(st.size,120000),buf=Buffer.alloc(length),r=await f.read(buf,0,length,Math.max(0,st.size-length));return {text:buf.subarray(0,r.bytesRead).toString('utf8'),updatedAt:st.mtime.toISOString()}}finally{await f.close()}}catch{return {text:'لا يوجد لوق متاح بعد. سيظهر بعد تشغيل البوت بالمشغّل المحدّث.',updatedAt:null}}}
function stop(reason){if(closed)return;closed=true;if(reason){try{process.send?.({type:'log',message:'[PANEL-RAM-GUARD] إيقاف اللوحة: '+reason})}catch{}}try{stopTunnel()}catch{}for(const j of jobs.values())if(!j.done&&j.child.pid){try{process.kill(-j.child.pid,'SIGTERM')}catch{}}try{process.kill(-process.pid,'SIGTERM')}catch{process.exit(0)}setTimeout(()=>process.exit(0),100).unref()}

function ownRssMb(){try{return Math.round(process.memoryUsage().rss/1048576)}catch{return 0}}
function minutesLeft(){return Math.max(0,Math.round((idleMs-(Date.now()-lastActivity))/60000))}
function startMonitors(){
 if(idleTimer)return;
 const tickMs=Math.min(60_000,Math.max(5_000,Math.round(idleMs/4)));
 idleTimer=setInterval(()=>{
  if(closed)return;
  if(Date.now()-lastActivity>idleMs){stop('لا نشاط منذ '+Math.max(1,Math.round(idleMs/60000))+' دقيقة — تحرير الرام تلقائياً');return}
  const rss=ownRssMb();
  if(rss>memLimitMb){stop('استهلاك ذاكرة اللوحة '+rss+'MB تجاوز الحد '+memLimitMb+'MB');}
 },tickMs);
 if(typeof idleTimer.unref==='function')idleTimer.unref();
 try{process.send?.({type:'log',message:'[PANEL-RAM-GUARD] إغلاق تلقائي بعد '+Math.max(1,Math.round(idleMs/60000))+' دقيقة خمول · حد ذاكرة اللوحة '+memLimitMb+'MB · استهلاكها الحالي '+ownRssMb()+'MB'})}catch{}
}
async function launch(settings){if(started)throw Error('already started');started=true;secret=settings.token;expiry=settings.expiry;
 // [PATH-PORTABILITY] لا نثق بـ cwd: نكتشف مشروع البوت الحقيقي حتى لا تُعرض مسارات استضافة قديمة
 const resolvedRoot=resolveWorkRoot(settings.base,{here,logger:{warn:m=>{try{process.send?.({type:'log',message:m})}catch{}} }});
 base=resolvedRoot.base;baseSource=resolvedRoot.source;
 logPath=resolve(settings.logPath);
 idleMs=Math.max(10_000,Math.round((Number(settings.idleMinutes)||Number(process.env.BOT_CONTROL_IDLE_MINUTES)||20)*60*1000));
 memLimitMb=Math.max(64,Number(settings.memLimitMb)||Number(process.env.BOT_CONTROL_MEM_MB)||200);
 startMonitors();
 const files=createServerFiles({home:base});
 const server=http.createServer(async(req,res)=>{try{const u=new URL(req.url,'http://localhost');lastActivity=Date.now();res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");if(req.method==='GET'&&u.pathname===probePath){res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'});return res.end('SERVER_CONTROL_HEALTH_OK')}if(req.method==='GET'&&(u.pathname==='/'||u.pathname==='/app.js'||u.pathname==='/server-explorer.js')){const file=u.pathname==='/'?'index.html':u.pathname.slice(1);res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end(await readFile(join(here,'public',file)))}if(!auth(req))return reply(res,401,{error:'الجلسة غير صالحة أو انتهت'});const getPaths=new Set(['/api/overview','/api/doctor','/api/server-files','/api/server-file','/api/server-file/download','/api/log','/api/shell/job']);if(req.method!==(getPaths.has(u.pathname)?'GET':'POST'))return reply(res,405,{error:'طريقة الطلب غير مسموحة'});if(req.method!=='GET'&&!originOK(req))return reply(res,403,{error:'مصدر غير مصرح'});const p=u.pathname;let b=req.method==='POST'?await body(req):{},data;if(p==='/api/overview'){const meta=readProjectMeta(base);data={expiry,base,baseSource,cwd:process.cwd(),roots:workRoots(base),version:meta.version,name:meta.name,runtime:{node:process.version,platform:process.platform,pid:process.pid},mem:{rssMb:ownRssMb(),limitMb:memLimitMb},idle:{minutes:Math.round(idleMs/60000),minutesLeft:minutesLeft()}}}
 else if(p==='/api/doctor'){const roots=workRoots(base);data=await doctor(base,logPath,roots)}else if(p==='/api/server-files')data=await files.list(u.searchParams.get('path')||base);else if(p==='/api/server-file')data=await files.read(u.searchParams.get('path'));else if(p==='/api/server-file/save')data=await files.save(b.path,b.content,b.hash);else if(p==='/api/server-file/delete'){if(b.force===true&&b.confirm!==true)throw Error('الحذف القسري يحتاج تأكيداً صريحاً');data=await files.remove(b.path,b.force===true)}else if(p==='/api/server-file/rename')data=await files.renameFile(b.path,b.name);else if(p==='/api/server-file/mkdir')data=await files.createFolder(b.path,b.name);else if(p==='/api/server-file/create')data=await files.createFile(b.path,b.name);else if(p==='/api/server-file/transfer')data=await files.transfer(b.path,b.directory,b.mode);else if(p==='/api/server-file/download'){const f=await files.download(u.searchParams.get('path'));res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':f.size,'Content-Disposition':"attachment; filename=download; filename*=UTF-8''"+encodeURIComponent(f.name)});return f.fd.createReadStream().on('error',()=>res.destroy()).pipe(res)}else if(p==='/api/download-repo'){const d=await files.list(b.directory||base);data=await downloadPublicRepo(b.url,{root:d.path})}else if(p==='/api/log')data=await tail();else if(p==='/api/shell/start')data=job(b.command,'shell');else if(p==='/api/node/start'){const f=await files.download(b.path);await f.fd.close();data=job(b.path,'node')}else if(p==='/api/shell/job'){const j=jobs.get(u.searchParams.get('id'));if(!j)throw Error('المهمة غير موجودة');data={id:j.id,output:j.output,done:j.done,code:j.code}}else if(p==='/api/shell/cancel'){const j=jobs.get(String(b.id));if(!j)throw Error('المهمة غير موجودة');if(!j.done){try{process.kill(-j.child.pid,'SIGTERM')}catch(e){if(e.code!=='ESRCH')throw e}}data={ok:true}}else if(p==='/api/stop'){reply(res,200,{ok:true});return setTimeout(stop,200)}else return reply(res,404,{error:'غير موجود'});reply(res,200,data)}catch(e){if(!res.headersSent)reply(res,400,{error:String(e.message||'خطأ').slice(0,300)})}});
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
 const port=server.address().port;
 const timer=()=>{let ms=expiry-Date.now();if(ms<=0)return stop();setTimeout(timer,Math.min(ms,2147483647)).unref()};timer();
 const useLocalOnly=settings.localOnly===true || !(process.env.ENABLE_TUNNEL === '1' && process.env.DISABLE_TUNNEL !== '1');
 const url=useLocalOnly ? `http://127.0.0.1:${port}` : await startTunnel(port,{info(){}},url=>{try{process.send?.({type:'url',url})}catch{}},url=>waitForReachable(url,probePath));
 if(!url||(!useLocalOnly&&!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(url))){try{process.send?.({type:'error',message:'تعذر إنشاء رابط HTTPS تم التحقق منه. فعّل ENABLE_TUNNEL=1 أو استخدم /srv على الرابط العام للبوت'})}catch{}return stop()}
 try{process.send?.({type:'ready',url,port,provider:tunnelProvider(),password:tunnelPassword(),...(settings.localOnly===true?{probePath}:{})})}catch{};
}

async function doctor(root,log,roots){
 const {access,W_OK,R_OK}=await import('node:fs/promises');
 const {constants}=await import('node:fs');
 const checks=[];
 const add=(label,path,level,note='')=>checks.push({label,path,level,ok:level!=='fail',note});
 const check=async(label,path,{write=true,level='fail'}={})=>{try{await access(path,(write?W_OK|R_OK:constants.R_OK));add(label,path,'ok')}catch(e){add(label,path,level,String(e.code||e.message))}};
 add('مجلد المشروع',root,existsSync(root)?'ok':'fail',existsSync(root)?'':'المسار غير موجود');
 await check('قراءة/كتابة مجلد البيانات',join(root,'data'));
 await check('مجلد السجلات',join(root,'logs'),{level:'warn'});
 await check('السجلات',log||join(root,'bot.log'),{write:false,level:'warn'});
 add('حزمة البوت',join(root,'dist','index.mjs'),existsSync(join(root,'dist','index.mjs'))?'ok':'fail');
 add('المشغّل',join(root,'bootstrap','index.mjs'),existsSync(join(root,'bootstrap','index.mjs'))?'ok':'fail');
 // الجلسات قد تكون خارج المشروع (مخزن خارجي) — نتحقق من كل الأماكن المحتملة
 const sessionCandidates=[join(root,'wa-sessions'),process.env.BOT_EXTERNAL_DEPS_DIR?join(process.env.BOT_EXTERNAL_DEPS_DIR,'wa-sessions'):'',join(root,'bot-data')].filter(Boolean);
 const sessionFound=sessionCandidates.find(p=>existsSync(p));
 add('مخزن الجلسات',sessionFound||sessionCandidates[0],sessionFound?'ok':'warn',sessionFound?'':'لم يُنشأ بعد (طبيعي قبل أول ربط)');
 let ffmpeg=null;
 try{const mod=await import('file://'+join(root,'dist','services','media','ffmpeg-path.mjs').replace(/\\/g,'/'));ffmpeg=await mod.getFfmpegPath()}catch{}
 add('ffmpeg',ffmpeg||'غير متوفر',ffmpeg?'ok':'fail');
 const failing=checks.filter(c=>c.level==='fail');
 return {ok:failing.length===0,base:root,source:baseSource,roots,checks,binary:{ffmpeg,ffmpegOk:!!ffmpeg,ytdlp:process.env.YTDLP_PATH||null},node:process.version,updatedAt:new Date().toISOString()};
}
process.on('message',msg=>{if(msg?.type==='start')launch(msg).catch(e=>{try{process.send?.({type:'error',message:e.message})}catch{}stop()})});
process.on('SIGTERM',()=>process.exit(0));
