import { ApiError, NotificationId, UserId, type PushMessage } from "@tn/core/contracts";
import { describe, expect, it } from "vitest";
import { buildTestApp } from "../../../test/harness/app.ts";
import { FIXED_NOW } from "../../../test/harness/clock.ts";
import { expectRoutesDocumented } from "../../../test/harness/openapi.ts";
import type { Auth } from "../../infra/auth/port.ts";
import { createMemoryMailer } from "../../infra/mail/memory.ts";
import { createMemoryPush } from "../../infra/push/memory.ts";
import { OutboxResponse, outboxRoutes } from "./outbox.ts";

const APP_URL = "http://app.test.local";
const APP_HEADERS = { host: "app.test.local" };
const USER_A = UserId.parse("01950000-0000-7000-8000-000000000001");
const USER_B = UserId.parse("01950000-0000-7000-8000-000000000002");
const NOTIFICATION_A = NotificationId.parse("01950000-0000-7000-8000-000000000c01");
const NOTIFICATION_B = NotificationId.parse("01950000-0000-7000-8000-000000000c02");

const SAMPLE_PUSH: PushMessage = {
  v: 1,
  title: "Acme: Ada mentioned you",
  body: "Take a look",
  url: `/n/${NOTIFICATION_A}?u=${USER_A}`,
  tag: NOTIFICATION_A,
  notificationId: NOTIFICATION_A,
};

async function buildOutboxApp(appUrl = APP_URL, signedInAs: string[] = [], invited: string[] = []) {
  const mailer = createMemoryMailer({ now: () => FIXED_NOW });
  const push = createMemoryPush({ now: () => FIXED_NOW });
  const auth: Pick<Auth, "listAccounts"> = {
    listAccounts: async () =>
      signedInAs.map((email, index) => ({ index, sessionId: email, signedInAt: FIXED_NOW, user: { id: USER_A, email, name: email, image: null } })),
  };
  const hasPendingInvite = async (email: string) => invited.includes(email);
  const app = await buildTestApp({
    plugins: [{ plugin: async (scope) => scope.register(outboxRoutes, { mailer, push, appUrl, auth, hasPendingInvite }), prefix: "/api/test" }],
  });
  return { app, mailer, push };
}

