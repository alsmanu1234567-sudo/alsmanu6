import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { waitForReachable } from "../../server-control/tunnel-health.mjs";

const tunnel = readFileSync(new URL("../../dist/tunnel.mjs", import.meta.url), "utf8");
const index = readFileSync(new URL("../../dist/index.mjs", import.meta.url), "utf8");
const auth = readFileSync(new URL("../../dist/webapp-auth.mjs", import.meta.url), "utf8");
const serverControl = readFileSync(new URL("../../server-control/server.mjs", import.meta.url), "utf8");
const launcher = readFileSync(new URL("../../services/developer/server-control-launcher.mjs", import.meta.url), "utf8");

test("الفحص العام يرفض 502 وصفحات الاعتراض ولا يحمل توكنات", async () => {
  let calls = 0;
  const seen = [];
  const result = await waitForReachable("https://example.com", "/_control-health/check", {
    attempts: 4,
    delayMs: 0,
    sleep: async () => {},
    fetchImpl: async (url, opts) => {
      seen.push([String(url), opts.headers]);
      calls += 1;
      return calls === 1
        ? { ok: false, text: async () => "" }
        : calls === 2
          ? { ok: true, text: async () => "<html>nginx</html>" }
          : { ok: true, text: async () => "SERVER_CONTROL_HEALTH_OK" };
    },
  });
  assert.equal(result, true);
  assert.equal(calls, 3);
  assert.equal(seen[0][0], "https://example.com/_control-health/check");
  assert(!JSON.stringify(seen).includes("x-control-token"));
  assert.equal(await waitForReachable("https://example.com", "/probe", {
    attempts: 1,
    fetchImpl: async () => ({ ok: true, text: async () => "tunnel reminder" }),
  }), false);
});

test("يوجد مزوّد عام واحد فقط: Cloudflare Quick Tunnel", () => {
  assert.match(tunnel, /cloudflare-quick-tunnel/);
  assert.match(tunnel, /trycloudflare/);
  assert.doesNotMatch(tunnel, /tunnelmole|localtunnel|loca\.lt|tunnel-tm-runner/);
  assert.doesNotMatch(index, /__STABLE_BASE__|stable-link|ENABLE_TUNNEL|WEBAPP_URL|PUBLIC_URL/);
  assert.doesNotMatch(auth, /process\.env\.(WEBAPP_URL|PUBLIC_URL)|__STABLE_BASE__/);
});

test("لا يُعلن الرابط قبل فحص HTTPS الحقيقي ويُزال عند سقوط النفق", () => {
  assert.match(tunnel, /async function probeTunnel/);
  assert.match(tunnel, /await verifyUntilReady\(url/);
  assert.match(tunnel, /globalThis\.__FW_PUBLIC_TRUSTED = true/);
  assert.match(tunnel, /clearPublicLink\(\)/);
  assert.match(tunnel, /scheduleRetry/);
  assert.match(tunnel, /healthTimer = setInterval/);
  assert.match(tunnel, /MAX_RECREATES_PER_HOUR/);
});

test("التشغيل تلقائي ولا يحتاج ENABLE_TUNNEL أو حارس لوحة إضافياً", () => {
  assert.match(index, /import\("\.\/tunnel\.mjs"\)/);
  assert.match(index, /return t\.startTunnel\(port, logger\)/);
  assert.doesNotMatch(index, /PANEL-KEEPALIVE/);
  assert.doesNotMatch(index, /process\.env\.ENABLE_TUNNEL/);
});

test("المسار العام للوحة السيرفر هو /srv و /sc فوق النفق الموحد", () => {
  assert.match(index, /webappBaseUrl\(\)/);
  assert.match(index, /__PANEL_ENTRY__/);
  assert.match(launcher, /localOnly: true/);
  assert.match(serverControl, /const url=null/);
  assert.doesNotMatch(serverControl, /http:\/\/127\.0\.0\.1:\$\{port\}/);
});
