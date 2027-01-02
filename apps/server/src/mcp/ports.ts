import type {
  BlockAnchor,
  CollectionId,
  CommentBody,
  CommentId,
  ConsentId,
  PageCover,
  PageId,
  Property,
  PropertyId,
  PropertyType,
  PropertyValue,
  RowId,
  TeamId,
  TeamKind,
  TeamRole,
  TeamVisibility,
  ThreadId,
  TokenScope,
  UserId,
  ViewConfig,
  ViewId,
  ViewType,
  WorkspaceId,
  RowRollups,
} from "@tn/core/contracts";
import type { ServiceCtx } from "../db/ctx.ts";

// Tools code against these ports, never against module services.
type Ctx = ServiceCtx;

export type Located =
  | { kind: "page"; workspaceId: WorkspaceId; pageId: PageId; collectionId: CollectionId | null } // row when collectionId is set
  | { kind: "database"; workspaceId: WorkspaceId; collectionId: CollectionId; pageId: PageId }
  | { kind: "view"; workspaceId: WorkspaceId; viewId: ViewId; collectionId: CollectionId };

export type Parent =
  | { type: "page"; pageId: PageId }
  | { type: "team"; teamId: TeamId }
  | { type: "collection"; collectionId: CollectionId };

export type SchemaOp =
  | { op: "add"; name: string; type: PropertyType; config: unknown }
  | { op: "rename"; propertyId: PropertyId; version: number; name: string }
  | { op: "remove"; propertyId: PropertyId; version: number }
  | { op: "set_config"; propertyId: PropertyId; version: number; config: unknown }
  | { op: "set_formula"; propertyId: PropertyId; expression: string } // display form; applied to the current version
  | { op: "set_description"; description: string };

/** Who a verified MCP request acts for. */
export type McpPrincipal =
  | { kind: "oauth"; userId: UserId; clientId: string; consentId: ConsentId; scope: "read_write" }
  | { kind: "pat"; userId: UserId; tokenId: string; clientId: `pat:${string}`; workspaceId: WorkspaceId; scope: TokenScope; createdAt: Date };

export interface McpAuthPort {
  verifyAccessToken(
    token: string,
  ): Promise<{ userId: UserId; clientId: string; consentId: ConsentId; expiresAt: Date } | null>;
  verifyApiToken(
    token: string,
  ): Promise<{ tokenId: string; userId: UserId; workspaceId: WorkspaceId; scope: TokenScope; createdAt: Date } | null>;
  grantedWorkspaces(i: {
    consentId: ConsentId;
    userId: UserId;
    clientId: string;
  }): Promise<{ workspaceId: WorkspaceId; createdAt: Date }[]>;
  memberSince(userId: UserId, workspaceId: WorkspaceId): Promise<Date | null>; // grantAuth.memberSince
  locate(id: string): Promise<Located | null>;
}

/** Who made a row and last changed it; the source of the created/edited properties. */
export type RowMeta = { createdAt: string; createdBy: UserId; lastEditedAt: string; lastEditedBy: UserId; rollups?: RowRollups | undefined };
/** Titles of the pages relation values name that the caller may read. */
export type RelatedTitles = ReadonlyMap<RowId, string>;
export type McpRow = { id: RowId; title: string; properties: Record<PropertyId, PropertyValue>; related?: RelatedTitles } & RowMeta;
type CollectionView = { id: ViewId; name: string; type: string; version: number; config: ViewConfig };
type ChildParent = Exclude<Parent, { type: "collection" }>;
/** A page's emoji icon and cover; on writes, absent keeps it and null removes it. */
export type PageLook = { icon?: string | null; cover?: PageCover | null };

export type McpTeam = {
  id: TeamId;
  name: string;
  kind: TeamKind;
  visibility: TeamVisibility;
  role: TeamRole | null;
  memberCount: number;
  members?: { userId: UserId; name: string; role: TeamRole }[];
};

