import { randomBytes } from "node:crypto";
import { GoogleSignInResponse, PasskeyList, PasskeyRequestOptions, type DeviceAccount } from "@tn/core/contracts";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTestApp } from "../../../../test/harness/app.ts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { challengeOf, createTestBrowser, errorCodeOf, passkeyIds, type TestBrowser } from "../../../../test/harness/passkey-browser.ts";
import { newId } from "../../../ids.ts";
import { account as accountTable } from "../tables.ts";
import { seedUser } from "../test-helpers.ts";

const ORIGIN = "http://localhost:4319";
const FULL_ENV = { APP_URL: ORIGIN, TEST_AUTH: "1", MAILER: "memory" };
const GOOGLE_ENV = { ...FULL_ENV, GOOGLE_CLIENT_ID: "fake-client-id", GOOGLE_CLIENT_SECRET: "fake-client-secret" };
const db = getTestDb();

let app: FastifyInstance;
let googleApp: FastifyInstance;
let browser: TestBrowser;

beforeAll(async () => {
  app = await buildTestApp({ full: { env: FULL_ENV } });
  googleApp = await buildTestApp({ full: { env: GOOGLE_ENV } });
}, 60_000);
beforeEach(() => {
  browser = createTestBrowser(app, ORIGIN);
});
afterEach(() => {
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await app.close();
  await googleApp.close();
  await closeTestDb();
}, 60_000);

async function signInTestUser(on: TestBrowser, label: string): Promise<DeviceAccount> {
  const res = await on.send("POST /api/test/sign-in", { email: `${label}-${newId()}@test.local`, name: label });
  expect(res.statusCode).toBe(200);
  const newest = (await on.accounts()).at(-1);
  if (newest === undefined) throw new Error("not signed in");
  return newest;
}

const linkGoogle = (userId: string) =>
  db.orm.insert(accountTable).values({ id: newId(), accountId: newId(), providerId: "google", userId });

describe("startPasskeySignIn", () => {
  it("gives the same kind of challenge to everyone, also to a browser that is signed in", async () => {
    const as = await signInTestUser(browser, "ada");
    await browser.addPasskey(as, browser.newPasskey());
    for (const who of [browser, createTestBrowser(app, ORIGIN)]) {
      const res = await who.send("POST /api/v1/accounts/passkey/options");
      expect(res.json()).toMatchObject({ rpId: "localhost", userVerification: "required" });
      expect(res.json()).not.toHaveProperty("allowCredentials");
    }
  });

  it("is off, with the setup routes, when APP_URL is an IP address", async () => {
    const onIp = await buildTestApp({ full: { env: { ...FULL_ENV, APP_URL: "http://127.0.0.1:4319" } } });
    try {
      const meta = await onIp.inject({ method: "GET", url: "/api/v1/meta" });
      expect(meta.json()).toMatchObject({ capabilities: { passkey: false } });
      const other = createTestBrowser(onIp, "http://127.0.0.1:4319");
      expect((await other.send("POST /api/v1/accounts/passkey/options")).statusCode).toBe(404);
      expect((await other.send("POST /api/v1/setup/link", { token: "A".repeat(43) })).statusCode).toBe(404);
    } finally {
      await onIp.close();
    }
  });

  it("refuses a device that already holds 5 accounts", async () => {
    for (let i = 0; i < 5; i += 1) await signInTestUser(browser, `full${i}`);
    const res = await browser.send("POST /api/v1/accounts/passkey/options");
    expect([res.statusCode, errorCodeOf(res)]).toEqual([409, "ACCOUNT_LIMIT"]);
  });

  it("leaves Better Auth's own passkey endpoints unmounted", async () => {
    for (const path of ["generate-register-options", "generate-authenticate-options", "list-user-passkeys"]) {
      expect((await browser.send(`GET /api/auth/passkey/${path}`)).statusCode).toBe(404);
    }
    for (const path of ["verify-registration", "verify-authentication", "delete-passkey", "update-passkey"]) {
      expect((await browser.send(`POST /api/auth/passkey/${path}`)).statusCode).toBe(404);
    }
  });
});

