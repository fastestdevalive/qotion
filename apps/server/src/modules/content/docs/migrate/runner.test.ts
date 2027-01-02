import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { DOC_EDIT_VERSIONS, DOC_FRAGMENT } from "@tn/core/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { FIXED_NOW } from "../../../../../test/harness/clock.ts";
import { closeTestDb, getTestDb } from "../../../../../test/harness/db.ts";
import { blocksToYDoc, yDocToBlocks } from "../blocks/convert.ts";
import { seedWorld } from "../collab/test-helpers.ts";
import { pageDocs } from "../tables.ts";
import { DOC_MIGRATIONS, runDocMigrations, stampOnly, type DocMigrationRegistry } from "./runner.ts";

afterAll(closeTestDb);

const MIGRATED_AT = new Date(FIXED_NOW.getTime() + 1000);

function deps() {
  return { db: getTestDb(), now: () => MIGRATED_AT };
}

function v2Registry(calls: { count: number }): DocMigrationRegistry {
  return {
    target: 2,
    steps: [
      {
        from: 1,
        to: 2,
        up: (doc) => {
          calls.count += 1;
          doc.getMap("m").set("migrated", true);
        },
      },
    ],
  };
}

it("names every version that edits documents, so that the browser opens no locked page of before it", () => {
  expect(DOC_MIGRATIONS.steps.filter(({ up }) => up !== stampOnly).map(({ to }) => to)).toEqual(DOC_EDIT_VERSIONS);
});

async function storedRow(pageId: string) {
  const [row] = await getTestDb().orm.select().from(pageDocs).where(eq(pageDocs.pageId, pageId));
  if (row === undefined) throw new Error("row missing");
  return row;
}

describe("runDocMigrations", () => {
  it("stamps a v1 doc as current, once", async () => {
    const w = await seedWorld();
    const result = await runDocMigrations(deps(), {
      workspaceId: w.workspaceId,
      pageId: w.pageId,
      doc: new Y.Doc(),
      registry: DOC_MIGRATIONS,
    });
    expect(result).toEqual({ migrated: true, version: 6 });
    expect((await storedRow(w.pageId)).schemaVersion).toBe(6);
    expect(
      await runDocMigrations(deps(), { workspaceId: w.workspaceId, pageId: w.pageId, doc: new Y.Doc(), registry: DOC_MIGRATIONS }),
    ).toEqual({ migrated: false, version: 6 });
  });

  it("stamps a v3 doc as current without editing it", async () => {
    const w = await seedWorld();
    const before = blocksToYDoc([{ id: "a", type: "paragraph", content: "kept" }]);
    await getTestDb()
      .orm.update(pageDocs)
      .set({ ydoc: Buffer.from(Y.encodeStateAsUpdate(before)), schemaVersion: 3 })
      .where(eq(pageDocs.pageId, w.pageId));
    const doc = new Y.Doc();

    const result = await runDocMigrations(deps(), { workspaceId: w.workspaceId, pageId: w.pageId, doc, registry: DOC_MIGRATIONS });

    expect(result).toEqual({ migrated: true, version: 6 });
    expect((await storedRow(w.pageId)).schemaVersion).toBe(6);
    expect(yDocToBlocks(doc)).toEqual(yDocToBlocks(before));
  });

  it("seeds an empty v2 doc with one group holding the seed block", async () => {
    const w = await seedWorld();
    await getTestDb()
      .orm.update(pageDocs)
      .set({ ydoc: Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())), schemaVersion: 2 })
      .where(eq(pageDocs.pageId, w.pageId));
    const doc = new Y.Doc();

    await runDocMigrations(deps(), { workspaceId: w.workspaceId, pageId: w.pageId, doc, registry: DOC_MIGRATIONS });

    const stored = new Y.Doc();
    Y.applyUpdate(stored, (await storedRow(w.pageId)).ydoc);
    for (const loaded of [doc, stored]) {
      expect(loaded.getXmlFragment(DOC_FRAGMENT).length).toBe(1);
      expect(yDocToBlocks(loaded).map((block) => block.id)).toEqual(["seed-block"]);
    }
  });

  it("merges a second root group into the first, once", async () => {
    const w = await seedWorld();
    // Two clients seeding the same empty doc, with the text typed by the second.
    const [a, b] = [new Y.Doc(), new Y.Doc()];
    [a.clientID, b.clientID] = [10, 20];
    Y.applyUpdate(a, Y.encodeStateAsUpdate(blocksToYDoc([{ id: "a", type: "paragraph" }])));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(blocksToYDoc([{ id: "b", type: "paragraph", content: "typed by B" }])));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    expect(a.getXmlFragment(DOC_FRAGMENT).length).toBe(2);
    await getTestDb()
      .orm.update(pageDocs)
      .set({ ydoc: Buffer.from(Y.encodeStateAsUpdate(a)), schemaVersion: 2 })
      .where(eq(pageDocs.pageId, w.pageId));
    const load = async () => {
      const doc = new Y.Doc();
      const input = { workspaceId: w.workspaceId, pageId: w.pageId, doc, registry: DOC_MIGRATIONS };
      return { result: await runDocMigrations(deps(), input), doc };
    };

    const first = await load();
    expect(first.result).toEqual({ migrated: true, version: 6 });
    expect(first.doc.getXmlFragment(DOC_FRAGMENT).length).toBe(1);
    const blocks = yDocToBlocks(first.doc);
    expect(blocks.map((block) => block.id).sort()).toEqual(["a", "b"]);
    expect(JSON.stringify(blocks)).toContain("typed by B");

    const second = await load();
    expect(second.result).toEqual({ migrated: false, version: 6 });
    expect(yDocToBlocks(second.doc)).toEqual(blocks);
  });

  it("runs an injected v1 to v2 step once when two loads race (compare-and-set)", async () => {
    const w = await seedWorld();
    const calls = { count: 0 };
    const registry = v2Registry(calls);
    const run = () => {
      const doc = new Y.Doc();
      return runDocMigrations(deps(), { workspaceId: w.workspaceId, pageId: w.pageId, doc, registry }).then((result) => ({
        result,
        doc,
      }));
    };

    const [first, second] = await Promise.all([run(), run()]);

    expect(calls.count).toBe(1);
    expect([first.result.migrated, second.result.migrated].sort()).toEqual([false, true]);
    // The loser adopts the winner's migrated state instead of ending up with an unmigrated doc.
    expect(first.doc.getMap("m").get("migrated")).toBe(true);
    expect(second.doc.getMap("m").get("migrated")).toBe(true);
    const row = await storedRow(w.pageId);
    expect(row.schemaVersion).toBe(2);
    expect(row.updatedAt).toEqual(MIGRATED_AT);
    const stored = new Y.Doc();
    Y.applyUpdate(stored, row.ydoc);
    expect(stored.getMap("m").get("migrated")).toBe(true);
  });

  it("fails loudly when the registry has no step for a stored version", async () => {
    const w = await seedWorld();
    await expect(
      runDocMigrations(deps(), {
        workspaceId: w.workspaceId,
        pageId: w.pageId,
        doc: new Y.Doc(),
        registry: { target: 3, steps: [{ from: 2, to: 3, up: () => undefined }] },
      }),
    ).rejects.toThrow("no doc migration from schema version 1");
    expect((await storedRow(w.pageId)).schemaVersion).toBe(1);
  });
});
