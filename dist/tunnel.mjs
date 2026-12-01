// tunnel.mjs — المصدر الوحيد للرابط العام
// Cloudflare Quick Tunnel مجاني، HTTPS، بلا حساب وبلا إعداد يدوي.
// لا نستخدم منافذ الاستضافة أو IP:PORT أو مزوداً احتياطياً آخر كرابط للمستخدم.
import { chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN_DIR = join(HERE, "..", "data", "bin");
const BIN_PATH = join(BIN_DIR, "cloudflared");
const PROVIDER = "cloudflare-quick-tunnel";
const URL_RE = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i;
// Slow/shared hosts can take a while to establish the first edge connection.
// Retry sooner than the old ten-minute silence, while keeping health checks rare.
const RETRY_MS = 60 * 1000;
const HEALTH_MS = 3 * 60 * 1000;
const VERIFY_MS = 75 * 1000;
const START_TIMEOUT_MS = 120 * 1000;
const MAX_RECREATES_PER_HOUR = 3;

let currentUrl = null;
let currentProvider = null;
let cloudflared = null;
let starting = false;
let stopped = false;
let retryTimer = null;
let healthTimer = null;
let healthBusy = false;
let healthFails = 0;
let recreateAt = [];
let lastFailAt = 0;
let urlHook = null;
let failHook = null;
let lastNotifiedUrl = null;
let lastArgs = null;

// لا نرث رابطاً وضعته وحدة قديمة أو إعداداً خارجياً.
try {
  globalThis.__FW_PUBLIC_URL = null;
  globalThis.__FW_PUBLIC_TRUSTED = false;
  globalThis.__FW_TUNNEL_PROVIDER = null;
} catch {}

export function setTunnelUrlHook(fn) { urlHook = typeof fn === "function" ? fn : null; }
export function setTunnelFailHook(fn) { failHook = typeof fn === "function" ? fn : null; }
export function tunnelUrl() { return currentUrl; }
export function tunnelProvider() { return currentProvider; }
export function tunnelPassword() { return null; }
export function tunnelHealth() {
  return { url: currentUrl, provider: currentProvider, fails: healthFails, verified: Boolean(currentUrl && globalThis.__FW_PUBLIC_TRUSTED === true) };
}

function logOf(logger) {
  return (message) => {
    try {
      if (typeof logger === "function") logger(message);
      else if (logger?.info) {
        const text = String(message || "");
        // The bot defaults to pino's warn level to keep hosting logs small.
        // Surface tunnel failures at warn so a missing public link is diagnosable
        // without requiring the owner to change Orihost's LOG_LEVEL setting.
        if (/تعذر|فشل|لا يوجد|توقف|غير قابل|خطأ|error|failed|exited/i.test(text)) logger.warn?.(text);
        else logger.info(text);
      } else console.log(message);
    } catch {}
  };
}

function clearPublicLink() {
  currentUrl = null;
  currentProvider = null;
  healthFails = 0;
  lastNotifiedUrl = null;
  try {
    globalThis.__FW_PUBLIC_URL = null;
    globalThis.__FW_PUBLIC_TRUSTED = false;
    globalThis.__FW_TUNNEL_PROVIDER = null;
  } catch {}
}

function validProviderUrl(value) {
  const raw = String(value || "").trim().replace(/\/+$/, "");
  if (!URL_RE.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function retryDelay() {
  return Math.max(5_000, Math.min(RETRY_MS, 5_000 * 2 ** Math.min(7, recreateAt.length)));
}

function scheduleRetry(port, logger, onUrl, delay = RETRY_MS) {
  if (stopped || retryTimer || currentUrl) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!stopped && !currentUrl) startTunnel(port, logger, onUrl).catch(() => {});
  }, Math.max(5_000, delay));
  retryTimer.unref?.();
}

function notifyFailure(reason, logger) {
  const now = Date.now();
  if (!failHook || now - lastFailAt < 30 * 60 * 1000) return;
  lastFailAt = now;
  Promise.resolve().then(() => failHook(reason)).catch(() => {});
  logOf(logger)("[PUBLIC-LINK] لا يوجد رابط HTTPS موثّق الآن؛ لن يُرسل رابط محلي أو قديم");
}

function markRecreate() {
  const now = Date.now();
  recreateAt = recreateAt.filter((at) => now - at < 60 * 60 * 1000);
  if (recreateAt.length >= MAX_RECREATES_PER_HOUR) return false;
  recreateAt.push(now);
  return true;
}

const MIN_BINARY_BYTES = 10_000_000;

