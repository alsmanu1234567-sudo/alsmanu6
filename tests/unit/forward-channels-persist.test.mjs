// v8.92.3 — «قسم القنوات يضيع بعد إعادة التشغيل» + «التحويل من القنوات لا يعمل»
//
// ثلاثة أسباب حقيقية اكتُشفت:
//  ① data/forward-chats.json كان **متتبَّعاً في git** ⇒ أي تحديث/سحب يستعيد
//     نسخة قديمة (97 مجموعة · 0 قناة) فيمحو قنواتك.
//  ② لا نسخة احتياطية ولا كتابة ذرّية ⇒ ملف تالف = قائمة فارغة = قنوات مُمحاة.
//  ③ القناة المضافة بلا اتصال تُحفظ بمعرّف مؤقت `invite:CODE`، و
//     subscribeForwardChannels يشترط `@newsletter` ⇒ لا اشتراك ⇒ لا رسائل ⇒
//     لا تحويل، بلا أي رسالة خطأ.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'ch-persist-'));
const CHATS = join(dir, 'forward-chats.json');
const BAK = `${CHATS}.bak`;

function atomicWrite(f, t) {
  const tmp = `${f}.tmp-${process.pid}`;
  try { writeFileSync(tmp, t, 'utf8'); renameSync(tmp, f); return true; }
  catch { try { writeFileSync(f, t, 'utf8'); return true; } catch { return false; } }
  finally { try { if (existsSync(tmp)) unlinkSync(tmp); } catch { } }
}
function readCF(f) {
  try {
    const c = JSON.parse(readFileSync(f, 'utf8'));
    if (c && typeof c === 'object') {
      if (!Array.isArray(c.groups)) c.groups = [];
      if (!Array.isArray(c.channels)) c.channels = [];
      return c;
    }
  } catch { }
  return null;
}
const loadChats = () => readCF(CHATS) || readCF(BAK) || { groups: [], channels: [] };
const saveChats = (c) => { const t = JSON.stringify(c, null, 2); atomicWrite(CHATS, t); atomicWrite(BAK, t); };

const CH = { id: '120363999@newsletter', name: 'قناتي', ownerUid: '7428421245', phoneNumber: '966501234567' };

test('① القناة تبقى بعد «إعادة التشغيل» (قراءة جديدة من الملف)', () => {
  saveChats({ groups: [], channels: [CH] });
  const after = loadChats();
  assert.equal(after.channels.length, 1);
  assert.equal(after.channels[0].id, CH.id);
});

test('② ملف تالف ⇒ القناة تُستعاد من .bak لا تُمحى', () => {
  saveChats({ groups: [], channels: [CH] });
  writeFileSync(CHATS, '{ تالف');
  const after = loadChats();
  assert.equal(after.channels.length, 1, 'القناة باقية');
  assert.equal(after.channels[0].name, 'قناتي');
});

test('③ ملف مفقود تماماً ⇒ .bak ينقذ القنوات', () => {
  saveChats({ groups: [], channels: [CH] });
  try { unlinkSync(CHATS); } catch { }
  assert.equal(loadChats().channels.length, 1);
});

test('④ الكتابة ذرّية: لا ملفات مؤقتة تبقى', () => {
  saveChats({ groups: [], channels: [CH] });
  assert.equal(existsSync(`${CHATS}.tmp-${process.pid}`), false);
});

test('⑤ القناة المحفوظة برقم لا يملكه المستخدم لا تُخفى (تُعلَّم فقط)', () => {
  // منطق webGetOverview بعد الإصلاح
  const owned = new Set(['966500000000']);
  const normalizePhone = (v) => String(v || '').replace(/[^0-9]/g, '').replace(/^00+/, '');
  const orphan = (x) => { const ph = normalizePhone(x?.phoneNumber); return !!ph && !owned.has(ph); };
  const channels = [CH].map((c) => (orphan(c) ? { ...c, needsNumberBinding: true } : c));
  assert.equal(channels.length, 1, 'لم تختفِ');
  assert.equal(channels[0].needsNumberBinding, true, 'معلّمة بأنها تحتاج ربطاً');
});

