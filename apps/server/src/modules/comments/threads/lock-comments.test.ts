import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PageId, UserId, WorkspaceId } from "@tn/core/contracts";
import { seedPage } from "../../../../test/harness/content.ts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { runInTx } from "../../../db/tx.ts";
import { newId } from "../../../ids.ts";
import { seedWorkspace } from "../../workspaces/test-helpers.ts";
import { eraseThreads, hasComments } from "./lock-comments.ts";

const db = getTestDb();
let workspaceId: WorkspaceId;
let userId: UserId;
let pageId: PageId;

beforeAll(async () => {
  const world = await seedWorkspace(db);
  ({ workspaceId, userId } = world);
  pageId = await seedPage(db.orm, { workspaceId, teamId: world.teamId, createdBy: userId });
});

afterAll(() => closeTestDb());

/** A thread on quoted text with one comment */
async function thread(): Promise<{ commentId: string }> {
  const threadId = newId();
  const commentId = newId();
  const mark = { fmt: "y13", b64: "AAAA" };
  const anchor = { v: 1, kind: "range", blockId: "b1", start: mark, end: mark, quote: "quoted text", prefix: "", suffix: "" };
  await db.pool.query(
    `INSERT INTO comment_threads (id, workspace_id, page_id, block_id, anchor_kind, anchor, last_activity_at, created_by, resolved_at, resolved_by)
     VALUES ($1, $2, $3, 'b1', 'range', $4, now(), $5, now(), $5)`,
    [threadId, workspaceId, pageId, anchor, userId],
  );
  await db.pool.query(`INSERT INTO comments (id, workspace_id, thread_id, author_id, actor_kind, body) VALUES ($1, $2, $3, $4, 'user', $5)`, [
    commentId,
    workspaceId,
    threadId,
    userId,
    { v: 1, spans: [{ type: "text", text: "a remark" }] },
  ]);
  return { commentId };
}

describe("comments of a page about to be locked", () => {
  it("counts resolved comments, not deleted ones, whose quotes are erased", async () => {
    const at = { workspaceId, pageId };
    expect(await hasComments(db, at)).toBe(false);
    const { commentId } = await thread();
    expect(await hasComments(db, at)).toBe(true);
    await db.pool.query(`UPDATE comments SET body = NULL, deleted_at = now() WHERE id = $1`, [commentId]);
    expect(await hasComments(db, at)).toBe(false);
    await runInTx(db.pool, (tx) => eraseThreads(tx, at));
    const { rows } = await db.pool.query(`SELECT id FROM comment_threads WHERE page_id = $1`, [pageId]);
    expect(rows).toEqual([]);
  });
});
