import { SendInviteEmailV1 } from "@tn/core/contracts";
import type { FastifyInstance } from "fastify";
import { composeContent } from "./http/compose-content.ts";
import { composeDeletion } from "./http/compose-deletion.ts";
import { composeMcp } from "./http/compose-mcp.ts";
import { composeMembers } from "./http/compose-members.ts";
import { composeNotifications } from "./http/compose-notifications.ts";
import type { AppDeps, Ports, TestRoutesModule } from "./app-wiring-ports.ts";
import { createPorts } from "./app-wiring-ports.ts";
import { composeWorkspaces, createServices } from "./app-wiring-workspaces.ts";
import type { Db } from "./db/client.ts";
import type { WriteDeps } from "./db/withWrite.ts";
import { migrationsCurrent } from "./db/migration-status.ts";
import type { Env } from "./env.ts";
import { healthPlugin } from "./http/health.ts";
import { buildBase } from "./http/base.ts";
import { metaPlugin } from "./http/meta.ts";
import { ctxPlugin } from "./http/ctx.ts";
import { rateLimitPlugin, type RateLimitPluginOptions } from "./http/rate-limit.ts";
import { inlineScriptHashes, securityPlugin, type SecurityOptions } from "./http/security.ts";
import { readIndexHtml, webPlugin, type WebOptions } from "./http/web.ts";
import { newId, systemClock } from "./ids.ts";
import { createEmailVerificationService, createPasskeyService, createProfileService, createSetupService, getUsersByIds, identityRoutes } from "./modules/identity/index.ts";
import { createBlobStore } from "./infra/blob/index.ts";
import { prepareUserDeletion } from "./http/user-delete-cleanup.ts";
import {
  createInvitationInbox, createInvitationService, createManageService, createPrefsService, createSendInviteEmailHandler,
  hasPendingInviteForEmail, invitationsPlugin, manageWorkspacesPlugin, prefsRoutes, renderInviteEmail,
  revokeUserMcpCredentials, workspacesRoutes, type WorkspaceAccess, type WorkspaceHooks,
} from "./modules/workspaces/index.ts";
import { loadFixtureExport } from "./modules/importer/index.ts";

export type { AppDeps, Ports } from "./app-wiring-ports.ts";
export { composeWorkspaces, createServices, type Services, type ServicesDeps } from "./app-wiring-workspaces.ts";

declare global {
  var __TN_TEST_ROUTES__: boolean | undefined;
}

const BODY_LIMIT_BYTES = 1_048_576;

/**
 * `NODE_ENV=test` and a dev server with test sign-in on (e2e) raise every ceiling (specs sign in many times a
 * minute from one IP); the limiter is never switched off. Test sign-in cannot be on in production (env.ts).
 */
function rateLimitOptions(env: Env): RateLimitPluginOptions {
  if (env.nodeEnv !== "test" && !env.testAuth.enabled) return {};
  return {
    ip: { max: 20_000, windowMs: 60_000 },
    buckets: {
      auth: { max: 1_000, windowMs: 60_000, keyBy: "ip" },
      default: { max: 20_000, windowMs: 60_000, keyBy: "user" },
      // Every e2e page opens `/ws` and `/collab`; the production ceiling (30 a minute per IP) starves a smoke run.
      realtime: { max: 20_000, windowMs: 60_000, keyBy: "ip" },
    },
  };
}

function securityOptions(env: Env, web: WebOptions): SecurityOptions {
  const scriptHashes =
    env.webMode === "prod"
      ? inlineScriptHashes(
          readIndexHtml(web.webDistDir === undefined ? { webRoot: web.webRoot } : { webRoot: web.webRoot, webDistDir: web.webDistDir }),
        )
      : [];
  return {
    appOrigin: new URL(env.appUrl).origin,
    webMode: env.webMode,
    nodeEnv: env.nodeEnv,
    scriptHashes,
    hmr: env.webMode === "dev" && web.hmrPort !== false ? { host: env.host, port: web.hmrPort } : null,
  };
}

