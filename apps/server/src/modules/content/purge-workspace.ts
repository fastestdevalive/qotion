import type { TeamId, WorkspaceId } from "@tn/core/contracts";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { favorites } from "./favorites/tables.ts";
import { pages } from "./pages/tables.ts";
import { externalRefs } from "./tables.ts";

/**
 * Purge step (workspace delete, 30 days on): favorites, external refs, then every page in ONE statement.
 * `pages_parent_fk`/`pages_collection_fk` are NO ACTION, checked at statement end, so the whole tree
 * (rows, collections, views, embeds, docs, blocks, editors) goes in one DELETE.
 */
export async function purgeWorkspaceContent(
  db: Pick<Db, "orm">,
  workspaceId: WorkspaceId,
): Promise<void> {
  await db.orm.delete(favorites).where(eq(favorites.workspaceId, workspaceId));
  await db.orm.delete(externalRefs).where(eq(externalRefs.workspaceId, workspaceId));
  await db.orm.delete(pages).where(eq(pages.workspaceId, workspaceId));
}

/** Returns page IDs belonging to a team (used to purge comments before deleting the team's pages). */
export async function listTeamPageIds(db: Pick<Db, "orm">, teamId: TeamId): Promise<string[]> {
  const rows = await db.orm.select({ id: pages.id }).from(pages).where(eq(pages.teamId, teamId));
  return rows.map((r) => r.id);
}

/** Permanently deletes favorites and every page (plus cascading docs/blocks/collections/views) in a team. */
export async function purgeTeamContent(db: Pick<Db, "orm">, teamId: TeamId): Promise<void> {
  const pageIds = await listTeamPageIds(db, teamId);
  if (pageIds.length > 0) {
    await db.orm.delete(favorites).where(inArray(favorites.pageId, pageIds));
  }
  await db.orm.delete(pages).where(eq(pages.teamId, teamId));
}
