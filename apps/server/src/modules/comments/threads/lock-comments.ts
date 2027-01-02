import type { PageId, WorkspaceId } from "@tn/core/contracts";
import { and, eq, isNull } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { WriteTx } from "../../../db/tx.ts";
import { comments, commentThreads } from "../tables.ts";
import { deleteThreadsForPages } from "./queries.ts";

type At = { workspaceId: WorkspaceId; pageId: PageId };

export async function hasComments({ orm }: { orm: NodePgDatabase }, { workspaceId, pageId }: At): Promise<boolean> {
  const [row] = await orm
    .select({ id: comments.id })
    .from(comments)
    .innerJoin(commentThreads, and(eq(commentThreads.workspaceId, comments.workspaceId), eq(commentThreads.id, comments.threadId)))
    .where(and(eq(comments.workspaceId, workspaceId), eq(commentThreads.pageId, pageId), isNull(comments.deletedAt)))
    .limit(1);
  return row !== undefined;
}

/** Threads whose comments are all deleted show nowhere, but still quote the text they were on */
export async function eraseThreads(tx: WriteTx, { workspaceId, pageId }: At): Promise<void> {
  await deleteThreadsForPages(tx, { workspaceId, pageIds: [pageId] });
}
