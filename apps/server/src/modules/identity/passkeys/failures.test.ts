import type { DeviceAccount } from "@tn/core/contracts";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildTestApp } from "../../../../test/harness/app.ts";
import { closeTestDb } from "../../../../test/harness/db.ts";
import { ADA, createTestBrowser, errorCodeOf, tokenOf, type TestBrowser } from "../../../../test/harness/passkey-browser.ts";
import type { TestPasskey } from "../../../../test/harness/passkey.ts";
import { createScratchDb, type ScratchDb } from "../../../../test/harness/scratch-db.ts";
import { firstAccountLink, requestSetupLink } from "../setup/link.ts";

const ORIGIN = "http://localhost:4424";
const INTERNAL = [500, "INTERNAL"];

let scratch: ScratchDb;
let app: FastifyInstance;
let browser: TestBrowser;

const deps = () => ({ env: { appUrl: ORIGIN }, db: scratch.db, now: () => new Date() });
const outcome = (res: Awaited<ReturnType<TestBrowser["send"]>>) => [res.statusCode, errorCodeOf(res)];

/** Makes the database refuse one kind of write until the test ends */
async function breakWrites(table: "passkey" | "session" | "setup_link", operation: "INSERT" | "UPDATE"): Promise<void> {
  await scratch.db.pool.query(`CREATE TRIGGER broken BEFORE ${operation} ON ${table} FOR EACH ROW EXECUTE FUNCTION broken()`);
}

async function repairWrites(): Promise<void> {
  for (const table of ["passkey", "session", "setup_link"]) await scratch.db.pool.query(`DROP TRIGGER IF EXISTS broken ON ${table}`);
}

beforeAll(async () => {
  scratch = await createScratchDb("failures");
  await scratch.db.pool.query("CREATE FUNCTION broken() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$");
  app = await buildTestApp({ full: { env: { DATABASE_URL: scratch.url, APP_URL: ORIGIN } } });
}, 60_000);
beforeEach(() => {
  browser = createTestBrowser(app, ORIGIN);
});
afterEach(async () => {
  await repairWrites();
  await scratch.db.pool.query(`TRUNCATE "user", setup_link, workspaces CASCADE`);
});
afterAll(async () => {
  await app.close();
  await scratch.drop();
  await closeTestDb();
}, 60_000);

async function firstAccount(): Promise<{ as: DeviceAccount; passkey: TestPasskey }> {
  const passkey = browser.newPasskey();
  expect((await browser.setup(tokenOf(await firstAccountLink(deps())), passkey, ADA)).statusCode).toBe(204);
  const [as] = await browser.accounts();
  if (as === undefined) throw new Error("not signed in");
  return { as, passkey };
}

describe("a database error is a server error, not a rejected passkey", () => {
  it.each([["passkey", "UPDATE"], ["session", "INSERT"]] as const)("signing in, on %s %s", async (table, operation) => {
    const { passkey } = await firstAccount();
    const device = createTestBrowser(app, ORIGIN);
    await breakWrites(table, operation);
    expect(outcome(await device.signIn(passkey))).toEqual(INTERNAL);
    await repairWrites();
    expect((await device.signIn(passkey)).statusCode).toBe(204);
  });

  it("adding a passkey", async () => {
    const { as, passkey } = await firstAccount();
    await breakWrites("passkey", "INSERT");
    expect(outcome(await browser.addPasskey(as, browser.newPasskey(), passkey))).toEqual(INTERNAL);
  });

  it("confirming a change", async () => {
    const { as, passkey } = await firstAccount();
    await breakWrites("passkey", "UPDATE");
    expect(outcome(await browser.addPasskey(as, browser.newPasskey(), passkey))).toEqual(INTERNAL);
  });

  it("using a setup link, which still works afterwards", async () => {
    const token = tokenOf(await firstAccountLink(deps()));
    for (const table of ["passkey", "session"] as const) {
      await breakWrites(table, "INSERT");
      expect(outcome(await browser.setup(token, browser.newPasskey(), ADA))).toEqual(INTERNAL);
      await repairWrites();
    }
    expect((await browser.setup(token, browser.newPasskey(), ADA)).statusCode).toBe(204);
  });
});

describe("requestSetupLink", () => {
  it("keeps the previous recovery link when the new one cannot be stored", async () => {
    await firstAccount();
    const token = tokenOf(await requestSetupLink(deps(), ADA.email));
    await breakWrites("setup_link", "INSERT");
    await expect(requestSetupLink(deps(), ADA.email)).rejects.toThrow();
    expect((await browser.send("POST /api/v1/setup/link", { token })).statusCode).toBe(200);
  });
});
