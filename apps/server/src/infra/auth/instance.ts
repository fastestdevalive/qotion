import { mcp } from "@better-auth/mcp";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { jwt, multiSession } from "better-auth/plugins";
import { MAX_DEVICE_ACCOUNTS, UserId } from "@tn/core/contracts";
import type { Db } from "../../db/client.ts";
import * as identityTables from "../../modules/identity/tables.ts";
import { appSignInPlugin } from "./app-sign-in.ts";
import { SESSION_EXPIRES_IN_SECONDS, cookieConfig, deviceCookieHeader, sessionCookieName } from "./cookies.ts";
import { buildOAuthMetadataFetcher, createOAuthOps, dcrBeforeHook, type OAuthBackend } from "./oauth.ts";
import type { Auth, AuthOAuth, AuthUser, ConsentResolver, SignupGate } from "./port.ts";
import { createSessionApi, toAuthUser, type SessionBackend } from "./session.ts";
import { signupDecision } from "./signup.ts";
import type { SignupMode } from "../../env.ts";
import { isLocalAppUrl } from "../../env-exposure.ts";

export interface CreateAuthOptions {
  db: Pick<Db, "orm">;
  appUrl: string;
  secret: string;
  isProduction: boolean;
  google: { clientId: string; clientSecret: string } | null;
  signupMode: SignupMode;
  newId: () => string;
  extraPlugins?: BetterAuthPlugin[];
  testAuth: boolean;
  oauth?: { enabled: boolean };
}

interface HookState {
  gate: SignupGate | null;
  userCreated: ((u: AuthUser) => Promise<void>)[];
  sessionRevoked: ((e: { userId: UserId; sessionId: string }) => Promise<void>)[];
}

/** Better Auth database hooks: the sign-up guard and the two event fan-outs. */
function buildHooks(opts: CreateAuthOptions, state: HookState) {
  return {
    user: {
      create: {
        before: async (user: { email: string; emailVerified?: boolean | null }) => {
          const allowed = await signupDecision(opts.signupMode, user.email, {
            verified: user.emailVerified === true,
            gate: state.gate,
          });
          if (!allowed) throw new APIError("FORBIDDEN", { code: "SIGNUP_CLOSED", message: "Sign-up is closed" });
        },
        after: async (user: { id: string; email: string; name: string; image?: string | null }) => {
          const u = toAuthUser(user);
          for (const fn of state.userCreated) await fn(u);
        },
      },
    },
    session: {
      delete: {
        after: async (session: { id: string; userId: string }) => {
          const e = { userId: UserId.parse(session.userId), sessionId: session.id };
          for (const fn of state.sessionRevoked) await fn(e);
        },
      },
    },
  };
}

function buildMcpPlugin(appUrl: string, resolveClaim: () => ConsentResolver) {
  return mcp({
    resource: `${appUrl}/mcp`,
    loginPage: "/sign-in",
    consentPage: "/oauth/consent",
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultApplicationType: "infer",
    grantTypes: ["authorization_code", "refresh_token"],
    accessTokenExpiresIn: 900,
    refreshTokenReuseInterval: 0,
    advertisedMetadata: { token_endpoint_auth_methods_supported: ["none"] },
    extensions: [
      {
        claims: {
          accessToken: async ({ user, client }) => {
            if (!user?.id || !client?.clientId) {
              throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "missing user or client" });
            }
            const consentId = await resolveClaim()(UserId.parse(user.id), client.clientId);
            return { consent_id: consentId };
          },
        },
      },
    ],
  });
}

function makeBaseAuthConfig(opts: CreateAuthOptions, state: HookState) {
  return {
    baseURL: opts.appUrl,
    basePath: "/api/auth",
    secret: opts.secret,
    database: drizzleAdapter(opts.db.orm, { provider: "pg", schema: identityTables }),
    emailAndPassword: { enabled: false },
    account: { accountLinking: { enabled: false } },
    // Sessions are resolved by listing the device cookies and never through BA's `getSession`, so BA's
    // sliding refresh (`updateAge`) never runs: a session hard-expires `expiresIn` after sign-in.
    // That is deliberate (no refresh path to secure); the window is long enough for weekly use.
    session: { cookieCache: { enabled: false }, expiresIn: SESSION_EXPIRES_IN_SECONDS },
    // Only the Google callback is HTTP-reachable and our own limiter sits in front of it.
    rateLimit: { enabled: false },
    socialProviders: opts.google ? { google: opts.google } : {},
    trustedOrigins: [opts.appUrl],
    advanced: {
      // Row ids only; session tokens and verification values keep Better Auth's generator.
      database: { generateId: () => opts.newId() },
      ...cookieConfig(opts.isProduction),
    },
    databaseHooks: buildHooks(opts, state),
  };
}

