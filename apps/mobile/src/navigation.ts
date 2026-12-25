export type Destination =
  | { kind: "app" }
  | { kind: "google"; next: string }
  | { kind: "browser"; url: string }
  | { kind: "system"; url: string }
  | { kind: "blocked" };

const SYSTEM_SCHEMES = new Set(["mailto:", "tel:", "sms:"]);

/** The `next` path of the sign-in page the user is on, so sign-in returns to where they were going. */
function nextOf(pageUrl: string): string {
  try {
    const next = new URL(pageUrl).searchParams.get("next");
    return next !== null && /^\/(?![/\\])/.test(next) ? next : "/";
  } catch {
    return "/";
  }
}

/** Decides where a page load in the web view goes. Only the chosen server is ever shown inside the app. */
export function destinationOf(url: string, origin: string, pageUrl: string): Destination {
  if (url === "about:blank" || url === "about:srcdoc") return { kind: "app" };
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return { kind: "blocked" };
  }
  if (SYSTEM_SCHEMES.has(target.protocol)) return { kind: "system", url };
  if (target.protocol !== "https:" && target.protocol !== "http:") return { kind: "blocked" };
  if (`${target.protocol}//${target.host}` === origin) return { kind: "app" };
  // Google refuses to sign in inside an app's web view, so this starts the browser sign-in instead.
  if (target.protocol === "https:" && target.host === "accounts.google.com") return { kind: "google", next: nextOf(pageUrl) };
  return { kind: "browser", url };
}

export function isSignInPage(pageUrl: string, origin: string): boolean {
  return pageUrl.startsWith(`${origin}/sign-in`);
}
