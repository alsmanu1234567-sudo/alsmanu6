import test from 'node:test';import assert from 'node:assert/strict';import {createMyMsgsWebService} from '../../dist/my-msgs-web.mjs';import {setDeps} from '../../dist/my-msgs.mjs';
function setup(){const users={a:{telegramId:'a',whatsappNumbers:[{number:'111111111'},{number:'222222222'}]},b:{telegramId:'b',whatsappNumbers:[{number:'333333333'}]}};const getUser=u=>users[u],saveUser=(u,p)=>Object.assign(users[u],p);setDeps({getUser,saveUser});return {users,svc:createMyMsgsWebService({getUser,inMemoryDB:{sessions:new Map()}})}}
test('per-number settings, normalization and ownership',()=>{const {svc}=setup();assert.equal(svc.overview('a').numbers.length,2);svc.feature('a','111111111','pic',{command:'photo',enabled:false});let a=svc.overview('a','111111111'),b=svc.overview('a','222222222');assert.equal(a.features.find(x=>x.id==='pic').command,'/photo');assert.equal(a.features.find(x=>x.id==='pic').enabled,false);assert.equal(b.features.find(x=>x.id==='pic').command,'/mg');assert.throws(()=>svc.feature('a','333333333','pic',{command:'/xx',enabled:true}),/غير مرتبط/);assert.throws(()=>svc.feature('a','111111111','pic',{command:'/gm',enabled:true}),/مستخدم/);});
test('custom commands CRUD, group and pairing safety',async()=>{const {svc}=setup();let code=svc.custom('a','111111111',{trigger:'!hello',replyContent:'hi',replyType:'text',matchType:'exact',enabled:true});assert.equal(svc.overview('a','111111111').customCodes.length,1);assert.equal(svc.overview('a','222222222').customCodes.length,0);assert.throws(()=>svc.remove('a','222222222',code.id),/غير موجود/);svc.custom('a','111111111',{id:code.id,trigger:'!hi',replyContent:'one||two',replyType:'rotating',matchType:'contains',enabled:false});assert.equal(svc.overview('a','111111111').customCodes[0].enabled,false);svc.remove('a','111111111',code.id);assert.equal(svc.overview('a','111111111').customCodes.length,0);svc.group('a','111111111','12345@g.us');assert.equal(svc.overview('a','111111111').linkVideoGroupJid,'12345@g.us');await assert.rejects(()=>svc.pairing('a','123456789'),/جلسة/)});

test('pairing: الويب يستخدم startPairingSession الموحد ولا يطلب الكود من socket مستقل',async()=>{
 const users={a:{telegramId:'a',whatsappNumbers:[]}};
 let call=null;
 const svc=createMyMsgsWebService({
  getUser:u=>users[u],
  startPairingSession:async(...args)=>{call=args;return {ok:true,state:'starting',platform:'android',phone:'+249960506662',sessKey:'a_249960506662'}},
  inMemoryDB:{sessions:new Map()},
 });
 assert.deepEqual(await svc.pairing('a','+249 960 506 662'),{ok:true,state:'starting',platform:'android',phone:'+249960506662',sessKey:'a_249960506662'});
 assert.deepEqual(call,['a','a','249960506662']);
 const missing=createMyMsgsWebService({getUser:u=>users[u],inMemoryDB:{sessions:new Map()}});
 await assert.rejects(()=>missing.pairing('a','249960506662'),/جلسة الربط الموحد/);
});

test('aiImage: ينتظر bytes من Meta ويرسل الوجهة نفسها ولا يعلن نجاحاً كاذباً',async()=>{
 let call=null;
 const users={a:{telegramId:'a',whatsappNumbers:[{number:'111111111'}]}};
 setDeps({getUser:u=>users[u],saveUser:(u,p)=>Object.assign(users[u],p)});
 const svc=createMyMsgsWebService({getUser:u=>users[u],inMemoryDB:{sessions:new Map()},metaAiImage:async input=>{call=input;return {buffer:Buffer.from('META-IMAGE'),bytes:10}}});
 const out=await svc.aiImage('a','111111111',{prompt:'غروب فوق الجبال',to:'123456789@g.us'});
 assert.deepEqual({uid:call.uid,phone:call.phone,to:call.to,prompt:call.prompt},{uid:'a',phone:'111111111',to:'123456789@g.us',prompt:'غروب فوق الجبال'});
 assert.equal(out.via,'Meta AI');assert.equal(out.bytes,10);
 const bad=createMyMsgsWebService({getUser:u=>users[u],inMemoryDB:{sessions:new Map()},metaAiImage:async()=>({text:'صورة هنا'})});
 await assert.rejects(()=>bad.aiImage('a','111111111',{prompt:'x'}),/bytes صورة فعلية/);
 const fakeBytesOnly=createMyMsgsWebService({getUser:u=>users[u],inMemoryDB:{sessions:new Map()},metaAiImage:async()=>({bytes:99})});
 await assert.rejects(()=>fakeBytesOnly.aiImage('a','111111111',{prompt:'x'}),/bytes صورة فعلية/);
});
