import { and, asc, count, eq, gt, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { FileId, PageId, WorkspaceId } from "@tn/core/contracts";
import { fileRefs, files } from "./tables.ts";

export type Orm = NodePgDatabase;
export type FileRow = typeof files.$inferSelect;
export type FilePatch = Partial<Omit<FileRow, "id" | "workspaceId">>;
export type FileStatusValue = "pending" | "processing" | "ready" | "failed" | "deleted";

export async function insertFile(orm: Orm, row: typeof files.$inferInsert): Promise<FileRow> {
  const [inserted] = await orm.insert(files).values(row).returning();
  if (inserted === undefined) throw new Error("insertFile: no row returned");
  return inserted;
}

export async function getFile(orm: Orm, fileId: FileId): Promise<FileRow | null> {
  const [row] = await orm.select().from(files).where(eq(files.id, fileId));
  return row ?? null;
}

/** Row lock for the short check-and-flip transactions (`orm` must be a transaction's). */
export async function lockFile(orm: Orm, fileId: FileId): Promise<FileRow | null> {
  const [row] = await orm.select().from(files).where(eq(files.id, fileId)).for("update");
  return row ?? null;
}

/** Updates only while the row still has `from` as its status; null when it no longer does. */
export async function patchFileFrom(orm: Orm, at: { fileId: FileId; from: FileStatusValue }, patch: FilePatch): Promise<FileRow | null> {
  const [row] = await orm
    .update(files)
    .set(patch)
    .where(and(eq(files.id, at.fileId), eq(files.status, at.from)))
    .returning();
  return row ?? null;
}

export async function patchFile(orm: Orm, fileId: FileId, patch: FilePatch): Promise<void> {
  await orm.update(files).set(patch).where(eq(files.id, fileId));
}

export async function setOriginPage(
  orm: Orm,
  o: { workspaceId: WorkspaceId; fromPageId: PageId; toPageId: PageId; fileIds: readonly FileId[] },
): Promise<void> {
  if (o.fileIds.length === 0) return;
  await orm
    .update(files)
    .set({ pageId: o.toPageId })
    .where(and(eq(files.workspaceId, o.workspaceId), eq(files.pageId, o.fromPageId), inArray(files.id, [...o.fileIds])));
}

/** Of `fileIds`, the live (not deleted) files of `workspaceId`. */
export async function liveFileIds(orm: Orm, workspaceId: WorkspaceId, fileIds: readonly FileId[]): Promise<FileId[]> {
  if (fileIds.length === 0) return [];
  const rows = await orm
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.workspaceId, workspaceId), ne(files.status, "deleted"), inArray(files.id, [...fileIds])));
  return rows.map((row) => FileId.parse(row.id));
}

/** How many ready files these pages reference, and their size together. */
export async function measureFilesOfPages(
  orm: Orm,
  o: { workspaceId: WorkspaceId; pageIds: readonly PageId[] },
): Promise<{ count: number; bytes: number }> {
  if (o.pageIds.length === 0) return { count: 0, bytes: 0 };
  const used = orm
    .select({ fileId: fileRefs.fileId })
    .from(fileRefs)
    .where(and(eq(fileRefs.workspaceId, o.workspaceId), inArray(fileRefs.pageId, [...o.pageIds])));
  const [row] = await orm
    .select({ count: count(), bytes: sql`coalesce(sum(${files.size}), 0)`.mapWith(Number) })
    .from(files)
    .where(and(eq(files.workspaceId, o.workspaceId), eq(files.status, "ready"), inArray(files.id, used)));
  return row ?? { count: 0, bytes: 0 };
}

export async function refsOfPage(orm: Orm, workspaceId: WorkspaceId, pageId: PageId): Promise<FileId[]> {
  const rows = await orm
    .select({ fileId: fileRefs.fileId })
    .from(fileRefs)
    .where(and(eq(fileRefs.workspaceId, workspaceId), eq(fileRefs.pageId, pageId)));
  return rows.map((row) => FileId.parse(row.fileId));
}

export async function replaceRefsOfPage(
  orm: Orm,
  o: { workspaceId: WorkspaceId; pageId: PageId; fileIds: readonly FileId[] },
): Promise<void> {
  await orm.delete(fileRefs).where(and(eq(fileRefs.workspaceId, o.workspaceId), eq(fileRefs.pageId, o.pageId)));
  if (o.fileIds.length === 0) return;
  await orm
    .insert(fileRefs)
    .values(o.fileIds.map((fileId) => ({ workspaceId: o.workspaceId, fileId, pageId: o.pageId })))
    .onConflictDoNothing();
}

const isReferenced = sql`exists (select 1 from ${fileRefs} where ${fileRefs.fileId} = ${files.id})`;
const hasNoRefs = sql`not ${isReferenced}`;

/** Files among `fileIds` that now have no reference get `unreferenced_since = at` (kept when already set); referenced ones are cleared. */
export async function syncUnreferenced(orm: Orm, o: { fileIds: readonly FileId[]; at: Date }): Promise<void> {
  if (o.fileIds.length === 0) return;
  const ids = [...o.fileIds];
  await orm.update(files).set({ unreferencedSince: null }).where(and(inArray(files.id, ids), isReferenced));
  await orm
    .update(files)
    .set({ unreferencedSince: o.at })
    .where(and(inArray(files.id, ids), isNull(files.unreferencedSince), hasNoRefs));
}

