// server-control/tunnel.mjs
// الخدمة المستقلة لا تنشئ رابطاً عاماً منفصلاً. /srv و /sc يُقدّمان
// من عملية البوت فوق رابط Cloudflare Quick Tunnel الموحّد.
// يحتفظ الملف بواجهة الإيقاف حتى تُنظَّف أي نسخة قديمة بأمان.
let stopped = false;
let startAttempts = 0;

export function stopTunnel() {
  stopped = true;
  try {
    globalThis.__FW_PUBLIC_URL = null;
    globalThis.__FW_PUBLIC_TRUSTED = false;
    globalThis.__FW_TUNNEL_PROVIDER = null;
  } catch {}
}
export function tunnelUrl() { return null; }
export function tunnelProvider() { return null; }
export function tunnelPassword() { return null; }
export async function startTunnel() {
  startAttempts += 1;
  return null;
}
export function tunnelStartAttempts() { return startAttempts; }

try {
  process.once("exit", () => stopTunnel());
  process.once("SIGTERM", () => { stopTunnel(); process.exit(0); });
  process.once("SIGINT", () => { stopTunnel(); process.exit(0); });
} catch {}
