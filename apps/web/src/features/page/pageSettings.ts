// Optimistic page settings (full width, small text, cover) and the queue that icon and settings writes share.
import type { PageCover, PageId, PageSummary, PatchPageInput } from "@tn/core/contracts";
import { toastStore } from "../../common/ui/index.ts";
import { UploadReportedError } from "../editor/index.ts";
import { actionFailureText } from "./actions.ts";
import type { PageCoverUploadRequest } from "./api.ts";
import { setState, type Internals } from "./titleState.ts";

/** `locked` only ever comes from the server: it is not a setting to write */
export type PageSettings = Pick<PatchPageInput, "fullWidth" | "smallText" | "cover"> & { locked?: boolean };
type Field = Exclude<keyof PageSettings, "locked">;

interface Pending {
  seq: number;
  value: PageSettings;
  /** What the server last confirmed: where a refused write rolls back to. */
  confirmed: PageSettings;
}

interface Writes {
  tail: Promise<void>;
  seq: number;
  pending: Map<string, Pending>;
}

const writes = new WeakMap<Internals, Writes>();

function writesOf(internals: Internals): Writes {
  const found = writes.get(internals) ?? { tail: Promise.resolve(), seq: 0, pending: new Map<string, Pending>() };
  writes.set(internals, found);
  return found;
}

/** Page writes that carry or bump the version run one after another, so none is sent with a stale one. */
export function enqueuePageWrite(internals: Internals, write: () => Promise<void>): Promise<void> {
  const queue = writesOf(internals);
  queue.tail = queue.tail.then(write);
  return queue.tail;
}

/** The settings `source` names; absent members stay absent. */
export function definedSettings(source: PageSettings): PageSettings {
  return {
    ...(source.fullWidth === undefined ? {} : { fullWidth: source.fullWidth }),
    ...(source.smallText === undefined ? {} : { smallText: source.smallText }),
    ...(source.cover === undefined ? {} : { cover: source.cover }),
    ...(source.locked === undefined ? {} : { locked: source.locked }),
  };
}

const FIELDS: readonly Field[] = ["fullWidth", "smallText", "cover"];

function only(source: PageSettings, field: Field): PageSettings {
  switch (field) {
    case "fullWidth":
      return { fullWidth: source.fullWidth ?? false };
    case "smallText":
      return { smallText: source.smallText ?? false };
    case "cover":
      return { cover: source.cover ?? null };
    default:
      return assertNever(field);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unknown page setting: ${String(value)}`);
}

const keyOf = (pageId: PageId, field: Field): string => `${pageId}:${field}`;

/** `page` with the values still on the wire on top, so a response or event cannot flip them back. */
export function overlayPending(internals: Internals, page: PageSummary): PageSummary {
  const pending = writes.get(internals)?.pending;
  if (pending === undefined || pending.size === 0) return page;
  return FIELDS.reduce((next, field) => ({ ...next, ...pending.get(keyOf(page.id, field))?.value }), page);
}

function applyToOpen(internals: Internals, pageId: PageId, patch: Partial<PageSummary>): void {
  const { detail } = internals.state;
  if (detail === null || detail.page.id !== pageId) return;
  setState(internals, { detail: { ...detail, page: overlayPending(internals, { ...detail.page, ...patch }) } });
}

interface SettingsWrite {
  pageId: PageId;
  patch: PageSettings;
  seq: number;
}

/** The values a refused write had put on screen and no later write has replaced since. */
function settle(internals: Internals, { pageId, patch, seq }: SettingsWrite, ok: boolean): PageSettings {
  const { pending } = writesOf(internals);
  let reverted: PageSettings = {};
  for (const field of FIELDS.filter((f) => patch[f] !== undefined)) {
    const entry = pending.get(keyOf(pageId, field));
    if (entry === undefined) continue;
    if (entry.seq !== seq) {
      if (ok) entry.confirmed = only(patch, field);
      continue;
    }
    pending.delete(keyOf(pageId, field));
    if (!ok) reverted = { ...reverted, ...entry.confirmed };
  }
  return reverted;
}

/** `quiet`: a write the user did not ask for rolls back without a toast. */
export function runSetSettings(
  internals: Internals,
  { pageId, patch, quiet = false }: { pageId: PageId; patch: PageSettings; quiet?: boolean | undefined },
): Promise<void> {
  const { detail } = internals.state;
  const { ctx, api } = internals;
  const send = api.patchSettings;
  if (detail === null || detail.page.id !== pageId || !detail.canEdit || ctx === null || send === undefined) return Promise.resolve();
  const queue = writesOf(internals);
  const seq = ++queue.seq;
  for (const field of FIELDS.filter((f) => patch[f] !== undefined)) {
    const key = keyOf(pageId, field);
    const confirmed = queue.pending.get(key)?.confirmed ?? only(detail.page, field);
    queue.pending.set(key, { seq, value: only(patch, field), confirmed });
  }
  applyToOpen(internals, pageId, {});
  const write = { pageId, patch, seq };
  const clientMutationId = internals.newId();
  return enqueuePageWrite(internals, async () => {
    try {
      const result = await send({ ctx, pageId, patch, clientMutationId });
      settle(internals, write, true);
      // Queued offline: what is on screen stands until the outbox sends it.
      if (!("page" in result)) return;
      const { page } = result;
      const shown = internals.state.detail?.page.version ?? page.version;
      applyToOpen(internals, pageId, { ...definedSettings(page), version: Math.max(shown, page.version), updatedAt: page.updatedAt });
    } catch (err) {
      applyToOpen(internals, pageId, settle(internals, write, false));
      if (!quiet) toastStore.show({ message: actionFailureText("Couldn't update the page", err) });
    }
  });
}

/** Null when the upload failed; the reason has been said. */
export async function runUploadCover(internals: Internals, req: PageCoverUploadRequest): Promise<PageCover | null> {
  try {
    return (await internals.api.uploadCover?.(req)) ?? null;
  } catch (err) {
    // The offline failure has already said why.
    if (!(err instanceof UploadReportedError)) toastStore.show({ message: actionFailureText("Couldn't upload the image", err) });
    return null;
  }
}
