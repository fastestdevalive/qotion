import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PageId } from "@tn/core/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeTestDb, getTestDb } from "../harness/db.ts";
import type { TestServer } from "../harness/server.ts";
import { apiJson, authHeaders, createPage, type UserSession } from "./databases.helpers.ts";
import { pngBytes } from "../../src/modules/files/test-helpers.ts";
import { columnsWith, lockApi, openTab, sealedLock, startLockServer, type, uploads } from "./page-locks.helpers.ts";

const { pool } = getTestDb();
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "tn-locks-"));
let server: TestServer;
let owner: UserSession;

beforeAll(async () => {
  ({ server, owner } = await startLockServer({ STORAGE: `local:${storage}` }));
});

afterAll(async () => {
  await server.close();
  await closeTestDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

const newPage = (): Promise<PageId> => createPage(server, owner, { teamId: owner.openTeamId, title: "Diary" });
const newName = (): string => `invoice${randomUUID().replaceAll("-", "")}.txt`;
const bytes = Buffer.from("some file bytes");

const fileRow = async (id: string) => {
  const { rows } = await pool.query<{ name: string; status: string; unreferenced_since: Date | null }>(`SELECT name, status, unreferenced_since FROM files WHERE id = $1`, [id]);
  return rows[0];
};

async function setCover(pageId: string, fileId: string) {
  const headers = authHeaders(owner, server.origin);
  return apiJson(server, { method: "PATCH", path: `/api/v1/workspaces/${owner.workspaceId}/pages/${pageId}`, headers, body: { cover: { v: 1, kind: "file", fileId } } });
}

describe("files and a locked page", () => {
  it.each(["image", "file", "video", "audio"] as const)("a page that shows an uploaded %s is not locked", async (kind) => {
    const pageId = await newPage();
    const name = newName();
    const fileId = await uploads(server, owner).upload({ pageId, name, bytes });
    const tab = await openTab(server, owner, { pageId });
    // Inside a list item, as a nested block counts too
    const shown = { id: randomUUID(), type: kind, props: { url: `/api/v1/files/${fileId}`, name } };
    type(tab, [{ id: randomUUID(), type: "bulletListItem", content: "Receipts", children: [shown] }]);
    await vi.waitFor(() => expect(tab.provider.unsyncedChanges).toBe(0));
    tab.close();

    const api = lockApi(server, owner, pageId);
    const { base, blockers } = await api.source();
    expect(blockers).toEqual(["files"]);
    const res = await api.call("POST", "/lock", { base, ...sealedLock() });
    expect([res.status, res.data.error?.code]).toEqual([409, "PAGE_LOCK_BLOCKED"]);
    expect(await fileRow(fileId)).toMatchObject({ name, status: "ready" });
  });

  it("no readable upload goes to a locked page, a cover still does", async () => {
    const pageId = await newPage();
    await lockApi(server, owner, pageId).lock();
    const { declare, upload } = uploads(server, owner);
    const name = newName();
    const refused = await declare({ pageId, name, bytes });
    expect([refused.status, refused.data.error?.code]).toEqual([409, "PAGE_LOCKED"]);
    expect(await columnsWith(pool, name)).toEqual([]);

    const cover = await upload({ pageId, name: "cover.png", bytes: await pngBytes(), cover: true });
    expect((await setCover(pageId, cover)).status).toBe(200);
  });

  it("an upload that was running when the page got locked can't be finished, and its name is gone", async () => {
    const pageId = await newPage();
    const { declare, put, complete } = uploads(server, owner);
    const [early, late] = [newName(), newName()];
    const sent = await declare({ pageId, name: early, bytes });
    const unsent = await declare({ pageId, name: late, bytes });
    await put(sent.data, bytes);

    await lockApi(server, owner, pageId).lock();
    expect(await put(unsent.data, bytes)).toBeGreaterThanOrEqual(400);
    for (const { data } of [sent, unsent]) expect((await complete(data.file.id)).status).toBeGreaterThanOrEqual(400);
    expect(await columnsWith(pool, early)).toEqual([]);
    expect(await columnsWith(pool, late)).toEqual([]);
  });

  it("files that were taken off the page before go with the next cleanup, the cover stays", async () => {
    const pageId = await newPage();
    const { upload } = uploads(server, owner);
    const [removed, cover] = [await upload({ pageId, name: newName(), bytes }), await upload({ pageId, name: "cover.png", bytes: await pngBytes() })];
    expect((await setCover(pageId, cover)).status).toBe(200);
    await lockApi(server, owner, pageId).lock();
    expect(await fileRow(removed)).toMatchObject({ name: "file", status: "ready", unreferenced_since: new Date(0) });
    expect(await fileRow(cover)).toMatchObject({ name: "cover.png", unreferenced_since: null });
  });
});
