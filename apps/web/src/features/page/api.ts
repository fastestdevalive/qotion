import {
  ACCOUNT_HEADER,
  IF_MATCH_HEADER,
  MUTATION_HEADER,
  USER_HEADER,
  DeletePageResponse,
  DuplicatePageResponse,
  MovePageResponse,
  MoveBlocksResponse,
  type MoveBlocksBody,
  PageDetail,
  PageResponse,
  PageTree,
  PageCover,
  RestorePageResponse,
  TrashPageResponse,
  type PageId,
  type PatchPageInput,
  type TeamId,
  type UserId,
  type WorkspaceId,
} from "@tn/core/contracts";
import { ApiError, api, requireOnline, type QueuedOffline } from "../../common/api/index.ts";
import { uploadFile } from "../editor/index.ts";

/** The active account and workspace a page reads and writes in. */
export interface PageContext {
  account: number;
  userId: UserId;
  workspaceId: WorkspaceId;
}

export interface PageTitleRequest {
  ctx: PageContext;
  pageId: PageId;
  title: string;
  ifMatch?: number;
  clientMutationId: string;
}

export interface PageIconRequest {
  ctx: PageContext;
  pageId: PageId;
  icon: string | null;
  ifMatch?: number;
  clientMutationId: string;
}

export interface PageSettingsRequest {
  ctx: PageContext;
  pageId: PageId;
  patch: Pick<PatchPageInput, "fullWidth" | "smallText" | "cover">;
  clientMutationId: string;
}

export interface PageCoverUploadRequest {
  ctx: PageContext;
  pageId: PageId;
  file: File;
}

export interface PageMutationRequest {
  ctx: PageContext;
  pageId: PageId;
  clientMutationId: string;
}

export interface PageDuplicateRequest extends PageMutationRequest {
  includeChildren?: boolean;
}

export interface PageMoveRequest extends PageMutationRequest {
  teamId: TeamId;
  parentPageId: PageId | null;
  afterId: PageId | null;
}

export interface PageApi {
  get(ctx: PageContext, pageId: PageId): Promise<PageDetail>;
  listTree(ctx: PageContext): Promise<PageTree>;
  patchTitle(req: PageTitleRequest): Promise<PageResponse | QueuedOffline>;
  /** Like `patchTitle`, but the request survives a reload or tab close. */
  patchTitleKeepalive?(req: PageTitleRequest): Promise<PageResponse>;
  patchIcon?(req: PageIconRequest): Promise<PageResponse>;
  /** No If-Match: these are field-level settings, the last write wins. Only a cover change may wait offline. */
  patchSettings?(req: PageSettingsRequest): Promise<PageResponse | QueuedOffline>;
  /** Stores an image for the page and returns it as a cover; the page is not changed. */
  uploadCover?(req: PageCoverUploadRequest): Promise<PageCover>;
  trash(req: PageMutationRequest): Promise<TrashPageResponse>;
  restore(req: PageMutationRequest): Promise<RestorePageResponse>;
  deleteForever(req: PageMutationRequest): Promise<DeletePageResponse>;
  duplicate(req: PageDuplicateRequest): Promise<DuplicatePageResponse>;
  move(req: PageMoveRequest): Promise<MovePageResponse>;
}

function pagePath(workspaceId: WorkspaceId, pageId: PageId): string {
  return `/api/v1/workspaces/${workspaceId}/pages/${pageId}`;
}

