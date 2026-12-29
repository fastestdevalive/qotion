import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PasskeyList, SetupLinkInfo, WorkspacesResponse } from "@tn/core/contracts";
import { buildTestApp } from "../../../../test/harness/app.ts";
import { closeTestDb } from "../../../../test/harness/db.ts";
import {
  ADA,
  challengeOf,
  createTestBrowser,
  errorCodeOf,
  tokenOf,
  type TestBrowser,
} from "../../../../test/harness/passkey-browser.ts";
import { createScratchDb, type ScratchDb } from "../../../../test/harness/scratch-db.ts";
import { seedUser } from "../test-helpers.ts";
import { firstAccountLink, requestSetupLink } from "./link.ts";

const ORIGIN = "http://localhost:4422";
const HOUR_MS = 3_600_000;
const env = { appUrl: ORIGIN };

let scratch: ScratchDb;
let app: FastifyInstance;
let browser: TestBrowser;

const now = (): Date => new Date();
const firstToken = async (at: () => Date = now): Promise<string> => tokenOf(await firstAccountLink({ env, db: scratch.db, now: at }));
const recoveryToken = async (email: string, at: () => Date = now): Promise<string> =>
  tokenOf(await requestSetupLink({ env, db: scratch.db, now: at }, email));
const count = async (table: "user" | "passkey" | "setup_link" | "session"): Promise<number> =>
  Number((await scratch.db.pool.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}"`)).rows[0]?.n);

beforeAll(async () => {
  scratch = await createScratchDb("setup");
  // Sign-up is closed for everyone here: the setup link is the one way around it
  app = await buildTestApp({ full: { env: { DATABASE_URL: scratch.url, APP_URL: ORIGIN, SIGNUP_MODE: "invite-only" } } });
}, 60_000);
beforeEach(() => {
  browser = createTestBrowser(app, ORIGIN);
});
afterEach(async () => {
  await scratch.db.pool.query(`TRUNCATE "user", setup_link, workspaces CASCADE`);
});
afterAll(async () => {
  await app.close();
  await scratch.drop();
  await closeTestDb();
}, 60_000);

describe("readSetupLink", () => {
  const read = (token: string) => browser.send("POST /api/v1/setup/link", { token });

  it("tells a first-account link from a recovery link and leaves both usable", async () => {
    const first = await firstToken();
    expect(SetupLinkInfo.parse((await read(first)).json())).toEqual({ user: null });
    expect((await read(first)).statusCode).toBe(200);

    const user = await seedUser(scratch.db, { email: "bea@example.com", name: "Bea" });
    const recovery = await recoveryToken("Bea@Example.com");
    expect(SetupLinkInfo.parse((await read(recovery)).json())).toEqual({ user: { name: user.name, email: user.email } });
  });

  it("answers 410 for an unknown or expired link, and for a first-account link once someone exists", async () => {
    const expired = await firstToken(() => new Date(Date.now() - HOUR_MS - 1000));
    const live = await firstToken();
    expect(errorCodeOf(await read("A".repeat(43)))).toBe("SETUP_LINK_INVALID");
    expect(errorCodeOf(await read(expired))).toBe("SETUP_LINK_INVALID");
    expect((await read(live)).statusCode).toBe(200);
    await seedUser(scratch.db, { email: "bea@example.com", name: "Bea" });
    const late = await read(live);
    expect([late.statusCode, errorCodeOf(late)]).toEqual([410, "SETUP_LINK_INVALID"]);
  });

  it("stores only a hash of the token", async () => {
    const token = await firstToken();
    const { rows } = await scratch.db.pool.query("SELECT * FROM setup_link");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("refuses a request from another origin", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/setup/link",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      payload: JSON.stringify({ token: await firstToken() }),
    });
    expect(errorCodeOf(res)).toBe("ORIGIN_REJECTED");
  });
});

