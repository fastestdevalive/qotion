import {
  ACCOUNT_HEADER,
  LockPageResponse,
  LockRevisionResponse,
  PageLockSource,
  PageLockState,
  PageResponse,
  USER_HEADER,
  type PageId,
  type PageLockEnvelope,
} from "@tn/core/contracts";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp } from "../../../../test/harness/app.ts";
import { seedPage } from "../../../../test/harness/content.ts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { createFakeAuth } from "../../../../test/harness/fake-auth.ts";
import { envelope, sealedBody, sealedLock, secretOf } from "../../../../test/integration/page-locks.helpers.ts";
import { ctxPlugin } from "../../../http/ctx.ts";
import { securityPlugin } from "../../../http/security.ts";
import { newId } from "../../../ids.ts";
import { getUsersByIds } from "../../identity/index.ts";
import { seedPagesWorld } from "../pages/test-helpers.ts";
import { pageLocksRoutes } from "./routes.ts";
import { createTestLocks } from "./test-helpers.ts";

const APP_ORIGIN = "http://localhost:3000";
const COOKIE = "dev-lock-owner";
const db = getTestDb();
const { locks, pages } = createTestLocks(db);
const auth = createFakeAuth();
let app: FastifyInstance;
let world: Awaited<ReturnType<typeof seedPagesWorld>>;

beforeAll(async () => {
  world = await seedPagesWorld(db);
  const [owner] = await getUsersByIds(db, [world.ownerId]);
  if (owner === undefined) throw new Error("the seeded owner is missing");
  auth.addDevice(COOKIE, [owner]);
  app = await buildTestApp({
    plugins: [
      {
        plugin: async (a) => {
          await a.register(securityPlugin, { appOrigin: APP_ORIGIN, webMode: "off", nodeEnv: "test", scriptHashes: [], hmr: null });
          await a.register(ctxPlugin, { auth, newId });
          await a.register(pageLocksRoutes, { locks, access: pages.access });
        },
      },
    ],
  });
});

afterAll(async () => {
  await app.close();
  await closeTestDb();
});

const newPage = (): Promise<PageId> => seedPage(db.orm, { workspaceId: world.workspaceId, teamId: world.teamId, createdBy: world.ownerId });

function call(method: "GET" | "POST" | "PUT", at: { pageId: string; path?: string }, payload?: object) {
  const headers = { cookie: `tn-fake=${COOKIE}`, [ACCOUNT_HEADER]: "0", [USER_HEADER]: world.ownerId };
  return app.inject({
    method,
    url: `/api/v1/workspaces/${world.workspaceId}/pages/${at.pageId}/lock${at.path ?? ""}`,
    headers: payload === undefined ? headers : { ...headers, origin: APP_ORIGIN, "content-type": "application/json" },
    ...(payload === undefined ? {} : { payload }),
  });
}

async function lockedPage(): Promise<{ pageId: PageId; sealed: PageLockEnvelope; ydoc: string }> {
  const pageId = await newPage();
  const { base, ydoc } = PageLockSource.parse((await call("GET", { pageId, path: "/source" })).json());
  const sealed = envelope();
  const res = await call("POST", { pageId }, { base, ...sealedLock(sealed) });
  expect(res.statusCode).toBe(200);
  return { pageId, sealed, ydoc };
}

const codeOf = (res: { json(): unknown }): unknown => (res.json() as { error?: { code: string } }).error?.code;

describe("getPageLock", () => {
  it("returns the envelope, and says when a page has none", async () => {
    const { pageId, sealed } = await lockedPage();
    expect(PageLockState.parse((await call("GET", { pageId })).json())).toEqual({ envelope: sealed, revision: 1 });
    const open = await call("GET", { pageId: await newPage() });
    expect([open.statusCode, codeOf(open)]).toEqual([409, "PAGE_NOT_LOCKED"]);
    expect((await call("GET", { pageId: newId() })).statusCode).toBe(404);
  });
});

describe("getPageLockSource", () => {
  it("returns the body once, not after the page is locked", async () => {
    const { pageId } = await lockedPage();
    const res = await call("GET", { pageId, path: "/source" });
    expect([res.statusCode, codeOf(res)]).toEqual([409, "PAGE_LOCKED"]);
  });
});

describe("lockPage", () => {
  it("answers with the locked page, and refuses a stale body and a weak key", async () => {
    const pageId = await newPage();
    const stale = await call("POST", { pageId }, { base: "0".repeat(64), ...sealedLock() });
    expect([stale.statusCode, codeOf(stale)]).toEqual([409, "STALE_VERSION"]);
    const sealed = envelope();
    const weak = { ...sealed, key: { ...sealed.key, kdf: { ...sealed.key.kdf, iterations: 1000 } } };
    expect((await call("POST", { pageId }, { base: "0".repeat(64), ...sealedLock(weak) })).statusCode).toBe(400);
    const { base } = PageLockSource.parse((await call("GET", { pageId, path: "/source" })).json());
    const res = LockPageResponse.parse((await call("POST", { pageId }, { base, ...sealedLock(sealed) })).json());
    expect(res).toMatchObject({ page: { id: pageId, locked: true }, revision: 1 });
  });
});

describe("saveLockedBody", () => {
  it("takes a body larger than the usual request limit", async () => {
    const { pageId, sealed } = await lockedPage();
    const body = { ...sealedBody(), ciphertext: Buffer.alloc(3 * 1024 * 1024, 7).toString("base64") };
    const res = await call("PUT", { pageId, path: "/body" }, { keyId: sealed.key.keyId, writeSecret: secretOf(sealed.key.keyId), baseRevision: 1, body });
    expect(LockRevisionResponse.parse(res.json())).toEqual({ revision: 2 });
    expect(PageLockState.parse((await call("GET", { pageId })).json()).envelope.body).toEqual(body);
  });
});

describe("changePageLockKey", () => {
  it("replaces the wrapped key and leaves the body", async () => {
    const { pageId, sealed } = await lockedPage();
    const { key } = envelope(sealed.key.keyId);
    expect((await call("PUT", { pageId, path: "/key" }, { writeSecret: secretOf(key.keyId), baseRevision: 1, key })).statusCode).toBe(200);
    expect(PageLockState.parse((await call("GET", { pageId })).json())).toEqual({ envelope: { ...sealed, key }, revision: 2 });
  });
});

describe("removePageLock", () => {
  it("stores the body readable again", async () => {
    const { pageId, sealed, ydoc } = await lockedPage();
    const res = await call("POST", { pageId, path: "/remove" }, { keyId: sealed.key.keyId, writeSecret: secretOf(sealed.key.keyId), baseRevision: 1, schemaVersion: 5, ydoc });
    expect(PageResponse.parse(res.json()).page.locked).toBeUndefined();
    expect(PageLockSource.parse((await call("GET", { pageId, path: "/source" })).json()).ydoc).toBe(ydoc);
  });
});
