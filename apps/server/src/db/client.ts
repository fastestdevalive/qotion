import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Env } from "../env.ts";

export interface Db {
  pool: pg.Pool;
  orm: NodePgDatabase;
  close(): Promise<void>;
}

/** The one `pg` pool of the process (team-notes-coding §8). Everything else borrows from it. */
export function createDb(env: Pick<Env, "databaseUrl" | "dbPoolSize">): Db {
  const pool = new pg.Pool({ connectionString: env.databaseUrl, max: env.dbPoolSize });
  // Why both listeners: a dropped connection (say, Postgres restarts) emits "error" on the client, and on the pool too
  // when the client was idle. Either one without a listener ends the process. Queries still reject for their caller,
  // and the pool opens a new connection when it needs one.
  pool.on("connect", (client) => {
    client.on("error", (err) => {
      console.error(JSON.stringify({ level: "error", msg: "database connection lost", err: err.message }));
    });
  });
  pool.on("error", () => undefined);
  const orm = drizzle({ client: pool });
  let closing: Promise<void> | undefined;
  return {
    pool,
    orm,
    // Why memoised: pg throws if end() is called twice (signal handler + test teardown may both close).
    close: () => (closing ??= pool.end()),
  };
}
