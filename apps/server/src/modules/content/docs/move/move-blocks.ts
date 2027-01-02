// Block "Move to": the blocks are copied into the target body and only then deleted from the source, so a failure
// between the two duplicates and never loses. The body writes are not part of the transaction, so moves run one at a
// time, and a transaction that fails after them still sends the comment threads after the blocks.
import type { Hocuspocus } from "@hocuspocus/server";
import {
  COMMENTS_BLOCKS_MOVED_MAX,
  CollectionId,
  CommentsBlocksMovedV1,
  type FileId,
  PageId,
  type MoveBlocksBody,
  type MoveBlocksResponse,
} from "@tn/core/contracts";
import { can } from "@tn/core/domain";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as Y from "yjs";
import { z } from "zod";
import { findByMutation, insertActivity } from "../../../../db/activity.ts";
import { nextSeq } from "../../../../db/counters.ts";
import { actorId, subjectOf, type ServiceCtx } from "../../../../db/ctx.ts";
import { withNestedSlot } from "../../../../db/nested-slot.ts";
import { scopedRead, type Scoped } from "../../../../db/scoped.ts";
import { runInTx, type WriteTx } from "../../../../db/tx.ts";
import { withWrite, type WriteDeps } from "../../../../db/withWrite.ts";
import { AppError } from "../../../../errors.ts";
import { op, type Op, type WorkspaceAccess } from "../../../workspaces/index.ts";
import { pageAccessFacts, type PageFacts, type PagesPort } from "../../pages/access.ts";
import { hasCollectionRow, holdUnlocked } from "../../pages/repo.ts";
import type { CollabContext } from "../collab/types.ts";
import { readDoc } from "../store/repo.ts";
import { blockFileIds, bodyFileIds, handOverFiles } from "./move-files.ts";
import { hasBlocks, insertBlocks, pickBlocks, removeBlocks } from "./move-xml.ts";

export type BlockMoveDeps = {
  write: WriteDeps;
  db: { orm: NodePgDatabase };
  hocuspocus: Hocuspocus<CollabContext>;
  access: WorkspaceAccess;
  pagesPort: PagesPort;
};

export type MoveBlocksInput = MoveBlocksBody & { pageId: PageId };

export type BlockMoveService = { moveBlocks: Op<MoveBlocksInput, MoveBlocksResponse> };

const VERB = "page.blocks_moved";
const MovedDiff = z.object({ v: z.literal(1), targetPageId: PageId, blockIds: z.array(z.string()) });

type Moved = { rootIds: string[]; sourceRootIds: string[]; allIds: string[]; renamed: Record<string, string>; files: { moved: FileId[]; after: FileId[] } };

/** Thrown inside the transaction when the same mutation committed while this one waited for the lock. */
class AlreadyMoved extends Error {}

/** One move at a time in this process, so waiting moves hold no pooled connection the running one needs. */
function createQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <R>(task: () => Promise<R>): Promise<R> => {
    const run = tail.then(task);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** The same across processes, held to the end of the transaction. Then the replay check again. */
async function lockMoves(tx: WriteTx, ctx: ServiceCtx): Promise<void> {
  await tx.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`block-move:${ctx.workspaceId}`]);
  const prior = await findByMutation(tx, ctx.workspaceId, actorId(ctx.actor), ctx.clientMutationId);
  if (prior !== null) throw new AlreadyMoved();
}

async function accessOf(deps: BlockMoveDeps, ctx: ServiceCtx, page: PageFacts) {
  const facts = await deps.access.accessFacts(subjectOf(ctx), page.teamId);
  const full = facts.team === undefined ? facts : pageAccessFacts(page, facts.membership, facts.team);
  const hidden = ctx.actor.kind !== "system" && facts.membership !== null && !can(ctx.actor, "page.read", full);
  return { facts: full, hidden };
}

async function pageIn(deps: BlockMoveDeps, ctx: ServiceCtx, pageId: PageId): Promise<PageFacts | null> {
  const page = await deps.pagesPort.getFacts(pageId);
  return page === null || page.workspaceId !== ctx.workspaceId ? null : page;
}