describe("finishPasskeySignIn", () => {
  it("signs in next to an account already on the device, and becomes the active session", async () => {
    const owner = await signInTestUser(browser, "ada");
    const passkey = browser.newPasskey();
    await browser.addPasskey(owner, passkey);

    const device = createTestBrowser(app, ORIGIN);
    const first = await signInTestUser(device, "bea");
    const activeBefore = device.jar.cookies.get("tn.session_token");
    expect((await device.signIn(passkey)).statusCode).toBe(204);
    expect((await device.accounts()).map((a) => a.userId)).toEqual([first.userId, owner.userId]);
    // MCP consent acts for the active session, so it must follow the newest sign-in as it does with Google
    const active = device.jar.cookies.get("tn.session_token");
    expect(active).toBeDefined();
    expect(active).not.toBe(activeBefore);
  });

  it("refuses a replayed answer, a foreign origin, a foreign site id and a missing user check", async () => {
    const owner = await signInTestUser(browser, "ada");
    const passkey = browser.newPasskey();
    await browser.addPasskey(owner, passkey);
    const device = createTestBrowser(app, ORIGIN);

    for (const overrides of [{ origin: "http://localhost:9999" }, { rpId: "evil.example" }, { userVerified: false }]) {
      const res = await device.signIn(passkey, overrides);
      expect([res.statusCode, errorCodeOf(res)]).toEqual([400, "PASSKEY_REJECTED"]);
    }
    const start = await device.send("POST /api/v1/accounts/passkey/options");
    const cookies = device.jar.clone();
    const response = passkey.get(PasskeyRequestOptions.parse(start.json()).challenge);
    expect((await device.send("POST /api/v1/accounts/passkey", { response })).statusCode).toBe(204);
    const replay = await createTestBrowser(app, ORIGIN, cookies).send("POST /api/v1/accounts/passkey", { response });
    expect(errorCodeOf(replay)).toBe("PASSKEY_REJECTED");
    const noCookie = await createTestBrowser(app, ORIGIN).send("POST /api/v1/accounts/passkey", { response });
    expect(errorCodeOf(noCookie)).toBe("PASSKEY_REJECTED");
  });

  it("says when this server does not know the passkey", async () => {
    const res = await browser.signIn(browser.newPasskey());
    expect([res.statusCode, errorCodeOf(res)]).toEqual([404, "PASSKEY_UNKNOWN"]);
    expect(await browser.accounts()).toEqual([]);
  });
});

describe("confirmPasskeyChange", () => {
  it("needs a signed-in account, and one that has a passkey", async () => {
    const change = { action: "add" };
    expect(errorCodeOf(await browser.send("POST /api/v1/me/passkeys/confirm", { change }))).toBe("ACCOUNT_REQUIRED");
    const ada = await signInTestUser(browser, "ada");
    expect((await browser.send("POST /api/v1/me/passkeys/confirm", { change }, ada)).statusCode).toBe(404);
  });
});

describe("startAddPasskey", () => {
  it("names the pinned account, not the one that signed in last", async () => {
    const ada = await signInTestUser(browser, "ada");
    await signInTestUser(browser, "bea");
    const res = await browser.send("POST /api/v1/me/passkeys/options", {}, ada);
    expect(res.json()).toMatchObject({ user: { name: ada.email } });
  });

  it("needs a signed-in account", async () => {
    expect(errorCodeOf(await browser.send("POST /api/v1/me/passkeys/options"))).toBe("ACCOUNT_REQUIRED");
  });
});

describe("addPasskey", () => {
  it("refuses a challenge that another account of the same browser started", async () => {
    const ada = await signInTestUser(browser, "ada");
    const bea = await signInTestUser(browser, "bea");
    const forAda = challengeOf(await browser.send("POST /api/v1/me/passkeys/options", {}, ada));
    const res = await browser.send("POST /api/v1/me/passkeys", { response: browser.newPasskey().create(forAda) }, bea);
    expect(errorCodeOf(res)).toBe("PASSKEY_REJECTED");
    expect([await passkeyIds(browser, ada), await passkeyIds(browser, bea)]).toEqual([[], []]);
  });

  it("refuses a credential id that another account already uses", async () => {
    const ada = await signInTestUser(browser, "ada");
    const id = randomBytes(32);
    const original = browser.newPasskey(id);
    await browser.addPasskey(ada, original);

    const mallory = createTestBrowser(app, ORIGIN);
    const as = await signInTestUser(mallory, "mallory");
    expect(errorCodeOf(await mallory.addPasskey(as, mallory.newPasskey(id)))).toBe("PASSKEY_REJECTED");
    expect((await createTestBrowser(app, ORIGIN).signIn(original)).statusCode).toBe(204);
  });
});

describe("listPasskeys", () => {
  it("lists only the pinned account's passkeys, without keys", async () => {
    const ada = await signInTestUser(browser, "ada");
    const bea = await signInTestUser(browser, "bea");
    await browser.addPasskey(ada, browser.newPasskey());
    const res = await browser.send("GET /api/v1/me/passkeys", undefined, ada);
    const { items } = PasskeyList.parse(res.json());
    expect(items).toEqual([{ id: items[0]?.id, name: "Passkey", createdAt: items[0]?.createdAt, host: "localhost", usable: true }]);
    expect(res.json<{ items: object[] }>().items.map((item) => Object.keys(item).sort())).toEqual([["createdAt", "host", "id", "name", "usable"]]);
    expect(await passkeyIds(browser, bea)).toEqual([]);
  });
});

