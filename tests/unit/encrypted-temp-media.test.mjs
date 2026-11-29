import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEncryptedTempMediaStore } from '../../dist/lib/encrypted-temp-media.mjs';

test('encrypted temporary media round-trips without plaintext bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'alsmanu6-dev-media-'));
  try {
    const store = createEncryptedTempMediaStore({ root, ttlMs: 60 * 60 * 1000 });
    const bytes = Buffer.from('diagnostic-secret-image-bytes');
    const saved = await store.put('owner', '123@g.us', 'message-1', bytes, { kind: 'image', mimetype: 'image/jpeg' });
    assert.equal(saved.ok, true);
    const got = await store.get('owner', '123@g.us', 'message-1');
    assert.ok(got?.buffer?.equals(bytes));
    assert.equal(got.meta.kind, 'image');
    assert.equal((await store.stats()).algorithm, 'AES-256-GCM');
    const mediaFile = (await readdir(root)).find((name) => name.endsWith('.bin'));
    assert.ok(mediaFile);
    const raw = await readFile(join(root, mediaFile));
    assert.equal(raw.includes(bytes), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('expired encrypted media is pruned by TTL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'alsmanu6-dev-media-expire-'));
  let current = Date.now();
  try {
    const store = createEncryptedTempMediaStore({ root, ttlMs: 60 * 60 * 1000, clock: () => current });
    await store.put('owner', '123@g.us', 'message-2', Buffer.from('x'));
    current += 2 * 60 * 60 * 1000;
    assert.equal(await store.get('owner', '123@g.us', 'message-2'), null);
    assert.equal((await store.stats()).items, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
