import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const patchModule = await import(join(repo, "bootstrap", "pairing-lifecycle.mjs"));

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "pairing-self-heal-"));
  mkdirSync(join(dir, "dist", "lib"), { recursive: true });
  for (const rel of ["dist/my-msgs.mjs", "dist/my-msgs-web.mjs", "dist/index.mjs"]) {
    copyFileSync(join(repo, rel), join(dir, rel));
  }
  copyFileSync(join(repo, "dist", "lib", "pairing-code.mjs"), join(dir, "dist", "lib", "pairing-code.mjs"));
  return dir;
}

function checkSyntax(path) {
  execFileSync(process.execPath, ["--check", path], { stdio: "pipe" });
}

test("التطبيق المتكرر لـ pairing lifecycle مستقر (idempotent)", () => {
  const dir = makeFixture();
  try {
    patchModule.applyPairingLifecyclePatch(dir);
    const first = readFileSync(join(dir, "dist", "my-msgs.mjs"), "utf8");
    const firstIndex = readFileSync(join(dir, "dist", "index.mjs"), "utf8");
    for (let i = 0; i < 3; i++) patchModule.applyPairingLifecyclePatch(dir);
    assert.equal(readFileSync(join(dir, "dist", "my-msgs.mjs"), "utf8"), first, "my-msgs.mjs تغيّر عند التطبيق المتكرر");
    assert.equal(readFileSync(join(dir, "dist", "index.mjs"), "utf8"), firstIndex, "index.mjs تغيّر عند التطبيق المتكرر");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("الترقيع لا يبتلع دوالاً مجاورة في my-msgs", () => {
  const dir = makeFixture();
  try {
    patchModule.applyPairingLifecyclePatch(dir);
    const src = readFileSync(join(dir, "dist", "my-msgs.mjs"), "utf8");
    for (const symbol of [
      "export function saveMyMsgsSettingsForNumber",
      "function commandValue",
      "export function normalizeWhatsAppPairingCode",
      "export function displayWhatsAppPairingCode",
    ]) {
      assert.ok(src.includes(symbol), `فُقد ${symbol} بعد الترقيع`);
    }
    assert.ok(src.includes("./lib/pairing-code.mjs"), "helper الكود الرسمي غير مربوط");
    assert.doesNotThrow(() => checkSyntax(join(dir, "dist", "my-msgs.mjs")));
    assert.doesNotThrow(() => checkSyntax(join(dir, "dist", "my-msgs.mjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("تيليجرام والويب يشتركان في startPairingSession", () => {
  const index = readFileSync(join(repo, "dist", "index.mjs"), "utf8");
  const web = readFileSync(join(repo, "dist", "my-msgs-web.mjs"), "utf8");
  assert.match(index, /_mmMod\.setDeps\(\{[^}]*startPairingSession/);
  assert.match(index, /createMyMsgsWebService\(\{[^}]*startPairingSession/);
  assert.match(web, /startPairingSession\(String\(uid\),String\(uid\),number\)/);
});

test("إشارة الجاهزية في الباندل هي أول حدث qr مع احتياط WebSocket", () => {
  const index = readFileSync(join(repo, "dist", "index.mjs"), "utf8");
  assert.ok(index.includes('_pairingTiming(sessKey, "handshake-signal"'));
  assert.ok(index.includes("PAIRING_QR_TRIGGER_MS"));
  assert.ok(!index.includes("إشارة جاهزية الاقتران"), "بقيت مهلة qr المهبِلة القديمة");
  assert.ok(index.includes("function waitForOfficialSocketOpen"));
  assert.ok(index.includes("_waitPairingReadyFloor(startedAt, _PAIRING_READY_FLOOR_MS)"));
  assert.match(index, /const _PAIRING_READY_FLOOR_MS = \(\(\) => \{[\s\S]*?\? raw : 0/);
  assert.ok(index.includes('"[PAIRING-TIMING]"'), "لا توجد قياسات زمنية للمراحل");
  assert.ok(index.includes("const requestOfficialPairingCodeSafe = _requestPairingCodeSafe;"));
});

test("باندل حيّ يحمل marker لا يُترك ناقصاً بعد الترقيع", () => {
  const dir = makeFixture();
  const index = readFileSync(join(dir, "dist", "index.mjs"), "utf8");
  const legacyReady = [
    "      // [PAIRING-READY-FIX] كأسمانو5 الذي نجح على نفس السيرفر: لا طلب للكود إلا بعد",
    "      await Promise.race([_pairReady, new Promise((r) => setTimeout(r, 20e3))]);",
    "      {",
    "        try {",
    '          logger.info({ signal: "floor" }, "[PAIRING-READY] إشارة جاهزية الاقتران");',
    "        } catch { }",
    "      }",
  ].join("\n");
  const degraded = index
    .replace(
      / {6}\/\/ \[PAIRING-QR-TRIGGER\][\s\S]*?(?= {6}if \(sessions\.get\(sessKey\)\?\.cancelled\) return;)/,
      legacyReady + "\n",
    )
    .replace(/_mmMod\.setDeps\(\{ startPairingSession,/, "_mmMod.setDeps({")
    .replace("DEVELOPER_ID, startPairingSession });", "DEVELOPER_ID });");
  assert.notEqual(degraded, index, "تعذر تحضير باندل ناقص للاختبار");
  try {
    writeFileSync(join(dir, "dist", "index.mjs"), degraded);
    const result = patchModule.applyPairingLifecyclePatch(dir);
    const repaired = readFileSync(join(dir, "dist", "index.mjs"), "utf8");
    assert.equal(result.changed, true, "لم يُبلّغ الترقيع عن أي تغيير");
    assert.ok(repaired.includes("const socketReady = await _waitSocketOpen(sessKey, sock, 5e3);"));
    assert.match(repaired, /_mmMod\.setDeps\(\{[^}]*startPairingSession/);
    assert.doesNotThrow(() => checkSyntax(join(dir, "dist", "index.mjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("الكود الرسمي يُحفظ ويُعرض كما هو دون تنسيق", () => {
  const helperPath = join(repo, "dist", "lib", "pairing-code.mjs");
  assert.ok(existsSync(helperPath));
  const src = readFileSync(helperPath, "utf8");
  assert.ok(!/toUpperCase\(\)/.test(src), "الـ helper يغيّر حالة الأحرف");
  assert.ok(!/slice\(0, 4\)/.test(src), "الـ helper يضيف شرطة");
  const index = readFileSync(join(repo, "dist", "index.mjs"), "utf8");
  assert.ok(!index.includes('code.match(/.{1,4}/g)?.join("-")'), "ما زال الباندل ينسّق الكود بشرطة");
});
