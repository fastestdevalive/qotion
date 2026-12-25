import type { ApiError } from "@tn/core/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { systemClock, type Clock } from "../ids.ts";
import { canonicalPath, isApiRequest, requestPaths } from "./path.ts";
import type { RateLimitConfig } from "./request-ctx.ts";

export type RateLimitKeyBy = RateLimitConfig["keyBy"];

export interface BucketLimit {
  max: number;
  windowMs: number;
  keyBy: RateLimitKeyBy;
}

export interface RateLimitPluginOptions {
  ip?: { max: number; windowMs: number };
  buckets?: Record<string, BucketLimit>;
  clock?: Clock;
}

export const DEFAULT_IP_LIMIT = { max: 1200, windowMs: 60_000 } as const;

export const DEFAULT_BUCKETS: Readonly<Record<string, BucketLimit>> = {
  auth: { max: 20, windowMs: 60_000, keyBy: "ip" },
  default: { max: 600, windowMs: 60_000, keyBy: "user" },
};

/**
 * Route `config.rateLimit` for the file, search and realtime routes. `upload` has two keys: the session routes
 * count per user, the raw PUT per device session (it carries no pin). These bucket names are not in the
 * `buckets` option (only `auth` and `default` are), so the route's own limit applies to them.
 */
export const UPLOAD_USER_LIMIT: RateLimitConfig = { bucket: "upload", max: 60, windowMs: 60_000, keyBy: "user" };
export const UPLOAD_SESSION_LIMIT: RateLimitConfig = { bucket: "upload", max: 60, windowMs: 60_000, keyBy: "session" };
export const SEARCH_LIMIT: RateLimitConfig = { bucket: "search", max: 120, windowMs: 60_000, keyBy: "user" };
export const FILES_READ_LIMIT: RateLimitConfig = { bucket: "files-read", max: 600, windowMs: 60_000, keyBy: "session" };
/** The `/ws` and `/collab` upgrades. */
export const REALTIME_LIMIT: RateLimitConfig = { bucket: "realtime", max: 30, windowMs: 60_000, keyBy: "ip" };

const XFF_WARN_INTERVAL_MS = 60_000;

interface WindowEntry {
  count: number;
  resetAt: number;
}

interface LimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSec: number;
  retryAfterSec: number;
}

const STORE_CAP = 10_000;
const PRUNE_MIN_INTERVAL_MS = 1_000;

/**
 * Fixed-window counter store with a hard size cap: at the cap it drops expired windows (at most
 * once per second, never per insert) and then the oldest-inserted key, so memory stays bounded
 * and a flood of distinct keys cannot trigger repeated full scans.
 */
class WindowStore {
  private readonly entries = new Map<string, WindowEntry>();
  private nextPruneAt = 0;

  get size(): number {
    return this.entries.size;
  }

  take(o: { key: string; max: number; windowMs: number; nowMs: number }): LimitResult {
    const { key, max, windowMs, nowMs } = o;
    const existing = this.entries.get(key);
    if (existing === undefined || nowMs >= existing.resetAt) {
      if (this.entries.size >= STORE_CAP) this.makeRoom(nowMs);
      const resetAt = nowMs + windowMs;
      const entry = { count: 1, resetAt };
      this.entries.set(key, entry);
      const allowed = max >= 1;
      const ttlSec = Math.max(1, Math.ceil(windowMs / 1000));
      return { allowed, limit: max, remaining: Math.max(0, max - 1), resetSec: ttlSec, retryAfterSec: ttlSec };
    }
    existing.count += 1;
    const ttlMs = Math.max(0, existing.resetAt - nowMs);
    const ttlSec = Math.max(1, Math.ceil(ttlMs / 1000));
    const allowed = existing.count <= max;
    return {
      allowed,
      limit: max,
      remaining: Math.max(0, max - existing.count),
      resetSec: ttlSec,
      retryAfterSec: ttlSec,
    };
  }

  private makeRoom(nowMs: number): void {
    if (nowMs >= this.nextPruneAt) {
      this.nextPruneAt = nowMs + PRUNE_MIN_INTERVAL_MS;
      for (const [k, v] of this.entries) {
        if (nowMs >= v.resetAt) this.entries.delete(k);
      }
    }
    while (this.entries.size >= STORE_CAP) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) return;
      this.entries.delete(oldest.value);
    }
  }
}

/** Rate-limit identity of a client address: an IPv6 address counts as its /64, IPv4 as itself. */
export function clientKey(ip: string): string {
  const bare = ip.split("%")[0] ?? ip;
  if (!bare.includes(":") || bare.toLowerCase().startsWith("::ffff:")) return bare;
  const [head = "", tail = ""] = bare.toLowerCase().split("::");
  const headGroups = head === "" ? [] : head.split(":");
  const tailGroups = tail === "" ? [] : tail.split(":");
  const missing = bare.includes("::") ? 8 - headGroups.length - tailGroups.length : 0;
  const groups = [...headGroups, ...Array<string>(Math.max(0, missing)).fill("0"), ...tailGroups];
  return `${groups.slice(0, 4).map((g) => g || "0").join(":")}::/64`;
}

/**
 * Default stage-B bucket name for a request path when `route.config.rateLimit` is unset.
 * Callers pass the canonical (decoded, lower-cased) path, never the raw URL.
 */
export function bucketFor(url: string): string {
  const path = canonicalPath(url);
  if (path === "/api/auth" || path.startsWith("/api/auth/")) return "auth";
  if (path === "/api/v1/accounts/google" || path === "/api/v1/accounts/app" || path === "/api/test/sign-in") return "auth";
  return "default";
}