export interface McpServices {
  workspace(ctx: Ctx): Promise<{ id: WorkspaceId; slug: string; name: string; teams: { id: TeamId; name: string; kind: TeamKind }[] }>; // teams: only those whose pages the user may read (closed teams of others never appear)
  teams(ctx: Ctx, i: { includeMembers: boolean }): Promise<McpTeam[]>; // same visibility as `workspace().teams`
  /** The user's Private team, created on first use. */
  personalTeamId(ctx: Ctx): Promise<TeamId>;
  listPages(
    ctx: Ctx,
    i: ({ teamId: TeamId } | { parentPageId: PageId }) & { limit: number; cursor?: string },
  ): Promise<{ pages: { id: PageId; title: string; isDatabase: boolean }[]; nextCursor: string | null }>;
  memberNames(ctx: Ctx): Promise<{ userId: UserId; name: string }[]>; // op("workspace.list_member_names"); no email, no role
  /** The members with these emails, for writes and filters that name people by them; emails are never returned. */
  memberIdsByEmail(ctx: Ctx, emails: readonly string[]): Promise<ReadonlyMap<string, UserId>>;
  search(
    ctx: Ctx,
    i: { query: string; limit: number; trashed?: boolean; teamId?: TeamId }, // trashed: search Trash instead of live pages
  ): Promise<{ id: PageId; kind: "page" | "row" | "database"; title: string; snippet: string }[]>; // sentinels stripped
  page(
    ctx: Ctx,
    id: PageId,
  ): Promise<{
    id: PageId;
    title: string;
    teamId: TeamId;
    collectionId: CollectionId | null;
    properties: Record<PropertyId, PropertyValue>;
    icon: string | null;
    cover: PageCover | null;
    locked?: true;
    trashedAt?: string; // set only for a page in Trash; a trashed row has empty `properties`
    rowMeta?: RowMeta; // set only for a live database row
    related?: RelatedTitles;
  }>;
  pageMarkdown(ctx: Ctx, id: PageId): Promise<string>;
  collection(
    ctx: Ctx,
    id: CollectionId,
  ): Promise<{ id: CollectionId; pageId: PageId; title: string; description: string; properties: Property[]; views: CollectionView[] }>; // Property carries version
  rows(ctx: Ctx, id: CollectionId): Promise<McpRow[]>; // non-trashed, at most 5,000
  /** `ids` are derived idempotency keys (a retried batch replays instead of creating twice). */
  createPage(
    ctx: Ctx,
    i: { parent: Parent; title: string; properties?: Record<PropertyId, PropertyValue>; append?: boolean; look?: PageLook; ids?: { create: string; look: string } },
  ): Promise<{ id: PageId; warnings?: string[] }>; // warnings: a cover that could not be downloaded
  updatePage(
    ctx: Ctx,
    id: PageId,
    i: { title?: string; properties?: Record<PropertyId, PropertyValue>; look?: PageLook },
  ): Promise<{ overwrote: PropertyId[]; warnings?: string[] }>;
  /** `opts.mutationId` replays a body write instead of appending twice on a retry. */
  writeMarkdown(ctx: Ctx, id: PageId, md: string, opts: { mode: "replace" | "append"; mutationId?: string }): Promise<void>;
  /**
   * Downloads an https image and stores it as a file of page `id`; returns its `/api/v1/files/<id>` URL. Throws
   * AppError (the message says why). Absent when the server cannot fetch images: images then stay links.
   */
  storeRemoteImage?(ctx: Ctx, id: PageId, url: string): Promise<string>;
  /**
   * Downloads an https attachment (`<file|pdf|video|audio source>`) and stores it as a file of page `id`; returns
   * its `/api/v1/files/<id>` URL. Absent when the server cannot fetch files: attachments then stay links.
   */
  storeRemoteFile?(ctx: Ctx, id: PageId, url: string, name?: string): Promise<string>;
  /** `afterId` is the sibling to land after; absent or `null` means first. */
  movePage(ctx: Ctx, id: PageId, target: ChildParent & { afterId?: PageId | null }): Promise<void>;
  trashPage(ctx: Ctx, id: PageId): Promise<void>;
  /** Root-first ids of the page's ancestors, crossing database boundaries, ending with `id`. Permission-checked, Trash included. */
  lineage(ctx: Ctx, id: PageId): Promise<PageId[]>;
  restorePage(ctx: Ctx, id: PageId): Promise<{ restoredIds: PageId[]; restoredTo: "original" | "team-root" }>;
  createDatabase(
    ctx: Ctx,
    i: {
      parent: ChildParent;
      title: string;
      inline: boolean;
      description?: string;
      look?: PageLook; // the database page's icon and cover
      properties: { name: string; type: PropertyType; config: unknown }[]; // a title entry names the title; formulas in display form
    },
  ): Promise<{ collectionId: CollectionId; pageId: PageId; warnings?: string[] }>;
  applySchemaOp(ctx: Ctx, id: CollectionId, op: SchemaOp): Promise<void>; // one database property op; the tool loops and stops at the first error
  createView(
    ctx: Ctx,
    i: { collectionId: CollectionId; name: string; type: ViewType; config: ViewConfig },
  ): Promise<{ id: ViewId }>;
  updateView(ctx: Ctx, id: ViewId, i: { name?: string; config?: ViewConfig }, ifMatch: number): Promise<void>;
  defaultTeamId(ctx: Ctx): Promise<TeamId>; // the visible team with isDefault ("General" in personal workspaces)
  getComments(
    ctx: Ctx,
    i: { pageId: PageId; includeResolved: boolean },
  ): Promise<{
    threads: {
      id: ThreadId;
      blockId: BlockAnchor | null;
      anchorKind: string;
      /** Untrusted page text; null for a page thread or a block thread whose block is gone. */
      quote: string | null;
      lastActivityAt: string;
      resolved: boolean;
      comments: {
        id: CommentId;
        authorName: string;
        createdAt: string;
        deleted: boolean;
        body: CommentBody | null;
      }[];
    }[];
    mentionNames: Record<string, string>;
  }>;
  createComment(
    ctx: Ctx,
    i: { pageId: PageId; blockId?: BlockAnchor; quoteText?: string; threadId?: ThreadId; body: CommentBody },
  ): Promise<{ threadId: ThreadId; commentId: CommentId }>;
}
