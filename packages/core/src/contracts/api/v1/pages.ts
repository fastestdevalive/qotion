import { z } from "zod";
import { CollectionId, PageId, TeamId, UserId, WorkspaceId } from "../../ids.ts";
import { Instant } from "../../stored/date.ts";
import { PageCover, PageCoverRead } from "../../stored/page-cover.ts";
import { TeamKind, TeamVisibility } from "../../stored/tenancy.ts";

const WORKSPACE_ID = "01950000-0000-7000-8000-000000000010";
const TEAM_ID = "01950000-0000-7000-8000-000000000020";
const USER_ID = "01950000-0000-7000-8000-000000000001";
const PAGE_ID = "01950000-0000-7000-8000-000000000030";
const CHILD_ID = "01950000-0000-7000-8000-000000000031";
const AT = "2026-12-09T11:00:00.000Z";

export const TITLE_MAX = 2_000;
export const ICON_MAX = 16;

const SUMMARY_EXAMPLE = {
  id: PAGE_ID,
  workspaceId: WORKSPACE_ID,
  teamId: TEAM_ID,
  parentType: "team" as const,
  parentPageId: null,
  collectionId: null,
  title: "Roadmap",
  icon: null,
  position: "a0",
  version: 1,
  createdBy: USER_ID,
  updatedAt: AT,
  trashedAt: null,
};

export const PageSummary = z
  .object({
    id: PageId,
    workspaceId: WorkspaceId,
    teamId: TeamId,
    parentType: z.enum(["team", "page", "collection"]),
    parentPageId: PageId.nullable(),
    collectionId: CollectionId.nullable(),
    title: z.string().max(TITLE_MAX),
    icon: z.string().max(ICON_MAX).nullable(),
    position: z.string(),
    version: z.number().int().min(0),
    createdBy: UserId,
    updatedAt: Instant,
    trashedAt: Instant.nullable(),
    fullWidth: z.boolean().optional(),
    smallText: z.boolean().optional(),
    cover: PageCoverRead.optional(),
    isTemplate: z.boolean().optional().meta({ description: "True for a database template page (parentType reads `collection`)" }),
    locked: z.boolean().optional().meta({ description: "True when the body is encrypted with a password; title, icon and cover stay readable" }),
  })
  .meta({ id: "PageSummary", description: "A page as listed in the tree and returned by page writes", examples: [SUMMARY_EXAMPLE] });
export type PageSummary = z.infer<typeof PageSummary>;

export const TeamRef = z
  .object({ id: TeamId, name: z.string(), visibility: TeamVisibility, kind: TeamKind })
  .meta({
    id: "TeamRef",
    description: "A team a page tree belongs to; clients read `visibility` with parseTeamVisibility (unknown fallback)",
    examples: [{ id: TEAM_ID, name: "General", visibility: "open", kind: "team" }],
  });
export type TeamRef = z.infer<typeof TeamRef>;

/** Client reader for a visibility value a newer server may add; anything unrecognised is "unknown". */
export function parseTeamVisibility(raw: unknown): TeamVisibility | "unknown" {
  const parsed = TeamVisibility.safeParse(raw);
  return parsed.success ? parsed.data : "unknown";
}

export const PageTree = z
  .object({ teams: z.array(TeamRef), pages: z.array(PageSummary).max(5_000) })
  .meta({
    id: "PageTree",
    description: "Non-trashed pages of the teams the caller can see (at most 5,000)",
    examples: [{ teams: [{ id: TEAM_ID, name: "General", visibility: "open", kind: "team" }], pages: [SUMMARY_EXAMPLE] }],
  });
export type PageTree = z.infer<typeof PageTree>;

/** `{}` body of the bodiless non-GET routes (trash, restore, delete, complete); the mutation id is a header. */
export const EmptyBody = z
  .strictObject({})
  .meta({ id: "EmptyBody", description: "Empty JSON object sent by routes without input", examples: [{}] });
export type EmptyBody = z.infer<typeof EmptyBody>;

export const CreatePageInput = z
  .strictObject({
    teamId: TeamId,
    parentPageId: PageId.nullable(),
    afterId: PageId.nullable(),
    title: z.string().max(TITLE_MAX).optional(),
  })
  .meta({
    id: "CreatePageInput",
    description: "Create a page under a team root or a parent page, after a sibling (null = first)",
    examples: [{ teamId: TEAM_ID, parentPageId: null, afterId: null, title: "Roadmap" }],
  });
export type CreatePageInput = z.infer<typeof CreatePageInput>;

