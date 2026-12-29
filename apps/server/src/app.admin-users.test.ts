import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { createDb, type Db } from "./db/client.ts";
import { migrateToHead } from "./db/migrate.ts";
import { loadEnv, type Env } from "./env.ts";
import { newId, systemClock } from "./ids.ts";
import { firstAccountLink, requestSetupLink } from "./modules/identity/index.ts";
import { session as sessionTable, user as userTable } from "./modules/identity/tables.ts";
import { teams as teamsTable, workspaces as workspacesTable } from "./modules/workspaces/tables.ts";

class CookieJar {
  private readonly map = new Map<string, string>();
  absorb(res: { headers: Record<string, unknown> }): void {
    const raw = res.headers["set-cookie"];
    const lines = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
    for (const line of lines) {
      const pair = String(line).split(";")[0]?.trim() ?? "";
      const idx = pair.indexOf("=");
      if (idx <= 0) continue;
      const name = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      if (val === "" || /max-age=0/i.test(String(line))) this.map.delete(name);
      else this.map.set(name, val);
    }
  }
  header(): string {
    return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  const base = loadEnv();
  return {
    ...base,
    nodeEnv: "test",
    appUrl: "http://localhost:4319",
    betterAuthSecret: "test-secret-that-is-definitely-long-enough-123456",
    signupMode: { kind: "invite-only" },
    mailer: { kind: "memory", smtpUrl: undefined, from: "Qotion <test@example.com>" },
    testAuth: { enabled: false },
    ...overrides,
  };
}

async function req(
  app: FastifyInstance,
  origin: string,
  opts: { method: "GET" | "POST" | "PATCH" | "DELETE"; url: string; jar?: CookieJar; payload?: unknown; pin?: { account: number; userId: string }; bearer?: string },
) {
  const headers: Record<string, string> = {};
  if (opts.jar && opts.jar.header()) headers.cookie = opts.jar.header();
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.method !== "GET") {
    headers.origin = origin;
    headers["content-type"] = "application/json";
  }
  if (opts.pin) {
    headers["x-tn-account"] = String(opts.pin.account);
    headers["x-tn-user"] = opts.pin.userId;
  }
  const res = await app.inject({
    method: opts.method,
    url: opts.url,
    headers,
    ...(opts.method !== "GET" ? { payload: JSON.stringify(opts.payload ?? {}) } : {}),
  });
  opts.jar?.absorb(res);
  return res;
}

