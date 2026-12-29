import { ApiError, MeResponse, UserId } from "@tn/core/contracts";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp } from "../../../test/harness/app.ts";
import { closeTestDb, getTestDb } from "../../../test/harness/db.ts";
import { ctxPlugin } from "../../http/ctx.ts";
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
const db = getTestDb();

function makeAuth(): Auth {
  return createAuth({
    db,
    appUrl: APP_URL,
    secret: "s".repeat(40),
    isProduction: false,
    google: null,
    signupMode: { kind: "open" },
    newId,
    extraPlugins: [testAuthPlugin()],
    testAuth: true,
  });
}

function makeApp(auth: Auth): Promise<FastifyInstance> {
  return buildTestApp({
    plugins: [
      {
        plugin: async (app) => {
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

function patchMe(headers: Record<string, string>, payload: unknown): InjectOptions {
  return {
    method: "PATCH",
    url: "/api/v1/me",
    headers: { origin: APP_URL, "content-type": "application/json", ...headers },
    payload: JSON.stringify(payload),
  };
}

function errorCode(res: LightMyRequestResponse): string {
  return ApiError.parse(res.json()).error.code;
}

describe("PATCH /api/v1/me", () => {
  const auth = makeAuth();
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await makeApp(auth);
  });
  afterAll(async () => {
    await app.close();
    await closeTestDb();
  });

  it("sets the trimmed name, returns MeResponse, and GET /me shows it afterwards", async () => {
    const jar = createJar();
    const a = await signIn(auth, jar, "alice");
    const res = await app.inject(patchMe(pin(jar, 0, a), { name: "  Grace Hopper  " }));
    expect(res.statusCode).toBe(200);
    expect(MeResponse.parse(res.json())).toMatchObject({ user: { id: a, name: "Grace Hopper" }, accountIndex: 0 });

    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: pin(jar, 0, a) });
    expect(MeResponse.parse(me.json()).user.name).toBe("Grace Hopper");
  });

  it("accepts exactly 80 characters and rejects 81", async () => {
    const jar = createJar();
    const a = await signIn(auth, jar, "alice");
    const ok = await app.inject(patchMe(pin(jar, 0, a), { name: "n".repeat(80) }));
    expect(ok.statusCode).toBe(200);
    const tooLong = await app.inject(patchMe(pin(jar, 0, a), { name: "n".repeat(81) }));
    expect(tooLong.statusCode).toBe(400);
    expect(errorCode(tooLong)).toBe("VALIDATION_FAILED");
  });

  it.each([
    ["empty", { name: "" }],
    ["whitespace only", { name: "   " }],
    ["missing", {}],
    ["a non-string", { name: 42 }],
    ["an unknown field beside name", { name: "Ada", email: "x@example.com" }],
    ["only an unknown field", { image: "https://example.com/a.png" }],
  ])("rejects %s with VALIDATION_FAILED and leaves the name alone", async (_label, payload) => {
    const jar = createJar();
    const a = await signIn(auth, jar, "alice");
    const res = await app.inject(patchMe(pin(jar, 0, a), payload));
    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe("VALIDATION_FAILED");
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: pin(jar, 0, a) });
    expect(MeResponse.parse(me.json()).user.name).toBe("alice");
  });

  it("requires the account pin (ACCOUNT_REQUIRED without X-TN-Account)", async () => {
    const jar = createJar();
    await signIn(auth, jar, "alice");
    const res = await app.inject(patchMe({ cookie: jar.header() }, { name: "Ada" }));
    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe("ACCOUNT_REQUIRED");
  });

  it("rejects an unauthenticated request and writes nothing", async () => {
    const jar = createJar();
    const a = await signIn(auth, jar, "alice");
    const res = await app.inject(patchMe({ "x-tn-account": "0", "x-tn-user": a }, { name: "Mallory" }));
    expect(res.statusCode).toBe(401);
    expect(errorCode(res)).toBe("ACCOUNT_NOT_SIGNED_IN");
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: pin(jar, 0, a) });
    expect(MeResponse.parse(me.json()).user.name).toBe("alice");
  });

  it("leaves other users untouched", async () => {
    const jar = createJar();
    const a = await signIn(auth, jar, "alice");
    const b = await signIn(auth, jar, "bob");
    const res = await app.inject(patchMe(pin(jar, 0, a), { name: "Alice Renamed" }));
    expect(res.statusCode).toBe(200);
    const bob = await app.inject({ method: "GET", url: "/api/v1/me", headers: pin(jar, 1, b) });
    expect(MeResponse.parse(bob.json())).toMatchObject({ user: { id: b, name: "bob" }, accountIndex: 1 });
  });
});
