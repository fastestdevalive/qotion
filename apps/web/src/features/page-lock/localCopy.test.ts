import "fake-indexeddb/auto";
import { DOC_SCHEMA_VERSION } from "@tn/core/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { closeUserResources, getUserDb } from "../../common/offline/db.ts";
import { docNames, userDbName } from "../../common/offline/keys.ts";
import { localCopy } from "./localCopy.ts";
import { ref, textOf } from "./testServer.ts";

const [oldest = "", current = ""] = docNames(ref.userId, ref.pageId);
const prefix = `${userDbName(ref.userId)}:`;

const names = async (): Promise<string[]> => (await indexedDB.databases()).flatMap(({ name }) => (name?.startsWith(prefix) === true ? [name] : []));

async function store(name: string, text: string): Promise<void> {
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(name, doc);
  await persistence.whenSynced;
  doc.getText("t").insert(0, text);
  await persistence.destroy();
}

async function register(docName: string): Promise<void> {
  const row = { v: 1 as const, docName, workspaceId: ref.workspaceId, pending: true, updatedAt: "2026-12-09T10:00:00.000Z" };
  await (await getUserDb(ref.userId)).put("docs", row, ref.pageId);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await localCopy.drop(ref);
  await closeUserResources(ref.userId);
});

describe("the copy this browser keeps of a page that is locked now", () => {
  it("brings the unsent edits of an older editor too, and leaves nothing readable behind", async () => {
    await store(oldest, "typed in the old tab");
    await store(current, "typed in the new tab");
    await register(oldest);
    const doc = new Y.Doc();
    await localCopy.mergeInto(ref, doc);
    expect(textOf(doc)).toContain("typed in the old tab");
    expect(textOf(doc)).toContain("typed in the new tab");
    await localCopy.drop(ref);
    expect(await names()).toEqual([]);
  });

  it("misses nothing while the replay of unsent edits moves them to the current copy", async () => {
    await store(oldest, "typed in the old tab");
    await register(oldest);
    const open = indexedDB.open.bind(indexedDB);
    const spy = vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
      if (name !== oldest) return open(name, version);
      const late = {} as IDBOpenDBRequest;
      spy.mockRestore();
      void store(current, "typed in the old tab").then(async () => {
        await new Promise((resolve) => (indexedDB.deleteDatabase(oldest).onsuccess = resolve));
        const real = open(name, version);
        real.onupgradeneeded = (event) => late.onupgradeneeded?.(event);
        real.onerror = (event) => late.onerror?.(event);
        Object.defineProperties(late, { transaction: { get: () => real.transaction }, error: { get: () => real.error } });
      });
      return late;
    });
    const doc = new Y.Doc();
    await localCopy.mergeInto(ref, doc);
    expect(textOf(doc)).toBe("typed in the old tab");
  });

  it("makes no database for a page it has no copy of", async () => {
    await localCopy.mergeInto(ref, new Y.Doc());
    expect(await names()).toEqual([]);
  });

  it("is not opened by an editor older than the one that left unsent edits", async () => {
    const newer = `${oldest}:s${DOC_SCHEMA_VERSION + 1}`;
    await store(newer, "from the next version");
    await register(newer);
    await expect(localCopy.mergeInto(ref, new Y.Doc())).rejects.toThrow("Reload to go on");
    expect(await names()).toEqual([newer]);
  });

  it("is not merged when it misses an upgrade only the server can do", async () => {
    await register(`${oldest}:s2`);
    await expect(localCopy.mergeInto(ref, new Y.Doc())).rejects.toThrow("older version of the app");
  });

  it("does not pass for merged when it cannot be read", async () => {
    await store(oldest, "typed in the old tab");
    await register(oldest);
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
      if (name === oldest) throw new DOMException("disk", "UnknownError");
      return open(name, version);
    });
    await expect(localCopy.mergeInto(ref, new Y.Doc())).rejects.toThrow("could not be read");
  });
});
