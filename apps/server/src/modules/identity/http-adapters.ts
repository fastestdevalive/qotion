import { DeviceAccount } from "@tn/core/contracts";
import type { IncomingHttpHeaders } from "node:http";
import type { AuthUser } from "../../infra/auth/port.ts";

/** Fixed app path: the only place the callback may send the browser on success. */
export const SIGN_IN_DONE_PATH = "/sign-in/done";

// Structural shapes, so this file needs no Fastify import (HTTP-framework types stay in `routes.ts`).
interface RequestLike {
  method: string;
  url: string;
  protocol: string;
  host: string;
  headers: IncomingHttpHeaders;
}

interface ReplyLike {
  header(name: string, value: string[]): unknown;
}

export function toWebHeaders(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) for (const item of value) headers.append(key, item);
  }
  return headers;
}

export function toRequest(req: RequestLike): Request {
  return new Request(new URL(req.url, `${req.protocol}://${req.host}`), {
    method: req.method,
    headers: toWebHeaders(req.headers),
  });
}

export function copySetCookie(from: Headers, reply: ReplyLike): void {
  const cookies = from.getSetCookie();
  if (cookies.length > 0) void reply.header("set-cookie", cookies);
}

/** `image` is documented https-only and bounded (the contract's own `image` field); anything else a provider stored is not exposed. */
export function publicImage(image: string | null): string | null {
  const parsed = DeviceAccount.shape.image.safeParse(image);
  return parsed.success ? parsed.data : null;
}

export function publicUser(user: AuthUser): {
  id: AuthUser["id"];
  email: string;
  name: string;
  image: string | null;
  role?: "admin" | "user";
  twoFactorEnabled?: boolean;
  emailVerified?: boolean;
} {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: publicImage(user.image),
    ...(user.role !== undefined ? { role: user.role } : {}),
    ...(user.twoFactorEnabled !== undefined ? { twoFactorEnabled: user.twoFactorEnabled } : {}),
    ...(user.emailVerified !== undefined ? { emailVerified: user.emailVerified } : {}),
  };
}

/** Keeps only the in-app path of a Better Auth redirect; null when it is not our sign-in landing page. */
export function landingPath(location: string | null): string | null {
  if (location === null) return null;
  let url: URL;
  try {
    url = new URL(location, "http://app.invalid");
  } catch {
    return null;
  }
  return url.pathname === SIGN_IN_DONE_PATH ? `${url.pathname}${url.search}` : null;
}

