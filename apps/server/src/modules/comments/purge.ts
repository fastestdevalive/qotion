import type { WorkspaceId } from "@tn/core/contracts";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { comments, commentThreads, mentions } from "./tables.ts";

/** Purge step (workspace delete, 30 days on): removes every comment-owned row of the workspace. */
export async function purgeWorkspaceComments(
  db: Pick<Db, "orm">,
  workspaceId: WorkspaceId,
): Promise<void> {
  // Body mentions have no `comment_id`, so deleting threads alone would leave them behind.
  await db.orm.delete(mentions).where(eq(mentions.workspaceId, workspaceId));
  await db.orm.delete(comments).where(eq(comments.workspaceId, workspaceId));
  await db.orm.delete(commentThreads).where(eq(commentThreads.workspaceId, workspaceId));
}

/** Purge step (private team delete): removes mentions, comments, and threads anchored to the given pages. */
export async function purgePagesComments(db: Pick<Db, "orm">, pageIds: readonly string[]): Promise<void> {
  if (pageIds.length === 0) return;
  await db.orm.delete(mentions).where(inArray(mentions.pageId, pageIds));
  await db.orm.delete(commentThreads).where(inArray(commentThreads.pageId, pageIds));
}
