import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.ts";
import type { WriteDeps } from "../db/withWrite.ts";
import type { Env } from "../env.ts";
import { newId } from "../ids.ts";
import type { Auth } from "../infra/auth/port.ts";
import { createMcpServices } from "../mcp/services.ts";
import { tools } from "../mcp/tools/index.ts";
import type { McpAuthPort } from "../mcp/ports.ts";
import { createBlobStore } from "../infra/blob/index.ts";
import { createSafeFetch } from "../infra/fetch/safe.ts";
import { createPageActivityService, createPagesPort, locate, pageActivityRoutes } from "../modules/content/index.ts";
import { createRemoteStores } from "../modules/files/index.ts";
import { listCommentQuotes, listPageCommentIds } from "../modules/comments/index.ts";
import type { composeContent } from "./compose-content.ts";
import { findUserByEmail, getUsersByIds } from "../modules/identity/index.ts";
import {
  apiTokenRoutes,
  createApiTokenAuth,
  createApiTokenService,
  createGrantAuth,
  createGrantService,
  createMemberDirectory,
  grantRoutes,
  type WorkspaceAccess,
  type WorkspaceHooks,
  type WorkspaceService,
} from "../modules/workspaces/index.ts";
import { mcpPlugin } from "./mcp-routes.ts";
import { oauthRoutes } from "./oauth-routes.ts";
import { oauthWellKnownPlugin } from "./oauth-well-known.ts";

export type McpComposeInput = {
  app: FastifyInstance;
  env: Env;
  db: Db;
  auth: Auth;
  write: WriteDeps;
  access: WorkspaceAccess;
  workspaces: WorkspaceService;
  workspaceHooks: Pick<WorkspaceHooks, "onAccessChanged">;
  content: Pick<ReturnType<typeof composeContent>, "services" | "flushedDocs">;
  comments: NonNullable<Parameters<typeof createMcpServices>[0]["comments"]>;
  teams?: Parameters<typeof createMcpServices>[0]["teams"];
  teamMembership?: Parameters<typeof createMcpServices>[0]["teamMembership"];
};

const PAT_CLIENT_PREFIX = "pat:";

/** The page activity feed's two reads of the comments module. */
function activityCommentPorts({ db, content }: McpComposeInput) {
  type Ports = Pick<Parameters<typeof createPageActivityService>[0], "pageCommentIds" | "commentQuotes">;
  const ports: Ports = {
    pageCommentIds: (workspaceId, pageId) => listPageCommentIds(db, { workspaceId, pageId }),
    commentQuotes: (ctx, pageId, commentIds) => {
      const readDoc = () => content.flushedDocs.readYDocFlushed(ctx, pageId);
      return listCommentQuotes(db, { workspaceId: ctx.workspaceId, commentIds, readDoc });
    },
  };
  return ports;
}

/** Page activity is part of the app, not of MCP: it is served with or without OAuth. */
function activityRegistrar(input: McpComposeInput, apiTokens: ReturnType<typeof createApiTokenAuth>): () => Promise<void> {
  const { app, db, auth, access, content } = input;
  const activity = createPageActivityService({
    db,
    pages: { pageFacts: content.services.pageFacts },
    getUsersByIds: (_db, ids) => getUsersByIds(db, ids),
    clientNames: async (ids) => {
      const patIds = ids.filter((id) => id.startsWith(PAT_CLIENT_PREFIX));
      const [oauthNames, patNames] = await Promise.all([
        auth.oauth?.clientNames(ids.filter((id) => !id.startsWith(PAT_CLIENT_PREFIX))) ?? new Map<string, string>(),
        apiTokens.names(patIds.map((id) => id.slice(PAT_CLIENT_PREFIX.length))),
      ]);
      return new Map([...oauthNames, ...[...patNames].map(([id, name]) => [`${PAT_CLIENT_PREFIX}${id}`, name] as const)]);
    },
    ...activityCommentPorts(input),
  });
  return async () => {
    await app.register(pageActivityRoutes, { activity, access });
  };
}

