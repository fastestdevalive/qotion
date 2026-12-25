export type AddressResult = { ok: true; origin: string } | { ok: false; message: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

const refuse = (message: string): AddressResult => ({ ok: false, message });

/** Adds the scheme people leave out: https, or http for this device itself. */
function withScheme(text: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  const host = /^[^:/]*/.exec(text)?.[0].toLowerCase() ?? "";
  return `${LOCAL_HOSTS.has(host) ? "http" : "https"}://${text}`;
}

function parseUrl(text: string): URL | null {
  try {
    return new URL(withScheme(text));
  } catch {
    return null;
  }
}

/** Turns what the user typed into a server origin. Plain http only works for this device itself. */
export function parseAddress(input: string): AddressResult {
  const text = input.trim();
  if (text === "") return refuse("Enter your server's address.");
  const url = parseUrl(text);
  if (url === null) return refuse("That doesn't look like a web address.");
  if (!["https:", "http:"].includes(url.protocol)) return refuse("The address must start with https://.");
  if (url.username !== "" || url.password !== "") return refuse("Leave the user name and password out of the address.");
  if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname)) {
    return refuse("Qotion needs an https:// address on phones. Tailscale can give your server one.");
  }
  return { ok: true, origin: `${url.protocol}//${url.host}` };
}
