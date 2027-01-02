import { ApiError } from "../../common/api/index.ts";
import { isOfflineError } from "../../common/offline/errors.ts";
import { LockError } from "./crypto.ts";
import { LockPageError } from "./lockPage.ts";

export const NEEDS_HTTPS = "Encryption works only over https or on localhost. Open the app that way to use locked pages.";

const BLOCKERS: Record<string, string> = {
  comments: "comments, including resolved ones",
  files: "uploaded images and files",
  databases: "databases inside the page",
};

const KEEP_FILES = " Download the ones you want to keep: once the page is locked, files you took off it are deleted.";

/** "Remove these first: …" for what forbids a lock */
export const blockedText = (blockers: readonly string[]): string => {
  const names = blockers.map((blocker) => BLOCKERS[blocker] ?? blocker).join("; ");
  return `This page can't be locked yet. Remove these from it first: ${names}.${blockers.includes("files") ? KEEP_FILES : ""}`;
};

const CODES: Record<string, string> = {
  PAGE_LOCK_BLOCKED: "This page can't be locked. Databases and their rows can't be, and a page can't hold comments, uploaded files or databases.",
  PAGE_LOCKED: "This page is locked already.",
  PAGE_NOT_LOCKED: "This page is not locked any more.",
  WRONG_LOCK_KEY: "The server did not accept the key of this page. Reload it and unlock it again.",
  PAGE_TRASHED: "This page is in Trash.",
  FORBIDDEN: "You can't do this on this page. Locking a page takes the right to delete it forever.",
  STALE_VERSION: "The page keeps changing. Try again in a moment.",
};

const LOCK_KINDS: Record<LockError["kind"], string> = {
  "wrong-password": "Wrong password.",
  damaged: "The encrypted text of this page is damaged, so it can't be opened.",
  "earlier-password":
    "This password is right, but this tab has unsaved edits from before the page was locked with it. They need the earlier password: enter that one first to keep them, or discard them.",
  "current-password": "The unsaved edits are open. Now enter the current password of the page to add them.",
  unsupported: "This page was locked in a way this app does not accept.",
};

const LOCK_REASONS: Record<LockPageError["reason"], string> = {
  unsent: "Some edits have not reached the server yet. Check the connection and try again.",
  blocked: "This page can't be locked yet.",
  busy: "Someone is editing this page right now. Try again in a moment.",
};

export function lockMessage(err: unknown): string {
  if (err instanceof LockError) return LOCK_KINDS[err.kind];
  if (err instanceof LockPageError) return LOCK_REASONS[err.reason];
  if (isOfflineError(err) || (err instanceof ApiError && err.status === 0)) return "This needs a connection.";
  if (err instanceof ApiError) return CODES[err.code] ?? err.message;
  return err instanceof Error && err.message !== "" ? err.message : "Something went wrong. Try again.";
}
