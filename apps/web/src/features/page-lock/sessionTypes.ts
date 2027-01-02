import type { PageLockBody, PageLockKey, PageSummary } from "@tn/core/contracts";
import type * as Y from "yjs";
import type { LockRef, PageLockApi } from "./api.ts";
import type { PageKey } from "./crypto.ts";
import type { LocalCopy } from "./localCopy.ts";

export type SaveState = "saved" | "saving" | "failed";

export type LockedView =
  /** `unsaved`: edits that wait in this browser until the page is unlocked; `removed`: they do, but the lock is gone */
  | { status: "locked"; unsaved: boolean; removed: boolean }
  /** `frozen`: the body is being handed over, so nothing may be typed */
  | { status: "open"; doc: Y.Doc; save: SaveState; problem: string | null; frozen: boolean }
  /** The page has no lock any more */
  | { status: "gone" };

/** An unlocked page. Everything here lives in the memory of this tab only */
export interface OpenLock {
  pageKey: PageKey;
  key: PageLockKey;
  doc: Y.Doc;
  revision: number;
}

/** What `unlock` starts from right after this tab locked the page itself */
export type NewLock = Omit<OpenLock, "doc"> & { state: Uint8Array };

export interface SessionDeps {
  api: PageLockApi;
  copies: LocalCopy;
  saveDelayMs: number;
  retryDelayMs: number;
}

export interface SessionState {
  readonly ref: LockRef;
  readonly deps: SessionDeps;
  open: OpenLock | null;
  dirty: boolean;
  frozen: boolean;
  problem: string | null;
  saving: Promise<boolean> | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  failures: number;
  /** Unsaved edits of a page that closed itself, encrypted; `key` still opens them after the lock is gone */
  parked: { key: PageLockKey; body: PageLockBody } | null;
  /** Unsaved edits to add at the next unlock */
  carry: Uint8Array | null;
  /** This browser's old copy holds unsent edits */
  hasLocalEdits: boolean;
  /** The lock is gone, but `parked` still waits for its password */
  removed: boolean;
  gone: boolean;
  publish(): void;
  /** Called when a save finds the lock removed or replaced */
  lockChanged(): void;
}

export interface LockedSession {
  readonly ref: LockRef;
  get(): LockedView;
  subscribe(listener: () => void): () => void;
  unlock(password: string): Promise<void>;
  start(lock: NewLock): void;
  flush(): Promise<boolean>;
  /** Forgets key and text once everything is saved; false, and still open, when that failed or a file is on its way */
  lockNow(): Promise<boolean>;
  /** Locks in any case; edits that cannot be saved stay in memory, encrypted */
  lockAway(): Promise<void>;
  changePassword(password: string, newPassword: string): Promise<void>;
  removeLock(): Promise<PageSummary>;
  /** Takes over what another tab saved */
  refresh(): Promise<void>;
  /** The page lost its lock elsewhere: unsaved edits go to the normal editor */
  leave(): Promise<void>;
  /** Gives up the edits this tab locked away */
  discardParked(): Promise<void>;
  /** Gives up every edit that waits for the page to be unlocked */
  discardUnsaved(): Promise<void>;
  hasUnsaved(): boolean;
  destroy(): void;
}
