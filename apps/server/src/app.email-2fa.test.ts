import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { createDb, type Db } from "./db/client.ts";
import { migrateToHead } from "./db/migrate.ts";
import { loadEnv, type Env } from "./env.ts";
import { enforceGoogleTwoFactor } from "./infra/auth/google-two-factor.ts";
import { createMemoryMailer } from "./infra/mail/memory.ts";
import { newId, systemClock } from "./ids.ts";
import { firstAccountLink, requestSetupLink } from "./modules/identity/index.ts";
import { session as sessionTable, user as userTable } from "./modules/identity/tables.ts";

class CookieJar {
  private readonly map = new Map<string, string>();
  absorb(res: { headers: Record<string, unknown> }): void {
    const raw = res.headers["set-cookie"];
    const lines = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
    for (const line of lines) {
      const pair = String(line).split(";")[0]?.trim() ?? "";
      const idx = pair.indexOf("=");
      if (idx <= 0) continue;
      const name = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      if (val === "" || /max-age=0/i.test(String(line))) this.map.delete(name);
      else this.map.set(name, val);
    }
  }
  header(): string {
    return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  clear(): void {
    this.map.clear();
  }
}

function base32Decode(str: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = str.replace(/=+$/g, "").replace(/\s+/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid base32 char: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotp(secretBase32: string, timeSec = Math.floor(Date.now() / 1000)): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(timeSec / 30);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  const base = loadEnv();
  return {
    ...base,
    nodeEnv: "test",
    appUrl: "http://localhost:4319",
    betterAuthSecret: "test-secret-that-is-definitely-long-enough-123456",
    signupMode: { kind: "open" },
    mailer: { kind: "memory", smtpUrl: undefined, from: "Qotion <test@example.com>" },
    testAuth: { enabled: false },
    webMode: "off",
    ...overrides,
  };
}

async function req(
  app: FastifyInstance,
  origin: string,
  opts: { method: "GET" | "POST" | "DELETE"; url: string; jar?: CookieJar; payload?: unknown; pin?: { account: number; userId: string } },
) {
  const headers: Record<string, string> = {};
  if (opts.jar && opts.jar.header()) headers.cookie = opts.jar.header();
  if (opts.method !== "GET") {
    headers.origin = origin;
    headers["content-type"] = "application/json";
  }
  if (opts.pin) {
    headers["x-tn-account"] = String(opts.pin.account);
    headers["x-tn-user"] = opts.pin.userId;
  }
  const res = await app.inject({
    method: opts.method,
    url: opts.url,
    headers,
    ...(opts.method !== "GET" ? { payload: JSON.stringify(opts.payload ?? {}) } : {}),
  });
  opts.jar?.absorb(res);
  return res;
}

describe("Email/Password, Setup-Link Password, TOTP 2FA, Google 2FA, and Email Verification", () => {
  let db: Db;
  let app: FastifyInstance;
  let env: Env;
  const ORIGIN = "http://localhost:4319";
  let mailer = createMemoryMailer(systemClock);

  beforeAll(async () => {
    env = makeEnv();
    db = createDb(env);
    await migrateToHead(db.pool);
  });

  beforeEach(async () => {
    mailer = createMemoryMailer(systemClock);
    await db.pool.query(`TRUNCATE TABLE "user", "session", "account", "verification", "passkey", "two_factor", "setup_link", "workspaces" CASCADE`);
    if (app) await app.close();
    app = await buildApp({ env, db, logger: false, web: { mode: "off", webRoot: "", host: "localhost", hmrPort: false, cacheDir: "" }, ports: { mailer } });
  });

  afterAll(async () => {
    if (app) await app.close();
    await db.close();
  });

  it("supports setup-link password creation, recovery reset, TOTP 2FA (email + Google), and email verification for strict invites", async () => {
    // 1. First-account creation with a password via setup link
    const firstLink = await firstAccountLink({ env, db, now: systemClock.now });
    expect(firstLink).not.toBeNull();
    const firstToken = new URL(firstLink ?? "").hash.slice(1);
    const jar = new CookieJar();

    const setupRes = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/setup/password",
      jar,
      payload: {
        token: firstToken,
        account: { name: "Ada", email: "ada@example.com" },
        password: "InitialPassword!2026",
      },
    });
    expect(setupRes.statusCode).toBe(200);
    expect(setupRes.json()).toEqual({ twoFactorRequired: false });

    const me1 = await req(app, ORIGIN, { method: "GET", url: "/api/v1/accounts", jar });
    expect(me1.statusCode).toBe(200);
    const adaId = me1.json().accounts[0].userId as string;
    const adaPin = { account: 0, userId: adaId };

    // 2. Enroll TOTP 2FA (verify Set-Cookie forwarding & no premature sign-out)
    const enableRes = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/me/security/two-factor/enable",
      jar,
      pin: adaPin,
      payload: { password: "InitialPassword!2026" },
    });
    expect(enableRes.statusCode).toBe(200);
    const { totpURI, backupCodes } = enableRes.json() as { totpURI: string; backupCodes: string[] };
    expect(totpURI).toContain("otpauth://totp/Qotion:");
    expect(backupCodes.length).toBeGreaterThan(0);

    const secret = new URL(totpURI).searchParams.get("secret") ?? "";
    const verifySetup = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/me/security/two-factor/verify",
      jar,
      pin: adaPin,
      payload: { code: generateTotp(secret) },
    });
    expect(verifySetup.statusCode).toBe(204);

    // Session MUST still be valid after 2FA enrollment!
    const stillIn = await req(app, ORIGIN, { method: "GET", url: "/api/v1/accounts", jar });
    expect(stillIn.statusCode).toBe(200);
    expect(stillIn.json().accounts).toHaveLength(1);
    expect(stillIn.json().accounts[0].twoFactorEnabled).toBe(true);

    // 3. Recovery link password reset revokes old sessions & triggers 2FA on login
    const recoveryLink = await requestSetupLink({ env, db, now: systemClock.now }, "ada@example.com");
    const recoveryToken = new URL(recoveryLink).hash.slice(1);
    const resetJar = new CookieJar();
    const resetRes = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/setup/password",
      jar: resetJar,
      payload: { token: recoveryToken, password: "ResetPassword!2026" },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toEqual({ twoFactorRequired: true });

    // Old jar is revoked
    const oldCheck = await req(app, ORIGIN, { method: "GET", url: "/api/v1/accounts", jar });
    expect(oldCheck.json().accounts).toHaveLength(0);

    // Wrong 2FA code fails
    const bad2fa = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/accounts/two-factor/verify",
      jar: resetJar,
      payload: { code: "000000", isBackupCode: false },
    });
    expect(bad2fa.statusCode).toBe(401);

    // Valid backup code completes login
    const good2fa = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/accounts/two-factor/verify",
      jar: resetJar,
      payload: { code: backupCodes[0], isBackupCode: true },
    });
    expect(good2fa.statusCode).toBe(200);
    expect(good2fa.json().twoFactorRequired).toBe(false);

    // 4. Google OAuth 2FA enforcement: premature session deleted & redirected to /sign-in?two_factor=1
    const fakeToken = "google-fake-session-token-1234567890";
    const fakeSessId = newId();
    await db.orm.insert(sessionTable).values({
      id: fakeSessId,
      token: fakeToken,
      userId: adaId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const sig = crypto.createHmac("sha256", env.betterAuthSecret).update(fakeToken).digest("base64");
    const fakeGoogleRes = new Response(null, {
      status: 302,
      headers: {
        location: "/sign-in/done?next=%2Fu%2F0",
        "set-cookie": `tn.session_token=${encodeURIComponent(`${fakeToken}.${sig}`)}; Path=/; HttpOnly`,
      },
    });
    const gatedRes = await enforceGoogleTwoFactor(
      { db, secret: env.betterAuthSecret, isProduction: false, sessionCookieName: "tn.session_token", newId },
      fakeGoogleRes,
    );
    expect(gatedRes.status).toBe(302);
    expect(gatedRes.headers.get("location")).toBe("/sign-in?two_factor=1&next=%2Fu%2F0");
    const remaining = await db.orm.select({ id: sessionTable.id }).from(sessionTable).where(eq(sessionTable.id, fakeSessId));
    expect(remaining).toHaveLength(0);

    // Complete Google 2FA challenge using the signed two_factor cookie emitted by enforceGoogleTwoFactor
    const googleJar = new CookieJar();
    googleJar.absorb({ headers: { "set-cookie": gatedRes.headers.getSetCookie() } });
    const google2fa = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/accounts/two-factor/verify",
      jar: googleJar,
      payload: { code: generateTotp(secret), isBackupCode: false },
    });
    expect(google2fa.statusCode).toBe(200);
    expect(google2fa.json().twoFactorRequired).toBe(false);

    // 5. Email/password sign-up sends verification email -> verify marks emailVerified=true -> accepts strict invite
    const bobJar = new CookieJar();
    const bobSignUp = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/accounts/sign-up",
      jar: bobJar,
      payload: { name: "Bob", email: "bob@example.com", password: "BobPassword!2026" },
    });
    expect(bobSignUp.statusCode).toBe(201);
    const bobId = bobSignUp.json().user.id as string;

    const sentMail = mailer.sent("bob@example.com").find((m) => m.tag === "email-verification");
    expect(sentMail).toBeDefined();
    const tokenMatch = sentMail?.text.match(/verify-email\?token=([^\s]+)/);
    expect(tokenMatch).not.toBeNull();
    const verifyToken = decodeURIComponent(tokenMatch?.[1] ?? "");

    const verifyRes = await req(app, ORIGIN, {
      method: "POST",
      url: "/api/v1/accounts/verify-email",
      payload: { token: verifyToken },
    });
    expect(verifyRes.statusCode).toBe(204);

    const [bobRow] = await db.orm.select({ emailVerified: userTable.emailVerified }).from(userTable).where(eq(userTable.id, bobId));
    expect(bobRow?.emailVerified).toBe(true);
  });
});
