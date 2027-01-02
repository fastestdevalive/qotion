import type { Connection, WebSocketLike } from "@hocuspocus/server";
import type { CollabStatelessMessage, PageId, UserId, WorkspaceId } from "@tn/core/contracts";
import type { Db } from "../../../../db/client.ts";
import type { Env } from "../../../../env.ts";
import type { Auth } from "../../../../infra/auth/port.ts";
import type { Jobs } from "../../../../infra/jobs/port.ts";
import type { WorkspaceAccess } from "../../../workspaces/index.ts";
import type { PagesPort } from "../../pages/access.ts";

export type CollabDeps = {
  db: Db;
  /** Only the batch session check: sessions are resolved in the upgrade, revalidated here. */
  auth: Pick<Auth, "resolveSession" | "validSessionIds">;
  access: Pick<WorkspaceAccess, "accessFacts">;
  pagesPort: PagesPort;
  jobs: Jobs;
  env: Pick<Env, "realtimeMaxSocketsPerUser">;
  now: () => Date;
};

/** One open WebSocket, whether or not it has opened a document yet. */
export type SocketInfo = {
  socket: WebSocketLike;
  userId: UserId;
  sessionId: string;
  /** Pages this socket has claimed (authenticated or authenticating). */
  claims: Set<PageId>;
};

/**
 * What every hook sees as `context`. Built on the server from the validated session; nothing in it comes from
 * the client's token or parameters except `editorSchemaVersion`, which can only lower rights.
 */
export type CollabContext =
  | {
      kind: "socket";
      userId: UserId;
      sessionId: string;
      userName: string;
      editorSchemaVersion: number;
      info: SocketInfo;
    }
  | { kind: "server-writer" };

export type SocketContext = Extract<CollabContext, { kind: "socket" }>;

export type ReadOnlyReason = Extract<CollabStatelessMessage, { type: "read-only" }>["reason"];

/** Reasons that do not change while a connection is open; the others follow the page and the user's rights. */
export type FixedReasons = { editorOutdated: boolean; tooLarge: boolean };

/** One (socket, page) pair. */
export type DocEntry = {
  socketId: string;
  info: SocketInfo;
  pageId: PageId;
  workspaceId: WorkspaceId;
  userId: UserId;
  sessionId: string;
  fixed: FixedReasons;
  readOnlyReason: ReadOnlyReason | null;
  /** Set by the `connected` hook; the entry exists from authentication on. */
  connection: Connection<CollabContext> | undefined;
  /** A close was requested; applied when `connection` appears. */
  closing: boolean;
  /** Refuses writes while the page is being locked, whatever `readOnlyReason` says */
  frozen: boolean;
  /** Awareness client ids this connection may publish for. */
  ownedAwareness: Set<number>;
};
