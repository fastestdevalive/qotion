import type { UserId } from "@tn/core/contracts";
import { z } from "zod";
import { removeOfflineAccount } from "./accounts.ts";
import { closeUserResources, getUserDb, markUserWiped, USER_STORES } from "./db.ts";
import { clearUserPending } from "./pending.ts";
import { docNames, userDbName } from "./keys.ts";
import { unlockUser } from "./sessionLock.ts";

export const PENDING_WIPE_KEY = "tn:v1:pending-wipe";
export const BLOCKED_WIPE_TIMEOUT_MS = 2000;

const PendingWipeList = z.array(z.string());

export interface WipeLogger {
  error(message: string, ...args: unknown[]): void;
}

export interface WipeOptions {
  idb?: IDBFactory;
  storage?: Storage | null;
  wait?: (ms: number) => Promise<void>;
  blockedTimeoutMs?: number;
  logger?: WipeLogger;
}

function defaultIdb(): IDBFactory | null {
  return typeof indexedDB !== "undefined" ? indexedDB : null;
}

function defaultStorage(): Storage | null {
  return typeof localStorage !== "undefined" ? localStorage : null;
}

function readPendingWipes(storage: Storage | null): string[] {
  if (storage === null) return [];
  const raw = storage.getItem(PENDING_WIPE_KEY);
  if (raw === null) return [];
  try {
    const parsed = PendingWipeList.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function writePendingWipes(storage: Storage | null, names: readonly string[]): void {
  if (storage === null) return;
  const unique = [...new Set(names)];
  if (unique.length === 0) {
    storage.removeItem(PENDING_WIPE_KEY);
  } else {
    storage.setItem(PENDING_WIPE_KEY, JSON.stringify(unique));
  }
}

function recordPendingWipe(storage: Storage | null, dbName: string): void {
  const existing = readPendingWipes(storage);
  if (!existing.includes(dbName)) {
    writePendingWipes(storage, [...existing, dbName]);
  }
}

function clearPendingWipe(storage: Storage | null, dbName: string): void {
  const existing = readPendingWipes(storage);
  if (existing.includes(dbName)) {
    writePendingWipes(
      storage,
      existing.filter((entry) => entry !== dbName),
    );
  }
}

/** Removes every `tn:v1:` key that has the user id as a `:` segment, so keys added later are covered too. */
function removeUserKeys(storage: Storage, userId: UserId): void {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    if (key?.startsWith("tn:v1:") && `${key}:`.includes(`:${userId}:`)) storage.removeItem(key);
  }
}

/** Deletes one IndexedDB database, bounding `onblocked` waits and recording blocked DBs for boot retry. */
function deleteDbWithTimeout(dbName: string, options: WipeOptions): Promise<boolean> {
  const idb = options.idb ?? defaultIdb();
  if (idb === null) return Promise.resolve(true);
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  const logger = options.logger ?? console;
  const timeoutMs = options.blockedTimeoutMs ?? BLOCKED_WIPE_TIMEOUT_MS;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const finish = (deleted: boolean): void => {
      if (settled) return;
      settled = true;
      if (timerId !== null) clearTimeout(timerId);
      if (!deleted) recordPendingWipe(storage, dbName);
      resolve(deleted);
    };

    const req = idb.deleteDatabase(dbName);
    req.onsuccess = () => {
      // Also when it comes after the timeout, or the next start would delete a copy made since.
      clearPendingWipe(storage, dbName);
      finish(true);
    };
    req.onerror = () => {
      logger.error(`Failed to delete IndexedDB database "${dbName}"`, req.error);
      finish(false);
    };
    req.onblocked = () => {
      const onTimeout = (): void => {
        if (settled) return;
        logger.error(`IndexedDB deleteDatabase blocked for "${dbName}" after ${timeoutMs}ms`);
        finish(false);
      };
      if (options.wait !== undefined) {
        void options.wait(timeoutMs).then(onTimeout);
      } else if (timerId === null) {
        timerId = setTimeout(onTimeout, timeoutMs);
      }
    };
  });
}

/** Names of every page copy of the user that is present; none where the browser cannot list databases. */
export async function listUserDocDbNames(userId: UserId, idb: IDBFactory | null = defaultIdb()): Promise<string[]> {
  if (idb === null || typeof idb.databases !== "function") return [];
  const prefix = `${userDbName(userId)}:`;
  const all = await idb.databases();
  const names: string[] = [];
  for (const info of all) {
    if (typeof info.name === "string" && info.name.startsWith(prefix)) {
      names.push(info.name);
    }
  }
  return names;
}

