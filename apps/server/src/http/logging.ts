import type { FastifyRequest } from "fastify";
import type { Env } from "../env.ts";

// `oauthQuery`, `sig`, `code_challenge`: the signed authorize query carried on `/sign-in?…`, `/oauth/consent?…`,
// `/api/auth/oauth2/authorize?…` and consent-info.
const SCRUB_QUERY_PARAM = /([?&](?:token|code|state|oauthQuery|sig|code_challenge)=)[^&#]*/gi;
const API_TOKEN_VALUE = /tn_pat_[A-Za-z0-9_-]+/g;
const REDACTED = "[redacted]";
const MAX_SCRUB_DEPTH = 8;
const OAUTH_SECRET_KEYS = [
  "refresh_token",
  "access_token",
  "code",
  "code_verifier",
  "client_secret",
  "oauthQuery",
  "token",
] as const;
const SCRUB_INVITE_PATH = /(\/invite\/)[^/?#]+/gi;

const REDACT_PATHS = [
  ...OAUTH_SECRET_KEYS.flatMap((key) => [key, `*.${key}`]),
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
  // A presigned file URL: the signature in it is a bearer credential.
  "res.headers.location",
  "*.token",
  "*.password",
  "writeSecret",
  "*.writeSecret",
  "*.p256dh",
  "*.auth",
  "*.keys.*",
  "keys.*",
  "*.NOTION_TOKEN",
  "NOTION_TOKEN",
  "*.VAPID_PRIVATE_KEY",
  "VAPID_PRIVATE_KEY",
  "*.authorization",
];

/** Redacts sensitive query params (`token`, `code`, `state`) and `/invite/<x>` path segments. */
export function scrubUrl(url: string): string {
  return url
    .replace(SCRUB_QUERY_PARAM, "$1[redacted]")
    .replace(SCRUB_INVITE_PATH, "$1[redacted]")
    .replace(API_TOKEN_VALUE, REDACTED);
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Replaces any `tn_pat_…` API token inside a logged value (strings, arrays, plain objects); path redaction cannot see values. */
export function scrubTokenValues(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.replace(API_TOKEN_VALUE, REDACTED);
  if (value === null || typeof value !== "object" || depth >= MAX_SCRUB_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => scrubTokenValues(item, depth + 1));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubTokenValues(item, depth + 1)]));
}

// Fail closed: only these request headers are ever logged. A new credential-bearing header
// (proxy-authorization, x-api-key, sec-websocket-protocol, MCP headers, ...) stays out by default.
const LOGGED_HEADERS = [
  "host",
  "user-agent",
  "content-type",
  "content-length",
  "origin",
  "x-tn-account",
  "x-tn-user",
  "x-tn-mutation-id",
  "x-forwarded-for",
] as const;

function loggedHeaders(headers: FastifyRequest["headers"]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of LOGGED_HEADERS) {
    const value = headers[name];
    if (value !== undefined) out[name] = value;
  }
  const referer = headers["referer"];
  if (typeof referer === "string") out["referer"] = scrubUrl(referer);
  return out;
}

function serializeReq(req: FastifyRequest): Record<string, unknown> {
  return {
    method: req.method,
    url: scrubUrl(req.url),
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket.remotePort,
    headers: loggedHeaders(req.headers),
  };
}

/** Pino logger options with secret/token redaction and URL scrubbing. */
export function loggerOptions(env: Pick<Env, "logLevel">) {
  return {
    level: env.logLevel,
    redact: [...REDACT_PATHS],
    formatters: {
      log: (obj: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, scrubTokenValues(value)])),
    },
    hooks: {
      logMethod(this: unknown, args: unknown[], method: (...a: never[]) => void) {
        Reflect.apply(method, this, args.map((arg) => (typeof arg === "string" ? scrubTokenValues(arg) : arg)));
      },
    },
    serializers: {
      req: serializeReq,
    },
  };
}
