import { wrap, type IDBPDatabase } from "idb";

/** The object store y-indexeddb keeps a document's updates in. */
export const UPDATES = "updates";

/** Opens a database without creating it: null when there is none. */
export function openExisting(name: string): Promise<IDBPDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    let missing = false;
    request.onupgradeneeded = () => {
      missing = true;
      // An aborted creation leaves no database behind.
      request.transaction?.abort();
    };
    request.onerror = (event) => {
      event.preventDefault();
      if (missing) resolve(null);
      else reject(request.error ?? new Error(`could not open ${name}`));
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab is wiping it.
      db.onversionchange = () => db.close();
      resolve(wrap(db));
    };
  });
}

/** The Yjs updates in one page copy, which stays as it is; none when there is no such copy. */
export async function readUpdates(name: string): Promise<Uint8Array[]> {
  const db = await openExisting(name);
  if (db === null) return [];
  try {
    const stored: unknown[] = db.objectStoreNames.contains(UPDATES) ? await db.getAll(UPDATES) : [];
    return stored.map((update) => {
      if (!(update instanceof Uint8Array)) throw new Error(`${name} holds something else than updates`);
      return update;
    });
  } finally {
    db.close();
  }
}
