import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deleteWebGroupAutoPost,
  getKhartoumClock,
  getWebGroupDetails,
  previewWebGroupAutoPost,
  publishWebGroupAutoPostNow,
  runScheduledGroupAutoPosts,
  saveWebGroupAutoPost,
  setDeps,
  setWebGroupAutoPostEnabled,
  resolveAutoPostEngine,
  MAX_META_POST_INPUT,
  stopModerationListenerRecovery,
} from "../../dist/handlers/groups-handler.mjs";
import { clearMawdoo3Cache } from "../../dist/services/groups/mawdoo3-feed-service.mjs";

test("group auto-post validates, previews, publishes without repeats, and schedules in Khartoum time", async () => {
  const realFetch = globalThis.fetch;
  const groupId = "120363123456789012@g.us";
  const userId = "123";
  const user = { antiLinkGroups: [], inspectInviteGroups: [], groupAutoPosts: [] };
  const sent = [];
  let isAdmin = true;
  const html = `
    <a href="/قصة_حب_الأولى">قصة حب أولى</a>
    <a href="/قصة_حب_الثانية">قصة حب ثانية</a>
  `;
  const articleContent = "هذا نص المقال الكامل الذي يجب أن يظهر في المجموعة، وليس عنواناً ورابطاً فقط. يحتوي على عدة جمل ليكون مثالاً واقعياً للمحتوى الذي يستخرجه البوت من صفحة موضوع.";
  globalThis.fetch = async (url) => new Response(
    String(url).includes("/خاص:")
      ? html
      : `<article><div class="article-content"><p>${articleContent}</p></div></article>`,
    {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }
  );
  clearMawdoo3Cache();

  const sock = {
    user: { id: "249960506662@s.whatsapp.net" },
    groupMetadata: async (id) => ({
      id,
      subject: "مجموعة اختبار",
      participants: [{ id: "249960506662@s.whatsapp.net", admin: isAdmin ? "admin" : undefined }],
    }),
    sendMessage: async (jid, payload) => sent.push({ jid, payload }),
  };
  setDeps({
    inMemoryDB: {
      sessions: new Map([[userId, sock]]),
      users: new Map([[userId, user]]),
    },
    getUser: () => user,
    saveUser: (_id, patch) => Object.assign(user, patch),
  });

  try {
    await assert.rejects(
      saveWebGroupAutoPost(userId, groupId, "+249960506662", { topic: "قصص حب", times: "25:00" }),
      /24 ساعة/
    );

    const clock = getKhartoumClock(new Date("2026-11-10T00:30:00.000Z"));
    assert.deepEqual(clock, { date: "2026-11-10", time: "02:30", weekday: "Tue" });

    const item = await saveWebGroupAutoPost(userId, groupId, "+249960506662", {
      topic: "قصص حب",
      times: getKhartoumClock().time,
      excerptLength: 80,
    });
    assert.equal(item.enabled, false);
    assert.equal(item.topic, "قصص حب");
    assert.equal(item.excerptLength, 80);

    const enabled = await setWebGroupAutoPostEnabled(
      userId, groupId, "+249960506662", item.id, true
    );
    assert.equal(enabled.enabled, true);

    const preview = await previewWebGroupAutoPost(
      userId, groupId, "+249960506662", item.id
    );
    assert.match(preview.title, /قصة حب/);
    assert.match(preview.url, /^https:\/\/mawdoo3\.com\//);
    assert.ok(preview.content.length <= 80);
    assert.ok(articleContent.startsWith(preview.content.replace(/…$/, "")));
    assert.deepEqual(Object.keys(preview).sort(), ["content", "title", "url"]);
    assert.equal(sent.length, 0, "preview must not send to the group");

    const manual = await publishWebGroupAutoPostNow(
      userId, groupId, "+249960506662", item.id
    );
    assert.equal(manual.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, groupId);
    assert.equal(sent[0].payload.text, `📖 ${manual.title}\n\n${preview.content}`);
    assert.doesNotMatch(sent[0].payload.text, /المصدر:|https?:|الكاتب/);

    await runScheduledGroupAutoPosts();
    await runScheduledGroupAutoPosts();
    assert.equal(sent.length, 2, "the same schedule slot must not publish twice");
    assert.notEqual(sent[0].payload.text, sent[1].payload.text);

    const detail = await getWebGroupDetails(userId, groupId, "+249960506662");
    assert.equal(detail.autoPosts.length, 1);
    assert.equal(detail.autoPosts[0].enabled, true);
    assert.equal("seenUrls" in detail.autoPosts[0], false);

    isAdmin = false;
    await assert.rejects(
      setWebGroupAutoPostEnabled(userId, groupId, "+249960506662", item.id, false),
      /مشرفاً/
    );
    isAdmin = true;

    await deleteWebGroupAutoPost(userId, groupId, "+249960506662", item.id);
    assert.deepEqual(user.groupAutoPosts, []);
    assert.equal(user.groupAutoPostHistory[0].urls.length, 2);
    const replacement = await saveWebGroupAutoPost(userId, groupId, "+249960506662", {
      topic: "قصص حب",
      times: "09:00",
    });
    await assert.rejects(
      previewWebGroupAutoPost(userId, groupId, "+249960506662", replacement.id),
      /غير مكرر/
    );
    await deleteWebGroupAutoPost(userId, groupId, "+249960506662", replacement.id);
  } finally {
    globalThis.fetch = realFetch;
    clearMawdoo3Cache();
    stopModerationListenerRecovery();
  }
});

test('excerpt removes author and links and respects the requested size', async () => {
  const { articleExcerpt } = await import('../../dist/handlers/groups-handler.mjs');
  const text = 'تمت الكتابة بواسطة: شخص\nهذا نص مفيد يحتوي تفاصيل كثيرة عن الموضوع حتى يكفي للاقتطاع بشكل صحيح وآمن ومناسب. https://example.com/a\nالمصدر: رابط';
  const result = articleExcerpt(text, 50);
  assert.ok(result.length <= 50);
  assert.doesNotMatch(result, /الكتابة بواسطة|شخص|https?:|المصدر/);
});

test('AI auto-post uses stored key, selected model, prompt and never repeats article', async () => {
  const originalFetch = globalThis.fetch;
  const groupId = '120363123456789012@g.us', userId = 'ai-user';
  const user = {nvidiaKey:'test-key',nvidiaModel:'test/selected',groupAutoPosts:[]};
  const sent=[], requests=[];
  const longText='هذا مقال عربي يتضمن معلومات مفيدة للمجموعة ويحتوي على تفاصيل كثيرة ومهمة في الموضوع.';
  globalThis.fetch=async (url,opts={})=>{
    if (String(url).includes('/chat/completions')) {
      requests.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({choices:[{message:{content:'هذا مقتطف المقال المفيد.'}}]}),{status:200});
    }
    return new Response(String(url).includes('/خاص:') ? '<a href="/قصة_حب_واحدة">قصة حب واحدة</a>' : `<article><p>${longText}</p></article>`,{status:200});
  };
  clearMawdoo3Cache();
  const sock={user:{id:'249960506662@s.whatsapp.net'},groupMetadata:async()=>({participants:[{id:'249960506662@s.whatsapp.net',admin:'admin'}]}),sendMessage:async(id,payload)=>sent.push({id,payload})};
  setDeps({inMemoryDB:{sessions:new Map([[userId,sock]]),users:new Map([[userId,user]])},getUser:()=>user,saveUser:(_id,patch)=>Object.assign(user,patch)});
  try {
    const item=await saveWebGroupAutoPost(userId,groupId,'+249960506662',{topic:'حب',times:'10:00',excerptMode:'ai',aiPrompt:'رتبه في نقاط'});
    assert.equal(item.excerptMode,'ai'); assert.equal(item.aiPrompt,'رتبه في نقاط');
    const preview=await previewWebGroupAutoPost(userId,groupId,'+249960506662',item.id);
    assert.equal(preview.content,'هذا مقتطف المقال المفيد.'); assert.equal(requests[0].model,'test/selected'); assert.match(requests[0].messages[1].content,/رتبه في نقاط/);
    await publishWebGroupAutoPostNow(userId,groupId,'+249960506662',item.id);
    assert.match(sent[0].payload.text,/هذا مقتطف المقال المفيد/); assert.doesNotMatch(sent[0].payload.text,/https?:|المصدر|الكاتب/);
    await assert.rejects(publishWebGroupAutoPostNow(userId,groupId,'+249960506662',item.id),/غير مكرر/);
  } finally {globalThis.fetch=originalFetch;clearMawdoo3Cache();stopModerationListenerRecovery();}
});