/** Everything that forbids the move, checked right before writing. */
async function checkPages(deps: BlockMoveDeps, at: { ctx: ServiceCtx; s: Scoped }, input: MoveBlocksInput) {
  const { ctx, s } = at;
  const source = await pageIn(deps, ctx, input.pageId);
  if (source === null) throw new AppError("NOT_FOUND");
  if (source.trashedAt !== null) throw new AppError("PAGE_TRASHED");
  const target = await pageIn(deps, ctx, input.targetPageId);
  if (target === null || target.trashedAt !== null || target.pageId === source.pageId) {
    throw new AppError("INVALID_PARENT");
  }
  const { facts, hidden } = await accessOf(deps, ctx, target);
  if (hidden) throw new AppError("INVALID_PARENT");
  if (ctx.actor.kind === "system" || !can(ctx.actor, "page.update", facts)) throw new AppError("FORBIDDEN");
  if (await hasCollectionRow(s, CollectionId.parse(target.pageId))) throw new AppError("INVALID_PARENT");
  await holdUnlocked(s, [source.pageId, target.pageId]);
  return { source, target };
}

/** The stored target body holds the copy: the source is only touched after this. */
async function assertStored(deps: BlockMoveDeps, ctx: ServiceCtx, copy: { pageId: PageId; blockIds: readonly string[] }) {
  const { pageId, blockIds } = copy;
  const row = await readDoc(scopedRead(deps.db.orm, ctx.workspaceId), pageId);
  const doc = new Y.Doc();
  if (row !== null) Y.applyUpdate(doc, row.ydoc);
  if (!hasBlocks(doc, blockIds)) throw new AppError("INTERNAL", "The target page was not saved");
}

async function moveBetweenDocs(deps: BlockMoveDeps, ctx: ServiceCtx, input: MoveBlocksInput): Promise<Moved> {
  const open = (pageId: PageId) => deps.hocuspocus.openDirectConnection(pageId, { kind: "server-writer" });
  const sourceConn = await open(input.pageId);
  try {
    const targetConn = await open(input.targetPageId);
    let moved: Moved;
    try {
      let result: Moved | undefined;
      let failure: unknown;
      // Copy in one synchronous step, so no edit lands between reading the blocks and writing them.
      await targetConn.transact((target) => {
        try {
          if (sourceConn.document === null) throw new Error("source connection closed");
          const picked = pickBlocks(sourceConn.document, input.blockIds);
          const movedFiles = blockFileIds(sourceConn.document, picked.rootIds);
          const copied = insertBlocks(target, picked, { afterBlockId: input.afterBlockId, newId: deps.write.newId });
          result = { ...copied, sourceRootIds: picked.rootIds, allIds: picked.allIds, files: { moved: movedFiles, after: [] } };
        } catch (err) {
          failure = err;
        }
      });
      if (result === undefined) throw failure;
      moved = result;
    } finally {
      await targetConn.disconnect();
    }
    await assertStored(deps, ctx, { pageId: input.targetPageId, blockIds: moved.rootIds });
    await sourceConn.transact((source) => {
      removeBlocks(source, moved.sourceRootIds, deps.write.newId);
      moved.files.after = bodyFileIds(source);
    });
    return moved;
  } finally {
    await sourceConn.disconnect();
  }
}

/** The target page's history shows the move too; the pipeline's own row is the source page's. */
async function recordOnTarget(
  deps: BlockMoveDeps,
  tx: WriteTx,
  at: { ctx: ServiceCtx; target: PageFacts; fromPageId: PageId; blockIds: string[] },
): Promise<void> {
  const { ctx, target } = at;
  await insertActivity(tx, {
    id: deps.write.newId(),
    seq: await nextSeq(tx, ctx.workspaceId),
    workspaceId: ctx.workspaceId,
    teamId: target.teamId,
    actorId: actorId(ctx.actor),
    actorKind: ctx.actor.kind,
    actorClientId: ctx.actor.kind === "agent" ? ctx.actor.clientId : null,
    clientMutationId: `${ctx.clientMutationId}:blocks-target`,
    requestId: ctx.requestId,
    at: ctx.now,
    verb: VERB,
    targetType: "page",
    targetId: target.pageId,
    diff: { v: 1, fromPageId: at.fromPageId, blockIds: at.blockIds },
  });
}