// @better-auth/mcp 1.7.29's `init()` return type doesn't match BetterAuthPlugin; narrow via overload (no `as`).
function mcpAsPlugin(p: ReturnType<typeof mcp>): Omit<ReturnType<typeof mcp>, "init"> & { init?: BetterAuthPlugin["init"] };
function mcpAsPlugin(p: unknown): unknown {
  return p;
}

function makeOAuthBetterAuth(opts: CreateAuthOptions, state: HookState, resolveClaim: () => ConsentResolver) {
  return betterAuth({
    ...makeBaseAuthConfig(opts, state),
    hooks: { before: dcrBeforeHook() },
    plugins: [
      multiSession({ maximumSessions: MAX_DEVICE_ACCOUNTS }),
      jwt(),
      appSignInPlugin(),
      mcpAsPlugin(buildMcpPlugin(opts.appUrl, resolveClaim)),
      ...(opts.extraPlugins ?? []),
    ],
  });
}

function makePlainBetterAuth(opts: CreateAuthOptions, state: HookState) {
  return betterAuth({
    ...makeBaseAuthConfig(opts, state),
    plugins: [multiSession({ maximumSessions: MAX_DEVICE_ACCOUNTS }), appSignInPlugin(), ...(opts.extraPlugins ?? [])],
  });
}

type OAuthBetterAuthInstance = ReturnType<typeof makeOAuthBetterAuth>;

type SessionBetterAuth = {
  api: {
    listDeviceSessions(i: { headers: Headers }): Promise<Array<{ session: { id: string; userId: string; createdAt: Date | string }; user: { id: string; email: string; name: string; image?: string | null } }>>;
    createAppSignInCode(i: { body: { userId: string; codeChallenge: string } }): Promise<{ code: string }>;
    redeemAppSignInCode(i: { headers: Headers; body: { code: string; codeVerifier: string }; returnHeaders: true }): Promise<{ headers: Headers }>;
    signInSocial(i: { headers: Headers; body: { provider: "google"; disableRedirect: boolean; callbackURL?: string }; returnHeaders: true }): Promise<{ response: { url?: string }; headers: Headers }>;
  };
  $context: Promise<{
    adapter: { findOne<T>(q: { model: string; where: Array<{ field: string; value: string }> }): Promise<T | null> };
    internalAdapter: { deleteSession(token: string): Promise<void> };
  }>;
};

/** Narrow Better Auth to the operations session.ts needs. */
function createBackend(ba: SessionBetterAuth, cookieName: string): SessionBackend {
  return {
    async listDeviceSessions(headers) {
      // BA treats any cookie whose name merely contains "_multi-" as a device session, and its signature
      // does not bind the name. Hand it only our exact prefix, so a planted `x_multi-…` cookie is ignored.
      const cookie = deviceCookieHeader(headers.get("cookie"), cookieName);
      const scoped = new Headers(headers);
      if (cookie === "") scoped.delete("cookie");
      else scoped.set("cookie", cookie);
      return ba.api.listDeviceSessions({ headers: scoped });
    },
    async findSession(sessionId) {
      const ctx = await ba.$context;
      const row = await ctx.adapter.findOne<{ token: string; expiresAt: Date | string }>({
        model: "session",
        where: [{ field: "id", value: sessionId }],
      });
      return row ? { token: row.token, expiresAt: new Date(row.expiresAt) } : null;
    },
    async deleteSessionByToken(token) {
      const ctx = await ba.$context;
      await ctx.internalAdapter.deleteSession(token);
    },
    async createAppCode(userId, codeChallenge) {
      return (await ba.api.createAppSignInCode({ body: { userId, codeChallenge } })).code;
    },
    async redeemAppCode(headers, body) {
      try {
        return (await ba.api.redeemAppSignInCode({ headers, body, returnHeaders: true })).headers;
      } catch (error) {
        if (error instanceof APIError && error.status === "UNAUTHORIZED") return null;
        throw error;
      }
    },
    async signInSocial(headers, body) {
      const res = await ba.api.signInSocial({
        headers,
        body: { provider: "google", disableRedirect: true, ...body },
        returnHeaders: true,
      });
      return { url: res.response.url ?? "", setCookie: res.headers };
    },
  };
}

