import type { FileId, PageId, WorkspaceId } from "@tn/core/contracts";
import type { WriteTx } from "../../db/tx.ts";
import { expireUnshown, liveFileIds, refsOfPage, replaceRefsOfPage, setOriginPage, syncUnreferenced } from "./repo.ts";

export type SetPageRefsInput = {
  workspaceId: WorkspaceId;
  pageId: PageId;
  fileIds: readonly FileId[];
};

/**
 * Replaces the page's file references (called by the derive job inside its transaction). Ids of files that
 * do not exist in the page's own workspace are ignored, so a doc cannot pin or probe another workspace's
 * files. Files that lose their last reference start the 30-day unreferenced clock; referenced ones clear it.
 */
export async function setPageRefs(tx: WriteTx, input: SetPageRefsInput, at: Date): Promise<void> {
  const keep = await liveFileIds(tx.orm, input.workspaceId, [...new Set(input.fileIds)]);
  const before = await refsOfPage(tx.orm, input.workspaceId, input.pageId);
  await replaceRefsOfPage(tx.orm, { workspaceId: input.workspaceId, pageId: input.pageId, fileIds: keep });
  await syncUnreferenced(tx.orm, { fileIds: [...new Set([...before, ...keep])], at });
}

/** Files the page no longer shows, and unfinished uploads: nothing says what they were, and the next `file-gc` deletes them */
export async function dropUnshownFiles(tx: WriteTx, input: { workspaceId: WorkspaceId; pageId: PageId }, at: Date): Promise<void> {
  await expireUnshown(tx.orm, { ...input, at });
}

export type MoveFileOriginInput = {
  workspaceId: WorkspaceId;
  fromPageId: PageId;
  toPageId: PageId;
  fileIds: readonly FileId[];
};

/**
 * Hands files over to another page, which then decides who reads them (blocks moved there took them along). Only
 * files whose origin is `fromPageId` change, so a caller cannot take over a file of a page it did not edit.
 */
export async function moveFileOrigin(tx: WriteTx, input: MoveFileOriginInput): Promise<void> {
  await setOriginPage(tx.orm, input);
}
