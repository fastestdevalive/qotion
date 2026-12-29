import { AccountsResponse, ApiError, GoogleSignInResponse, MeResponse, UserId } from "@tn/core/contracts";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp } from "../../../test/harness/app.ts";
import { closeTestDb, getTestDb } from "../../../test/harness/db.ts";
import { createTestPasskey } from "../../../test/harness/passkey.ts";
import { ctxPlugin } from "../../http/ctx.ts";
import { rateLimitPlugin } from "../../http/rate-limit.ts";
import { securityPlugin } from "../../http/security.ts";
import { newId } from "../../ids.ts";
import { createAuth } from "../../infra/auth/instance.ts";
import type { Auth } from "../../infra/auth/port.ts";
import { testAuthPlugin } from "../../infra/auth/test-auth-plugin.ts";
import { createJar, type Jar } from "../../infra/auth/test-jar.ts";
import { identityRoutes } from "./routes.ts";
import { createPasskeyService } from "./passkeys/service.ts";
import { createSetupService } from "./setup/service.ts";
import { createProfileService } from "./service.ts";

const APP_URL = "http://localhost:4321";
const FAKE_GOOGLE = { clientId: "fake-client-id", clientSecret: "fake-client-secret" };
const db = getTestDb();

function makeAuth(google: typeof FAKE_GOOGLE | null): Auth {
  return createAuth({
    db,
    appUrl: APP_URL,
    secret: "s".repeat(40),
    isProduction: false,
    google,
    signupMode: { kind: "open" },
    newId,
    extraPlugins: [testAuthPlugin()],
    testAuth: true,
  });
}

function makeApp(auth: Auth, opts: { rateLimit?: boolean } = {}): Promise<FastifyInstance> {
  return buildTestApp({
    plugins: [
      {
        plugin: async (app) => {
          if (opts.rateLimit === true) await app.register(rateLimitPlugin, {});
          await app.register(securityPlugin, {
            appOrigin: APP_URL,
            webMode: "off",
            nodeEnv: "test",
            scriptHashes: [],
            hmr: null,
          });
          await app.register(ctxPlugin, { auth, newId });
          await app.register(identityRoutes({ auth, profile: createProfileService({ db }), passkeys: createPasskeyService({ db, auth }), setup: createSetupService({ db, auth, now: () => new Date() }) }));
        },
      },
    ],
  });
}

async function signIn(auth: Auth, jar: Jar, label: string): Promise<UserId> {
  const res = await jar.post({ auth, appUrl: APP_URL }, "/api/auth/tn-test-auth/sign-in", {
    email: `${label}-${newId()}@test.local`,
    name: label,
  });
  expect(res.status).toBe(200);
  const body: unknown = await res.json();
  return UserId.parse((body as { userId: string }).userId);
}

function pin(jar: Jar, index: number, userId: string): Record<string, string> {
  return { cookie: jar.header(), "x-tn-account": String(index), "x-tn-user": userId };
}

function cookieJar(res: LightMyRequestResponse, into: Jar): void {
  const headers = new Headers();
  const raw = res.headers["set-cookie"];
  for (const line of Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]) headers.append("set-cookie", line);
  into.absorb(new Response(null, { headers }));
}

function errorCode(res: LightMyRequestResponse): string {
  return ApiError.parse(res.json()).error.code;
}

const post = (headers: Record<string, string>, url: string, payload: unknown): InjectOptions => ({
  method: "POST",
  url,
  headers: { origin: APP_URL, "content-type": "application/json", ...headers },
  payload: JSON.stringify(payload),
});

