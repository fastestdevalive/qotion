import { DOC_SCHEMA_VERSION, type PageLockKey, type PageSummary } from "@tn/core/contracts";
import * as Y from "yjs";
import { setDocPending } from "../../common/offline/pending.ts";
import type { LockRef } from "./api.ts";
import { toBase64 } from "./base64.ts";
import { changePassword, openBody, openLock, sealBody } from "./crypto.ts";
import { openWithParked, takeParked } from "./parked.ts";
import { codeOf, flush, LockChangedError, markDirty, pull, readLock, REMOTE, save, written } from "./saving.ts";
import type { LockedSession, LockedView, OpenLock, SessionDeps, SessionState } from "./sessionTypes.ts";

const ATTEMPTS_MAX = 5;

export function createLockedSession(ref: LockRef, deps: SessionDeps): LockedSession {
  const listeners = new Set<() => void>();
  let view: LockedView = { status: "locked", unsaved: false, removed: false };
  const s = initialState(ref, deps);
  s.publish = () => {
    view = viewOf(s);
    for (const listener of [...listeners]) listener();
  };
  s.lockChanged = () => void lockChanged(s);
  void noticeLocalEdits(s);
  return {
    ref,
    get: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    unlock: (password) => unlock(s, password),
    start({ state, ...lock }) {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state, REMOTE);
      show(s, { ...lock, doc });
      s.hasLocalEdits = false;
      void noticeLocalEdits(s);
    },
    flush: () => flush(s),
    async lockNow() {
      if (!(await flush(s))) return false;
      close(s);
      return true;
    },
    lockAway: () => lockAway(s),
    changePassword: (password, newPassword) => rewrap(s, password, newPassword),
    removeLock: () => removeLock(s),
    refresh: () => refresh(s),
    leave: () => leaveIfRemoved(s),
    discardParked: () => discardParked(s),
    async discardUnsaved() {
      s.hasLocalEdits = false;
      await deps.copies.drop(ref);
      await discardParked(s);
    },
    hasUnsaved: () => s.dirty || s.saving !== null || s.parked !== null || s.carry !== null,
    destroy() {
      s.parked = null;
      s.carry = null;
      s.hasLocalEdits = false;
      close(s);
    },
  };
}

const initialState = (ref: LockRef, deps: SessionDeps): SessionState => ({
  ref,
  deps,
  open: null,
  dirty: false,
  frozen: false,
  problem: null,
  saving: null,
  timer: undefined,
  failures: 0,
  parked: null,
  carry: null,
  hasLocalEdits: false,
  removed: false,
  gone: false,
  publish: () => undefined,
  lockChanged: () => undefined,
});

function viewOf(s: SessionState): LockedView {
  if (s.gone) return { status: "gone" };
  if (s.open === null) return { status: "locked", unsaved: s.parked !== null || s.carry !== null || s.hasLocalEdits, removed: s.removed };
  const state = s.problem !== null ? "failed" : s.dirty || s.saving !== null ? "saving" : "saved";
  return { status: "open", doc: s.open.doc, save: state, problem: s.problem, frozen: s.frozen };
}

/** Finds out whether the copy of this browser may go now, or has to wait for the password. A tab that just locked the page has it open already */
async function noticeLocalEdits(s: SessionState): Promise<void> {
  try {
    const unsent = await s.deps.copies.hasUnsent(s.ref);
    if (unsent && s.open !== null) await s.deps.copies.mergeInto(s.ref, s.open.doc);
    // Set only now, as the next save drops the copy
    s.hasLocalEdits = unsent;
    if (!unsent) await s.deps.copies.drop(s.ref);
    else if (s.open !== null) markDirty(s);
    s.publish();
  } catch (err) {
    console.error("local copy of a locked page", err);
  }
}

async function unlock(s: SessionState, password: string): Promise<void> {
  const current = await readLock(s).catch((err: unknown) => {
    if (codeOf(err) === "PAGE_NOT_LOCKED") return null;
    throw err;
  });
  if (current === null) return handOver(s, password);
  s.removed = false;
  const { envelope, revision } = current;
  const pageKey = await openWithParked(s, password, envelope.key);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, await openBody(pageKey, envelope.body), REMOTE);
  const stored = Y.snapshot(doc);
  if (s.carry !== null) Y.applyUpdate(doc, s.carry);
  s.hasLocalEdits = await s.deps.copies.hasUnsent(s.ref);
  if (s.hasLocalEdits) await s.deps.copies.mergeInto(s.ref, doc);
  const changed = !Y.equalSnapshots(stored, Y.snapshot(doc));
  if (!changed) await s.deps.copies.drop(s.ref).catch(() => undefined);
  s.hasLocalEdits &&= changed;
  s.carry = null;
  show(s, { pageKey, key: envelope.key, doc, revision });
  if (!changed) return;
  markDirty(s);
  s.publish();
}

/** Without a lock the normal editor takes the edits, once the password of their time has opened them */
async function handOver(s: SessionState, password: string): Promise<void> {
  if (s.parked !== null) await takeParked(s, await openLock({ pageId: s.ref.pageId, password, key: s.parked.key }));
  await leave(s);
}

