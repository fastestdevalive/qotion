import { FileId, WorkspaceId } from "@tn/core/contracts";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import type { BlobStore } from "../../infra/blob/port.ts";
import { deleteAll } from "./blob-io.ts";
import { allKeysFor } from "./keys.ts";
import { files } from "./tables.ts";

export type PurgeWorkspaceFilesDeps = {
  db: Pick<Db, "orm">;
  blob: BlobStore;
};

/** Collects all blob keys for a workspace's files and deletes the DB rows (`file_refs` cascade). */
export async function collectAndPurgeWorkspaceFileRows(
  db: Pick<Db, "orm">,
  workspaceId: WorkspaceId,
): Promise<string[]> {
  const rows = await db.orm
    .select({ id: files.id })
    .from(files)
    .where(eq(files.workspaceId, workspaceId));
  const keys = rows.flatMap((row) => allKeysFor(workspaceId, FileId.parse(row.id)));
  await db.orm.delete(files).where(eq(files.workspaceId, workspaceId));
  return keys;
}

/** Collects all blob keys for files originating on the given pages and deletes the DB rows. */
export async function collectAndPurgePagesFileRows(
  db: Pick<Db, "orm">,
  pageIds: readonly string[],
): Promise<string[]> {
  if (pageIds.length === 0) return [];
  const rows = await db.orm
    .select({ id: files.id, workspaceId: files.workspaceId })
    .from(files)
    .where(inArray(files.pageId, [...pageIds]));
  const keys = rows.flatMap((row) => allKeysFor(WorkspaceId.parse(row.workspaceId), FileId.parse(row.id)));
  await db.orm.delete(files).where(inArray(files.pageId, [...pageIds]));
  return keys;
}

/** Deletes the given blob keys after the DB transaction commits. */
export async function deleteFileBlobs(blob: BlobStore, keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  await deleteAll(blob, keys);
}

/** Purge step (workspace delete, 30 days on): every blob key of every file row, then the rows (`file_refs` cascade). */
export async function purgeWorkspaceFiles(
  deps: PurgeWorkspaceFilesDeps,
  workspaceId: WorkspaceId,
): Promise<void> {
  const rows = await deps.db.orm
    .select({ id: files.id })
    .from(files)
    .where(eq(files.workspaceId, workspaceId));
  for (const row of rows) {
    // A key that is not there (unfinished upload, missing thumbnail) is fine.
    await deleteAll(deps.blob, allKeysFor(workspaceId, FileId.parse(row.id)));
  }
  await deps.db.orm.delete(files).where(eq(files.workspaceId, workspaceId));
}
