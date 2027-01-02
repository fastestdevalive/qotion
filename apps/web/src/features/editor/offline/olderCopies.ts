import type { UserId } from "@tn/core/contracts";
import { wrap, type IDBPDatabase } from "idb";
import { fetchUpdates, type IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { openExisting, UPDATES } from "../../../common/offline/docCopies.ts";
import { docNames } from "../../../common/offline/keys.ts";

export interface AdoptOlderCopiesInput {
  userId: UserId;
  pageId: string;
  /** True once `current` is closed (page left, wipe): nothing may be written any more. */
  stopped: () => boolean;
}

/**
 * Moves what older editors kept of a page in their own databases into `current`, unsent edits included. The databases
 * are found by name, never by the page's `docs` row, which may already name the current one. Two tabs or a replay may
 * do this at the same time. A copy that cannot be moved stays, and is tried again on the next visit.
 */
export async function adoptOlderCopies(current: IndexeddbPersistence, input: AdoptOlderCopiesInput): Promise<void> {
  for (const name of docNames(input.userId, input.pageId).slice(0, -1)) {
    if (input.stopped()) return;
    try {
      const older = await openExisting(name);
      if (older === null) continue;
      await moveUpdates(older, current, input.stopped).finally(() => older.close());
    } catch (err) {
      if (!input.stopped()) console.error("could not take over an older copy of a page", err);
    }
  }
}

async function moveUpdates(older: IDBPDatabase, current: IndexeddbPersistence, stopped: () => boolean): Promise<void> {
  if (!older.objectStoreNames.contains(UPDATES)) return;
  const read = older.transaction(UPDATES);
  const [keys, updates] = await Promise.all([read.store.getAllKeys(), read.store.getAll(), read.done]);
  if (stopped()) return;
  // Shown and sent even if storing it below fails.
  Y.transact(current.doc, () => updates.forEach((update) => Y.applyUpdate(current.doc, update)), current, false);
  await storeUpdates(current, updates);
  if (stopped()) return;
  // Also takes in what another tab moved after `current` was read.
  await fetchUpdates(current);
  const last = keys.at(-1);
  // Emptied, not deleted, as an old tab may hold it open, and only up to what was read, as that tab may write more.
  if (last !== undefined && !stopped()) await older.delete(UPDATES, IDBKeyRange.upperBound(last));
}

/** Resolves once the updates are on disk. */
async function storeUpdates(current: IndexeddbPersistence, updates: readonly unknown[]): Promise<void> {
  if (updates.length === 0 || current.db === null) return;
  const tx = wrap(current.db).transaction(UPDATES, "readwrite", { durability: "strict" });
  await Promise.all([...updates.map((update) => tx.store.add(update)), tx.done]);
}
