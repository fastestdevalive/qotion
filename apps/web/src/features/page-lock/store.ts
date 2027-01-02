// Sessions outlive the page view, so that leaving a page neither loses an edit nor asks for the password again
import type { PageId, UserId } from "@tn/core/contracts";
import { registerUserResource } from "../../common/offline/db.ts";
import { isLocked, onLockChange } from "../../common/offline/sessionLock.ts";
import { accountStore, onSignedOut } from "../account/index.ts";
import { pageLockApi, type LockRef } from "./api.ts";
import { localCopy } from "./localCopy.ts";
import { createLockedSession } from "./session.ts";
import type { LockedSession, SessionDeps } from "./sessionTypes.ts";

export const IDLE_LOCK_MS = 15 * 60_000;
const IDLE_CHECK_MS = 15_000;
const SAVE_DELAY_MS = 800;
const RETRY_DELAY_MS = 2_000;

export interface LockStoreOptions extends Partial<SessionDeps> {
  now?: () => number;
  /** Followed from the first session on: activity, the page being hidden or closed */
  target?: Window | undefined;
}

export interface LockStore {
  session(ref: LockRef): LockedSession;
  find(userId: UserId, pageId: PageId): LockedSession | undefined;
  subscribe(listener: () => void): () => void;
}

const isOpen = (session: LockedSession): boolean => session.get().status === "open";
const idOf = (userId: UserId, pageId: PageId): string => `${userId}:${pageId}`;

export function createLockStore(options: LockStoreOptions = {}): LockStore {
  const { now = Date.now, target, ...given } = options;
  const deps: SessionDeps = { api: pageLockApi, copies: localCopy, saveDelayMs: SAVE_DELAY_MS, retryDelayMs: RETRY_DELAY_MS, ...given };
  const sessions = new Map<string, LockedSession>();
  const listeners = new Set<() => void>();
  let lastActivity = now();
  let watching = false;

  const publish = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const forget = (userId: UserId): void => {
    for (const [id, session] of sessions) {
      if (session.ref.userId !== userId) continue;
      session.destroy();
      sessions.delete(id);
    }
    publish();
  };
  const lockWhere = (matches: (session: LockedSession) => boolean): void => {
    for (const session of sessions.values()) if (isOpen(session) && matches(session)) void session.lockAway();
  };
  const checkIdle = (): void => {
    if (now() - lastActivity >= IDLE_LOCK_MS) lockWhere(() => true);
  };

  const watch = (on: Window): void => {
    // A machine that slept: its first key press must not reopen the time that has run out
    const onActivity = (): void => {
      checkIdle();
      lastActivity = now();
    };
    watchPage(on, { sessions, onActivity, checkIdle });
    onSignedOut(forget);
    // Signing in with a passkey or switching accounts does not reload the tab
    accountStore.subscribe(() => {
      const { current } = accountStore.getState();
      if (current !== null) lockWhere(({ ref }) => ref.userId !== current.user.userId);
    });
    onLockChange(() => lockWhere(({ ref }) => isLocked(ref.userId)));
  };

  return {
    session(ref) {
      const id = idOf(ref.userId, ref.pageId);
      const existing = sessions.get(id);
      if (existing !== undefined && existing.get().status !== "gone") return existing;
      if (!watching && target !== undefined) watch(target);
      watching = true;
      const session = createLockedSession(ref, deps);
      sessions.set(id, session);
      session.subscribe(publish);
      registerUserResource(ref.userId, () => forget(ref.userId));
      return session;
    },
    find: (userId, pageId) => sessions.get(idOf(userId, pageId)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

interface Watched {
  sessions: ReadonlyMap<string, LockedSession>;
  onActivity: () => void;
  checkIdle: () => void;
}

function watchPage(on: Window, { sessions, onActivity, checkIdle }: Watched): void {
  const everyOpen = (run: (session: LockedSession) => Promise<unknown>): void => {
    for (const session of sessions.values()) if (isOpen(session)) void run(session);
  };
  const onVisibility = (): void => {
    if (on.document.visibilityState === "hidden") return everyOpen((session) => session.flush());
    checkIdle();
    everyOpen((session) => session.refresh());
  };
  for (const name of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    on.addEventListener(name, onActivity, { capture: true, passive: true });
  }
  on.document.addEventListener("visibilitychange", onVisibility);
  on.addEventListener("focus", onVisibility);
  on.addEventListener("online", () => everyOpen((session) => session.flush()));
  on.addEventListener("beforeunload", (event) => {
    if ([...sessions.values()].some((session) => session.hasUnsaved())) event.preventDefault();
  });
  on.setInterval(checkIdle, IDLE_CHECK_MS);
}

export const lockStore = createLockStore({ target: typeof window === "undefined" ? undefined : window });
