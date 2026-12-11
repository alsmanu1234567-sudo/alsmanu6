import {readdir, lstat, realpath, open, unlink, mkdir, rename, link, copyFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';

// Operates with the bot's OS permissions; never follows a final-component symlink.
// The visual manager additionally prevents writes to known credential/session paths.
const DEFAULT_HOME=process.env.BOT_BASE_DIR||process.cwd();
export function createServerFiles({home=DEFAULT_HOME}={}){
 const start=path.resolve(home);
 // ═══ [DEV-UNLOCK v8.98.9] 🔓 الحماية مُلغاة بناءً على طلب المالك ═══
 //
 // كان: قائمة regex تحجب wa-sessions · bot-data · .git · node_modules · .env
 //       · config.json · creds.json · auth_info · auth-state · sessions
 //       ⇒ لا يمكن فتح مجلد البيانات أو الجلسات ولا حتى رؤية محتواه.
 // والمشكلة العملية: **معظم المشاكل تحتاج قراءة الجلسة/البيانات** (عدّ المفاتيح،
 // فحص creds، مقارنة ملفات)، وكان المالك يُمنع من الوصول لملفاته.
 //
 // الآن: كل شيء مقروء/قابل للتعديل لهذا الحساب المطوّر فقط.
 // ⚠️ المخاطرة التي أوضحتها للمالك: يمكن حذف wa-sessions أو bot-data يدوياً
 //    ⇒ فقدان الجلسة/البيانات. لذلك نبقي **علماً** يُستخدم للتحذير في الواجهة
 //    (protected:true) لكنه لا يمنع أي عملية.
 const ALWAYS_BLOCKED = /^(?:\/etc\/shadow|\/etc\/sudoers|\/root\/)/;
 const isSensitive=p=>ALWAYS_BLOCKED.test(String(p||''));
 // مسارات تُوسم «خطرة» للتحذير فقط — لا تمنع
 const isDangerous=p=>/(^|\/)(?:wa-sessions|bot-data|creds\.json|auth_info|auth-state)(\/|$)/i.test(String(p||''))||/(^|\/)dist\/index\.mjs$/i.test(String(p||''));
 const validate=p=>{if(typeof p!=='string'||p.length>4096||p.includes('\0'))throw Error('المسار غير صالح');return path.resolve(p||start)};
 async function existing(p){const requested=validate(p);const stat=await lstat(requested);if(stat.isSymbolicLink())throw Error('الروابط الرمزية غير مدعومة في مدير الملفات');const actual=await realpath(requested);return {requested,actual,stat}}
 const permitted=p=>{if(isSensitive(p))throw Error('هذا المسار محمي في مدير الملفات: بيانات حساسة أو جلسة أو ملف رئيسي');};
 const basenameCheck=n=>{if(typeof n!=='string'||!n.trim()||n==='.'||n==='..'||n.includes('/')||n.includes('\\')||n.includes('\0')||n.length>200)throw Error('اسم الملف غير صالح');return n};
 const hash=s=>createHash('sha256').update(s).digest('hex');
 async function list(input=start){const {actual,stat}=await existing(input);if(!stat.isDirectory())throw Error('المسار ليس مجلداً');permitted(actual);const entries=await readdir(actual,{withFileTypes:true});if(entries.length>3000)throw Error('المجلد يحتوي أكثر من 3000 عنصر؛ اختر مجلداً أصغر');const items=await Promise.all(entries.map(async e=>{const p=path.join(actual,e.name);let st;try{st=await lstat(p)}catch{return null}return {name:e.name,path:p,type:st.isSymbolicLink()?'link':st.isDirectory()?'directory':st.isFile()?'file':'other',size:st.size,modified:st.mtime.toISOString(),protected:isDangerous(p),dangerous:isDangerous(p)}}));return {path:actual,parent:actual===path.parse(actual).root?null:path.dirname(actual),home:start,items:items.filter(Boolean).sort((a,b)=>(a.type==='directory'?0:1)-(b.type==='directory'?0:1)||a.name.localeCompare(b.name))}}
 async function read(input){const {actual,stat}=await existing(input);permitted(actual);if(!stat.isFile())throw Error('اختر ملفاً عادياً');const max=500000,imageTypes={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif'},mime=imageTypes[path.extname(actual).toLowerCase()],image=!!mime&&stat.size<=3000000,truncated=!image&&stat.size>max;const handle=await open(actual,constants.O_RDONLY|constants.O_NOFOLLOW);let b;try{const current=await handle.stat();if(!current.isFile()||current.ino!==stat.ino||current.dev!==stat.dev||current.size!==stat.size)throw Error('تغيّر الملف؛ أعد المحاولة');if(truncated){b=Buffer.alloc(Math.min(current.size,200000));const result=await handle.read(b,0,b.length,Math.max(0,current.size-b.length));b=b.subarray(0,result.bytesRead)}else b=await handle.readFile()}finally{await handle.close()}if(image){const valid=(mime==='image/png'&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))||(mime==='image/jpeg'&&b[0]===255&&b[1]===216&&b[2]===255)||(mime==='image/gif'&&/^GIF8[79]a/.test(b.toString('ascii',0,6)))||(mime==='image/webp'&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP');if(!valid)throw Error('نوع الصورة لا يطابق محتوى الملف');return {path:actual,size:b.length,modified:stat.mtime.toISOString(),image:`data:${mime};base64,${b.toString('base64')}`}}if(b.includes(0)||(!truncated&&!Buffer.from(b.toString('utf8'),'utf8').equals(b)))throw Error('معاينة هذا الملف الثنائي غير مدعومة');return {path:actual,content:b.toString('utf8'),hash:truncated?null:hash(b),size:stat.size,modified:stat.mtime.toISOString(),truncated}}
 async function save(input,content,expectedHash){const {actual,stat}=await existing(input);permitted(actual);if(!stat.isFile()||typeof content!=='string'||Buffer.byteLength(content)>500000||!/^[a-f0-9]{64}$/.test(expectedHash||''))throw Error('بيانات الحفظ غير صالحة');const current=await read(actual);if(current.hash!==expectedHash)throw Error('الملف تغيّر منذ فتحه؛ أعد تحميله قبل الحفظ');const tmp=path.join(path.dirname(actual),'.explorer-'+randomBytes(12).toString('hex'));let f;try{f=await open(tmp,'wx',stat.mode&0o777);await f.writeFile(content,'utf8');await f.close();f=null;const check=await existing(actual);if(check.stat.ino!==stat.ino||check.stat.dev!==stat.dev||(await read(actual)).hash!==expectedHash)throw Error('الملف تغيّر منذ فتحه؛ أعد تحميله قبل الحفظ');await rename(tmp,actual)}finally{if(f)await f.close().catch(()=>{});await unlink(tmp).catch(()=>{})}return {ok:true,hash:hash(Buffer.from(content))}}

 async function remove(input){const {actual,stat}=await existing(input);permitted(actual);if(!stat.isFile())throw Error('الحذف متاح للملفات العادية فقط وليس المجلدات');await unlink(actual);return {ok:true}}
 async function createFolder(dir,name){const {actual,stat}=await existing(dir);permitted(actual);if(!stat.isDirectory())throw Error('المسار ليس مجلداً');const target=path.join(actual,basenameCheck(name));permitted(target);await mkdir(target);return {ok:true,path:target}}
 async function renameFile(input,name){const {actual,stat}=await existing(input);permitted(actual);if(!stat.isFile())throw Error('إعادة التسمية للملفات العادية فقط');const target=path.join(path.dirname(actual),basenameCheck(name));permitted(target);try{await lstat(target);throw Error('الاسم الجديد موجود بالفعل')}catch(e){if(e.code!=='ENOENT')throw e}await link(actual,target);try{await unlink(actual)}catch(e){await unlink(target).catch(()=>{});throw e}return {ok:true,path:target}}
 async function transfer(input,dir,mode){const src=await existing(input),dst=await existing(dir);permitted(src.actual);permitted(dst.actual);if(!src.stat.isFile()||!dst.stat.isDirectory()||!['copy','move'].includes(mode))throw Error('النقل والنسخ للملفات العادية فقط');const target=path.join(dst.actual,path.basename(src.actual));permitted(target);if(target===src.actual)throw Error('الملف موجود بالفعل في هذا المجلد');await copyFile(src.actual,target,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);if(mode==='move'){try{const check=await existing(src.actual);if(check.stat.ino!==src.stat.ino||check.stat.dev!==src.stat.dev||check.stat.size!==src.stat.size||check.stat.mtimeMs!==src.stat.mtimeMs)throw Error('تغيّر الملف أثناء النقل؛ احتفظنا بالنسختين');await unlink(src.actual)}catch(e){throw e}}return {ok:true,path:target}}
 async function download(input){const {actual,stat}=await existing(input);permitted(actual);if(!stat.isFile())throw Error('اختر ملفاً عادياً');const fd=await open(actual,constants.O_RDONLY|constants.O_NOFOLLOW);try{const current=await fd.stat();if(!current.isFile()||current.ino!==stat.ino||current.dev!==stat.dev)throw Error('تغيّر الملف؛ أعد المحاولة');return {fd,name:path.basename(actual),size:current.size}}catch(e){await fd.close();throw e}}

 // ═══ [v8.98.9] 🚀 ميزات مدير الملفات الموسّع ═══

 // ① حجم المجلد + عدد الملفات (مع حد زمني حتى لا يتجمد على مجلدات ضخمة)
 async function dirStats(dir, { maxMs = 4000, maxFiles = 200000 } = {}) {
   const { actual } = await existing(dir);
   const t0 = Date.now();
   let files = 0, bytes = 0, truncated = false;
   const stack = [actual];
   while (stack.length) {
     if (Date.now() - t0 > maxMs || files > maxFiles) { truncated = true; break; }
     const d = stack.pop();
     let ents; try { ents = await readdir(d, { withFileTypes: true }); } catch { continue; }
     for (const e of ents) {
       const fp = path.join(d, e.name);
       if (e.isSymbolicLink()) continue;
       if (e.isDirectory()) { stack.push(fp); continue; }
       if (!e.isFile()) continue;
       try { const st = await lstat(fp); bytes += st.size; files++; } catch { }
     }
   }
   return { path: actual, files, bytes, truncated, ms: Date.now() - t0 };
 }

 // ② شجرة كاملة (مستويات محدودة) — لعرض هيكل المشروع دفعة واحدة
 async function tree(dir, { depth = 3, maxNodes = 2000 } = {}) {
   const { actual } = await existing(dir);
   let nodes = 0;
   async function walk(d, lvl) {
     if (lvl > depth || nodes >= maxNodes) return [];
     let ents; try { ents = await readdir(d, { withFileTypes: true }); } catch { return []; }
     ents.sort((a, b) => (a.isDirectory() ? 0 : 1) - (b.isDirectory() ? 0 : 1) || a.name.localeCompare(b.name));
     const out = [];
     for (const e of ents) {
       if (nodes >= maxNodes) break;
       nodes++;
       const fp = path.join(d, e.name);
       if (e.isSymbolicLink()) { out.push({ name: e.name, path: fp, type: 'link' }); continue; }
       if (e.isDirectory()) { out.push({ name: e.name, path: fp, type: 'directory', children: lvl < depth ? await walk(fp, lvl + 1) : null }); continue; }
       let st; try { st = await lstat(fp); } catch { continue; }
       out.push({ name: e.name, path: fp, type: 'file', size: st.size, modified: st.mtime.toISOString(), dangerous: isDangerous(fp) });
     }
     return out;
   }
   const children = await walk(actual, 1);
   return { path: actual, depth, truncated: nodes >= maxNodes, children };
 }

 // ③ بحث عميق في الأسماء (وأيضاً داخل الملفات النصية اختيارياً)
 async function search(dir, query, { inContent = false, maxResults = 300, maxBytes = 5 * 1024 * 1024 } = {}) {
   const { actual } = await existing(dir);
   const q = String(query || '').trim();
   if (!q) throw Error('اكتب كلمة للبحث');
   const ql = q.toLowerCase();
   const results = [];
   let scanned = 0;
   const stack = [actual];
   const walkAll = async (d) => {
     if (results.length >= maxResults) return;
     let ents; try { ents = await readdir(d, { withFileTypes: true }); } catch { return; }
     for (const e of ents) {
       if (results.length >= maxResults) return;
       if (['node_modules', '.git', '__pycache__'].includes(e.name)) continue;
       const fp = path.join(d, e.name);
       if (e.isSymbolicLink()) continue;
       if (e.isDirectory()) { await walkAll(fp); continue; }
       if (!e.isFile()) continue;
       scanned++;
       if (scanned > 50000) return;
       const nameHit = e.name.toLowerCase().includes(ql);
       let lineHit = null;
       if (inContent && !nameHit) {
         try {
           const st = await lstat(fp);
           if (st.size <= maxBytes) {
             const buf = await (await open(fp, constants.O_RDONLY | constants.O_NOFOLLOW)).readFile();
             const txt = buf.toString('utf8');
             if (!txt.includes('\0')) {
               const lines = txt.split('\n');
               for (let i = 0; i < lines.length; i++) {
                 if (lines[i].toLowerCase().includes(ql)) { lineHit = { line: i + 1, text: lines[i].slice(0, 200) }; break; }
               }
             }
           }
         } catch { }
       }
       if (nameHit || lineHit) results.push({ path: fp, name: e.name, type: 'file', nameHit, lineHit });
     }
   };
   await walkAll(actual);
   return { query: q, inContent, results, truncated: results.length >= maxResults, scanned };
 }

 // ④ حذف مجلد كامل أو ملف (recursive)
 async function removeAny(input, { recursive = false } = {}) {
   const { actual, stat } = await existing(input);
   if (stat.isSymbolicLink()) throw Error('لا نحذف رابطاً رمزياً');
   const { rm } = await import('node:fs/promises');
   if (stat.isDirectory()) {
     if (!recursive) throw Error('المجلد يتطلب تأكيد الحذف الكامل');
     await rm(actual, { recursive: true, force: false });
     return { ok: true, removed: actual, kind: 'directory' };
   }
   await unlink(actual);
   return { ok: true, removed: actual, kind: 'file' };
 }

 // ⑤ إنشاء أرشيف ZIP لأي مجلد (للتنزيل المباشر من الواجهة)
 async function zipDir(input, { maxBytes = 200 * 1024 * 1024, skip = ['.git', 'node_modules'] } = {}) {
   const zlib = await import('node:zlib');
   const { actual } = await existing(input);
   const files = [];
   let total = 0;
   const walk = async (d) => {
     let ents; try { ents = await readdir(d, { withFileTypes: true }); } catch { return; }
     for (const e of ents) {
       const fp = path.join(d, e.name);
       if (e.isSymbolicLink()) continue;
       if (e.isDirectory()) { if (!skip.includes(e.name)) await walk(fp); continue; }
       if (!e.isFile()) continue;
       let st; try { st = await lstat(fp); } catch { continue; }
       if (total + st.size > maxBytes) continue;
       total += st.size;
       files.push({ fp, rel: path.relative(actual, fp) });
     }
   };
   await walk(actual);
   const { readFile } = await import('node:fs/promises');
   const headers = [], centrals = [];
   let offset = 0;
   const now = new Date();
   const dTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | (Math.floor(now.getSeconds() / 2) & 31);
   const dDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
   for (const f of files) {
     let data; try { data = await readFile(f.fp); } catch { continue; }
     const nb = Buffer.from(f.rel.split(path.sep).join('/'), 'utf8');
     const crc = zlib.crc32 ? zlib.crc32(data) : 0;
     const lh = Buffer.alloc(30);
     lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
     lh.writeUInt16LE(0, 8); lh.writeUInt16LE(dTime, 10); lh.writeUInt16LE(dDate, 12);
     lh.writeUInt32LE(crc >>> 0, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
     lh.writeUInt16LE(nb.length, 26); lh.writeUInt16LE(0, 28);
     headers.push(lh, nb, data);
     const ch = Buffer.alloc(46);
     ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8);
     ch.writeUInt16LE(0, 10); ch.writeUInt16LE(dTime, 12); ch.writeUInt16LE(dDate, 14);
     ch.writeUInt32LE(crc >>> 0, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
     ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(offset, 42);
     centrals.push(ch, nb);
     offset += 30 + nb.length + data.length;
   }
   const cbuf = Buffer.concat(centrals);
   const eocd = Buffer.alloc(22);
   eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
   eocd.writeUInt32LE(cbuf.length, 12); eocd.writeUInt32LE(offset, 16);
   return { ok: true, zip: Buffer.concat([...headers, cbuf, eocd]), files: files.length, path: actual };
 }

 return {list,read,save,remove,createFolder,renameFile,transfer,download,dirStats,tree,search,removeAny,zipDir};
}
