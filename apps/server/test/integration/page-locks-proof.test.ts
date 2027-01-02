import { randomBytes } from "node:crypto";
import type { PageId } from "@tn/core/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeTestDb, getTestDb } from "../harness/db.ts";
import type { TestServer } from "../harness/server.ts";
import { createPage, type UserSession } from "./databases.helpers.ts";
import { columnsWith, envelope, lockApi, sealedBody, secretOf, startLockServer } from "./page-locks.helpers.ts";

const { pool } = getTestDb();
let server: TestServer;
let owner: UserSession;
let member: UserSession;

beforeAll(async () => {
  ({ server, owner, member } = await startLockServer());
});

afterAll(async () => {
  await server.close();
  await closeTestDb();
});

type Writes = Record<"body" | "key" | "remove", [method: string, path: string, body: unknown]>;

const wrong = (): string => randomBytes(32).toString("base64");

/** A page of the shared team, locked by its owner; the member may edit it and does not know the password */
async function lockedPage() {
  const pageId: PageId = await createPage(server, owner, { teamId: owner.openTeamId, title: "Plan" });
  const { ydoc, schemaVersion } = await lockApi(server, owner, pageId).source();
  const { envelope: sealed } = await lockApi(server, owner, pageId).lock();
  const { keyId } = sealed.key;
  const writes = (writeSecret: string | undefined, o: { keyId?: string; baseRevision?: number } = {}): Writes => {
    const by = { keyId, baseRevision: 1, ...o, writeSecret };
    return {
      body: ["PUT", "/lock/body", { ...by, body: sealedBody() }],
      key: ["PUT", "/lock/key", { writeSecret, baseRevision: by.baseRevision, key: envelope(by.keyId).key }],
      remove: ["POST", "/lock/remove", { ...by, schemaVersion, ydoc }],
    };
  };
  return { pageId, keyId, sealed, writes };
}

describe("writing to a locked page without its password", () => {
  it.each(["body", "key", "remove"] as const)("is refused and changes nothing (%s)", async (write) => {
    const { pageId, sealed, writes } = await lockedPage();
    const api = lockApi(server, member, pageId);
    // Everything but the secret can be read by everyone who may open the page
    expect((await api.state()).envelope).toEqual(sealed);
    const res = await api.call(...writes(wrong())[write]);
    expect([res.status, res.data.error?.code]).toEqual([403, "WRONG_LOCK_KEY"]);
    expect((await api.call(...writes(undefined)[write])).status).toBe(400);
    expect(await api.state()).toEqual({ envelope: sealed, revision: 1 });
  });

  it("is open to an editor who knows the password, whoever locked the page", async () => {
    const { pageId, keyId, writes } = await lockedPage();
    const api = lockApi(server, member, pageId);
    const secret = secretOf(keyId);
    expect((await api.call(...writes(secret).body)).data).toEqual({ revision: 2 });
    expect((await api.call(...writes(secret, { baseRevision: 2 }).key)).data).toEqual({ revision: 3 });
    expect((await api.call(...writes(secret, { baseRevision: 3 }).remove)).status).toBe(200);
  });
});

describe("the secret of a lock", () => {
  it("stays the same under a new password, so a tab that was open keeps saving, and a wrong one stays wrong", async () => {
    const { pageId, keyId, writes } = await lockedPage();
    const api = lockApi(server, owner, pageId);
    await api.call(...writes(secretOf(keyId)).key);
    expect((await api.call(...writes(wrong(), { baseRevision: 2 }).body)).data.error?.code).toBe("WRONG_LOCK_KEY");
    // Saved from the revision before the change: the tab reads the newer one and tries again
    expect((await api.call(...writes(secretOf(keyId)).body)).data.error?.code).toBe("STALE_VERSION");
    expect((await api.call(...writes(secretOf(keyId), { baseRevision: 2 }).body)).data).toEqual({ revision: 3 });
  });

  it("does not fit the next lock of the page", async () => {
    const { pageId, keyId, writes } = await lockedPage();
    const api = lockApi(server, owner, pageId);
    await api.call(...writes(secretOf(keyId)).remove);
    const { envelope: next } = await api.lock();
    expect((await api.call(...writes(secretOf(keyId)).body)).data.error?.code).toBe("STALE_VERSION");
    expect((await api.call(...writes(secretOf(keyId), { keyId: next.key.keyId }).body)).data.error?.code).toBe("WRONG_LOCK_KEY");
    expect((await api.state()).envelope).toEqual(next);
  });

  it("is stored as a hash only and comes back in no answer", async () => {
    const { pageId, keyId, writes } = await lockedPage();
    const api = lockApi(server, owner, pageId);
    const secret = secretOf(keyId);
    const answers = [
      await api.call(...writes(secret).body),
      await api.call(...writes(secret, { baseRevision: 2 }).key),
      await api.call(...writes(secret, { baseRevision: 9 }).key),
      await api.call("PUT", "/lock/body", { writeSecret: secret, keyId: "not an id" }),
      await api.call("GET", "/lock"),
    ];
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 409, 400, 200]);
    expect(JSON.stringify(answers)).not.toContain(secret);
    expect(JSON.stringify(answers)).not.toContain("writeHash");
    for (const form of [secret, Buffer.from(secret, "base64").toString("hex")]) expect(await columnsWith(pool, form)).toEqual([]);
  });
});
