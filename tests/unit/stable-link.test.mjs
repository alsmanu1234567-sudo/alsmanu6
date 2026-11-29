// tests/unit/stable-link.test.mjs — compatibility only: no public link provider
import test from "node:test";
import assert from "node:assert/strict";
import {
  permanentEntry,
  stableBase,
  stableState,
  setStableHook,
  probe,
  publicIp,
  startStableLink,
  resolveStableBase,
  startStableWatch,
  _resetStableLink,
} from "../../dist/stable-link.mjs";

test("طبقة stable-link القديمة لا تكتشف ولا تخزن ولا تنشر عنواناً", async () => {
  _resetStableLink();
  assert.equal(stableBase(), null);
  assert.equal(stableState(), null);
  assert.equal(permanentEntry("MyBot"), null);
  assert.equal(await probe("http://127.0.0.1:9/healthz"), false);
  assert.equal(await publicIp(), null);
  assert.equal(await startStableLink({}), null);
  assert.equal(await resolveStableBase(), null);
  assert.equal(startStableWatch(), null);
  assert.equal(setStableHook(() => {}), null);
});
