import { z } from "zod";
import { authEnvFields, resolveGoogle, resolveSecret, resolveSignupMode, type SignupMode } from "./env-auth.ts";
import { validateExposure } from "./env-exposure.ts";
import { mailEnvFields, resolveMailer, type MailerConfig } from "./env-mail.ts";
import { parseTrustProxy } from "./env-proxy.ts";
import { pushEnvFields, resolvePush, type PushConfig } from "./env-push.ts";
import { optional, type NodeEnv } from "./env-schema.ts";
import { resolveStorage, storageEnvFields, type StorageConfig } from "./env-storage.ts";

export type { SignupMode } from "./env-auth.ts";
export type { PushConfig } from "./env-push.ts";
export type { StorageConfig } from "./env-storage.ts";

declare global {
  var __TN_BUNDLED__: boolean | undefined;
}

// The ONLY process.env reader (team-notes-coding §7). Everything else gets an `Env`.

export interface Env {
  nodeEnv: NodeEnv;
  host: string;
  port: number;
  appUrl: string;
  databaseUrl: string;
  dbPoolSize: number;
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace";
  webMode: "dev" | "prod" | "off";
  apiDocs: boolean;
  betterAuthSecret: string;
  inviteSecret: string;
  google: { clientId: string; clientSecret: string } | null;
  signupMode: SignupMode;
  testAuth: { enabled: boolean };
  /** Phone-app sign-in may also reopen Expo Go, which runs a development copy of the app. */
  expoGo: boolean;
  mailer: MailerConfig;
  push: PushConfig;
  bus: "inprocess" | "pg";
  trustProxy: string[];
  webDistDir: string | null;
  version: string;
  storage: StorageConfig;
  /** Largest file upload, in bytes. */
  filesMaxBytes: number;
  /** Open `/ws` + `/collab` sockets one user may hold at once. */
  realtimeMaxSocketsPerUser: number;
  /** Grace period (seconds) before an orphaned inline database or linked view is swept. */
  inlineDbGraceSeconds: number;
  /** Delay (seconds) before an inline database whose block was removed goes to Trash. */
  inlineDbTrashDelaySeconds: number;
  /** Grace period (seconds) before a never-embedded inline database is swept. */
  inlineDbUnclaimedSeconds: number;
  /** Notion integration token for the importer's API source; null when unset. Never logged. */
  notionToken: string | null;
  /** Base URL of the Notion API (https only in production). */
  notionApiBase: string;
}

/** Invalid or missing configuration. The message lists KEYS only, never the values (they may be secrets). */
export class EnvError extends Error {
  readonly keys: readonly string[];
  constructor(keys: readonly string[]) {
    super(`Invalid environment: ${keys.join(", ")}`);
    this.name = "EnvError";
    this.keys = keys;
  }
}

const EnvSource = z.object({
  NODE_ENV: optional(z.enum(["development", "test", "production"])),
  HOST: optional(z.string().min(1)),
  PORT: optional(z.coerce.number().int().min(1).max(65535)),
  APP_URL: optional(z.url({ protocol: /^https?$/ })),
  DATABASE_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().regex(/^postgres(ql)?:\/\/\S+$/),
  ),
  DB_POOL_SIZE: optional(z.coerce.number().int().min(3).max(100)),
  LOG_LEVEL: optional(z.enum(["fatal", "error", "warn", "info", "debug", "trace"])),
  WEB_MODE: optional(z.enum(["dev", "prod", "off"])),
  API_DOCS: optional(z.enum(["on", "off"])),
  ...authEnvFields,
  TEST_AUTH: optional(z.enum(["0", "1", "true", "false"])),
  TEST_AUTH_TAILNET: optional(z.enum(["0", "1", "true", "false"])),
  EXPO_GO: optional(z.enum(["0", "1", "true", "false"])),
  LOCAL_RELEASE: optional(z.enum(["0", "1", "true", "false"])),
  ...mailEnvFields,
  ...pushEnvFields,
  BUS: optional(z.enum(["inprocess", "pg"])),
  TRUST_PROXY: optional(z.string().min(1)),
  WEB_DIST_DIR: optional(z.string().min(1)),
  TN_VERSION: optional(z.string().min(1)),
  ...storageEnvFields,
  REALTIME_MAX_SOCKETS_PER_USER: optional(z.coerce.number().int().min(1).max(1000)),
  INLINE_DB_GRACE_SECONDS: optional(z.coerce.number().int().min(0)),
  INLINE_DB_TRASH_DELAY_SECONDS: optional(z.coerce.number().int().min(0)),
  INLINE_DB_UNCLAIMED_SECONDS: optional(z.coerce.number().int().min(0)),
  NOTION_TOKEN: optional(z.string().min(20)),
  NOTION_API_BASE: optional(z.url({ protocol: /^https?$/ })),
});

const DEFAULT_NOTION_API_BASE = "https://api.notion.com";
function resolveNotion(s: z.infer<typeof EnvSource>, nodeEnv: Env["nodeEnv"], errors: Set<string>) {
  const notionApiBase = (s.NOTION_API_BASE ?? DEFAULT_NOTION_API_BASE).replace(/\/+$/, "");
  // The token is sent as a bearer credential: never over plain http in production.
  if (nodeEnv === "production" && !notionApiBase.startsWith("https://")) errors.add("NOTION_API_BASE");
  return { notionToken: s.NOTION_TOKEN ?? null, notionApiBase };
}

