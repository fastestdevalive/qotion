import { PasskeyId, type DeviceAccount, type PasskeyChange } from "@tn/core/contracts";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildTestApp } from "../../../../test/harness/app.ts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { createTestBrowser, errorCodeOf, passkeyIds, type TestBrowser } from "../../../../test/harness/passkey-browser.ts";
import type { TestPasskey } from "../../../../test/harness/passkey.ts";
import { newId } from "../../../ids.ts";

const ORIGIN = "http://localhost:4319";
const ADD: PasskeyChange = { action: "add" };
const db = getTestDb();

let app: FastifyInstance;
let browser: TestBrowser;

beforeAll(async () => {
  app = await buildTestApp({ full: { env: { APP_URL: ORIGIN, TEST_AUTH: "1", MAILER: "memory" } } });
}, 60_000);
beforeEach(() => {
  browser = createTestBrowser(app, ORIGIN);
});
afterAll(async () => {
  await app.close();
  await closeTestDb();
}, 60_000);

async function signInTestUser(on: TestBrowser, email: string): Promise<DeviceAccount> {
  expect((await on.send("POST /api/test/sign-in", { email, name: "Ada" })).statusCode).toBe(200);
  const newest = (await on.accounts()).at(-1);
  if (newest === undefined) throw new Error("not signed in");
  return newest;
}

async function withPasskey(on: TestBrowser, label: string): Promise<{ as: DeviceAccount; passkey: TestPasskey }> {
  const as = await signInTestUser(on, `${label}-${newId()}@test.local`);
  const passkey = on.newPasskey();
  expect((await on.addPasskey(as, passkey)).statusCode).toBe(204);
  return { as, passkey };
}

const ageSessions = (as: DeviceAccount, minutes: number) =>
  db.pool.query("UPDATE session SET created_at = now() - make_interval(mins => $2) WHERE user_id = $1", [as.userId, minutes]);

const startAdd = (on: TestBrowser, as: DeviceAccount, confirmation?: unknown) =>
  on.send("POST /api/v1/me/passkeys/options", { confirmation }, as);