// ── [AUTO-POST-AI-ALL v8.92.6] القصص لم تعد تتجاوز الذكاء ─────────────────────
function postHarness({ userId='ai-all-user', user={}, topic='قصص حب', excerptMode='ai-meta', articleText='نص مقال كافٍ للنشر في المجموعة يحتوي على عدة جمل ليكون مثالاً واقعياً للمحتوى المستخرج من الصفحة.', aiPrompt='' }={}) {
  const groupId='120363123456789012@g.us';
  const sent=[], metaCalls=[], nvidiaCalls=[];
  const u={ groupAutoPosts:[], ...user };
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async (url,opts={})=>{
    if(String(url).includes('/chat/completions')){ nvidiaCalls.push(JSON.parse(opts.body||'{}')); return new Response(JSON.stringify({choices:[{message:{content:'مقتطف من NVIDIA'}}]}),{status:200}); }
    if(String(url).includes('خاص')) return new Response('<a href="/قصة_حب_الأولى">قصة حب أولى</a><a href="/قصة_حب_الثانية">قصة حب ثانية</a>');
    return new Response(`<article><p>${articleText}</p></article>`);
  };
  clearMawdoo3Cache();
  const sock={user:{id:'249960506662@s.whatsapp.net'},groupMetadata:async()=>({participants:[{id:'249960506662@s.whatsapp.net',admin:'admin'}]}),sendMessage:async(_id,p)=>sent.push(p.text)};
  setDeps({
    inMemoryDB:{sessions:new Map([[userId,sock]]),users:new Map([[userId,u]])},
    getUser:()=>u, saveUser:(_id,p)=>Object.assign(u,p),
    metaAiReply:async (uid,systemPrompt,text)=>{ metaCalls.push({uid,systemPrompt,text}); return globalThis.__metaResult===undefined?'منشور من ميتا كامل':globalThis.__metaResult; },
  });
  return {
    userId, groupId, sent, metaCalls, nvidiaCalls, user:u,
    cleanup(){ globalThis.fetch=originalFetch; delete globalThis.__metaResult; clearMawdoo3Cache(); stopModerationListenerRecovery(); },
    ctx:{ topic, excerptMode, aiPrompt, times:'10:00' },
  };
}

