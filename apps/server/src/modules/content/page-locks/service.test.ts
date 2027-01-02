import { PageId, type PageLockEnvelope, type UserId, type WorkspaceId } from "@tn/core/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedPage } from "../../../../test/harness/content.ts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { envelope, sealedLock, secretOf } from "../../../../test/integration/page-locks.helpers.ts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { assertEveryMethodIsOp } from "../../workspaces/index.ts";
import { userCtx } from "../../workspaces/test-helpers.ts";
import { seedPagesWorld } from "../pages/test-helpers.ts";
import { createTestLocks } from "./test-helpers.ts";

const db = getTestDb();
const { locks, pages, refs } = createTestLocks(db);

type World = Awaited<ReturnType<typeof seedPagesWorld>>;
let world: World;
const as = (userId: UserId, workspaceId: WorkspaceId = world.workspaceId): ServiceCtx => userCtx({ userId, workspaceId });
const page = (teamId = world.teamId): Promise<PageId> => seedPage(db.orm, { workspaceId: world.workspaceId, teamId, createdBy: world.ownerId });

const byOf = ({ key: { keyId } }: PageLockEnvelope) => ({ keyId, writeSecret: secretOf(keyId) });

async function locked(teamId = world.teamId): Promise<{ pageId: PageId; sealed: PageLockEnvelope }> {
  const pageId = await page(teamId);
  const sealed = envelope();
  const { base } = await locks.source(as(world.ownerId), { pageId });
  await locks.lock(as(world.ownerId), { pageId, base, ...sealedLock(sealed) });
  return { pageId, sealed };
}

beforeAll(async () => {
  world = await seedPagesWorld(db);
});

afterAll(async () => {
  await closeTestDb();
});

describe("page lock service", () => {
  it("guards every method", () => {
    expect(() => assertEveryMethodIsOp(locks)).not.toThrow();
  });

  it("records the lock and tells open clients, without a word of the body", async () => {
    const { pageId } = await locked();
    const { rows } = await db.pool.query(`SELECT verb, event FROM activity WHERE target_id = $1`, [pageId]);
    expect(rows).toEqual([{ verb: "page.locked", event: expect.objectContaining({ event: "page.updated", changed: { locked: true } }) }]);
    expect(pages.messages.at(-1)).toMatchObject({ verb: "page.locked", targetId: pageId });
    expect(refs.at(-1)).toEqual([]);
  });

  it("is a 404 for another workspace and for a team the user cannot see", async () => {
    const { pageId, sealed } = await locked(world.privateTeamId);
    const foreign = await seedPagesWorld(db);
    const save = { pageId, ...byOf(sealed), baseRevision: 1, body: sealed.body };
    for (const ctx of [as(world.memberId), as(foreign.ownerId, foreign.workspaceId), as(world.ownerId, foreign.workspaceId)]) {
      await expect(locks.get(ctx, { pageId })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(locks.saveBody(ctx, save)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(locks.changeKey(ctx, { pageId, writeSecret: secretOf(sealed.key.keyId), baseRevision: 1, key: sealed.key })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(locks.remove(ctx, { ...save, schemaVersion: 1, ydoc: "AAA=" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("lets an agent read the ciphertext and nothing more", async () => {
    const { pageId, sealed } = await locked();
    const agent: ServiceCtx = { ...as(world.ownerId), actor: { kind: "agent", userId: world.ownerId, clientId: "c1", scope: "read_write" } };
    expect((await locks.get(agent, { pageId })).revision).toBe(1);
    const open = await page();
    await expect(locks.source(agent, { pageId: open })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(locks.lock(agent, { pageId: open, base: "0".repeat(64), ...sealedLock(sealed) })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(locks.saveBody(agent, { pageId, ...byOf(sealed), baseRevision: 1, body: sealed.body })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(locks.remove(agent, { pageId, ...byOf(sealed), baseRevision: 1, schemaVersion: 1, ydoc: "AAA=" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("answers a repeated lock with the lock it made, and refuses a second one", async () => {
    const pageId = await page();
    const ctx = as(world.ownerId);
    const { base } = await locks.source(ctx, { pageId });
    const input = { pageId, base, ...sealedLock() };
    const first = await locks.lock(ctx, input);
    expect(await locks.lock(ctx, input)).toEqual(first);
    expect(first.page.locked).toBe(true);
    await expect(locks.lock(as(world.ownerId), input)).rejects.toMatchObject({ code: "PAGE_LOCKED" });
  });

  it("does not answer a repeated lock with the lock somebody made since", async () => {
    const pageId = await page();
    const first = { ctx: as(world.ownerId), sealed: envelope() };
    const { base, ydoc } = await locks.source(first.ctx, { pageId });
    await locks.lock(first.ctx, { pageId, base, ...sealedLock(first.sealed) });
    await locks.remove(as(world.ownerId), { pageId, ...byOf(first.sealed), baseRevision: 1, schemaVersion: 5, ydoc });
    await locks.lock(as(world.ownerId), { pageId, base: (await locks.source(as(world.ownerId), { pageId })).base, ...sealedLock() });
    await expect(locks.lock(first.ctx, { pageId, base, ...sealedLock(first.sealed) })).rejects.toMatchObject({ code: "STALE_VERSION" });
  });

  it("does not save into a page in Trash, or a body of a newer editor", async () => {
    const { pageId, sealed } = await locked();
    const save = { pageId, ...byOf(sealed), baseRevision: 1, body: sealed.body };
    await expect(locks.saveBody(as(world.ownerId), { ...save, body: { ...sealed.body, schemaVersion: 999 } })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await db.pool.query(`UPDATE pages SET trashed_at = now(), trashed_root_id = id WHERE id = $1`, [pageId]);
    await expect(locks.saveBody(as(world.ownerId), save)).rejects.toMatchObject({ code: "PAGE_TRASHED" });
  });
});