describe("identity routes", () => {
  const auth = makeAuth(null);
  const googleAuth = makeAuth(FAKE_GOOGLE);
  let app: FastifyInstance;
  let googleApp: FastifyInstance;

  beforeAll(async () => {
    app = await makeApp(auth);
    googleApp = await makeApp(googleAuth);
  });
  afterAll(async () => {
    await app.close();
    await googleApp.close();
    await closeTestDb();
  });

  describe("listAccounts", () => {
    it("is empty for an empty jar and needs no pin headers", async () => {
      const res = await app.inject({ method: "GET", url: "/api/v1/accounts" });
      expect(res.statusCode).toBe(200);
      expect(AccountsResponse.parse(res.json())).toEqual({ accounts: [] });
    });

    it("lists signed-in accounts in sign-in order", async () => {
      const jar = createJar();
      const a = await signIn(auth, jar, "alice");
      const b = await signIn(auth, jar, "bob");
      const res = await app.inject({ method: "GET", url: "/api/v1/accounts", headers: { cookie: jar.header() } });
      expect(res.statusCode).toBe(200);
      const body = AccountsResponse.parse(res.json());
      expect(body.accounts.map((x) => [x.index, x.userId])).toEqual([[0, a], [1, b]]);
      expect(body.accounts[0]?.name).toBe("alice");
    });
  });

  describe("getMe", () => {
    it("returns the pinned user and index", async () => {
      const jar = createJar();
      const a = await signIn(auth, jar, "alice");
      const res = await app.inject({ method: "GET", url: "/api/v1/me", headers: pin(jar, 0, a) });
      expect(res.statusCode).toBe(200);
      const body = MeResponse.parse(res.json());
      expect(body.user.id).toBe(a);
      expect(body.accountIndex).toBe(0);
    });

    it("rejects a request without pin headers with ACCOUNT_REQUIRED", async () => {
      const jar = createJar();
      await signIn(auth, jar, "alice");
      const res = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: jar.header() } });
      expect(res.statusCode).toBe(400);
      expect(errorCode(res)).toBe("ACCOUNT_REQUIRED");
    });
  });

  describe("signOutMe", () => {
    it("answers 204 and clears the session cookie", async () => {
      const jar = createJar();
      const a = await signIn(auth, jar, "alice");
      const res = await app.inject(post(pin(jar, 0, a), "/api/v1/me/sign-out", {}));
      expect(res.statusCode).toBe(204);
      expect(res.headers["set-cookie"]).toBeDefined();
    });

    it("rejects a foreign Origin with 403 ORIGIN_REJECTED", async () => {
      const jar = createJar();
      const a = await signIn(auth, jar, "alice");
      const req = post(pin(jar, 0, a), "/api/v1/me/sign-out", {});
      const res = await app.inject({ ...req, headers: { ...req.headers, origin: "https://evil.example" } });
      expect(res.statusCode).toBe(403);
      expect(errorCode(res)).toBe("ORIGIN_REJECTED");
    });

    it("shifts indexes over HTTP: signing out A makes B account 0 and A's pin a mismatch", async () => {
      const jar = createJar();
      const a = await signIn(auth, jar, "alice");
      const b = await signIn(auth, jar, "bob");
      const stale = jar.clone();

      const first = await app.inject({ method: "GET", url: "/api/v1/me", headers: pin(jar, 0, a) });
      expect(MeResponse.parse(first.json()).user.id).toBe(a);

      const out = await app.inject(post(pin(jar, 0, a), "/api/v1/me/sign-out", {}));
      expect(out.statusCode).toBe(204);
      cookieJar(out, jar);

      const old = await app.inject({ method: "GET", url: "/api/v1/me", headers: pin(jar, 0, a) });
      expect(old.statusCode).toBe(409);
      expect(errorCode(old)).toBe("ACCOUNT_MISMATCH");

      const shifted = await app.inject({ method: "GET", url: "/api/v1/me", headers: pin(jar, 0, b) });
      expect(shifted.statusCode).toBe(200);
      expect(MeResponse.parse(shifted.json())).toMatchObject({ user: { id: b }, accountIndex: 0 });

      // Replaying A's pre-sign-out cookies: the revoked session no longer counts (S2-11).
      const replay = await app.inject({ method: "GET", url: "/api/v1/accounts", headers: { cookie: stale.header() } });
      expect(AccountsResponse.parse(replay.json()).accounts.map((x) => x.userId)).toEqual([b]);

      const missing = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: jar.header() } });
      expect(missing.statusCode).toBe(400);
      expect(errorCode(missing)).toBe("ACCOUNT_REQUIRED");
    });
  });

  describe("startGoogleSignIn", () => {
    it("is 404 NOT_FOUND when Google is not configured", async () => {
      const res = await app.inject(post({}, "/api/v1/accounts/google", { next: "/u/0/w/home" }));
      expect(res.statusCode).toBe(404);
      expect(errorCode(res)).toBe("NOT_FOUND");
    });

    it("returns a Google URL and the OAuth state cookie when configured", async () => {
      const res = await googleApp.inject(post({}, "/api/v1/accounts/google", { next: "/u/0/w/home" }));
      expect(res.statusCode).toBe(200);
      const { url } = GoogleSignInResponse.parse(res.json());
      expect(new URL(url).host).toBe("accounts.google.com");
      expect(res.headers["set-cookie"]).toBeDefined();
    });

    it.each(["//evil.example", "/\\evil", "https://evil.example", "javascript:x"])(
      "rejects next=%s with 400 VALIDATION_FAILED",
      async (next) => {
        const res = await googleApp.inject(post({}, "/api/v1/accounts/google", { next }));
        expect(res.statusCode).toBe(400);
        expect(errorCode(res)).toBe("VALIDATION_FAILED");
      },
    );

    it("a device holding 5 accounts gets 409 ACCOUNT_LIMIT, and a device with 4 can still start (S2)", async () => {
      const jar = createJar();
      for (let i = 0; i < 4; i += 1) await signIn(googleAuth, jar, `acct${i}`);
      const four = await googleApp.inject(post({ cookie: jar.header() }, "/api/v1/accounts/google", { next: "/" }));
      expect(four.statusCode).toBe(200);
      await signIn(googleAuth, jar, "acct4");
      const five = await googleApp.inject(post({ cookie: jar.header() }, "/api/v1/accounts/google", { next: "/" }));
      expect(five.statusCode).toBe(409);
      expect(errorCode(five)).toBe("ACCOUNT_LIMIT");
    });

    it("is rate limited on the auth bucket", async () => {
      const limited = await makeApp(makeAuth(null), { rateLimit: true });
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 21; i += 1) {
          statuses.push((await limited.inject(post({}, "/api/v1/accounts/google", { next: "/" }))).statusCode);
        }
        expect(statuses.slice(0, 20).every((s) => s === 404)).toBe(true);
        expect(statuses[20]).toBe(429);
      } finally {
        await limited.close();
      }
    });
  });

  const passkey = createTestPasskey({ origin: APP_URL, rpId: "localhost" });
  it.each<[string, unknown]>([
    ["/api/v1/accounts/passkey/options", {}],
    ["/api/v1/accounts/passkey", { response: passkey.get("challenge") }],
    ["/api/v1/setup/link", { token: "A".repeat(43) }],
    ["/api/v1/setup/options", { token: "A".repeat(43) }],
    ["/api/v1/setup", { token: "A".repeat(43), response: passkey.create("challenge") }],
  ])("limits %s on the same auth bucket", async (url, body) => {
    const limited = await makeApp(makeAuth(null), { rateLimit: true });
    try {
      for (let i = 0; i < 20; i += 1) await limited.inject(post({}, "/api/v1/accounts/google", { next: "/" }));
      const res = await limited.inject(post({}, url, body));
      expect([res.statusCode, errorCode(res)]).toEqual([429, "RATE_LIMITED"]);
    } finally {
      await limited.close();
    }
  });

  describe("googleCallback", () => {
    it("redirects to /sign-in?error=google when the state is bad", async () => {
      for (const server of [googleApp, app]) {
        const res = await server.inject({ method: "GET", url: "/api/auth/callback/google?code=abc&state=bad" });
        expect(res.statusCode).toBe(302);
        expect(res.headers["location"]).toBe("/sign-in?error=google");
        expect(res.headers["set-cookie"]).toBeUndefined();
      }
    });

    it("a device holding 5 accounts is sent to /sign-in?error=account_limit before Better Auth sees the callback (S2)", async () => {
      const jar = createJar();
      for (let i = 0; i < 5; i += 1) await signIn(googleAuth, jar, `full${i}`);
      const res = await googleApp.inject({
        method: "GET",
        url: "/api/auth/callback/google?code=abc&state=bad",
        headers: { cookie: jar.header() },
      });
      expect(res.statusCode).toBe(302);
      expect(res.headers["location"]).toBe("/sign-in?error=account_limit");
      expect(res.headers["set-cookie"]).toBeUndefined();
    });

    it("redirects to /sign-in?error=google when Google reports an error", async () => {
      const res = await googleApp.inject({ method: "GET", url: "/api/auth/callback/google?error=access_denied" });
      expect(res.statusCode).toBe(302);
      expect(res.headers["location"]).toBe("/sign-in?error=google");
    });
  });

  describe("unmounted Better Auth surface (S2-01, S2-09)", () => {
    const routes: Array<[string, string]> = [
      ["GET", "/api/auth/get-session"],
      ["GET", "/api/auth/list-sessions"],
      ["POST", "/api/auth/update-user"],
      ["POST", "/api/auth/sign-in/social"],
      ["POST", "/api/auth/sign-in/email"],
      ["GET", "/api/auth/multi-session/list-device-sessions"],
      ["POST", "/api/auth/tn-test-auth/sign-in"],
      ["POST", "/api/auth/oauth2/register"],
      ["POST", "/api/auth/oauth2/token"],
      ["GET", "/.well-known/oauth-authorization-server"],
      ["GET", "/.well-known/oauth-protected-resource"],
      ["GET", "/api/auth/jwks"],
    ];
    it.each(routes)("%s %s is 404 with no Set-Cookie", async (method, url) => {
      const res = await googleApp.inject(
        method === "POST"
          ? post({}, url, { email: "x@test.local", name: "x" })
          : { method: "GET", url },
      );
      expect(res.statusCode).toBe(404);
      expect(res.headers["set-cookie"]).toBeUndefined();
    });
  });
});