export const PatchPageInput = z
  .strictObject({
    title: z.string().max(TITLE_MAX).optional(),
    icon: z.string().max(ICON_MAX).nullable().optional(),
    fullWidth: z.boolean().optional(),
    smallText: z.boolean().optional(),
    cover: PageCover.nullable().optional(),
  })
  .meta({ id: "PatchPageInput", description: "Field-level patch of a page title, icon, format and cover", examples: [{ title: "Roadmap 2027" }] });
export type PatchPageInput = z.infer<typeof PatchPageInput>;

export const MovePageInput = z
  .strictObject({ teamId: TeamId, parentPageId: PageId.nullable(), afterId: PageId.nullable() })
  .meta({
    id: "MovePageInput",
    description: "Move a page (with its subtree) to a team root or under a parent, after a sibling",
    examples: [{ teamId: TEAM_ID, parentPageId: null, afterId: null }],
  });
export type MovePageInput = z.infer<typeof MovePageInput>;

export const PageResponse = z
  .object({ page: PageSummary })
  .meta({ id: "PageResponse", description: "A single page", examples: [{ page: SUMMARY_EXAMPLE }] });
export type PageResponse = z.infer<typeof PageResponse>;

export const Breadcrumb = z
  .object({ id: PageId, title: z.string() })
  .meta({ id: "PageBreadcrumb", description: "An ancestor page in a breadcrumb trail", examples: [{ id: PAGE_ID, title: "Roadmap" }] });

export const PageDetail = z
  .object({
    page: PageSummary,
    breadcrumbs: z.array(Breadcrumb),
    canEdit: z.boolean(),
    canLock: z.boolean().optional().meta({ description: "True when the caller may lock the page with a password, which takes the right to delete it forever" }),
    isDatabase: z.boolean().optional().meta({ description: "True when the page is a database collection" }),
    hasChildren: z.boolean().optional().meta({ description: "True when live pages (subpages or databases) sit directly under this one, readable in the tree or not" }),
  })
  .meta({
    id: "PageDetail",
    description: "A page with its ancestors and whether the caller may edit it",
    examples: [{ page: SUMMARY_EXAMPLE, breadcrumbs: [{ id: PAGE_ID, title: "Roadmap" }], canEdit: true }],
  });
export type PageDetail = z.infer<typeof PageDetail>;

export const MovePageResponse = z
  .object({ page: PageSummary, movedIds: z.array(PageId) })
  .meta({ id: "MovePageResponse", description: "The moved page and every id in the moved subtree", examples: [{ page: SUMMARY_EXAMPLE, movedIds: [PAGE_ID, CHILD_ID] }] });
export type MovePageResponse = z.infer<typeof MovePageResponse>;

export const TrashPageResponse = z
  .object({ trashedIds: z.array(PageId) })
  .meta({ id: "TrashPageResponse", description: "Every id moved to the trash", examples: [{ trashedIds: [PAGE_ID, CHILD_ID] }] });
export type TrashPageResponse = z.infer<typeof TrashPageResponse>;

export const RestorePageResponse = z
  .object({ page: PageSummary, restoredIds: z.array(PageId), restoredTo: z.enum(["original", "team-root"]) })
  .meta({
    id: "RestorePageResponse",
    description: "The restored page, every restored id, and where it landed",
    examples: [{ page: SUMMARY_EXAMPLE, restoredIds: [PAGE_ID, CHILD_ID], restoredTo: "original" }],
  });
export type RestorePageResponse = z.infer<typeof RestorePageResponse>;

export const DeletePageResponse = z
  .object({ deletedIds: z.array(PageId) })
  .meta({ id: "DeletePageResponse", description: "Every id deleted forever", examples: [{ deletedIds: [PAGE_ID, CHILD_ID] }] });
export type DeletePageResponse = z.infer<typeof DeletePageResponse>;

export const DuplicatePageInput = z
  .strictObject({ includeChildren: z.boolean().optional() })
  .meta({
    id: "DuplicatePageInput",
    description: "Duplicate a page (and optionally its subtree; defaults to true)",
    examples: [{ includeChildren: true }],
  });
export type DuplicatePageInput = z.infer<typeof DuplicatePageInput>;

export const DuplicatePageResponse = z
  .object({ page: PageSummary, copiedIds: z.array(PageId) })
  .meta({
    id: "DuplicatePageResponse",
    description: "The duplicated root page and every copied page id",
    examples: [{ page: SUMMARY_EXAMPLE, copiedIds: [PAGE_ID, CHILD_ID] }],
  });
export type DuplicatePageResponse = z.infer<typeof DuplicatePageResponse>;