test('resolveAutoPostEngine maps every mode explicitly (story topic no longer bypasses AI)', async () => {
  assert.equal(resolveAutoPostEngine({excerptMode:'length'}),'length');
  assert.equal(resolveAutoPostEngine({excerptMode:'full'}),'full');
  assert.equal(resolveAutoPostEngine({excerptMode:'ai-meta',topic:'قصص حب'}),'meta');
  assert.equal(resolveAutoPostEngine({excerptMode:'ai-nvidia',topic:'قصص'}),'nvidia');
  assert.equal(resolveAutoPostEngine({excerptMode:'ai',topic:'قصص حب'}),'nvidia');
  assert.equal(resolveAutoPostEngine({excerptMode:'ai',topic:'نكات'}),'auto');
  assert.equal(resolveAutoPostEngine({}),'length');
});

test('ai-meta sends stories to Meta, full length, and never touches NVIDIA', async () => {
  const story=('فقرة من قصة حب طويلة جداً بكل تفاصيلها. '.repeat(300))+'النهاية السعيدة.';
  const h=postHarness({ user:{nvidiaKey:'should-not-be-used'}, articleText:story });
  try {
    const item=await saveWebGroupAutoPost(h.userId,h.groupId,'+249960506662',{...h.ctx,times:'10:00'});
    const result=await publishWebGroupAutoPostNow(h.userId,h.groupId,'+249960506662',item.id);
    assert.equal(h.metaCalls.length,1,'ميتا يجب أن تُستدعى مرة واحدة');
    assert.equal(h.nvidiaCalls.length,0,'NVIDIA يجب ألا تُلمس');
    assert.ok(h.metaCalls[0].text.length>6000,'النص المرسل لميتا يجب أن يتجاوز السقف القديم 6000');
    assert.ok(h.metaCalls[0].text.length<=MAX_META_POST_INPUT+2000);
    assert.match(h.metaCalls[0].systemPrompt,/لا تُسقط النهاية/);
    assert.match(h.sent.join(''),/منشور من ميتا كامل/);
    assert.equal(result.ok,true);
  } finally { h.cleanup(); }
});