/** An upload that is still running ends as `failed`, which closes it for its late bytes */
export async function expireUnshown(orm: Orm, o: { workspaceId: WorkspaceId; pageId: PageId; at: Date }): Promise<void> {
  await orm
    .update(files)
    .set({
      name: "file",
      status: sql`case when ${files.status} in ('pending', 'processing') then 'failed' else ${files.status} end`,
      completedAt: sql`coalesce(${files.completedAt}, ${o.at})`,
      unreferencedSince: new Date(0),
    })
    .where(and(eq(files.workspaceId, o.workspaceId), eq(files.pageId, o.pageId), hasNoRefs));
}

export const GC_BATCH = 500;

/** Restricts a GC run to some workspaces; `undefined` = all of them (production). */
export type GcScope = { workspaceIds?: readonly WorkspaceId[] | undefined };

const inScope = (scope: GcScope, column: typeof files.workspaceId | typeof fileRefs.workspaceId): SQL =>
  scope.workspaceIds === undefined ? sql`true` : inArray(column, [...scope.workspaceIds]);

/** `pending` / `processing` files created before `before`: abandoned or stuck uploads. */
export async function listStaleUnfinished(orm: Orm, scope: GcScope, before: Date): Promise<FileRow[]> {
  return orm
    .select()
    .from(files)
    .where(and(inScope(scope, files.workspaceId), inArray(files.status, ["pending", "processing"]), lt(files.createdAt, before)))
    .limit(GC_BATCH);
}

/**
 * Closed files created after `since`, by id after `afterId`: where a late PUT could have left an `upload` object.
 * Only files completed before `settledBefore`, so a `complete` still copying its `upload` object is left alone.
 */
export async function listWithPossibleLateUpload(
  orm: Orm,
  o: { scope: GcScope; since: Date; settledBefore: Date; afterId: string },
): Promise<FileRow[]> {
  return orm
    .select()
    .from(files)
    .where(
      and(
        inScope(o.scope, files.workspaceId),
        ne(files.status, "pending"),
        gt(files.createdAt, o.since),
        lt(files.completedAt, o.settledBefore),
        gt(files.id, o.afterId),
      ),
    )
    .orderBy(asc(files.id))
    .limit(GC_BATCH);
}

/** Distinct (workspace, page) pairs that hold references. */
export async function listRefPages(orm: Orm, scope: GcScope): Promise<Array<{ workspaceId: WorkspaceId; pageId: PageId }>> {
  const rows = await orm
    .selectDistinct({ workspaceId: fileRefs.workspaceId, pageId: fileRefs.pageId })
    .from(fileRefs)
    .where(inScope(scope, fileRefs.workspaceId));
  return rows.map((row) => ({ workspaceId: WorkspaceId.parse(row.workspaceId), pageId: PageId.parse(row.pageId) }));
}

/** Drops the references of the given pages and returns the files that held them. */
export async function deleteRefsOfPages(
  orm: Orm,
  o: { workspaceId: WorkspaceId; pageIds: readonly PageId[] },
): Promise<FileId[]> {
  if (o.pageIds.length === 0) return [];
  const rows = await orm
    .delete(fileRefs)
    .where(and(eq(fileRefs.workspaceId, o.workspaceId), inArray(fileRefs.pageId, [...o.pageIds])))
    .returning({ fileId: fileRefs.fileId });
  return rows.map((row) => FileId.parse(row.fileId));
}

/** Ready or failed files with no reference and no clock yet: the unreferenced timer starts at `at`. */
export async function startUnreferencedClock(orm: Orm, scope: GcScope, at: Date): Promise<void> {
  await orm
    .update(files)
    .set({ unreferencedSince: at })
    .where(and(inScope(scope, files.workspaceId), inArray(files.status, ["ready", "failed"]), isNull(files.unreferencedSince), hasNoRefs));
}

/** Referenced files never carry an unreferenced clock. */
export async function clearReferencedClock(orm: Orm, scope: GcScope): Promise<void> {
  await orm
    .update(files)
    .set({ unreferencedSince: null })
    .where(and(inScope(scope, files.workspaceId), sql`${files.unreferencedSince} is not null`, isReferenced));
}

export async function listUnreferencedBefore(orm: Orm, scope: GcScope, before: Date): Promise<FileRow[]> {
  return orm
    .select()
    .from(files)
    .where(and(inScope(scope, files.workspaceId), inArray(files.status, ["ready", "failed"]), lt(files.unreferencedSince, before), hasNoRefs))
    .limit(GC_BATCH);
}

/** Marks a file deleted only if it is still unreferenced (a reference added since the listing wins). */
export async function markDeletedIfUnreferenced(orm: Orm, fileId: FileId, at: Date): Promise<FileRow | null> {
  const [row] = await orm
    .update(files)
    .set({ status: "deleted", deletedAt: at, storageKey: null, thumbKey: null })
    .where(and(eq(files.id, fileId), inArray(files.status, ["ready", "failed"]), hasNoRefs))
    .returning();
  return row ?? null;
}
