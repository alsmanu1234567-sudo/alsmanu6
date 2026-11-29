// tests/unit/webapp-url.test.mjs — رابط عام خفيف موحّد لكل الويب آب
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

const clear = () => {
  for (const key of ENV_KEYS) delete process.env[key];
  delete globalThis.__STABLE_BASE__;
  delete globalThis.__FW_PUBLIC_URL;
  delete globalThis.__FW_PUBLIC_TRUSTED;
  delete globalThis.__PUBLIC_LINK_KIND__;
};

test.after(() => {
  clear();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("الوضع الافتراضي لا يستخدم النفق ويجعل الرابط الثابت أولوية", () => {
  clear();
  globalThis.__FW_PUBLIC_URL = "https://old-tunnel.example";
  globalThis.__FW_PUBLIC_TRUSTED = true;
  globalThis.__STABLE_BASE__ = "http://92.118.206.4:30242";

  assert.equal(tunnelEnabled(), false);
  assert.equal(webappBaseUrl(), "http://92.118.206.4:30242");
  const url = webappUrlFor(UID);
  assert.match(url, /^http:\/\/92\.118\.206\.4:30242\/webapp\?token=/);
  assert.ok(url.includes(tokenForUser(UID)));
});

test("رابط الاستضافة المضبوط يسبق الرابط الثابت", () => {
  clear();
  process.env.WEBAPP_URL = "https://bot.example.com/";
  globalThis.__STABLE_BASE__ = "http://92.118.206.4:30242";
  assert.equal(webappBaseUrl(), "https://bot.example.com");
  assert.match(webappUrlFor(UID), /^https:\/\/bot\.example\.com\/webapp\?token=/);
});

test("النفق لا يعود إلا مع ENABLE_TUNNEL=1 وبلا رابط ثابت", () => {
  clear();
  process.env.ENABLE_TUNNEL = "1";
  globalThis.__FW_PUBLIC_URL = "https://alsmanu6.loca.lt";
  globalThis.__FW_PUBLIC_TRUSTED = true;
  assert.equal(tunnelEnabled(), true);
  assert.equal(webappBaseUrl(), "https://alsmanu6.loca.lt");
  assert.match(webappUrlFor(UID), /^https:\/\/alsmanu6\.loca\.lt\/webapp\?token=/);
});

test("رابط ميت معلن من النفق لا ينتج رابطاً عند فشل التحقق", () => {
  clear();
  process.env.ENABLE_TUNNEL = "1";
  globalThis.__FW_PUBLIC_URL = "https://dead-tunnel.example";
  globalThis.__FW_PUBLIC_TRUSTED = false;
  assert.equal(webappUrlFor(UID), null);
});

test("publicUrlFor يستخدم نفس الأساس الخفيف لكل الصفحات", () => {
  clear();
  globalThis.__STABLE_BASE__ = "http://92.118.206.4:30242";
  assert.equal(publicUrlFor("/dev"), "http://92.118.206.4:30242/dev");
  assert.equal(publicUrlFor("developer-console#x"), "http://92.118.206.4:30242/developer-console#x");
  assert.match(publicUrlFor("/webapp", "tok"), /\/webapp\?token=tok$/);
});

test("بلا أي رابط عام يعيد null بدل رابط مكسور", () => {
  clear();
  assert.equal(webappUrlFor(UID), null);
  assert.equal(webappBaseUrl(), null);
  assert.equal(publicUrlFor("/dev"), null);
});