describe("renamePasskey", () => {
  it("renames an own passkey and does not find someone else's", async () => {
    const ada = await signInTestUser(browser, "ada");
    const bea = await signInTestUser(browser, "bea");
    await browser.addPasskey(ada, browser.newPasskey());
    const [id] = await passkeyIds(browser, ada);
    const url = `/api/v1/me/passkeys/${id}`;
    expect((await browser.send(`PATCH ${url}`, { name: " Work laptop " }, ada)).json()).toMatchObject({ id, name: "Work laptop" });
    expect((await browser.send(`PATCH ${url}`, { name: "Stolen" }, bea)).statusCode).toBe(404);
  });
});

describe("removePasskey", () => {
  it("keeps the last way in, also when two removals run at once", async () => {
    const ada = await signInTestUser(browser, "ada");
    const [first, second] = [browser.newPasskey(), browser.newPasskey()];
    await browser.addPasskey(ada, first);
    await browser.addPasskey(ada, second, first);
    const ids = await passkeyIds(browser, ada);
    const results = await Promise.all(ids.map((id) => browser.removePasskey(ada, id, first)));
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    const [last, ...rest] = await passkeyIds(browser, ada);
    expect(rest).toEqual([]);
    // Refused before the browser is asked for a passkey
    const change = { action: "remove", passkeyId: last };
    expect(errorCodeOf(await browser.send("POST /api/v1/me/passkeys/confirm", { change }, ada))).toBe("LAST_SIGN_IN_METHOD");
  });

  it("does not find someone else's passkey", async () => {
    const ada = await signInTestUser(browser, "ada");
    const bea = await signInTestUser(browser, "bea");
    await browser.addPasskey(ada, browser.newPasskey());
    await browser.addPasskey(bea, browser.newPasskey());
    const [id] = await passkeyIds(browser, ada);
    const change = { action: "remove", passkeyId: id };
    expect((await browser.send("POST /api/v1/me/passkeys/confirm", { change }, bea)).statusCode).toBe(404);
    expect((await browser.removePasskey(bea, id)).statusCode).toBe(404);
    expect(await passkeyIds(browser, ada)).toEqual([id]);
  });

  it("counts a Google account only where Google sign-in is on", async () => {
    const ada = await signInTestUser(browser, "ada");
    const passkey = browser.newPasskey();
    await browser.addPasskey(ada, passkey);
    await linkGoogle(ada.userId);
    const [id] = await passkeyIds(browser, ada);
    const refused = await browser.removePasskey(ada, id);
    expect([refused.statusCode, errorCodeOf(refused)]).toEqual([409, "LAST_SIGN_IN_METHOD"]);
    const withGoogle = createTestBrowser(googleApp, ORIGIN, browser.jar);
    expect((await withGoogle.removePasskey(ada, id, passkey)).statusCode).toBe(204);
  });
});

describe("an unverified email", () => {
  /** Runs the whole Google flow, with Google's token endpoint answering for `email`; returns where the browser lands */
  async function googleLanding(device: TestBrowser, email: string, verified = true): Promise<string> {
    const start = await device.send("POST /api/v1/accounts/google", { next: "/" });
    const state = new URL(GoogleSignInResponse.parse(start.json()).url).searchParams.get("state");
    const claims = { sub: newId(), email, email_verified: verified, name: "Google Ada", iss: "https://accounts.google.com", aud: "fake-client-id" };
    const idToken = ["{}", JSON.stringify(claims), "x"].map((part) => Buffer.from(part).toString("base64url")).join(".");
    vi.stubGlobal("fetch", async () => Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, id_token: idToken }));
    const res = await device.send(`GET /api/auth/callback/google?code=abc&state=${state}`);
    return String(res.headers["location"]);
  }

  it("does not let a Google account with the same address into a passkey account, and says why only to its owner", async () => {
    const taken = await seedUser(db, { email: `ada-${newId()}@example.com`, name: "Ada" });
    const device = createTestBrowser(googleApp, ORIGIN);
    expect(await googleLanding(device, taken.email)).toBe("/sign-in?error=google_email_taken");
    expect(await device.accounts()).toEqual([]);
    // Google does not vouch for this one, so the person learns nothing about the address
    expect(await googleLanding(device, taken.email, false)).toBe("/sign-in?error=google");
    expect(await googleLanding(device, `free-${newId()}@example.com`, false)).toBe("/sign-in?error=google");
    expect(await googleLanding(device, `free-${newId()}@example.com`)).toMatch(/^\/sign-in\/done/);
  });
});
