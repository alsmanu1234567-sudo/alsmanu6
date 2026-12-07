import {builtInPoofKey} from './poof-default-key.mjs';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {lookup} from 'node:dns/promises';
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {isIP,BlockList} from 'node:net';
const UA='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
// [v8.92.0] Bing يعطي HTML كاملاً (645KB ⇒ 245 نتيجة) لترويسة ويندوز،
// ويعطي نسخة مقصوصة (47KB ⇒ 19 نتيجة) لترويسة لينكس. لا تُوحِّدهما.
const BING_UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const blocks=new BlockList();for(const [ip,bits,type] of [['0.0.0.0',8,'ipv4'],['10.0.0.0',8,'ipv4'],['100.64.0.0',10,'ipv4'],['127.0.0.0',8,'ipv4'],['169.254.0.0',16,'ipv4'],['172.16.0.0',12,'ipv4'],['192.0.0.0',24,'ipv4'],['192.168.0.0',16,'ipv4'],['198.18.0.0',15,'ipv4'],['224.0.0.0',4,'ipv4'],['240.0.0.0',4,'ipv4'],['::',128,'ipv6'],['::1',128,'ipv6'],['fc00::',7,'ipv6'],['fe80::',10,'ipv6'],['ff00::',8,'ipv6']])blocks.addSubnet(ip,bits,type);
const mapped=new BlockList();mapped.addSubnet('::ffff:0:0',96,'ipv6');
export function publicAddress(ip){const v=isIP(ip);return !!v && !(v===6 && mapped.check(ip,'ipv6')) && !blocks.check(ip,v===4?'ipv4':'ipv6')}
const imageMagic=b=>b.length>100&&(b.subarray(0,3).equals(Buffer.from([255,216,255]))||b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||b.subarray(0,4).toString()==='GIF8'||(b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP'));
export function pinnedLookup(chosen){return (_host,opts,cb)=>opts?.all?cb(null,[chosen]):cb(null,chosen.address,chosen.family)}
export async function safeImageDownload(input,{limit=10*1024*1024,timeout=8000,redirects=3}={}){
 const url=new URL(input);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||!url.hostname||url.port&&!['80','443'].includes(url.port))throw Error('رابط الصورة غير آمن');
 let addresses=await lookup(url.hostname,{all:true});if(!addresses.length||addresses.some(x=>!publicAddress(x.address)))throw Error('عنوان الصورة غير متاح');const chosen=addresses[0];
 return new Promise((resolve,reject)=>{let settled=false;const done=(err,val)=>{if(settled)return;settled=true;err?reject(err):resolve(val)};const req=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{headers:{'User-Agent':UA,Accept:'image/*'},lookup:pinnedLookup(chosen)},res=>{if(res.statusCode>=300&&res.statusCode<400&&res.headers.location){res.resume();if(redirects<=0)return done(Error('تحويلات كثيرة'));let next;try{next=new URL(res.headers.location,url).href}catch{return done(Error('تحويل غير صالح'))}safeImageDownload(next,{limit,timeout,redirects:redirects-1}).then(x=>done(null,x),done);return}if(res.statusCode!==200){res.resume();return done(Error('تعذر تنزيل الصورة'))}if(Number(res.headers['content-length'])>limit){res.resume();return done(Error('الصورة كبيرة جداً'))}let size=0;const chunks=[];res.on('data',c=>{size+=c.length;if(size>limit){res.destroy();done(Error('الصورة كبيرة جداً'))}else chunks.push(c)});res.on('end',()=>{const buf=Buffer.concat(chunks);if(!imageMagic(buf))return done(Error('الملف ليس صورة صالحة'));done(null,buf)});res.on('error',done)});req.setTimeout(timeout,()=>req.destroy(Error('انتهت مهلة تنزيل الصورة')));req.on('error',done);req.end()});
}
const cleanUrl=x=>{try{let u=new URL(String(x));if(!['https:','http:'].includes(u.protocol)||u.username||u.password)return null;return u.href}catch{return null}};
// [v8.92.0] مُحلِّل Bing الموسَّع: يستخرج murl من كل الأشكال.
// القديم كان يعتمد على murl:"..." فقط فيفقد أغلب النتائج (كان يعطي 11 من 230).
export function parseBing(html){
  const text=String(html);
  const out=[];
  const push=(u)=>{
    const v=cleanUrl(String(u||'').replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/\\u002F/gi,'/').replace(/\\\//g,'/'));
    if(v&&!out.includes(v))out.push(v);
  };
  // 1) murl في JSON عادي
  for(const m of text.matchAll(/"murl"\s*:\s*"((?:\\.|[^"\\])+)"/g)){try{push(JSON.parse('"'+m[1]+'"'))}catch{}}
  // 2) murl داخل HTML مُرمَّز (&quot;)
  for(const m of text.matchAll(/murl&quot;:&quot;([^&]{8,600})&quot;/g))push(m[1]);
  // 3) عناصر m="{...}" (صفحة البحث البصري)
  for(const m of text.matchAll(/m="(\{[^"]{60,8000}\})"/g)){try{const o=JSON.parse(m[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&'));push(o.murl||o.mediaurl||o.turl)}catch{}}
  // 4) روابط /imgres?imgurl=
  for(const m of text.matchAll(/[?&]imgurl=([^&"']{10,600})/g)){try{push(decodeURIComponent(m[1]))}catch{}}
  // 5) أى رابط صورة مباشر في الصفحة
  for(const m of text.matchAll(/https?:\/\/[^\s"'<>\\]{20,300}?\.(?:jpe?g|png|webp)/gi))push(m[0]);
  return out;
}
export async function searchImageCandidates(query,{fetchImpl=fetch,target=80}={}){query=String(query||'').trim().slice(0,300);if(!query)throw Error('أدخل موضوع البحث');const results=[];const add=arr=>{for(const x of arr){const u=cleanUrl(x);if(u&&!results.includes(u))results.push(u)}};
 try{const page=await fetchImpl('https://duckduckgo.com/?q='+encodeURIComponent(query)+'&iax=images&ia=images',{headers:{'User-Agent':UA},signal:AbortSignal.timeout(12000)});if(!page.ok)throw Error('search');const html=await page.text();const m=html.match(/vqd=["']([^"']+)/)||html.match(/vqd=([\d-]+)/);if(!m)throw Error('token');for(let start=0;start<400&&results.length<target;start+=50){const r=await fetchImpl(`https://duckduckgo.com/i.js?q=${encodeURIComponent(query)}&o=json&vqd=${encodeURIComponent(m[1])}&f=,,,&p=1&l=us-en&s=${start}`,{headers:{'User-Agent':UA,Referer:'https://duckduckgo.com/'},signal:AbortSignal.timeout(12000)});if(!r.ok)break;const data=await r.json();add((data.results||[]).map(x=>x.image));if(!(data.results||[]).length)break}}catch{}
 if(results.length<target){for(let start=0;start<350&&results.length<target;start+=35){try{const r=await fetchImpl(`https://www.bing.com/images/async?q=${encodeURIComponent(query)}&first=${start}&count=35&mmasync=1`,{headers:{'User-Agent':BING_UA,Referer:'https://www.bing.com/images/search?q='+encodeURIComponent(query),'Accept-Language':'en-US,en;q=0.9'},signal:AbortSignal.timeout(12000)});if(!r.ok)break;const found=parseBing(await r.text());if(!found.length)break;add(found)}catch{break}}}return results.slice(0,target)}
export async function sendImageCandidates({sock,jid,urls,count,download=safeImageDownload,delay=300,seen=new Set()}){let sent=0,attempted=0;const unique=[];const sentUrls=[];for(const url of urls){if(!seen.has(url)){seen.add(url);unique.push(url)}}for(let i=0;i<unique.length&&sent<count;i+=4){const group=unique.slice(i,i+4);const downloaded=await Promise.all(group.map(url=>download(url).catch(()=>null)));attempted+=group.length;for(let gi=0;gi<downloaded.length;gi++){const buf=downloaded[gi];if(!buf||sent>=count)continue;try{await sock.sendMessage(jid,{image:buf});sent++;sentUrls.push(group[gi]);if(delay)await new Promise(r=>setTimeout(r,delay))}catch{}}}return {sent,requested:count,attempted,urls:sentUrls}}
// Broaden by only one term; never label the results visual matches.
export function broaderImageQuery(query){const words=String(query||'').trim().split(/\s+/).filter(Boolean);if(words.length<2)return null;return (/\p{Script=Arabic}/u.test(words.join(' '))?words.slice(0,-1):words.slice(1)).join(' ')}
export async function searchAndSendTextImages({query,count,sock,jid,search=searchImageCandidates,send=sendImageCandidates,onBroaden=async()=>{}}){const seen=new Set();let sent=0,broader=null;const target=Math.min(80,Math.max(30,count*4));const exact=await search(query,{target});let result=await send({sock,jid,urls:exact,count,seen});sent+=result.sent;if(sent<count){const next=broaderImageQuery(query);if(next&&next!==query){broader=next;await onBroaden(next);const alternatives=await search(next,{target});result=await send({sock,jid,urls:alternatives,count:count-sent,seen});sent+=result.sent}}return {sent,requested:count,broaderQuery:broader}}

function imageMime(buffer){if(buffer[0]===255)return ['image/jpeg','image.jpg'];if(buffer.subarray(0,4).toString()==='RIFF')return ['image/webp','image.webp'];if(buffer.subarray(0,4).toString()==='GIF8')return ['image/gif','image.gif'];return ['image/png','image.png']}
const poofKeyFile=fileURLToPath(new URL('../data/poof-api-key.txt',import.meta.url));
async function readPoofKey(){const env=String(process.env.POOF_API_KEY||'').trim();if(env)return env;try{const stored=(await readFile(poofKeyFile,'utf8')).trim();if(stored)return stored}catch{}return builtInPoofKey()}
export async function removeBackground(buffer,{fetchImpl=fetch,apiKey}={}){
 if(!Buffer.isBuffer(buffer)||!imageMagic(buffer)||buffer.length>10*1024*1024)throw Error('الصورة غير صالحة أو أكبر من 10 ميجابايت');
 const [mime,name]=imageMime(buffer);if(mime==='image/gif')throw Error('صيغة GIF غير مدعومة هنا؛ أرسل صورة PNG أو JPEG أو WebP');
 const key=String(apiKey??await readPoofKey()).trim();if(!key)throw Error('مفتاح Poof غير مضبوط؛ اضبط POOF_API_KEY أو ملف data/poof-api-key.txt');
 const form=new FormData();form.append('file',new Blob([buffer],{type:mime}),name);form.append('format','png');form.append('channels','rgba');
 let response;try{response=await fetchImpl('https://api.poof.bg/v1/remove',{method:'POST',headers:{'x-api-key':key,Accept:'image/png'},body:form,signal:AbortSignal.timeout(120000),redirect:'error'})}catch{throw Error('تعذر الاتصال بخدمة Poof أو انتهت المهلة')}
 if(response.status!==200){if(response.status===401||response.status===403)throw Error('مفتاح Poof غير صالح أو لا يملك صلاحية');if(response.status===402)throw Error('رصيد Poof غير كافٍ');if(response.status===429)throw Error('تم تجاوز حد طلبات Poof؛ حاول لاحقاً (HTTP 429)');throw Error(`خدمة Poof لم تُكمل الطلب (HTTP ${response.status})`)}
 const limit=15*1024*1024;if(Number(response.headers.get('content-length'))>limit)throw Error('نتيجة الخدمة كبيرة جداً');
 if(!response.body)throw Error('الخدمة لم ترجع صورة');let chunks=[],size=0;for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw Error('نتيجة الخدمة كبيرة جداً');chunks.push(chunk)}
 const data=Buffer.concat(chunks);if(!data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('الخدمة لم ترجع صورة PNG صالحة');return data;
}

// Lens upload is unofficial and may require JS/captcha or change without notice.
// Never pretend unrelated text-search results are visual matches.
export function parseLensImages(html){const found=[];const text=String(html||'');const ldi=text.match(/google\.ldi\s*=\s*(\{[^}]+\})/);if(ldi){for(const m of ldi[1].matchAll(/["']dimg_\d+["']\s*:\s*["'](https?:[^"']+)["']/g)){const url=m[1].replace(/\\u003d/gi,'=').replace(/\\u0026/gi,'&').replace(/\\x3d/gi,'=');const v=cleanUrl(url);if(v&&!found.includes(v))found.push(v)}}for(const img of text.matchAll(/<img\b[^>]*(?:data-src|src)=["'](https?:[^"']+)["'][^>]*>/gi)){if(!/(?:dimg_|q07dbf|uhHOwf|visual)/i.test(img[0]))continue;const v=cleanUrl(img[1].replace(/&amp;/g,'&'));if(v&&!found.includes(v))found.push(v)}return found}
// ═══════════════════════════════════════════════════════════════════
// [v8.92.0] 🔍 بحث الصور المشابهة — مصدران حقيقيان مع بديل تلقائي
//
// لماذا أُعيد بناؤه؟ Google Lens صار يعيد صفحة بلا نتائج لطلبات الخوادم
// (تحقق/حماية)، فكان «/img على صورة» يفشل دائماً. جُرّب فعلياً على صورة
// قطة حقيقية:
//   Lens (رفع)      ❌  0 نتيجة
//   Lens (بالرابط)  ❌  0 نتيجة
//   Yandex          ⚠️  7 نتائج (أغلبها أيقونات)
//   Bing visual     ✅  300 نتيجة في 717ms
// فصار Bing أولاً، ثم Lens، ثم Yandex.
// ═══════════════════════════════════════════════════════════════════

const SIMILAR_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** يستخرج نتائج Bing من صفحة البحث البصري (m="{}" لكل نتيجة). */
export function parseBingVisual(html) {
  const out = [];
  const text = String(html || "");
  for (const m of text.matchAll(/m="(\{[^"]{60,6000}\})"/g)) {
    try {
      const o = JSON.parse(m[1].replace(/&quot;/g, '"'));
      const u = o.murl || o.mediaurl || o.turl || "";
      if (!/^https?:/i.test(u)) continue;
      const v = cleanUrl(u);
      if (v && !out.includes(v)) out.push(v);
    } catch { /* عنصر غير صالح */ }
  }
  return out;
}

/** Yandex: يستخرج fromUrl من بياناته. */
export function parseYandexImages(html) {
  const out = [];
  const text = String(html || "");
  for (const m of text.matchAll(/"origUrl":"(https:[^"]+)"/g)) {
    const v = cleanUrl(m[1].replace(/\\u002F/gi, "/").replace(/\\//g, "/").replace(/&amp;/g, "&"));
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Bing بالرابط — يعمل بلا رفع ملف. */
async function _bingByUrl(imageUrl, { fetchImpl = fetch } = {}) {
  // [v8.92.0] الصيغة البسيطة تعمل بثبات (جُرّبت على 3 صور ⇒ 34-35 نتيجة).
  // إضافة view=detailv2&iss=sbi كانت تُرجع صفحة بلا نتائج.
  const target = `https://www.bing.com/images/search?q=imgurl:${encodeURIComponent(imageUrl)}&FORM=IRFLTR`;
  const r = await fetchImpl(target, {
    headers: { "User-Agent": SIMILAR_UA, "Accept-Language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout(20000),
    redirect: "follow",
  });
  if (!r.ok) throw new Error("bing " + r.status);
  return parseBingVisual(await r.text());
}

/** Bing برفع الملف (يعمل حين لا يوجد رابط عام). */
async function _bingByUpload(buffer, { fetchImpl = fetch } = {}) {
  const [mime, name] = imageMime(buffer);
  const form = new FormData();
  form.append("imgurl", "");
  form.append("cbir", "sbi");
  form.append("imageBin", new Blob([buffer], { type: mime }), name);
  const r = await fetchImpl("https://www.bing.com/images/searchbyimage/upload", {
    method: "POST",
    headers: { "User-Agent": SIMILAR_UA },
    body: form,
    signal: AbortSignal.timeout(25000),
    redirect: "follow",
  });
  if (!r.ok) throw new Error("bing-upload " + r.status);
  return parseBingVisual(await r.text());
}

/** Lens — يبقى بديلاً ثانياً (يعمل أحياناً حين لا يكون هناك تحقق). */
async function _lensUpload(buffer, { fetchImpl = fetch } = {}) {
  const [mime, name] = imageMime(buffer);
  const form = new FormData();
  form.append("encoded_image", new Blob([buffer], { type: mime }), name);
  const r = await fetchImpl("https://lens.google.com/v3/upload?hl=en-US", {
    method: "POST",
    headers: { "User-Agent": SIMILAR_UA },
    body: form,
    signal: AbortSignal.timeout(25000),
    redirect: "manual",
  });
  const loc = r.headers?.get?.("location");
  if (!loc) return [];
  const page = await fetchImpl(loc, {
    headers: { "User-Agent": SIMILAR_UA },
    signal: AbortSignal.timeout(25000),
  });
  if (!page.ok) return [];
  return parseLensImages(await page.text());
}

/** Yandex بالرابط. */
async function _yandexByUrl(imageUrl, { fetchImpl = fetch } = {}) {
  const target = `https://yandex.com/images/search?rpt=imageview&url=${encodeURIComponent(imageUrl)}`;
  const r = await fetchImpl(target, {
    headers: { "User-Agent": SIMILAR_UA },
    signal: AbortSignal.timeout(20000),
    redirect: "follow",
  });
  if (!r.ok) throw new Error("yandex " + r.status);
  return parseYandexImages(await r.text());
}

/**
 * بحث الصور المشابهة. يجرّب المصادر بالترتيب ويُرجع أول نتيجة كافية.
 * @param {Buffer} buffer بايتات الصورة
 * @param {{imageUrl?:string, fetchImpl?:Function, minResults?:number, onSource?:Function}} opts
 * @returns {Promise<string[]>}
 */
export async function searchSimilarImages(buffer, { imageUrl = "", fetchImpl = fetch, minResults = 3, onSource = null } = {}) {
  if (!Buffer.isBuffer(buffer) || !imageMagic(buffer) || buffer.length > 10 * 1024 * 1024) {
    throw Error("الصورة غير صالحة أو أكبر من 10 ميجابايت");
  }
  const attempts = [];
  const note = (name, n, err) => {
    attempts.push({ name, count: n, error: err ? String(err.message || err).slice(0, 120) : null });
    if (typeof onSource === "function") { try { onSource({ name, count: n }); } catch {} }
  };

  // 1) Bing بالرابط — الأسرع والأغزر
  if (imageUrl) {
    try {
      const urls = await _bingByUrl(imageUrl, { fetchImpl });
      note("bing-url", urls.length);
      if (urls.length >= minResults) return urls;
    } catch (e) { note("bing-url", 0, e); }
  }
  // 2) Lens
  try {
    const urls = await _lensUpload(buffer, { fetchImpl });
    note("lens", urls.length);
    if (urls.length >= minResults) return urls;
  } catch (e) { note("lens", 0, e); }
  // 3) Bing برفع الملف
  try {
    const urls = await _bingByUpload(buffer, { fetchImpl });
    note("bing-upload", urls.length);
    if (urls.length >= minResults) return urls;
  } catch (e) { note("bing-upload", 0, e); }
  // 4) Yandex بالرابط
  if (imageUrl) {
    try {
      const urls = await _yandexByUrl(imageUrl, { fetchImpl });
      note("yandex", urls.length);
      if (urls.length) return urls;
    } catch (e) { note("yandex", 0, e); }
  }
  const err = Error("لم تُرجع خدمات البحث بالصورة أي نتيجة لهذه الصورة");
  err.attempts = attempts;
  throw err;
}
// [v8.91.0] 🔍 قراءة صورة من أي شكل — للردّ على **أي** صورة:
//   • صورة عادية · مع تعليق · داخل رسالة مؤقتة
//   • عرض لمرة واحدة (viewOnceMessage و V2 و V2Extension)
//   • صورة داخل ملف (documentWithCaption)
//   • **صورة البوت نفسه**: صور /img تُرسل رسالة تفاعلية والصورة في
//     interactiveMessage.header.imageMessage — لم تكن تُقرأ إطلاقاً.
const _IMG_WRAPPERS = [
  "ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2",
  "viewOnceMessageV2Extension", "documentWithCaptionMessage",
  "editedMessage", "deviceSentMessage",
];

function _unwrapAll(node) {
  let cur = node || {};
  for (let i = 0; i < 8; i++) {
    const key = _IMG_WRAPPERS.find((k) => cur?.[k]?.message);
    if (!key) break;
    cur = cur[key].message;
  }
  return cur;
}

/** يجد عقدة الصورة في أي مكان داخل الرسالة. */
export function findImageNode(node) {
  const cur = _unwrapAll(node);
  if (!cur || typeof cur !== "object") return null;
  if (cur.imageMessage) return cur.imageMessage;
  // صور البوت: رسالة تفاعلية برأس صورة
  const header = cur.interactiveMessage?.header?.imageMessage;
  if (header) return header;
  // بعض العملاء يضعونها داخل قالب أو أزرار
  const tpl = cur.templateMessage?.hydratedTemplate?.imageMessage;
  if (tpl) return tpl;
  const alt = cur.interactiveMessage?.header?.jpegThumbnail;
  if (alt) return { jpegThumbnail: alt, _thumbnailOnly: true };
  return null;
}

/**
 * يستخرج صورة من رسالة — سواء كانت هي نفسها صورة، أو صورة مُقتبَسة في رد.
 * @returns {{key:object, message:{imageMessage:object}, source:'quoted'|'self'}|null}
 */
export function extractQuotedImage(message) {
  try {
    const content = _unwrapAll(message?.message || {});
    const ctx = content?.extendedTextMessage?.contextInfo
      || content?.imageMessage?.contextInfo
      || content?.interactiveMessage?.body?.contextInfo;
    const quoted = ctx?.quotedMessage ? _unwrapAll(ctx.quotedMessage) : null;
    const quotedImage = quoted ? findImageNode(quoted) : null;
    if (quotedImage) {
      return {
        key: {
          remoteJid: message?.key?.remoteJid,
          id: ctx.stanzaId || "",
          participant: ctx.participant || quoted?.participant,
          fromMe: Boolean(ctx.participant ? false : quoted?.fromMe),
        },
        message: { imageMessage: quotedImage },
        source: "quoted",
      };
    }
    const own = findImageNode(message?.message || {});
    if (own) {
      return { key: message.key, message: { imageMessage: own }, source: "self" };
    }
    return null;
  } catch {
    return null;
  }
}

// [v8.91.0] تنزيل صورة من أي شكل: صورة عادية · بطاقة تفاعلية · مصغّرة فقط.
// تحلّ ثلاث مشاكل كانت تُفشل «/img على صورة»:
//   1) صور البوت التفاعلية (interactiveMessage.header.imageMessage)
//   2) رسائل تحتاج reupload
//   3) صور بلا url لكن فيها jpegThumbnail (نتائج بحث) ⇒ نستخدم المصغّرة
/** @returns {Promise<Buffer|null>} */
export async function downloadAnyImage(sock, extracted) {
  if (!extracted?.message?.imageMessage) return null;
  const node = extracted.message.imageMessage;
  try {
    const { downloadMediaMessage } = await import("@whiskeysockets/baileys");
    const logger = {
      info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
      child: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
    };
    const buf = await downloadMediaMessage(
      extracted,
      "buffer",
      {},
      { logger, reuploadRequest: sock?.updateMediaMessage },
    );
    if (buf && buf.length) return Buffer.from(buf);
  } catch { /* ننتقل للاحتياط */ }
  // احتياط: مصغّرة مضمّنة (صور البحث غالباً بلا مصدر كامل)
  const thumb = node.jpegThumbnail;
  if (thumb && (Buffer.isBuffer(thumb) || thumb.length)) {
    const b = Buffer.isBuffer(thumb) ? thumb : Buffer.from(thumb);
    if (b.length > 500) return b;
  }
  return null;
}
