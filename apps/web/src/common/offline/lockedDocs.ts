// A page body this browser kept for offline editing, once the page turns out to be locked: it must not stay readable here
import type { PageId, UserId } from "@tn/core/contracts";
import { DocRow, getUserDb } from "./db.ts";
import { userDbName } from "./keys.ts";
import { isDocPending, setDocPending } from "./pending.ts";
import { listUserDocDbNames, wipeDoc } from "./wipe.ts";

const EDITOR_CLOSE_MS = 3_000;

/** Whether the copy holds edits that never reached the server. Those stay until the page is unlocked, or discarded */
export async function hasUnsentEdits(userId: UserId, pageId: PageId): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  if (isDocPending(userId, pageId)) return true;
  const row = DocRow.safeParse(await (await getUserDb(userId)).get("docs", pageId));
  return row.success && row.data.pending;
}

export async function dropCopy(userId: UserId, pageId: PageId): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await wipeDoc(userId, pageId);
  setDocPending(userId, pageId, false);
}

/** Drops the copies of pages that are locked, except where they hold unsent edits */
export async function dropLockedCopies(userId: UserId, pageIds: readonly PageId[]): Promise<void> {
  if (pageIds.length === 0 || typeof indexedDB === "undefined") return;
  const rows = new Set(await (await getUserDb(userId)).getAllKeys("docs"));
  const names = await listUserDocDbNames(userId);
  for (const pageId of pageIds) {
    const kept = rows.has(pageId) || names.some((name) => name.startsWith(`${userDbName(userId)}:${pageId}`));
    if (kept && !(await hasUnsentEdits(userId, pageId))) await dropCopy(userId, pageId);
  }
}

/** After a lock made elsewhere; an editor that has the page open here gets the time to mark what it has not sent */
export function dropCopyLater(userId: UserId, pageId: PageId): void {
  setTimeout(() => void dropLockedCopies(userId, [pageId]).catch(() => undefined), EDITOR_CLOSE_MS);
}