/** Agent images and attachments by URL: downloaded through the SSRF-guarded fetch and stored like uploads (ADR 0011, 0014). */
function remoteStores({ app, env, db, write, access }: McpComposeInput, now: () => Date) {
  const pages = createPagesPort(db);
  const fetch = createSafeFetch({ userAgent: "Qotion-mcp-files" });
  const stores = createRemoteStores({ db, write, blob: createBlobStore(env), pages, access, env, now, newId, fetch, log: app.log });
  return { store: stores.image.store, file: stores.file.store };
}

function makeMcpAuthPort(
  deps: { auth: Auth; oauth: NonNullable<Auth["oauth"]>; apiTokenAuth: ReturnType<typeof createApiTokenAuth>; grantAuth: ReturnType<typeof createGrantAuth>; db: Db },
): McpAuthPort {
  const { auth, oauth, apiTokenAuth, grantAuth, db } = deps;
  return {
    verifyAccessToken: async (token) => {
      const claims = await oauth.verifyAccessToken(token);
      return claims === null || (await auth.isUserBanned(claims.userId)) ? null : claims;
    },
    verifyApiToken: async (token) => {
      const verified = await apiTokenAuth.verify(token);
      return verified === null || (await auth.isUserBanned(verified.userId)) ? null : verified;
    },
    grantedWorkspaces: grantAuth.grantedWorkspaces,
    memberSince: grantAuth.memberSince,
    locate: (id) => locate(db.orm, id),
  };
}

/**
 * OAuth + MCP composition: grants, API tokens, the member directory, page activity, the OAuth routes and `/mcp`.
 * Returns the registrar `app.ts` awaits after the security and ctx hooks (routes declared earlier would skip them).
 */
export function composeMcp(input: McpComposeInput): () => Promise<void> {
  const { app, env, db, auth, write, access, workspaceHooks, content } = input;
  const oauth = auth.oauth;
  const now = (): Date => new Date();
  const users = (ids: Parameters<typeof getUsersByIds>[1]) => getUsersByIds(db, ids);
  const apiTokenAuth = createApiTokenAuth({ db, write, now, newId, workspaces: access });
  const registerActivity = activityRegistrar(input, apiTokenAuth);
  if (oauth === undefined) return registerActivity;
  const grants = createGrantService({ db, oauth, access, now, newId });
  const grantAuth = createGrantAuth({ db, oauth, now });
  const apiTokens = createApiTokenService({ db, write, access, now, newId });
  const directory = createMemberDirectory({ db, access, getUsersByIds: users });
  oauth.setConsentResolver(grantAuth.activeConsentId);
  workspaceHooks.onAccessChanged(({ userId, workspaceId }) => grantAuth.onAccessChanged(userId, workspaceId));
  workspaceHooks.onAccessChanged((event) => apiTokenAuth.onAccessChanged(event));
  const port = makeMcpAuthPort({ auth, oauth, apiTokenAuth, grantAuth, db });
  const { pages, search, collections, properties, rows, views, docWriter, pageMarkdown } = content.services;
  const remote = remoteStores(input, now);
  const services = createMcpServices({
    newId,
    onShowError: (err) => app.log.warn({ err }, "new property not added to views"),
    userIdByEmail: async (email) => {
      const found = await findUserByEmail(db, email);
      return found === null ? null : found.id;
    },
    workspaces: input.workspaces,
    directory,
    search,
    pages,
    pageMarkdown,
    collections,
    rows,
    properties,
    views,
    docWriter,
    remoteImages: { store: remote.store },
    remoteFiles: { store: remote.file },
    comments: input.comments, docs: content.flushedDocs, teams: input.teams, teamMembership: input.teamMembership,
  });

  return async () => {
    await app.register(oauthWellKnownPlugin, { auth, appUrl: env.appUrl });
    await app.register(oauthRoutes, { auth, appUrl: env.appUrl });
    await app.register(grantRoutes({ service: grants, activeSessionUser: (headers) => oauth.activeSessionUserId(headers) }));
    await app.register(apiTokenRoutes({ service: apiTokens, access }));
    await registerActivity();
    await app.register(mcpPlugin, { port, services, tools, appUrl: env.appUrl, now, newId });
  };
}