async function enqueueComments(
  deps: BlockMoveDeps,
  tx: WriteTx,
  job: { ctx: ServiceCtx; input: MoveBlocksInput; moved: Moved },
): Promise<void> {
  const { ctx, input } = job;
  const { allIds, renamed } = job.moved;
  for (let at = 0; at < allIds.length; at += COMMENTS_BLOCKS_MOVED_MAX) {
    const payload = CommentsBlocksMovedV1.parse({
      v: 1,
      workspaceId: ctx.workspaceId,
      fromPageId: input.pageId,
      toPageId: input.targetPageId,
      blockIds: allIds.slice(at, at + COMMENTS_BLOCKS_MOVED_MAX),
      ...(Object.keys(renamed).length === 0 ? {} : { renamed }),
    });
    await deps.write.jobs.enqueue(tx, "comments-blocks-moved", payload);
  }
}

/** What follows blocks that left the source, inside `tx`: their files and their comment threads. */
async function followBlocks(
  deps: BlockMoveDeps,
  tx: WriteTx,
  job: { ctx: ServiceCtx; input: MoveBlocksInput; moved: Moved },
): Promise<void> {
  const { ctx, input, moved } = job;
  await handOverFiles(tx, { workspaceId: ctx.workspaceId, fromPageId: input.pageId, toPageId: input.targetPageId, ...moved.files });
  await enqueueComments(deps, tx, job);
}

/** The locked write: checks, both bodies, then the rows. `onMoved` fires once the blocks have left the source. */
function writeMove(
  deps: BlockMoveDeps,
  ctx: ServiceCtx,
  at: { input: MoveBlocksInput; onMoved: (moved: Moved) => void },
): Promise<MoveBlocksResponse> {
  const { input } = at;
  return withWrite(deps.write, ctx, {
    intent: { verb: VERB, targetType: "page", targetId: input.pageId },
    run: async (tx, s) => {
      await lockMoves(tx, ctx);
      const { source, target } = await checkPages(deps, { ctx, s }, input);
      const moved = await moveBetweenDocs(deps, ctx, input);
      at.onMoved(moved);
      await recordOnTarget(deps, tx, { ctx, target, fromPageId: input.pageId, blockIds: moved.rootIds });
      await followBlocks(deps, tx, { ctx, input, moved });
      return {
        result: { targetPageId: input.targetPageId, blockIds: moved.rootIds },
        activity: {
          verb: VERB,
          targetType: "page",
          targetId: input.pageId,
          teamId: source.teamId,
          diff: { v: 1, targetPageId: input.targetPageId, blockIds: moved.rootIds },
        },
      };
    },
    replay: async (_tx, _s, prior) => {
      const { targetPageId, blockIds } = MovedDiff.parse(prior.diff);
      return { targetPageId, blockIds };
    },
  });
}

async function runMove(deps: BlockMoveDeps, ctx: ServiceCtx, input: MoveBlocksInput): Promise<MoveBlocksResponse> {
  let moved: Moved | undefined;
  const attempt = () => writeMove(deps, ctx, { input, onMoved: (done) => (moved = done) });
  try {
    return await attempt();
  } catch (err) {
    // The other process's move is committed: this call now finds it and replays.
    if (err instanceof AlreadyMoved) return attempt();
    const done = moved;
    if (done !== undefined) {
      // Rolled back after the blocks moved: their files and threads must still follow. The write's own error wins.
      await runInTx(deps.write.pool, (tx) => followBlocks(deps, tx, { ctx, input, moved: done })).catch(() => undefined);
    }
    throw err;
  }
}

export function createBlockMoveService(deps: BlockMoveDeps): BlockMoveService {
  const sourceFacts = async (ctx: ServiceCtx, input: MoveBlocksInput) => {
    const page = await pageIn(deps, ctx, input.pageId);
    if (page === null) throw new AppError("NOT_FOUND");
    const { facts, hidden } = await accessOf(deps, ctx, page);
    if (hidden) throw new AppError("NOT_FOUND");
    return facts;
  };
  const serial = createQueue();
  return {
    moveBlocks: op<MoveBlocksInput, MoveBlocksResponse>("page.update", sourceFacts, async (ctx, input) => {
      if (ctx.actor.kind === "system") throw new AppError("FORBIDDEN");
      return serial(() => withNestedSlot(deps.write.pool, () => runMove(deps, ctx, input)));
    }),
  };
}
