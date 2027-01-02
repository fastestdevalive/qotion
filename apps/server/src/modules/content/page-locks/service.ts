import { createHash, timingSafeEqual } from "node:crypto";
import {
  CollectionId,
  DOC_SCHEMA_VERSION,
  PAGE_LOCK_BODY_MAX_BYTES,
  PageId,
  storedPageUpdated,
  type ChangeLockKeyInput,
  type LockPageInput,
  type LockPageResponse,
  type LockRevisionResponse,
  type PageLockSource,
  type PageLockState,
  type PageResponse,
  type RemovePageLockInput,
  type SaveLockedBodyInput,
} from "@tn/core/contracts";
import type { AccessFacts } from "@tn/core/domain";
import * as Y from "yjs";
import { actorId, type ServiceCtx } from "../../../db/ctx.ts";
import { scoped, scopedRead, type Scoped } from "../../../db/scoped.ts";
import { runInTx } from "../../../db/tx.ts";
import { withWrite } from "../../../db/withWrite.ts";
import { AppError } from "../../../errors.ts";
import { op, type Op } from "../../workspaces/index.ts";
import { yDocToBlocks } from "../docs/blocks/convert.ts";
import type { LockGate } from "../docs/collab/lock-gate.ts";
import { upsertEditors } from "../docs/editors/repo.ts";
import { DOC_MIGRATIONS, runDocMigrations } from "../docs/migrate/runner.ts";
import { lockDoc, readDoc } from "../docs/store/repo.ts";
import { pageDocs } from "../docs/tables.ts";
import { enqueueDeriveBlocks } from "../pages/duplicate-helpers.ts";
import { createOpSupport, userActor, userOnly, type OpSupport, type PageServiceDeps } from "../pages/op-support.ts";
import { currentPage } from "../pages/replay.ts";
import { getPageForLockChange, hasCollectionRow, setPageLocked, type PageRow } from "../pages/repo.ts";
import { toSummary } from "../pages/summary.ts";
import { baseOf, erasePlaintext, findBlockers, lockDerive, type PlaintextDeps } from "./plaintext.ts";
import { deleteLock, headForUpdate, insertLock, readLock, updateLock, type LockHead } from "./repo.ts";

export type PageLockServiceDeps = Omit<PageServiceDeps, "db"> &
  PlaintextDeps & {
    db: PageServiceDeps["db"] & { pool: PageServiceDeps["write"]["pool"] };
    collab: LockGate & { flushDocs(pageIds: readonly PageId[]): Promise<void> };
  };

type On<T> = T & { pageId: PageId };
type Support = { deps: PageLockServiceDeps; sup: OpSupport };

/** The password is a person's: an agent never locks, saves or unlocks, whatever its rights on the page */
function peopleOnly<I, O>(run: (ctx: ServiceCtx, input: I, facts: AccessFacts) => Promise<O>) {
  return userOnly<I, O>(async (ctx, input, facts) => {
    if (ctx.actor.kind !== "user") throw new AppError("FORBIDDEN");
    return run(ctx, input, facts);
  });
}

function editOp<I, O>({ sup }: Support, run: (ctx: ServiceCtx, input: On<I>) => Promise<O>): Op<On<I>, O> {
  return op("page.update", (ctx, input) => sup.pageFacts(ctx, input.pageId), peopleOnly(run));
}

/** A lock with a password nobody else knows takes the page from everyone, and nothing but the password brings it back */
function lockingOp<I, O>({ sup }: Support, run: (ctx: ServiceCtx, input: On<I>) => Promise<O>): Op<On<I>, O> {
  return op("page.delete_forever", (ctx, input) => sup.pageFacts(ctx, input.pageId), peopleOnly(run));
}

async function livePage(s: Scoped, pageId: PageId): Promise<PageRow> {
  const page = await getPageForLockChange(s, pageId);
  if (page === null) throw new AppError("NOT_FOUND");
  if (page.trashedAt !== null) throw new AppError("PAGE_TRASHED");
  return page;
}

/** Databases, rows and row templates have copies of their text in other places (cards, cells): v1 leaves them out */
async function assertLockable(s: Scoped, page: PageRow): Promise<void> {
  if (page.locked) throw new AppError("PAGE_LOCKED");
  if (page.collectionId !== null || (await hasCollectionRow(s, CollectionId.parse(page.id)))) throw new AppError("PAGE_LOCK_BLOCKED");
}

