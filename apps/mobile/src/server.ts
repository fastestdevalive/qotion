export interface ServerInfo {
  /** The server can hand a browser sign-in over to this app. */
  appSignIn: boolean;
}

export class ServerError extends Error {}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

const TIMEOUT_MS = 10_000;

/** Checks that a Qotion server answers at this address. */
export async function fetchServerInfo(origin: string): Promise<ServerInfo> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let body: unknown;
  try {
    const res = await fetch(`${origin}/api/v1/meta`, { signal: abort.signal });
    body = await res.json().catch(() => null);
  } catch {
    throw new ServerError("Couldn't reach this address. Check it, and that this phone can open it in a browser.");
  } finally {
    clearTimeout(timer);
  }
  const serverVersion = field(body, "serverVersion");
  const capabilities = field(body, "capabilities");
  if (typeof serverVersion !== "string" || typeof capabilities !== "object" || capabilities === null) {
    throw new ServerError("Something answered at this address, but it isn't a Qotion server.");
  }
  return { appSignIn: field(capabilities, "appSignIn") === true };
}
