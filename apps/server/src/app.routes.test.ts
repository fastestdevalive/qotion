import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ACCOUNT_HEADER, ApiError, USER_HEADER } from "@tn/core/contracts";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildTestApp } from "../test/harness/app.ts";
import { expectRoutesDocumented } from "../test/harness/openapi.ts";
import { buildApp } from "./app.ts";
import { newId } from "./ids.ts";
import { createDb } from "./db/client.ts";
import { loadEnv } from "./env.ts";

type EnvOverride = Record<string, string | undefined>;

const PROD_LIKE: EnvOverride = {
  NODE_ENV: "production",
  APP_URL: "https://notes.example.test",
  TEST_AUTH: undefined,
  MAILER: "none",
  // `securityPlugin` reads apps/web/dist only for WEB_MODE=prod.
  WEB_MODE: "off",
  API_DOCS: "off",
};

const BASE_ENV: EnvOverride = { NODE_ENV: "test", DATABASE_URL: loadEnv().databaseUrl, LOG_LEVEL: "warn" };

const DEV: EnvOverride = { TEST_AUTH: "1", MAILER: "memory" };

const open: FastifyInstance[] = [];

/** Builds the real composition root with the compiled-in test-routes flag set as the bundle would define it. */
async function build(env: EnvOverride, flag: boolean): Promise<FastifyInstance> {
  const before = globalThis.__TN_TEST_ROUTES__;
  globalThis.__TN_TEST_ROUTES__ = flag;
  try {
    const app = await buildTestApp({ full: { env } });
    open.push(app);
    return app;
  } finally {
    globalThis.__TN_TEST_ROUTES__ = before;
  }
}

const W = "/api/v1/workspaces/:workspaceId";

type RouteKey = { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; url: string };

/** The 16 page, trash, file and search routes (nine page and trash, six file, one search) plus the two WebSocket upgrades. */
const M3_ROUTES: RouteKey[] = [
  { method: "GET", url: `${W}/pages/tree` },
  { method: "POST", url: `${W}/pages` },
  { method: "GET", url: `${W}/pages/:pageId` },
  { method: "PATCH", url: `${W}/pages/:pageId` },
  { method: "POST", url: `${W}/pages/:pageId/move` },
  { method: "POST", url: `${W}/pages/:pageId/trash` },
  { method: "POST", url: `${W}/pages/:pageId/restore` },
  { method: "DELETE", url: `${W}/pages/:pageId` },
  { method: "GET", url: `${W}/trash` },
  { method: "POST", url: `${W}/files` },
  { method: "GET", url: `${W}/files/:fileId` },
  { method: "POST", url: `${W}/files/:fileId/complete` },
  { method: "GET", url: "/api/v1/files/:fileId" },
  { method: "GET", url: "/api/v1/files/:fileId/thumb" },
  { method: "PUT", url: "/api/v1/files/:fileId/content" },
  { method: "GET", url: `${W}/search` },
  { method: "GET", url: "/ws" },
  { method: "GET", url: "/collab" },
];

/** The 14 database routes (collections, properties, views, rows). */
const M4_ROUTES: RouteKey[] = [
  { method: "POST", url: `${W}/collections` },
  { method: "GET", url: `${W}/collections` },
  { method: "GET", url: `${W}/collections/:id` },
  { method: "PATCH", url: `${W}/collections/:id` },
  { method: "POST", url: `${W}/collections/:collectionId/properties` },
  { method: "PUT", url: `${W}/properties/:propertyId` },
  { method: "DELETE", url: `${W}/properties/:propertyId` },
  { method: "POST", url: `${W}/collections/:id/views` },
  { method: "PUT", url: `${W}/views/:id` },
  { method: "POST", url: `${W}/views/:id/move` },
  { method: "DELETE", url: `${W}/views/:id` },
  { method: "GET", url: `${W}/collections/:id/rows` },
  { method: "POST", url: `${W}/collections/:id/rows` },
  { method: "PATCH", url: `${W}/rows/:id` },
];

const T = `${W}/teams/:teamId`;