/** The body as the store would load it, so what gets encrypted has the current document schema */
async function currentBody({ deps }: Support, ctx: ServiceCtx, pageId: PageId) {
  await deps.collab.flushDocs([pageId]);
  const read = () => readDoc(scopedRead(deps.db.orm, ctx.workspaceId), pageId);
  const row = await read();
  if (row === null || row.schemaVersion >= DOC_MIGRATIONS.target) return row;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, row.ydoc);
  await runDocMigrations(deps, { workspaceId: ctx.workspaceId, pageId, doc, registry: DOC_MIGRATIONS });
  return read();
}

function sourceOp(support: Support): Op<{ pageId: PageId }, PageLockSource> {
  const { deps } = support;
  return lockingOp(support, async (ctx, { pageId }) => {
    await runInTx(deps.db.pool, async (tx) => {
      const s = scoped(tx, ctx.workspaceId);
      await assertLockable(s, await livePage(s, pageId));
    });
    const row = await currentBody(support, ctx, pageId);
    if (row === null) throw new AppError("PAGE_LOCKED");
    const blockers = await findBlockers(deps, deps.db, { workspaceId: ctx.workspaceId, pageId, ydoc: row.ydoc });
    return { ydoc: Buffer.from(row.ydoc).toString("base64"), schemaVersion: row.schemaVersion, base: baseOf(row.ydoc), blockers };
  });
}

function lockedEvent(page: PageRow, locked: boolean) {
  const event = storedPageUpdated(page.teamId, { pageId: page.id, version: page.version, changed: { locked } });
  return { verb: locked ? "page.locked" : "page.unlocked", targetType: "page", targetId: page.id, teamId: page.teamId, event };
}

async function lockInTx({ deps }: Support, ctx: ServiceCtx, { s, input }: { s: Scoped; input: On<LockPageInput> }) {
  const { pageId, envelope, writeSecret } = input;
  // Same order as a derive run: its lock first, then the rows
  await lockDerive(s, pageId);
  await assertLockable(s, await livePage(s, pageId));
  const row = await lockDoc(s, pageId);
  if (row === null) throw new AppError("PAGE_LOCKED");
  // Someone wrote after the browser read the body it encrypted
  if (baseOf(row.ydoc) !== input.base || row.schemaVersion !== envelope.body.schemaVersion) throw new AppError("STALE_VERSION");
  const blockers = await findBlockers(deps, s.tx, { workspaceId: s.workspaceId, pageId, ydoc: row.ydoc });
  if (blockers.length > 0) throw new AppError("PAGE_LOCK_BLOCKED", undefined, { blockers });
  const by = actorId(ctx.actor);
  await insertLock(s, pageId, { key: envelope.key, writeHash: hashOf(writeSecret), body: envelope.body, by, at: ctx.now });
  await erasePlaintext(deps, s, pageId);
  const page = await setPageLocked(s, pageId, { locked: true, updatedBy: by, at: ctx.now });
  return { result: { page: toSummary(page), revision: 1 }, activity: lockedEvent(page, true) };
}

function lockOp(support: Support): Op<On<LockPageInput>, LockPageResponse> {
  const { deps } = support;
  return lockingOp(support, (ctx, input) =>
    deps.collab.whileFrozen(input.pageId, () =>
      withWrite(deps.write, ctx, {
        intent: { verb: "page.locked", targetType: "page", targetId: input.pageId },
        run: (_tx, s) => lockInTx(support, ctx, { s, input }),
        replay: async (_tx, s) => {
          const head = await headForUpdate(s, input.pageId);
          if (head === null) throw new AppError("PAGE_NOT_LOCKED");
          // Locked anew since: this answer would make the browser write with a key that fits nothing
          if (head.keyId !== input.envelope.key.keyId) throw new AppError("STALE_VERSION");
          return { page: toSummary(await currentPage(s, input.pageId)), revision: 1 };
        },
      }),
    ),
  );
}

function getOp({ deps, sup }: Support): Op<{ pageId: PageId }, PageLockState> {
  return op("page.read", (ctx, input) => sup.pageFacts(ctx, input.pageId), userOnly(async (ctx, { pageId }) => {
    const state = await readLock(scopedRead(deps.db.orm, ctx.workspaceId), pageId);
    if (state === null) throw new AppError("PAGE_NOT_LOCKED");
    return state;
  }));
}

type Written = { keyId: string; baseRevision: number; writeSecret: string };

