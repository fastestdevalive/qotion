import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { CollectionId, DOC_SCHEMA_VERSION, PageId, TeamId, TeamKind, TeamVisibility, UserId, WorkspaceId, parsePageCover, type PageCover } from "@tn/core/contracts";
import type { Scoped, ScopedRead } from "../../../db/scoped.ts";
import { AppError } from "../../../errors.ts";
import { teams } from "../../workspaces/tables.ts";
import { seedDocState } from "../docs/seed.ts";
import { pageDocs } from "../docs/tables.ts";
import { collections } from "../schema/tables.ts";
import { pageLocked, parseParentType, type PageParentType } from "./access.ts";
import { pages } from "./tables.ts";

/** A read handle (outside a transaction) or the write handle of the open transaction. */
export type Handle = Scoped | ScopedRead;

const ormOf = (h: Handle): NodePgDatabase => ("tx" in h ? h.tx.orm : h.orm);

/** Subtree walks stop here: a legitimate tree is never this deep, a corrupt cycle would otherwise never end. */
const MAX_DEPTH = 2_000;

export type PageRow = {
  id: PageId;
  workspaceId: WorkspaceId;
  teamId: TeamId;
  parentType: PageParentType;
  parentPageId: PageId | null;
  collectionId: CollectionId | null;
  title: string;
  icon: string | null;
  fullWidth: boolean;
  smallText: boolean;
  cover: PageCover | null;
  /** A database template: stored as `parent_type = 'template'`, reported as `collection`. */
  isTemplate: boolean;
  locked: boolean;
  version: number;
  position: string;
  createdBy: UserId;
  updatedBy: string;
  updatedAt: Date;
  trashedAt: Date | null;
  trashedBy: string | null;
  trashedRootId: PageId | null;
};

type DbRow = Omit<
  typeof pages.$inferSelect,
  "properties" | "createdAt" | "titleTsv" | "propVersions" | "searchPropsText" | "searchProps"
>;

const columns = {
  id: pages.id,
  workspaceId: pages.workspaceId,
  teamId: pages.teamId,
  parentType: pages.parentType,
  parentPageId: pages.parentPageId,
  collectionId: pages.collectionId,
  title: pages.title,
  icon: pages.icon,
  fullWidth: pages.fullWidth,
  smallText: pages.smallText,
  cover: pages.cover,
  locked: pages.locked,
  version: pages.version,
  position: pages.position,
  createdBy: pages.createdBy,
  updatedBy: pages.updatedBy,
  updatedAt: pages.updatedAt,
  trashedAt: pages.trashedAt,
  trashedBy: pages.trashedBy,
  trashedRootId: pages.trashedRootId,
};

const optionalPageId = (value: string | null): PageId | null => (value === null ? null : PageId.parse(value));
const optionalCollectionId = (value: string | null): CollectionId | null =>
  value === null ? null : CollectionId.parse(value);

export function toRow(r: DbRow): PageRow {
  return {
    id: PageId.parse(r.id),
    workspaceId: WorkspaceId.parse(r.workspaceId),
    teamId: TeamId.parse(r.teamId),
    parentType: parseParentType(r.parentType),
    parentPageId: optionalPageId(r.parentPageId),
    collectionId: optionalCollectionId(r.collectionId),
    title: r.title,
    icon: r.icon,
    fullWidth: r.fullWidth,
    smallText: r.smallText,
    cover: parsePageCover(r.cover),
    isTemplate: r.parentType === "template",
    locked: r.locked,
    version: r.version,
    position: r.position,
    createdBy: UserId.parse(r.createdBy),
    updatedBy: r.updatedBy,
    updatedAt: r.updatedAt,
    trashedAt: r.trashedAt,
    trashedBy: r.trashedBy,
    trashedRootId: optionalPageId(r.trashedRootId),
  };
}

const inWorkspace = (h: Handle) => eq(pages.workspaceId, h.workspaceId);

export async function getPage(h: Handle, pageId: PageId): Promise<PageRow | null> {
  const rows = await ormOf(h).select(columns).from(pages).where(and(inWorkspace(h), eq(pages.id, pageId))).limit(1);
  return rows[0] === undefined ? null : toRow(rows[0]);
}

