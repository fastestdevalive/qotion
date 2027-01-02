// Page store (SKILL §9): the PageDetail of the open page, an optimistic title with a debounced PATCH,
// and the session's recent pages for Home. Plain TS; React only in useStore.ts.
import type { PageCover, PageId, PageSummary } from "@tn/core/contracts";
import { pageApi, type PageApi, type PageContext, type PageCoverUploadRequest } from "./api.ts";
import {
  type MoveTarget,
  type PageActionEnv,
  runDeleteForever,
  runDuplicate,
  runListTree,
  runMove,
  runRestore,
  waitForDocsFlush,
} from "./actions.ts";
import { createDetailCache } from "./detailCache.ts";
import { runLoad } from "./pageLoad.ts";
import { runSetSettings, runUploadCover } from "./pageSettings.ts";
import { randomUuid } from "../../common/id/randomUuid.ts";
import type { PageTree, RestorePageResponse } from "@tn/core/contracts";
import { createPageSync, defaultSources, type PageSync, type SyncSources } from "./sync.ts";
import type { PageState, RecentPage } from "./storeTypes.ts";
import {
  RECENT_CAP,
  applyDraft,
  errorMessage,
  flushSave,
  runSetIcon,
  scheduleSave,
  setState,
  type Internals,
} from "./titleSave.ts";

export const PAGE_TITLE_DEBOUNCE_MS = 300;
export { RECENT_CAP };

export type { PageState, RecentPage };

export interface PageStoreOptions {
  api?: PageApi;
  debounceMs?: number;
  newId?: () => string;
  sources?: SyncSources;
}

export interface PageStore {
  getState(): PageState;
  subscribe(listener: () => void): () => void;
  actions: {
    load(pageId: PageId, ctx: PageContext): Promise<void>;
    setTitle(title: string): void;
    setIcon(icon: string | null): Promise<void>;
    /** Settings of the open page, shared by everyone; a no-op for another page or without edit rights. */
    setPageFormat(pageId: PageId, format: { fullWidth?: boolean; smallText?: boolean }, options?: { quiet?: boolean }): Promise<void>;
    setPageCover(pageId: PageId, cover: PageCover | null): Promise<void>;
    /** Any page (a peeked row too), so the context is passed in. */
    /** Shows what a write made elsewhere returned (a lock set or removed) without waiting for its event */
    adoptPage(page: PageSummary): void;
    uploadCover(req: PageCoverUploadRequest): Promise<PageCover | null>;
    trash(pageId: PageId, ctx?: PageContext): Promise<boolean>;
    restore(pageId: PageId, ctx?: PageContext, onRestored?: (res: RestorePageResponse) => void): Promise<boolean>;
    deleteForever(pageId: PageId, ctx?: PageContext): Promise<boolean>;
    duplicate(pageId: PageId, ctx?: PageContext): Promise<PageId | null>;
    move(pageId: PageId, target: MoveTarget, ctx?: PageContext): Promise<boolean>;
    listMoveTargets(ctx?: PageContext): Promise<PageTree | null>;
    reset(): void;
  };
  selectors: {
    recent(state: PageState): readonly RecentPage[];
  };
}

function initialState(): PageState {
  return {
    pageId: null,
    detail: null,
    draftTitle: null,
    loading: false,
    saving: false,
    missing: false,
    error: null,
    recent: [],
  };
}

async function runTrash(
  internals: Internals,
  sync: PageSync,
  req: { pageId: PageId; ctx: PageContext | null },
): Promise<boolean> {
  const active = req.ctx ?? internals.ctx;
  if (active === null) return false;
  try {
    // The server refuses writes to a trashed page, so send what is still on this side first.
    if (internals.state.pageId === req.pageId) {
      await flushSave(internals);
      await waitForDocsFlush();
    }
    await internals.api.trash({ ctx: active, pageId: req.pageId, clientMutationId: internals.newId() });
    await sync.refresh(req.pageId);
    return true;
  } catch (err) {
    setState(internals, { error: errorMessage(err) });
    return false;
  }
}

function runAdoptPage(internals: Internals, page: PageSummary): void {
  const { detail } = internals.state;
  if (detail?.page.id !== page.id || page.version < detail.page.version) return;
  const { locked = false, version } = page;
  setState(internals, { detail: { ...detail, page: { ...detail.page, locked, version } } });
}

function createInternals(opts: PageStoreOptions): Internals {
  return {
    api: opts.api ?? pageApi,
    debounceMs: opts.debounceMs ?? PAGE_TITLE_DEBOUNCE_MS,
    newId: opts.newId ?? (() => randomUuid()),
    listeners: new Set(),
    state: initialState(),
    ctx: null,
    savedTitle: "",
    pendingSave: null,
    timer: undefined,
    requestSeq: 0,
    inFlight: null,
  };
}

export function createPageStore(opts: PageStoreOptions = {}): PageStore {
  const internals = createInternals(opts);
  const sync = createPageSync(internals, opts.sources ?? defaultSources);
  const cache = createDetailCache();
  internals.listeners.add(() => cache.record(internals.ctx, internals.state));
  const actionEnv: PageActionEnv = {
    api: internals.api,
    newId: internals.newId,
    getState: () => internals.state,
    getCtx: () => internals.ctx,
    setState: (patch) => setState(internals, patch),
    refreshCurrent: (id) => sync.refresh(id),
  };

  return {
    getState: () => internals.state,
    subscribe(listener) {
      internals.listeners.add(listener);
      return () => internals.listeners.delete(listener);
    },
    actions: {
      load: (pageId, ctx) => {
        const loaded = runLoad(internals, { pageId, ctx, cache });
        sync.attach(ctx);
        return loaded;
      },
      setTitle: (title) => {
        const { pageId, detail } = internals.state;
        if (pageId === null || detail === null || !detail.canEdit) return;
        applyDraft(internals, title);
        scheduleSave(internals);
      },
      setIcon: (icon) => runSetIcon(internals, icon),
      setPageFormat: (pageId, format, options) => runSetSettings(internals, { pageId, patch: format, quiet: options?.quiet }),
      setPageCover: (pageId, cover) => runSetSettings(internals, { pageId, patch: { cover } }),
      adoptPage: (page) => runAdoptPage(internals, page),
      uploadCover: (req) => runUploadCover(internals, req),
      trash: (pageId, ctx) => runTrash(internals, sync, { pageId, ctx: ctx ?? null }),
      restore: (pageId, ctx, onRestored) => runRestore(actionEnv, { pageId, ctx: ctx ?? null, onRestored }),
      deleteForever: (pageId, ctx) => runDeleteForever(actionEnv, pageId, ctx ?? null),
      duplicate: (pageId, ctx) => runDuplicate(actionEnv, pageId, ctx ?? null),
      move: (pageId, target, ctx) => runMove(actionEnv, { pageId, target, ctx: ctx ?? null }),
      listMoveTargets: (ctx) => runListTree(actionEnv, ctx ?? null),
      reset: () => {
        void flushSave(internals);
        sync.detach();
        internals.requestSeq += 1;
        internals.ctx = null;
        internals.savedTitle = "";
        setState(internals, initialState());
      },
    },
    selectors: {
      recent: (state) => state.recent,
    },
  };
}

export const pageStore = createPageStore();
export const pageActions = pageStore.actions;
export const pageSelectors = pageStore.selectors;
