// Scripts the app runs in the page, and the messages they send back.

export type PageMessage =
  | { type: "theme"; color: string }
  | { type: "change-server" }
  | { type: "signed-in" }
  | { type: "sign-in-failed"; message: string }
  | { type: "file"; name: string; base64: string }
  | { type: "file-failed" };

/** The text fields of a message; anything else reads as absent. */
function readFields(raw: string): Map<string, string> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return new Map();
  }
  if (typeof data !== "object" || data === null) return new Map();
  return new Map(Object.entries(data).flatMap(([key, value]) => (typeof value === "string" ? [[key, value]] : [])));
}

function parseTheme(color: string | undefined): PageMessage | null {
  return color !== undefined && /^#[0-9a-f]{6}$/i.test(color) ? { type: "theme", color } : null;
}

export function parsePageMessage(raw: string): PageMessage | null {
  const fields = readFields(raw);
  const type = fields.get("type");
  switch (type) {
    case "theme":
      return parseTheme(fields.get("color"));
    case "sign-in-failed":
      return { type, message: fields.get("message") ?? "Sign-in failed. Please try again." };
    case "file": {
      const name = fields.get("name");
      const base64 = fields.get("base64");
      return name === undefined || base64 === undefined ? null : { type, name, base64 };
    }
    case "change-server":
    case "signed-in":
    case "file-failed":
      return { type };
    default:
      return null;
  }
}

/** Safe inside a script: `<` and the two line separators JSON allows but older engines reject are escaped. */
function literal(value: unknown): string {
  return JSON.stringify(value).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** iOS 16 has no `URL.canParse`, which the page uses when text is pasted. */
export const URL_SUPPORT = `if (!URL.canParse) URL.canParse = function (url, base) { try { new URL(url, base); return true; } catch (e) { return false; } }; true;`;

/** Reports the page's background colour, so the status bar and the area around the page match it. */
export const WATCH_THEME = `(function () {
  var last = "";
  function report() {
    var meta = document.querySelector('meta[name="theme-color"]');
    var color = meta ? meta.getAttribute("content") : "";
    if (!color || color === last) return;
    last = color;
    window.ReactNativeWebView.postMessage(JSON.stringify({ type: "theme", color: color }));
  }
  report();
  new MutationObserver(report).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["content", "data-theme"] });
})(); true;`;

/** Trades the browser's code for a session. Runs in the page so the cookie lands in the web view's own jar. */
export function redeemScript(input: { code: string; codeVerifier: string; next: string }): string {
  const { code, codeVerifier, next } = input;
  return `(function () {
  function send(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
  fetch("/api/v1/accounts/app", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(${literal({ code, codeVerifier })})
  }).then(function (res) {
    if (res.ok) {
      send({ type: "signed-in" });
      location.replace("/sign-in/done?next=" + encodeURIComponent(${literal(next)}));
      return;
    }
    return res.json().then(function (body) { send({ type: "sign-in-failed", message: body.error && body.error.message }); });
  }).catch(function () { send({ type: "sign-in-failed" }); });
})(); true;`;
}

/** Downloads a file with the page's session and hands it to the app, which opens the share sheet. */
export function downloadScript(url: string): string {
  return `(function () {
  function send(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
  fetch(${literal(url)}).then(function (res) {
    if (!res.ok) throw new Error("download failed");
    var header = res.headers.get("content-disposition") || "";
    var star = /filename\\*=UTF-8''([^;]+)/i.exec(header);
    var plain = /filename="([^"]+)"/i.exec(header);
    var name = star ? decodeURIComponent(star[1]) : plain ? plain[1] : "file";
    return res.blob().then(function (blob) {
      var reader = new FileReader();
      reader.onload = function () { send({ type: "file", name: name, base64: String(reader.result).split(",")[1] || "" }); };
      reader.onerror = function () { send({ type: "file-failed" }); };
      reader.readAsDataURL(blob);
    });
  }).catch(function () { send({ type: "file-failed" }); });
})(); true;`;
}

/** A name that is safe as a file name on the phone. */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what this removes
  const cleaned = name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").trim();
  return cleaned.slice(-120) || "file";
}

/** True when text on this background should be light. */
export function isDarkColor(color: string): boolean {
  const value = Number.parseInt(color.slice(1), 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}