describe("Admin roles, Users management, live registration toggle, MCP ban, and safe deletion", () => {
  let db: Db;
  let app: FastifyInstance;
  let env: Env;
  const ORIGIN = "http://localhost:4319";

  beforeAll(async () => {
    env = makeEnv();
    db = createDb(env);
    await migrateToHead(db.pool);
  });

  beforeEach(async () => {
    await db.pool.query(`TRUNCATE TABLE "user", "session", "account", "verification", "passkey", "two_factor", "setup_link", "auth_settings", "workspaces" CASCADE`);
    if (app) await app.close();
    app = await buildApp({ env, db, logger: false, web: { mode: "off", webRoot: "", host: "localhost", hmrPort: false, cacheDir: "" } });
  });

  afterAll(async () => {
    if (app) await app.close();
    await db.close();
  });

  it("enforces admin RBAC, live registration toggle, last-admin guards, MCP ban, and permanently deletes private notes in shared workspaces", async () => {
    // 1. First account via setup link becomes admin
    const firstLink = await firstAccountLink({ env, db, now: systemClock.now });
    const firstToken = new URL(firstLink ?? "").hash.slice(1);
    const adminJar = new CookieJar();
    const setupRes = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/setup/password",
      jar: adminJar,
      payload: { token: firstToken, account: { name: "Ada", email: "ada@example.com" }, password: "AdminPassword!2026" },
    });
    expect(setupRes.statusCode).toBe(200);
    const adminList = await req(app, ORIGIN, { method: "GET", url: "/api/v1/accounts", jar: adminJar });
    const adminId = adminList.json().accounts[0].userId as string;
    expect(adminList.json().accounts[0].role).toBe("admin");
    const adminPin = { account: 0, userId: adminId };

    // 2. Public signup is closed by default
    const closedRes = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/accounts/sign-up",
      payload: { name: "Blocked", email: "blocked@example.com", password: "BlockedPassword!2026" },
    });
    expect(closedRes.statusCode).toBe(403);

    // 3. Live registration toggle opens and closes signup immediately
    const openToggle = await req(app, ORIGIN, {
      method: "PATCH",
      url: "/api/v1/admin/settings/registration",
      jar: adminJar,
      pin: adminPin,
      payload: { allowPublicSignup: true },
    });
    expect(openToggle.statusCode).toBe(200);
    expect((await req(app, ORIGIN, { method: "GET", url: "/api/v1/meta" })).json().capabilities.allowSignup).toBe(true);

    const bobJar = new CookieJar();
    const bobSignUp = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/accounts/sign-up",
      jar: bobJar,
      payload: { name: "Bob", email: "bob@example.com", password: "BobPassword!2026" },
    });
    expect(bobSignUp.statusCode).toBe(201);
    const bobId = bobSignUp.json().user.id as string;
    expect(bobSignUp.json().user.role).toBe("user");
    const bobPin = { account: 0, userId: bobId };

    // Non-admin receives 403 on admin endpoints
    expect((await req(app, ORIGIN, { method: "GET", url: "/api/v1/admin/users", jar: bobJar, pin: bobPin })).statusCode).toBe(403);

    // Close public signup again
    await req(app, ORIGIN, {
      method: "PATCH",
      url: "/api/v1/admin/settings/registration",
      jar: adminJar,
      pin: adminPin,
      payload: { allowPublicSignup: false },
    });
    expect((await req(app, ORIGIN, { method: "GET", url: "/api/v1/meta" })).json().capabilities.allowSignup).toBe(false);

    // 4. Last-admin guards
    expect((await req(app, ORIGIN, { method: "PATCH", url: `/api/v1/admin/users/${adminId}/role`, jar: adminJar, pin: adminPin, payload: { role: "user" } })).statusCode).toBe(409);
    expect((await req(app, ORIGIN, { method: "POST", url: `/api/v1/admin/users/${adminId}/ban`, jar: adminJar, pin: adminPin, payload: {} })).statusCode).toBe(409);

    // 5. Bob creates a PAT in his personal workspace; banning Bob revokes session & blocks PAT on /mcp
    const bobWs = await req(app, ORIGIN, { method: "GET", url: "/api/v1/workspaces", jar: bobJar, pin: bobPin });
    const bobWsId = bobWs.json().workspaces[0].id as string;
    const patRes = await req(app, ORIGIN, {
      method: "POST",
      url: `/api/v1/workspaces/${bobWsId}/api-tokens`,
      jar: bobJar,
      pin: bobPin,
      payload: { name: "Bob PAT", scope: "read_write" },
    });
    expect(patRes.statusCode).toBe(201);
    const bobPat = patRes.json().token as string;

    const banRes = await req(app, ORIGIN, {
      method: "POST",
      url: `/api/v1/admin/users/${bobId}/ban`,
      jar: adminJar,
      pin: adminPin,
      payload: { reason: "Testing ban" },
    });
    expect(banRes.statusCode).toBe(200);
    expect((await req(app, ORIGIN, { method: "GET", url: "/api/v1/workspaces", jar: bobJar, pin: bobPin })).statusCode).toBe(401);
    expect((await req(app, ORIGIN, { method: "POST", url: "/mcp", bearer: bobPat, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).statusCode).toBe(401);

    // 5b. adminCreateUser leaves zero phantom sessions for the newly created user
    const createdByAdmin = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/admin/users",
      jar: adminJar,
      pin: adminPin,
      payload: { name: "Carol", email: "carol@example.com", password: "CarolPassword!2026", role: "user" },
    });
    expect(createdByAdmin.statusCode).toBe(201);
    const carolId = createdByAdmin.json().id as string;
    expect(await db.orm.select().from(sessionTable).where(eq(sessionTable.userId, carolId))).toHaveLength(0);

    // 5c. Banned user cannot consume a recovery setup link
    await req(app, ORIGIN, { method: "POST", url: `/api/v1/admin/users/${carolId}/ban`, jar: adminJar, pin: adminPin, payload: {} });
    const carolRecovery = await requestSetupLink({ env, db, now: systemClock.now }, "carol@example.com");
    const carolToken = new URL(carolRecovery).hash.slice(1);
    const bannedSetup = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/setup/password",
      payload: { token: carolToken, password: "NewCarolPassword!2026" },
    });
    expect(bannedSetup.statusCode).toBe(403);
    expect(await db.orm.select().from(sessionTable).where(eq(sessionTable.userId, carolId))).toHaveLength(0);
    await req(app, ORIGIN, { method: "DELETE", url: `/api/v1/admin/users/${carolId}`, jar: adminJar, pin: adminPin, payload: {} });

    await req(app, ORIGIN, { method: "POST", url: `/api/v1/admin/users/${bobId}/unban`, jar: adminJar, pin: adminPin, payload: {} });

    // 6. Create shared workspace owned by Ada with Bob as member + Bob's Private team & private page
    const sharedWs = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/workspaces",
      jar: adminJar,
      pin: adminPin,
      payload: { name: "Shared Co" },
    });
    expect(sharedWs.statusCode).toBe(201);
    const sharedWsId = sharedWs.json().workspace.id as string;
    const bobPrivateTeamId = newId();
    await db.orm.insert(teamsTable).values({
      id: bobPrivateTeamId,
      workspaceId: sharedWsId,
      name: "Bob Private",
      visibility: "closed",
      kind: "personal",
      ownerUserId: bobId,
      isDefault: false,
      position: "z",
      createdBy: bobId,
    });
    const secretPageId = newId();
    await db.pool.query(
      `INSERT INTO pages (id, workspace_id, team_id, parent_type, title, position, created_by, updated_by) VALUES ($1, $2, $3, 'team', $4, 'a', $5, $5)`,
      [secretPageId, sharedWsId, bobPrivateTeamId, "Bob Secret Diary", bobId],
    );

    // 7. Deleting Ada (sole owner of active shared workspace) fails with 409 LAST_OWNER
    // First promote Bob to admin so Ada isn't blocked by LAST_ADMIN
    await req(app, ORIGIN, { method: "PATCH", url: `/api/v1/admin/users/${bobId}/role`, jar: adminJar, pin: adminPin, payload: { role: "admin" } });
    const bobSignIn = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/accounts/sign-in",
      jar: bobJar,
      payload: { email: "bob@example.com", password: "BobPassword!2026" },
    });
    expect(bobSignIn.statusCode).toBe(200);
    const delLastOwner = await req(app, ORIGIN, { method: "DELETE", url: `/api/v1/admin/users/${adminId}`, jar: bobJar, pin: bobPin, payload: {} });
    expect(delLastOwner.statusCode).toBe(409);
    expect(delLastOwner.json().error.code).toBe("LAST_OWNER");

    // 8. Deleting Bob permanently deletes his personal workspace, Private team, and private page (never exposing it!)
    const delBob = await req(app, ORIGIN, { method: "DELETE", url: `/api/v1/admin/users/${bobId}`, jar: adminJar, pin: adminPin, payload: {} });
    expect(delBob.statusCode).toBe(204);

    expect(await db.orm.select().from(userTable).where(eq(userTable.id, bobId))).toHaveLength(0);
    expect(await db.orm.select().from(workspacesTable).where(eq(workspacesTable.id, bobWsId))).toHaveLength(0);
    expect(await db.orm.select().from(teamsTable).where(eq(teamsTable.id, bobPrivateTeamId))).toHaveLength(0);
    expect((await db.pool.query(`SELECT id FROM pages WHERE id = $1`, [secretPageId])).rows).toHaveLength(0);
    // Shared workspace still exists
    expect(await db.orm.select().from(workspacesTable).where(eq(workspacesTable.id, sharedWsId))).toHaveLength(1);
  });
});
