import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { buildTestApp } from "../../test/harness/app.ts";
import { closeTestDb, getTestDb } from "../../test/harness/db.ts";
import { TEST_SECRET_ENV } from "../../test/harness/test-env.ts";
import type { WriteDeps } from "../db/withWrite.ts";
import { loadEnv } from "../env.ts";
import { newId, systemClock } from "../ids.ts";
import { createAuth } from "../infra/auth/instance.ts";
import { createInProcessBus } from "../infra/bus/inprocess.ts";
import type { Jobs } from "../infra/jobs/port.ts";
import { createMailer } from "../infra/mail/select.ts";
import { createPush } from "../infra/push/select.ts";
import { createWorkspaceAccess, createWorkspaceHooks, createWorkspaceService } from "../modules/workspaces/index.ts";
import { composeContent } from "./compose-content.ts";
import { composeMcp } from "./compose-mcp.ts";
import { composeNotifications } from "./compose-notifications.ts";
import { metaPlugin } from "./meta.ts";

const db = getTestDb();
const apps: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
});

afterAll(closeTestDb);

async function makeComposedApp(appUrl: string) {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const env = { ...loadEnv(), appUrl };
  const auth = createAuth({
    db,
    appUrl,
    secret: TEST_SECRET_ENV.BETTER_AUTH_SECRET,
    isProduction: false,
    google: null,
    signupMode: { kind: "open" },
    newId,
    testAuth: false,
    oauth: { enabled: true },
  });
  const bus = createInProcessBus();
  const jobs: Jobs = {
    enqueue: async () => undefined,
    register: async () => undefined,
    schedule: async () => undefined,
    start: async () => undefined,
    stop: async () => undefined,
  };
  const write: WriteDeps = { pool: db.pool, jobs, bus, newId, afterActivity: [] };
  const access = createWorkspaceAccess({ orm: db.orm });
  const workspaceHooks = createWorkspaceHooks({
    ensurePersonalWorkspace: async () => null,
    reportError: () => undefined,
  });
  const workspaces = createWorkspaceService({
    orm: db.orm,
    pool: db.pool,
    write,
    hooks: workspaceHooks,
    users: { getUsersByIds: async () => [] },
    clock: systemClock,
    newId,
  });

  const app = await buildTestApp({
    plugins: [
      {
        plugin: async (instance) => {
          const mailer = createMailer({ kind: "none", smtpUrl: undefined, from: "test@example.invalid" }, { clock: systemClock, log: instance.log });
          const push = createPush({ kind: "none" }, { clock: systemClock, log: instance.log });
          const notifications = composeNotifications({ app: instance, env, db, auth, jobs, bus, mailer, push, write, access, workspaceHooks, docs: { readYDocFlushed: async () => null } });
          const content = composeContent({
            app: instance,
            env,
            db,
            auth,
            jobs,
            bus,
            write,
            access,
            workspaceHooks,
            onBodyDerived: notifications.bodyMentions,
            lockComments: notifications.lockComments,
          });
          await instance.register(metaPlugin, { version: env.version, capabilities: auth.capabilities });
          const registerMcp = composeMcp({
            app: instance,
            env,
            db,
            auth,
            write,
            access,
            workspaces,
            workspaceHooks,
            content,
            comments: notifications.comments,
          });
          await registerMcp();
        },
      },
    ],
  });
  apps.push(app);
  return app;
}

describe("composeMcp with tailnet vs loopback/https APP_URL", () => {
  it("skips mounting MCP/OAuth routes and reports capabilities.mcp=false for http://100.64.0.1:4340 in dev", async () => {
    const app = await makeComposedApp("http://100.64.0.1:4340");

    const meta = await app.inject({ method: "GET", url: "/api/v1/meta" });
    expect(meta.statusCode).toBe(200);
    expect(meta.json()).toMatchObject({ capabilities: { mcp: false } });

    const mcpRes = await app.inject({ method: "POST", url: "/mcp" });
    expect(mcpRes.statusCode).toBe(404);

    const wellKnown = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource" });
    expect(wellKnown.statusCode).toBe(404);

    // Page activity is not part of MCP: it is routed and guarded, not missing.
    const activity = await app.inject({ method: "GET", url: `/api/v1/workspaces/${newId()}/pages/${newId()}/activity` });
    // This harness has no account pinning, so the route's own guard answers; the signed-in read is app.activity-mcp-off.test.ts.
    expect(activity.json()).toMatchObject({ error: { code: "ACCOUNT_REQUIRED" } });
  });

  it("mounts MCP/OAuth routes and reports capabilities.mcp=true for http://localhost:4319", async () => {
    const app = await makeComposedApp("http://localhost:4319");

    const meta = await app.inject({ method: "GET", url: "/api/v1/meta" });
    expect(meta.statusCode).toBe(200);
    expect(meta.json()).toMatchObject({ capabilities: { mcp: true } });

    const mcpRes = await app.inject({ method: "POST", url: "/mcp" });
    expect(mcpRes.statusCode).not.toBe(404);

    const wellKnown = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource" });
    expect(wellKnown.statusCode).toBe(200);
  });

  it("mounts MCP/OAuth routes and reports capabilities.mcp=true for https://notes.example.com", async () => {
    const app = await makeComposedApp("https://notes.example.com");

    const meta = await app.inject({ method: "GET", url: "/api/v1/meta" });
    expect(meta.statusCode).toBe(200);
    expect(meta.json()).toMatchObject({ capabilities: { mcp: true } });

    const wellKnown = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource" });
    expect(wellKnown.statusCode).toBe(200);
  });
});
