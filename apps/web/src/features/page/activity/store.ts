import type { PageId } from "@tn/core/contracts";
import { ApiError } from "../../../common/api/index.ts";
import {
  activityApi,
  type ActivityApi,
  type ActivityContext,
  type PageActivityActor,
  type PageActivityItem,
} from "./api.ts";

export interface ActivityState {
  pageId: PageId | null;
  items: readonly PageActivityItem[];
  nextBefore: number | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

export interface ActivityStoreOptions {
  api?: ActivityApi;
}

export interface ActivityStore {
  getState(): ActivityState;
  subscribe(listener: () => void): () => void;
  actions: {
    load(pageId: PageId, ctx: ActivityContext): Promise<void>;
    loadMore(): Promise<void>;
    reset(): void;
  };
}

interface StoreInternals {
  api: ActivityApi;
  listeners: Set<() => void>;
  state: ActivityState;
  ctx: ActivityContext | null;
  requestSeq: number;
}

function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${String(value)}`);
}

/** Housekeeping rows nobody did by hand; an older server may still send them. */
const HIDDEN_VERBS: ReadonlySet<string> = new Set(["thread.anchors_healed"]);

function visibleItems(items: readonly PageActivityItem[]): PageActivityItem[] {
  return items.filter((item) => !HIDDEN_VERBS.has(item.verb));
}

/** Formats an activity actor as plain text, falling back to "Unknown" for unrecognized kinds. */
export function formatActor(actor: PageActivityActor): string {
  switch (actor.kind) {
    case "user":
      return actor.name !== null && actor.name !== "" ? actor.name : "Unknown";
    case "agent": {
      const name = actor.name !== null && actor.name !== "" ? actor.name : "Unknown";
      return actor.clientName !== null && actor.clientName !== "" ? `${name} via ${actor.clientName}` : name;
    }
    case "system":
      return "System";
    case "unknown":
      return "Unknown";
    default:
      return assertNever(actor.kind);
  }
}

const VERB_LABELS: Record<string, string> = {
  "page.created": "created this page",
  "page.update": "updated this page",
  "page.updated": "updated this page",
  "page.trashed": "moved to trash",
  "page.restored": "restored from trash",
  "page.moved": "moved this page",
  "page.locked": "locked this page with a password",
  "page.unlocked": "removed the password of this page",
  "row.create": "created this row",
  "row.created": "created this row",
  "row.update": "updated this row",
  "row.updated": "updated this row",
  "comment.created": "commented",
  "comment.edited": "edited a comment",
  "comment.deleted": "deleted a comment",
  "thread.resolved": "resolved a thread",
  "thread.reopened": "reopened a thread",
};

/** Formats an activity verb + optional changed property/field names as readable text. */
export function formatActivityAction(item: Pick<PageActivityItem, "verb" | "changed">): string {
  const fields = item.changed;
  if (fields !== undefined && fields.length > 0) {
    if (item.verb === "row.update" || item.verb === "row.updated") return `changed ${fields.join(", ")}`;
    if (item.verb === "page.update" || item.verb === "page.updated") return `updated ${fields.join(", ")}`;
  }
  return VERB_LABELS[item.verb] ?? item.verb;
}

function initialState(): ActivityState {
  return {
    pageId: null,
    items: [],
    nextBefore: null,
    loading: false,
    loadingMore: false,
    error: null,
  };
}

function setState(internals: StoreInternals, patch: Partial<ActivityState>): void {
  internals.state = { ...internals.state, ...patch };
  for (const listener of internals.listeners) listener();
}

function toErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || "Request failed";
  if (err instanceof Error) return err.message;
  return "Request failed";
}

async function runLoad(internals: StoreInternals, pageId: PageId, ctx: ActivityContext): Promise<void> {
  const seq = ++internals.requestSeq;
  internals.ctx = ctx;
  setState(internals, {
    pageId,
    items: [],
    nextBefore: null,
    loading: true,
    loadingMore: false,
    error: null,
  });
  try {
    const res = await internals.api.list(ctx, pageId);
    if (seq !== internals.requestSeq) return;
    setState(internals, { items: visibleItems(res.items), nextBefore: res.nextBefore, loading: false });
  } catch (err) {
    if (seq !== internals.requestSeq) return;
    setState(internals, { loading: false, error: toErrorMessage(err) });
  }
}

async function runLoadMore(internals: StoreInternals): Promise<void> {
  const { ctx, state } = internals;
  if (ctx === null || state.pageId === null || state.nextBefore === null) return;
  if (state.loading || state.loadingMore) return;

  const seq = internals.requestSeq;
  const pageId = state.pageId;
  const before = state.nextBefore;
  setState(internals, { loadingMore: true, error: null });
  try {
    const res = await internals.api.list(ctx, pageId, { before });
    if (seq !== internals.requestSeq) return;
    setState(internals, {
      items: [...internals.state.items, ...visibleItems(res.items)],
      nextBefore: res.nextBefore,
      loadingMore: false,
    });
  } catch (err) {
    if (seq !== internals.requestSeq) return;
    setState(internals, { loadingMore: false, error: toErrorMessage(err) });
  }
}

export function createActivityStore(options: ActivityStoreOptions = {}): ActivityStore {
  const internals: StoreInternals = {
    api: options.api ?? activityApi,
    listeners: new Set(),
    state: initialState(),
    ctx: null,
    requestSeq: 0,
  };

  return {
    getState: () => internals.state,
    subscribe: (listener) => {
      internals.listeners.add(listener);
      return () => {
        internals.listeners.delete(listener);
      };
    },
    actions: {
      load: (pageId, ctx) => runLoad(internals, pageId, ctx),
      loadMore: () => runLoadMore(internals),
      reset: () => {
        internals.requestSeq++;
        internals.ctx = null;
        setState(internals, initialState());
      },
    },
  };
}

export const activityStore = createActivityStore();
export const activityActions = activityStore.actions;