/** The page row, locked until the transaction ends (serialises writers of the same page). */
export async function getPageLocked(s: Scoped, pageId: PageId): Promise<PageRow | null> {
  const rows = await s.tx.orm
    .select(columns)
    .from(pages)
    .where(and(inWorkspace(s), eq(pages.id, pageId)))
    .limit(1)
    .for("update");
  return rows[0] === undefined ? null : toRow(rows[0]);
}

/** For a write that puts body text into these pages or copies it: a lock waits until this transaction ends */
export async function holdUnlocked(s: Scoped, pageIds: readonly PageId[]): Promise<void> {
  const rows = await s.tx.orm
    .select({ locked: pages.locked })
    .from(pages)
    .where(and(inWorkspace(s), inArray(pages.id, [...pageIds])))
    .orderBy(asc(pages.id))
    .for("share");
  if (rows.some((row) => row.locked)) throw pageLocked();
}

/** The page row for a lock change: waits for `holdUnlocked`, and lets rows that only reference the page through */
export async function getPageForLockChange(s: Scoped, pageId: PageId): Promise<PageRow | null> {
  const [row] = await s.tx.orm
    .select(columns)
    .from(pages)
    .where(and(inWorkspace(s), eq(pages.id, pageId)))
    .for("no key update");
  return row === undefined ? null : toRow(row);
}

export async function setPageLocked(s: Scoped, pageId: PageId, o: { locked: boolean; updatedBy: string; at: Date }): Promise<PageRow> {
  const [row] = await s.tx.orm
    .update(pages)
    .set({ locked: o.locked, version: bump, updatedBy: o.updatedBy, updatedAt: o.at })
    .where(and(inWorkspace(s), eq(pages.id, pageId)))
    .returning(columns);
  if (row === undefined) throw new Error("setPageLocked: page vanished inside its transaction");
  return toRow(row);
}

/** Reads the DB page's `team_id` under `FOR SHARE` (closes row-create-during-move races). */
export async function readDbTeamForShare(s: Scoped, collectionId: CollectionId): Promise<TeamId | null> {
  const rows = await s.tx.orm
    .select({ teamId: pages.teamId })
    .from(pages)
    .where(and(inWorkspace(s), eq(pages.id, collectionId)))
    .limit(1)
    .for("share");
  return rows[0] === undefined ? null : TeamId.parse(rows[0].teamId);
}

/** Non-trashed pages of `teamIds` in tree order, at most `limit` (excludes collection rows). */
export async function listTree(h: Handle, teamIds: readonly TeamId[], limit: number): Promise<PageRow[]> {
  if (teamIds.length === 0) return [];
  const rows = await ormOf(h)
    .select(columns)
    .from(pages)
    .where(and(inWorkspace(h), inArray(pages.teamId, [...teamIds]), isNull(pages.trashedAt), isNull(pages.collectionId)))
    .orderBy(asc(pages.teamId), asc(pages.position), asc(pages.id))
    .limit(limit);
  return rows.map(toRow);
}

export type TeamRefRow = { id: TeamId; name: string; visibility: TeamVisibility; kind: TeamKind };

/**
 * The names the tree needs for its teams. A read of the workspaces-owned `teams` table (FK-style access
 * through its `tables.ts`): the workspaces module exports no named query for it.
 */
export async function listTeamRefs(h: Handle, teamIds: readonly TeamId[]): Promise<TeamRefRow[]> {
  if (teamIds.length === 0) return [];
  const rows = await ormOf(h)
    .select({ id: teams.id, name: teams.name, visibility: teams.visibility, kind: teams.kind })
    .from(teams)
    .where(and(eq(teams.workspaceId, h.workspaceId), inArray(teams.id, [...teamIds])))
    .orderBy(asc(teams.position), asc(teams.id));
  return rows.map((r) => ({
    id: TeamId.parse(r.id),
    name: r.name,
    visibility: TeamVisibility.parse(r.visibility),
    kind: TeamKind.parse(r.kind),
  }));
}

export type ChildCursor = { position: string; id: PageId };