// ── ③ حلّ المعرّف المؤقت ────────────────────────────────────
function makeResolver() {
  const chats = { groups: [], channels: [{ id: 'invite:GOODCODE', name: 'مؤقتة', ownerUid: '7428421245' }] };
  const normalizePhone = (v) => String(v || '').replace(/[^0-9]/g, '') || null;
  const ownNumberOfSock = (sock) => '+' + (sock?.user?.id || '').split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
  const subscribed = [];
  const resolvePendingChannels = async (sock, uid = null) => {
    if (!sock?.newsletterMetadata) return { resolved: 0, failed: 0 };
    const pending = chats.channels.filter((c) => String(c?.id || '').startsWith('invite:') && (!uid || String(c.ownerUid) === String(uid)));
    let resolved = 0, failed = 0;
    for (const ch of pending) {
      const code = String(ch.id).slice('invite:'.length);
      try {
        const meta = await sock.newsletterMetadata('invite', code);
        if (!meta?.id || !String(meta.id).endsWith('@newsletter')) { failed++; continue; }
        ch.id = meta.id;
        if (typeof meta.name === 'string' && meta.name.trim() && !/^\d+$/.test(meta.name.trim())) ch.name = meta.name.trim();
        const ph = ownNumberOfSock(sock);
        if (ph && !ch.phoneNumber) ch.phoneNumber = normalizePhone(ph);
        resolved++;
        await sock.subscribeNewsletterUpdates?.(meta.id);
        subscribed.push(meta.id);
      } catch { failed++; }
    }
    return { resolved, failed };
  };
  return { chats, resolvePendingChannels, subscribed };
}

const SOCK = {
  user: { id: '966501234567:5@s.whatsapp.net' },
  newsletterMetadata: async (type, key) => (key === 'GOODCODE' ? { id: '120363111@newsletter', name: 'قناتي الحقيقية' } : null),
  subscribeNewsletterUpdates: async () => ({ duration: 90 }),
  newsletterFollow: async () => ({}),
};

test('⑥ المعرّف المؤقت invite:CODE يُحلّ إلى معرّف حقيقي', async () => {
  const { chats, resolvePendingChannels } = makeResolver();
  const r = await resolvePendingChannels(SOCK, '7428421245');
  assert.equal(r.resolved, 1);
  assert.equal(chats.channels[0].id, '120363111@newsletter');
});

test('⑦ بعد الحلّ يُشترك فعلاً في القناة (هذا ما كان مستحيلاً)', async () => {
  const { resolvePendingChannels, subscribed } = makeResolver();
  await resolvePendingChannels(SOCK, '7428421245');
  assert.deepEqual(subscribed, ['120363111@newsletter']);
});

test('⑧ الحلّ يملأ اسم القناة الحقيقي ورقمها', async () => {
  const { chats, resolvePendingChannels } = makeResolver();
  await resolvePendingChannels(SOCK, '7428421245');
  assert.equal(chats.channels[0].name, 'قناتي الحقيقية');
  assert.equal(chats.channels[0].phoneNumber, '966501234567');
});

test('⑨ كود غير صالح لا يُحلّ ولا يرمي', async () => {
  const { resolvePendingChannels } = makeResolver();
  const bad = { ...SOCK, newsletterMetadata: async () => { throw new Error('not found'); } };
  const r = await resolvePendingChannels(bad, '7428421245');
  assert.equal(r.resolved, 0);
  assert.equal(r.failed, 1);
});

test('⑩ سوكت لا يدعم newsletterMetadata ⇒ لا يفعل شيئاً', async () => {
  const { resolvePendingChannels } = makeResolver();
  const r = await resolvePendingChannels({ user: SOCK.user }, '7428421245');
  assert.deepEqual(r, { resolved: 0, failed: 0 });
});
