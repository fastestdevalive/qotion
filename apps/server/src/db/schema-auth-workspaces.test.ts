import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { closeTestDb, getTestDb } from "../../test/harness/db.ts";

const EXPECTED_TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "jwks",
  "passkey",
  "setup_link",
  "oauth_client",
  "oauth_resource",
  "oauth_client_resource",
  "oauth_refresh_token",
  "oauth_access_token",
  "oauth_consent",
  "oauth_client_assertion",
  "workspaces",
  "workspace_members",
  "teams",
  "team_members",
  "user_prefs",
  "activity",
  "workspace_counters",
  "install_meta",
] as const;

function pgCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const code = Reflect.get(err, "code");
  if (typeof code === "string") return code;
  const cause = Reflect.get(err, "cause");
  if (typeof cause === "object" && cause !== null) {
    const causeCode = Reflect.get(cause, "code");
    if (typeof causeCode === "string") return causeCode;
  }
  return undefined;
}

function pgConstraint(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const constraint = Reflect.get(err, "constraint");
  if (typeof constraint === "string") return constraint;
  const cause = Reflect.get(err, "cause");
  if (typeof cause === "object" && cause !== null) {
    const causeConstraint = Reflect.get(cause, "constraint");
    if (typeof causeConstraint === "string") return causeConstraint;
  }
  return undefined;
}

async function seedUser(id: string): Promise<void> {
  await getTestDb().pool.query(
    `INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, true)`,
    [id, "Test User", `${id}@test.local`],
  );
}

async function seedWorkspace(opts: {
  id: string;
  slug: string;
  kind: "personal" | "shared";
  ownerId: string;
}): Promise<void> {
  await getTestDb().pool.query(
    `INSERT INTO workspaces (id, slug, name, kind, created_by) VALUES ($1, $2, $3, $4, $5)`,
    [opts.id, opts.slug, `WS ${opts.slug}`, opts.kind, opts.ownerId],
  );
}