/** One keyset page of the live pages directly under a page, or at a team root, in sidebar order; no rows. */
export async function listChildPages(
  h: Handle,
  at: { teamId: TeamId; parentPageId: PageId | null },
  page: { after: ChildCursor | null; limit: number },
): Promise<PageRow[]> {
  const { after } = page;
  const rows = await ormOf(h)
    .select(columns)
    .from(pages)
    .where(
      and(
        inWorkspace(h),
        eq(pages.teamId, at.teamId),
        at.parentPageId === null ? isNull(pages.parentPageId) : eq(pages.parentPageId, at.parentPageId),
        isNull(pages.collectionId),
        isNull(pages.trashedAt),
        after === null ? undefined : or(gt(pages.position, after.position), and(eq(pages.position, after.position), gt(pages.id, after.id))),
      ),
    )
    .orderBy(asc(pages.position), asc(pages.id))
    .limit(page.limit);
  return rows.map(toRow);
}

/** Non-trashed children of a page, or of a team root (`parentPageId` null), in (position, id) order. */
export async function listChildrenPositions(
  h: Handle,
  where: { teamId: TeamId; parentPageId: PageId | null },
): Promise<Array<{ id: PageId; position: string }>> {
  const parent =
    where.parentPageId === null
      ? and(eq(pages.teamId, where.teamId), eq(pages.parentType, "team"))
      : eq(pages.parentPageId, where.parentPageId);
  const rows = await ormOf(h)
    .select({ id: pages.id, position: pages.position })
    .from(pages)
    .where(and(inWorkspace(h), parent, isNull(pages.trashedAt)))
    .orderBy(asc(pages.position), asc(pages.id));
  return rows.map((r) => ({ id: PageId.parse(r.id), position: r.position }));
}

const IdRows = z.object({ rows: z.array(z.object({ id: z.string() })) });

/**
 * `pageId` and every descendant (trashed or not), parents before children. With `inGroup`, the walk only
 * crosses rows of that trash group, so nested younger groups stay out.
 */
export async function descendantIds(h: Handle, pageId: PageId, inGroup?: PageId): Promise<PageId[]> {
  const groupFilter = inGroup === undefined ? sql`` : sql`AND p.trashed_root_id = ${inGroup}`;
  const result = await ormOf(h).execute(sql`
    WITH RECURSIVE sub AS (
      SELECT id, 0 AS depth FROM pages WHERE workspace_id = ${h.workspaceId} AND id = ${pageId}
      UNION ALL
      SELECT p.id, sub.depth + 1 FROM pages p JOIN sub ON (p.parent_page_id = sub.id OR p.collection_id = sub.id)
      WHERE p.workspace_id = ${h.workspaceId} AND sub.depth < ${MAX_DEPTH} ${groupFilter}
    )
    SELECT id FROM sub ORDER BY depth, id`);
  return IdRows.parse(result).rows.map((r) => PageId.parse(r.id));
}

const TitleRows = z.object({ rows: z.array(z.object({ id: z.string(), title: z.string() })) });

/** Root-first chain from the top ancestor down to `pageId` itself. */
export async function ancestorChain(h: Handle, pageId: PageId): Promise<Array<{ id: PageId; title: string }>> {
  const result = await ormOf(h).execute(sql`
    WITH RECURSIVE up AS (
      SELECT id, title, parent_page_id, 0 AS depth FROM pages WHERE workspace_id = ${h.workspaceId} AND id = ${pageId}
      UNION ALL
      SELECT p.id, p.title, p.parent_page_id, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_page_id
      WHERE p.workspace_id = ${h.workspaceId} AND up.depth < ${MAX_DEPTH}
    )
    SELECT id, title FROM up ORDER BY depth DESC`);
  return TitleRows.parse(result).rows.map((r) => ({ id: PageId.parse(r.id), title: r.title }));
}

export type NewPage = {
  id: PageId;
  teamId: TeamId;
  parentType: "team" | "page" | "template";
  parentPageId: PageId | null;
  /** Templates only: the database the template belongs to. */
  collectionId?: CollectionId;
  title: string;
  position: string;
  createdBy: UserId;
  at: Date;
};

