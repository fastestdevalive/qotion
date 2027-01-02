import { and, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { PageId, TeamId, WorkspaceId, type TeamRole, type TeamVisibility } from "@tn/core/contracts";
import type { AccessFacts } from "@tn/core/domain";
import type { WriteTx } from "../../../db/tx.ts";
import { AppError } from "../../../errors.ts";
import { pages } from "./tables.ts";

export type PageParentType = "team" | "page" | "collection";

/** What access decisions and the realtime layers need to know about a page; never title or body. */
export type PageFacts = {
  pageId: PageId;
  workspaceId: WorkspaceId;
  teamId: TeamId;
  parentType: PageParentType;
  parentPageId: PageId | null;
  trashedAt: Date | null;
  /** The body is encrypted with a password: nothing on the server may read or write it */
  locked: boolean;
  version: number;
};

export type PagesPort = {
  getFacts(pageId: PageId): Promise<PageFacts | null>;
  /** Unknown ids are absent from the map. */
  getFactsMany(pageIds: readonly PageId[]): Promise<Map<PageId, PageFacts>>;
  /** The subset of `pageIds` that exist in `workspaceId`. */
  existing(workspaceId: WorkspaceId, pageIds: readonly PageId[]): Promise<Set<PageId>>;
  /** For readable content added to a page: refuses a locked one, and a lock waits until `tx` ends */
  holdUnlocked(tx: WriteTx, at: { workspaceId: WorkspaceId; pageId: PageId }): Promise<void>;
};

/** The message reaches agents, which have to tell a locked page from a broken one */
export const pageLocked = (): AppError => new AppError("PAGE_LOCKED", "The page is locked with a password: its body can only be read and edited in the app");

export type PagesPortDb = { orm: NodePgDatabase };

const factColumns = {
  id: pages.id,
  workspaceId: pages.workspaceId,
  teamId: pages.teamId,
  parentType: pages.parentType,
  parentPageId: pages.parentPageId,
  trashedAt: pages.trashedAt,
  locked: pages.locked,
  version: pages.version,
};

/** `template` rows read as `collection`: `ParentType` is a wire enum and never widens. */
export function parseParentType(value: string): PageParentType {
  if (value === "template") return "collection";
  if (value === "team" || value === "page" || value === "collection") return value;
  throw new Error(`pages.parent_type has unknown value ${value}`);
}

function toFacts(row: {
  id: string;
  workspaceId: string;
  teamId: string;
  parentType: string;
  parentPageId: string | null;
  trashedAt: Date | null;
  locked: boolean;
  version: number;
}): PageFacts {
  return {
    pageId: PageId.parse(row.id),
    workspaceId: WorkspaceId.parse(row.workspaceId),
    teamId: TeamId.parse(row.teamId),
    parentType: parseParentType(row.parentType),
    parentPageId: row.parentPageId === null ? null : PageId.parse(row.parentPageId),
    trashedAt: row.trashedAt,
    locked: row.locked,
    version: row.version,
  };
}

export function createPagesPort(db: PagesPortDb): PagesPort {
  const getFactsMany = async (pageIds: readonly PageId[]): Promise<Map<PageId, PageFacts>> => {
    const out = new Map<PageId, PageFacts>();
    if (pageIds.length === 0) return out;
    const rows = await db.orm.select(factColumns).from(pages).where(inArray(pages.id, [...pageIds]));
    for (const row of rows) {
      const facts = toFacts(row);
      out.set(facts.pageId, facts);
    }
    return out;
  };
  return {
    async getFacts(pageId) {
      return (await getFactsMany([pageId])).get(pageId) ?? null;
    },
    getFactsMany,
    async existing(workspaceId, pageIds) {
      if (pageIds.length === 0) return new Set();
      const rows = await db.orm
        .select({ id: pages.id })
        .from(pages)
        .where(and(eq(pages.workspaceId, workspaceId), inArray(pages.id, [...pageIds])));
      return new Set(rows.map((row) => PageId.parse(row.id)));
    },
    async holdUnlocked(tx, { workspaceId, pageId }) {
      const [row] = await tx.orm
        .select({ locked: pages.locked })
        .from(pages)
        .where(and(eq(pages.workspaceId, workspaceId), eq(pages.id, pageId)))
        .for("share");
      if (row?.locked === true) throw pageLocked();
    },
  };
}

/**
 * Access facts for a page: the workspace membership plus the page's own team and the viewer's
 * membership in it. `team` is always set, so `can(page.*)` never runs without a team.
 */
export function pageAccessFacts(
  page: PageFacts,
  membership: AccessFacts["membership"],
  teamMembership: { visibility: TeamVisibility; membership: { role: TeamRole } | null },
): AccessFacts {
  return {
    workspaceId: page.workspaceId,
    membership,
    team: { id: page.teamId, visibility: teamMembership.visibility, membership: teamMembership.membership },
  };
}
