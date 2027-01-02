import { CollabStatelessMessage } from "@tn/core/contracts";
import { batchRights, NO_RIGHTS, readOnlyReason, rightsKey } from "../auth/evaluate.ts";
import { CLOSE_FORBIDDEN, CLOSE_SESSION_INVALID } from "./limits.ts";
import type { Registry } from "./registry.ts";
import type { CollabDeps, DocEntry, ReadOnlyReason, SocketInfo } from "./types.ts";

export type EnforceDeps = Pick<CollabDeps, "access" | "pagesPort"> & { registry: Registry };

function send(entry: DocEntry, message: CollabStatelessMessage): void {
  entry.connection?.sendStateless(JSON.stringify(CollabStatelessMessage.parse(message)));
}

/** Makes the connection read-only for `reason` (or writable for null) and tells the client when that changed. */
export function applyReadOnly(entry: DocEntry, reason: ReadOnlyReason | null): void {
  if (entry.readOnlyReason === reason) return;
  entry.readOnlyReason = reason;
  if (entry.connection === undefined) return;
  entry.connection.readOnly = entry.frozen || reason !== null;
  send(entry, reason === null ? { type: "writable" } : { type: "read-only", reason });
}

/**
 * Applies the entry's current decision to a freshly established connection and tells the client why it is
 * read-only. A recheck that ran while the document was loading only stored its decision on the entry.
 */
export function announceReadOnly(entry: DocEntry): void {
  if (entry.connection !== undefined) entry.connection.readOnly = entry.frozen || entry.readOnlyReason !== null;
  if (entry.readOnlyReason !== null) send(entry, { type: "read-only", reason: entry.readOnlyReason });
}

/** Thawing tells the client it may write, which makes it send again what was refused meanwhile */
export function setFrozen(entry: DocEntry, frozen: boolean): void {
  entry.frozen = frozen;
  if (entry.connection === undefined) return;
  entry.connection.readOnly = frozen || entry.readOnlyReason !== null;
  if (!frozen && entry.readOnlyReason === null) send(entry, { type: "writable" });
}

/** A WebSocket close code and the short reason the client sees. */
export type CloseWith = { code: number; reason: string };

export const FORBIDDEN: CloseWith = { code: CLOSE_FORBIDDEN, reason: "forbidden" };
export const ACCESS_CHANGED: CloseWith = { code: CLOSE_FORBIDDEN, reason: "access-changed" };
export const PAGE_LOCKED: CloseWith = { code: CLOSE_FORBIDDEN, reason: "page-locked" };
export const SESSION_ENDED: CloseWith = { code: CLOSE_FORBIDDEN, reason: "session-ended" };
export const SESSION_INVALID: CloseWith = { code: CLOSE_SESSION_INVALID, reason: "session-invalid" };

/** Closes one document connection; the socket goes too when it has nothing else open. */
export function closeEntry(registry: Registry, entry: DocEntry, why: CloseWith): void {
  entry.closing = true;
  entry.connection?.close(why);
  const all = registry.entriesOfSocket(entry.info);
  if (all.every((e) => e.closing) && entry.info.claims.size <= all.length) entry.info.socket.close(why.code, why.reason);
}

export function closeSocket(registry: Registry, info: SocketInfo, why: CloseWith): void {
  for (const entry of registry.entriesOfSocket(info)) entry.closing = true;
  info.socket.close(why.code, why.reason);
}

/**
 * Re-evaluates access for open (connection, page) pairs from the database, in one batch: page facts once per
 * page, tenancy once per distinct (user, team). No read access (or a deleted page) closes the connection; no
 * write access, a trashed page or a fixed reason makes it read-only; otherwise it is writable again.
 */
export async function recheckEntries(deps: EnforceDeps, entries: readonly DocEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const pages = await deps.pagesPort.getFactsMany([...new Set(entries.map((e) => e.pageId))]);
  const rights = await batchRights(deps, entries.map((e) => ({ userId: e.userId, pageId: e.pageId })), pages);
  for (const entry of entries) {
    // Closed, or replaced by a newer connection, while the reads were in flight.
    if (deps.registry.getEntry(entry.socketId, entry.pageId) !== entry || entry.closing) continue;
    const page = pages.get(entry.pageId);
    const own = rights.get(rightsKey(entry.userId, entry.pageId)) ?? NO_RIGHTS;
    if (page === undefined || !own.canRead) {
      closeEntry(deps.registry, entry, FORBIDDEN);
      continue;
    }
    if (page.locked) {
      closeEntry(deps.registry, entry, PAGE_LOCKED);
      continue;
    }
    applyReadOnly(entry, readOnlyReason(page, own, entry.fixed));
  }
}