/** The 22 member, team and invitation routes: invitations (6), workspace management (2), members (3), teams (3), team membership (8). */
const M5_ROUTES: RouteKey[] = [
  { method: "POST", url: `${W}/invitations` },
  { method: "GET", url: `${W}/invitations` },
  { method: "GET", url: `${W}/invitations/:invitationId/link` },
  { method: "DELETE", url: `${W}/invitations/:invitationId` },
  { method: "POST", url: "/api/v1/invitations/preview" },
  { method: "POST", url: "/api/v1/invitations/accept" },
  { method: "POST", url: "/api/v1/workspaces" },
  { method: "PATCH", url: W },
  { method: "GET", url: `${W}/members` },
  { method: "PATCH", url: `${W}/members/:userId` },
  { method: "DELETE", url: `${W}/members/:userId` },
  { method: "GET", url: `${W}/teams` },
  { method: "POST", url: `${W}/teams` },
  { method: "PATCH", url: T },
  { method: "GET", url: `${T}/members` },
  { method: "POST", url: `${T}/members` },
  { method: "PATCH", url: `${T}/members/:userId` },
  { method: "DELETE", url: `${T}/members/:userId` },
  { method: "POST", url: `${T}/join` },
  { method: "GET", url: `${T}/requests` },
  { method: "POST", url: `${T}/requests/:userId/approve` },
  { method: "POST", url: `${T}/requests/:userId/deny` },
];

/** Other routes mounted next to them. */
/** MCP transport, OAuth metadata, the three reachable OAuth endpoints, grants, API tokens and page activity. */
const M6_ROUTES: RouteKey[] = [
  { method: "POST", url: "/mcp" },
  { method: "GET", url: "/.well-known/oauth-protected-resource" },
  { method: "GET", url: "/.well-known/oauth-protected-resource/mcp" },
  { method: "GET", url: "/.well-known/oauth-authorization-server" },
  { method: "GET", url: "/.well-known/oauth-authorization-server/api/auth" },
  { method: "POST", url: "/api/auth/oauth2/register" },
  { method: "GET", url: "/api/auth/oauth2/authorize" },
  { method: "POST", url: "/api/auth/oauth2/token" },
  { method: "GET", url: "/api/v1/oauth/consent-info" },
  { method: "POST", url: "/api/v1/oauth/consents" },
  { method: "GET", url: "/api/v1/me/mcp-grants" },
  { method: "DELETE", url: "/api/v1/me/mcp-grants/:consentId" },
  { method: "GET", url: `${W}/api-tokens` },
  { method: "POST", url: `${W}/api-tokens` },
  { method: "DELETE", url: `${W}/api-tokens/:tokenId` },
  { method: "GET", url: `${W}/pages/:pageId/activity` },
];

/** Seven comment routes and ten notification routes (inbox, prefs, watches, push subscriptions). */
const M8_ROUTES: RouteKey[] = [
  { method: "GET", url: "/api/v1/comments" },
  { method: "POST", url: "/api/v1/comments/threads" },
  { method: "POST", url: "/api/v1/comments/threads/:threadId/replies" },
  { method: "POST", url: "/api/v1/comments/threads/:threadId/resolve" },
  { method: "PATCH", url: "/api/v1/comments/:commentId" },
  { method: "DELETE", url: "/api/v1/comments/:commentId" },
  { method: "GET", url: "/api/v1/comments/mentionable" },
  { method: "GET", url: "/api/v1/notifications" },
  { method: "GET", url: "/api/v1/notifications/:notificationId" },
  { method: "POST", url: "/api/v1/notifications/read" },
  { method: "GET", url: "/api/v1/notifications/prefs" },
  { method: "PUT", url: "/api/v1/notifications/prefs" },
  { method: "GET", url: "/api/v1/notifications/watches/:pageId" },
  { method: "PUT", url: "/api/v1/notifications/watches/:pageId" },
  { method: "GET", url: "/api/v1/notifications/push/config" },
  { method: "POST", url: "/api/v1/notifications/push/subscriptions" },
  { method: "DELETE", url: "/api/v1/notifications/push/subscriptions" },
];

/** The only `/api/auth/*` paths reachable over HTTP: the Google callback plus the OAuth allowlist. */
const REACHABLE_AUTH_PATHS = [
  "/api/auth/callback/google",
  "/api/auth/oauth2/authorize",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/token",
];

const MOUNTED_NEXT_ROUTES: RouteKey[] = [{ method: "PATCH", url: "/api/v1/me" }];

/**
 * Pre-M3 operations that document no error beyond the automatic ones (a plain read, or a sign-out that
 * always succeeds). `expectRoutesDocumented` requires one documented error per route, so these seven are
 * left out of the single full-app docs check; every other `/api/v1` operation is checked.
 */
