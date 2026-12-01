import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutoReplyWebService } from '../../dist/auto-reply-web.mjs';
import { readImageRef } from '../../services/reply-media.mjs';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wD+2gAAAABJRU5ErkJggg==',
  'base64',
);

test('browser image upload assigns a readable extension and preserves preview bytes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reply-upload-'));
  const previous = process.cwd();
  process.chdir(dir);
  try {
    const db = { autoReplies: new Map() };
    const service = createAutoReplyWebService({
      inMemoryDB: db,
      getUserReplies: (uid) => db.autoReplies.get(uid) || [],
      persistReplies: () => {},
      getReplyStat: () => 0,
      getUserNumbers: () => [],
      updateNumber: () => false,
    });
    const uploaded = await service.upload('u1', {
      name: 'camera-photo',
      data: PNG_1PX.toString('base64'),
      type: 'image',
      mime: 'image/png',
    });
    assert.match(uploaded.replyContent, /\.png$/);
    const image = await readImageRef('u1', uploaded.replyContent);
    assert.equal(image.mimetype, 'image/png');
    assert.deepEqual(image.buffer, PNG_1PX);

    const saved = service.save('u1', {
      trigger: 'hello', replyType: 'text', replyContent: 'world',
      imageRef: uploaded.replyContent,
    });
    assert.equal(saved.imageRef, uploaded.replyContent);
    await assert.rejects(
      () => service.upload('u1', { name: 'bad.svg', data: PNG_1PX.toString('base64'), type: 'image', mime: 'image/svg+xml' }),
      /صيغة الصورة غير مدعومة/,
    );
  } finally {
    process.chdir(previous);
    rmSync(dir, { recursive: true, force: true });
  }
});
