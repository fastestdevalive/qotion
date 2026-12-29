import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { mcp } from "@better-auth/mcp";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { admin, jwt, multiSession, twoFactor } from "better-auth/plugins";
import { MAX_DEVICE_ACCOUNTS, UserId } from "@tn/core/contracts";
import type { Db } from "../../db/client.ts";
import * as identityTables from "../../modules/identity/tables.ts";
import type { SignupMode } from "../../env.ts";
import { isLocalAppUrl, supportsPasskeys } from "../../env-exposure.ts";
import { createAdminUserOps, extractUserIdFromSignup, isBannedById } from "./auth-admin.ts";
import { createEmailAuthOps } from "./auth-email.ts";
import { callBa, headersForSessionToken, stripCookie, type BaCallContext } from "./auth-helpers.ts";
import { makeRegistrationOps, resolveEffectiveSignupMode } from "./auth-registration.ts";
import { createUserSessionOps } from "./auth-sessions.ts";
import { finishPasswordSetupFlow } from "./auth-setup-password.ts";
import { createTwoFactorOps } from "./auth-two-factor.ts";
import { SESSION_EXPIRES_IN_SECONDS, cookieConfig, deviceCookieHeader, sessionCookieName } from "./cookies.ts";
import { googleProvider, withEmailTaken } from "./google.ts";
import { enforceGoogleTwoFactor } from "./google-two-factor.ts";
import { buildOAuthMetadataFetcher, createOAuthOps, dcrBeforeHook, type OAuthBackend } from "./oauth.ts";
import { createPasskeys } from "./passkeys.ts";
import type { Auth, AuthOAuth, AuthUser, ConsentResolver, SignupGate } from "./port.ts";
import { createSessionApi, toAuthUser, type SessionBackend } from "./session.ts";
import { signupDecision } from "./signup.ts";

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
  emailVerificationEnabled?: boolean;
}

interface HookState {
  gate: SignupGate | null;
  userCreated: ((u: AuthUser) => Promise<void>)[];
  sessionRevoked: ((e: { userId: UserId; sessionId: string }) => Promise<void>)[];
  suppressSessionRevoked: AsyncLocalStorage<boolean>;
  adminBypass: AsyncLocalStorage<boolean>;
}

