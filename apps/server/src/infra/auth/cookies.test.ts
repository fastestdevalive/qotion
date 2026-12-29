import { afterAll, describe, expect, it } from "vitest";
import { closeTestDb, getTestDb } from "../../../test/harness/db.ts";
import { newId } from "../../ids.ts";
import { passkeyCookieHeader } from "./cookies.ts";
import { createAuth } from "./instance.ts";
import { testAuthPlugin } from "./test-auth-plugin.ts";
import { createJar } from "./test-jar.ts";

const db = getTestDb();
afterAll(closeTestDb);

function make(isProduction: boolean, appUrl: string) {
  return createAuth({
    db,
    appUrl,
    secret: "s".repeat(40),
    isProduction,
    google: null,
    signupMode: { kind: "open" },
    newId,
    extraPlugins: [testAuthPlugin()],
    testAuth: true,
  });
}

describe("session cookie attributes", () => {
  it("production: HttpOnly, SameSite=Lax, Secure, Path=/, no Domain, __Host- name", async () => {
    const appUrl = "https://notes.example.test";
    const auth = make(true, appUrl);
    const res = await createJar().post({ auth: auth, appUrl }, "/api/auth/tn-test-auth/sign-in", {
      email: `ck-${newId()}@test.local`,
      name: "C",
    });
    expect(res.status).toBe(200);
    const lines = res.headers.getSetCookie();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(/^__Host-tn\./);
      expect(line).toMatch(/HttpOnly/i);
      expect(line).toMatch(/SameSite=Lax/i);
      expect(line).toMatch(/; Secure/i);
      expect(line).toMatch(/Path=\//i);
      expect(line).not.toMatch(/Domain=/i);
    }
    const emitted = lines.map((l) => l.split("=")[0]);
    expect(emitted).toContain(auth.sessionCookieName);
    expect(auth.sessionCookieName).toBe("__Host-tn.session_token");
  });

  it("development: same attributes minus Secure; name matches sessionCookieName", async () => {
    const appUrl = "http://localhost:4322";
    const auth = make(false, appUrl);
    const res = await createJar().post({ auth: auth, appUrl }, "/api/auth/tn-test-auth/sign-in", {
      email: `ck-${newId()}@test.local`,
      name: "C",
    });
    const lines = res.headers.getSetCookie();
    expect(lines.map((l) => l.split("=")[0])).toContain(auth.sessionCookieName);
    for (const line of lines) {
      expect(line).toMatch(/HttpOnly/i);
      expect(line).not.toMatch(/; Secure/i);
      expect(line).not.toMatch(/Domain=/i);
    }
  });
});

describe("test-auth locks", () => {
  const appUrl = "http://localhost:4322";
  it("rejects a non-@test.local address with 400", async () => {
    const res = await createJar().post({ auth: make(false, appUrl), appUrl }, "/api/auth/tn-test-auth/sign-in", {
      email: "x@gmail.com",
      name: "X",
    });
    expect(res.status).toBe(400);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("rejects an address that already has a Google account with 403", async () => {
    const auth = make(false, appUrl);
    const email = `g-${newId()}@test.local`;
    const created = await createJar().post({ auth: auth, appUrl }, "/api/auth/tn-test-auth/ensure-user", { email, name: "G" });
    const { userId } = (await created.json()) as { userId: string };
    await db.pool.query(
      `INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at)
       VALUES ($1, $2, 'google', $3, now(), now())`,
      [newId(), "google-sub-1", userId],
    );
    const res = await createJar().post({ auth: auth, appUrl }, "/api/auth/tn-test-auth/sign-in", { email, name: "G" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});

describe("passkeyCookieHeader", () => {
  it("keeps the challenge and the device sessions, and drops the active session and look-alikes", () => {
    const sent = "tn.session_token=a; tn.session_token_multi-x=b; xtn.passkey_challenge=c; tn.passkey_challenge=d; theme=dark";
    expect(passkeyCookieHeader(sent, false)).toBe("tn.passkey_challenge=d; tn.session_token_multi-x=b");
    expect(passkeyCookieHeader(sent, true)).toBe("");
    expect(passkeyCookieHeader(null, false)).toBe("");
  });
});
