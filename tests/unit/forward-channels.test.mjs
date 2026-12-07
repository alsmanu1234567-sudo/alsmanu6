import test from 'node:test';
import assert from 'node:assert/strict';
import {
  registerForwardSock,
  unregisterForwardSock,
  webPreviewChannel,
  webAddChannel,
  webDeleteChannel,
  refreshUserChannelMetadata,
  webGetOverview,
} from '../../dist/forward.mjs';

const UID = `channel-regression-${process.pid}-${Date.now()}`;
const PHONE = '249900000099';
const ID = '120363999999999999@newsletter';
const calls = [];
const sock = {
  user: { id: `${PHONE}:7@s.whatsapp.net`, pn: `${PHONE}@s.whatsapp.net` },
  ws: { readyState: 1 },
  newsletterMetadata: async (type, key) => {
    calls.push(['metadata', type, key]);
    return { id: ID, name: 'قناة الاختبار الفعلية', description: 'وصف القناة', subscribers: 27, preview: 'https://example.test/channel.png' };
  },
  newsletterFollow: async (id) => { calls.push(['follow', id]); },
  subscribeNewsletterUpdates: async (id) => { calls.push(['subscribe', id]); },
  sendMessage: async () => ({}),
};


test('channel links accept query parameters, resolve the real name, and follow on add', async () => {
  registerForwardSock(`+${PHONE}`, sock, UID);
  try {
    const preview = await webPreviewChannel(UID, 'https://whatsapp.com/channel/AbCdEf123?utm_source=test', PHONE);
    assert.equal(preview.id, ID);
    assert.equal(preview.name, 'قناة الاختبار الفعلية');
    assert.deepEqual(preview.phoneOptions, [`+${PHONE}`]);

    const added = await webAddChannel(UID, { ...preview, phoneNumber: `+${PHONE}` });
    assert.equal(added.followed, true);
    assert.equal(added.subscribed, true);
    assert.deepEqual(calls.slice(-2), [['follow', ID], ['subscribe', ID]]);

    const overview = webGetOverview(UID);
    assert.equal(overview.channels.find((row) => row.id === ID)?.name, 'قناة الاختبار الفعلية');
  } finally {
    webDeleteChannel(UID, ID, PHONE);
    unregisterForwardSock(`+${PHONE}`, UID);
  }
});

test('channel preview rejects arbitrary non-channel URLs', async () => {
  await assert.rejects(
    () => webPreviewChannel(UID, 'https://example.com/channel/AbCdEf123'),
    /رابط قناة واتساب صالحاً/,
  );
});

test('old ID-only channel rows are enriched with the real WhatsApp name', async () => {
  registerForwardSock(`+${PHONE}`, sock, UID);
  try {
    // [v8.84.0] keepIdAsName يحفظ الصف باسم = المعرّف (صف قديم/مستورد)
    await webAddChannel(UID, { id: ID, name: ID, phoneNumber: PHONE, keepIdAsName: true });
    const before = webGetOverview(UID).channels.find((row) => row.id === ID);
    assert.equal(before.name, ID);
    await refreshUserChannelMetadata(UID);
    const after = webGetOverview(UID).channels.find((row) => row.id === ID);
    assert.equal(after.name, 'قناة الاختبار الفعلية');
  } finally {
    webDeleteChannel(UID, ID, PHONE);
    unregisterForwardSock(`+${PHONE}`, UID);
  }
});
