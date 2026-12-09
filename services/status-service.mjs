import {safeImageDownload} from './image-tools.mjs';
const MAX=20*1024*1024;
const normalJid=v=>{const s=String(v||'').trim().replace(/:\d+(?=@)/,'').toLowerCase();return /^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(s)?s:''};
export function createStatusService({getUser,saveUser,inMemoryDB,getContacts=()=>[],getBot=()=>null,downloadStatus}={}){
 const uidOf=x=>String(x);
 const sockOf=uid=>{const v=inMemoryDB.sessions.get(uidOf(uid))||inMemoryDB.sessions.get(Number(uid));const s=v?.sock||v;if(!s||!s.user?.id||typeof s.sendMessage!=='function')throw Error('واتساب غير متصل للرقم النشط');return s};
 const account=s=>String(s.user.id).split(':')[0].split('@')[0];
 const selection=uid=>{
  const sock=sockOf(uid);
  const current=[...(sock.__statusContacts||[])];
  if(sock.contacts&&typeof sock.contacts==='object')for(const [id,c] of Object.entries(sock.contacts))if(c?.name)current.push(id);
  const self=normalJid(sock.user?.id),jids=[...new Set(current.map(normalJid).filter(j=>j&&j!==self))];
  if(!jids.length)throw Error('لم يعثر البوت على جهات اتصال متاحة للرقم النشط؛ تأكد من مزامنة جهات واتساب ثم حاول مجدداً');return {sock,jids};
 };
 function overview(uid){uid=uidOf(uid);let connected=false,active='',audience=[];try{const s=sockOf(uid);connected=true;active=account(s);const a=getUser(uid).statusAudience;if(a?.account===active)audience=a.jids||[]}catch{}const contacts=(getContacts(uid)||[]).map(c=>({jid:normalJid(c.jid),name:String(c.name||'').slice(0,100)})).filter(c=>c.jid);return {connected,active,audience,contacts,history:(getUser(uid).statusHistory||[]).slice(-50).reverse()};}
 function saveAudience(uid,input){uid=uidOf(uid);const s=sockOf(uid);if(!Array.isArray(input)||input.length>500)throw Error('اختر من 1 إلى 500 رقم');const jids=[...new Set(input.map(normalJid))];if(!jids.length||jids.includes(''))throw Error('أرقام الجمهور غير صالحة');saveUser(uid,{statusAudience:{account:account(s),jids}});return {count:jids.length}}
 async function publish(uid,{type,text='',caption='',buffer,color}={}){
  uid=uidOf(uid);const {sock,jids}=selection(uid);
  // [STATUS-PRIVACY v8.95.4] 🐞 خطأ منطقي سابق: كنّا نضع **كل جهات الاتصال** في
  // `statusJidList` ونسمّيه «جمهوراً». الحقيقة: هذا الحقل يُضيف مستلمين فوق إعداد
  // الخصوصية ولا يقيّده ⇒ كانت الحالة تذهب للأوسع لا للأضيق.
  // التصحيح: نرسل القائمة فقط في وضع «جهات الاتصال ما عدا…» (استثناءات)،
  // وهي تُترجم إلى action=deny فلا يراها المستثنى.
  let opts={broadcast:true};
  try {
    const st = getUser(uid).statusAudience;
    const own = account(sock);
    if (st?.account === own && Array.isArray(st.jids) && st.jids.length) opts.statusJidList = st.jids;
  } catch {}
  const denyCount = Array.isArray(opts.statusJidList) ? opts.statusJidList.length : 0;
  const usingDenyList = denyCount > 0;
  let content;if(type==='text'){text=String(text).trim();if(!text||text.length>700)throw Error('أدخل نصاً حتى 700 حرف');content={text};if(color){if(!/^#[0-9a-fA-F]{6}$/.test(color))throw Error('اللون غير صالح');opts.backgroundColor=color;opts.font=2;}}
 else if(['image','video'].includes(type)){if(!Buffer.isBuffer(buffer)||buffer.length<12||buffer.length>MAX)throw Error('الملف فارغ أو أكبر من 20 ميغابايت');const image=(buffer[0]===255&&buffer[1]===216&&buffer[2]===255)||buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||(buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP');const video=buffer.toString('ascii',4,8)==='ftyp';if(type==='image'&&!image)throw Error('استخدم صورة JPEG أو PNG أو WebP');if(type==='video'&&!video)throw Error('استخدم فيديو MP4 أصلياً متوافقاً مع واتساب');caption=String(caption||'').trim();if(caption.length>700)throw Error('التعليق أطول من 700 حرف');content={[type]:buffer,caption};if(type==='video')content.mimetype='video/mp4';}
 else throw Error('نوع الحالة غير مدعوم');
 const sent=await sock.sendMessage('status@broadcast',content,opts);if(!sent?.key?.id)throw Error('لم يؤكد واتساب إرسال الحالة؛ تحقق قبل إعادة المحاولة');const history=[...(getUser(uid).statusHistory||[]),{type,text:type==='text'?text:caption,date:new Date().toISOString(),messageId:sent.key.id,account:account(sock),recipients:denyCount,excluded:usingDenyList,scope:usingDenyList?'contact_blacklist':'privacy'}].slice(-50);saveUser(uid,{statusHistory:history});return {ok:true,recipients:denyCount,excluded:usingDenyList,scope:usingDenyList?'حسب خصوصية الحالة (باستثناء قائمة)':'حسب خصوصية الحالة',messageId:sent.key.id};}
 async function publishWeb(uid,input){const kind=String(input?.type||'');let buffer;if(kind!=='text'){const encoded=String(input?.data||'');if(encoded.length>Math.ceil(MAX/3)*4+4||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw Error('الملف غير صالح أو يتجاوز 20 ميغابايت');buffer=Buffer.from(encoded,'base64')}return publish(uid,{type:kind,text:input?.text,caption:input?.caption,buffer,color:input?.color})}
 async function downloadReceived(uid,phone){
  uid=uidOf(uid);const sock=sockOf(uid),bot=getBot(),chat=getUser(uid).telegramChatId;if(!bot||!chat)throw Error('ابدأ البوت من حساب تيليجرام أولاً');const digits=String(phone||'').replace(/\D/g,'');if(digits.length<7||digits.length>15)throw Error('رقم الهاتف غير صالح');
  const all=inMemoryDB.statusBuf?.get(uid)||[];const item=[...all].reverse().find(v=>String(v.jid||'').split('@')[0].split(':')[0]===digits&&Date.now()-v.ts<24*3600*1000);if(!item)throw Error('لم تصل حالة حديثة لهذا الرقم إلى البوت؛ لا يمكن جلب الحالة بأثر رجعي');
  const msg={key:item.msgKey,message:item.msgContent},body=msg.message||{};if((body.imageMessage||body.videoMessage||body.audioMessage)&&downloadStatus){const buf=await downloadStatus(msg,sock);if(!Buffer.isBuffer(buf)||buf.length>20*1024*1024)throw Error('الحالة أكبر من حد التنزيل');const caption=String(item.text||'').slice(0,900);if(body.imageMessage)await bot.sendPhoto(chat,buf,{caption});else if(body.videoMessage)await bot.sendVideo(chat,buf,{caption});else await bot.sendAudio(chat,buf,{caption});}else if(item.text)await bot.sendMessage(chat,item.text);else throw Error('نوع الحالة غير مدعوم أو الوسائط غير متاحة');return {ok:true};
 }
 async function receive(uid,sock,msg){
  uid=uidOf(uid);const user=getUser(uid),settings=user.statusSettings||{},chat=user.telegramChatId,bot=getBot();if(!bot||!chat||(!settings.saveOthers&&!settings.notifyFriends))return;
  const sender=String(msg?.key?.participant||''),body=msg?.message||{};const caption=[body.conversation,body.extendedTextMessage?.text,body.imageMessage?.caption,body.videoMessage?.caption].find(Boolean)||'';
  if(settings.saveOthers&&downloadStatus&&(body.imageMessage||body.videoMessage||body.audioMessage)){
   const bytes=await downloadStatus(msg,sock);if(!Buffer.isBuffer(bytes)||bytes.length>20*1024*1024)throw Error('الحالة أكبر من حد الحفظ');const desc=`حالة ${sender}\n${caption}`.slice(0,900);
   if(body.imageMessage)await bot.sendPhoto(chat,bytes,{caption:desc});else if(body.videoMessage)await bot.sendVideo(chat,bytes,{caption:desc});else await bot.sendAudio(chat,bytes,{caption:desc});
   const fresh=getUser(uid);saveUser(uid,{statusSettings:{...(fresh.statusSettings||{}),savedCount:Number(fresh.statusSettings?.savedCount||0)+1}});
  }else if(settings.notifyFriends)await bot.sendMessage(chat,`🔔 حالة جديدة من ${sender}\n${caption.slice(0,600)}`);
 }

 // ══ [STATUS-PRIVACY v8.95.4] 🌍 الحقيقة: واتساب لا يسمح باختيار «أفراد لكل حالة».
 // ما يحدّد من يرى الحالة هو **إعداد الخصوصية > الحالة** في الحساب نفسه. الحقلان:
 //   • all              = الجميع
 //   • contacts         = جهات الاتصال
 //   • contact_blacklist = جهات الاتصال ما عدا… (قائمة استثناء)
 //   • none             = لا أحد
 // و`statusJidList` في Baileys **يُضيف** مستلمين فوق هذه الخصوصية ولا يقيّدها،
 // لذلك كان إرسال قائمة الحفظ يعني «نشر أوسع» لا «جمهور مختار».
 const STATUS_MODES = Object.freeze({
  all:              {label:'الجميع', note:'أي شخص يملك رقمك في جهازه يرى حالتك'},
  contacts:         {label:'جهات الاتصال', note:'من حفظ رقمك في جهازه فقط'},
  contact_blacklist:{label:'جهات الاتصال ما عدا…', note:'الجميع من جهات الاتصال إلا المستثنين'},
  none:             {label:'لا أحد', note:'لن يراها أحد — تبقى في سجلك'},
 });
 const modeOf = (v) => (STATUS_MODES[String(v||'')] ? String(v) : '');
 async function privacy(uid){
  uid = uidOf(uid);
  const out = {connected:false, mode:'', label:'', note:'', modes:Object.entries(STATUS_MODES).map(([k,v])=>({mode:k,label:v.label,note:v.note})), excluded:[]};
  try {
   const sock = sockOf(uid);
   out.connected = true;
   let settings = null;
   try { settings = typeof sock.fetchPrivacySettings==='function' ? await sock.fetchPrivacySettings(true) : null; } catch { settings = null; }
   const mode = modeOf(settings?.status) || modeOf(settings?.statusPrivacy) || '';
   out.mode = mode;
   if (mode) { out.label = STATUS_MODES[mode].label; out.note = STATUS_MODES[mode].note; }
   const saved = getUser(uid).statusAudience;
   if (saved?.account === account(sock) && Array.isArray(saved.jids)) out.excluded = saved.jids;
  } catch (e) { out.error = e?.message || String(e); }
  return out;
 }
 /**
  * يغيّر خصوصية الحالة. مع `contact_blacklist` يُرسل قائمة الاستثناءات في نفس الـIQ
  * (Baileys لا يوفّر مساعداً للقوائم، فنكتب الـIQ المخصّص).
  */
 async function setPrivacy(uid,{mode,excludeJids}={}){
  uid = uidOf(uid);
  mode = modeOf(mode);
  if (!mode) throw Error('اختر وضع خصوصية صالحاً');
  const sock = sockOf(uid);
  if (mode !== 'contact_blacklist') {
   if (typeof sock.updateStatusPrivacy !== 'function') throw Error('هذه النسخة لا تدعم تغيير خصوصية الحالة');
   await sock.updateStatusPrivacy(mode);
   if (mode !== 'contacts') { try { const u=getUser(uid); if (u.statusAudience) saveUser(uid,{statusAudience:{...u.statusAudience, jids:[]}}); } catch {} }
   return {ok:true, mode, excluded:0, label:STATUS_MODES[mode].label};
  }
  const users = Array.isArray(excludeJids) ? [...new Set(excludeJids.map(normalJid).filter(Boolean))].slice(0,500) : [];
  if (!users.length) {
   if (typeof sock.updateStatusPrivacy === 'function') await sock.updateStatusPrivacy('contact_blacklist');
   saveUser(uid,{statusAudience:{account:account(sock), jids:[]}});
   return {ok:true, mode, excluded:0, label:STATUS_MODES[mode].label, note:'لا استثناءات — سيرى الحالة كل جهات اتصالك'};
  }
  try {
   await sock.query({
    tag:'iq',
    attrs:{xmlns:'privacy', to:'s.whatsapp.net', type:'set'},
    content:[{tag:'privacy', attrs:{}, content:[
      {tag:'category', attrs:{name:'status', value:'contact_blacklist'}, content:users.map(j=>({tag:'user', attrs:{jid:j, action:'deny'}}))}
    ]}],
   });
  } catch (e) {
   throw Error('تعذّر إرسال قائمة الاستثناءات إلى واتساب ('+(e?.message||'سبب غير معروف')+'). غيّرها يدوياً من: واتساب ← الإعدادات ← الخصوصية ← الحالة.');
  }
  saveUser(uid,{statusAudience:{account:account(sock), jids:users}});
  return {ok:true, mode, excluded:users.length, label:STATUS_MODES[mode].label};
 }

 return {overview,saveAudience,publish,publishWeb,receive,downloadReceived,downloadImage:safeImageDownload,privacy,setPrivacy,STATUS_MODES};
}
