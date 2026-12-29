import { describe, expect, it } from "vitest";
import { EnvError, loadEnv } from "./env.ts";
import { supportsPasskeys } from "./env-exposure.ts";

const DB = "postgres://user:pw@127.0.0.1:5432/tn_x";
const OK = {
  DATABASE_URL: DB,
  NODE_ENV: "development",
  HOST: "100.101.102.103",
  APP_URL: "https://box.tail1234.ts.net",
  TEST_AUTH: "1",
  TEST_AUTH_TAILNET: "1",
};

function refusedKeys(source: Record<string, string | undefined>): string[] {
  try {
    loadEnv(source);
  } catch (err) {
    expect(err).toBeInstanceOf(EnvError);
    return [...(err as EnvError).keys].sort();
  }
  throw new Error("expected EnvError");
}

describe("TEST_AUTH_TAILNET preview opt-in", () => {
  it("accepts a tailnet IP + ts.net APP_URL in development", () => {
    const env = loadEnv(OK);
    expect(env.testAuth.enabled).toBe(true);
    expect(env.appUrl).toBe("https://box.tail1234.ts.net");
  });

  it("accepts APP_URL whose hostname equals HOST", () => {
    expect(loadEnv({ ...OK, APP_URL: "http://100.101.102.103:4319" }).host).toBe("100.101.102.103");
  });

  it.each<[string, Record<string, string | undefined>, string[]]>([
    ["production", { ...OK, NODE_ENV: "production" }, ["TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["HOST=0.0.0.0", { ...OK, HOST: "0.0.0.0" }, ["NODE_ENV", "TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["LAN host 192.168.1.5", { ...OK, HOST: "192.168.1.5" }, ["NODE_ENV", "TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["public host 8.8.8.8", { ...OK, HOST: "8.8.8.8" }, ["NODE_ENV", "TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["just outside CGNAT 100.128.0.1", { ...OK, HOST: "100.128.0.1" }, ["NODE_ENV", "TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["hostname host", { ...OK, HOST: "box.tail1234.ts.net" }, ["NODE_ENV", "TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["APP_URL mismatch", { ...OK, APP_URL: "https://example.com" }, ["NODE_ENV", "TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["flag missing", { ...OK, TEST_AUTH_TAILNET: undefined }, ["NODE_ENV", "TEST_AUTH"]],
    ["flag off", { ...OK, TEST_AUTH_TAILNET: "0" }, ["NODE_ENV", "TEST_AUTH"]],
    ["NODE_ENV unset", { ...OK, NODE_ENV: undefined }, ["NODE_ENV", "TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["NODE_ENV=test", { ...OK, NODE_ENV: "test" }, ["NODE_ENV", "TEST_AUTH", "TEST_AUTH_TAILNET"]],
    ["TEST_AUTH off", { ...OK, TEST_AUTH: "0" }, ["NODE_ENV"]],
  ])("refuses: %s", (_name, source, keys) => {
    const got = refusedKeys(source);
    for (const key of keys) expect(got).toContain(key);
    expect(got).toContain(keys.includes("NODE_ENV") ? "NODE_ENV" : "TEST_AUTH");
  });
});

describe("supportsPasskeys", () => {
  it.each<[string, boolean]>([
    ["https://notes.example.com", true],
    ["https://box.tail1234.ts.net:8443", true],
    ["http://localhost:3000", true],
    ["http://notes.example.com", false],
    ["http://127.0.0.1:3000", false],
    ["https://192.168.1.20", false],
    ["https://[fd7a:115c::1]", false],
  ])("%s: %s", (appUrl, expected) => {
    expect(supportsPasskeys(appUrl)).toBe(expected);
  });
});
