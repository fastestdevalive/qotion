import type { PageId, UserId } from "@tn/core/contracts";
import { useSyncExternalStore } from "react";
import type { LockedSession, LockedView } from "./sessionTypes.ts";
import { lockStore } from "./store.ts";

export const useLockedView = (session: LockedSession): LockedView => useSyncExternalStore(session.subscribe, session.get);

const viewNow = (userId: UserId, pageId: PageId): LockedView | null => lockStore.find(userId, pageId)?.get() ?? null;

/** What this tab knows of the page's lock; null while it has not opened it */
export const usePageLock = (userId: UserId, pageId: PageId): LockedView | null =>
  useSyncExternalStore(lockStore.subscribe, () => viewNow(userId, pageId));
