import { FIXED_NOW } from "../../../../test/harness/clock.ts";
import type { Db } from "../../../db/client.ts";
import { newId } from "../../../ids.ts";
import { createPagesPort } from "../pages/access.ts";
import { createTestPages } from "../pages/test-helpers.ts";
import { createPageLockService } from "./service.ts";

/** Test-only: the page lock service over a real database, without a collab server, files or comments */
export function createTestLocks(db: Db) {
  const pages = createTestPages(db);
  const refs: string[][] = [];
  const locks = createPageLockService({
    write: pages.write,
    db,
    access: pages.access,
    pagesPort: createPagesPort(db),
    now: () => FIXED_NOW,
    newId,
    hooks: pages.hooks,
    collab: { whileFrozen: (_pageId, lock) => lock(), flushDocs: async () => undefined },
    deriveHooks: { emitBodyDerived: async () => undefined },
    files: { setPageRefs: async (_tx, { fileIds }) => void refs.push([...fileIds]), dropUnshownFiles: async () => undefined },
    comments: { hasComments: async () => false, eraseThreads: async () => undefined },
    forgetJobErrors: async () => undefined,
  });
  return { locks, pages, refs };
}