describe("getTestOutbox", () => {
  it("lists captured mail filtered by recipient and push filtered by user", async () => {
    const { app, mailer, push } = await buildOutboxApp();
    try {
      await mailer.send({ to: "a@test.local", subject: "Sign in", text: "Link", tag: "auth" });
      await mailer.send({ to: "b@test.local", subject: "Other", text: "Hi", tag: "auth" });
      await push.send(
        { userId: USER_A, endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: "p1", auth: "a1" } },
        SAMPLE_PUSH,
      );
      await push.send(
        { userId: USER_B, endpoint: "https://fcm.googleapis.com/fcm/send/b", keys: { p256dh: "p2", auth: "a2" } },
        { ...SAMPLE_PUSH, notificationId: NOTIFICATION_B, tag: NOTIFICATION_B, url: `/n/${NOTIFICATION_B}?u=${USER_B}` },
      );

      const res = await app.inject({
        method: "GET",
        url: `/api/test/outbox?to=a@test.local&user=${USER_A}`,
        headers: APP_HEADERS,
      });

      expect(res.statusCode).toBe(200);
      const body = OutboxResponse.parse(res.json());
      expect(body.mail).toHaveLength(1);
      expect(body.mail[0]).toMatchObject({ to: "a@test.local", subject: "Sign in", tag: "auth", at: FIXED_NOW.toISOString() });
      expect(body.push).toHaveLength(1);
      expect(body.push[0]).toMatchObject({
        userId: USER_A,
        endpoint: "https://fcm.googleapis.com/fcm/send/a",
        message: SAMPLE_PUSH,
        at: FIXED_NOW.toISOString(),
      });
    } finally {
      await app.close();
    }
  });

  const TAILNET_URL = "http://100.64.0.1:4340";
  const TAILNET_HEADERS = { host: "100.64.0.1:4340" };

  async function readSeeded(appUrl: string, headers: { host: string }, signedInAs: string[]) {
    const { app, mailer, push } = await buildOutboxApp(appUrl, signedInAs);
    try {
      await mailer.send({ to: "a@test.local", subject: "Mine", text: "Link", tag: "auth" });
      await mailer.send({ to: "b@test.local", subject: "Theirs", text: "Invite", tag: "auth" });
      for (const userId of [USER_A, USER_B]) {
        await push.send(
          { userId, endpoint: `https://fcm.googleapis.com/fcm/send/${userId}`, keys: { p256dh: "p", auth: "a" } },
          SAMPLE_PUSH,
        );
      }
      return await app.inject({ method: "GET", url: "/api/test/outbox", headers });
    } finally {
      await app.close();
    }
  }

  it("on a tailnet app URL answers 404 without a session", async () => {
    const res = await readSeeded(TAILNET_URL, TAILNET_HEADERS, []);

    expect(res.statusCode).toBe(404);
  });

  it("on a tailnet app URL returns only the caller's own mail and push", async () => {
    const res = await readSeeded(TAILNET_URL, TAILNET_HEADERS, ["a@test.local"]);

    expect(res.statusCode).toBe(200);
    const body = OutboxResponse.parse(res.json());
    expect(body.mail.map((m) => m.subject)).toEqual(["Mine"]);
    expect(body.push.map((p) => p.userId)).toEqual([USER_A]);
  });

  it("on a tailnet app URL withholds invite mail while the invite is pending, even for an earlier session", async () => {
    const invited: string[] = [];
    const { app, mailer } = await buildOutboxApp(TAILNET_URL, ["a@test.local"], invited);
    try {
      await mailer.send({ to: "a@test.local", subject: "Mine", text: "Link", tag: "auth" });
      invited.push("a@test.local");
      await mailer.send({ to: "A@test.local", subject: "Invite", text: "Token", tag: "invite" });

      const res = await app.inject({ method: "GET", url: "/api/test/outbox", headers: TAILNET_HEADERS });

      expect(OutboxResponse.parse(res.json()).mail.map((m) => m.subject)).toEqual(["Mine"]);
    } finally {
      await app.close();
    }
  });

  it("on a local app URL does not filter by the signed-in session", async () => {
    const res = await readSeeded(APP_URL, APP_HEADERS, ["a@test.local"]);

    const body = OutboxResponse.parse(res.json());
    expect(body.mail.map((m) => m.subject)).toEqual(["Mine", "Theirs"]);
    expect(body.push.map((p) => p.userId)).toEqual([USER_A, USER_B]);
  });

  it("satisfies expectRoutesDocumented for /api/test", async () => {
    const { app } = await buildOutboxApp();
    try {
      expectRoutesDocumented(app, "/api/test");
    } finally {
      await app.close();
    }
  });

  it("rejects a recipient filter longer than 254 characters with VALIDATION_FAILED", async () => {
    const { app } = await buildOutboxApp();
    try {
      const to = "a".repeat(300);
      const res = await app.inject({ method: "GET", url: `/api/test/outbox?to=${to}`, headers: APP_HEADERS });

      expect(res.statusCode).toBe(400);
      expect(ApiError.parse(res.json()).error.code).toBe("VALIDATION_FAILED");
    } finally {
      await app.close();
    }
  });

  it("answers 404 for a foreign Host header", async () => {
    const { app } = await buildOutboxApp();
    try {
      const res = await app.inject({ method: "GET", url: "/api/test/outbox", headers: { host: "evil.example" } });

      expect(res.statusCode).toBe(404);
      expect(ApiError.parse(res.json()).error.code).toBe("NOT_FOUND");
    } finally {
      await app.close();
    }
  });

  it("answers 404 for a foreign Origin header", async () => {
    const { app } = await buildOutboxApp();
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/test/outbox",
        headers: { ...APP_HEADERS, origin: "http://evil.example" },
      });

      expect(res.statusCode).toBe(404);
      expect(ApiError.parse(res.json()).error.code).toBe("NOT_FOUND");
    } finally {
      await app.close();
    }
  });
});