/** The lock this write was made against, or a refusal: the browser then reads the newer state and merges */
async function currentHead(s: Scoped, pageId: PageId, by: Written): Promise<LockHead> {
  const page = await livePage(s, pageId);
  const head = page.locked ? await headForUpdate(s, pageId) : null;
  if (head === null) throw new AppError("PAGE_NOT_LOCKED");
  if (head.keyId !== by.keyId) throw new AppError("STALE_VERSION");
  if (!timingSafeEqual(head.writeHash, hashOf(by.writeSecret))) throw new AppError("WRONG_LOCK_KEY");
  if (head.revision !== by.baseRevision) throw new AppError("STALE_VERSION");
  return head;
}

/** The secret is random and as long as the hash, so it needs no salt and no slow hash */
const hashOf = (writeSecret: string): Buffer => createHash("sha256").update(Buffer.from(writeSecret, "base64")).digest();

/** The number is the client's word: one from the future would leave the page unreadable */
function assertKnownSchema(schemaVersion: number): void {
  if (schemaVersion > DOC_SCHEMA_VERSION) throw new AppError("VALIDATION_FAILED", "Unknown document schema version");
}

/** Like the saves of an open document, a body save is no `withWrite`: no activity row and no event per keystroke */
function saveBodyOp(support: Support): Op<On<SaveLockedBodyInput>, LockRevisionResponse> {
  const { deps } = support;
  return editOp(support, (ctx, input) =>
    runInTx(deps.db.pool, async (tx) => {
      const s = scoped(tx, ctx.workspaceId);
      const { pageId, body } = input;
      assertKnownSchema(body.schemaVersion);
      const head = await currentHead(s, pageId, input);
      const revision = head.revision + 1;
      const { userId } = userActor(ctx);
      await updateLock(s, pageId, { revision, body, by: userId, at: ctx.now });
      await upsertEditors(s, { pageId, userIds: [userId], now: ctx.now });
      return { revision };
    }),
  );
}

function changeKeyOp(support: Support): Op<On<ChangeLockKeyInput>, LockRevisionResponse> {
  const { deps } = support;
  return editOp(support, (ctx, { pageId, key, ...by }) =>
    runInTx(deps.db.pool, async (tx) => {
      const s = scoped(tx, ctx.workspaceId);
      const head = await currentHead(s, pageId, { ...by, keyId: key.keyId });
      const revision = head.revision + 1;
      await updateLock(s, pageId, { revision, key, by: actorId(ctx.actor), at: ctx.now });
      return { revision };
    }),
  );
}

/** The decoded state of a document, or a refusal: once stored, a broken one could never be opened again */
function readableBody(base64: string): Buffer {
  const ydoc = Buffer.from(base64, "base64");
  if (ydoc.byteLength > PAGE_LOCK_BODY_MAX_BYTES) throw new AppError("DOC_TOO_LARGE");
  try {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, ydoc);
    yDocToBlocks(doc);
  } catch {
    throw new AppError("VALIDATION_FAILED", "The body is not a document");
  }
  return ydoc;
}

function removeOp(support: Support): Op<On<RemovePageLockInput>, PageResponse> {
  const { deps } = support;
  return editOp(support, async (ctx, input) => {
    const { pageId, schemaVersion } = input;
    assertKnownSchema(schemaVersion);
    const ydoc = readableBody(input.ydoc);
    return withWrite(deps.write, ctx, {
      intent: { verb: "page.unlocked", targetType: "page", targetId: pageId },
      run: async (_tx, s) => {
        await lockDerive(s, pageId);
        await currentHead(s, pageId, input);
        await deleteLock(s, pageId);
        await s.tx.orm.insert(pageDocs).values({ pageId, workspaceId: s.workspaceId, ydoc, schemaVersion, updatedAt: ctx.now });
        const page = await setPageLocked(s, pageId, { locked: false, updatedBy: actorId(ctx.actor), at: ctx.now });
        await enqueueDeriveBlocks(s, deps.write.jobs, pageId);
        return { result: { page: toSummary(page) }, activity: lockedEvent(page, false) };
      },
      replay: async (_tx, s) => ({ page: toSummary(await currentPage(s, pageId)) }),
    });
  });
}

export function createPageLockService(deps: PageLockServiceDeps) {
  const support = { deps, sup: createOpSupport(deps) };
  return {
    source: sourceOp(support),
    lock: lockOp(support),
    get: getOp(support),
    saveBody: saveBodyOp(support),
    changeKey: changeKeyOp(support),
    remove: removeOp(support),
  };
}

export type PageLockService = ReturnType<typeof createPageLockService>;