/** Inserts the page and its seeded `page_docs` row (every page has a body row from birth). */
export async function insertPage(s: Scoped, row: NewPage): Promise<PageRow> {
  const [inserted] = await s.tx.orm
    .insert(pages)
    .values({
      id: row.id,
      workspaceId: s.workspaceId,
      teamId: row.teamId,
      parentType: row.parentType,
      parentPageId: row.parentPageId,
      collectionId: row.collectionId ?? null,
      title: row.title,
      position: row.position,
      createdBy: row.createdBy,
      updatedBy: row.createdBy,
      createdAt: row.at,
      updatedAt: row.at,
    })
    .returning(columns);
  if (inserted === undefined) throw new Error("insertPage: no row returned");
  await s.tx.orm.insert(pageDocs).values({
    pageId: row.id,
    workspaceId: s.workspaceId,
    ydoc: seedDocState(),
    schemaVersion: DOC_SCHEMA_VERSION,
    updatedAt: row.at,
  });
  return toRow(inserted);
}

const bump = sql`${pages.version} + 1`;

export type PageFieldsPatch = {
  title?: string;
  icon?: string | null;
  fullWidth?: boolean;
  smallText?: boolean;
  cover?: PageCover | null;
};
export type PagePatch = PageFieldsPatch & { updatedBy: string; at: Date };

export async function updatePage(s: Scoped, pageId: PageId, patch: PagePatch): Promise<PageRow> {
  const [updated] = await s.tx.orm
    .update(pages)
    .set({
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.icon === undefined ? {} : { icon: patch.icon }),
      ...(patch.fullWidth === undefined ? {} : { fullWidth: patch.fullWidth }),
      ...(patch.smallText === undefined ? {} : { smallText: patch.smallText }),
      ...(patch.cover === undefined ? {} : { cover: patch.cover }),
      version: bump,
      updatedBy: patch.updatedBy,
      updatedAt: patch.at,
    })
    .where(and(inWorkspace(s), eq(pages.id, pageId)))
    .returning(columns);
  if (updated === undefined) throw new Error("updatePage: page vanished inside its transaction");
  return toRow(updated);
}

export type Placement = { parentType: "team" | "page"; parentPageId: PageId | null; position: string };

/** Moves `rootId` to `placement` and re-stamps `team_id` on the whole subtree `ids`. */
export async function moveSubtree(
  s: Scoped,
  o: { rootId: PageId; ids: readonly PageId[]; teamId: TeamId; placement: Placement; updatedBy: string; at: Date },
): Promise<PageRow> {
  const [check] = await s.tx.orm
    .select({ collectionId: pages.collectionId })
    .from(pages)
    .where(and(inWorkspace(s), eq(pages.id, o.rootId)))
    .limit(1);
  if (check !== undefined && check.collectionId !== null) throw new AppError("INVALID_PARENT");
  const stamp = { teamId: o.teamId, version: bump, updatedBy: o.updatedBy, updatedAt: o.at };
  await s.tx.orm
    .update(pages)
    .set(stamp)
    .where(and(inWorkspace(s), inArray(pages.id, [...o.ids])));
  const [root] = await s.tx.orm
    .update(pages)
    .set({ ...o.placement })
    .where(and(inWorkspace(s), eq(pages.id, o.rootId)))
    .returning(columns);
  if (root === undefined) throw new Error("moveSubtree: page vanished inside its transaction");
  await s.tx.orm
    .update(pages)
    .set({ teamId: o.teamId })
    .where(and(inWorkspace(s), inArray(pages.collectionId, [...o.ids]), ne(pages.teamId, o.teamId)));
  return toRow(root);
}

/** Live root pages of a team (`parent_type = 'team'`, not trashed), in sidebar order. */
export async function listTeamRootPages(h: Handle, teamId: TeamId): Promise<PageRow[]> {
  const rows = await ormOf(h)
    .select(columns)
    .from(pages)
    .where(
      and(
        inWorkspace(h),
        eq(pages.teamId, teamId),
        eq(pages.parentType, "team"),
        isNull(pages.collectionId),
        isNull(pages.trashedAt),
      ),
    )
    .orderBy(asc(pages.position), asc(pages.id));
  return rows.map(toRow);
}

