import { z } from "zod";
import type pg from "pg";
import { PgBoss, type JobResult, type SendOptions } from "pg-boss";
import pgbossPkg from "pg-boss/package.json" with { type: "json" };
import type { WriteTx } from "../../db/tx.ts";
import type { JobPayload, Jobs, JobSpec } from "./port.ts";

const PgbossPkgSchema = z.object({ pgboss: z.object({ schema: z.number().int() }) });
const EXPECTED_PGBOSS_SCHEMA = PgbossPkgSchema.parse(pgbossPkg).pgboss.schema;
const SCHEMA_IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
// pg-boss only bursts on a full batch of 2 or more; a short fetch goes back to the 2 s poll.
const BURST_BATCH_SIZE = 5;

export type PgBossJobsOptions = {
  pool?: pg.Pool;
  connectionString: string;
  schema?: string;
  /**
   * Run background consumers (`boss.work`, 2 s poll) for registered queues. Default true. Tests pass
   * false so that only `runQueuedJobs` consumes: handler runs are then deterministic, with no race
   * between the poller and the inline drain.
   */
  workers?: boolean;
};

class JobPayloadError extends Error {
  constructor(name: string, cause: z.ZodError) {
    super(`Invalid payload for job "${name}": ${cause.message}`);
    this.name = "JobPayloadError";
  }
}

type RegisteredJob = {
  retryLimit: number | undefined;
  concurrency: number;
  burst: boolean;
  parseAndRun: (raw: unknown, meta: { jobId: string }) => Promise<void>;
};

const drainHandlers = new WeakMap<Jobs, (names: readonly string[]) => Promise<number>>();

/** Test-harness hook: fetch and execute queued jobs inline until empty. */
export async function runPgBossQueuedJobs(jobs: Jobs, names: readonly string[]): Promise<number> {
  const drain = drainHandlers.get(jobs);
  if (!drain) {
    throw new Error("runQueuedJobs requires a Jobs instance created by createPgBossJobs");
  }
  return drain(names);
}