describe("with a passkey that works here", () => {
  it("needs a passkey check, however recent the sign-in is", async () => {
    const { as, passkey } = await withPasskey(browser, "ada");
    expect((await browser.addPasskey(as, browser.newPasskey(), passkey)).statusCode).toBe(204);
    const [id] = await passkeyIds(browser, as);
    for (const res of [await browser.addPasskey(as, browser.newPasskey()), await browser.removePasskey(as, id)]) {
      expect([res.statusCode, errorCodeOf(res)]).toEqual([403, "PASSKEY_CONFIRM_REQUIRED"]);
    }
    expect(await passkeyIds(browser, as)).toHaveLength(2);
  });

  it("is enough in a session that is weeks old, and opens no new one", async () => {
    const { as, passkey } = await withPasskey(browser, "ada");
    await ageSessions(as, 20 * 24 * 60);
    const session = browser.jar.cookies.get("tn.session_token");
    const confirmation = await browser.confirm(as, ADD, passkey);
    expect((await startAdd(browser, as, confirmation)).statusCode).toBe(200);
    expect(browser.jar.cookies.get("tn.session_token")).toBe(session);
    const { rows } = await db.pool.query("SELECT id FROM session WHERE user_id = $1", [as.userId]);
    expect(rows).toHaveLength(1);
  });

  it("offers only the user's own passkeys", async () => {
    const { as, passkey } = await withPasskey(browser, "ada");
    await withPasskey(browser, "bea");
    const res = await browser.send("POST /api/v1/me/passkeys/confirm", { change: ADD }, as);
    expect(res.json()).toMatchObject({ rpId: "localhost", userVerification: "required", allowCredentials: [{ id: passkey.id }] });
  });

  it("takes a confirmation once, for the change it was asked for", async () => {
    const { as, passkey } = await withPasskey(browser, "ada");
    await browser.addPasskey(as, browser.newPasskey(), passkey);
    const [first, second] = await passkeyIds(browser, as);

    const forAdd = await browser.confirm(as, ADD, passkey);
    expect(errorCodeOf(await browser.send(`DELETE /api/v1/me/passkeys/${second}`, { confirmation: forAdd }, as))).toBe("PASSKEY_REJECTED");
    expect((await startAdd(browser, as, forAdd)).statusCode).toBe(200);
    expect(errorCodeOf(await startAdd(browser, as, forAdd))).toBe("PASSKEY_REJECTED");

    const forFirst = await browser.confirm(as, { action: "remove", passkeyId: PasskeyId.parse(first) }, passkey);
    expect(errorCodeOf(await browser.send(`DELETE /api/v1/me/passkeys/${second}`, { confirmation: forFirst }, as))).toBe("PASSKEY_REJECTED");
    expect(await passkeyIds(browser, as)).toEqual([first, second]);
  });

  it("uses a confirmation up once when two requests race", async () => {
    const { as, passkey } = await withPasskey(browser, "ada");
    const confirmation = await browser.confirm(as, ADD, passkey);
    const results = await Promise.all([startAdd(browser, as, confirmation), startAdd(browser, as, confirmation)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 400]);
  });

  it("refuses another user's passkey, another user's challenge and another session's challenge", async () => {
    const ada = await withPasskey(browser, "ada");
    const bea = await withPasskey(browser, "bea");
    const signedByBea = await browser.confirm(ada.as, ADD, bea.passkey);
    expect(errorCodeOf(await startAdd(browser, ada.as, signedByBea))).toBe("PASSKEY_REJECTED");
    const forBea = await browser.confirm(bea.as, ADD, bea.passkey);
    expect(errorCodeOf(await startAdd(browser, ada.as, forBea))).toBe("PASSKEY_REJECTED");
    const challengeOfBea = await browser.confirm(bea.as, ADD, ada.passkey);
    expect(errorCodeOf(await startAdd(browser, ada.as, challengeOfBea))).toBe("PASSKEY_REJECTED");

    const laptop = createTestBrowser(app, ORIGIN);
    expect((await laptop.signIn(ada.passkey)).statusCode).toBe(204);
    const [adaThere] = await laptop.accounts();
    if (adaThere === undefined) throw new Error("not signed in");
    const elsewhere = await laptop.confirm(adaThere, ADD, ada.passkey);
    expect(errorCodeOf(await startAdd(browser, ada.as, elsewhere))).toBe("PASSKEY_REJECTED");
  });

  it("refuses a sign-in answer, a foreign origin or site id, and a missing user check", async () => {
    const { as, passkey } = await withPasskey(browser, "ada");
    const signIn = await browser.send("POST /api/v1/accounts/passkey/options");
    await browser.confirm(as, ADD, passkey);
    const answer = passkey.get(signIn.json<{ challenge: string }>().challenge);
    expect(errorCodeOf(await startAdd(browser, as, answer))).toBe("PASSKEY_REJECTED");
    for (const overrides of [{ origin: "http://localhost:9999" }, { rpId: "evil.example" }, { userVerified: false }]) {
      const confirmation = await browser.confirm(as, ADD, { get: (challenge) => passkey.get(challenge, overrides) });
      expect(errorCodeOf(await startAdd(browser, as, confirmation))).toBe("PASSKEY_REJECTED");
    }
  });

  it("does not sign anyone in with a confirmation", async () => {
    const { as, passkey } = await withPasskey(browser, "ada");
    await browser.send("POST /api/v1/accounts/passkey/options");
    const response = await browser.confirm(as, ADD, passkey);
    expect(errorCodeOf(await browser.send("POST /api/v1/accounts/passkey", { response }))).toBe("PASSKEY_REJECTED");
  });

  it("refuses a confirmation after 5 minutes", async () => {
    const { as, passkey } = await withPasskey(browser, "ada");
    const confirmation = await browser.confirm(as, ADD, passkey);
    const { rows } = await db.pool.query<{ left: string }>(
      `UPDATE verification SET expires_at = now() - interval '1 second' FROM session s
       WHERE s.user_id = $1 AND identifier LIKE 'passkey-confirm:' || s.id || ':%'
       RETURNING (SELECT extract(epoch FROM v.expires_at - now()) FROM verification v WHERE v.id = verification.id) AS left`,
      [as.userId],
    );
    expect(Number(rows[0]?.left)).toBeGreaterThan(280);
    expect(Number(rows[0]?.left)).toBeLessThanOrEqual(300);
    expect(errorCodeOf(await startAdd(browser, as, confirmation))).toBe("PASSKEY_REJECTED");
  });
});

describe("without a passkey that works here", () => {
  it("needs a sign-in from the last 5 minutes", async () => {
    const email = `ada-${newId()}@test.local`;
    const as = await signInTestUser(browser, email);
    await ageSessions(as, 6);
    const refused = await browser.addPasskey(as, browser.newPasskey());
    expect([refused.statusCode, errorCodeOf(refused)]).toEqual([403, "SIGN_IN_AGAIN"]);
    const change = await browser.send("POST /api/v1/me/passkeys/confirm", { change: ADD }, as);
    expect(change.statusCode).toBe(404);

    const again = await signInTestUser(browser, email);
    await ageSessions(again, 4);
    expect((await browser.addPasskey(again, browser.newPasskey())).statusCode).toBe(204);
  });
});