/** Re-places one team-root page (teamspace delete, `move` mode); the team stamp comes from `restampTeam`. */
export async function placeTeamRoot(
  s: Scoped,
  o: { rootId: PageId; position: string; updatedBy: string; at: Date },
): Promise<void> {
  await s.tx.orm
    .update(pages)
    .set({
      parentType: "team",
      parentPageId: null,
      position: o.position,
      version: bump,
      updatedBy: o.updatedBy,
      updatedAt: o.at,
    })
    .where(and(inWorkspace(s), eq(pages.id, o.rootId)));
}

/** Moves every page of the source team (live, trashed, rows, templates) to the target; returns their ids. */
export async function restampTeam(
  s: Scoped,
  o: { fromTeamId: TeamId; toTeamId: TeamId },
): Promise<PageId[]> {
  const rows = await s.tx.orm
    .update(pages)
    .set({ teamId: o.toTeamId })
    .where(and(inWorkspace(s), eq(pages.teamId, o.fromTeamId)))
    .returning({ id: pages.id });
  return rows.map((row) => PageId.parse(row.id));
}

/** Trashes the not-yet-trashed rows of `ids` as one group rooted at `rootId`; returns the ids it trashed. */
export async function trashGroup(
  s: Scoped,
  o: { rootId: PageId; ids: readonly PageId[]; by: string | null; at: Date },
): Promise<PageId[]> {
  const rows = await s.tx.orm
    .update(pages)
    .set({ trashedAt: o.at, trashedBy: o.by, trashedRootId: o.rootId, version: bump, updatedAt: o.at })
    .where(and(inWorkspace(s), inArray(pages.id, [...o.ids]), isNull(pages.trashedAt)))
    .returning({ id: pages.id });
  const trashed = new Set(rows.map((r) => r.id));
  return o.ids.filter((id) => trashed.has(id));
}

/** Clears the trash state of `ids`; `root` (when given) is also re-placed (the team-root fallback). */
export async function restoreGroup(
  s: Scoped,
  o: { ids: readonly PageId[]; root: { id: PageId; placement: Placement } | null; updatedBy: string; at: Date },
): Promise<PageId[]> {
  const rows = await s.tx.orm
    .update(pages)
    .set({ trashedAt: null, trashedBy: null, trashedRootId: null, version: bump, updatedBy: o.updatedBy, updatedAt: o.at })
    .where(and(inWorkspace(s), inArray(pages.id, [...o.ids]), isNotNull(pages.trashedAt)))
    .returning({ id: pages.id });
  if (o.root !== null) {
    await s.tx.orm
      .update(pages)
      .set({ ...o.root.placement })
      .where(and(inWorkspace(s), eq(pages.id, o.root.id)));
  }
  const restored = new Set(rows.map((r) => r.id));
  return o.ids.filter((id) => restored.has(id));
}

/** One statement for the whole subtree: the parent FK is `NO ACTION`, checked at statement end. */
export async function deleteSubtree(s: Scoped, ids: readonly PageId[]): Promise<void> {
  if (ids.length === 0) return;
  await s.tx.orm.delete(pages).where(and(inWorkspace(s), inArray(pages.id, [...ids])));
}

/**
 * Moves nested group roots (rows in `ids` that start their own trash group, other than `exceptRoot`) and
 * that are trashed at or after `keepNewerThan` out to their team root; their trash state is kept.
 */
export async function detachNestedGroups(
  s: Scoped,
  o: { ids: readonly PageId[]; exceptRoot: PageId; keepNewerThan: Date },
): Promise<PageId[]> {
  const rows = await s.tx.orm
    .update(pages)
    .set({ parentType: "team", parentPageId: null })
    .where(
      and(
        inWorkspace(s),
        inArray(pages.id, [...o.ids]),
        isNull(pages.collectionId),
        sql`${pages.trashedRootId} = ${pages.id}`,
        sql`${pages.id} <> ${o.exceptRoot}`,
        sql`${pages.trashedAt} >= ${o.keepNewerThan}`,
      ),
    )
    .returning({ id: pages.id });
  return rows.map((r) => PageId.parse(r.id));
}

export type TrashRow = PageRow & { parentTitle: string | null; isDatabase: boolean };
export type TrashCursor = { trashedAt: Date; id: PageId };