/** Runs one job of a burst batch, so that its failure does not fail its neighbours. */
async function jobResult(entry: RegisteredJob, job: { id: string; data: unknown }): Promise<JobResult> {
  try {
    await entry.parseAndRun(job.data, { jobId: job.id });
    return { id: job.id, status: "completed" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { id: job.id, status: "failed", output: { message } };
  }
}

/** pg-boss keeps the error of a failed job for days: a query error lists its values, which can be page text */
function jobFailure(err: unknown): unknown {
  const root = err instanceof Error && "query" in err ? err.cause : err;
  return root instanceof Error && (root !== err || "detail" in root) ? new Error(root.message) : err;
}

async function startConsumer(boss: PgBoss, name: string, entry: RegisteredJob): Promise<void> {
  const localConcurrency = entry.concurrency;
  if (!entry.burst) {
    await boss.work(name, { localConcurrency }, async (batch) => {
      for (const job of batch) {
        await entry.parseAndRun(job.data, { jobId: job.id });
      }
    });
    return;
  }
  const options = { localConcurrency, batchSize: BURST_BATCH_SIZE, burstWhenBatchFull: true, perJobResults: true } as const;
  await boss.work(name, options, async (batch) => {
    const results: JobResult[] = [];
    for (const job of batch) results.push(await jobResult(entry, job));
    return results;
  });
}

function isPgCode(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && err.code === code;
}

async function assertSchemaNotNewer(pool: pg.Pool | undefined, schema: string): Promise<void> {
  if (!pool) return;
  if (!SCHEMA_IDENT.test(schema)) {
    throw new Error(`Invalid pg-boss schema "${schema}"`);
  }
  try {
    const res = await pool.query<{ version: number }>(`SELECT version FROM "${schema}".version LIMIT 1`);
    const version = res.rows[0]?.version;
    if (typeof version === "number" && version > EXPECTED_PGBOSS_SCHEMA) {
      throw new Error("PGBOSS_SCHEMA_NEWER");
    }
  } catch (err) {
    if (isPgCode(err, "42P01") || isPgCode(err, "3F000")) return;
    throw err;
  }
}

function buildSendOptions(
  tx: WriteTx,
  opts?: { singletonKey?: string; startAfter?: Date },
): SendOptions {
  return {
    ...(opts?.singletonKey !== undefined ? { singletonKey: opts.singletonKey } : {}),
    ...(opts?.startAfter !== undefined ? { startAfter: opts.startAfter } : {}),
    db: {
      executeSql: (text: string, values?: unknown[]) => tx.client.query(text, values),
    },
  };
}

/** Clears what failed jobs about `id` reported: before `jobFailure`, a failed query's text and values were kept there */
export async function forgetJobErrors(tx: WriteTx, id: string): Promise<void> {
  await tx.client.query(`UPDATE pgboss.job SET output = NULL WHERE output IS NOT NULL AND data::text LIKE '%' || $1 || '%'`, [id]);
}

/** pg-boss implementation of the Jobs port (outbox-compatible via WriteTx). */
export function createPgBossJobs({
  pool,
  connectionString,
  schema = "pgboss",
  workers = true,
}: PgBossJobsOptions): Jobs {
  const boss = new PgBoss({ connectionString, schema });
  boss.on("error", (err) => {
    console.error("pg-boss error", err);
  });
  const registered = new Map<string, RegisteredJob>();
  const consuming = new Set<string>();
  let started = false;

  async function activate(name: string, entry: RegisteredJob): Promise<void> {
    await boss.createQueue(name, entry.retryLimit !== undefined ? { retryLimit: entry.retryLimit } : undefined);
    if (!workers || consuming.has(name)) return;
    consuming.add(name);
    await startConsumer(boss, name, entry);
  }

  const jobs: Jobs = {
    async enqueue(...[tx, name, payload, opts]: Parameters<Jobs["enqueue"]>) {
      await boss.send(name, payload, buildSendOptions(tx, opts));
    },

    async register<P extends JobPayload>(spec: JobSpec<P>) {
      const entry: RegisteredJob = {
        retryLimit: spec.retryLimit,
        concurrency: spec.concurrency ?? 1,
        burst: spec.burst ?? false,
        parseAndRun: async (raw, meta) => {
          const parsed = spec.schema.safeParse(raw);
          if (!parsed.success) {
            throw new JobPayloadError(spec.name, parsed.error);
          }
          await spec.handler(parsed.data, meta).catch((err: unknown) => {
            throw jobFailure(err);
          });
        },
      };
      registered.set(spec.name, entry);
      // Before start() the queue and consumer are created by start(); after it, right here.
      if (started) await activate(spec.name, entry);
    },

    async schedule(name, cron, payload) {
      await boss.schedule(name, cron, payload);
    },

    async start() {
      await assertSchemaNotNewer(pool, schema);
      await boss.start();
      started = true;
      for (const [name, entry] of registered) await activate(name, entry);
    },

    async stop() {
      await boss.stop({ graceful: true });
    },
  };

  drainHandlers.set(jobs, async (names) => drainQueue(boss, registered, names));
  return jobs;
}

async function drainQueue(
  boss: PgBoss,
  registered: Map<string, RegisteredJob>,
  names: readonly string[],
): Promise<number> {
  let processed = 0;
  let fetchedAny = true;
  while (fetchedAny) {
    fetchedAny = false;
    for (const name of names) {
      const result = await drainOneQueue(boss, registered.get(name), name);
      if (result.fetched > 0) fetchedAny = true;
      processed += result.processed;
    }
  }
  return processed;
}

async function drainOneQueue(
  boss: PgBoss,
  entry: RegisteredJob | undefined,
  name: string,
): Promise<{ fetched: number; processed: number }> {
  const batch = await boss.fetch(name, { batchSize: 10 });
  let processed = 0;
  for (const job of batch) {
    if (await runOneJob(boss, entry, job)) {
      processed += 1;
    }
  }
  return { fetched: batch.length, processed };
}

async function runOneJob(
  boss: PgBoss,
  entry: RegisteredJob | undefined,
  job: { name: string; id: string; data: unknown },
): Promise<boolean> {
  if (!entry) {
    await boss.fail(job.name, job.id, { message: `No handler registered for "${job.name}"` });
    return false;
  }
  try {
    await entry.parseAndRun(job.data, { jobId: job.id });
    await boss.complete(job.name, job.id);
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await boss.fail(job.name, job.id, { message });
    return false;
  }
}