describe("m2 schema and constraints", () => {
  afterAll(async () => {
    await closeTestDb();
  });

  it("creates all 22 expected tables including the three extra OAuth tables", async () => {
    const res = await getTestDb().pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const names = new Set(res.rows.map((r) => r.table_name));
    for (const table of EXPECTED_TABLES) {
      expect(names.has(table), `missing table ${table}`).toBe(true);
    }
  });

  it("uses text for user.id", async () => {
    const res = await getTestDb().pool.query<{ data_type: string }>(
      `SELECT data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'user' AND column_name = 'id'`,
    );
    expect(res.rows[0]?.data_type).toBe("text");
  });

  it("seeds install_meta with a single singleton row", async () => {
    const res = await getTestDb().pool.query<{ id: number; epoch: string }>(
      `SELECT id, epoch FROM install_meta`,
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]?.id).toBe(1);
    expect(res.rows[0]?.epoch.length).toBeGreaterThan(0);
  });

  it("rejects a second personal workspace for the same user with 23505 on workspaces_personal_uq", async () => {
    const userId = randomUUID();
    await seedUser(userId);
    await seedWorkspace({ id: randomUUID(), slug: `p1-${userId.slice(0, 8)}`, kind: "personal", ownerId: userId });

    const err = await seedWorkspace({
      id: randomUUID(),
      slug: `p2-${userId.slice(0, 8)}`,
      kind: "personal",
      ownerId: userId,
    }).catch((e: unknown) => e);
    expect(pgCode(err)).toBe("23505");
    expect(pgConstraint(err)).toBe("workspaces_personal_uq");
  });

  it("rejects team_members referencing a team from another workspace (FK violation)", async () => {
    const pool = getTestDb().pool;
    const userId = randomUUID();
    const wsA = randomUUID();
    const wsB = randomUUID();
    const teamB = randomUUID();
    await seedUser(userId);
    await seedWorkspace({ id: wsA, slug: `wsa-${wsA.slice(0, 8)}`, kind: "shared", ownerId: userId });
    await seedWorkspace({ id: wsB, slug: `wsb-${wsB.slice(0, 8)}`, kind: "shared", ownerId: userId });
    await pool.query(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [
      wsA,
      userId,
    ]);
    await pool.query(
      `INSERT INTO teams (id, workspace_id, name, visibility, position, created_by)
       VALUES ($1, $2, 'General', 'open', 'a0', $3)`,
      [teamB, wsB, userId],
    );

    const err = await pool
      .query(`INSERT INTO team_members (workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, 'member')`, [
        wsA,
        teamB,
        userId,
      ])
      .catch((e: unknown) => e);
    expect(pgCode(err)).toBe("23503");
    expect(pgConstraint(err)).toBe("team_members_team_fk");
  });

  it("enforces activity idempotency unique constraint and actor_kind check with nullable team_id/event", async () => {
    const pool = getTestDb().pool;
    const userId = randomUUID();
    const wsId = randomUUID();
    await seedUser(userId);
    await seedWorkspace({ id: wsId, slug: `act-${wsId.slice(0, 8)}`, kind: "shared", ownerId: userId });

    await pool.query(
      `INSERT INTO activity (id, seq, workspace_id, team_id, actor_id, actor_kind, client_mutation_id, verb, target_type, target_id, event, request_id)
       VALUES ($1, 1, $2, NULL, 'system', 'system', 'mut-1', 'workspace.seed', 'workspace', $2, NULL, 'req-1')`,
      [randomUUID(), wsId],
    );

    const dupErr = await pool
      .query(
        `INSERT INTO activity (id, seq, workspace_id, actor_id, actor_kind, client_mutation_id, verb, target_type, target_id, request_id)
         VALUES ($1, 2, $2, 'system', 'system', 'mut-1', 'workspace.seed', 'workspace', $2, 'req-2')`,
        [randomUUID(), wsId],
      )
      .catch((e: unknown) => e);
    expect(pgCode(dupErr)).toBe("23505");
    expect(pgConstraint(dupErr)).toBe("activity_idempotency_uq");

    const botErr = await pool
      .query(
        `INSERT INTO activity (id, seq, workspace_id, actor_id, actor_kind, client_mutation_id, verb, target_type, target_id, request_id)
         VALUES ($1, 3, $2, 'bot-1', 'bot', 'mut-2', 'workspace.seed', 'workspace', $2, 'req-3')`,
        [randomUUID(), wsId],
      )
      .catch((e: unknown) => e);
    expect(pgCode(botErr)).toBe("23514");
    expect(pgConstraint(botErr)).toBe("activity_actor_kind_chk");
  });

  it("ties activity.actor_id 'system' and actor_kind 'system' together (23514 either way)", async () => {
    const pool = getTestDb().pool;
    const userId = randomUUID();
    const wsId = randomUUID();
    await seedUser(userId);
    await seedWorkspace({ id: wsId, slug: `chk-${wsId.slice(0, 8)}`, kind: "shared", ownerId: userId });
    const insert = (seq: number, actorId: string, kind: string) =>
      pool
        .query(
          `INSERT INTO activity (id, seq, workspace_id, actor_id, actor_kind, client_mutation_id, verb, target_type, target_id, request_id)
           VALUES ($1, $2, $3, $4, $5, $6, 'v', 'workspace', $3, 'req')`,
          [randomUUID(), seq, wsId, actorId, kind, randomUUID()],
        )
        .catch((e: unknown) => e);
    for (const err of [await insert(1, "system", "user"), await insert(2, userId, "system")]) {
      expect(pgCode(err)).toBe("23514");
      expect(pgConstraint(err)).toBe("activity_actor_system_chk");
    }
    expect(await insert(3, userId, "user")).toMatchObject({ rowCount: 1 });
  });

  async function seedTeamWorkspace(): Promise<{ owner: string; ws: string; team: string }> {
    const pool = getTestDb().pool;
    const owner = randomUUID();
    const ws = randomUUID();
    const team = randomUUID();
    await seedUser(owner);
    await seedWorkspace({ id: ws, slug: `tw-${ws.slice(0, 8)}`, kind: "shared", ownerId: owner });
    await pool.query(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, owner]);
    await pool.query(
      `INSERT INTO teams (id, workspace_id, name, visibility, is_default, position, created_by)
       VALUES ($1, $2, 'General', 'open', true, 'a0', $3)`,
      [team, ws, owner],
    );
    return { owner, ws, team };
  }

  it("rejects team_members for a user who is not a workspace member (team_members_member_fk)", async () => {
    const pool = getTestDb().pool;
    const { ws, team } = await seedTeamWorkspace();
    const outsider = randomUUID();
    await seedUser(outsider);
    const err = await pool
      .query(`INSERT INTO team_members (workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, 'member')`, [
        ws,
        team,
        outsider,
      ])
      .catch((e: unknown) => e);
    expect(pgCode(err)).toBe("23503");
    expect(pgConstraint(err)).toBe("team_members_member_fk");
  });

  it("removing a workspace member cascades to that user's team_members rows", async () => {
    const pool = getTestDb().pool;
    const { ws, team } = await seedTeamWorkspace();
    const member = randomUUID();
    await seedUser(member);
    await pool.query(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, [ws, member]);
    await pool.query(`INSERT INTO team_members (workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, 'member')`, [
      ws,
      team,
      member,
    ]);
    await pool.query(`DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [ws, member]);
    const left = await pool.query(`SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2`, [team, member]);
    expect(left.rowCount).toBe(0);
  });

  it("allows one default team per workspace (teams_default_uq)", async () => {
    const { ws, owner } = await seedTeamWorkspace();
    const err = await getTestDb()
      .pool.query(
        `INSERT INTO teams (id, workspace_id, name, visibility, is_default, position, created_by)
         VALUES ($1, $2, 'Second', 'open', true, 'a1', $3)`,
        [randomUUID(), ws, owner],
      )
      .catch((e: unknown) => e);
    expect(pgCode(err)).toBe("23505");
    expect(pgConstraint(err)).toBe("teams_default_uq");
  });

  it("collates teams.position bytewise (C)", async () => {
    const res = await getTestDb().pool.query<{ collation_name: string | null }>(
      `SELECT collation_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'teams' AND column_name = 'position'`,
    );
    expect(res.rows[0]?.collation_name).toBe("C");
  });

  it("rejects a malformed workspace slug (workspaces_slug_chk)", async () => {
    const userId = randomUUID();
    await seedUser(userId);
    const err = await seedWorkspace({ id: randomUUID(), slug: "Bad Slug", kind: "shared", ownerId: userId }).catch(
      (e: unknown) => e,
    );
    expect(pgCode(err)).toBe("23514");
    expect(pgConstraint(err)).toBe("workspaces_slug_chk");
  });

  it("stores Better Auth instants as timestamptz, whatever the session time zone", async () => {
    const res = await getTestDb().pool.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type LIKE 'timestamp%'
         AND table_name NOT IN ('__drizzle_migrations')`,
    );
    const zoneless = res.rows.filter((r) => r.data_type !== "timestamp with time zone");
    expect(zoneless).toEqual([]);
    expect(res.rows.some((r) => r.table_name === "session" && r.column_name === "created_at")).toBe(true);
  });
});
