import { isIP } from "node:net";

// Exposure guard: TEST_AUTH sign-in mints sessions without a password, so it is only
// allowed on loopback. TEST_AUTH_TAILNET is a narrow, explicit dev-preview opt-in (see docs/ops/tailscale.md).

type NodeEnv = "development" | "test" | "production";

export function isLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === "127.0.0.1" || lower === "::1" || lower === "localhost";
}

export function isLocalAppUrl(appUrl: string): boolean {
  const hostname = new URL(appUrl).hostname.toLowerCase();
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** Browsers offer passkeys only on a host name, and only over https or on localhost */
export function supportsPasskeys(appUrl: string): boolean {
  const { protocol, hostname } = new URL(appUrl);
  if (isIP(hostname) !== 0 || hostname.startsWith("[")) return false;
  return protocol === "https:" || hostname.toLowerCase() === "localhost";
}

/** A single dotted-quad IPv4 inside Tailscale CGNAT 100.64.0.0/10 (100.64.0.0 - 100.127.255.255). */
export function isTailnetIPv4(host: string): boolean {
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split(".").map(Number);
  return a === 100 && b !== undefined && b >= 64 && b <= 127;
}

/** An http(s) app URL that other tailnet devices can reach: a tailnet IPv4 or a `*.ts.net` name. */
export function isTailnetAppUrl(appUrl: string): boolean {
  const url = new URL(appUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return isTailnetIPv4(url.hostname) || url.hostname.toLowerCase().endsWith(".ts.net");
}

function appUrlMatchesTailnetHost(appUrl: string, host: string): boolean {
  if (!isTailnetAppUrl(appUrl)) return false;
  const hostname = new URL(appUrl).hostname.toLowerCase();
  return hostname === host || hostname.endsWith(".ts.net");
}

/** True only when every condition of the tailnet preview opt-in holds. */
export function tailnetPreviewAllowed(opts: {
  rawNodeEnv: NodeEnv | undefined;
  host: string;
  appUrl: string;
  testAuthEnabled: boolean;
  tailnetFlag: boolean;
}): boolean {
  return (
    opts.tailnetFlag &&
    opts.testAuthEnabled &&
    opts.rawNodeEnv === "development" &&
    isTailnetIPv4(opts.host) &&
    appUrlMatchesTailnetHost(opts.appUrl, opts.host)
  );
}

/**
 * Production needs https. The one exception is an explicit local release (`LOCAL_RELEASE=1`, which compose sets
 * because it publishes the port on 127.0.0.1 only): then plain http on loopback is allowed, so a release build can
 * run on the machine that built it.
 */
function isProductionAppUrl(appUrl: string, localRelease: boolean): boolean {
  return new URL(appUrl).protocol === "https:" || (localRelease && isLocalAppUrl(appUrl));
}

export function validateExposure(opts: {
  nodeEnv: NodeEnv;
  rawNodeEnv: NodeEnv | undefined;
  host: string;
  appUrl: string;
  testAuthEnabled: boolean;
  tailnetFlag: boolean;
  localRelease: boolean;
  errors: Set<string>;
}): void {
  const { nodeEnv, host, appUrl, testAuthEnabled, errors } = opts;
  const production = nodeEnv === "production";
  if (production && !isProductionAppUrl(appUrl, opts.localRelease)) errors.add("APP_URL");
  const exposed = !isLoopbackHost(host) || !isLocalAppUrl(appUrl);
  if (exposed && tailnetPreviewAllowed(opts)) return;
  if (!production && exposed) errors.add("NODE_ENV");
  if (testAuthEnabled && (production || exposed)) {
    errors.add("TEST_AUTH");
    if (opts.tailnetFlag) errors.add("TEST_AUTH_TAILNET");
  }
}