/** Names of the user's database and every per-doc database still present (per `indexedDB.databases()`). */
async function listUserDbNames(userId: UserId, idb: IDBFactory | null): Promise<string[]> {
  const own = userDbName(userId);
  const all = await listUserDocDbNames(userId, idb);
  if (idb === null || typeof idb.databases !== "function") return [own, ...all];
  const present = (await idb.databases()).some((info) => info.name === own);
  return present ? [own, ...all] : all;
}

/**
 * Wipes all offline data for `userId`: blocks any further database open for that user (a late writer must not
 * recreate it), closes resources, deletes user & doc DBs, and clears localStorage.
 */
export async function wipeUser(userId: UserId, options: WipeOptions = {}): Promise<void> {
  const logger = options.logger ?? console;
  const idb = options.idb ?? defaultIdb();
  const storage = options.storage !== undefined ? options.storage : defaultStorage();

  markUserWiped(userId);
  clearUserPending(userId);
  try {
    await closeUserResources(userId);
  } catch (err) {
    logger.error(`Failed closing resources for user ${userId}`, err);
  }

  // The user database is always attempted (a fake factory may not list it); a second pass catches a database
  // created by an open that was already in flight when the wipe began.
  const first = new Set([userDbName(userId), ...(await listUserDocDbNames(userId, idb))]);
  const blocked = new Set<string>();
  for (const name of first) if (!(await deleteDbWithTimeout(name, options))) blocked.add(name);
  for (const name of await listUserDbNames(userId, idb)) {
    if (!blocked.has(name)) await deleteDbWithTimeout(name, options);
  }

  if (storage !== null) {
    removeUserKeys(storage, userId);
  }
  removeOfflineAccount(userId, storage);
  // A user whose data is gone is no longer asked to sign in again (`tn:v1:reauth` names them in its value).
  unlockUser(userId);
}

/** Wipes one workspace's cached responses, outbox, failed items, and doc DBs for `userId`. */
export async function wipeWorkspace(
  userId: UserId,
  workspaceId: string,
  options: WipeOptions = {},
): Promise<void> {
  const db = await getUserDb(userId);
  const pageIds = await db.getAllKeysFromIndex("docs", "byWorkspace", workspaceId);
  const docDbNames = await listPageDbNames(userId, pageIds, options.idb ?? defaultIdb());

  const tx = db.transaction([...USER_STORES], "readwrite");
  for (const storeName of USER_STORES) {
    const index = tx.objectStore(storeName).index("byWorkspace");
    const keys = await index.getAllKeys(workspaceId);
    for (const key of keys) {
      await tx.objectStore(storeName).delete(key);
    }
  }
  await tx.done;

  for (const docDb of docDbNames) {
    await deleteDbWithTimeout(docDb, options);
  }
}

/** Every database that may hold one of the pages: any schema version's, whichever one the page's row names. */
async function listPageDbNames(userId: UserId, pageIds: readonly string[], idb: IDBFactory | null): Promise<Set<string>> {
  const newer = (await listUserDocDbNames(userId, idb)).filter((name) =>
    pageIds.some((pageId) => name.startsWith(`${userDbName(userId)}:${pageId}:s`)),
  );
  return new Set([...pageIds.flatMap((pageId) => docNames(userId, pageId)), ...newer]);
}

/** Deletes every copy this browser has of one page body. Its row goes last: a wipe cut short is then found again */
export async function wipeDoc(userId: UserId, pageId: string, options: WipeOptions = {}): Promise<void> {
  for (const name of await listPageDbNames(userId, [pageId], options.idb ?? defaultIdb())) await deleteDbWithTimeout(name, options);
  await (await getUserDb(userId)).delete("docs", pageId);
}

/** Retries any IndexedDB deletions that were previously blocked (called at boot). */
export async function retryPendingWipes(options: WipeOptions = {}): Promise<void> {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  const pending = readPendingWipes(storage);
  for (const dbName of pending) {
    await deleteDbWithTimeout(dbName, options);
  }
}

/** Returns an `onAccountLost` callback that wipes the lost user's offline namespace. */
export function createAccountLostHandler(options: WipeOptions = {}): (userId: UserId) => Promise<void> {
  return (userId) => wipeUser(userId, options);
}
