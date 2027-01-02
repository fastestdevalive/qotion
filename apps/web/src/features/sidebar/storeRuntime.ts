// Sidebar store runtime: internals, load/reload, /ws event handling and env builders.
import {
  PageId,
  type CreateTeamRequest,
  type ListCollectionsResponse,
  type TeamRef,
} from "@tn/core/contracts";
import { ApiError } from "../../common/api/index.ts";
import { type Socket, type SocketEvent } from "../../common/realtime/index.ts";
import { type SidebarApi } from "./api.ts";
import { readCollections, readExpanded, writeCollections } from "./cache.ts";
import { errorMessage, reportError } from "./errors.ts";
import { createSidebarTeam, fetchCollectionViews, fetchDatabaseIds, mayBeNewDatabase, toDatabaseIds, toInlineDatabaseIds, withLoadedViews } from "./collections.ts";
import { applyEventToPages } from "./events.ts";
import { fetchFavorites, syncFavoritesWithEvent, type FavoriteEnv } from "./favorites.ts";
import { type SidebarMutationEnv } from "./mutations.ts";
import { buildChildren, indexTree, fromSummary, type TreePages } from "./tree.ts";
import type { PendingMap, SidebarContext, SidebarState } from "./types.ts";
import { dropCopyLater, dropLockedCopies } from "../../common/offline/lockedDocs.ts";

export function initialState(): SidebarState {
  return {
    teams: [],
    pages: {},
    children: {},
    databaseIds: {},
    inlineDatabaseIds: {},
    scope: null,
    viewsByPage: {},
    favorites: [],
    lastTrashed: null,
    lastMove: null,
    expanded: {},
    loading: false,
    loaded: false,
    error: null,
  };
}

export interface Internals {
  api: SidebarApi;
  socketFactory: (ctx: SidebarContext) => Socket | null;
  newId: () => string;
  debounceMs: number;
  listeners: Set<() => void>;
  state: SidebarState;
  ctx: SidebarContext | null;
  socket: Socket | null;
  unsubscribes: Array<() => void>;
  pending: PendingMap;
  reloadTimer: ReturnType<typeof setTimeout> | undefined;
  collectionsTimer?: ReturnType<typeof setTimeout> | undefined;
  requestSeq: number;
  /** `userId:workspaceId` whose opened rows are in `state.expanded`. */
  memoryOwner: string | null;
}

export function setState(internals: Internals, patch: Partial<SidebarState>): void {
  internals.state = { ...internals.state, ...patch };
  for (const listener of internals.listeners) listener();
}

export function applyPages(internals: Internals, pages: TreePages, error?: string | null): void {
  setState(internals, {
    pages,
    children: buildChildren(pages),
    ...(error === undefined ? {} : { error }),
  });
}

export function sameContext(a: SidebarContext | null, b: SidebarContext | null): boolean {
  if (a === null || b === null) return a === b;
  return a.account === b.account && a.userId === b.userId && a.workspaceId === b.workspaceId;
}

export function setContext(internals: Internals, ctx: SidebarContext | null): Promise<void> {
  if (sameContext(internals.ctx, ctx)) return Promise.resolve();
  detach(internals);
  internals.pending.clear();
  internals.requestSeq += 1;
  internals.ctx = ctx;
  // The shell may re-mount the sidebar (ctx goes null, then back); keep which rows are open.
  let expanded = internals.state.expanded;
  if (ctx !== null) {
    const owner = `${ctx.userId}:${ctx.workspaceId}`;
    expanded = { ...(internals.memoryOwner === owner ? expanded : {}), ...readExpanded(ctx) };
    internals.memoryOwner = owner;
  }
  setState(internals, { ...initialState(), expanded, scope: ctx });
  if (ctx === null) return Promise.resolve();
  attach(internals, ctx);
  return runLoad(internals);
}

export function detach(internals: Internals): void {
  for (const unsubscribe of internals.unsubscribes) unsubscribe();
  internals.unsubscribes = [];
  internals.socket = null;
}

export function clearReloadTimer(internals: Internals): void {
  if (internals.reloadTimer !== undefined) {
    clearTimeout(internals.reloadTimer);
    internals.reloadTimer = undefined;
  }
  clearTimeout(internals.collectionsTimer);
  internals.collectionsTimer = undefined;
}

