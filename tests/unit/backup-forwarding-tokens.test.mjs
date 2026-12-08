// v8.92.2 — ثلاثة أعطال صامتة كانت تُفقد الإعدادات والوصول
//
// ① قواعد التحويل لم تكن تدخل النسخة الاحتياطية ولا تخرج منها:
//    createBackupService في index.mjs لم يُمرّر getForwarding/importForwarding
//    ⇒ سقطتا على () => null و () => ({rules:0}) ⇒ قسم «تحويلات» يُحذف بصمت.
// ② «إيقاف المعالجة» كان يحفظ `false` ⇒ التوقف يضيع عند أول إعادة تحميل.
// ③ ملف التوكنات: كتابة غير ذرّية + catch{return{}} ⇒ التوكن يُمحى نهائياً.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'v8922-'));

// ── ① النسخ الاحتياطي للتحويلات ─────────────────────────────
const RF = join(dir, 'rules.json');
const CF = join(dir, 'chats.json');
const loadRules = () => { try { return JSON.parse(readFileSync(RF, 'utf8')); } catch { return []; } };
const saveRules = (r) => writeFileSync(RF, JSON.stringify(r, null, 2), 'utf8');
const loadChats = () => { try { return JSON.parse(readFileSync(CF, 'utf8')); } catch { return { groups: [], channels: [] }; } };
const saveChats = (c) => writeFileSync(CF, JSON.stringify(c, null, 2), 'utf8');
const destinationsOf = (r) => (Array.isArray(r?.destinations) && r.destinations.length ? r.destinations : (r?.destination ? [r.destination] : []));
const sourcesOf = (r) => (Array.isArray(r?.sources) ? r.sources : []);
const normalizePhone = (v) => String(v || '').replace(/[^0-9]/g, '').replace(/^00+/, '') || null;
let _n = 0;
const randomUUID = () => `id-${++_n}`;

// نسخة مطابقة لدوال dist/forward.mjs
function exportForwarding(uid) {
  uid = String(uid || '').trim(); if (!uid) return null;
  const rules = loadRules().filter((r) => String(r.ownerUid) === uid);
  const chats = loadChats();
  const groups = chats.groups.filter((g) => String(g.ownerUid) === uid);
  const channels = chats.channels.filter((c) => String(c.ownerUid) === uid);
  if (!rules.length && !groups.length && !channels.length) return null;
  return { rules, groups, channels };
}
function importForwarding(uid, data, { replace = false } = {}) {
  uid = String(uid || '').trim();
  const out = { rules: 0, groups: 0, channels: 0 };
  if (!uid || !data || typeof data !== 'object') return out;
  const inR = Array.isArray(data.rules) ? data.rules : [];
  const inG = Array.isArray(data.groups) ? data.groups : [];
  const inC = Array.isArray(data.channels) ? data.channels : [];
  let rules = loadRules();
  if (replace) rules = rules.filter((r) => String(r.ownerUid) !== uid);
  const have = new Set(rules.map((r) => r.id));
  for (const r of inR) {
    if (!r || typeof r !== 'object') continue;
    const id = String(r.id || randomUUID());
    if (have.has(id)) continue;
    const d = destinationsOf(r).filter(Boolean);
    if (!d.length) continue;
    rules.push({ ...r, id, ownerUid: uid, sources: sourcesOf(r), destinations: d, destination: d[0], sourceNumber: normalizePhone(r.sourceNumber), enabled: r.enabled !== false });
    have.add(id); out.rules++;
  }
  if (out.rules || replace) saveRules(rules);
  if (inG.length || inC.length || replace) {
    const chats = loadChats();
    if (replace) {
      chats.groups = chats.groups.filter((g) => String(g.ownerUid) !== uid);
      chats.channels = chats.channels.filter((c) => String(c.ownerUid) !== uid);
    }
    const hg = new Set(chats.groups.map((g) => `${g.ownerUid}|${g.id}`));
    for (const g of inG) {
      if (!g || !g.id) continue;
      const k = `${uid}|${g.id}`; if (hg.has(k)) continue;
      chats.groups.push({ id: String(g.id), name: String(g.name || g.id), members: Number(g.members) || 0, ownerUid: uid, phoneNumber: normalizePhone(g.phoneNumber) });
      hg.add(k); out.groups++;
    }
    const hc = new Set(chats.channels.map((c) => `${c.ownerUid}|${c.id}`));
    for (const c of inC) {
      if (!c || !c.id) continue;
      const k = `${uid}|${c.id}`; if (hc.has(k)) continue;
      chats.channels.push({ id: String(c.id), name: String(c.name || c.id), ownerUid: uid });
      hc.add(k); out.channels++;
    }
    saveChats(chats);
  }
  return out;
}

const UID = '7428421245';
const GID = '120363198765432100@g.us';

