import { parseArgs } from "node:util";
import { createDb } from "../db/client.ts";
import { loadEnv } from "../env.ts";
import { systemClock } from "../ids.ts";
import { requestSetupLink } from "../modules/identity/index.ts";

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { email: { type: "string" } } });
  const env = loadEnv();
  const db = createDb(env);
  try {
    const link = await requestSetupLink({ env, db, now: systemClock.now }, values.email);
    process.stdout.write(`Open this link within one hour. It works once:\n${link}\n`);
  } finally {
    await db.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
