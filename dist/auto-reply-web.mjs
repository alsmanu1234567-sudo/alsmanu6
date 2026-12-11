import {validateCarousel} from '../services/auto-reply-carousel.mjs';
import {typingSettings,validateTypingSettings} from '../services/reply-typing.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateInteractiveConfig } from '../services/auto-reply-interactive.mjs';
import { normalizeImageRef } from '../services/reply-media.mjs';
import { listTemplates, applyTemplate as applyReplyTemplate } from '../services/reply-templates.mjs';

const TYPES = new Set(['text','ai','reaction','rotating','morphing','xo','xo_ultra','xo_multi','ludo','button_quick','button_list','button_url','carousel','image','video','audio','document','sticker','code','html']);
const MEDIA = new Set(['image','video','audio','document','sticker']);
const STR = (v,max,name) => { const s=String(v ?? '').trim(); if(s.length>max) throw Error(`${name} طويل جداً`); return s; };
const integer = (v,name) => { const n=Number(v || 0); if(!Number.isInteger(n)||n<0||n>100000) throw Error(`${name} غير صالح`);return n; };
const safeUser = uid => String(uid).replace(/[^a-zA-Z0-9_-]/g,'_');
const mediaRoot = uid => path.resolve('data/auto-reply-media',safeUser(uid));
function localMedia(uid, content) {
  if (!content.startsWith('local:')) throw Error('ارفع ملف الوسائط من جهازك');
  const full=path.resolve(content.slice(6)), root=mediaRoot(uid);
  if (!full.startsWith(root+path.sep)) throw Error('الملف لا يخص حسابك؛ ارفع الملف من جديد');
  return content;
}
const IMAGE_REPLY_TYPES = new Set(['text','ai','button_quick','button_url','button_list']);
// [REPLY-IMAGE] يُتحقق أن صور البطاقات المختارة من المعرض تخص صاحب الحساب
function sanitizeCarouselImages(uid, raw) {
  let cfg; try { cfg = JSON.parse(raw); } catch { return raw; }
  if (!cfg || !Array.isArray(cfg.cards)) return raw;
  cfg.cards = cfg.cards.map(card => {
    if (!card || typeof card !== 'object') return card;
    const next = { ...card };
    const local = next.imageLocal;
    if (local) next.imageLocal = normalizeImageRef(uid, local) || '';
    else if (next.imageLocal === '' || next.imageLocal === null) delete next.imageLocal;
    return next;
  });
  return JSON.stringify(cfg);
}
function normalizeReplyImage(uid, replyType, input, existing) {
  if (!IMAGE_REPLY_TYPES.has(replyType)) return undefined;
  if (!Object.prototype.hasOwnProperty.call(input, 'imageRef')) return undefined;
  const raw = String(input.imageRef || '').trim();
  if (!raw) return '';
  return normalizeImageRef(uid, raw);
}
export function validateWebReply(uid, input, existing = {}) {
  const trigger=STR(input.trigger,300,'المفتاح'); if(!trigger) throw Error('أدخل المفتاح');
  const triggerType=String(input.triggerType || 'exact');
  if(!['exact','contains','starts','ends','regex'].includes(triggerType)) throw Error('نوع التطابق غير صالح');
  if(triggerType==='regex') { try { new RegExp(trigger); } catch { throw Error('التعبير المنتظم غير صالح'); } }
  const replyType=String(input.replyType||'text'); if(!TYPES.has(replyType)) throw Error('نوع الرد غير مدعوم');
  const target=String(input.target||'all'); if(!['all','self','specific','multiple'].includes(target)) throw Error('الهدف غير صالح');
  const targetNumbers=(Array.isArray(input.targetNumbers)?input.targetNumbers:String(input.targetNumbers||'').split(/[\s,،]+/)).map(x=>String(x).replace(/\D/g,'')).filter(Boolean);
  if (targetNumbers.length>100 || targetNumbers.some(n=>n.length<7||n.length>15) || (['specific','multiple'].includes(target)&&!targetNumbers.length) || (target==='specific' && targetNumbers.length!==1)) throw Error('أدخل أرقاماً دولية صالحة للهدف');
  const scope=String(input.scope||'both'); if(!['both','private','groups'].includes(scope)) throw Error('النطاق غير صالح');
  // [FOLDERS] تصنيف الردود داخل مجلدات لتسهيل الوصول
  const folder=STR(input.folder ?? existing.folder ?? '',40,'اسم المجلد');
  let replyContent=STR(input.replyContent,50000,'محتوى الرد');
  let rotatingMessages=[], morphEdits=[];
  if(replyType==='ai' && !replyContent) replyContent='__ai_default__';
  if(replyType==='xo') replyContent='__xo_game__';
  if(replyType==='xo_ultra') replyContent='__xo_ultra__';
  if(replyType==='xo_multi') replyContent='__xo_multi__';
  if(replyType==='ludo') replyContent='__ludo__';
  // [HTML-REPLY v8.93.0] 📄 نوع HTML: المستخدم يكتب الكود بنفسه، فيجب ألا يُقبل فارغاً
  // [SITE-PROJECTS v8.94.0] كود مباشر أو مشروع موقع محفوظ على القرص
  const siteProjectId = replyType==='html' ? String(input.siteProjectId||existing.siteProjectId||'').trim() : '';
  if(replyType==='html'){
    if(siteProjectId){ if(!/^[a-zA-Z0-9_-]{1,64}$/.test(siteProjectId)) throw Error('معرّف مشروع الموقع غير صالح'); }
    else { if(!replyContent.trim()) throw Error('الصق كود HTML أو اربط مشروع موقع'); if(replyContent.length>200000) throw Error('كود HTML أكبر من 200 كيلوبايت'); }
  }
  if(MEDIA.has(replyType) && !(existing.replyType===replyType && existing.replyContent===replyContent)) localMedia(uid,replyContent);
  if(['text','reaction','morphing'].includes(replyType) && !replyContent) throw Error('أدخل محتوى الرد');
  if(replyType==='rotating') {
    rotatingMessages=(Array.isArray(input.rotatingMessages)?input.rotatingMessages:String(input.rotatingMessages||'').split('\n')).map(x=>STR(x,4000,'النص المتناوب')).filter(Boolean);
    if(!rotatingMessages.length || rotatingMessages.length>30) throw Error('أدخل من 1 إلى 30 رسالة متناوبة');
  }
  if(replyType==='morphing') {
    if(!Array.isArray(input.morphEdits)||!input.morphEdits.length||input.morphEdits.length>20) throw Error('أضف من 1 إلى 20 تعديلاً');
    morphEdits=input.morphEdits.map(e=>{const text=STR(e.text,4000,'نص التعديل'), delaySeconds=Number(e.delaySeconds);if(!text||!Number.isFinite(delaySeconds)||delaySeconds<0.1||delaySeconds>300) throw Error('التعديل يحتاج نصاً ومدة بين 0.1 و300 ثانية');return {text,delaySeconds};});
  }
  if(replyType.startsWith('button_')) validateInteractiveConfig(replyType,replyContent);
  if(replyType==='carousel'){ validateCarousel(replyContent); replyContent=sanitizeCarouselImages(uid,replyContent); }
  // ═══ [v8.98.9] 🚫 استثناء مجموعات/أشخاص من الرد ═══
  // الميزة كانت موجودة في المحرّك (services/auto-reply-routing.isBlockedConversation)
  // وفي تيليجرام، لكنها **غائبة تماماً من الويب آب** ⇒ «ضغطت استثناء فلم تجيء القائمة».
  // هنا: نحفظها في نفس الحقل الذي يقرأه المحرّك (blockedChats) بصيغة JID كاملة.
  let blockedChats = Array.isArray(existing.blockedChats) ? [...existing.blockedChats] : [];
  if (Array.isArray(input.blockedChats)) {
    blockedChats = [...new Set(
      input.blockedChats
        .map((x) => String(x || '').trim())
        .filter((x) => x && x.length <= 80 && /^[\w.-]+@(g\.us|s\.whatsapp\.net|lid)$/.test(x))
    )].slice(0, 500);
  }
  const langFilter=String(input.langFilter||''); if(!['','arabic','english'].includes(langFilter)) throw Error('فلتر اللغة غير صالح');
  const scheduleFrom=String(input.scheduleFrom||''),scheduleTo=String(input.scheduleTo||'');
  const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if ((scheduleFrom||scheduleTo) && (!time.test(scheduleFrom)||!time.test(scheduleTo))) throw Error('أدخل وقت البداية والنهاية بصيغة 24 ساعة');
  const imageRef = normalizeReplyImage(uid, replyType, input, existing);
  const base = {...existing};
  if (imageRef === '' || (imageRef === undefined && !IMAGE_REPLY_TYPES.has(replyType))) delete base.imageRef;
  if (replyType !== 'html') delete base.siteProjectId;
  return {...base,trigger,triggerType,caseSensitive:input.caseSensitive===true,replyType,replyContent,target,targetNumbers,scope,folder,
    ...(siteProjectId ? {siteProjectId} : {}),
    ...(imageRef ? {imageRef} : {}),
    blockedChats,
    isActive: input.isActive !== false,
    // [CMD-OPT-IN v8.83.0] 🎯 مفتاح «تشغيل الأوامر» لكل رد — يُحفظ مع الرد
    runAsCommand: input.runAsCommand === true,
    dailyLimit:integer(input.dailyLimit,'الحد اليومي'),perUserLimit:integer(input.perUserLimit,'حد الشخص'),
    scheduleFrom:scheduleFrom||null,scheduleTo:scheduleTo||null,langFilter:langFilter||null,rotatingMessages,morphEdits,
    ...(["xo_ultra","xo_multi","ludo"].includes(replyType) ? {xoFallbackEnabled:input.xoFallbackEnabled !== false, xoFallbackText:STR(input.xoFallbackText||"",2000,"رسالة الرابط")} : {}),
    ...(MEDIA.has(replyType) ? {_audioMime: STR(input._audioMime || existing._audioMime || '',120,'نوع الملف'), _fileName: STR(input._fileName || existing._fileName || '',160,'اسم الملف')} : {})};
}
export function createAutoReplyWebService({getUserReplies,inMemoryDB,persistReplies,getReplyStat,getUserNumbers,updateNumber,getUser,saveUser,getGroupsForExclusion=null}) {
  const list=uid=>getUserReplies(String(uid)).map(r=>({...r, usage:getReplyStat(String(uid),r.id)}));
  function write(uid, replies) { inMemoryDB.autoReplies.set(String(uid), replies); persistReplies(); }
  function find(uid,id) {const r=getUserReplies(String(uid)).find(x=>String(x.id)===String(id)); if(!r) throw Error('الرد غير موجود'); return r;}
  return {
    list,
    typing(uid){if(!getUser)throw Error('الإعداد غير جاهز');return typingSettings(getUser(String(uid)));},
    saveTyping(uid,input){if(!getUser||!saveUser)throw Error('الإعداد غير جاهز');const settings=validateTypingSettings(input);saveUser(String(uid),{autoReplyTyping:settings});return settings;},
    save(uid,input) {uid=String(uid);const items=getUserReplies(uid),old=input.id?find(uid,input.id):null; const r=validateWebReply(uid,input,old||{}); if(old){r.id=old.id;write(uid,items.map(x=>x===old?r:x));} else {r.id=randomUUID();r.createdAt=new Date().toISOString();write(uid,[...items,r]);}return r;},
    delete(uid,id){uid=String(uid);const old=find(uid,id);write(uid,getUserReplies(uid).filter(x=>x!==old));return {ok:true};},
    toggle(uid,id,on){if(typeof on!=='boolean')throw Error('الحالة غير صالحة');uid=String(uid);const old=find(uid,id);write(uid,getUserReplies(uid).map(x=>x===old?{...x,isActive:on}:x));return {ok:true};},
    all(uid,on){if(typeof on!=='boolean')throw Error('الحالة غير صالحة');uid=String(uid);write(uid,getUserReplies(uid).map(x=>({...x,isActive:on})));return {ok:true};},
    duplicate(uid,id){uid=String(uid);const old=find(uid,id);const copy={...structuredClone(old),id:randomUUID(),trigger:old.trigger,createdAt:new Date().toISOString(),isActive:false};write(uid,[...getUserReplies(uid),copy]);return copy;},
    import(uid,data){uid=String(uid);if(!Array.isArray(data)||!data.length||data.length>500)throw Error('أدخل مصفوفة تضم من 1 إلى 500 رد'); const previous=getUserReplies(uid); const items=data.map(x=>({...validateWebReply(uid,x,previous.find(r=>r.replyType===x.replyType && r.replyContent===x.replyContent)||{}),id:randomUUID(),createdAt:new Date().toISOString()}));write(uid,[...getUserReplies(uid),...items]);return {count:items.length};},
    // ─── [v8.98.9] 🚫 استثناءات المحادثات (مجموعات/أشخاص) ─────────────────
    // تُرجع القائمة الحالية + كل المجموعات المتاحة للاختيار.
    exclusions(uid, id) {
      uid = String(uid);
      const r = find(uid, id);
      const blocked = Array.isArray(r.blockedChats) ? [...r.blockedChats] : [];
      let groups = [];
      try {
        if (typeof getGroupsForExclusion === 'function') groups = getGroupsForExclusion(uid) || [];
      } catch { groups = []; }
      return { ok: true, replyId: r.id, trigger: r.trigger, blockedChats: blocked, groups };
    },
    setExclusions(uid, id, chats) {
      uid = String(uid);
      const old = find(uid, id);
      const list = [...new Set(
        (Array.isArray(chats) ? chats : [])
          .map((x) => String(x || '').trim())
          .filter((x) => x && x.length <= 80 && /^[\w.-]+@(g\.us|s\.whatsapp\.net|lid)$/.test(x))
      )].slice(0, 500);
      write(uid, getUserReplies(uid).map((x) => (x === old ? { ...x, blockedChats: list } : x)));
      return { ok: true, blockedChats: list, count: list.length };
    },
    addExclusion(uid, id, chat) {
      uid = String(uid);
      const old = find(uid, id);
      const cur = Array.isArray(old.blockedChats) ? [...old.blockedChats] : [];
      const v = String(chat || '').trim();
      if (!v || !/^[\w.-]+@(g\.us|s\.whatsapp\.net|lid)$/.test(v)) throw Error('معرّف محادثة غير صالح');
      if (cur.includes(v)) return { ok: true, blockedChats: cur, added: false };
      if (cur.length >= 500) throw Error('الحد الأقصى 500 استثناء');
      const next = [...cur, v];
      write(uid, getUserReplies(uid).map((x) => (x === old ? { ...x, blockedChats: next } : x)));
      return { ok: true, blockedChats: next, added: true };
    },
    removeExclusion(uid, id, chat) {
      uid = String(uid);
      const old = find(uid, id);
      const v = String(chat || '').trim();
      const next = (Array.isArray(old.blockedChats) ? old.blockedChats : []).filter((x) => String(x) !== v);
      write(uid, getUserReplies(uid).map((x) => (x === old ? { ...x, blockedChats: next } : x)));
      return { ok: true, blockedChats: next, removed: next.length < (old.blockedChats || []).length };
    },
    numbers(uid){return getUserNumbers(String(uid)).map(n=>({id:n.id,number:n.number,label:n.label,randomDelayEnabled:!!n.randomDelayEnabled}));},
    delay(uid,id,on){if(typeof on!=='boolean')throw Error('الحالة غير صالحة');const n=getUserNumbers(String(uid)).find(n=>String(n.id)===String(id));if(!n)throw Error('الرقم غير موجود');if(!updateNumber(String(uid),n.id,{randomDelayEnabled:on}))throw Error('تعذر حفظ الإعداد');return {ok:true};},
    templates() { return { templates: listTemplates() }; },
    applyTemplate(id) { return applyReplyTemplate(id); },
    // [BULK] عمليات جماعية: تفعيل/تعطيل، حذف، تكرار، نقل مجلد، إضافة زر لكل المحدد
    bulk(uid, input = {}) {
      uid = String(uid);
      const ids = new Set((Array.isArray(input.ids) ? input.ids : []).map(String));
      if (!ids.size) throw Error('اختر رداً واحداً على الأقل');
      if (ids.size > 200) throw Error('الحد 200 رد في المرة الواحدة');
      const action = String(input.action || '').trim();
      const items = getUserReplies(uid);
      const selected = items.filter(r => ids.has(String(r.id)));
      if (!selected.length) throw Error('لم يُعثر على ردود محددة');
      const info = { action, count: 0, skipped: 0 };
      if (action === 'enable' || action === 'disable') {
        const on = action === 'enable';
        write(uid, items.map(r => ids.has(String(r.id)) ? { ...r, isActive: on } : r));
        info.count = selected.length;
        return info;
      }
      if (action === 'delete') {
        write(uid, items.filter(r => !ids.has(String(r.id))));
        info.count = selected.length;
        return info;
      }
      if (action === 'duplicate') {
        if (items.length + selected.length > 1000) throw Error('الحد 1000 رد؛ احذف ردوداً أولاً');
        const copies = selected.map(r => ({ ...structuredClone(r), id: randomUUID(), trigger: `${r.trigger} (نسخة)`.slice(0, 300), isActive: false, createdAt: new Date().toISOString() }));
        write(uid, [...items, ...copies]);
        info.count = copies.length;
        return info;
      }
      if (action === 'folder') {
        const folder = STR(input.folder, 40, 'اسم المجلد');
        write(uid, items.map(r => ids.has(String(r.id)) ? { ...r, folder } : r));
        info.count = selected.length;
        return info;
      }
      if (action === 'addButton') {
        const kindMap = { button_quick: 'quick', button_url: 'url', button_list: 'list' };
        const entry = { label: STR(input.label, 24, 'عنوان الزر'), value: STR(input.value, 1000, 'قيمة الزر'), type: String(input.type || '') || undefined };
        if (!entry.value) entry.value = entry.label;
        const updated = items.map(r => {
          const kind = kindMap[r.replyType];
          if (!ids.has(String(r.id)) || !kind) { if (ids.has(String(r.id))) info.skipped += 1; return r; }
          let cfg;
          try { cfg = JSON.parse(r.replyContent || '{}'); } catch { info.skipped += 1; return r; }
          const entries = Array.isArray(cfg.entries) ? [...cfg.entries] : [];
          if (!entries.length) { info.skipped += 1; return r; }
          if (entries.length >= 10 || entries.some(x => x.label === entry.label)) { info.skipped += 1; return r; }
          entries.push({ ...entry });
          info.count += 1;
          return { ...r, replyContent: JSON.stringify({ ...cfg, entries }) };
        });
        write(uid, updated);
        return info;
      }
      throw Error('عملية جماعية غير معروفة');
    },
    async upload(uid,{name,data,type,mime}) {uid=String(uid);if(!MEDIA.has(type))throw Error('نوع الملف غير مدعوم');const encoded=String(data||'');if(!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)||encoded.length>5_600_000)throw Error('الملف غير صالح أو أكبر من 4 ميغابايت');const buffer=Buffer.from(encoded,'base64');if(!buffer.length||buffer.length>4*1024*1024)throw Error('الملف غير صالح أو أكبر من 4 ميغابايت');const mt=String(mime||''); if (['image','video','audio'].includes(type) && !mt.startsWith(type+'/')) throw Error('نوع الملف لا يطابق نوع الرد');
  // [UPLOAD-SEC v8.83.1] 🔒 SVG يسمح بتشغيل JavaScript وداخل صفحة الويب آب
  // ⇒ خطر XSS حقيقي. الصور المسموحة: jpeg/png/webp/gif فقط.
  if (type === 'image') {
    const ALLOWED = ['image/jpeg','image/jpg','image/png','image/webp','image/gif'];
    if (!ALLOWED.includes(mt.toLowerCase())) throw Error('صيغة الصورة غير مدعومة؛ استخدم JPG أو PNG أو WebP');
  } if(type==='sticker' && !(buffer.length>=12 && buffer.toString('ascii',0,4)==='RIFF' && buffer.toString('ascii',8,12)==='WEBP')) throw Error('الملصق يجب أن يكون ملف WebP صالحاً'); const cleanName=path.basename(String(name||'file')).replace(/[^a-zA-Z0-9._-]/g,'_').slice(-120)||'file';// [UPLOAD-EXT v8.83.1] 🐛 كاميرا المتصفح ترسل «camera-photo» بلا امتداد
  // ⇒ كان الملف يُحفظ بلا امتداد فتُفقد قدرة التعرف على نوعه عند القراءة.
  // الآن: الامتداد من نوع MIME، ثم من بايتات الملف، ثم من الاسم.
  let ext = path.extname(cleanName).slice(0,12).replace(/[^.a-zA-Z0-9]/g,'');
  if (!ext) {
    const MIME_EXT = {'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/gif':'.gif',
      'video/mp4':'.mp4','video/webm':'.webm','audio/mpeg':'.mp3','audio/ogg':'.ogg','audio/mp4':'.m4a','audio/wav':'.wav'};
    ext = MIME_EXT[mt.toLowerCase()] || '';
  }
  if (!ext) {
    // بصمة البايتات — أدق من أي اسم
    const b = buffer;
    if (b.length>8 && b[0]===0x89 && b[1]===0x50 && b[2]===0x4e && b[3]===0x47) ext='.png';
    else if (b.length>3 && b[0]===0xff && b[1]===0xd8 && b[2]===0xff) ext='.jpg';
    else if (b.length>12 && b.toString('ascii',0,4)==='RIFF' && b.toString('ascii',8,12)==='WEBP') ext='.webp';
    else if (b.length>6 && b.toString('ascii',0,3)==='GIF') ext='.gif';
    else if (b.length>12 && b.toString('ascii',4,8)==='ftyp') ext='.mp4';
  }
  const dir=mediaRoot(uid);await mkdir(dir,{recursive:true});const file=path.join(dir,randomUUID()+ext);await writeFile(file,buffer,{flag:'wx'});return {replyContent:'local:'+file,_audioMime:STR(mime,120,'نوع الملف'),_fileName:cleanName};}
  };
}