async function discardParked(s: SessionState): Promise<void> {
  s.parked = null;
  s.carry = null;
  setDocPending(s.ref.userId, s.ref.pageId, s.hasLocalEdits);
  s.publish();
  if (s.removed) await leaveIfRemoved(s);
}

function show(s: SessionState, open: OpenLock): void {
  open.doc.on("update", (_update: Uint8Array, origin: unknown) => {
    if (origin !== REMOTE && s.open === open) markDirty(s);
    if (origin !== REMOTE) s.publish();
  });
  s.open = open;
  s.gone = false;
  s.frozen = false;
  s.problem = null;
  s.failures = 0;
  s.publish();
}

/** Forgets the key and the text. The view changes first, so no editor is left on a destroyed document */
function close(s: SessionState): void {
  const { open } = s;
  clearTimeout(s.timer);
  s.timer = undefined;
  s.open = null;
  s.dirty = false;
  s.problem = null;
  setDocPending(s.ref.userId, s.ref.pageId, s.parked !== null || s.carry !== null || s.hasLocalEdits);
  s.publish();
  open?.doc.destroy();
}

async function lockAway(s: SessionState): Promise<void> {
  if (!(await flush(s)) && s.open !== null) {
    const { doc, pageKey, key } = s.open;
    const body = await sealBody(pageKey, { state: Y.encodeStateAsUpdate(doc), schemaVersion: DOC_SCHEMA_VERSION });
    s.parked = { key, body };
  }
  close(s);
}

/** Runs `write` against the current revision, merging and trying again when another tab saved first */
async function onCurrent<T>(s: SessionState, write: (open: OpenLock) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    if (!(await flush(s)) || s.open === null) throw new Error("Your last edits could not be saved. Check the connection and try again.");
    const { open } = s;
    try {
      return await write(open);
    } catch (err) {
      if (codeOf(err) !== "STALE_VERSION" || attempt >= ATTEMPTS_MAX) throw err;
      await pull(s, open);
    }
  }
}

function rewrap(s: SessionState, password: string, newPassword: string): Promise<void> {
  return onCurrent(s, async (open) => {
    const key: PageLockKey = await changePassword({ pageId: s.ref.pageId, password, newPassword, key: open.key });
    const { baseRevision, writeSecret } = await written(open);
    const { revision } = await s.deps.api.changeKey(s.ref, { baseRevision, writeSecret, key });
    open.key = key;
    open.revision = revision;
  });
}

async function removeLock(s: SessionState): Promise<PageSummary> {
  s.frozen = true;
  s.publish();
  try {
    return await onCurrent(s, async (open) => {
      const by = await written(open);
      const ydoc = toBase64(Y.encodeStateAsUpdate(open.doc));
      const { page } = await s.deps.api.remove(s.ref, { ...by, schemaVersion: DOC_SCHEMA_VERSION, ydoc });
      s.gone = true;
      close(s);
      return page;
    });
  } finally {
    s.frozen = false;
    s.publish();
  }
}

async function refresh(s: SessionState): Promise<void> {
  if (s.dirty) return void save(s);
  if (s.open === null || s.saving !== null) return;
  try {
    await pull(s, s.open);
  } catch (err) {
    if (err instanceof LockChangedError || codeOf(err) === "PAGE_NOT_LOCKED") await lockChanged(s);
  }
}

/** Under a new lock the edits wait for its password; without a lock the normal editor sends them */
async function lockChanged(s: SessionState): Promise<void> {
  try {
    await readLock(s);
  } catch (err) {
    // Anything else is no answer: the page stays open, and the next save asks again
    return codeOf(err) === "PAGE_NOT_LOCKED" ? leave(s) : undefined;
  }
  if (s.open !== null && s.dirty) s.carry = Y.encodeStateAsUpdate(s.open.doc);
  close(s);
}

/** The page view can be behind: only the server's word that there is no lock counts */
async function leaveIfRemoved(s: SessionState): Promise<void> {
  const removed = await readLock(s).then(() => false, (err: unknown) => (codeOf(err) === "PAGE_NOT_LOCKED" ? true : null));
  if (removed === true) return leave(s);
  if (removed === null || !s.removed) return;
  // Locked again since
  s.removed = false;
  s.publish();
}

async function leave(s: SessionState): Promise<void> {
  if (s.gone) return;
  await s.saving?.catch(() => false);
  const doc = s.open?.doc ?? new Y.Doc();
  if (s.carry !== null) Y.applyUpdate(doc, s.carry, REMOTE);
  if (s.dirty || s.carry !== null) await s.deps.copies.keepAsUnsent(s.ref, doc);
  s.hasLocalEdits = s.dirty || s.carry !== null || s.hasLocalEdits;
  s.carry = null;
  // Edits locked away need their password first; the page stays behind it until then
  s.gone = s.parked === null;
  s.removed = !s.gone;
  close(s);
}
