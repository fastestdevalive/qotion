import type {
  FileId,
  CollectionBundle,
  CollectionId,
  CommentResponse,
  CreateCollectionBody,
  CreatePropertyBody,
  CreateReplyRequest,
  CreateRowBody,
  CreateRowResponse,
  CreateThreadRequest,
  CreateViewBody,
  ListTeamsResponse,
  ListThreadsQuery,
  MovePageInput,
  MovePageResponse,
  PageDetail,
  PageId,
  PageResponse,
  PageTree,
  PatchPageInput,
  PatchRowBody,
  PatchRowResponse,
  PropertyId,
  PropertyResponse,
  PutPropertyBody,
  PutPropertyResponse,
  PutViewBody,
  RestorePageResponse,
  RowId,
  RowsPage,
  RowsQuery,
  SearchQuery,
  SearchResponse,
  TeamId,
  TeamRole,
  ThreadId,
  ThreadResponse,
  ThreadsResponse,
  UserId,
  ViewId,
  ViewResponse,
  WorkspaceDetail,
} from "@tn/core/contracts";
import type { ServiceCtx } from "../db/ctx.ts";
import type { CreatePageServiceInput, FlushedDocReader } from "../modules/content/index.ts";

/** Structural dependencies for `createMcpServices`; `mcp/` never imports module internals directly. */
export interface McpServiceDeps {
  newId: () => string;
  workspaces: { get(ctx: ServiceCtx, input: undefined): Promise<WorkspaceDetail> };
  directory: { names(ctx: ServiceCtx, input: undefined): Promise<{ userId: UserId; name: string }[]> };
  userIdByEmail?(email: string): Promise<UserId | null>;
  search: { search(ctx: ServiceCtx, input: SearchQuery): Promise<SearchResponse> };
  pages: {
    get(ctx: ServiceCtx, input: { pageId: PageId }): Promise<PageDetail>;
    getTree?(ctx: ServiceCtx, input: undefined): Promise<PageTree>;
    listChildren?(
      ctx: ServiceCtx,
      input: ({ teamId: TeamId } | { parentPageId: PageId }) & { limit: number; cursor?: string },
    ): Promise<{ pages: { id: PageId; title: string; isDatabase: boolean }[]; nextCursor: string | null }>;
    create(ctx: ServiceCtx, input: CreatePageServiceInput): Promise<PageResponse>;
    patch(ctx: ServiceCtx, input: PatchPageInput & { pageId: PageId; ifMatch?: number }): Promise<PageResponse>;
    move(ctx: ServiceCtx, input: MovePageInput & { pageId: PageId }): Promise<MovePageResponse>;
    trash(ctx: ServiceCtx, input: { pageId: PageId }): Promise<unknown>;
    restore(ctx: ServiceCtx, input: { pageId: PageId }): Promise<RestorePageResponse>;
  };
  teams?: { list(ctx: ServiceCtx, input: undefined): Promise<ListTeamsResponse> };
  teamMembership?: {
    listMemberNames(ctx: ServiceCtx, input: { teamId: TeamId }): Promise<{ members: { userId: UserId; name: string; role: TeamRole }[] }>;
  };
  pageMarkdown: (ctx: ServiceCtx, pageId: PageId) => Promise<string>;
  collections: {
    create(ctx: ServiceCtx, input: CreateCollectionBody): Promise<CollectionBundle>;
    get(ctx: ServiceCtx, input: { collectionId: CollectionId; viewId?: ViewId }): Promise<CollectionBundle>;
    /** Sets the description; optional so stubs that never write one can leave it out. */
    patch?(ctx: ServiceCtx, input: { collectionId: CollectionId; description?: string }): Promise<unknown>;
  };
  rows: { list(ctx: ServiceCtx, input: RowsQuery & { collectionId: CollectionId }): Promise<RowsPage>; create(ctx: ServiceCtx, input: CreateRowBody & { collectionId: CollectionId }): Promise<CreateRowResponse>; patch(ctx: ServiceCtx, input: PatchRowBody & { rowId: RowId; ifMatch?: number; keepHidden?: boolean }): Promise<PatchRowResponse> };
  properties: { create(ctx: ServiceCtx, input: CreatePropertyBody & { collectionId: CollectionId }): Promise<PropertyResponse>; update(ctx: ServiceCtx, input: PutPropertyBody & { propertyId: PropertyId; ifMatch?: number }): Promise<PutPropertyResponse>; remove(ctx: ServiceCtx, input: { propertyId: PropertyId }): Promise<PropertyResponse> };
  views: { create(ctx: ServiceCtx, input: CreateViewBody & { collectionId: CollectionId }): Promise<ViewResponse>; update(ctx: ServiceCtx, input: PutViewBody & { id: ViewId; ifMatch?: number }): Promise<ViewResponse> };
  /** A new property's column could not be added to a table view. */
  onShowError?: (err: unknown) => void;
  docWriter: {
    applyMarkdown(ctx: ServiceCtx, input: { pageId: PageId; markdown: string; mode: "replace" | "append" }): Promise<void>;
    /** Shows an inline database in its page, at the end; without a block it counts as removed and goes to Trash. */
    placeDatabaseBlock(ctx: ServiceCtx, input: { pageId: PageId; databaseId: CollectionId; viewId: ViewId }): Promise<void>;
  };
  /** Downloads an agent's https image into the files module (SSRF-guarded); absent: agent images stay links. */
  remoteImages?: { store(ctx: ServiceCtx, input: { originPageId: PageId; url: string; cover?: boolean }): Promise<{ url: string; fileId: FileId }> };
  /** Downloads an agent's https attachment into the files module (SSRF-guarded); absent: attachments stay links. */
  remoteFiles?: { store(ctx: ServiceCtx, input: { originPageId: PageId; url: string; name?: string }): Promise<{ url: string; fileId: FileId }> };
  /** The live page body, for comment quotes. No permission check of its own. */
  docs?: Pick<FlushedDocReader, "readYDocFlushed">;
  comments?: {
    listThreads(ctx: ServiceCtx, input: ListThreadsQuery): Promise<ThreadsResponse>;
    assertCanComment(ctx: ServiceCtx, input: { pageId: PageId }): Promise<void>;
    createThread(ctx: ServiceCtx, input: CreateThreadRequest): Promise<ThreadResponse>;
    reply(ctx: ServiceCtx, input: CreateReplyRequest & { threadId: ThreadId; expectedPageId?: PageId }): Promise<CommentResponse>;
  };
}
