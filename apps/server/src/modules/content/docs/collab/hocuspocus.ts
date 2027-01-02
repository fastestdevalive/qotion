import { Hocuspocus } from "@hocuspocus/server";
import type { PageId, UserId } from "@tn/core/contracts";
import { createAuthorize } from "../auth/authorize.ts";
import { createEditorTracker } from "../editors/tracker.ts";
import type { DocMigrationRegistry } from "../migrate/runner.ts";
import { createStore } from "../store/store.ts";
import { AppError } from "../../../../errors.ts";
import { ACCESS_CHANGED, applyReadOnly, closeEntry, closeSocket, recheckEntries, SESSION_ENDED } from "./enforce.ts";
import { flushDocuments } from "./flush.ts";
import { createHooks } from "./hooks.ts";
import { createStop } from "./lifecycle.ts";
import { MAX_PAYLOAD_BYTES } from "./limits.ts";
import { createLockGate, type LockGate } from "./lock-gate.ts";
import type { Registry } from "./registry.ts";
import { createRegistry } from "./registry.ts";
import { revalidateOnce, startRevalidation, type Scheduler } from "./revalidate.ts";
import { collabRoutes, type CollabPlugin } from "./routes.ts";
import { createAcceptor } from "./session.ts";
import type { CollabContext, CollabDeps, SocketInfo } from "./types.ts";
import { authenticateUpgrade } from "./upgrade.ts";

export type Collab = {
  hocuspocus: Hocuspocus<CollabContext>;
  collabPlugin: CollabPlugin;
  /** Closes the user's document connections: every socket, or only the documents in `workspaceId`. */
  closeUserConnections(userId: UserId, workspaceId?: string): Promise<void>;
  closeSessionConnections(sessionId: string): Promise<void>;
  /** Re-evaluates read/write access of every open connection on these pages from the database. */
  recheckPageConnections(pageIds: readonly PageId[]): Promise<void>;
  /** Stores the pending in-memory edits of these pages. */
  flushDocs(pageIds: readonly PageId[]): Promise<void>;
  whileFrozen: LockGate["whileFrozen"];
  stop(): Promise<void>;
};

export type CollabOptions = {
  /** Test seam: the document schema registry the store migrates with. */
  migrations?: DocMigrationRegistry;
  /** Test seam: replaces the revalidation timer (`schedule(fn, ms)` returns its cancel). */
  schedule?: Scheduler;
};

function closeInWorkspace(registry: Registry, info: SocketInfo, workspaceId: string): void {
  for (const entry of registry.entriesOfSocket(info)) {
    if (entry.workspaceId === workspaceId) closeEntry(registry, entry, ACCESS_CHANGED);
  }
}

export function createCollab(deps: CollabDeps, options: CollabOptions = {}): Collab {
  const registry = createRegistry();
  const tracker = createEditorTracker();
  const enforce = { access: deps.access, pagesPort: deps.pagesPort, registry };
  const store = createStore({
    ...deps,
    tracker,
    ...(options.migrations === undefined ? {} : { migrations: options.migrations }),
    onTooLarge: (pageId) => {
      for (const entry of registry.entriesOfPages(new Set([pageId]))) {
        entry.fixed.tooLarge = true;
        applyReadOnly(entry, entry.readOnlyReason ?? "too-large");
      }
    },
  });
  const lockGate = createLockGate({ hocuspocus: () => hocuspocus, registry, store });
  const hocuspocus: Hocuspocus<CollabContext> = new Hocuspocus<CollabContext>({
    name: "collab",
    quiet: true,
    debounce: 2_000,
    maxDebounce: 10_000,
    unloadImmediately: true,
    authenticationTimeout: 10_000,
    maxUnauthenticatedQueueSize: MAX_PAYLOAD_BYTES,
    maxPendingDocuments: 25,
    ...createHooks({ registry, authorize: createAuthorize({ ...deps, registry, locks: lockGate }), store, tracker }),
  });
  const revalidator = startRevalidation(
    () => revalidateOnce({ ...enforce, auth: deps.auth }),
    (err) => console.error("collab revalidation failed", err),
    options.schedule,
  );
  const stop = createStop({ hocuspocus, registry, revalidator });
  const accept = createAcceptor({ hocuspocus, registry, maxSocketsPerUser: deps.env.realtimeMaxSocketsPerUser });

  return {
    hocuspocus,
    collabPlugin: collabRoutes({
      authenticateUpgrade: (req) => authenticateUpgrade(deps, req),
      assertCapacity: (userId) => {
        if (registry.userSocketCount(userId) >= deps.env.realtimeMaxSocketsPerUser) throw new AppError("RATE_LIMITED");
      },
      accept,
      stop,
    }),
    async closeUserConnections(userId, workspaceId) {
      for (const info of registry.sockets().filter((s) => s.userId === userId)) {
        if (workspaceId === undefined) closeSocket(registry, info, ACCESS_CHANGED);
        else closeInWorkspace(registry, info, workspaceId);
      }
    },
    async closeSessionConnections(sessionId) {
      for (const info of registry.sockets().filter((s) => s.sessionId === sessionId)) closeSocket(registry, info, SESSION_ENDED);
    },
    recheckPageConnections: (pageIds) => recheckEntries(enforce, registry.entriesOfPages(new Set(pageIds))),
    flushDocs: (pageIds) => flushDocuments(hocuspocus, pageIds),
    whileFrozen: lockGate.whileFrozen,
    stop,
  };
}
