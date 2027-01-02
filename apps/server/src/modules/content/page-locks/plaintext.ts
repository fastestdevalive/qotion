import { createHash } from "node:crypto";
import type { PageId, PageLockBlocker, WorkspaceId } from "@tn/core/contracts";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as Y from "yjs";
import type { Scoped } from "../../../db/scoped.ts";
import type { WriteTx } from "../../../db/tx.ts";
import { yDocToBlocks } from "../docs/blocks/convert.ts";
import type { DeriveHooks } from "../docs/derive/hooks.ts";
import type { DeriveFilesPort } from "../docs/derive/ports.ts";
import { extractFileIds, refIds } from "../docs/derive/derive-blocks.ts";
import { blocks, pageDocs } from "../docs/tables.ts";

type At = { workspaceId: WorkspaceId; pageId: PageId };

/** The comments module sits to the right of this one, so `app.ts` hands these over */
export type LockCommentsPort = {
  hasComments(db: { orm: NodePgDatabase }, at: At): Promise<boolean>;
  eraseThreads(tx: WriteTx, at: At): Promise<void>;
};

export type PlaintextDeps = {
  comments: LockCommentsPort;
  files: DeriveFilesPort & { dropUnshownFiles(tx: WriteTx, at: At): Promise<void> };
  deriveHooks: Pick<DeriveHooks, "emitBodyDerived">;
  /** Stored errors of the page's jobs, which can quote what failed to save */
  forgetJobErrors(tx: WriteTx, pageId: PageId): Promise<void>;
};

/** Names one exact stored body */
export const baseOf = (ydoc: Uint8Array): string => createHash("sha256").update(ydoc).digest("hex");

type Tree = ReturnType<typeof yDocToBlocks>;

const hasDatabase = (tree: Tree): boolean => tree.some((block) => block.type === "databaseView" || hasDatabase(block.children));

/** Read from the body itself: the derived rows can be a moment behind it */
export async function findBlockers(deps: Pick<PlaintextDeps, "comments">, db: { orm: NodePgDatabase }, at: At & { ydoc: Uint8Array }): Promise<PageLockBlocker[]> {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, at.ydoc);
  const tree = yDocToBlocks(doc);
  const { workspaceId, pageId } = at;
  return [
    ...((await deps.comments.hasComments(db, { workspaceId, pageId })) ? (["comments"] as const) : []),
    ...(extractFileIds(tree).length > 0 ? (["files"] as const) : []),
    ...(hasDatabase(tree) ? (["databases"] as const) : []),
  ];
}

/** A derive run that is under way writes text back when it ends: wait for it, and make a later one wait for this */
export async function lockDerive(s: Scoped, pageId: PageId): Promise<void> {
  await s.tx.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`derive-blocks:${pageId}`]);
}

/**
 * Deletes the readable body and everything made from it. Without a `page_docs` row no save, derive or load can bring
 * it back, whatever a client still holds
 */
export async function erasePlaintext(deps: PlaintextDeps, s: Scoped, pageId: PageId): Promise<void> {
  const { tx, workspaceId } = s;
  const at = { workspaceId, pageId };
  await tx.orm.delete(pageDocs).where(and(eq(pageDocs.workspaceId, workspaceId), eq(pageDocs.pageId, pageId)));
  await tx.orm.delete(blocks).where(and(eq(blocks.workspaceId, workspaceId), eq(blocks.pageId, pageId)));
  await deps.comments.eraseThreads(tx, at);
  // As for a body that was emptied: mentions and embeds go the usual way
  await deps.deriveHooks.emitBodyDerived(tx, { ...at, blocks: [], changedBlockIds: new Set() });
  await deps.files.setPageRefs(tx, { ...at, fileIds: await refIds(tx, at, []) });
  // With the page's references gone, all that is left is its cover
  await deps.files.dropUnshownFiles(tx, at);
  await deps.forgetJobErrors(tx, pageId);
}
