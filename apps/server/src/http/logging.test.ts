import { Writable } from "node:stream";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { loggerOptions, scrubUrl } from "./logging.ts";

describe("scrubUrl", () => {
  it.each<[string, string]>([
    ["/api/v1/auth/callback?token=abc&code=xyz&state=s1", "/api/v1/auth/callback?token=[redacted]&code=[redacted]&state=[redacted]"],
    ["/invite/tok123", "/invite/[redacted]"],
    ["/invite/tok123?next=/home", "/invite/[redacted]?next=/home"],
    ["/api/v1/workspaces?limit=10", "/api/v1/workspaces?limit=10"],
    ["/sign-in?oauthQuery=abc.sig&next=%2F", "/sign-in?oauthQuery=[redacted]&next=%2F"],
    ["/oauth/consent?client_id=c1&sig=zzz&exp=1", "/oauth/consent?client_id=c1&sig=[redacted]&exp=1"],
    [
      "/api/auth/oauth2/authorize?client_id=c1&code_challenge=chal&code_challenge_method=S256",
      "/api/auth/oauth2/authorize?client_id=c1&code_challenge=[redacted]&code_challenge_method=S256",
    ],
    ["/x/tn_pat_AbC-123_x/y", "/x/[redacted]/y"],
  ])("%s → %s", (input, expected) => {
    expect(scrubUrl(input)).toBe(expected);
  });
});

describe("loggerOptions", () => {
  it("redacts Authorization, Cookie, Set-Cookie, nested secrets, and scrubbed URL tokens", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });

    const app = Fastify({
      logger: {
        ...loggerOptions({ logLevel: "info" }),
        stream,
      },
    });

    app.get("/invite/:token", async (req, reply) => {
      req.log.info({ payload: { token: "tok-nested", password: "pw-secret", NOTION_TOKEN: "ntn-secret", writeSecret: "lock-secret" } }, "audit");
      reply.header("set-cookie", "session=cookie-secret; HttpOnly");
      return { ok: true };
    });

    await app.inject({
      method: "GET",
      url: "/invite/tok123?token=abc&code=xyz",
      headers: {
        authorization: "Bearer auth-secret-val",
        cookie: "tn=cookie-secret-val",
      },
    });
    await app.close();

    const output = lines.join("");
    expect(output.length).toBeGreaterThan(0);
    for (const secret of [
      "abc",
      "xyz",
      "tok123",
      "auth-secret-val",
      "cookie-secret-val",
      "cookie-secret",
      "tok-nested",
      "pw-secret",
      "ntn-secret",
      "lock-secret",
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain("/invite/[redacted]?token=[redacted]&code=[redacted]");
  });

  it("logs only allowlisted headers and scrubs the referer", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const app = Fastify({ logger: { ...loggerOptions({ logLevel: "info" }), stream } });
    app.get("/ping", async () => ({ ok: true }));
    await app.inject({
      method: "GET",
      url: "/ping",
      headers: {
        referer: "https://x.example/invite/tok123?code=xyz",
        "proxy-authorization": "Basic abc-proxy",
        "sec-websocket-protocol": "bearer.sekret",
        "x-api-key": "key-secret",
        "user-agent": "vitest-agent",
      },
    });
    await app.close();
    const output = lines.join("");
    for (const secret of ["tok123", "xyz", "abc-proxy", "sekret", "key-secret"]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain("vitest-agent");
  });

  it("redacts push subscription keys (p256dh, auth, keys.*) and VAPID_PRIVATE_KEY", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const app = Fastify({ logger: { ...loggerOptions({ logLevel: "info" }), stream } });
    app.get("/push-log", async (req) => {
      req.log.info(
        {
          keys: { p256dh: "p256dh-secret-val", auth: "auth-secret-val" },
          VAPID_PRIVATE_KEY: "vapid-priv-secret-val",
        },
        "push-audit",
      );
      return { ok: true };
    });
    await app.inject({ method: "GET", url: "/push-log" });
    await app.close();

    const output = lines.join("");
    expect(output).toContain("[Redacted]");
    for (const secret of ["p256dh-secret-val", "auth-secret-val", "vapid-priv-secret-val"]) {
      expect(output).not.toContain(secret);
    }
  });

  it("redacts OAuth secret keys (top level and nested) and tn_pat_ values anywhere in a logged object or message", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const app = Fastify({ logger: { ...loggerOptions({ logLevel: "info" }), stream } });
    const pat = "tn_pat_AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf01";
    app.get("/oauth-log", async (req) => {
      req.log.info(
        {
          refresh_token: "rt-secret",
          access_token: "at-secret",
          code: "code-secret",
          code_verifier: "cv-secret",
          client_secret: "cs-secret",
          oauthQuery: "oq-secret",
          token: "tok-top-secret",
          nested: { token: "tok-nested-secret", access_token: "at-nested-secret", note: `see ${pat}` },
          list: [`Bearer ${pat}`],
        },
        `got ${pat}`,
      );
      return { ok: true };
    });
    await app.inject({ method: "GET", url: "/oauth-log" });
    await app.close();

    const output = lines.join("");
    for (const secret of [
      "rt-secret",
      "at-secret",
      "code-secret",
      "cv-secret",
      "cs-secret",
      "oq-secret",
      "tok-top-secret",
      "tok-nested-secret",
      "at-nested-secret",
      "tn_pat_AbCdEf",
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain("see [redacted]");
  });
});
