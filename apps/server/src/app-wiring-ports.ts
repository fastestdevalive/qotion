import type { Db } from "./db/client.ts";
import type { Env } from "./env.ts";
import type { WebOptions } from "./http/web.ts";
import { newId, systemClock } from "./ids.ts";
import type { Bus } from "./infra/bus/port.ts";
import { createInProcessBus } from "./infra/bus/inprocess.ts";
import { createPgNotifyBus } from "./infra/bus/pg-notify.ts";
import { createPgBossJobs } from "./infra/jobs/pgboss.ts";
import type { Jobs } from "./infra/jobs/port.ts";
import { createMailer } from "./infra/mail/select.ts";
import type { Mailer } from "./infra/mail/port.ts";
import type { Push } from "./infra/push/port.ts";
import { createPush } from "./infra/push/select.ts";
import { createAuth, type Auth } from "./modules/identity/index.ts";

// The infrastructure ports of the composition root: which adapter each env picks, and who closes it.

export type TestRoutesModule = typeof import("./http/test-routes/index.ts");

export interface AppDeps {
  env: Env;
  db: Db;
  logger: boolean | { level: string };
  web: WebOptions;
  /** Replace a port (tests). A port passed in is the caller's: `app.close()` leaves it running. */
  ports?: Partial<{ jobs: Jobs; bus: Bus; mailer: Mailer; push: Push; auth: Auth }>;
}

type PortsLog = Parameters<typeof createMailer>[1]["log"] &
  Parameters<typeof createPush>[1]["log"] & { error: (obj: unknown, msg: string) => void };

export interface Ports {
  jobs: Jobs;
  bus: Bus;
  mailer: Mailer;
  push: Push;
  auth: Auth;
}

export function createPorts(deps: AppDeps, log: PortsLog, testMod: TestRoutesModule | null): Ports {
  const { env, db } = deps;
  const given = deps.ports ?? {};
  return {
    jobs: given.jobs ?? createPgBossJobs({ pool: db.pool, connectionString: env.databaseUrl }),
    bus:
      given.bus ??
      (env.bus === "pg"
        ? createPgNotifyBus({ pool: db.pool, logger: { error: (obj, msg) => log.error(obj, msg) } })
        : createInProcessBus()),
    mailer: given.mailer ?? createMailer(env.mailer, { clock: systemClock, log }),
    push: given.push ?? createPush(env.push, { clock: systemClock, log }),
    auth:
      given.auth ??
      createAuth({
        db,
        appUrl: env.appUrl,
        secret: env.betterAuthSecret,
        isProduction: env.nodeEnv === "production",
        google: env.google,
        signupMode: env.signupMode,
        newId,
        extraPlugins: testMod === null ? [] : [testMod.testAuthPlugin()],
        testAuth: testMod !== null,
        oauth: { enabled: true },
        emailVerificationEnabled: env.mailer.kind !== "none",
      }),
  };
}
