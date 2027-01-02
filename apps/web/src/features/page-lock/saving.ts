import { DOC_SCHEMA_VERSION, PAGE_LOCK_BODY_MAX_BYTES, type PageLockState } from "@tn/core/contracts";
import * as Y from "yjs";
import { ApiError } from "../../common/api/index.ts";
import { setDocPending } from "../../common/offline/pending.ts";
import { assertBodyVersion, NEWER_EDITOR, OLDER_BODY } from "./bodyVersion.ts";
import { openBody, sealBody, writeSecretOf } from "./crypto.ts";
import type { OpenLock, SessionState } from "./sessionTypes.ts";

/** Marks changes that came from the server, which are not edits to save */
export const REMOTE = Symbol("page-lock-remote");

const CONFLICTS_MAX = 8;
const RETRY_MAX_MS = 30_000;

export const TOO_LARGE = "This page is too large to save. Remove some of it to keep editing.";
export const NOT_SAVED = "Your last edits are not saved yet. Trying again…";

export const codeOf = (err: unknown): string | null => (err instanceof ApiError ? err.code : null);

/** The page is not under the lock this tab opened: it was removed, or replaced by a new one */
export class LockChangedError extends Error {}

export function markDirty(s: SessionState): void {
  s.dirty = true;
  setDocPending(s.ref.userId, s.ref.pageId, true);
  schedule(s, s.failures === 0 ? s.deps.saveDelayMs : retryDelay(s));
}

/** One save at a time; resolves whether everything typed before the call is stored */
export function save(s: SessionState): Promise<boolean> {
  if (s.saving !== null) return s.saving;
  clearTimeout(s.timer);
  s.timer = undefined;
  const run = saveOnce(s).finally(() => {
    s.saving = null;
    if (s.dirty && s.open !== null) schedule(s, s.failures === 0 ? s.deps.saveDelayMs : retryDelay(s));
    s.publish();
  });
  s.saving = run;
  s.publish();
  return run;
}

/** Saves until nothing is left; false as soon as one save fails */
export async function flush(s: SessionState): Promise<boolean> {
  while (s.open !== null && (s.dirty || s.saving !== null)) {
    if (!(await save(s))) return false;
  }
  return !s.dirty;
}

/** Merges the stored body into the open one. Throws a `LockChangedError` when it is under another lock */
export async function pull(s: SessionState, open: OpenLock): Promise<void> {
  const { envelope, revision } = await readLock(s);
  if (envelope.key.keyId !== open.pageKey.keyId) throw new LockChangedError();
  Y.applyUpdate(open.doc, await openBody(open.pageKey, envelope.body), REMOTE);
  open.key = envelope.key;
  open.revision = revision;
}

/** The stored lock, unless this editor must not touch its body */
export async function readLock(s: SessionState): Promise<PageLockState> {
  const state = await s.deps.api.get(s.ref);
  assertBodyVersion(state.envelope.body.schemaVersion);
  return state;
}

async function saveOnce(s: SessionState): Promise<boolean> {
  const { open } = s;
  if (open === null) return !s.dirty;
  for (let conflicts = 0; s.dirty; conflicts += 1) {
    s.dirty = false;
    try {
      await send(s, open);
    } catch (err) {
      s.dirty = true;
      if (codeOf(err) !== "STALE_VERSION" || conflicts >= CONFLICTS_MAX) return failed(s, err);
      const merged = await pull(s, open).then(() => null, (error: unknown) => error);
      if (merged !== null) return failed(s, merged);
      continue;
    }
    await saved(s);
    // What was typed meanwhile has its own timer
    return true;
  }
  return true;
}

async function send(s: SessionState, open: OpenLock): Promise<void> {
  const state = Y.encodeStateAsUpdate(open.doc);
  if (state.byteLength > PAGE_LOCK_BODY_MAX_BYTES) throw new Error(TOO_LARGE);
  const body = await sealBody(open.pageKey, { state, schemaVersion: DOC_SCHEMA_VERSION });
  const { revision } = await s.deps.api.saveBody(s.ref, { ...(await written(open)), body });
  open.revision = revision;
}

/** What every write to a locked page says about the lock it was made under */
export async function written({ pageKey, revision }: OpenLock): Promise<{ keyId: string; baseRevision: number; writeSecret: string }> {
  return { keyId: pageKey.keyId, baseRevision: revision, writeSecret: await writeSecretOf(pageKey) };
}

async function saved(s: SessionState): Promise<void> {
  s.failures = 0;
  s.problem = null;
  // They are on the server now, so the readable copy can go. Not while something is unsaved: that may be them
  if (s.hasLocalEdits && !s.dirty) {
    s.hasLocalEdits = false;
    await s.deps.copies.drop(s.ref).catch(() => undefined);
  }
  setDocPending(s.ref.userId, s.ref.pageId, s.dirty);
}

function failed(s: SessionState, err: unknown): false {
  s.failures += 1;
  const own = err instanceof Error && [TOO_LARGE, NEWER_EDITOR, OLDER_BODY].includes(err.message);
  s.problem = own ? err.message : NOT_SAVED;
  if (codeOf(err) === "PAGE_NOT_LOCKED" || err instanceof LockChangedError) s.lockChanged();
  return false;
}

function schedule(s: SessionState, delayMs: number): void {
  // Not pushed back by further typing, so a long burst is saved as it goes
  s.timer ??= setTimeout(() => {
    s.timer = undefined;
    void save(s);
  }, delayMs);
}

const retryDelay = (s: SessionState): number => Math.min(s.deps.retryDelayMs * 2 ** (s.failures - 1), RETRY_MAX_MS);