function executableCloudflared(candidate, log) {
  const file = String(candidate || "").trim();
  if (!file) return null;
  try {
    if (!existsSync(file) || !statSync(file).isFile() || statSync(file).size <= MIN_BINARY_BYTES) return null;
    try { chmodSync(file, 0o755); } catch {}
    try {
      if ((statSync(file).mode & 0o111) !== 0) return file;
    } catch {}

    // Some hosts check out tracked binaries as 0644 or mount the repository
    // read-only. Copying to /tmp gives spawn a writable executable path without
    // changing the public-link policy or requiring a package installation.
    const runtime = join(process.env.TMPDIR || "/tmp", `cloudflared-${process.pid}`);
    if (runtime !== file) {
      copyFileSync(file, runtime);
      chmodSync(runtime, 0o755);
      if ((statSync(runtime).mode & 0o111) !== 0) return runtime;
    }
  } catch (error) {
    try { log(`[PUBLIC-LINK] تعذر تجهيز cloudflared من ${file}: ${error?.message || error}`); } catch {}
  }
  return null;
}

async function ensureCloudflared(log) {
  const candidates = [
    process.env.CLOUDFLARED_PATH,
    BIN_PATH,
    process.env.BOT_SERVER_CONTROL_DIR ? join(process.env.BOT_SERVER_CONTROL_DIR, "bin", "cloudflared") : "",
    process.env.BOT_SERVER_CONTROL_DIR ? join(process.env.BOT_SERVER_CONTROL_DIR, "cloudflared") : "",
    join(HERE, "..", "bin", "cloudflared"),
    "/usr/local/bin/cloudflared",
    "/usr/bin/cloudflared",
  ].filter(Boolean);
  for (const candidate of candidates) {
    const executable = executableCloudflared(candidate, log);
    if (executable) return executable;
  }

  mkdirSync(BIN_DIR, { recursive: true, mode: 0o700 });
  const asset = process.arch === "x64" ? "cloudflared-linux-amd64"
    : process.arch === "arm64" ? "cloudflared-linux-arm64"
    : process.arch === "arm" ? "cloudflared-linux-arm"
    : process.arch === "ia32" ? "cloudflared-linux-386"
    : null;
  if (!asset) throw Error(`معمارية غير مدعومة لمزوّد ${PROVIDER}`);
  const response = await fetch(`https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`, {
    redirect: "follow",
    signal: AbortSignal.timeout(120_000),
    headers: { "user-agent": "whatsapp-bot-pro/public-link" },
  });
  if (!response.ok || !response.body) throw Error(`تعذر تنزيل cloudflared (${response.status})`);
  const temporary = `${BIN_PATH}.tmp-${process.pid}`;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { mode: 0o700 }));
    renameSync(temporary, BIN_PATH);
    const executable = executableCloudflared(BIN_PATH, log);
    if (!executable) throw Error("ملف cloudflared الناتج غير قابل للتنفيذ");
    log(`[PUBLIC-LINK] تم تجهيز ${PROVIDER} مرة واحدة`);
    return executable;
  } catch (error) {
    try { unlinkSync(temporary); } catch {}
    throw error;
  }
}

async function probeTunnel(base, timeoutMs = 15_000) {
  const safeBase = validProviderUrl(base);
  if (!safeBase) return false;
  try {
    const response = await fetch(`${safeBase}/healthz`, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "whatsapp-bot-pro/public-link-check" },
    });
    if (!response.ok) return false;
    const body = await response.json().catch(() => null);
    return body?.ok === true;
  } catch {
    return false;
  }
}

async function verifyUntilReady(base, deadline) {
  while (Date.now() < deadline) {
    if (await probeTunnel(base, Math.min(8_000, Math.max(1_000, deadline - Date.now())))) return true;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  return false;
}

function spawnCloudflared(port, log) {
  return new Promise(async (resolve) => {
    let proc;
    try {
      const executable = await ensureCloudflared(log);
      // Keep the command compatible with current cloudflared builds. The
      // bundled build no longer accepts the old --protocol flag; its transport
      // negotiation is automatic. IPv4 avoids a common container IPv6 failure.
      proc = spawn(executable, [
        "tunnel", "--no-autoupdate", "--edge-ip-version", "4",
        "--url", `http://127.0.0.1:${port}`,
      ], {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, TUNNEL_ORIGIN_CERT: "" },
      });
    } catch (error) {
      log(`[PUBLIC-LINK] تعذر تشغيل ${PROVIDER}: ${error?.message || error}`);
      resolve(null);
      return;
    }

    let done = false;
    let candidate = null;
    let outputTail = "";
    let verifying = false;
    let timer;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!result) {
        try { proc.kill("SIGTERM"); } catch {}
      }
      resolve(result ? { url: result, proc } : null);
    };
    const verifyCandidate = async (url) => {
      if (verifying || done) return;
      verifying = true;
      const ok = await verifyUntilReady(url, Date.now() + VERIFY_MS);
      if (ok) finish(url);
      else {
        verifying = false;
        if (!done) finish(null);
      }
    };
    const onData = (chunk) => {
      const text = chunk.toString();
      outputTail = `${outputTail}${text}`.slice(-12_000);
      const match = outputTail.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      const url = validProviderUrl(match?.[0]);
      if (url && !candidate) {
        candidate = url;
        void verifyCandidate(url);
      }
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.once("error", (error) => {
      log(`[PUBLIC-LINK] تعذر تشغيل cloudflared: ${error?.message || error}`);
      finish(null);
    });
    proc.once("exit", (code, signal) => {
      if (!done) {
        const detail = outputTail.trim().split(/\r?\n/).slice(-2).join(" ").slice(0, 500);
        log(`[PUBLIC-LINK] cloudflared توقف قبل جاهزية الرابط (code=${code ?? "?"}, signal=${signal || "?"})${detail ? `: ${detail}` : ""}`);
      }
      finish(null);
    });
    timer = setTimeout(() => finish(null), START_TIMEOUT_MS);
    timer.unref?.();
  });
}

