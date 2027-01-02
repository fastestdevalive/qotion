// Block "Move to": the comment threads anchored on the moved blocks follow them to the target page. Block anchors
// stay valid (rewritten when the target re-minted an id); a range is found again by its quote, and keeps its old positions (so it shows as orphaned) when the
// quote is not there. Naturally idempotent: a second run finds no such thread on the source page.
import { CommentsBlocksMovedV1, parseThreadAnchor, type PageId, type ThreadAnchor } from "@tn/core/contracts";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type * as Y from "yjs";
import { systemCtx, type ServiceCtx } from "../../../db/ctx.ts";
import { scoped } from "../../../db/scoped.ts";
import { runInTx, type WriteTx } from "../../../db/tx.ts";
import type { JobSpec } from "../../../infra/jobs/port.ts";
import { AppError } from "../../../errors.ts";
import { holdUnlocked, type PagesPort } from "../../content/index.ts";
import type pg from "pg";
import { findQuoteAnchor } from "../anchors/find-quote.ts";
import { commentThreads, comments, mentions } from "../tables.ts";

export type CommentsBlocksMovedDeps = {
  pool: pg.Pool;
  pages: Pick<PagesPort, "getFacts">;
  /** The target body with its live edits stored. */
  docs: { readYDocFlushed(ctx: ServiceCtx, pageId: PageId): Promise<Y.Doc | null> };
  now: () => Date;
  newId: () => string;
};

type RangeAnchor = Extract<ThreadAnchor, { kind: "range" }>;
type Row = typeof commentThreads.$inferSelect;

/** A selection over several blocks: its first line is looked up in the first block, its last in the last one. */
function reanchorSpan(doc: Y.Doc, anchor: RangeAnchor): RangeAnchor | null {
  const lines = anchor.quote.split("\n");
  const first = lines[0] ?? "";
  const last = lines.at(-1) ?? "";
  const from = findQuoteAnchor(doc, { quote: first, blockId: anchor.blockId });
  const to = findQuoteAnchor(doc, { quote: last, blockId: anchor.endBlockId });
  return from.ok && to.ok ? { ...anchor, start: from.anchor.start, end: to.anchor.end } : null;
}

function reanchor(doc: Y.Doc, anchor: RangeAnchor): RangeAnchor {
  if (anchor.endBlockId !== undefined && anchor.endBlockId !== anchor.blockId) {
    return (anchor.quoteTruncated === true ? null : reanchorSpan(doc, anchor)) ?? anchor;
  }
  const found = findQuoteAnchor(doc, { quote: anchor.quote, blockId: anchor.blockId });
  return found.ok ? { ...anchor, start: found.anchor.start, end: found.anchor.end } : anchor;
}

/** The anchor as it reads in the target, where a colliding block id was re-minted. */
function renameBlocks(anchor: ThreadAnchor, renamed: Readonly<Record<string, string>>): ThreadAnchor {
  const next = (id: string) => renamed[id] ?? id;
  if (anchor.kind === "page") return anchor;
  if (anchor.kind === "block") return { ...anchor, blockId: next(anchor.blockId) };
  const end = anchor.endBlockId === undefined ? {} : { endBlockId: next(anchor.endBlockId) };
  return { ...anchor, blockId: next(anchor.blockId), ...end };
}

async function movedThreads(tx: WriteTx, job: CommentsBlocksMovedV1): Promise<Row[]> {
  const ids = sql.param([...job.blockIds]);
  return tx.orm
    .select()
    .from(commentThreads)
    .where(
      and(
        eq(commentThreads.workspaceId, job.workspaceId),
        eq(commentThreads.pageId, job.fromPageId),
        or(
          sql`${commentThreads.blockId} = ANY(${ids}::text[])`,
          sql`${commentThreads.anchor}->>'endBlockId' = ANY(${ids}::text[])`,
        ),
      ),
    )
    .for("update");
}

/** Comment mentions point at their thread's page; body mentions are re-derived from each body. */
async function moveMentions(tx: WriteTx, job: CommentsBlocksMovedV1, threadIds: string[]): Promise<void> {
  const ofThreads = tx.orm
    .select({ id: comments.id })
    .from(comments)
    .where(and(eq(comments.workspaceId, job.workspaceId), inArray(comments.threadId, threadIds)));
  await tx.orm
    .update(mentions)
    .set({ pageId: job.toPageId })
    .where(and(eq(mentions.workspaceId, job.workspaceId), inArray(mentions.commentId, ofThreads)));
}

async function isLocked(tx: WriteTx, job: CommentsBlocksMovedV1): Promise<boolean> {
  try {
    await holdUnlocked(scoped(tx, job.workspaceId), [job.toPageId]);
    return false;
  } catch (err) {
    if (err instanceof AppError && err.code === "PAGE_LOCKED") return true;
    throw err;
  }
}

export function commentsBlocksMovedJob(deps: CommentsBlocksMovedDeps): JobSpec<CommentsBlocksMovedV1> {
  const handler = async (job: CommentsBlocksMovedV1): Promise<void> => {
    const target = await deps.pages.getFacts(job.toPageId);
    // The target was deleted for good meanwhile: the orphan purge owns the threads.
    if (target === null || target.workspaceId !== job.workspaceId) return;
    // Outside the transaction: the flush waits on the collab store.
    const ctx = systemCtx({ workspaceId: job.workspaceId, requestId: deps.newId(), now: deps.now(), newId: deps.newId });
    const doc = await deps.docs.readYDocFlushed(ctx, job.toPageId);
    await runInTx(deps.pool, async (tx) => {
      const threads = await movedThreads(tx, job);
      if (threads.length === 0) return;
      if (await isLocked(tx, job)) {
        // The page was locked right after the move: a locked page has no comments, and these quote its text
        await tx.orm.delete(commentThreads).where(inArray(commentThreads.id, threads.map((thread) => thread.id)));
        return;
      }
      for (const thread of threads) {
        const stored = renameBlocks(parseThreadAnchor(thread.anchor), job.renamed ?? {});
        const blockId = stored.kind === "page" ? null : stored.blockId;
        const anchor = stored.kind === "range" && doc !== null ? reanchor(doc, stored) : stored;
        await tx.orm
          .update(commentThreads)
          .set({ pageId: job.toPageId, teamId: target.teamId, blockId, anchor, version: thread.version + 1 })
          .where(and(eq(commentThreads.workspaceId, job.workspaceId), eq(commentThreads.id, thread.id)));
      }
      await moveMentions(tx, job, threads.map((thread) => thread.id));
    });
  };
  return { name: "comments-blocks-moved", schema: CommentsBlocksMovedV1, handler };
}