/** Better Auth database hooks: the sign-up guard, ban check, and event fan-outs. */
function buildHooks(opts: CreateAuthOptions, state: HookState, orm: Db["orm"]) {
  return {
    user: {
      create: {
        before: async (user: { email: string; emailVerified?: boolean | null }, ctx?: { path?: string } | null) => {
          if (state.adminBypass.getStore() === true) return;
          const mode = await resolveEffectiveSignupMode(opts.db, opts.signupMode);
          const allowed = await signupDecision(mode, user.email, {
            verified: user.emailVerified === true,
            gate: state.gate,
            allowUnverified: mode.kind === "open" && ctx?.path === "/sign-up/email",
          });
          if (!allowed) throw new APIError("FORBIDDEN", { code: "SIGNUP_CLOSED", message: "Sign-up is closed" });
        },
        after: async (u: { id: string; email: string; name: string; image?: string | null; twoFactorEnabled?: boolean | null; emailVerified?: boolean | null }) => {
          for (const fn of state.userCreated) await fn(toAuthUser(u));
        },
      },
    },
    session: {
      create: {
        before: async (session: { userId: string }) => {
          if (await isBannedById(orm, session.userId)) throw new APIError("FORBIDDEN", { code: "BANNED_USER", message: "Account is banned" });
        },
      },
      delete: { after: async (s: { id: string; userId: string }) => {
        if (state.suppressSessionRevoked.getStore() === true) return;
        for (const fn of state.sessionRevoked) await fn({ userId: UserId.parse(s.userId), sessionId: s.id });
      } },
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

function makeBaseAuthConfig(opts: CreateAuthOptions, state: HookState, orm = opts.db.orm) {
  return {
    baseURL: opts.appUrl,
    basePath: "/api/auth",
    secret: opts.secret,
    database: drizzleAdapter(orm, { provider: "pg", schema: identityTables }),
    emailAndPassword: { enabled: true, minPasswordLength: 12, autoSignIn: true },
    account: { accountLinking: { enabled: false } },
    session: { cookieCache: { enabled: false }, expiresIn: SESSION_EXPIRES_IN_SECONDS },
    rateLimit: { enabled: false },
    socialProviders: opts.google ? { google: googleProvider(opts.google) } : {},
    trustedOrigins: [opts.appUrl],
    advanced: { database: { generateId: () => opts.newId() }, ...cookieConfig(opts.isProduction) },
    databaseHooks: buildHooks(opts, state, orm),
  };
}

function mcpAsPlugin(p: ReturnType<typeof mcp>): Omit<ReturnType<typeof mcp>, "init"> & { init?: BetterAuthPlugin["init"] };
function mcpAsPlugin(p: unknown): unknown {
  return p;
}

function makeOAuthBetterAuth(opts: CreateAuthOptions, state: HookState, resolveClaim: () => ConsentResolver) {
  return betterAuth({
    ...makeBaseAuthConfig(opts, state),
    hooks: { before: dcrBeforeHook() },
    plugins: [
      twoFactor({ issuer: "Qotion", allowPasswordless: true }),
      multiSession({ maximumSessions: MAX_DEVICE_ACCOUNTS }),
      admin({ defaultRole: "user", adminRoles: ["admin"] }),
      jwt(),
      mcpAsPlugin(buildMcpPlugin(opts.appUrl, resolveClaim)),
      ...(opts.extraPlugins ?? []),
    ],
  });
}

function makePlainBetterAuth(opts: CreateAuthOptions, state: HookState) {
  return betterAuth({
    ...makeBaseAuthConfig(opts, state),
    plugins: [
      twoFactor({ issuer: "Qotion", allowPasswordless: true }),
      multiSession({ maximumSessions: MAX_DEVICE_ACCOUNTS }),
      admin({ defaultRole: "user", adminRoles: ["admin"] }),
      ...(opts.extraPlugins ?? []),
    ],
  });
}

type OAuthBetterAuthInstance = ReturnType<typeof makeOAuthBetterAuth>;
type RawUser = { id: string; email: string; name: string; image?: string | null; twoFactorEnabled?: boolean | null; emailVerified?: boolean | null };
type SessionBetterAuth = {
  api: {
    listDeviceSessions(i: { headers: Headers }): Promise<Array<{ session: { id: string; userId: string; createdAt: Date | string }; user: RawUser }>>;
    signInSocial(i: { headers: Headers; body: { provider: "google"; disableRedirect: boolean; callbackURL?: string }; returnHeaders: true }): Promise<{ response: { url?: string }; headers: Headers }>;
  };
  $context: Promise<{
    adapter: { findOne<T>(q: { model: string; where: Array<{ field: string; value: string }> }): Promise<T | null> };
    internalAdapter: { deleteSession(token: string): Promise<void> };
  }>;
};

function createBackend(ba: SessionBetterAuth, cookieName: string): SessionBackend {
  return {
    async listDeviceSessions(headers) {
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
    async signInSocial(headers, body) {
      const res = await ba.api.signInSocial({ headers, body: { provider: "google", disableRedirect: true, ...body }, returnHeaders: true });
      return { url: res.response.url ?? "", setCookie: res.headers };
    },
  };
}

function makeHeadersForSession(backend: SessionBackend, secret: string, cookieName: string) {
  return async (headers: Headers, sessionId: string): Promise<Headers> => {
    const row = await backend.findSession(sessionId);
    if (!row) return headers;
    const withoutOldMulti = new Headers(headers);
    const cleaned = stripCookie(headers.get("cookie"), `${cookieName}_multi-${row.token.toLowerCase()}`);
    if (cleaned === "") withoutOldMulti.delete("cookie");
    else withoutOldMulti.set("cookie", cleaned);
    const sig = crypto.createHmac("sha256", secret).update(row.token).digest("base64");
    return headersForSessionToken(withoutOldMulti, cookieName, encodeURIComponent(`${row.token}.${sig}`));
  };
}

const CALLBACK_PATH = "/api/auth/callback/google";
const OAUTH_ALLOWED_ROUTES = new Set([
  "POST /api/auth/oauth2/register", "GET /api/auth/oauth2/authorize", "POST /api/auth/oauth2/token",
  "GET /.well-known/oauth-protected-resource", "GET /.well-known/oauth-protected-resource/mcp",
]);

function isHandleAllowed(request: Request, extraPrefixes: readonly string[], oauthEnabled: boolean): boolean {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" && pathname === CALLBACK_PATH) return true;
  if (oauthEnabled && OAUTH_ALLOWED_ROUTES.has(`${request.method.toUpperCase()} ${pathname}`)) return true;
  return request.method === "POST" && extraPrefixes.some((prefix) => pathname.startsWith(prefix));
}

function extraPrefixes(opts: CreateAuthOptions): string[] {
  if (!opts.testAuth) return [];
  return (opts.extraPlugins ?? []).map((plugin) => `/api/auth/${plugin.id}/`);
}

function createOAuthBackend(ba: OAuthBetterAuthInstance, db: Pick<Db, "orm">): OAuthBackend {
  return {
    getJwks: () => ba.api.getJwks({}),
    oauth2Consent: (i) => ba.api.oauth2Consent(i),
    getSessionUserId: async (headers) => {
      const s = await ba.api.getSession({ headers });
      if (typeof s?.user?.id !== "string") return null;
      return (await isBannedById(db.orm, s.user.id)) ? null : s.user.id;
    },
    authServerMetadata: buildOAuthMetadataFetcher(ba),
  };
}

function isMcpResourceSupported(appUrl: string): boolean {
  const url = new URL(appUrl);
  return url.protocol === "https:" || (url.protocol === "http:" && isLocalAppUrl(appUrl));
}

function fanOutRevoked(state: HookState) {
  return async (e: { userId: UserId; sessionId: string }): Promise<void> => {
    for (const fn of state.sessionRevoked) await fn(e);
  };
}

function fanOutCreated(state: HookState) {
  return async (user: AuthUser): Promise<void> => {
    for (const fn of state.userCreated) await fn(user);
  };
}

function initBaInstance(opts: CreateAuthOptions, state: HookState) {
  const oauthEnabled = opts.oauth?.enabled === true && (opts.isProduction || isMcpResourceSupported(opts.appUrl));
  if (!oauthEnabled) return { ba: makePlainBetterAuth(opts, state), oauthOps: undefined, oauthEnabled };
  const ref: { ops?: AuthOAuth & { resolveConsentClaim: ConsentResolver } } = {};
  const ba = makeOAuthBetterAuth(opts, state, () => {
    if (ref.ops === undefined) throw new Error("OAuth ops not initialized");
    return ref.ops.resolveConsentClaim;
  });
  ref.ops = createOAuthOps({ db: opts.db, appUrl: opts.appUrl, secret: opts.secret, backend: createOAuthBackend(ba, opts.db) });
  return { ba, oauthOps: ref.ops, oauthEnabled };
}

export function createAuth(opts: CreateAuthOptions): Auth {
  const state: HookState = { gate: null, userCreated: [], sessionRevoked: [], suppressSessionRevoked: new AsyncLocalStorage(), adminBypass: new AsyncLocalStorage() };
  const prefixes = extraPrefixes(opts);
  const { ba, oauthOps, oauthEnabled } = initBaInstance(opts, state);
  const cookieName = sessionCookieName(opts.isProduction);
  const backend = createBackend(ba, cookieName);
  const callCtx: BaCallContext = { ba, baseUrl: opts.appUrl };
  const emailOps = createEmailAuthOps(callCtx, { cookieName, isProduction: opts.isProduction });
  const onCreated = fanOutCreated(state);
  const onRevoked = fanOutRevoked(state);
  const passkeys = !supportsPasskeys(opts.appUrl) ? undefined : createPasskeys({ ...opts, baseConfig: (orm) => makeBaseAuthConfig(opts, state, orm), onUserCreated: onCreated });
  const googleTwoFactorDeps = { db: opts.db, secret: opts.secret, isProduction: opts.isProduction, sessionCookieName: cookieName, newId: opts.newId };
  return {
    handle: async (request) => {
      if (!isHandleAllowed(request, prefixes, oauthEnabled)) return new Response("Not found", { status: 404 });
      const res = await withEmailTaken(() => ba.handler(request));
      return new URL(request.url).pathname === CALLBACK_PATH ? enforceGoogleTwoFactor(googleTwoFactorDeps, res) : res;
    },
    ...createSessionApi({ backend, google: opts.google !== null, isProduction: opts.isProduction, sessionCookieName: cookieName }),
    headersForSession: makeHeadersForSession(backend, opts.secret, cookieName),
    ...emailOps,
    ...createUserSessionOps(opts.db, onRevoked),
    ...createTwoFactorOps(callCtx, { cookieName, isProduction: opts.isProduction, runWithSessionRotation: (fn) => state.suppressSessionRevoked.run(true, fn) }),
    ...makeRegistrationOps(opts.db, opts.signupMode.kind !== "invite-only"),
    ...createAdminUserOps({
      db: opts.db, runAsAdmin: (fn) => state.adminBypass.run(true, fn), onSessionRevoked: onRevoked,
      signUpWithPassword: async (body) => extractUserIdFromSignup((await callBa(callCtx, { method: "POST", path: "/api/auth/sign-up/email", headers: new Headers({ origin: new URL(opts.appUrl).origin }), body })).json),
    }),
    finishPasswordSetup: (headers, input) => finishPasswordSetupFlow(
      { db: opts.db, baseConfig: (orm) => makeBaseAuthConfig(opts, state, orm), onUserCreated: onCreated, signInEmail: (h, b) => emailOps.signInEmail(h, b), onSessionsRevoked: async (userId, ids) => { for (const sessionId of ids) await onRevoked({ userId, sessionId }); } },
      headers,
      input,
    ),
    onUserCreated: (fn) => void state.userCreated.push(fn),
    onSessionRevoked: (fn) => void state.sessionRevoked.push(fn),
    notifySessionsRevoked: async (userId, sessionIds) => { for (const sessionId of sessionIds) await onRevoked({ userId, sessionId }); },
    setSignupGate: (fn) => { state.gate = fn; },
    capabilities: { google: opts.google !== null, testAuth: opts.testAuth, mcp: oauthEnabled, passkey: passkeys !== undefined, emailPassword: true, twoFactor: true, allowSignup: opts.signupMode.kind !== "invite-only", emailVerification: opts.emailVerificationEnabled === true },
    sessionCookieName: cookieName,
    ...(oauthOps !== undefined ? { oauth: oauthOps } : {}),
    ...(passkeys !== undefined ? { passkeys } : {}),
  };
}
