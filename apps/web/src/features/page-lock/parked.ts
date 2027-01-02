import type { PageLockKey } from "@tn/core/contracts";
import { LockError, openBody, openLock, type PageKey } from "./crypto.ts";
import type { SessionState } from "./sessionTypes.ts";

/** Edits this tab locked away open with any later password of the same lock. After a new lock they need the one of their time */
export async function openWithParked(s: SessionState, password: string, key: PageLockKey): Promise<PageKey> {
  const pageKey = await fitting(s, password, key);
  if (s.parked !== null) {
    const parkedKey = s.parked.key.keyId === key.keyId ? pageKey : await fitting(s, password, s.parked.key);
    if (parkedKey === null) throw new LockError(pageKey === null ? "wrong-password" : "earlier-password");
    await takeParked(s, parkedKey);
    if (pageKey === null) throw new LockError("current-password");
  }
  if (pageKey === null) throw new LockError("wrong-password");
  return pageKey;
}

async function fitting({ ref: { pageId } }: SessionState, password: string, key: PageLockKey): Promise<PageKey | null> {
  try {
    return await openLock({ pageId, password, key });
  } catch (err) {
    if (err instanceof LockError && err.kind === "wrong-password") return null;
    throw err;
  }
}

export async function takeParked(s: SessionState, parkedKey: PageKey): Promise<void> {
  if (s.parked === null) return;
  s.carry = await openBody(parkedKey, s.parked.body);
  s.parked = null;
}