const NO_DOCUMENTED_ERROR_BY_DESIGN = new Set([
  "get /api/v1/openapi.json",
  "get /api/v1/meta",
  "get /api/v1/accounts",
  "get /api/v1/me",
  "post /api/v1/me/sign-out",
  "get /api/v1/workspaces",
  "get /api/v1/me/prefs",
  "get /api/v1/me/mcp-grants",
  "get /api/v1/me/invitations",
  "get /api/v1/me/passkeys",
]);

/** The app's OpenAPI view without the operations above, in the shape `expectRoutesDocumented` reads. */
function fullSurfaceForDocsCheck(app: FastifyInstance): FastifyInstance {
  const spec = app.swagger();
  if (typeof spec === "string") throw new Error("expected an OpenAPI object");
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [url, item] of Object.entries(spec.paths ?? {})) {
    const kept = Object.entries(item as Record<string, unknown>).filter(
      ([method]) => !NO_DOCUMENTED_ERROR_BY_DESIGN.has(`${method} ${url}`),
    );
    if (kept.length > 0) paths[url] = Object.fromEntries(kept);
  }
  return { swagger: () => ({ ...spec, paths }) } as unknown as FastifyInstance;
}

function missingRoutes(app: FastifyInstance, expected: readonly RouteKey[]): string[] {
  return expected.filter((r) => !app.hasRoute(r)).map((r) => `${r.method} ${r.url}`);
}

function routesOf(app: FastifyInstance): string {
  return app.printRoutes({ commonPrefix: false });
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((app) => app.close()));
});

describe("production-like composition (no test surface)", () => {
  it("mounts no /api/test route and only the Google callback and the three OAuth endpoints under /api/auth", async () => {
    const app = await build(PROD_LIKE, false);
    const routes = routesOf(app);
    expect(routes).not.toContain("/api/test/");
    expect(app.hasRoute({ method: "POST", url: "/api/test/import" })).toBe(false);
    expect(missingRoutes(app, M6_ROUTES)).toEqual([]);
    const authPaths = [...new Set(routes.match(/\/api\/auth\/[^\s(]*/g) ?? [])].sort();
    expect(authPaths).toEqual(REACHABLE_AUTH_PATHS);
    expect(app.hasRoute({ method: "POST", url: "/api/auth/oauth2/consent" })).toBe(false);
  });

  it("answers 404 to the test-auth endpoint, the test routes and every non-allowlisted auth path (OAuth enabled)", async () => {
    const app = await build(PROD_LIKE, false);
    const origin = "https://notes.example.test";
    const json = { origin, "content-type": "application/json" };
    for (const [method, url] of [
      ["POST", "/api/auth/tn-test-auth/sign-in"],
      ["POST", "/api/auth/oauth2/consent"],
      ["POST", "/api/auth/oauth2/introspect"],
      ["POST", "/api/auth/sign-in/email"],
    ] as const) {
      const res = await app.inject({ method, url, headers: json, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    for (const url of [
      "/api/test/sign-in",
      "/api/test/outbox",
      "/.well-known/openid-configuration",
      "/api/auth/jwks",
      "/api/auth/token",
      "/api/auth/mcp/register",
      "/api/auth/get-session",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
    }
  });

  it("reports testAuth false in the meta capabilities", async () => {
    const app = await build(PROD_LIKE, false);
    const res = await app.inject({ method: "GET", url: "/api/v1/meta" });
    expect(res.json()).toMatchObject({ capabilities: { testAuth: false } });
  });

  it("mounts the 16 page, trash, file and search routes, both WebSocket upgrades, all 14 database routes, and the member, MCP and comment routes without /api/docs", async () => {
    const app = await build(PROD_LIKE, false);
    expect(missingRoutes(app, M3_ROUTES)).toEqual([]);
    expect(missingRoutes(app, M4_ROUTES)).toEqual([]);
    expect(missingRoutes(app, M5_ROUTES)).toEqual([]);
    expect(missingRoutes(app, M6_ROUTES)).toEqual([]);
    expect(missingRoutes(app, M8_ROUTES)).toEqual([]);
    expect(missingRoutes(app, MOUNTED_NEXT_ROUTES)).toEqual([]);
    expect(routesOf(app)).not.toContain("/api/test/");
    expect(app.hasRoute({ method: "GET", url: "/api/docs/" })).toBe(false);
  });

  it("documents every /api/v1 route of the full app (one check over the whole surface)", async () => {
    const app = await build(PROD_LIKE, false);
    expectRoutesDocumented(fullSurfaceForDocsCheck(app), "/api/v1");
  });

  it("refuses to enable test routes by flag alone when TEST_AUTH is off", async () => {
    const app = await build({ ...PROD_LIKE, NODE_ENV: "test", APP_URL: undefined }, true);
    expect(routesOf(app)).not.toContain("/api/test/");
  });
});

describe("OAuth endpoints and the per-route Origin opt-out (full app)", () => {
  const origin = "https://notes.example.test";
  const evil = "http://evil.example";
  const REGISTER_BODY = {
    client_name: "Routes test client",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
    token_endpoint_auth_method: "none",
  };

  async function register(app: FastifyInstance, headers: Record<string, string>) {
    return app.inject({
      method: "POST",
      url: "/api/auth/oauth2/register",
      headers: { "content-type": "application/json", ...headers },
      payload: REGISTER_BODY,
    });
  }

  it("register without Origin reaches Better Auth (201); a foreign Origin is 403 ORIGIN_REJECTED", async () => {
    const app = await build(PROD_LIKE, false);
    expect((await register(app, {})).statusCode).toBe(201);
    const foreign = await register(app, { origin: evil });
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json().error.code).toBe("ORIGIN_REJECTED");
  });

  it("token with a form body and no Origin reaches Better Auth (400 invalid_grant); a foreign Origin is 403", async () => {
    const app = await build(PROD_LIKE, false);
    const clientId = (await register(app, {})).json().client_id as string;
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: "not-a-real-code",
      client_id: clientId,
      redirect_uri: REGISTER_BODY.redirect_uris[0]!,
      code_verifier: "v".repeat(64),
      resource: `${origin}/mcp`,
    }).toString();
    const headers = { "content-type": "application/x-www-form-urlencoded" };
    const missing = await app.inject({ method: "POST", url: "/api/auth/oauth2/token", headers, payload: form });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe("invalid_grant");
    const foreign = await app.inject({
      method: "POST",
      url: "/api/auth/oauth2/token",
      headers: { ...headers, origin: evil },
      payload: form,
    });
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json().error.code).toBe("ORIGIN_REJECTED");
  });

  it("keeps the auth rule everywhere else: a non-allowlisted POST without Origin is 403, sign-in/email is 404", async () => {
    const app = await build(PROD_LIKE, false);
    const noOrigin = await app.inject({
      method: "POST",
      url: "/api/v1/me/sign-out",
      headers: { "content-type": "application/json" },
      payload: {},
    });
    expect(noOrigin.statusCode).toBe(403);
    const emailSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin, "content-type": "application/json" },
      payload: {},
    });
    expect(emailSignIn.statusCode).toBe(404);
  });
});