/** The workspace is no longer ours (404): nothing already listed may stay on screen. */
function clearedIfGone(err: unknown): Partial<SidebarState> {
  const gone = err instanceof ApiError && err.status === 404 && err.code === "NOT_FOUND";
  return gone ? { teams: [], pages: {}, children: {}, favorites: [] } : {};
}

export async function runLoad(internals: Internals): Promise<void> {
  const ctx = internals.ctx;
  if (ctx === null) return;
  clearReloadTimer(internals);
  const seq = ++internals.requestSeq;
  setState(internals, { loading: true, error: null });
  try {
    const collectionsPromise =
      internals.api.collections !== undefined
        ? internals.api.collections(ctx).catch(() => null)
        : Promise.resolve<ListCollectionsResponse>({ items: [] });
    const [tree, collections, favorites] = await Promise.all([
      internals.api.tree(ctx),
      collectionsPromise,
      fetchFavorites(internals.api, ctx),
    ]);
    if (seq !== internals.requestSeq) return;
    const index = indexTree(tree.pages.map(fromSummary));
    internals.pending.clear();
    // The collection list is not in the offline read cache; fall back to what we last saw.
    const cached = readCollections(ctx);
    const databaseIds = collections === null ? cached.databaseIds : toDatabaseIds(collections);
    const viewsByPage = collections === null ? cached.viewsByPage : internals.state.viewsByPage;
    if (collections !== null) writeCollections(ctx, { databaseIds, viewsByPage: { ...cached.viewsByPage, ...viewsByPage } });
    // Fire and forget: a copy that could not go now goes with the next tree
    void dropLockedCopies(ctx.userId, tree.pages.flatMap((page) => (page.locked === true ? [page.id] : []))).catch(() => undefined);
    setState(internals, {
      teams: tree.teams,
      pages: index.pages,
      children: index.children,
      databaseIds,
      inlineDatabaseIds: collections === null ? {} : toInlineDatabaseIds(collections),
      viewsByPage,
      favorites,
      loading: false,
      loaded: true,
      error: null,
    });
  } catch (err) {
    if (seq !== internals.requestSeq) return;
    setState(internals, {
      ...clearedIfGone(err),
      loading: false,
      error: errorMessage(err),
    });
  }
}

export function scheduleReload(internals: Internals): void {
  if (internals.reloadTimer !== undefined) return;
  internals.reloadTimer = setTimeout(() => {
    internals.reloadTimer = undefined;
    void runLoad(internals);
  }, internals.debounceMs);
}

/** A new page may be a database; only the collections list says so. */
export function scheduleCollectionsReload(internals: Internals): void {
  if (internals.collectionsTimer !== undefined) return;
  internals.collectionsTimer = setTimeout(() => {
    internals.collectionsTimer = undefined;
    void runLoadCollections(internals);
  }, internals.debounceMs);
}

async function runLoadCollections(internals: Internals): Promise<void> {
  const ctx = internals.ctx;
  if (ctx === null) return;
  const ids = await fetchDatabaseIds(internals.api, ctx);
  if (ids === null || internals.ctx?.workspaceId !== ctx.workspaceId) return;
  setState(internals, ids);
  const viewsByPage = { ...readCollections(ctx).viewsByPage, ...internals.state.viewsByPage };
  writeCollections(ctx, { databaseIds: ids.databaseIds, viewsByPage });
}

export async function runLoadCollectionViews(internals: Internals, pageId: PageId): Promise<void> {
  const ctx = internals.ctx;
  try {
    const views = await fetchCollectionViews({ api: internals.api, ctx, pageId });
    if (views === null || internals.ctx === null || internals.ctx.workspaceId !== ctx?.workspaceId) return;
    const viewsByPage = withLoadedViews(internals.state, pageId, views);
    setState(internals, { viewsByPage });
    writeCollections(ctx, { databaseIds: internals.state.databaseIds, viewsByPage });
  } catch {
    // Keep existing view list if a transient fetch fails; offline, use the cached one.
    const cached = ctx === null ? undefined : readCollections(ctx).viewsByPage[pageId];
    if (cached !== undefined && internals.state.viewsByPage[pageId] === undefined) {
      setState(internals, { viewsByPage: withLoadedViews(internals.state, pageId, cached) });
    }
  }
}

