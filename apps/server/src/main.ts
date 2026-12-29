import path from "node:path";
import { buildApp } from "./app.ts";
import { createDb } from "./db/client.ts";
import { migrateToHead } from "./db/migrate.ts";
import { loadEnv } from "./env.ts";
import { loggerOptions } from "./http/logging.ts";
import { DEFAULT_WEB_ROOT } from "./http/web.ts";
import { systemClock } from "./ids.ts";
import { firstAccountLink } from "./modules/identity/index.ts";

// Boot: env → pool → migrations (advisory lock, refuses a newer DB) → Fastify → listen.
async function main(): Promise<void> {
  const env = loadEnv();
  const db = createDb(env);
  await migrateToHead(db.pool);
  const app = await buildApp({
    env,
    db,
    logger: loggerOptions(env),
    web: {
      mode: env.webMode,
      webRoot: DEFAULT_WEB_ROOT,
      ...(env.webDistDir === null ? {} : { webDistDir: env.webDistDir }),
      host: env.host,
      hmrPort: env.port + 100,
      // Why per port: slot servers never share (or re-optimize) a deps cache.
      cacheDir: path.join(DEFAULT_WEB_ROOT, "node_modules/.vite", `tn-${env.port}`),
    },
  });

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await db.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());

  // Before listen: a database error here must stop the boot, not a server that already answers
  const setupLink = await firstAccountLink({ env, db, now: systemClock.now });
  await app.listen({ host: env.host, port: env.port });
  if (setupLink !== null) app.log.warn(`No accounts yet. Open this link within one hour to create the first one: ${setupLink}`);
}

main().catch((err: unknown) => {
  // Boot failures only (bad env, DB unreachable, DB newer than code). EnvError lists keys, never values.
  const code = err instanceof Error && "code" in err ? String(err.code) : undefined;
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ level: "fatal", msg: "boot failed", code, err: message }));
  process.exit(1);
});
