import { AccountsResponse, ApiError, AppSignInCodeResponse, AppSignInResponse, UserId } from "@tn/core/contracts";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildTestApp } from "../../../../test/harness/app.ts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { TEST_SECRET_ENV } from "../../../../test/harness/test-env.ts";
import { ctxPlugin } from "../../../http/ctx.ts";
import { securityPlugin } from "../../../http/security.ts";
import { newId } from "../../../ids.ts";
import { createAuth } from "../../../infra/auth/instance.ts";
import { testAuthPlugin } from "../../../infra/auth/test-auth-plugin.ts";
import { createJar, type Jar } from "../../../infra/auth/test-jar.ts";
import { identityRoutes } from "../routes.ts";
import { createProfileService } from "../service.ts";

const APP_URL = "http://localhost:4321";
const EXPO_URL = "exp://192.168.1.20:8081/--/auth";
const db = getTestDb();
const auth = createAuth({
  db,
  appUrl: APP_URL,
  secret: TEST_SECRET_ENV.BETTER_AUTH_SECRET,
  isProduction: false,
  google: null,
  signupMode: { kind: "open" },
  newId,
  extraPlugins: [testAuthPlugin()],
  testAuth: true,
});

function makeApp(expoGo: boolean): Promise<FastifyInstance> {
  return buildTestApp({
    plugins: [
      {
        plugin: async (app) => {
          await app.register(securityPlugin, { appOrigin: APP_URL, webMode: "off", nodeEnv: "test", scriptHashes: [], hmr: null });
          await app.register(ctxPlugin, { auth, newId });
          await app.register(identityRoutes({ auth, profile: createProfileService({ db }), expoGo }));
        },
      },
    ],
  });
}

let app: FastifyInstance;
let expoApp: FastifyInstance;
beforeAll(async () => {
  app = await makeApp(false);
  expoApp = await makeApp(true);
});
afterEach(() => void vi.useRealTimers());
afterAll(async () => {
  await app.close();
  await expoApp.close();
  await closeTestDb();
});

const verifier = crypto.randomBytes(32).toString("base64url");
const challengeOf = (v: string): string => crypto.createHash("sha256").update(v).digest("base64url");

async function signIn(jar: Jar): Promise<UserId> {
  const res = await jar.post({ auth, appUrl: APP_URL }, "/api/auth/tn-test-auth/sign-in", {
    email: `${newId()}@test.local`,
    name: "ada",
  });
  return UserId.parse(((await res.json()) as { userId: string }).userId);
}

interface PostInput {
  target?: FastifyInstance;
  headers?: Record<string, string>;
}

function post(url: string, payload: object, { target = app, headers = {} }: PostInput = {}): Promise<LightMyRequestResponse> {
  return target.inject({ method: "POST", url, headers: { origin: APP_URL, "content-type": "application/json", ...headers }, payload });
}

const redeem = (code: string, codeVerifier = verifier): Promise<LightMyRequestResponse> =>
  post("/api/v1/accounts/app", { code, codeVerifier });

/** The browser half: a signed-in browser asks for a code. */
async function browserCode(target = app, redirectUri = "qotion://auth"): Promise<{ res: LightMyRequestResponse; userId: UserId }> {
  const jar = createJar();
  const userId = await signIn(jar);
  const headers = { cookie: jar.header(), "x-tn-account": "0", "x-tn-user": userId };
  return { res: await post("/api/v1/me/app-sign-in", { codeChallenge: challengeOf(verifier), redirectUri }, { target, headers }), userId };
}

function codeOf(res: LightMyRequestResponse): string {
  return new URL(AppSignInCodeResponse.parse(res.json()).url).searchParams.get("code") ?? "";
}

const errorCode = (res: LightMyRequestResponse): string => ApiError.parse(res.json()).error.code;

describe("redeemAppSignInCode", () => {
  it("gives the app its own session for the user who confirmed in the browser", async () => {
    const { res, userId } = await browserCode();
    expect(res.statusCode).toBe(200);
    expect(AppSignInCodeResponse.parse(res.json()).url).toMatch(/^qotion:\/\/auth\?code=[\w-]{43}$/);

    const redeemed = await redeem(codeOf(res));
    expect(redeemed.statusCode).toBe(200);
    expect(AppSignInResponse.parse(redeemed.json())).toEqual({ accountIndex: 0 });

    const phone = createJar();
    const headers = new Headers();
    for (const line of [redeemed.headers["set-cookie"] ?? []].flat()) headers.append("set-cookie", line);
    phone.absorb(new Response(null, { headers }));
    const accounts = await app.inject({ method: "GET", url: "/api/v1/accounts", headers: { cookie: phone.header() } });
    expect(AccountsResponse.parse(accounts.json()).accounts.map((a) => a.userId)).toEqual([userId]);
  });

  it("accepts a code once", async () => {
    const code = codeOf((await browserCode()).res);
    const both = await Promise.all([1, 2].map(() => redeem(code)));
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  });

  it("refuses another app's verifier, sets no cookie and burns the code", async () => {
    const code = codeOf((await browserCode()).res);
    const stolen = await redeem(code, "x".repeat(43));
    expect([stolen.statusCode, errorCode(stolen)]).toEqual([401, "INVALID_TOKEN"]);
    expect(stolen.headers["set-cookie"]).toBeUndefined();
    expect((await redeem(code)).statusCode).toBe(401);
  });

  it("refuses a code after a minute", async () => {
    const code = codeOf((await browserCode()).res);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    expect((await redeem(code)).statusCode).toBe(401);
  });

  it("needs the app's origin", async () => {
    const foreign = await post(
      "/api/v1/accounts/app",
      { code: "c".repeat(43), codeVerifier: verifier },
      { headers: { origin: "https://evil.example" } },
    );
    expect(errorCode(foreign)).toBe("ORIGIN_REJECTED");
  });
});

describe("createAppSignInCode", () => {
  it("needs a signed-in browser", async () => {
    const body = { codeChallenge: challengeOf(verifier), redirectUri: "qotion://auth" };
    expect((await post("/api/v1/me/app-sign-in", body)).statusCode).toBe(400);
  });

  it.each(["https://evil.example/auth", "qotion://auth.evil", "exp://host/--/auth?x=", "javascript:alert(1)"])(
    "never sends a code to %s",
    async (redirectUri) => {
      expect((await browserCode(expoApp, redirectUri)).res.statusCode).toBe(400);
    },
  );

  it("sends a code to Expo Go only when the server allows it", async () => {
    expect(errorCode((await browserCode(app, EXPO_URL)).res)).toBe("FORBIDDEN");
    const { res } = await browserCode(expoApp, EXPO_URL);
    expect(AppSignInCodeResponse.parse(res.json()).url.startsWith(`${EXPO_URL}?code=`)).toBe(true);
  });
});
