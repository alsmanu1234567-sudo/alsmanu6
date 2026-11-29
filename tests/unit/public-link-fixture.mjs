export const TEST_PUBLIC_URL = "https://test123.trycloudflare.com";
export function enableTestPublicLink(url = TEST_PUBLIC_URL) {
  globalThis.__FW_PUBLIC_URL = url;
  globalThis.__FW_PUBLIC_TRUSTED = true;
  globalThis.__FW_TUNNEL_PROVIDER = "cloudflare-quick-tunnel";
  return url;
}
export function disableTestPublicLink() {
  delete globalThis.__FW_PUBLIC_URL;
  delete globalThis.__FW_PUBLIC_TRUSTED;
  delete globalThis.__FW_TUNNEL_PROVIDER;
}