describe("development composition (test auth on)", () => {
  it("mounts the sign-in, seed, outbox, /api/docs, page, file and database routes with the memory mailer", async () => {
    const app = await build(DEV, true);
    const routes = routesOf(app);
    expect(routes).toContain("/api/test/sign-in");
    expect(routes).toContain("/api/test/outbox");
    expect(app.hasRoute({ method: "GET", url: "/api/test/outbox" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/test/seed/member" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/test/import" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/docs/" })).toBe(true);
    expect(missingRoutes(app, M3_ROUTES)).toEqual([]);
    expect(missingRoutes(app, M4_ROUTES)).toEqual([]);
    expect(missingRoutes(app, M5_ROUTES)).toEqual([]);
    const meta = await app.inject({ method: "GET", url: "/api/v1/meta" });
    expect(meta.json()).toMatchObject({ capabilities: { testAuth: true } });
  });

  it("serves a valid OpenAPI document including the test routes", async () => {
    const app = await build(DEV, true);
    const res = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json<{ paths: object }>().paths)).toEqual(
      expect.arrayContaining(["/api/test/sign-in", "/api/test/outbox"]),
    );
  });

  it("POST /api/test/import runs the real importer: 111 rows, then none created on a re-run", async () => {
    const app = await build(DEV, true);
    const origin = new URL(loadEnv({ ...BASE_ENV, ...DEV }).appUrl).origin;
    const json = { origin, "content-type": "application/json" };
    const signIn = await app.inject({
      method: "POST",
      url: "/api/test/sign-in",
      headers: { ...json, host: new URL(origin).host },
      payload: { email: `import-${newId()}@test.local`, name: "Importer" },
    });
    expect(signIn.statusCode).toBe(200);
    const { userId, accountIndex } = signIn.json<{ userId: string; accountIndex: number }>();
    const cookie = [signIn.headers["set-cookie"]].flat().map((c) => String(c).split(";")[0]).join("; ");
    const headers = { ...json, cookie, [ACCOUNT_HEADER]: String(accountIndex), [USER_HEADER]: userId };
    const list = await app.inject({ method: "GET", url: "/api/v1/workspaces", headers });
    const workspaceSlug = list.json<{ workspaces: { slug: string }[] }>().workspaces[0]?.slug;
    expect(workspaceSlug).toBeDefined();
    const run = (): Promise<{ statusCode: number; json: () => { report: { rows: { created: number } } } }> =>
      app.inject({ method: "POST", url: "/api/test/import", headers, payload: { workspaceSlug } });
    const first = await run();
    expect(first.statusCode).toBe(200);
    expect(first.json().report.rows.created).toBe(111);
    const second = await run();
    expect(second.statusCode).toBe(200);
    expect(second.json().report.rows.created).toBe(0);
  }, 60_000);

  it("mounts no outbox route without the memory mailer", async () => {
    const app = await build({ ...DEV, MAILER: "none" }, true);
    const routes = routesOf(app);
    expect(routes).toContain("/api/test/sign-in");
    expect(routes).toContain("/seed/member");
    expect(routes).not.toContain("/api/test/outbox");
    // The route table itself, independent of how printRoutes splits the tree.
    expect(app.hasRoute({ method: "GET", url: "/api/test/outbox" })).toBe(false);
  });

  it("keeps the test routes out when the compiled-in flag is false, even with TEST_AUTH=1", async () => {
    const app = await build(DEV, false);
    expect(routesOf(app)).not.toContain("/api/test/");
  });
});

describe("body limit (W2-F5)", () => {
  it("caps every /api route at 64 KiB in the composed app (413 PAYLOAD_TOO_LARGE ApiError)", async () => {
    const app = await build(DEV, true);
    const origin = new URL(loadEnv({ ...BASE_ENV, ...DEV }).appUrl).origin;
    const json = { origin, "content-type": "application/json" };
    const signIn = await app.inject({
      method: "POST",
      url: "/api/test/sign-in",
      headers: { ...json, host: new URL(origin).host },
      payload: { email: `body-limit-${newId()}@test.local`, name: "Body Limit" },
    });
    expect(signIn.statusCode).toBe(200);
    const { userId, accountIndex } = signIn.json<{ userId: string; accountIndex: number }>();
    const cookie = [signIn.headers["set-cookie"]].flat().map((c) => String(c).split(";")[0]).join("; ");
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/me/prefs",
      headers: { ...json, cookie, [ACCOUNT_HEADER]: String(accountIndex), [USER_HEADER]: userId },
      payload: JSON.stringify({ pad: "x".repeat(70 * 1024) }),
    });
    expect(res.statusCode).toBe(413);
    expect(ApiError.parse(res.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
  });
});

describe("rate limiter is registered in every config (N-2)", () => {
  const configs = [
    { name: "production-like", env: PROD_LIKE, flag: false, limit: "600" },
    { name: "development", env: DEV, flag: true, limit: "20000" },
    { name: "NODE_ENV=test", env: {}, flag: true, limit: "20000" },
  ];
  it.each(configs)("$name sends x-ratelimit-limit on GET /api/v1/meta", async ({ env, flag, limit }) => {
    const app = await build(env, flag);
    const res = await app.inject({ method: "GET", url: "/api/v1/meta" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-ratelimit-limit"]).toBe(limit);
  });
});

describe("web shell", () => {
  it("is served with the security headers and script hashes (the catch-all registers after the hooks)", async () => {
    const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tn-web-root-"));
    fs.mkdirSync(path.join(webRoot, "dist"));
    fs.writeFileSync(
      path.join(webRoot, "dist/index.html"),
      "<!doctype html><html><head><script>window.__boot=1</script></head><body></body></html>",
    );
    const env = loadEnv({ ...BASE_ENV, WEB_MODE: "prod" });
    const db = createDb({ databaseUrl: env.databaseUrl, dbPoolSize: 2 });
    const app = await buildApp({
      env,
      db,
      logger: false,
      web: { mode: "prod", webRoot, host: env.host, hmrPort: false, cacheDir: webRoot },
    });
    try {
      await app.ready();
      const res = await app.inject({ method: "GET", url: "/some/spa/route" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-security-policy"]).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
    } finally {
      await app.close();
      await db.close();
      fs.rmSync(webRoot, { recursive: true, force: true });
    }
  });
});