/** Test-only routes load through one flag-guarded dynamic import; esbuild drops the branch in the prod bundle. */
async function loadTestRoutes(env: Env): Promise<TestRoutesModule | null> {
  return globalThis.__TN_TEST_ROUTES__ === true && env.testAuth.enabled
    ? await import("./http/test-routes/index.ts")
    : null;
}

/** Owns what it created: a port the caller passed in is left running on close. */
function closeOwnedPorts(app: FastifyInstance, deps: AppDeps, owned: { ports: Ports; jobsStarted: () => boolean }): void {
  const { ports, jobsStarted } = owned;
  app.addHook("onClose", async () => {
    if (jobsStarted()) await ports.jobs.stop();
    if (deps.ports?.bus === undefined) await ports.bus.close();
  });
}

/** Invitations and shared-workspace management: the send-invite-email job, the signup gate, both plugins. */
function composeInvitations(
  deps: AppDeps,
  app: FastifyInstance,
  parts: {
    ports: Ports;
    write: WriteDeps;
    access: WorkspaceAccess;
    hooks: Pick<WorkspaceHooks, "emitAccessChanged">;
  },
): { register: () => Promise<void>; hasPendingInvite: (email: string) => Promise<boolean> } {
  const { env, db } = deps;
  const { ports, write, access, hooks } = parts;
  const log = {
    info: (obj: Record<string, unknown>, msg?: string) => app.log.info(obj, msg),
    warn: (obj: Record<string, unknown>, msg?: string) => app.log.warn(obj, msg),
    error: (obj: Record<string, unknown>, msg?: string) => app.log.error(obj, msg),
  };
  const now = () => new Date();
  const identity = { getUsersByIds };
  const invitations = createInvitationService({
    db,
    write,
    jobs: ports.jobs,
    env: { inviteSecret: env.inviteSecret, appUrl: env.appUrl },
    identity,
    access,
    now,
    newId,
    log,
  });
  const inbox = createInvitationInbox({ db, write, identity, newId, now });
  const manage = createManageService({ orm: db.orm, write, newId, access, hooks });
  const hasPendingInvite = hasPendingInviteForEmail(db, now);
  ports.auth.setSignupGate(hasPendingInvite);
  const register = async (): Promise<void> => {
    await ports.jobs.register({
      name: "send-invite-email",
      schema: SendInviteEmailV1,
      handler: createSendInviteEmailHandler({ service: invitations, mailer: ports.mailer, render: renderInviteEmail, log }),
    });
    await app.register(invitationsPlugin({ service: invitations, access, inbox }));
    await app.register(manageWorkspacesPlugin, { service: manage, access });
  };
  return { register, hasPendingInvite };
}

/** Ready = the database answers and its migrations match this build's journal. */
async function isReady(db: Db): Promise<boolean> {
  await db.pool.query("select 1");
  return migrationsCurrent(db.pool);
}

function buildIdentityOpts(env: Env, db: Db, ports: Ports) {
  const blob = createBlobStore(env);
  return {
    auth: ports.auth,
    profile: createProfileService({ db }),
    passkeys: createPasskeyService({ db, auth: ports.auth }),
    setup: createSetupService({ db, auth: ports.auth, now: systemClock.now }),
    emailVerification: createEmailVerificationService({ db, mailer: env.mailer.kind === "none" ? null : ports.mailer, appUrl: env.appUrl, newId, now: systemClock.now }),
    deleteUser: async (userId: Parameters<typeof prepareUserDeletion>[2]) => {
      const sessionIds = await prepareUserDeletion(db, blob, userId);
      await ports.auth.notifySessionsRevoked(userId, sessionIds);
    },
    onUserBanned: (userId: Parameters<typeof revokeUserMcpCredentials>[1]) => revokeUserMcpCredentials({ orm: db.orm }, userId),
  };
}