function resolveNodeEnv(raw: Env["nodeEnv"] | undefined): Env["nodeEnv"] {
  if (raw !== undefined) return raw;
  return globalThis.__TN_BUNDLED__ === true ? "production" : "development";
}

function resolveTrustProxy(raw: string | undefined, errors: Set<string>): string[] {
  const list = parseTrustProxy(raw);
  if (list !== null) return list;
  errors.add("TRUST_PROXY");
  return ["127.0.0.1", "::1"];
}

function resolveWebAndDocs(s: z.infer<typeof EnvSource>, production: boolean) {
  return {
    webMode: s.WEB_MODE ?? (production ? "prod" : "dev"),
    apiDocs: s.API_DOCS === undefined ? !production : s.API_DOCS === "on",
  };
}

function resolveBaseFields(s: z.infer<typeof EnvSource>, nodeEnv: Env["nodeEnv"]) {
  const host = s.HOST ?? "127.0.0.1";
  const port = s.PORT ?? 4319;
  const { webMode, apiDocs } = resolveWebAndDocs(s, nodeEnv === "production");
  return {
    nodeEnv,
    host,
    port,
    appUrl: s.APP_URL ?? `http://localhost:${port}`,
    databaseUrl: s.DATABASE_URL,
    dbPoolSize: s.DB_POOL_SIZE ?? 10,
    logLevel: s.LOG_LEVEL ?? "info",
    webMode,
    apiDocs,
    testAuthEnabled: s.TEST_AUTH === "1" || s.TEST_AUTH === "true",
    expoGo: s.EXPO_GO === "1" || s.EXPO_GO === "true",
    bus: s.BUS ?? "inprocess",
    webDistDir: s.WEB_DIST_DIR ?? null,
    version: s.TN_VERSION ?? "0.0.0-dev",
  };
}

/** Inline-database delays default to 0 under test so jobs run immediately. */
function resolveInlineDelay(raw: number | undefined, nodeEnv: Env["nodeEnv"], seconds: number): number {
  if (raw !== undefined) return raw;
  return nodeEnv === "test" ? 0 : seconds;
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = EnvSource.safeParse(source);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "?")))];
    throw new EnvError(keys);
  }
  const s = parsed.data;
  const nodeEnv = resolveNodeEnv(s.NODE_ENV);
  const base = resolveBaseFields(s, nodeEnv);
  const errors = new Set<string>();

  validateExposure({
    nodeEnv,
    rawNodeEnv: s.NODE_ENV,
    host: base.host,
    appUrl: base.appUrl,
    testAuthEnabled: base.testAuthEnabled,
    tailnetFlag: s.TEST_AUTH_TAILNET === "1" || s.TEST_AUTH_TAILNET === "true",
    localRelease: s.LOCAL_RELEASE === "1" || s.LOCAL_RELEASE === "true",
    errors,
  });

  const env: Env = {
    nodeEnv: base.nodeEnv,
    host: base.host,
    port: base.port,
    appUrl: base.appUrl,
    databaseUrl: base.databaseUrl,
    dbPoolSize: base.dbPoolSize,
    logLevel: base.logLevel,
    webMode: base.webMode,
    apiDocs: base.apiDocs,
    betterAuthSecret: resolveSecret({ key: "BETTER_AUTH_SECRET", raw: s.BETTER_AUTH_SECRET, nodeEnv, errors }),
    inviteSecret: resolveSecret({ key: "INVITE_SECRET", raw: s.INVITE_SECRET, nodeEnv, errors }),
    google: resolveGoogle(s, errors),
    signupMode: resolveSignupMode(s.SIGNUP_MODE, errors),
    testAuth: { enabled: base.testAuthEnabled },
    expoGo: base.expoGo,
    mailer: resolveMailer(s, nodeEnv, errors),
    push: resolvePush(s, nodeEnv, errors),
    bus: base.bus,
    trustProxy: resolveTrustProxy(s.TRUST_PROXY, errors),
    webDistDir: base.webDistDir,
    version: base.version,
    storage: resolveStorage(s, errors),
    filesMaxBytes: s.FILES_MAX_BYTES ?? 52_428_800,
    realtimeMaxSocketsPerUser: s.REALTIME_MAX_SOCKETS_PER_USER ?? 20,
    inlineDbGraceSeconds: resolveInlineDelay(s.INLINE_DB_GRACE_SECONDS, nodeEnv, 60),
    inlineDbTrashDelaySeconds: resolveInlineDelay(s.INLINE_DB_TRASH_DELAY_SECONDS, nodeEnv, 2),
    inlineDbUnclaimedSeconds: s.INLINE_DB_UNCLAIMED_SECONDS ?? 3600,
    ...resolveNotion(s, nodeEnv, errors),
  };

  if (nodeEnv === "production") {
    // The dev web mode ships `unsafe-inline` scripts and no HSTS; one secret for both jobs makes a leak of either total.
    if (env.webMode === "dev") errors.add("WEB_MODE");
    if (env.betterAuthSecret === env.inviteSecret) errors.add("INVITE_SECRET");
  }

  if (errors.size > 0) throw new EnvError([...errors]);
  return env;
}
