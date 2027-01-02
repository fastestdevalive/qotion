import type { UserId } from "@tn/core/contracts";
import { FailedItem, failedKey, getUserDb, isUserWiped } from "./db.ts";

// Observable "what is not synced yet" state for the offline indicator and banners. Small external store,
// shaped for useSyncExternalStore: `getPending()` returns the same object until something changes.

export interface PendingState {
  outbox: number;
  docs: number;
  failed: FailedItem[];
  overwrote: number;
}

const outboxCounts = new Map<UserId, number>();
const docsPending = new Map<UserId, Set<string>>();
const failed: FailedItem[] = [];
let overwrote = 0;
let snapshot: PendingState = { outbox: 0, docs: 0, failed: [], overwrote: 0 };
const listeners = new Set<() => void>();
const updateListeners = new Set<() => void>();

function publish(): void {
  let outbox = 0;
  for (const n of outboxCounts.values()) outbox += n;
  let docs = 0;
  for (const set of docsPending.values()) docs += set.size;
  snapshot = { outbox, docs, failed: [...failed], overwrote };
  for (const fn of [...listeners]) fn();
}

export const getPending = (): PendingState => snapshot;

export function subscribePending(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function setOutboxCount(userId: UserId, n: number): void {
  if (n <= 0) outboxCounts.delete(userId);
  else outboxCounts.set(userId, n);
  publish();
}

export function setDocPending(userId: UserId, pageId: string, pending: boolean): void {
  const set = docsPending.get(userId) ?? new Set<string>();
  if (pending) set.add(pageId);
  else set.delete(pageId);
  if (set.size === 0) docsPending.delete(userId);
  else docsPending.set(userId, set);
  publish();
}

export const isDocPending = (userId: UserId, pageId: string): boolean => docsPending.get(userId)?.has(pageId) ?? false;

/** Unsent changes of one user as this tab knows them: queued writes plus docs not yet acknowledged. */
export const pendingFor = (userId: UserId): number =>
  (outboxCounts.get(userId) ?? 0) + (docsPending.get(userId)?.size ?? 0);

/** The same count as stored on the device, which also covers edits made before a reload or in another tab. */
export async function storedPendingFor(userId: UserId): Promise<number> {
  if (typeof indexedDB === "undefined") return 0;
  try {
    const db = await getUserDb(userId);
    const docs = await db.getAll("docs");
    return (await db.count("outbox")) + docs.filter((row) => row.pending).length;
  } catch {
    // The database is wiped or unavailable: nothing stored is left to lose.
    return 0;
  }
}

/** Resolves true once nothing of this user is pending, false after `ms`. */
export function waitForSynced(userId: UserId, ms: number): Promise<boolean> {
  if (pendingFor(userId) === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (synced: boolean): void => {
      clearTimeout(timer);
      unsubscribe();
      resolve(synced);
    };
    const timer = setTimeout(() => done(false), ms);
    const unsubscribe = subscribePending(() => {
      if (pendingFor(userId) === 0) done(true);
    });
  });
}

export function addFailed(item: FailedItem): void {
  const at = failed.findIndex((other) => failedKey(other) === failedKey(item));
  if (at === -1) failed.push(item);
  else failed[at] = item;
  publish();
}

export function removeFailed(key: string): void {
  const at = failed.findIndex((item) => failedKey(item) === key);
  if (at === -1) return;
  failed.splice(at, 1);
  publish();
}

/** Reads the parked items stored on this device into the pending state. */
export async function loadFailed(userId: UserId): Promise<void> {
  const rows = await (await getUserDb(userId)).getAll("failed");
  if (isUserWiped(userId)) return;
  for (const row of rows) {
    const parsed = FailedItem.safeParse(row);
    if (parsed.success) addFailed({ ...parsed.data, userId });
  }
}

/** Restores the counts and failures that survived a reload or a closed tab. */
export async function seedFromStorage(userId: UserId): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getUserDb(userId);
    const outbox = await db.count("outbox");
    if (isUserWiped(userId)) return;
    // Set with no await after the read, so a flush that has since removed items is not overwritten.
    setOutboxCount(userId, outbox);
    const keys = await db.getAllKeys("docs");
    for (const pageId of keys) {
      const row = await db.get("docs", pageId);
      if (row?.pending === true && !isUserWiped(userId)) setDocPending(userId, pageId, true);
    }
    await loadFailed(userId);
  } catch {
    // The database is wiped or unavailable: there is nothing to show.
  }
}

/** Forgets everything pending or failed for a wiped user, so the indicator never shows a signed-out account's data. */
export function clearUserPending(userId: UserId): void {
  outboxCounts.delete(userId);
  docsPending.delete(userId);
  for (let i = failed.length - 1; i >= 0; i -= 1) if (failed[i]?.userId === userId) failed.splice(i, 1);
  publish();
}

export function noteOverwrote(): void {
  overwrote += 1;
  publish();
}

/** The server no longer accepts this client's stored/queued data shape (`upgrade_required`); the UI asks for a reload. */
export function emitUpdateRequired(): void {
  for (const fn of [...updateListeners]) fn();
}

export function onUpdateRequired(fn: () => void): () => void {
  updateListeners.add(fn);
  return () => {
    updateListeners.delete(fn);
  };
}
