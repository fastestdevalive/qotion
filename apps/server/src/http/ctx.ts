import { ACCOUNT_HEADER, MUTATION_HEADER, USER_HEADER, UserId } from "@tn/core/contracts";
import type { FastifyRequest, RouteOptions } from "fastify";
import fp from "fastify-plugin";
import { AppError } from "../errors.ts";
import { systemClock, type Clock } from "../ids.ts";
import type { Auth } from "../infra/auth/port.ts";
import type { AnySessionCtx } from "./request-ctx.ts";
import { RouteDocError, documentedOperations, isDocumentedSchema, isRouteAuth, type RouteAuth } from "./route-doc.ts";

export interface CtxPluginOptions {
  auth: Auth;
  newId: () => string;
  clock?: Clock;
}

/**
 * The only `device` operations that may write: they run before any account exists (or on the device itself), so
 * there is no pin to give. Add a name here only with a security review; the boot guard reads this list.
 */
export const DEVICE_WRITE_OPERATIONS: ReadonlySet<string> = new Set([
  "startGoogleSignIn",
  "startPasskeySignIn",
  "finishPasskeySignIn",
  "readSetupLink",
  "startSetup",
  "finishSetup",
  "finishPasswordSetup",
  "emailSignUp",
  "emailSignIn",
  "verifyTwoFactorLogin",
  "verifyEmail",
]);

const SAFE_METHODS = new Set(["GET", "HEAD"]);
const ACCOUNT_INDEX_RE = /^[0-4]$/;
const MUTATION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function toWebHeaders(raw: FastifyRequest["headers"]): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    }
  }
  return headers;
}

function isApiV1Route(routeUrl: string | undefined): boolean {
  if (routeUrl === undefined) return false;
  const lower = routeUrl.toLowerCase();
  return lower === "/api/v1" || lower.startsWith("/api/v1/");
}

function operationIdFromSchema(schema: unknown): string | undefined {
  if (!isDocumentedSchema(schema)) return undefined;
  if (typeof schema !== "object" || schema === null || !("operationId" in schema)) return undefined;
  return typeof schema.operationId === "string" ? schema.operationId : undefined;
}

/** The documented auth of the matched route; undocumented routes have none. */
function documentedAuth(schema: unknown): RouteAuth | undefined {
  const opId = operationIdFromSchema(schema);
  return opId === undefined ? undefined : documentedOperations().get(opId)?.auth;
}

type RouteKind = "pinned" | "anySession" | "none";

function routeKind(req: FastifyRequest): RouteKind {
  const auth = documentedAuth(req.routeOptions.schema);
  if (auth === "session" || auth === "session_or_token") return "pinned";
  if (auth === "device" || auth === "signedUpload") return "anySession";
  if (auth !== undefined) return "none";
  return isApiV1Route(req.routeOptions.url) ? "pinned" : "none";
}

/** Every device session behind this request's cookies, oldest first. No pin headers are read. */
export async function buildAnySessionCtx(
  req: FastifyRequest,
  deps: { auth: Auth; clock: Clock },
): Promise<AnySessionCtx> {
  const accounts = await deps.auth.listAccounts(toWebHeaders(req.headers));
  return {
    users: accounts.map((a) => ({ userId: a.user.id, sessionId: a.sessionId })),
    requestId: req.id,
    now: deps.clock.now(),
  };
}

function guardFail(route: RouteOptions, message: string): never {
  const label = `${String(route.method)} ${route.url}`;
  throw new RouteDocError("INVALID_ROUTE_DOC", label, `Route ${label}: ${message}`);
}

function isJsonType(type: string): boolean {
  const normalized = type.trim().toLowerCase();
  return normalized === "application/json" || normalized.startsWith("application/json;");
}

function assertDeviceAndUploadMethods(route: RouteOptions, auth: RouteAuth | undefined, opId: string | undefined): void {
  const methods = (Array.isArray(route.method) ? route.method : [route.method]).map((m) => m.toUpperCase());
  const writes = !methods.every((m) => SAFE_METHODS.has(m));
  if (auth === "device" && writes && (opId === undefined || !DEVICE_WRITE_OPERATIONS.has(opId))) {
    guardFail(route, `"${String(opId)}" is a device route that writes; only DEVICE_WRITE_OPERATIONS may`);
  }
  if (auth === "signedUpload" && !methods.every((m) => m === "PUT")) guardFail(route, "a signedUpload route must be PUT");
}

/** Boot guard keyed on the documented auth: a route that breaks these rules never starts. */
function assertRouteAuthRules(route: RouteOptions): void {
  const opId = operationIdFromSchema(route.schema);
  const auth = opId === undefined ? undefined : documentedOperations().get(opId)?.auth;
  if (auth !== undefined && !isRouteAuth(auth)) guardFail(route, `unknown auth "${String(auth)}"`);
  assertDeviceAndUploadMethods(route, auth, opId);
  const types = route.config?.allowContentTypes ?? [];
  // A non-JSON type is for byte uploads and for the public OAuth token endpoint (RFC 6749 form body); nothing else.
  const mayTakeNonJson = auth === "signedUpload" || (auth === "public" && opId === "oauthToken");
  if (!mayTakeNonJson && types.some((type) => !isJsonType(type))) {
    guardFail(route, "a non-JSON allowContentTypes entry is only allowed on a signedUpload route or the public oauthToken route");
  }
}

function parsePinHeaders(req: FastifyRequest): { index: number; userId: UserId } {
  const rawAccount = singleHeader(req.headers[ACCOUNT_HEADER]);
  const rawUser = singleHeader(req.headers[USER_HEADER]);
  if (rawAccount === undefined || !ACCOUNT_INDEX_RE.test(rawAccount) || rawUser === undefined) {
    throw new AppError("ACCOUNT_REQUIRED");
  }
  const parsedUser = UserId.safeParse(rawUser);
  if (!parsedUser.success) {
    throw new AppError("ACCOUNT_REQUIRED");
  }
  return { index: Number(rawAccount), userId: parsedUser.data };
}

function resolveMutationId(req: FastifyRequest, newId: () => string): string {
  const raw = singleHeader(req.headers[MUTATION_HEADER]);
  if (raw !== undefined && MUTATION_ID_RE.test(raw)) return raw;
  return newId();
}

/**
 * Per the route's documented `auth`: `session` / `session_or_token` (and any undocumented `/api/v1/**` route)
 * pin the active device account on `req.actorCtx`; `device` / `signedUpload` read no pin headers and get
 * `req.anySessionCtx` instead; `public` gets neither. Also the boot guard for those auth rules.
 */
export const ctxPlugin = fp<CtxPluginOptions>(
  async (app, opts) => {
    const clock = opts.clock ?? systemClock;
    app.addHook("onRoute", assertRouteAuthRules);
    app.addHook("onRequest", async (req) => {
      const kind = routeKind(req);
      if (kind === "anySession") req.anySessionCtx = await buildAnySessionCtx(req, { auth: opts.auth, clock });
      if (kind !== "pinned") return;
      const { index, userId } = parsePinHeaders(req);
      const resolved = await opts.auth.resolveSession(toWebHeaders(req.headers), index, userId);
      req.actorCtx = {
        actor: { kind: "user", userId: resolved.user.id },
        accountIndex: resolved.accountIndex,
        sessionId: resolved.sessionId,
        requestId: req.id,
        clientMutationId: resolveMutationId(req, opts.newId),
        now: clock.now(),
      };
    });
  },
  { name: "tn-ctx" },
);