function attachProcess(proc, port, logger, onUrl) {
  cloudflared = proc;
  proc.once("exit", () => {
    if (cloudflared !== proc) return;
    cloudflared = null;
    if (stopped) return;
    clearPublicLink();
    logOf(logger)("[PUBLIC-LINK] النفق انتهى؛ أُزيل الرابط القديم وستتم محاولة التجديد تلقائياً");
    scheduleRetry(port, logger, onUrl, retryDelay());
  });
}

function publishVerified(url, proc, logger, onUrl) {
  const safe = validProviderUrl(url);
  if (!safe || !proc) return null;
  currentUrl = safe;
  currentProvider = PROVIDER;
  healthFails = 0;
  lastFailAt = 0;
  try {
    globalThis.__FW_PUBLIC_URL = safe;
    globalThis.__FW_PUBLIC_TRUSTED = true;
    globalThis.__FW_TUNNEL_PROVIDER = PROVIDER;
  } catch {}
  logOf(logger)(`[PUBLIC-LINK] رابط HTTPS موثّق وجاهز (${PROVIDER})`);
  try { onUrl?.(safe, PROVIDER); } catch {}
  try {
    if (urlHook && safe !== lastNotifiedUrl) {
      lastNotifiedUrl = safe;
      Promise.resolve().then(() => urlHook(safe, PROVIDER)).catch(() => {});
    }
  } catch {}
  return safe;
}

function startHealthWatch() {
  if (healthTimer) return;
  healthTimer = setInterval(async () => {
    if (healthBusy || stopped || !currentUrl) return;
    healthBusy = true;
    try {
      if (await probeTunnel(currentUrl, 10_000)) {
        healthFails = 0;
        return;
      }
      healthFails += 1;
      if (healthFails < 2) return;
      const old = cloudflared;
      clearPublicLink();
      if (old) {
        try { old.kill("SIGTERM"); } catch {}
      }
      if (markRecreate()) scheduleRetry(lastArgs?.port, lastArgs?.logger, lastArgs?.onUrl, 5_000);
      else scheduleRetry(lastArgs?.port, lastArgs?.logger, lastArgs?.onUrl, RETRY_MS);
    } finally {
      healthBusy = false;
    }
  }, HEALTH_MS);
  healthTimer.unref?.();
}

export function stopTunnel() {
  stopped = true;
  starting = false;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (healthTimer) { clearInterval(healthTimer); healthTimer = null; }
  try { cloudflared?.kill("SIGTERM"); } catch {}
  cloudflared = null;
  clearPublicLink();
}

try {
  process.once("exit", stopTunnel);
  process.once("SIGTERM", () => { stopTunnel(); process.exit(0); });
  process.once("SIGINT", () => { stopTunnel(); process.exit(0); });
} catch {}

export async function startTunnel(port, logger, onUrl) {
  if (process.env.DISABLE_TUNNEL === "1") {
    stopTunnel();
    logOf(logger)("[PUBLIC-LINK] أُوقف مزوّد الرابط يدوياً؛ لن يُستخدم رابط محلي");
    return null;
  }
  if (!Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) return null;
  if (stopped) stopped = false;
  if (currentUrl) return currentUrl;
  if (starting) return null;
  starting = true;
  lastArgs = { port: Number(port), logger, onUrl };
  const log = logOf(logger);
  startHealthWatch();
  try {
    log(`[PUBLIC-LINK] إنشاء رابط HTTPS تلقائياً عبر ${PROVIDER}...`);
    const result = await spawnCloudflared(Number(port), log);
    if (!result) {
      clearPublicLink();
      notifyFailure("unavailable", logger);
      scheduleRetry(Number(port), logger, onUrl);
      return null;
    }
    attachProcess(result.proc, Number(port), logger, onUrl);
    return publishVerified(result.url, result.proc, logger, onUrl);
  } catch (error) {
    clearPublicLink();
    log(`[PUBLIC-LINK] فشل الإنشاء: ${error?.message || error}`);
    notifyFailure("unavailable", logger);
    scheduleRetry(Number(port), logger, onUrl);
    return null;
  } finally {
    starting = false;
  }
}

export const _test = Object.freeze({ validProviderUrl, probeTunnel });