/** Trash group roots of `teamIds`, newest first, after `cursor`; the caller asks for `limit + 1` to learn whether a next page exists. */
export async function listTrash(
  h: Handle,
  teamIds: readonly TeamId[],
  page: { cursor: TrashCursor | null; limit: number },
): Promise<TrashRow[]> {
  if (teamIds.length === 0) return [];
  const { cursor, limit } = page;
  const before =
    cursor === null
      ? undefined
      : or(
          lt(pages.trashedAt, cursor.trashedAt),
          and(eq(pages.trashedAt, cursor.trashedAt), lt(pages.id, cursor.id)),
        );
  const rows = await ormOf(h)
    .select(columns)
    .from(pages)
    .where(
      and(
        inWorkspace(h),
        inArray(pages.teamId, [...teamIds]),
        isNotNull(pages.trashedAt),
        sql`${pages.trashedRootId} = ${pages.id}`,
        before,
      ),
    )
    .orderBy(desc(pages.trashedAt), desc(pages.id))
    .limit(limit);
  // A database row's parent is its database page (`collectionId`), not a `parentPageId`.
  const parentOf = (r: (typeof rows)[number]): string | null => (r.parentType === "collection" ? r.collectionId : r.parentPageId);
  const parentIds = rows.flatMap((r) => parentOf(r) ?? []);
  const parents = parentIds.length === 0 ? [] : await ormOf(h).select({ id: pages.id, title: pages.title }).from(pages).where(and(inWorkspace(h), inArray(pages.id, parentIds)));
  const titles = new Map(parents.map((p) => [p.id, p.title]));
  const ids = rows.map((r) => r.id);
  const found = ids.length === 0 ? [] : await ormOf(h).select({ id: collections.id }).from(collections).where(and(eq(collections.workspaceId, h.workspaceId), inArray(collections.id, ids)));
  const databases = new Set<string>(found.map((c) => c.id));
  return rows.map((r) => ({ ...toRow(r), parentTitle: titles.get(parentOf(r) ?? "") ?? null, isDatabase: databases.has(r.id) }));
}

/** Expired trash group roots across every workspace: the purge job's one deliberately unscoped query. */
export async function listExpiredGroupRoots(
  orm: NodePgDatabase,
  o: { olderThan: Date; limit: number },
): Promise<Array<{ id: PageId; workspaceId: WorkspaceId }>> {
  const rows = await orm
    .select({ id: pages.id, workspaceId: pages.workspaceId })
    .from(pages)
    .where(and(isNotNull(pages.trashedAt), lt(pages.trashedAt, o.olderThan), sql`${pages.trashedRootId} = ${pages.id}`))
    .orderBy(asc(pages.trashedAt), asc(pages.id))
    .limit(o.limit);
  return rows.map((r) => ({ id: PageId.parse(r.id), workspaceId: WorkspaceId.parse(r.workspaceId) }));
}

/** The page's stored cover, or null (derive keeps a cover file referenced). */
export async function readPageCover(h: Handle, pageId: PageId): Promise<PageCover | null> {
  const [row] = await ormOf(h).select({ cover: pages.cover }).from(pages).where(and(inWorkspace(h), eq(pages.id, pageId))).limit(1);
  return parsePageCover(row?.cover);
}

/** Returns true when `collectionId` has a row in `collections` within the workspace. */
export async function hasCollectionRow(h: Handle, collectionId: CollectionId): Promise<boolean> {
  const [row] = await ormOf(h)
    .select({ id: collections.id })
    .from(collections)
    .where(and(eq(collections.workspaceId, h.workspaceId), eq(collections.id, collectionId)))
    .limit(1);
  return row !== undefined;
}

/** True when a page or database outside Trash has `pageId` as its parent. */
export async function hasLiveChildren(h: Handle, pageId: PageId): Promise<boolean> {
  const [row] = await ormOf(h)
    .select({ id: pages.id })
    .from(pages)
    .where(and(eq(pages.workspaceId, h.workspaceId), eq(pages.parentPageId, pageId), isNull(pages.trashedAt)))
    .limit(1);
  return row !== undefined;
}

/** Serialises structure changes (create, move, trash, restore, delete, purge) of one workspace's page tree. */
export async function lockTree(s: Scoped): Promise<void> {
  await s.tx.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`pages-tree:${s.workspaceId}`]);
}
