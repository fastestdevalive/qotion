import { randomUUID } from "node:crypto";
import { parseCollabStateless, type PageId } from "@tn/core/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { closeTestDb, getTestDb } from "../harness/db.ts";
import type { TestServer } from "../harness/server.ts";
import { apiJson, authHeaders, createPage, type UserSession } from "./databases.helpers.ts";
import { columnsWith, envelope, lockApi, openTab, sealedBody, sealedLock, secretOf, startLockServer, type } from "./page-locks.helpers.ts";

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

const newPage = (title = "Diary"): Promise<PageId> => createPage(server, owner, { teamId: owner.openTeamId, title });
const newMarker = (): string => `marker${randomUUID().replaceAll("-", "")}`;
const paragraph = (text: string, id = randomUUID()) => [{ id, type: "paragraph" as const, content: text }];

/** A page whose body holds `text`, saved and derived */
async function writtenPage(text: string): Promise<{ pageId: PageId; doc: Y.Doc }> {
  const pageId = await newPage();
  const tab = await openTab(server, owner, { pageId });
  type(tab, [
    ...paragraph(text),
    { id: randomUUID(), type: "paragraph", content: [{ type: "text", text: "for ", styles: {} }, { type: "mention", props: { userId: member.userId } }] },
  ]);
  await vi.waitFor(async () => expect(await columnsWith(pool, text)).toContain("public.page_docs.body_text"), { timeout: 20_000, interval: 200 });
  tab.close();
  return { pageId, doc: tab.doc };
}

describe("locking a page", () => {
  it("leaves no readable copy of the body in any column, and none comes back", async () => {
    const marker = newMarker();
    const { pageId } = await writtenPage(marker);
    const api = lockApi(server, owner, pageId);
    // What a failed derive left behind in the job table before errors were stripped
    await pool.query(`UPDATE pgboss.job SET output = $2 WHERE data->>'pageId' = $1`, [pageId, { message: `Failed query, params: ${marker}` }]);
    expect(await columnsWith(pool, marker)).toEqual(
      expect.arrayContaining(["public.blocks.content", "public.page_docs.body_text", "public.page_docs.body_tsv", "public.page_docs.preview", "public.page_docs.ydoc"]),
    );
    expect((await columnsWith(pool, marker)).some((column) => column.startsWith("pgboss."))).toBe(true);

    const { res } = await api.lock();
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(await columnsWith(pool, marker)).toEqual([]);

    // The jobs that the lock and the last save queued run now; nothing may come back
    await vi.waitFor(
      async () => {
        const { rows } = await pool.query(`SELECT 1 FROM pgboss.job WHERE data->>'pageId' = $1 AND state IN ('created', 'active', 'retry')`, [pageId]);
        expect(rows).toEqual([]);
      },
      { timeout: 20_000, interval: 200 },
    );
    expect(await columnsWith(pool, marker)).toEqual([]);
    const { rows } = await pool.query(`SELECT 1 FROM mentions WHERE page_id = $1 AND removed_at IS NULL`, [pageId]);
    expect(rows).toEqual([]);
  });

  it("closes an open tab, refuses a stale one, and keeps its text out", async () => {
    const marker = newMarker();
    const { pageId, doc } = await writtenPage(marker);
    const open = await openTab(server, member, { pageId });
    const closed = new Promise<void>((resolve) => open.provider.on("close", () => resolve()));
    await lockApi(server, owner, pageId).lock();
    await closed;
    // Typed into a tab that has not noticed yet
    type(open, paragraph(`${marker} late`));

    const stale = await openTab(server, owner, { pageId, doc });
    type(stale, paragraph(`${marker} offline`));
    expect(await stale.denied).toBe("page-locked");
    stale.close();
    open.close();
    expect(await columnsWith(pool, marker)).toEqual([]);
  });

  it("is refused when somebody wrote after the body was read, and then loses nothing", async () => {
    const { pageId } = await writtenPage(newMarker());
    const api = lockApi(server, owner, pageId);
    const { base } = await api.source();
    const other = await openTab(server, member, { pageId });
    const states: string[] = [];
    other.provider.on("stateless", ({ payload }: { payload: string }) => states.push(parseCollabStateless(payload).type));
    const late = newMarker();
    type(other, paragraph(late));
    await vi.waitFor(() => expect(other.provider.unsyncedChanges).toBe(0));

    const res = await api.call("POST", "/lock", { base, ...sealedLock() });
    expect(res.data.error?.code).toBe("STALE_VERSION");
    // The refused lock saved the open document, so the retry encrypts the late text too
    const again = await api.source();
    expect(Buffer.from(again.ydoc, "base64").includes(late)).toBe(true);
    // The other tab may write again
    await vi.waitFor(() => expect(states).toContain("writable"));
    const after = newMarker();
    type(other, paragraph(after));
    await vi.waitFor(async () => expect(Buffer.from((await api.source()).ydoc, "base64").includes(after)).toBe(true));
    other.close();
  });

  it("names what has to be removed first, and refuses databases", async () => {
    const pageId = await newPage();
    const tab = await openTab(server, owner, { pageId });
    const databaseId = randomUUID();
    type(tab, [
      { id: "b-commented", type: "paragraph", content: "quoted text" },
      { id: randomUUID(), type: "databaseView", props: { databaseId, viewId: randomUUID() } },
    ]);
    await vi.waitFor(() => expect(tab.provider.unsyncedChanges).toBe(0));
    const headers = authHeaders(owner, server.origin);
    const body = { v: 1, spans: [{ type: "text", text: "a remark" }] };
    const comment = await apiJson(server, { method: "POST", path: "/api/v1/comments/threads", headers, body: { pageId, anchor: { v: 1, kind: "page" }, body } });
    const api = lockApi(server, owner, pageId);
    const { blockers, base } = await api.source();
    expect(comment.status, JSON.stringify(comment.data)).toBe(201);
    expect(blockers).toEqual(["comments", "databases"]);
    expect((await api.call("POST", "/lock", { base, ...sealedLock() })).data.error?.code).toBe("PAGE_LOCK_BLOCKED");
    tab.close();
  });
});

