// tests/unit/webapp-url.test.mjs — سياسة الرابط العام الموحد
import test from "node:test";
import assert from "node:assert/strict";
import { webappUrlFor, webappBaseUrl, tokenForUser, publicUrlFor, tunnelEnabled } from "../../dist/webapp-auth.mjs";

const UID = "7428421245";
const ENV_KEYS = [
  "WEBAPP_URL", "PUBLIC_URL", "RENDER_EXTERNAL_URL", "RAILWAY_PUBLIC_DOMAIN",
  "RAILWAY_STATIC_URL", "KOYEB_PUBLIC_DOMAIN", "FLY_APP_NAME", "VERCEL_URL",
  "HEROKU_APP_NAME", "ENABLE_TUNNEL", "DISABLE_TUNNEL",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function clear() {
  for (const key of ENV_KEYS) delete process.env[key];
  delete globalThis.__FW_PUBLIC_URL;
  delete globalThis.__FW_PUBLIC_TRUSTED;
  delete globalThis.__FW_TUNNEL_PROVIDER;
}
function verified(url = "https://abc123.trycloudflare.com") {
  globalThis.__FW_PUBLIC_URL = url;
  globalThis.__FW_PUBLIC_TRUSTED = true;
  globalThis.__FW_TUNNEL_PROVIDER = "cloudflare-quick-tunnel";
}

test.after(() => {
  clear();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("لا يوجد fallback من البيئة أو من منفذ محلي", () => {
  clear();
  process.env.WEBAPP_URL = "https://manual.example.com";
  process.env.PUBLIC_URL = "http://127.0.0.1:5000";
  assert.equal(tunnelEnabled(), true);
  assert.equal(webappBaseUrl(), null);
  assert.equal(webappUrlFor(UID), null);
});

test("الرابط الموثّق من Cloudflare هو الأساس الوحيد لكل الصفحات", () => {
  clear();
  verified();
  assert.equal(webappBaseUrl(), "https://abc123.trycloudflare.com");
  const web = webappUrlFor(UID);
  assert.match(web, /^https:\/\/abc123\.trycloudflare\.com\/webapp\?token=/);
  assert.ok(web.includes(tokenForUser(UID)));
  assert.equal(publicUrlFor("/dev"), "https://abc123.trycloudflare.com/dev");
  assert.equal(publicUrlFor("srv?k=x"), "https://abc123.trycloudflare.com/srv?k=x");
  assert.equal(publicUrlFor("/webapp", "tok"), "https://abc123.trycloudflare.com/webapp?token=tok");
});

test("أي IP أو منفذ خام أو مزوّد آخر يُرفض حتى لو عُلّم الرابط موثوقاً", () => {
  for (const url of [
    "http://127.0.0.1:5000",
    "https://127.0.0.1:5000",
    "https://92.118.206.4:30242",
    "https://localhost:5000",
    "https://manual.example.com",
    "https://abc123.trycloudflare.com:443",
    "https://abc123.trycloudflare.com/path",
    "https://user:pass@abc123.trycloudflare.com",
  ]) {
    clear();
    verified(url);
    assert.equal(webappBaseUrl(), null, url);
    assert.equal(webappUrlFor(UID), null, url);
  }
});

test("لا يُستخدم الرابط قبل نجاح الفحص أو بعد سقوطه", () => {
  clear();
  globalThis.__FW_PUBLIC_URL = "https://abc123.trycloudflare.com";
  globalThis.__FW_PUBLIC_TRUSTED = false;
  assert.equal(webappBaseUrl(), null);
  assert.equal(publicUrlFor("/dev"), null);
  verified();
  assert.ok(webappUrlFor(UID));
  globalThis.__FW_PUBLIC_TRUSTED = false;
  assert.equal(webappUrlFor(UID), null);
});

test("لا يمكن تمرير رابط خارجي كمسار إلى publicUrlFor", () => {
  clear();
  verified();
  assert.equal(publicUrlFor("https://evil.example/"), null);
  assert.equal(publicUrlFor("//evil.example/"), null);
});

test("إيقاف المزوّد هو حالة fail-closed فقط", () => {
  clear();
  process.env.ENABLE_TUNNEL = "0";
  assert.equal(tunnelEnabled(), true);
  process.env.DISABLE_TUNNEL = "1";
  assert.equal(tunnelEnabled(), false);
  assert.equal(webappBaseUrl(), null);
});