test('auto mode still prefers NVIDIA when a key exists, and Meta is the only path without one', async () => {
  const withKey=postHarness({ user:{nvidiaKey:'k',nvidiaModel:'test/model'}, excerptMode:'ai' });
  try {
    const item=await saveWebGroupAutoPost(withKey.userId,withKey.groupId,'+249960506662',{...withKey.ctx,excerptMode:'ai'});
    await publishWebGroupAutoPostNow(withKey.userId,withKey.groupId,'+249960506662',item.id);
    assert.equal(withKey.nvidiaCalls.length,1);
    assert.equal(withKey.metaCalls.length,0);
  } finally { withKey.cleanup(); }

  const noKey=postHarness({ user:{}, excerptMode:'ai', topic:'قصص' });
  try {
    const item=await saveWebGroupAutoPost(noKey.userId,noKey.groupId,'+249960506662',{...noKey.ctx,excerptMode:'ai',topic:'قصص'});
    await publishWebGroupAutoPostNow(noKey.userId,noKey.groupId,'+249960506662',item.id);
    assert.equal(noKey.metaCalls.length,1,'بلا مفتاح: ميتا');
    assert.equal(noKey.nvidiaCalls.length,0);
  } finally { noKey.cleanup(); }
});

test('ai-meta never publishes a degraded post when Meta returns nothing', async () => {
  const h=postHarness({ user:{}, articleText:'نص مقال طويل بما يكفي للنشر في المجموعة كما هو مطلوب هنا.' });
  try {
    const item=await saveWebGroupAutoPost(h.userId,h.groupId,'+249960506662',h.ctx);
    globalThis.__metaResult=null;
    await assert.rejects(
      publishWebGroupAutoPostNow(h.userId,h.groupId,'+249960506662',item.id),
      /اخترت النشر عبر ميتا/
    );
    assert.equal(h.sent.length,0,'لا يُرسل أي شيء عند فشل ميتا');
    const stored=h.user.groupAutoPosts.find(x=>x.id===item.id);
    assert.match(String(stored.lastError||''),/ميتا/);
  } finally { h.cleanup(); }
});

test('full and length modes never call any AI', async () => {
  const h=postHarness({ user:{}, articleText:'نص مقال طويل بما يكفي للنشر في المجموعة كما هو مطلوب هنا.' });
  try {
    const fullItem=await saveWebGroupAutoPost(h.userId,h.groupId,'+249960506662',{...h.ctx,excerptMode:'full'});
    await publishWebGroupAutoPostNow(h.userId,h.groupId,'+249960506662',fullItem.id);
    assert.equal(h.metaCalls.length+h.nvidiaCalls.length,0);
  } finally { h.cleanup(); }
});

// ── حارس دائم: يمنع رجوع «القصص تتجاوز الذكاء» أو ضياع خيارات ميتا ──────────
test('guard: story topics never bypass the AI engine and Meta stays selectable in the UI', async () => {
  const fs = await import('node:fs/promises');
  const handler = await fs.readFile(new URL('../../dist/handlers/groups-handler.mjs', import.meta.url), 'utf8');
  const web = await fs.readFile(new URL('../../dist/webapp.mjs', import.meta.url), 'utf8');

  // لا تفرّع خفي على «نوع الموضوع» داخل مسار التحضير
  assert.doesNotMatch(handler, /excerptMode === 'ai' && isStoryTopic\(/,
    'عاد التفريع القديم: موضوع القصص يتجاوز الذكاء الاصطناعي');
  assert.match(handler, /export function resolveAutoPostEngine/);
  assert.match(handler, /mode === 'ai-meta'\) return 'meta'/);
  // السقف القديم 6000 حرف كان يبتر نهاية القصص
  assert.doesNotMatch(handler, /article\.content \|\| ''\)\.slice\(0, 6000\)/,
    'عاد بتر النص عند 6000 حرف قبل إرساله لميتا');
  assert.match(handler, /MAX_META_POST_INPUT = 12000/);
  // أوضاع ميتا معروضة في الواجهة
  assert.match(web, /<option value="ai-meta"/);
  assert.match(web, /ذكاء ميتا دائماً/);
  assert.match(web, /const AI_MODES = \["ai","ai-meta","ai-nvidia"\]/);
});
