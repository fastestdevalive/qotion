import { randomBytes } from "node:crypto";
import { createDb, type Db } from "../../src/db/client.ts";
import { migrateToHead } from "../../src/db/migrate.ts";
import { loadEnv } from "../../src/env.ts";
import { getTestDb } from "./db.ts";

export interface ScratchDb {
  url: string;
  db: Db;
  drop(): Promise<void>;
}

/** An empty migrated database, for tests that need to be the only writer (e.g. "no users yet") */
export async function createScratchDb(label: string): Promise<ScratchDb> {
  const name = `tn_${label}_${randomBytes(6).toString("hex")}`;
  const url = new URL(loadEnv().databaseUrl);
  url.pathname = `/${name}`;
  await getTestDb().pool.query(`CREATE DATABASE "${name}"`);
  const db = createDb({ databaseUrl: url.toString(), dbPoolSize: 5 });
  await migrateToHead(db.pool);
  return {
    url: url.toString(),
    db,
    async drop() {
      await db.close();
      await getTestDb().pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    },
  };
}
