import { PageDetail, type PageId } from "@tn/core/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeTestDb, getTestDb } from "../harness/db.ts";
import type { TestServer } from "../harness/server.ts";
import { apiJson, authHeaders, createPage, type UserSession } from "./databases.helpers.ts";
import { lockApi, sealedLock, startLockServer } from "./page-locks.helpers.ts";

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

const sharedPage = (): Promise<PageId> => createPage(server, owner, { teamId: owner.openTeamId, title: "Plan" });

async function canLock(user: UserSession, pageId: PageId): Promise<boolean | undefined> {
  const path = `/api/v1/workspaces/${user.workspaceId}/pages/${pageId}`;
  return PageDetail.parse((await apiJson(server, { method: "GET", path, headers: authHeaders(user, server.origin) })).data).canLock;
}

/** The page's team of one person, which the first look at the tree makes */
async function privateTeam(user: UserSession): Promise<string> {
  const path = `/api/v1/workspaces/${user.workspaceId}/pages/tree`;
  await apiJson(server, { method: "GET", path, headers: authHeaders(user, server.origin) });
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM teams WHERE workspace_id = $1 AND owner_user_id = $2 AND kind = 'personal'`, [user.workspaceId, user.userId]);
  return rows[0]?.id ?? "";
}

describe("who may lock a page", () => {
  it("a member who may not delete a shared page forever may not lock it, and it stays readable", async () => {
    const pageId = await sharedPage();
    const { base } = await lockApi(server, owner, pageId).source();
    const api = lockApi(server, member, pageId);
    for (const res of [await api.call("GET", "/lock/source"), await api.call("POST", "/lock", { base, ...sealedLock() })]) {
      expect([res.status, res.data.error?.code]).toEqual([403, "FORBIDDEN"]);
    }
    expect(await canLock(member, pageId)).toBe(false);
    expect((await api.call("GET", "/lock")).data.error?.code).toBe("PAGE_NOT_LOCKED");
  });

  it("the owner of the team may, and a member may in the own Private section", async () => {
    const shared = await sharedPage();
    const own = await createPage(server, member, { teamId: await privateTeam(member), title: "Diary" });
    for (const [user, pageId] of [[owner, shared], [member, own]] as const) {
      expect(await canLock(user, pageId)).toBe(true);
      expect((await lockApi(server, user, pageId).lock()).res.status).toBe(200);
    }
    expect((await lockApi(server, owner, own).call("GET", "/lock/source")).status).toBe(404);
  });

  it("a page in Trash can't be locked", async () => {
    const pageId = await sharedPage();
    const { base } = await lockApi(server, owner, pageId).source();
    await apiJson(server, { method: "POST", path: `/api/v1/workspaces/${owner.workspaceId}/pages/${pageId}/trash`, headers: authHeaders(owner, server.origin), body: {} });
    expect(await canLock(owner, pageId)).toBe(false);
    expect((await lockApi(server, owner, pageId).call("POST", "/lock", { base, ...sealedLock() })).data.error?.code).toBe("PAGE_TRASHED");
  });
});
