import { and, eq } from "drizzle-orm";
import { PageLockKey, PageLockState, type PageId, type PageLockBody } from "@tn/core/contracts";
import type { Scoped, ScopedRead } from "../../../db/scoped.ts";
import { pageLocks } from "./tables.ts";

type DbRow = typeof pageLocks.$inferSelect;

const inPage = (s: { workspaceId: string }, pageId: PageId) => and(eq(pageLocks.workspaceId, s.workspaceId), eq(pageLocks.pageId, pageId));

function toState(row: DbRow): PageLockState {
  const body = { schemaVersion: row.schemaVersion, nonce: row.nonce.toString("base64"), ciphertext: row.ciphertext.toString("base64") };
  return PageLockState.parse({ envelope: { v: 1, key: row.key, body }, revision: row.revision });
}

const bodyColumns = (body: PageLockBody) => ({
  schemaVersion: body.schemaVersion,
  nonce: Buffer.from(body.nonce, "base64"),
  ciphertext: Buffer.from(body.ciphertext, "base64"),
});

export async function readLock(s: ScopedRead, pageId: PageId): Promise<PageLockState | null> {
  const [row] = await s.orm.select().from(pageLocks).where(inPage(s, pageId));
  return row === undefined ? null : toState(row);
}

export type LockHead = { keyId: string; revision: number; writeHash: Uint8Array };

/** Which lock and revision the page has, held until the transaction ends; without the body */
export async function headForUpdate(s: Scoped, pageId: PageId): Promise<LockHead | null> {
  const [row] = await s.tx.orm
    .select({ key: pageLocks.key, revision: pageLocks.revision, writeHash: pageLocks.writeHash })
    .from(pageLocks)
    .where(inPage(s, pageId))
    .for("update");
  return row === undefined ? null : { keyId: PageLockKey.parse(row.key).keyId, revision: row.revision, writeHash: row.writeHash };
}

type Stamp = { by: string; at: Date };

export async function insertLock(s: Scoped, pageId: PageId, o: { key: PageLockKey; writeHash: Buffer; body: PageLockBody } & Stamp): Promise<void> {
  const people = { createdBy: o.by, updatedBy: o.by, createdAt: o.at, updatedAt: o.at };
  await s.tx.orm.insert(pageLocks).values({ pageId, workspaceId: s.workspaceId, key: o.key, writeHash: o.writeHash, revision: 1, ...bodyColumns(o.body), ...people });
}

export async function updateLock(s: Scoped, pageId: PageId, o: { revision: number; key?: PageLockKey; body?: PageLockBody } & Stamp): Promise<void> {
  const set = { revision: o.revision, updatedBy: o.by, updatedAt: o.at, ...(o.key === undefined ? {} : { key: o.key }), ...(o.body === undefined ? {} : bodyColumns(o.body)) };
  await s.tx.orm.update(pageLocks).set(set).where(inPage(s, pageId));
}

export async function deleteLock(s: Scoped, pageId: PageId): Promise<void> {
  await s.tx.orm.delete(pageLocks).where(inPage(s, pageId));
}

