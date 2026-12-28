import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeTestDb, getTestDb } from "../../test/harness/db.ts";
import { createDb, type Db } from "./client.ts";

const LOST = expect.stringContaining("database connection lost");

describe("createDb when Postgres drops a connection", () => {
  let db: Db;
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const databaseUrl = getTestDb().pool.options.connectionString;
    if (databaseUrl === undefined) throw new Error("test database has no connection string");
    db = createDb({ databaseUrl, dbPoolSize: 1 });
  });
  afterEach(async () => {
    await db.close();
    vi.restoreAllMocks();
  });
  afterAll(closeTestDb);

  const terminate = (pid: number | undefined) => getTestDb().pool.query("select pg_terminate_backend($1)", [pid]);
  const expectReconnect = () => expect(db.pool.query("select 1 as ok")).resolves.toMatchObject({ rows: [{ ok: 1 }] });

  it("survives losing an idle connection", async () => {
    const { rows } = await db.pool.query<{ pid: number }>("select pg_backend_pid() as pid");
    await terminate(rows[0]?.pid);
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith(LOST));
    await expectReconnect();
  });

  it("survives losing a connection that is checked out, as in a transaction", async () => {
    const client = await db.pool.connect();
    const { rows } = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
    await terminate(rows[0]?.pid);
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith(LOST));
    await expect(client.query("select 1")).rejects.toThrow();
    client.release(true);
    await expectReconnect();
  });
});