const CALLBACK_PATH = "/api/auth/callback/google";
const OAUTH_ALLOWED_ROUTES = new Set([
  "POST /api/auth/oauth2/register",
  "GET /api/auth/oauth2/authorize",
  "POST /api/auth/oauth2/token",
  "GET /.well-known/oauth-protected-resource",
  "GET /.well-known/oauth-protected-resource/mcp",
]);

/**
 * The port forwards only what the app mounts: the Google callback, OAuth allowlist routes when OAuth
 * is enabled, and the test-auth endpoints when that plugin is on. Everything else is a 404 without
 * reaching Better Auth, so a careless route cannot expose its router.
 */
function isHandleAllowed(request: Request, extraPrefixes: readonly string[], oauthEnabled: boolean): boolean {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" && pathname === CALLBACK_PATH) return true;
  if (oauthEnabled && OAUTH_ALLOWED_ROUTES.has(`${request.method.toUpperCase()} ${pathname}`)) return true;
  return request.method === "POST" && extraPrefixes.some((prefix) => pathname.startsWith(prefix));
}

/** Path prefixes of the extra (test-auth) plugins, so the literal lives only in the guarded plugin module. */
function extraPrefixes(opts: CreateAuthOptions): string[] {
  if (!opts.testAuth) return [];
  return (opts.extraPlugins ?? []).map((plugin) => `/api/auth/${plugin.id}/`);
}

function createOAuthBackend(ba: OAuthBetterAuthInstance): OAuthBackend {
  return {
    getJwks: () => ba.api.getJwks({}),
    oauth2Consent: (i) => ba.api.oauth2Consent(i),
    getSessionUserId: async (headers) => {
      const s = await ba.api.getSession({ headers });
      return typeof s?.user?.id === "string" ? s.user.id : null;
    },
    authServerMetadata: buildOAuthMetadataFetcher(ba),
  };
}

function isMcpResourceSupported(appUrl: string): boolean {
  const url = new URL(appUrl);
  return url.protocol === "https:" || (url.protocol === "http:" && isLocalAppUrl(appUrl));
}

export function createAuth(opts: CreateAuthOptions): Auth {
  const state: HookState = { gate: null, userCreated: [], sessionRevoked: [] };
  const prefixes = extraPrefixes(opts);
  const requestedOAuth = opts.oauth?.enabled === true;
  const oauthEnabled = requestedOAuth && (opts.isProduction || isMcpResourceSupported(opts.appUrl));
  if (requestedOAuth && !oauthEnabled) {
    console.warn(`MCP OAuth disabled: APP_URL (${opts.appUrl}) is neither HTTPS nor loopback in non-production`);
  }
  let oauthOps: (AuthOAuth & { resolveConsentClaim: ConsentResolver }) | undefined;
  let ba: OAuthBetterAuthInstance | ReturnType<typeof makePlainBetterAuth>;
  if (oauthEnabled) {
    const oauthBa = makeOAuthBetterAuth(opts, state, () => {
      if (oauthOps === undefined) throw new Error("OAuth ops not initialized");
      return oauthOps.resolveConsentClaim;
    });
    oauthOps = createOAuthOps({
      db: opts.db,
      appUrl: opts.appUrl,
      secret: opts.secret,
      backend: createOAuthBackend(oauthBa),
    });
    ba = oauthBa;
  } else {
    ba = makePlainBetterAuth(opts, state);
  }
  const cookieName = sessionCookieName(opts.isProduction);
  const backend = createBackend(ba, cookieName);

  const sessions = createSessionApi({
    backend,
    google: opts.google !== null,
    isProduction: opts.isProduction,
    sessionCookieName: cookieName,
  });

  return {
    handle: async (request) => {
      if (!isHandleAllowed(request, prefixes, oauthEnabled)) return new Response("Not found", { status: 404 });
      return ba.handler(request);
    },
    ...sessions,
    onUserCreated: (fn) => void state.userCreated.push(fn),
    onSessionRevoked: (fn) => void state.sessionRevoked.push(fn),
    setSignupGate: (fn) => {
      state.gate = fn;
    },
    capabilities: { google: opts.google !== null, testAuth: opts.testAuth, mcp: oauthEnabled, appSignIn: true },
    sessionCookieName: cookieName,
    ...(oauthOps !== undefined ? { oauth: oauthOps } : {}),
  };
}