async function registerHttp(
  app: FastifyInstance,
  deps: AppDeps,
  parts: { ports: Ports; testMod: TestRoutesModule | null },
): Promise<void> {
  const { ports, testMod } = parts;
  const { env, db } = deps;
  const { service, hooks, write, access } = composeWorkspaces(deps, app.log, ports);
  const prefs = createPrefsService({ pool: db.pool, orm: db.orm });
  const notifications = composeNotifications({ app, env, db, auth: ports.auth, jobs: ports.jobs, bus: ports.bus, mailer: ports.mailer, push: ports.push, write, access, workspaceHooks: hooks,
    docs: { readYDocFlushed: (ctx, pageId) => content.flushedDocs.readYDocFlushed(ctx, pageId) } });
  const content = composeContent({ app, env, db, auth: ports.auth, jobs: ports.jobs, bus: ports.bus, write, access, workspaceHooks: hooks, onBodyDerived: notifications.bodyMentions });
  const { importer } = createServices({ env, db, write, access, workspaces: service, content: { ...content.services, docs: content.docWriter }, comments: notifications.comments });
  const members = composeMembers({ app, db, write, access, hooks });
  const registerMcp = composeMcp({ app, env, db, auth: ports.auth, write, access, workspaces: service, workspaceHooks: hooks, content, comments: notifications.comments, teams: members.teams, teamMembership: members.membership });
  const invites = composeInvitations(deps, app, { ports, write, access, hooks });
  const deletion = composeDeletion({ app, env, db, jobs: ports.jobs, now: systemClock.now });
  await content.registerJobs();
  await notifications.registerJobs();
  await deletion.registerJobs();
  // Stage A first, then the Origin/JSON rule, then account pinning (Decisions 3, 10).
  await app.register(rateLimitPlugin, rateLimitOptions(env));
  await app.register(securityPlugin, securityOptions(env, deps.web));
  await app.register(ctxPlugin, { auth: ports.auth, newId, clock: systemClock });
  await app.register(healthPlugin, { ready: () => isReady(db) });
  await app.register(metaPlugin, { version: env.version, capabilities: ports.auth.capabilities, getAllowSignup: () => ports.auth.getAllowPublicSignup() });
  await app.register(identityRoutes(buildIdentityOpts(env, db, ports)));
  await app.register(workspacesRoutes({ service, access }));
  await app.register(prefsRoutes, { service: prefs });
  await members.register();
  await invites.register();
  await content.registerRoutes();
  await notifications.registerRoutes();
  await registerMcp();
  if (testMod !== null) {
    await app.register(testMod.testRoutes, {
      prefix: "/api/test",
      auth: ports.auth,
      mailer: ports.mailer,
      push: ports.push,
      appUrl: env.appUrl,
      db,
      workspaces: service,
      importer,
      loadFixture: loadFixtureExport,
      access,
      hasPendingInvite: invites.hasPendingInvite,
    });
  }
  // Last, and awaited so its onClose (vite.close) is registered before any caller's hooks. Why not in
  // `buildBase`: Fastify applies a hook only to routes declared after it, so the catch-all must come
  // after the security, rate-limit and ctx hooks or the web shell would be served without CSP.
  await app.register(webPlugin, deps.web);
}

/**
 * Composition root. Returns the instance NOT yet ready(): the test harness registers extra
 * plugins before `ready()`/`listen()`.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { env } = deps;
  const testMod = await loadTestRoutes(env);
  const app = await buildBase({
    logger: deps.logger,
    apiDocs: env.apiDocs,
    production: env.nodeEnv === "production",
    trustProxy: env.trustProxy,
    bodyLimit: BODY_LIMIT_BYTES,
  });
  let jobsStarted = false;
  try {
    const ports = createPorts(deps, app.log, testMod);
    closeOwnedPorts(app, deps, { ports, jobsStarted: () => jobsStarted });
    if (deps.ports?.jobs === undefined) {
      await ports.jobs.start();
      jobsStarted = true;
    }
    await registerHttp(app, deps, { ports, testMod });
  } catch (err) {
    await app.close();
    throw err;
  }
  return app;
}
