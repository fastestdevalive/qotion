import { z } from "zod";
import { PageId, TeamId } from "../ids.ts";
import { PageCoverRead } from "../stored/page-cover.ts";

// One field table for the page events: the /ws envelope (v1.ts) and the stored event (stored.ts) both build
// from it, so a wire field and its stored twin cannot drift.
export const ParentType = z
  .enum(["team", "page", "collection"])
  .meta({ id: "PageParentType", description: "What a page hangs under: a team root, another page, or a database", examples: ["team"] });
export type ParentType = z.infer<typeof ParentType>;

const Position = z.string().min(1).max(256);
const Version = z.number().int().min(0);
const PageIds = z.array(PageId).max(10_000);
const Parent = { parentType: ParentType, parentPageId: PageId.nullable() };

export const PAGE_EVENT_FIELDS = {
  "page.created": {
    pageId: PageId,
    ...Parent,
    title: z.string().max(2_000),
    icon: z.string().max(16).nullable().optional(),
    position: Position,
    version: Version,
    // Set when the new page already has sub-pages (a duplicate); they get no event of their own.
    hasChildren: z.boolean().optional(),
  },
  "page.updated": {
    pageId: PageId,
    version: Version,
    changed: z.object({
      title: z.string().max(2_000).optional(),
      icon: z.string().max(16).nullable().optional(),
      fullWidth: z.boolean().optional(),
      smallText: z.boolean().optional(),
      cover: PageCoverRead.optional(),
      locked: z.boolean().optional(),
    }),
  },
  "page.moved": {
    pageId: PageId,
    fromTeamId: TeamId,
    ...Parent,
    position: Position,
    version: Version,
    movedIds: PageIds,
  },
  "page.left": { pageId: PageId, pageIds: PageIds },
  "page.trashed": { pageId: PageId, pageIds: PageIds, ...Parent },
  "page.restored": { pageId: PageId, pageIds: PageIds, ...Parent, position: Position },
  "page.deleted": { pageId: PageId, pageIds: PageIds },
} as const;

export type PageEventName = keyof typeof PAGE_EVENT_FIELDS;
