import { randomUUID } from "node:crypto";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { DOC_SCHEMA_VERSION,
  ACCOUNT_HEADER,
  PROTOCOL,
  USER_HEADER,
  type PageId,
  type PropertyId,
} from "@tn/core/contracts";
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { loadEnv } from "../../src/env.ts";
import { getTestDb } from "../harness/db.ts";
import type { TestServer } from "../harness/server.ts";

export type UserSession = {
  userId: string;
  cookie: string;
  workspaceId: string;
  openTeamId: string;
};

export type WsQueue = {
  next: () => Promise<Record<string, unknown>>;
};

export function parseCookie(raw: string | string[] | undefined): string {
  return [raw]
    .flat()
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.split(";")[0] ?? "")
    .join("; ");
}

export function authHeaders(session: UserSession, origin: string, extra?: Record<string, string>): Record<string, string> {
  return {
    origin,
    cookie: session.cookie,
    [ACCOUNT_HEADER]: "0",
    [USER_HEADER]: session.userId,
    "content-type": "application/json",
    ...extra,
  };
}

export async function apiJson<T>(
  server: TestServer,
  opts: { method: string; path: string; headers: Record<string, string>; body?: unknown },
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${server.url}${opts.path}`, {
    method: opts.method,
    headers: opts.headers,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

export async function testSignIn(app: FastifyInstance, email: string, name: string): Promise<{ userId: string; cookie: string }> {
  const appUrl = new URL(loadEnv().appUrl);
  const res = await app.inject({
    method: "POST",
    url: "/api/test/sign-in",
    headers: { origin: appUrl.origin, host: appUrl.host, "content-type": "application/json" },
    payload: { email, name },
  });
  expect(res.statusCode).toBe(200);
  const body = res.json<{ userId: string }>();
  return { userId: body.userId, cookie: parseCookie(res.headers["set-cookie"]) };
}

export async function seedSharedWorkspace(ownerId: string, cookie: string): Promise<UserSession> {
  const db = getTestDb();
  const workspaceId = randomUUID();
  const openTeamId = randomUUID();
  await db.pool.query(
    `INSERT INTO workspaces (id, slug, name, kind, created_by) VALUES ($1, $2, 'DB Test WS', 'shared', $3)`,
    [workspaceId, `db-ws-${workspaceId.slice(0, 8)}`, ownerId],
  );
  await db.pool.query(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [
    workspaceId,
    ownerId,
  ]);
  await db.pool.query(
    `INSERT INTO teams (id, workspace_id, name, visibility, is_default, position, created_by)
     VALUES ($1, $2, 'General', 'open', true, 'a0', $3)`,
    [openTeamId, workspaceId, ownerId],
  );
  await db.pool.query(`INSERT INTO team_members (workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, 'owner')`, [
    workspaceId,
    openTeamId,
    ownerId,
  ]);
  return { userId: ownerId, cookie, workspaceId, openTeamId };
}

export async function seedMemberInto(
  server: TestServer,
  owner: UserSession,
  signedB: { userId: string; cookie: string; email: string },
): Promise<UserSession> {
  const wsDetail = await apiJson<{ workspace: { slug: string } }>(server, {
    method: "GET",
    path: `/api/v1/workspaces/${owner.workspaceId}`,
    headers: authHeaders(owner, server.origin),
  });
  const seed = await apiJson<{ userId: string }>(server, {
    method: "POST",
    path: "/api/test/seed/member",
    headers: { origin: server.origin, "content-type": "application/json" },
    body: { workspaceSlug: wsDetail.data.workspace.slug, email: signedB.email, name: "db-bob", role: "member" },
  });
  expect(seed.status).toBe(200);
  return {
    userId: signedB.userId,
    cookie: signedB.cookie,
    workspaceId: owner.workspaceId,
    openTeamId: owner.openTeamId,
  };
}

export function connectWs(server: TestServer, user: UserSession): { ws: WebSocket; q: WsQueue } {
  const qs = new URLSearchParams({ account: "0", user: user.userId });
  const ws = new WebSocket(`${server.wsUrl}/ws?${qs.toString()}`, {
    headers: { cookie: user.cookie, origin: server.origin },
  });
  const queue: Array<Record<string, unknown>> = [];
  const waiters: Array<(msg: Record<string, unknown>) => void> = [];
  ws.on("message", (raw) => {
    const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
    const w = waiters.shift();
    if (w !== undefined) w(parsed);
    else queue.push(parsed);
  });
  const q: WsQueue = {
    next: () => {
      const item = queue.shift();
      if (item !== undefined) return Promise.resolve(item);
      return new Promise((resolve, reject) => {
        waiters.push(resolve);
        ws.once("close", (code) => reject(new Error(`ws closed (${code}) before message`)));
      });
    },
  };
  return { ws, q };
}

/** A socket may already be open when the test reaches it (two sockets are created back to back). */
export function waitOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", (err) => reject(err));
  });
}

export async function openAndHello(
  ws: WebSocket,
  q: WsQueue,
  hello: { workspaceId: string; since: number | null; epoch: string | null },
): Promise<{ seq: number; epoch: string }> {
  await waitOpen(ws);
  ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL, ...hello }));
  const msg = await q.next();
  expect(msg["type"]).toBe("caught_up");
  return { seq: msg["seq"] as number, epoch: msg["epoch"] as string };
}

export async function nextUntil(
  q: WsQueue,
  predicate: (msg: Record<string, unknown>) => boolean,
): Promise<Array<Record<string, unknown>>> {
  const seen: Array<Record<string, unknown>> = [];
  for (;;) {
    const msg = await q.next();
    seen.push(msg);
    if (predicate(msg)) return seen;
  }
}

export async function createCollection(
  server: TestServer,
  user: UserSession,
  title: string,
): Promise<{ collectionId: string; titleId: PropertyId; viewId: string }> {
  const res = await apiJson<{
    collection: { id: string };
    properties: Array<{ def: { id: PropertyId; type: string } }>;
    views: Array<{ id: string }>;
  }>(server, {
    method: "POST",
    path: `/api/v1/workspaces/${user.workspaceId}/collections`,
    headers: authHeaders(user, server.origin),
    body: { parent: { type: "team", teamId: user.openTeamId }, inline: false, title },
  });
  expect(res.status).toBe(201);
  const titleProp = res.data.properties.find((p) => p.def.type === "title");
  const view = res.data.views[0];
  if (titleProp === undefined || view === undefined) throw new Error("missing titleProp or view");
  return { collectionId: res.data.collection.id, titleId: titleProp.def.id, viewId: view.id };
}

export async function createRow(
  server: TestServer,
  user: UserSession,
  opts: { collectionId: string; titleId: PropertyId; title: string },
): Promise<string> {
  const res = await apiJson<{ row: { id: string } }>(server, {
    method: "POST",
    path: `/api/v1/workspaces/${user.workspaceId}/collections/${opts.collectionId}/rows`,
    headers: authHeaders(user, server.origin),
    body: {
      props: { [opts.titleId]: [{ text: opts.title }] },
    },
  });
  expect(res.status, JSON.stringify(res.data)).toBe(201);
  return res.data.row.id;
}

export async function createPrivateTeam(user: UserSession, name: string): Promise<string> {
  const db = getTestDb();
  const teamId = randomUUID();
  await db.pool.query(
    `INSERT INTO teams (id, workspace_id, name, visibility, is_default, position, created_by)
     VALUES ($1, $2, $3, 'private', false, $4, $5)`,
    [teamId, user.workspaceId, name, `z${teamId.slice(0, 4)}`, user.userId],
  );
  await db.pool.query(`INSERT INTO team_members (workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, 'owner')`, [
    user.workspaceId,
    teamId,
    user.userId,
  ]);
  return teamId;
}

export async function createPage(
  server: TestServer,
  user: UserSession,
  opts: { teamId: string; parentPageId?: string; title: string },
): Promise<PageId> {
  const res = await apiJson<{ page: { id: PageId } }>(server, {
    method: "POST",
    path: `/api/v1/workspaces/${user.workspaceId}/pages`,
    headers: authHeaders(user, server.origin),
    body: { teamId: opts.teamId, parentPageId: opts.parentPageId ?? null, afterId: null, title: opts.title },
  });
  expect(res.status).toBe(201);
  return res.data.page.id;
}

export function connectCollabAndExpectDenied(server: TestServer, user: UserSession, pageId: string): Promise<string> {
  const qs = new URLSearchParams({ account: "0", user: user.userId, editorSchemaVersion: String(DOC_SCHEMA_VERSION) });
  class CookieWs extends WebSocket {
    constructor(address: string | URL) {
      super(address, { headers: { cookie: user.cookie, origin: server.origin } });
    }
  }
  const socket = new HocuspocusProviderWebsocket({
    url: `${server.wsUrl}/collab?${qs.toString()}`,
    WebSocketPolyfill: CookieWs,
    maxAttempts: 1,
  });
  return new Promise((resolve, reject) => {
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: pageId,
      document: new Y.Doc(),
      token: "none",
      awareness: null,
      onSynced: () => {
        provider.destroy();
        socket.destroy();
        reject(new Error("expected /collab to refuse access"));
      },
      onAuthenticationFailed: ({ reason }) => {
        provider.destroy();
        socket.destroy();
        resolve(reason);
      },
    });
    provider.attach();
  });
}