describe("a locked page", () => {
  it("saves with the revision it was based on, and only under the same lock", async () => {
    const pageId = await newPage();
    const api = lockApi(server, owner, pageId);
    const { envelope: sealed } = await api.lock();
    const { keyId } = sealed.key;
    const writeSecret = secretOf(keyId);
    const by = { keyId, writeSecret };
    const body = sealedBody();
    expect((await api.call("PUT", "/lock/body", { ...by, baseRevision: 1, body })).data).toEqual({ revision: 2 });
    expect(await api.state()).toEqual({ envelope: { ...sealed, body }, revision: 2 });
    expect((await api.call("PUT", "/lock/body", { ...by, baseRevision: 1, body: sealedBody() })).data.error?.code).toBe("STALE_VERSION");

    const key = { ...envelope(keyId).key };
    expect((await api.call("PUT", "/lock/key", { writeSecret, baseRevision: 1, key })).data.error?.code).toBe("STALE_VERSION");
    expect((await api.call("PUT", "/lock/key", { writeSecret, baseRevision: 2, key })).data).toEqual({ revision: 3 });
    // A tab that still holds the key of an earlier lock
    expect((await api.call("PUT", "/lock/body", { writeSecret, keyId: randomUUID(), baseRevision: 3, body })).data.error?.code).toBe("STALE_VERSION");
    expect((await api.state()).envelope.body).toEqual(body);
  });

  it("gets its body back readable, with the same history, when the lock is removed", async () => {
    const marker = newMarker();
    const { pageId, doc } = await writtenPage(marker);
    const api = lockApi(server, owner, pageId);
    const { ydoc, schemaVersion } = await api.source();
    const { envelope: sealed } = await api.lock();
    const remove = { keyId: sealed.key.keyId, writeSecret: secretOf(sealed.key.keyId), baseRevision: 1, schemaVersion, ydoc };
    expect((await api.call("POST", "/lock/remove", { ...remove, ydoc: "bm90IGEgZG9j" })).status).toBe(400);
    expect((await api.call("POST", "/lock/remove", remove)).status).toBe(200);
    expect((await api.call("GET", "/lock")).data.error?.code).toBe("PAGE_NOT_LOCKED");
    // The tab of before the lock comes back: the same document, not a second copy of it
    const back = await openTab(server, owner, { pageId, doc });
    const text = back.doc.getXmlFragment("document-store").toString();
    expect(text.split(marker)).toHaveLength(2);
    back.close();
    await vi.waitFor(async () => expect(await columnsWith(pool, marker)).toContain("public.page_docs.body_text"), { timeout: 20_000, interval: 200 });
  });

  it("refuses everything that would read or write a plain body", async () => {
    const pageId = await newPage("Locked");
    const other = await newPage("Open");
    const api = lockApi(server, owner, pageId);
    await api.lock();
    const headers = authHeaders(owner, server.origin);
    const root = `/api/v1/workspaces/${owner.workspaceId}`;
    const refused: Array<[path: string, body: unknown]> = [
      [`${root}/pages/${pageId}/duplicate`, {}],
      [`${root}/pages/${other}/blocks/move`, { blockIds: ["seed-block"], targetPageId: pageId }],
      [`${root}/pages/${pageId}/blocks/move`, { blockIds: ["seed-block"], targetPageId: other }],
      [`${root}/collections`, { parent: { type: "page", pageId }, inline: true, title: "Tasks" }],
      ["/api/v1/comments/threads", { pageId, anchor: { v: 1, kind: "page" }, body: { v: 1, spans: [{ type: "text", text: "hello" }] } }],
    ];
    for (const [path, body] of refused) {
      const res = await apiJson<{ error?: { code: string } }>(server, { method: "POST", path, headers, body });
      expect(res.data.error?.code, path).toBe("PAGE_LOCKED");
    }
    // The title is still found
    const found = await apiJson<{ hits: Array<{ pageId: string }> }>(server, { method: "GET", path: `${root}/search?q=Locked`, headers });
    expect(JSON.stringify(found.data)).toContain(pageId);
  });
});