/** Bucket for a request: `auth` if the decoded URL or the matched route pattern says so. */
function bucketForRequest(req: FastifyRequest): string {
  const buckets = requestPaths(req).map(bucketFor);
  return buckets.find((b) => b !== "default") ?? "default";
}

/**
 * Stage-B counter identity. `workspace` buckets are keyed on the caller, never on the `workspaceId`
 * param: that param is caller-chosen and not yet authorised here, so a shared per-workspace
 * counter could be dodged by rotating ids or drained by a non-member.
 */
function stageBKey(req: FastifyRequest, keyBy: RateLimitKeyBy): string {
  if (keyBy === "ip") return `ip:${clientKey(req.ip)}`;
  if (keyBy === "session") {
    // First device session: stable per browser however many accounts are signed in; no session → the address.
    const sessionId = req.anySessionCtx?.users[0]?.sessionId ?? req.actorCtx?.sessionId;
    return sessionId === undefined || sessionId === null ? `ip:${clientKey(req.ip)}` : `session:${sessionId}`;
  }
  return req.actorCtx !== undefined && req.actorCtx.actor.kind !== "system"
    ? `user:${req.actorCtx.actor.userId}`
    : `ip:${clientKey(req.ip)}`;
}

function sendRateLimited(reply: FastifyReply, req: FastifyRequest, res: LimitResult): FastifyReply {
  const body: ApiError = {
    error: { code: "RATE_LIMITED", message: "Too many requests", requestId: req.id },
  };
  return reply
    .code(429)
    .header("Retry-After", String(res.retryAfterSec))
    .header("X-RateLimit-Limit", String(res.limit))
    .header("X-RateLimit-Remaining", "0")
    .header("X-RateLimit-Reset", String(res.resetSec))
    .send(body);
}

function hasNonEmptyXff(req: FastifyRequest): boolean {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string") return xff.trim().length > 0;
  return Array.isArray(xff) && xff.some((v) => v.trim().length > 0);
}

function isUntrustedXff(req: FastifyRequest): boolean {
  if (!hasNonEmptyXff(req)) return false;
  return req.ips === undefined || req.ips.length <= 1;
}

function resolveStageBLimit(
  routeConfig: RateLimitConfig | undefined,
  buckets: Readonly<Record<string, BucketLimit>>,
  bucket: string,
): { bucket: string; limit: BucketLimit } {
  if (routeConfig !== undefined) {
    // A bucket the app configures (`buckets`, incl. the raised test/dev ceilings) overrides the route's literal numbers;
    // a bucket only the route knows (upload, search, ...) keeps the route's own limit.
    const configured = buckets[routeConfig.bucket];
    if (configured !== undefined) return { bucket: routeConfig.bucket, limit: configured };
    return {
      bucket: routeConfig.bucket,
      limit: { max: routeConfig.max, windowMs: routeConfig.windowMs, keyBy: routeConfig.keyBy },
    };
  }
  const configured = buckets[bucket] ?? buckets["default"] ?? DEFAULT_BUCKETS["default"];
  if (configured === undefined) {
    return { bucket, limit: { max: 600, windowMs: 60_000, keyBy: "user" } };
  }
  return { bucket, limit: configured };
}

/**
 * Two-stage rate limiter:
 * - Stage A (`onRequest`): IP ceiling on every `/api/**` request before security/ctx/validation.
 * - Stage B (`preHandler`): route `config.rateLimit` or `bucketFor(path)` keyed by user/ip/workspace.
 */
export const rateLimitPlugin = fp<RateLimitPluginOptions>(
  async (app, opts) => {
    const clock = opts.clock ?? systemClock;
    const ipLimit = opts.ip ?? DEFAULT_IP_LIMIT;
    const buckets: Record<string, BucketLimit> = { ...DEFAULT_BUCKETS, ...opts.buckets };
    const stageAStore = new WindowStore();
    const stageBStore = new WindowStore();
    let lastXffWarnAt = -Infinity;

    app.addHook("onRequest", async (req, reply) => {
      const nowMs = clock.now().getTime();
      if (isUntrustedXff(req) && nowMs - lastXffWarnAt >= XFF_WARN_INTERVAL_MS) {
        lastXffWarnAt = nowMs;
        req.log.warn({ remoteAddress: req.socket.remoteAddress }, "ignoring X-Forwarded-For from untrusted peer");
      }
      if (!isApiRequest(req) && canonicalPath(req.url) !== "/readyz") return;
      const res = stageAStore.take({ key: `ip:${clientKey(req.ip)}`, max: ipLimit.max, windowMs: ipLimit.windowMs, nowMs });
      if (!res.allowed) return sendRateLimited(reply, req, res);
    });

    app.addHook("preHandler", async (req, reply) => {
      const routeConfig = req.routeOptions.config?.rateLimit;
      if (routeConfig === undefined && !isApiRequest(req)) return;
      const { bucket, limit } = resolveStageBLimit(routeConfig, buckets, bucketForRequest(req));
      const key = `${bucket}:${stageBKey(req, limit.keyBy)}`;
      const res = stageBStore.take({ key, max: limit.max, windowMs: limit.windowMs, nowMs: clock.now().getTime() });
      if (!res.allowed) return sendRateLimited(reply, req, res);
      reply
        .header("X-RateLimit-Limit", String(res.limit))
        .header("X-RateLimit-Remaining", String(res.remaining))
        .header("X-RateLimit-Reset", String(res.resetSec));
    });
  },
  { name: "tn-rate-limit" },
);