export const pageApi: PageApi = {
  get: ({ workspaceId, account }, pageId) =>
    api().client.get(pagePath(workspaceId, pageId), PageDetail, { account }),

  listTree: ({ workspaceId, account }) =>
    api().client.get(`/api/v1/workspaces/${workspaceId}/pages/tree`, PageTree, { account }),

  patchTitle: ({ ctx, pageId, title, ifMatch, clientMutationId }) =>
    api().gateway.mutate(
      {
        kind: "page.title",
        method: "PATCH",
        path: pagePath(ctx.workspaceId, pageId),
        body: { title },
        account: ctx.account,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        clientMutationId,
        ...(ifMatch === undefined ? {} : { ifMatch }),
      },
      PageResponse,
    ),

  patchTitleKeepalive: async ({ ctx, pageId, title, ifMatch, clientMutationId }) => {
    const res = await globalThis.fetch(pagePath(ctx.workspaceId, pageId), {
      method: "PATCH",
      keepalive: true,
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        [ACCOUNT_HEADER]: String(ctx.account),
        [USER_HEADER]: ctx.userId,
        [MUTATION_HEADER]: clientMutationId,
        ...(ifMatch === undefined ? {} : { [IF_MATCH_HEADER]: String(ifMatch) }),
      },
      body: JSON.stringify({ title }),
    });
    if (!res.ok) throw new ApiError("HTTP_ERROR", `HTTP ${res.status}`, { status: res.status });
    return PageResponse.parse(await res.json());
  },

  patchIcon: ({ ctx, pageId, icon, ifMatch, clientMutationId }) =>
    requireOnline(
      api().gateway.mutate(
        {
          kind: "page.patch",
          method: "PATCH",
          path: pagePath(ctx.workspaceId, pageId),
          body: { icon },
          account: ctx.account,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          clientMutationId,
          ...(ifMatch === undefined ? {} : { ifMatch }),
        },
        PageResponse,
      ),
    ),

  patchSettings: ({ ctx, pageId, patch, clientMutationId }) => {
    const result = api().gateway.mutate(
      {
        kind: "page.patch",
        method: "PATCH",
        path: pagePath(ctx.workspaceId, pageId),
        body: patch,
        account: ctx.account,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        clientMutationId,
      },
      PageResponse,
    );
    return patch.cover === undefined ? requireOnline(result) : result;
  },

  uploadCover: async ({ ctx, pageId, file }) => {
    const path = await uploadFile({ workspaceId: ctx.workspaceId, pageId, file, cover: true, account: ctx.account, userId: ctx.userId });
    return PageCover.parse({ v: 1, kind: "file", fileId: path.split("/").at(-1) });
  },

  trash: ({ ctx, pageId, clientMutationId }) =>
    requireOnline(
      api().gateway.mutate(
        {
          kind: "page.trash",
          method: "POST",
          path: `${pagePath(ctx.workspaceId, pageId)}/trash`,
          body: {},
          account: ctx.account,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          clientMutationId,
        },
        TrashPageResponse,
      ),
    ),

  restore: ({ ctx, pageId, clientMutationId }) =>
    requireOnline(
      api().gateway.mutate(
        {
          kind: "page.restore",
          method: "POST",
          path: `${pagePath(ctx.workspaceId, pageId)}/restore`,
          body: {},
          account: ctx.account,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          clientMutationId,
        },
        RestorePageResponse,
      ),
    ),

  deleteForever: ({ ctx, pageId, clientMutationId }) =>
    requireOnline(
      api().gateway.mutate(
        {
          kind: "page.delete_forever",
          method: "DELETE",
          path: pagePath(ctx.workspaceId, pageId),
          body: {},
          account: ctx.account,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          clientMutationId,
        },
        DeletePageResponse,
      ),
    ),

  duplicate: ({ ctx, pageId, includeChildren = true, clientMutationId }) =>
    requireOnline(
      api().gateway.mutate(
        {
          kind: "page.duplicate",
          method: "POST",
          path: `${pagePath(ctx.workspaceId, pageId)}/duplicate`,
          body: { includeChildren },
          account: ctx.account,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          clientMutationId,
        },
        DuplicatePageResponse,
      ),
    ),

  move: ({ ctx, pageId, teamId, parentPageId, afterId, clientMutationId }) =>
    requireOnline(
      api().gateway.mutate(
        {
          kind: "page.move",
          method: "POST",
          path: `${pagePath(ctx.workspaceId, pageId)}/move`,
          body: { teamId, parentPageId, afterId },
          account: ctx.account,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          clientMutationId,
        },
        MovePageResponse,
      ),
    ),
};

export type MoveBlocksRequest = PageMutationRequest & MoveBlocksBody;

/** Moves blocks of `pageId` into another page; the editors follow through sync. Online only. */
export function moveBlocks({ ctx, pageId, clientMutationId, ...body }: MoveBlocksRequest): Promise<MoveBlocksResponse> {
  return requireOnline(
    api().gateway.mutate(
      {
        kind: "page.blocks_move",
        method: "POST",
        path: `${pagePath(ctx.workspaceId, pageId)}/blocks/move`,
        body,
        account: ctx.account,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        clientMutationId,
      },
      MoveBlocksResponse,
    ),
  );
}
