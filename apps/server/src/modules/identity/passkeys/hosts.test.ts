import { PasskeyList, type DeviceAccount } from "@tn/core/contracts";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp } from "../../../../test/harness/app.ts";
import { closeTestDb } from "../../../../test/harness/db.ts";
import { ADA, createTestBrowser, errorCodeOf, passkeyIds, tokenOf, type TestBrowser } from "../../../../test/harness/passkey-browser.ts";
import type { TestPasskey } from "../../../../test/harness/passkey.ts";
import { createScratchDb, type ScratchDb } from "../../../../test/harness/scratch-db.ts";
import { newId } from "../../../ids.ts";
import { firstAccountLink, requestSetupLink } from "../setup/link.ts";
import { account as accountTable } from "../tables.ts";

const OLD = "http://localhost:4423";
const NEW = "https://notes.example.com";
const MOVED = { APP_URL: NEW, NODE_ENV: "production", MAILER: "none", PUSH: "none" };

let scratch: ScratchDb;
let before: FastifyInstance;
let after: FastifyInstance;
let afterWithGoogle: FastifyInstance;

const now = (): Date => new Date();

beforeAll(async () => {
  scratch = await createScratchDb("hosts");
  const shared = { DATABASE_URL: scratch.url };
  before = await buildTestApp({ full: { env: { ...shared, APP_URL: OLD } } });
  after = await buildTestApp({ full: { env: { ...shared, ...MOVED } } });
  const google = { GOOGLE_CLIENT_ID: "fake-client-id", GOOGLE_CLIENT_SECRET: "fake-client-secret" };
  afterWithGoogle = await buildTestApp({ full: { env: { ...shared, ...MOVED, ...google } } });
}, 60_000);
afterEach(async () => {
  await scratch.db.pool.query(`TRUNCATE "user", setup_link, workspaces CASCADE`);
});
afterAll(async () => {
  for (const app of [before, after, afterWithGoogle]) await app.close();
  await scratch.drop();
  await closeTestDb();
}, 60_000);

/** Ada's first passkey, made at localhost before APP_URL moved; she gets back in with a recovery link */
async function moveHost(): Promise<{ old: TestPasskey; browser: TestBrowser; as: DeviceAccount; passkey: TestPasskey }> {
  const home = createTestBrowser(before, OLD);
  const old = home.newPasskey();
  const first = tokenOf(await firstAccountLink({ env: { appUrl: OLD }, db: scratch.db, now }));
  expect((await home.setup(first, old, ADA)).statusCode).toBe(204);

  const browser = createTestBrowser(after, NEW);
  const passkey = browser.newPasskey();
  const link = tokenOf(await requestSetupLink({ env: { appUrl: NEW }, db: scratch.db, now }, ADA.email));
  expect((await browser.setup(link, passkey)).statusCode).toBe(204);
  const [as] = await browser.accounts();
  if (as === undefined) throw new Error("not signed in");
  return { old, browser, as, passkey };
}

describe("after APP_URL moved to another host", () => {
  it("lists every passkey with its host and says which ones work here", async () => {
    const { browser, as } = await moveHost();
    const { items } = PasskeyList.parse((await browser.send("GET /api/v1/me/passkeys", undefined, as)).json());
    expect(items.map(({ host, usable }) => ({ host, usable }))).toEqual([
      { host: "localhost", usable: false },
      { host: "notes.example.com", usable: true },
    ]);
  });

  it("keeps the only passkey that works here, and lets the old one go", async () => {
    const { browser, as, passkey } = await moveHost();
    const [oldId, newId] = await passkeyIds(browser, as);
    const refused = await browser.removePasskey(as, newId);
    expect([refused.statusCode, errorCodeOf(refused)]).toEqual([409, "LAST_SIGN_IN_METHOD"]);
    expect((await browser.removePasskey(as, oldId, passkey)).statusCode).toBe(204);
    expect(await passkeyIds(browser, as)).toEqual([newId]);
  });

  it("does not take the old passkey as a confirmation or a sign-in", async () => {
    const { browser, as, old } = await moveHost();
    const here = { origin: NEW, rpId: "notes.example.com" };
    const confirmation = await browser.confirm(as, { action: "add" }, { get: (challenge) => old.get(challenge, here) });
    expect(errorCodeOf(await browser.send("POST /api/v1/me/passkeys/options", { confirmation }, as))).toBe("PASSKEY_REJECTED");
    expect(errorCodeOf(await createTestBrowser(after, NEW).signIn(old))).toBe("PASSKEY_REJECTED");
  });

  it("keeps an old passkey while nothing else would sign the user in, and takes a recent sign-in when Google does", async () => {
    const { browser, as } = await moveHost();
    const [oldId, usableId] = await passkeyIds(browser, as);
    await scratch.db.pool.query("DELETE FROM passkey WHERE id = $1", [usableId]);
    expect(errorCodeOf(await browser.removePasskey(as, oldId))).toBe("LAST_SIGN_IN_METHOD");

    await scratch.db.orm.insert(accountTable).values({ id: newId(), accountId: newId(), providerId: "google", userId: as.userId });
    const withGoogle = createTestBrowser(afterWithGoogle, NEW, browser.jar);
    await scratch.db.pool.query("UPDATE session SET created_at = now() - interval '6 minutes'");
    expect(errorCodeOf(await withGoogle.removePasskey(as, oldId))).toBe("SIGN_IN_AGAIN");
    await scratch.db.pool.query("UPDATE session SET created_at = now()");
    expect((await withGoogle.removePasskey(as, oldId)).statusCode).toBe(204);
  });
});
