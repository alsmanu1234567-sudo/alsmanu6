import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'alsmanu6-auto-join-'));
process.env.BOT_DATA_DIR = dataDir;
const autoJoin = await import('../../services/wa-auto-join.mjs?history-test=1');

test.after(() => rmSync(dataDir, { recursive: true, force: true }));

test('web app exposes auto-join as a real tab with settings, processing and history routes', () => {
  const web = readFileSync(new URL('../../dist/webapp.mjs', import.meta.url), 'utf8');
  assert.match(web, /data-tab=\"autoJoin\"/);
  assert.match(web, /\/api\/wa\/auto-join\/history/);
  assert.match(web, /\/api\/wa\/auto-join\/process/);
  assert.match(web, /joined.*pending.*skipped.*failed/);
});

test('extracts invite links without changing the token case and keeps the first reliable positive member count', () => {
  assert.deepEqual(
    autoJoin.extractInviteCodes('https://chat.whatsapp.com/aAa111, www.chat.whatsapp.com/invite/BBB222?x=1 aAa111'),
    ['aAa111', 'BBB222'],
  );
  assert.equal(autoJoin.normalizeInviteMetadata({ size: 0, participantsCount: 14, memberCount: 99 }).members, 14);
  assert.equal(autoJoin.normalizeInviteMetadata({ size: 0, participants: [{ id: '1' }, { id: '2' }] }).members, 2);
});

test('uses a canonical duplicate key without changing the stored invite token case', async () => {
  autoJoin._resetAutoJoinForTest();
  const calls = [];
  const sock = {
    async groupGetInviteInfo(code) {
      calls.push(['inspect', code]);
      return { id: '120000000000009@g.us', subject: 'Case group', size: 3 };
    },
    async groupAcceptInvite(code) {
      calls.push(['join', code]);
      return '120000000000009@g.us';
    },
  };
  let saved = autoJoin.normalizeAutoJoinSettings({ enabled: true, dailyLimit: 3 });
  const first = await autoJoin.autoJoinFromMessage({
    uid: 'case-key-user', sock, text: 'chat.whatsapp.com/aAa111', settings: saved,
    save: (next) => { saved = next; },
  });
  assert.equal(first.accepted[0].code, 'aAa111');
  assert.deepEqual(saved.seenCodes, ['aAa111']);
  assert.deepEqual(saved.seenCodeKeys, ['aaa111']);

  const second = await autoJoin.autoJoinFromMessage({
    uid: 'case-key-user', sock, text: 'chat.whatsapp.com/AAA111', settings: saved,
    save: (next) => { saved = next; },
  });
  assert.equal(second.skipped[0].reasonCode, 'alreadySeen');
  assert.deepEqual(calls, [['inspect', 'aAa111'], ['join', 'aAa111']]);

  const migrated = autoJoin.normalizeAutoJoinSettings({ seenCodes: ['MiXeD77'] });
  assert.deepEqual(migrated.seenCodes, ['MiXeD77']);
  assert.deepEqual(migrated.seenCodeKeys, ['mixed77']);
});

test('records joined, skipped and failed outcomes with metadata and reasons', async () => {
  autoJoin._resetAutoJoinForTest();
  const uid = 'history-user-1';
  const settings = autoJoin.normalizeAutoJoinSettings({ enabled: true, dailyLimit: 5, memberThreshold: 50 });
  const sock = {
    async groupGetInviteInfo(code) {
      if (code === 'aAa111') return { id: '120000000000001@g.us', subject: 'Large group', size: 80 };
      return { id: '120000000000002@g.us', subject: 'Small group', participantsCount: 12, desc: 'A useful description' };
    },
    async groupAcceptInvite(code) {
      if (code === 'CCC333') throw new Error('رفض واتساب الدعوة');
      return '120000000000002@g.us';
    },
  };
  const result = await autoJoin.autoJoinFromMessage({
    uid,
    sock,
    text: 'https://chat.whatsapp.com/aAa111 https://www.chat.whatsapp.com/BBB222 https://chat.whatsapp.com/CCC333',
    settings,
    save: () => {},
  });

  assert.equal(result.accepted[0].status, 'joined');
  assert.equal(result.skipped[0].status, 'skipped');
  assert.equal(result.skipped[0].reasonCode, 'memberThreshold');
  assert.equal(result.failed[0].status, 'failed');
  const history = autoJoin.getAutoJoinHistory(uid);
  assert.deepEqual(history.map((row) => row.status), ['failed', 'joined', 'skipped']);
  assert.equal(history.find((row) => row.status === 'skipped').members, 80);
  assert.match(history.find((row) => row.status === 'skipped').reason, /أكبر من الحد/);
  assert.match(readFileSync(autoJoin.AUTO_JOIN_HISTORY_FILE, 'utf8'), /history-user-1/);
});

test('reports an approval request as pending and records disabled links as skipped', async () => {
  autoJoin._resetAutoJoinForTest();
  const pending = await autoJoin.autoJoinFromMessage({
    uid: 'history-user-2',
    sock: {
      async groupGetInviteInfo() { return { id: '120000000000003@g.us', subject: 'Approval group', size: 4, joinApproval: true }; },
      async groupRequestJoin() { return { jid: '120000000000003@g.us' }; },
    },
    text: 'chat.whatsapp.com/DDD444',
    settings: autoJoin.normalizeAutoJoinSettings({ enabled: true, dailyLimit: 2 }),
    save: () => {},
  });
  assert.equal(pending.accepted[0].status, 'pending');
  assert.equal(autoJoin.getAutoJoinHistory('history-user-2')[0].status, 'pending');

  const skipped = await autoJoin.autoJoinFromMessage({
    uid: 'history-user-3',
    sock: null,
    text: 'chat.whatsapp.com/EEE555',
    settings: { enabled: false, dailyLimit: 0 },
    save: () => {},
  });
  assert.equal(skipped.skipped[0].status, 'skipped');
  assert.equal(autoJoin.getAutoJoinHistory('history-user-3')[0].reason, 'الانضمام التلقائي غير مفعّل');

  let acceptedWithoutPreview = false;
  const noPreview = await autoJoin.autoJoinFromMessage({
    uid: 'history-user-4',
    sock: {
      async groupGetInviteInfo() { throw new Error('معاينة غير متاحة'); },
      async groupAcceptInvite() { acceptedWithoutPreview = true; return '120000000000004@g.us'; },
    },
    text: 'chat.whatsapp.com/FFF666',
    settings: autoJoin.normalizeAutoJoinSettings({ enabled: true, dailyLimit: 2, memberThreshold: 10 }),
    save: () => {},
  });
  assert.equal(noPreview.failed[0].status, 'failed');
  assert.match(noPreview.failed[0].error, /عدد أعضاء المجموعة/);
  assert.equal(acceptedWithoutPreview, false);
});
