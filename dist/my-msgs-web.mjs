import {randomUUID} from 'node:crypto';
import {COMMAND_CONTROL_FEATURES,getMyMsgsSettingsForNumber,saveMyMsgsSettingsForNumber,normalizeMyMsgsCommandCode} from './my-msgs.mjs';
import {sortGroups} from './lib/group-sort.mjs';
import {listPins} from './lib/group-pins.mjs';
import {invalidateReactCopySettings,getRecentReactions,viewOnceCacheStats,persistentStoreStats,lastViewOnceMethod} from './react-copy.mjs';
export function createMyMsgsWebService({getUser,inMemoryDB,metaAiImage}){
 const user=u=>getUser(String(u));
 function settings(uid,phone){const u=user(uid);if(!Array.isArray(u.whatsappNumbers)||!u.whatsappNumbers.some(n=>n.number===phone))throw Error('الرقم غير مرتبط بحسابك');return getMyMsgsSettingsForNumber(u,phone)}
 function save(uid,phone,patch){const result=saveMyMsgsSettingsForNumber(String(uid),phone,patch);if(!result)throw Error('تعذر حفظ إعدادات الرقم');return result}
 function overview(uid,phone){const u=user(uid);const numbers=(u.whatsappNumbers||[]).map(n=>({number:n.number}));if(!phone)return {numbers};const s=settings(uid,phone);return {numbers,phone,features:COMMAND_CONTROL_FEATURES.map(f=>({id:f.id,name:f.name,help:f.help,enabled:s[f.enabledKey]??f.defaultEnabled,command:s[f.commandKey]||f.defaultCommand})),customCodes:Array.isArray(s.customCodes)?s.customCodes:[],linkVideoGroupJid:s.linkVideoGroupJid||'',reactCopy:{enabled:!!s.reactCopyEnabled,emoji:s.reactCopyEmoji??'📌',deleteOriginal:!!s.reactCopyDeleteOriginal,from:s.reactCopyFrom||'',to:s.reactCopyTo||'',viewOnce:s.reactCopyViewOnce===true,allSenders:!!s.reactCopyAllSenders}}}
 function feature(uid,phone,id,input){const s=settings(uid,phone),f=COMMAND_CONTROL_FEATURES.find(x=>x.id===id);if(!f)throw Error('ميزة غير معروفة');if(typeof input.enabled!=='boolean')throw Error('حالة الميزة غير صحيحة');const command=normalizeMyMsgsCommandCode(input.command);const conflict=COMMAND_CONTROL_FEATURES.find(x=>x.id!==id&&String(s[x.commandKey]||x.defaultCommand).toLocaleLowerCase()===command.toLocaleLowerCase());if(conflict)throw Error('الكود مستخدم لميزة '+conflict.name);save(uid,phone,{[f.enabledKey]:input.enabled,[f.commandKey]:command});return {ok:true}}
 function custom(uid,phone,input){const s=settings(uid,phone),codes=Array.isArray(s.customCodes)?s.customCodes:[];let id=input.id;if(id&&!codes.some(c=>c.id===id))throw Error('الكود غير موجود');const trigger=String(input.trigger||'').trim(),content=String(input.replyContent||'').trim();if(!trigger||trigger.length>100||!content||content.length>4000)throw Error('أدخل كوداً ومحتوى صالحين');if(!['exact','contains','starts','ends'].includes(input.matchType)||!['text','rotating','ai','image'].includes(input.replyType)||typeof input.enabled!=='boolean')throw Error('إعدادات الكود غير صالحة');if(!id&&codes.length>=100)throw Error('الحد الأقصى 100 كود');id ||= randomUUID();const item={id,trigger,replyContent:content,matchType:input.matchType,replyType:input.replyType,enabled:input.enabled};save(uid,phone,{customCodes:codes.some(c=>c.id===id)?codes.map(c=>c.id===id?item:c):[...codes,item]});return {ok:true,id}}
 function remove(uid,phone,id){const s=settings(uid,phone),codes=Array.isArray(s.customCodes)?s.customCodes:[];if(!codes.some(c=>c.id===id))throw Error('الكود غير موجود');save(uid,phone,{customCodes:codes.filter(c=>c.id!==id)});return {ok:true}}
 function group(uid,phone,jid){settings(uid,phone);jid=String(jid||'').trim();if(jid&&!/^[A-Za-z0-9._:-]{3,128}@g\.us$/.test(jid))throw Error('معرف المجموعة غير صالح');save(uid,phone,{linkVideoGroupJid:jid||null});return {ok:true}}
 function ownedPhone(uid,value){
  const raw=String(value||'').trim(), wanted=digits(raw), u=user(uid);
  const found=(u.whatsappNumbers||[]).find(n=>String(n.number||'').trim()===raw||digits(n.number)===wanted);
  if(!found)throw Error('الرقم غير مرتبط بحسابك');
  return String(found.number||raw).trim();
 }
 async function pairing(uid,phone){const number=digits(phone);if(number.length<7||number.length>15)throw Error('أدخل رقم الهاتف مع رمز الدولة');const sock=sessionSock(uid,number)||socketFromSession(inMemoryDB?.sessions?.get(String(uid)));if(!sock?.requestPairingCode)throw Error('لا توجد جلسة واتساب نشطة لهذا الحساب');return {code:await sock.requestPairingCode(number)}}
 function imageTarget(value,phone){
  const raw=String(value||'').trim();
  if(!raw)return String(phone||'').replace(/\D/g,'')+'@s.whatsapp.net';
  if(/^\d{7,15}$/.test(raw.replace(/\D/g,''))&&!raw.includes('@'))return raw.replace(/\D/g,'')+'@s.whatsapp.net';
  const normalized=raw.replace(/@c\.us$/i,'@s.whatsapp.net');
  if(!/^[A-Za-z0-9._:-]{3,128}@(s\.whatsapp\.net|g\.us)$/.test(normalized))throw Error('وجهة الإرسال غير صالحة؛ استخدم رقمًا دوليًا أو معرف مجموعة ينتهي بـ @g.us');
  return normalized;
 }
 async function aiImage(uid,phone,input={}){
  const owned=ownedPhone(uid,phone),number=digits(owned);
  settings(uid,owned);
  const prompt=String(input.prompt||'').trim();
  if(!prompt||prompt.length>2000)throw Error('اكتب وصف الصورة بحد أقصى 2000 حرف');
  if(typeof metaAiImage!=='function')throw Error('ميزة إنشاء الصور عبر Meta غير جاهزة في الخادم');
  const to=imageTarget(input.to,number);
  const result=await metaAiImage({uid:String(uid),phone:number,to,prompt});
  const buffer=Buffer.isBuffer(result?.buffer)?result.buffer:(result?.buffer?.length?Buffer.from(result.buffer):null);
  if(!buffer?.length)throw Error('لم تصل bytes صورة فعلية من Meta AI؛ لم يتم إعلان النجاح أو الإرسال');
  return {ok:true,bytes:buffer.length,to,via:'Meta AI'};
 }
 function reactCopy(uid,phone,input){const s=settings(uid,phone);const okJid=v=>!v||/^[A-Za-z0-9._:-]{3,128}@g\.us$/.test(v);const from=String(input.from||'').trim()||null,to=String(input.to||'').trim()||null;if(!okJid(from)||!okJid(to))throw Error('معرف المجموعة غير صالح');if(from&&to&&from===to)throw Error('لا يمكن أن تكون مجموعة المصدر هي نفسها الهدف');const rawEmoji=String(input.emoji||'').trim().slice(0,24);const emoji=rawEmoji;/* [RC-UI v8.22.0] ما تكتبه يُحفظ كما هو؛ الفراغ = 📌 وقت التشغيل فقط */if(input.enabled&&!to)throw Error('حدد مجموعة الهدف أولاً');save(uid,phone,{reactCopyEnabled:!!input.enabled,reactCopyEmoji:emoji,reactCopyFrom:from,reactCopyTo:to,reactCopyViewOnce:input.viewOnce===true,reactCopyAllSenders:!!input.allSenders,reactCopyDeleteOriginal:input.deleteOriginal===true});try{invalidateReactCopySettings(uid)}catch{}return {ok:true,emoji}}
 function reactCopyDiag(uid,phone){const s=settings(uid,phone);return {from:s.reactCopyFrom||'',to:s.reactCopyTo||'',emoji:s.reactCopyEmoji??'📌',allSenders:!!s.reactCopyAllSenders,viewOnce:s.reactCopyViewOnce===true,deleteOriginal:!!s.reactCopyDeleteOriginal,recent:getRecentReactions(5),viewOnceCache:viewOnceCacheStats(),store:persistentStoreStats(uid),lastMethod:lastViewOnceMethod()}}
 function digits(value){return String(value||'').replace(/\D/g,'')}
 function socketFromSession(value){const candidate=value?.sock||value;return candidate&&typeof candidate.sendMessage==='function'?candidate:null}
 function sessionSock(uid,phone){
  const sessions=inMemoryDB?.sessions, wanted=digits(phone), keys=[];
  if(!sessions?.get)return null;
  if(wanted)keys.push(`${uid}_+${wanted}`,`${uid}_${wanted}`,`sess_${uid}_+${wanted}`,`sess_${uid}_${wanted}`);
  keys.push(String(uid),`sess_${uid}`);
  for(const key of keys){const found=socketFromSession(sessions.get(key));const actual=digits(found?.user?.id||found?.user?.jid);const keyPhone=digits(String(key).split('_').at(-1));if(found&&(!wanted||actual===wanted||(!actual&&keyPhone===wanted)))return found}
  if(wanted&&sessions.entries){for(const [key,value] of sessions.entries()){
    if(!String(key).startsWith(`${uid}_`)&&!String(key).startsWith(`sess_${uid}_`))continue;
    const found=socketFromSession(value),actual=digits(found?.user?.id||found?.user?.jid),keyPhone=digits(String(key).split('_').at(-1));if(found&&(actual===wanted||(!actual&&keyPhone===wanted)))return found;
  }}
  const active=socketFromSession(sessions.get(String(uid))),activePhone=digits(active?.user?.id||active?.user?.jid);
  // الجلسة القديمة لا تحمل دائماً user.id في الاختبارات/مرحلة الإقلاع؛
  // نستخدمها كاحتياط أخير فقط عندما لا تكشف هوية رقم آخر.
  if(wanted&&active&&(!activePhone||activePhone===wanted))return active;
  return wanted?null:active||null
 }
 function groupName(value,fallback){
  let out=String(value||'').replace(/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\uFEFF]/g,' ').replace(/\s+/g,' ').trim();
  if(!out||/@g\.us$/i.test(out))out='';
  return out.slice(0,200)||fallback||'مجموعة بلا اسم';
 }
 async function groups(uid,phone){
  const u=user(uid), requested=digits(phone);
  if(phone&&(!Array.isArray(u.whatsappNumbers)||!u.whatsappNumbers.some(n=>digits(n.number)===requested)))throw Error('الرقم غير مرتبط بحسابك');
  const sock=sessionSock(uid,requested), cache=inMemoryDB?.groupsCache, cacheKey=requested?`${uid}_${requested}`:String(uid);
  let list=Array.isArray(cache?.get?.(cacheKey))?cache.get(cacheKey):[];
  if(!list.length&&requested&&Array.isArray(cache?.get?.(String(uid))))list=cache.get(String(uid));
  let fetched=false;
  if(sock?.groupFetchAllParticipating){
    try{const c=await sock.groupFetchAllParticipating();const arr=c?Object.values(c):[];if(arr.length){list=arr;fetched=true;try{cache?.set?.(cacheKey,arr)}catch{}}}catch{}
  }
  const pins=new Set(listPins(uid).map(String));
  const sorted=sortGroups(Array.isArray(list)?list:[],pins);
  return {groups:sorted.map(g=>{const id=String(g.id||g.jid||'');const subject=groupName(g.subject||g.name||g.title,id);return {id,subject,size:Number(g.size||g.memberCount||(Array.isArray(g.participants)?g.participants.length:0)||0),pinned:pins.has(id)}}).filter(g=>g.id),total:sorted.length,online:Boolean(sock),fetched};
 }

 return {overview,feature,custom,remove,group,pairing,aiImage,reactCopy,reactCopyDiag,groups};
}
