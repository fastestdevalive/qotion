import type { Hocuspocus } from "@hocuspocus/server";
import type { PageId } from "@tn/core/contracts";
import type { DocStore } from "../store/store.ts";
import { closeEntry, PAGE_LOCKED, setFrozen } from "./enforce.ts";
import { flushDocuments } from "./flush.ts";
import type { Registry } from "./registry.ts";
import type { CollabContext } from "./types.ts";

export type LockGate = {
  /** Runs `lock` with nobody writing: an edit acknowledged while the body is being replaced would be lost */
  whileFrozen<T>(pageId: PageId, lock: () => Promise<T>): Promise<T>;
};

/** What a connection being set up has to know about locks in progress */
export type LockWatch = {
  settled(pageId: PageId): Promise<void>;
  /** Changes with every lock: facts read under an older value may be out of date */
  count(): number;
};

export function createLockGate(deps: { hocuspocus: () => Hocuspocus<CollabContext>; registry: Registry; store: DocStore }): LockGate & LockWatch {
  const running = new Map<PageId, Promise<unknown>>();
  let started = 0;
  const { registry } = deps;
  const entries = (pageId: PageId) => registry.entriesOfPages(new Set([pageId]));

  async function save(pageId: PageId): Promise<void> {
    await flushDocuments(deps.hocuspocus(), [pageId]);
    // An update that was just applied may not have scheduled its save yet, so the open document is stored directly
    const open = deps.hocuspocus().documents.get(pageId);
    if (open !== undefined) await deps.store.store(pageId, open);
  }

  async function run<T>(pageId: PageId, lock: () => Promise<T>): Promise<T> {
    for (const entry of entries(pageId)) setFrozen(entry, true);
    try {
      await save(pageId);
      const result = await lock();
      for (const entry of entries(pageId)) closeEntry(registry, entry, PAGE_LOCKED);
      return result;
    } catch (err) {
      for (const entry of entries(pageId)) setFrozen(entry, false);
      throw err;
    }
  }

  return {
    async whileFrozen(pageId, lock) {
      while (running.has(pageId)) await running.get(pageId)?.catch(() => undefined);
      started += 1;
      const task = run(pageId, lock);
      running.set(pageId, task);
      try {
        return await task;
      } finally {
        running.delete(pageId);
      }
    },
    async settled(pageId) {
      while (running.has(pageId)) await running.get(pageId)?.catch(() => undefined);
    },
    count: () => started,
  };
}