describe("startSetup", () => {
  it("asks the browser for a discoverable passkey with user verification", async () => {
    const res = await browser.startSetup(await firstToken(), ADA);
    expect(res.json()).toMatchObject({
      rp: { id: "localhost" },
      user: { name: ADA.email, displayName: ADA.name },
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    expect(await count("user")).toBe(0);
  });

  it("needs a name and an email for the first account, and a live link", async () => {
    expect(errorCodeOf(await browser.startSetup(await firstToken()))).toBe("VALIDATION_FAILED");
    expect(errorCodeOf(await browser.startSetup("A".repeat(43), ADA))).toBe("SETUP_LINK_INVALID");
  });
});

describe("finishSetup", () => {
  it("creates the first account with an unverified email, signs in, and uses the link up", async () => {
    const token = await firstToken();
    const passkey = browser.newPasskey();
    expect((await browser.setup(token, passkey, { ...ADA, email: "Ada@Example.com" })).statusCode).toBe(204);

    const [account] = await browser.accounts();
    expect(account).toMatchObject({ index: 0, name: ADA.name, email: ADA.email });
    const { rows } = await scratch.db.pool.query(`SELECT email_verified FROM "user"`);
    expect(rows).toEqual([{ email_verified: false }]);
    const workspaces = await browser.send("GET /api/v1/workspaces", undefined, account);
    expect(WorkspacesResponse.parse(workspaces.json()).workspaces).toHaveLength(1);

    const other = createTestBrowser(app, ORIGIN);
    expect(errorCodeOf(await other.setup(token, other.newPasskey(), ADA))).toBe("SETUP_LINK_INVALID");
    expect((await other.signIn(passkey)).statusCode).toBe(204);
    expect(await firstAccountLink({ env, db: scratch.db, now })).toBeNull();
  });

  it("creates one user from two parallel requests, with the same link or with two links", async () => {
    for (const sameLink of [true, false]) {
      const tokenA = await firstToken();
      const tokenB = sameLink ? tokenA : await firstToken();
      const other = createTestBrowser(app, ORIGIN);
      const [startA, startB] = [await browser.startSetup(tokenA, ADA), await other.startSetup(tokenB, ADA)];
      const eve = { name: "Eve", email: "eve@example.com" };
      const results = await Promise.all([
        browser.finishSetup(tokenA, browser.newPasskey().create(challengeOf(startA)), ADA),
        other.finishSetup(tokenB, other.newPasskey().create(challengeOf(startB)), eve),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([204, 410]);
      expect([await count("user"), await count("passkey"), await count("setup_link")]).toEqual([1, 1, 0]);
      await scratch.db.pool.query(`TRUNCATE "user", setup_link, workspaces CASCADE`);
      browser = createTestBrowser(app, ORIGIN);
    }
  });

  it("stores nothing and keeps the link when the passkey fails its check", async () => {
    const token = await firstToken();
    const passkey = browser.newPasskey();
    const bad = [{ origin: "http://localhost:9999" }, { rpId: "evil.example" }, { userVerified: false }];
    for (const overrides of bad) {
      const challenge = challengeOf(await browser.startSetup(token, ADA));
      const res = await browser.finishSetup(token, passkey.create(challenge, overrides), ADA);
      expect([res.statusCode, errorCodeOf(res)]).toEqual([400, "PASSKEY_REJECTED"]);
    }
    expect([await count("user"), await count("passkey"), await count("session")]).toEqual([0, 0, 0]);
    expect((await browser.setup(token, passkey, ADA)).statusCode).toBe(204);
  });

  it("adds a passkey to the account of a recovery link and to no other", async () => {
    const lost = browser.newPasskey();
    await browser.setup(await firstToken(), lost, ADA);
    await seedUser(scratch.db, { email: "bea@example.com", name: "Bea" });

    const token = await recoveryToken(ADA.email);
    const laptop = createTestBrowser(app, ORIGIN);
    const passkey = laptop.newPasskey();
    // The account in the body belongs to first-account links; a recovery link must ignore it
    expect((await laptop.setup(token, passkey, { name: "Bea", email: "bea@example.com" })).statusCode).toBe(204);
    const [account] = await laptop.accounts();
    expect(account).toMatchObject({ email: ADA.email, name: ADA.name });
    const list = await laptop.send("GET /api/v1/me/passkeys", undefined, account);
    expect(PasskeyList.parse(list.json()).items).toHaveLength(2);

    expect(errorCodeOf(await laptop.setup(token, laptop.newPasskey()))).toBe("SETUP_LINK_INVALID");
    expect((await createTestBrowser(app, ORIGIN).signIn(passkey)).statusCode).toBe(204);
  });

  it("does not take a challenge that was started for another link or by a signed-in user", async () => {
    const passkey = browser.newPasskey();
    await browser.setup(await firstToken(), passkey, ADA);
    await seedUser(scratch.db, { email: "bea@example.com", name: "Bea" });
    const token = await recoveryToken("bea@example.com");
    const forOtherLink = challengeOf(await browser.startSetup(await recoveryToken(ADA.email)));
    expect(errorCodeOf(await browser.finishSetup(token, browser.newPasskey().create(forOtherLink)))).toBe("PASSKEY_REJECTED");

    const [ada] = await browser.accounts();
    if (ada === undefined) throw new Error("not signed in");
    const confirmation = await browser.confirm(ada, { action: "add" }, passkey);
    const forAda = challengeOf(await browser.send("POST /api/v1/me/passkeys/options", { confirmation }, ada));
    expect(errorCodeOf(await browser.finishSetup(token, browser.newPasskey().create(forAda)))).toBe("PASSKEY_REJECTED");
    expect(await count("passkey")).toBe(1);
  });

  it("a new recovery link replaces the one before it, and an expired one is refused", async () => {
    await seedUser(scratch.db, { email: "bea@example.com", name: "Bea" });
    const old = await recoveryToken("bea@example.com");
    const expired = await recoveryToken("bea@example.com", () => new Date(Date.now() - HOUR_MS - 1000));
    for (const token of [old, expired]) {
      expect(errorCodeOf(await browser.setup(token, browser.newPasskey()))).toBe("SETUP_LINK_INVALID");
    }
  });
});

describe("requestSetupLink", () => {
  it("explains why there is no link", async () => {
    const deps = { env, db: scratch.db, now };
    await expect(requestSetupLink(deps, "nobody@example.com")).rejects.toThrow("No account has the email");
    await seedUser(scratch.db, { email: "bea@example.com", name: "Bea" });
    await expect(requestSetupLink(deps, undefined)).rejects.toThrow("already exists");
    const onIp = { ...deps, env: { appUrl: "https://192.168.1.20" } };
    await expect(requestSetupLink(onIp, "bea@example.com")).rejects.toThrow("host name");
    expect(await firstAccountLink(onIp)).toBeNull();
  });
});
