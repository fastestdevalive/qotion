import { UserId } from "@tn/core/contracts";
import { AppError } from "../../errors.ts";
import type { AuthUser } from "./port.ts";
import { normalizeRole } from "./session.ts";

export interface BaHandler {
  handler(request: Request): Promise<Response>;
}

export interface BaCallInput {
  method: "GET" | "POST";
  path: string;
  headers: Headers;
  body?: unknown;
}

export interface BaCallContext {
  ba: BaHandler;
  baseUrl: string;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function extractString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" ? val : undefined;
}

export function parseAuthUserFromJson(raw: unknown): AuthUser {
  if (!isRecord(raw)) throw new AppError("INTERNAL", "Unexpected auth user payload");
  const id = extractString(raw, "id");
  const email = extractString(raw, "email");
  const name = extractString(raw, "name");
  if (!id || !email || name === undefined) {
    throw new AppError("INTERNAL", "Incomplete auth user payload");
  }
  const image = typeof raw.image === "string" ? raw.image : null;
  const role = normalizeRole(extractString(raw, "role"));
  const twoFactorEnabled = raw.twoFactorEnabled === true;
  const emailVerified = raw.emailVerified === true;
  return { id: UserId.parse(id), email, name, image, role, twoFactorEnabled, emailVerified };
}

function mapStatusToAppError(status: number, code: string | undefined, message: string): AppError {
  if (code === "SIGNUP_CLOSED") return new AppError("SIGNUP_CLOSED", message);
  if (status === 401) return new AppError("UNAUTHENTICATED", message);
  if (status === 403) return new AppError("FORBIDDEN", message);
  if (status === 404) return new AppError("NOT_FOUND", message);
  if (status === 409 || code === "USER_ALREADY_EXISTS" || code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
    return new AppError("CONFLICT", message);
  }
  if (status === 429) return new AppError("RATE_LIMITED", message);
  if (status === 400 || status === 422) return new AppError("VALIDATION_FAILED", message);
  return new AppError("INTERNAL", message);
}

function copyRequestHeaders(source: Headers, hasBody: boolean): Headers {
  const out = new Headers();
  const cookie = source.get("cookie");
  if (cookie) out.set("cookie", cookie);
  const userAgent = source.get("user-agent");
  if (userAgent) out.set("user-agent", userAgent);
  const origin = source.get("origin");
  if (origin) out.set("origin", origin);
  if (hasBody) out.set("content-type", "application/json");
  return out;
}

export async function callBa(ctx: BaCallContext, input: BaCallInput): Promise<{ json: unknown; headers: Headers }> {
  const url = new URL(input.path, ctx.baseUrl).toString();
  const hasBody = input.body !== undefined;
  const req = new Request(url, {
    method: input.method,
    headers: copyRequestHeaders(input.headers, hasBody),
    ...(hasBody ? { body: JSON.stringify(input.body) } : {}),
  });
  const res = await ctx.ba.handler(req);
  const text = await res.text();
  let json: unknown = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { message: text };
    }
  }
  if (!res.ok) {
    const obj = isRecord(json) ? json : {};
    const code = extractString(obj, "code");
    const message = extractString(obj, "message") ?? `Auth request failed (${res.status})`;
    throw mapStatusToAppError(res.status, code, message);
  }
  return { json, headers: res.headers };
}

/** Merge Set-Cookie headers from multiple Better Auth responses into a single Headers object. */
export function mergeSetCookies(...sources: Headers[]): Headers {
  const out = new Headers();
  for (const src of sources) {
    for (const line of src.getSetCookie()) {
      out.append("set-cookie", line);
    }
  }
  return out;
}

/** Build a Cookie header combining existing cookies with newly set cookies from a response. */
export function applySetCookiesToHeader(existingCookie: string | null, setCookieHeaders: Headers): string {
  const map = new Map<string, string>();
  if (existingCookie) {
    for (const part of existingCookie.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const value = part.slice(idx + 1).trim();
      map.set(name, value);
    }
  }
  for (const line of setCookieHeaders.getSetCookie()) {
    const pair = line.split(";")[0]?.trim() ?? "";
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (value === "" || /max-age=0/i.test(line)) map.delete(name);
    else map.set(name, value);
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

/** Build a Headers object that presents a specific session's token as the active cookie for BA endpoints. */
export function headersForSessionToken(base: Headers, cookieName: string, signedCookieValue: string): Headers {
  const next = new Headers(base);
  const fake = new Headers();
  fake.append("set-cookie", `${cookieName}=${signedCookieValue}`);
  next.set("cookie", applySetCookiesToHeader(base.get("cookie"), fake));
  return next;
}

/** Return a Cookie header with the named cookie removed (case-sensitive). */
export function stripCookie(cookieHeader: string | null, cookieName: string): string {
  if (!cookieHeader) return "";
  const prefix = `${cookieName}=`;
  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith(prefix))
    .join("; ");
}

/** Extract the unsigned session token from a signed `<name>=<token>.<sig>` cookie value. */
export function extractCookieToken(cookieHeader: string | null, cookieName: string): string | null {
  if (!cookieHeader) return null;
  const prefix = `${cookieName}=`;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(prefix)) continue;
    try {
      const raw = decodeURIComponent(trimmed.slice(prefix.length));
      const dot = raw.lastIndexOf(".");
      return dot > 0 ? raw.slice(0, dot) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Append a Max-Age=0 Set-Cookie for the old `_multi-` cookie if a response rotated the active session token. */
export function appendExpiredOldMulti(
  out: Headers,
  opts: { oldToken: string | null; cookieName: string; isProduction: boolean },
): Headers {
  if (!opts.oldToken) return out;
  const newToken = out.getSetCookie()
    .map((line) => extractCookieToken(line.split(";")[0] ?? "", opts.cookieName))
    .find((t): t is string => t !== null);
  if (newToken === undefined || newToken === opts.oldToken) return out;
  const merged = mergeSetCookies(out);
  const secure = opts.isProduction ? "; Secure" : "";
  merged.append(
    "set-cookie",
    `${opts.cookieName}_multi-${opts.oldToken.toLowerCase()}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`,
  );
  return merged;
}