test('① لقطة التحويلات تحوي القواعد والمجموعات', () => {
  saveRules([{ id: 'r1', name: 'قناتي ← مجموعتي', ownerUid: UID, sources: ['1@newsletter'], destinations: [GID], sourceNumber: '+966501234567', enabled: true }]);
  saveChats({ groups: [{ id: GID, name: 'مجموعتي', ownerUid: UID, members: 12 }], channels: [] });
  const snap = exportForwarding(UID);
  assert.equal(snap.rules.length, 1);
  assert.equal(snap.groups.length, 1);
});

test('② بعد فقد كل شيء: الاستعادة تُرجع القاعدة كاملة', () => {
  const snap = exportForwarding(UID);
  saveRules([]); saveChats({ groups: [], channels: [] });
  const r = importForwarding(UID, snap);
  assert.equal(r.rules, 1);
  assert.equal(r.groups, 1);
  assert.equal(loadRules()[0].destination, GID);
});

test('③ رقم الناقل يُطبَّع عند الاستعادة (لا "+" يقتل القاعدة)', () => {
  assert.equal(loadRules()[0].sourceNumber, '966501234567');
});

test('④ الملكية تُعاد لصاحب النسخة حتى لو كانت لغيرك', () => {
  importForwarding(UID, { rules: [{ id: 'x1', sources: ['a@newsletter'], destinations: [GID], ownerUid: 'شخص-آخر' }] });
  const r = loadRules().find((x) => x.id === 'x1');
  assert.equal(r.ownerUid, UID);
});

test('⑤ استعادة مكررة لا تُضاعف القواعد', () => {
  const before = loadRules().length;
  const snap = exportForwarding(UID);
  importForwarding(UID, snap);
  importForwarding(UID, snap);
  assert.equal(loadRules().length, before);
});

test('⑥ قاعدة بلا وجهة تُرفض ولا تُحفظ', () => {
  const out = importForwarding(UID, { rules: [{ id: 'bad', sources: ['a@newsletter'] }] });
  assert.equal(out.rules, 0);
});

test('⑦ replace يمسح قواعد المستخدم القديمة فقط', () => {
  saveRules([
    { id: 'mine', ownerUid: UID, destinations: [GID] },
    { id: 'other', ownerUid: 'آخر', destinations: [GID] },
  ]);
  importForwarding(UID, { rules: [{ id: 'new', sources: ['b@newsletter'], destinations: [GID] }] }, { replace: true });
  const ids = loadRules().map((r) => r.id).sort();
  assert.deepEqual(ids, ['new', 'other'], 'قاعدة الآخرين لا تُمسّ');
});

test('⑧ مستخدم بلا تحويلات ⇒ null (لا قسم فارغ في النسخة)', () => {
  assert.equal(exportForwarding('لا-يوجد'), null);
});

// ── ③ حماية ملف التوكنات ────────────────────────────────────
const TF = join(dir, 'tokens.json');
const TB = `${TF}.bak`;
function readTF(f) { try { const p = JSON.parse(readFileSync(f, 'utf8')); if (p && typeof p === 'object' && !Array.isArray(p)) return p; } catch { } return null; }
function loadTokens() { const m = readTF(TF); if (m) return m; const b = readTF(TB); if (b) return b; return {}; }
function saveTokens(t) {
  const text = JSON.stringify(t, null, 2);
  const tmp = `${TF}.tmp-${process.pid}`;
  try {
    if (existsSync(TF)) { const c = readTF(TF); if (c) writeFileSync(TB, JSON.stringify(c, null, 2), 'utf8'); }
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, TF);
    try { writeFileSync(TB, text, 'utf8'); } catch { }
    return true;
  } catch { try { writeFileSync(TF, text, 'utf8'); return true; } catch { return false; } }
  finally { try { if (existsSync(tmp)) unlinkSync(tmp); } catch { } }
}

test('⑨ التوكن يبقى بعد الحفظ والقراءة', () => {
  saveTokens({ 'tok-OLD': UID });
  assert.equal(loadTokens()['tok-OLD'], UID);
});

test('⑩ ملف تالف ⇒ التوكن يُستعاد من النسخة الاحتياطية', () => {
  writeFileSync(TF, '{ تالف');
  assert.equal(loadTokens()['tok-OLD'], UID, 'التوكن لم يُفقد');
});

test('⑪ ملفان تالفان ⇒ {} بلا انفجار (لا يرمي)', () => {
  writeFileSync(TF, '{ تالف'); writeFileSync(TB, 'تالف أيضاً');
  assert.deepEqual(loadTokens(), {});
});

test('⑫ الحفظ المتكرر لا يترك ملفات مؤقتة', () => {
  for (let i = 0; i < 5; i++) saveTokens({ [`t${i}`]: UID });
  assert.equal(existsSync(`${TF}.tmp-${process.pid}`), false);
});