export async function runLoadFavorites(internals: Internals): Promise<void> {
  const ctx = internals.ctx;
  if (ctx === null) return;
  const favorites = await fetchFavorites(internals.api, ctx);
  if (internals.ctx?.workspaceId !== ctx.workspaceId) return;
  setState(internals, { favorites });
}

export function handleDbEvent(internals: Internals, event: SocketEvent): boolean {
  if (!("collectionId" in event) || typeof event.collectionId !== "string") return false;
  const parsed = PageId.safeParse(event.collectionId);
  if (!parsed.success) return false;
  if (event.event === "collection.updated") {
    if (internals.state.databaseIds[parsed.data] !== true) scheduleReload(internals);
    return true;
  }
  if (event.event.startsWith("view.")) {
    if (internals.state.viewsByPage[parsed.data] !== undefined) void runLoadCollectionViews(internals, parsed.data);
    return true;
  }
  return false;
}

export function handleEvent(internals: Internals, event: SocketEvent): void {
  if (handleDbEvent(internals, event)) return;
  if (event.event === "page.updated" && event.changed.locked === true && internals.ctx !== null) dropCopyLater(internals.ctx.userId, event.pageId);
  // Checked before the event settles the pending entry.
  if (mayBeNewDatabase(internals.state, internals.pending, event)) scheduleCollectionsReload(internals);
  const result = applyEventToPages({
    pages: internals.state.pages,
    teams: internals.state.teams,
    event,
    pending: internals.pending,
  });
  if (result === null) return;
  const nextFavs = syncFavoritesWithEvent(internals.state.favorites, event);
  if (nextFavs !== internals.state.favorites) setState(internals, { favorites: nextFavs });
  if (result.reload) {
    scheduleReload(internals);
    return;
  }
  if (result.pages !== internals.state.pages) applyPages(internals, result.pages);
}

export function attach(internals: Internals, ctx: SidebarContext): void {
  const socket = internals.socketFactory(ctx);
  if (socket === null) return;
  internals.socket = socket;
  internals.unsubscribes.push(socket.subscribe((event) => handleEvent(internals, event)));
  if (typeof socket.onNotice === "function") {
    internals.unsubscribes.push(
      socket.onNotice((notice) => {
        if (notice.notice === "favorites.changed" && notice.workspaceId === ctx.workspaceId) {
          void runLoadFavorites(internals);
        }
      }),
    );
  }
  // A socket back from a drop (a server restart) may have had no cursor to replay from: read the tree again.
  let opened = false;
  internals.unsubscribes.push(
    socket.onStatus((status) => {
      if (status !== "open") return;
      if (opened || internals.state.error !== null) scheduleReload(internals);
      opened = true;
    }),
  );
  internals.unsubscribes.push(
    socket.onReset(() => {
      internals.pending.clear();
      void runLoad(internals);
    }),
  );
}

export function mutationEnv(internals: Internals): SidebarMutationEnv {
  return {
    api: internals.api,
    ctx: () => internals.ctx,
    state: () => internals.state,
    apply: (pages, error) => applyPages(internals, pages, error),
    pending: () => internals.pending,
    newId: internals.newId,
    onError: reportError,
  };
}

export async function runCreateTeam(internals: Internals, input: CreateTeamRequest): Promise<TeamRef | null> {
  setState(internals, { error: null });
  const outcome = await createSidebarTeam({
    api: internals.api,
    ctx: internals.ctx,
    teams: internals.state.teams,
    input,
    clientMutationId: internals.newId(),
  });
  if (outcome === null) return null;
  if ("error" in outcome) {
    setState(internals, { error: outcome.error });
    return null;
  }
  setState(internals, { teams: outcome.teams, error: null });
  return outcome.team;
}

export function favoriteEnv(internals: Internals): FavoriteEnv {
  return {
    api: internals.api,
    ctx: () => internals.ctx,
    state: () => internals.state,
    newId: internals.newId,
    patch: (patch) => setState(internals, patch),
  };
}
