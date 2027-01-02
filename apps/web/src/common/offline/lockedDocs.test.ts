import "fake-indexeddb/auto";
import { PageId, UserId, WorkspaceId } from "@tn/core/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { closeUserResources, getUserDb } from "./db.ts";
import { docName, docNames, userDbName } from "./keys.ts";
import { dropLockedCopies } from "./lockedDocs.ts";

const userId = UserId.parse("01950000-0000-7000-8000-0000000000b1");
const workspaceId = WorkspaceId.parse("01950000-0000-7000-8000-000000000001");
const page = (n: number): PageId => PageId.parse(`01950000-0000-7000-8000-00000000010${n}`);

afterEach(() => closeUserResources(userId));

async function store(name: string): Promise<void> {
  const doc = new Y.Doc();
  doc.getText("t").insert(0, "readable");
  const persistence = new IndexeddbPersistence(name, doc);
  await persistence.whenSynced;
  await persistence.destroy();
}

async function register(pageId: PageId, pending: boolean): Promise<void> {
  const row = { v: 1 as const, docName: docName(userId, pageId), workspaceId, pending, updatedAt: "2026-12-09T10:00:00.000Z" };
  await (await getUserDb(userId)).put("docs", row, pageId);
}

const copiesOf = async (pageId: PageId): Promise<string[]> =>
  (await indexedDB.databases()).flatMap(({ name }) => (name?.startsWith(`${userDbName(userId)}:${pageId}`) === true ? [name] : []));

describe("dropLockedCopies", () => {
  it("deletes the copies of locked pages, but not one with unsent edits or of another page", async () => {
    const [sent, unsent, open] = [page(1), page(2), page(3)];
    for (const pageId of [sent, unsent, open]) await store(docName(userId, pageId));
    await register(sent, false);
    await register(unsent, true);
    await register(open, false);
    await dropLockedCopies(userId, [sent, unsent]);
    expect(await copiesOf(sent)).toEqual([]);
    expect(await copiesOf(unsent)).toEqual([docName(userId, unsent)]);
    expect(await copiesOf(open)).toEqual([docName(userId, open)]);
    expect(await (await getUserDb(userId)).getAllKeys("docs")).toEqual([unsent, open]);
  });

  it("deletes the copy of every editor version, a newer one included", async () => {
    const pageId = page(4);
    const names = [...docNames(userId, pageId), `${userDbName(userId)}:${pageId}:s999`];
    for (const name of names) await store(name);
    await register(pageId, false);
    expect((await copiesOf(pageId)).sort()).toEqual([...names].sort());
    await dropLockedCopies(userId, [pageId]);
    expect(await copiesOf(pageId)).toEqual([]);
  });

  it("deletes a copy that lost its row, as when the tab closed halfway", async () => {
    const pageId = page(5);
    await store(docName(userId, pageId));
    await dropLockedCopies(userId, [pageId]);
    expect(await copiesOf(pageId)).toEqual([]);
  });
});
