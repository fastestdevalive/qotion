import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CollectionId, PageId, parseNotionExport, RowId, type FileItem, type NotionExport } from "@tn/core/contracts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { storedBlocks } from "../../../../test/harness/stored-blocks.ts";
import type { Fetch } from "../../../infra/fetch/port.ts";
import { seedWorkspace, userCtx } from "../../workspaces/test-helpers.ts";
import { startImportHarness, type ImportHarness } from "../__parity__/harness.ts";
import { notionExternalId } from "./refs.ts";

// A run writes every row first, then bodies, covers, files, the database header and templates. These tests stop a
// run in between and check what the next one does.

const HOSTED = "https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/file-1/brief.pdf";
const COVER = "https://images.example.com/cover.jpg";
const OWN_COVER = "https://images.example.com/own.jpg";
const OWN_FILES: FileItem[] = [{ kind: "link", url: "https://example.com/own.pdf", name: "Own" }];

/** Runs once, while a file is being downloaded. */
let meanwhile: (() => Promise<unknown>) | undefined;

let requested: string[] = [];

const fetch: Fetch = {
  request: async ({ url }) => {
    requested.push(url);
    const act = meanwhile;
    meanwhile = undefined;
    await act?.();
    return { status: 200, headers: { "content-type": "application/pdf" }, body: Buffer.from("%PDF-1.4\n%%EOF\n") };
  },
};

const body = (text: string) => [{ type: "paragraph", content: [{ type: "text", text }] }];
const row = (id: string, day: number, after: string[] = []) => ({
  id,
  createdTime: `2026-01-0${day}T00:00:00Z`,
  cover: { type: "external", url: COVER },
  props: {
    Name: { type: "rich_text", spans: [{ text: id }] },
    Files: { type: "files", files: [{ url: `${HOSTED}?sig=1`, name: "Brief.pdf" }] },
    After: { type: "relation", notionPageIds: after },
  },
});

const source: NotionExport = parseNotionExport({
  v: 1,
  source: "api",
  database: { id: "db-resume", title: "Trips", icon: "🧳", cover: { type: "external", url: COVER } },
  properties: [
    { name: "Name", type: "title", notionType: "title" },
    { name: "Files", type: "files", notionType: "files" },
    { name: "After", type: "relation", notionType: "relation", relation: { targetNotionDatabaseId: "db-resume" } },
  ],
  views: [],
  rows: [row("row-1", 1), row("row-2", 2, ["row-1"]), row("row-3", 3), row("row-4", 4)],
  // row-4 has no text in Notion.
  bodies: { "row-1": body("First"), "row-2": body("Second"), "row-3": body("Third"), "tpl-1": body("Template text") },
  templates: [{ id: "tpl-1", name: "New trip", isDefault: false, icon: "🧪", props: {} }],
});

let h: ImportHarness;

beforeAll(async () => {
  h = await startImportHarness({ fetch });
}, 120_000);

afterAll(async () => {
  await h.close();
  await closeTestDb();
});

/** Runs an import whose nth body write throws, as when the connection drops or the process is stopped. */
async function stopAt(n: number, run: () => Promise<unknown>): Promise<void> {
  const write = h.docs.createFromBlocks;
  let writes = 0;
  const spy = vi.spyOn(h.docs, "createFromBlocks").mockImplementation(async (ctx, input) => {
    writes += 1;
    if (writes === n) throw new Error("connection lost");
    return write(ctx, input);
  });
  await expect(run()).rejects.toThrow("connection lost");
  spy.mockRestore();
}

async function setup() {
  const ws = await seedWorkspace(getTestDb());
  const ctx = () => userCtx({ userId: ws.userId, workspaceId: ws.workspaceId });
  const run = (over: { source?: NotionExport; refreshBodies?: boolean; dryRun?: boolean; now?: Date } = {}) =>
    h.importer.run({ ...ctx(), ...(over.now === undefined ? {} : { now: over.now }) }, {
      source: over.source ?? source,
      workspaceId: ws.workspaceId,
      teamId: ws.teamId,
      dryRun: over.dryRun ?? false,
      refreshBodies: over.refreshBodies ?? false,
      refreshViews: false,
    });
  const pageOf = async (id: string) => PageId.parse((await h.externalRefs.find(ws.workspaceId, "row", notionExternalId(id)))?.targetId);
  const textOf = async (id: string) => JSON.stringify(await storedBlocks(await pageOf(id)));
  const collectionId = async () =>
    CollectionId.parse((await h.externalRefs.find(ws.workspaceId, "collection", notionExternalId(source.database.id)))?.targetId);
  const rows = async () => (await h.rows.list(ctx(), { collectionId: await collectionId(), limit: 100 })).rows;
  const header = async () => (await h.pages.get(ctx(), { pageId: PageId.parse(await collectionId()) })).page;
  const setFiles = async (id: string, value: FileItem[]) => {
    const { properties } = await h.collections.get(ctx(), { collectionId: await collectionId() });
    const files = properties.find((p) => p.def.type === "files")!.def.id;
    await h.rows.patch(ctx(), { rowId: RowId.parse(await pageOf(id)), props: { [files]: value } });
  };
  const rowOf = async (id: string) => {
    const pageId = await pageOf(id);
    return (await rows()).find((r) => r.id === pageId)!;
  };
  /** Stores the ref of an imported item as release 0.0.1 did. */
  const refAs001 = async (targetType: "row" | "collection", id: string, bodyWritten?: boolean) => {
    const { source: from, externalId, targetId } = (await h.externalRefs.find(ws.workspaceId, targetType, notionExternalId(id)))!;
    const meta = { v: 1 as const, generation: 0, ...(bodyWritten === undefined ? {} : { bodyWritten }) };
    await h.externalRefs.upsert(ws.workspaceId, { source: from, targetType, externalId, targetId, meta }, ctx().now);
  };
  return { ctx, run, pageOf, textOf, collectionId, rows, rowOf, header, setFiles, refAs001 };
}

describe("re-running an import that stopped", () => {
  it.each([
    { stoppedAt: "a row body", n: 2, planned: 2 },
    { stoppedAt: "a template body", n: 4, planned: 0 },
  ])("writes everything a run stopped at $stoppedAt left out", async ({ n, planned }) => {
    const { ctx, run, textOf, collectionId, rows, header } = await setup();
    await stopAt(n, run);

    // A dry run counts row bodies only.
    expect((await run({ dryRun: true })).bodies.written).toBe(planned);
    const report = await run();

    expect(report.bodies.written).toBe(planned + 1);
    expect(report.rows.created).toBe(0);
    expect(await textOf("row-1")).toContain("First");
    expect(await textOf("row-2")).toContain("Second");
    expect(await textOf("row-3")).toContain("Third");
    const stored = await rows();
    expect(stored).toHaveLength(4);
    for (const { cover, props } of stored) {
      expect(cover).toEqual({ v: 1, kind: "link", url: COVER });
      expect(Object.values(props)).toContainEqual([{ kind: "file", fileId: expect.any(String), name: "Brief.pdf" }]);
    }
    expect(await header()).toMatchObject({ icon: "🧳", cover: { url: COVER } });
    const { templates } = await h.collections.listTemplates(ctx(), { collectionId: await collectionId() });
    expect(templates.map((t) => [t.title, t.icon])).toEqual([["New trip", "🧪"]]);
    expect(JSON.stringify(await storedBlocks(PageId.parse(templates[0]?.id)))).toContain("Template text");

    expect((await run()).bodies.written).toBe(0);
  }, 120_000);

  it("keeps what was written in Qotion since, and says so", async () => {
    const { ctx, run, pageOf, textOf, rowOf, header, collectionId, setFiles } = await setup();
    await stopAt(2, run);
    await h.docs.applyMarkdown(ctx(), { pageId: await pageOf("row-3"), markdown: "My own notes", mode: "replace" });
    await h.pages.patch(ctx(), { pageId: await pageOf("row-3"), cover: { v: 1, kind: "link", url: OWN_COVER } });
    await h.pages.patch(ctx(), { pageId: PageId.parse(await collectionId()), icon: "🏝️" });
    await setFiles("row-3", OWN_FILES);

    const report = await run();

    expect(await textOf("row-2")).toContain("Second");
    expect(await textOf("row-3")).toContain("My own notes");
    expect(await textOf("row-3")).not.toContain("Third");
    expect(report.warnings).toContainEqual(expect.stringMatching(/^row row3 already has text in Qotion/));
    const third = await rowOf("row-3");
    expect(third.cover).toMatchObject({ url: OWN_COVER });
    expect(Object.values(third.props)).toContainEqual(OWN_FILES);
    expect(await header()).toMatchObject({ icon: "🏝️", cover: { url: COVER } });

    expect((await run()).warnings).not.toContainEqual(expect.stringContaining("already has text"));

    await run({ refreshBodies: true });
    expect(await textOf("row-3")).toContain("Third");
  }, 120_000);

  it.each([{ refreshBodies: false }, { refreshBodies: true }])("does not set back the last edit of a row someone worked on since (%o)", async ({ refreshBodies }) => {
    const { ctx, run, pageOf, rowOf } = await setup();
    await stopAt(2, run);
    await h.pages.patch(ctx(), { pageId: await pageOf("row-2"), fullWidth: true });
    const edited = (await rowOf("row-2")).updatedAt;

    await run({ refreshBodies, now: new Date("2026-12-20T00:00:00.000Z") });

    const second = await rowOf("row-2");
    expect(second.cover).toMatchObject({ url: COVER });
    expect(Object.values(second.props)).toContainEqual([await pageOf("row-1")]);
    expect(Object.values(second.props)).toContainEqual([expect.objectContaining({ name: "Brief.pdf" })]);
    expect(second.updatedAt).toBe(edited);
    // Nobody touched this one: filling it in is no edit.
    expect((await rowOf("row-3")).updatedAt).toBe("2026-01-03T00:00:00.000Z");
  }, 120_000);

  it("does not download the images of a body that is already there", async () => {
    const { run } = await setup();
    const image = "https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/file-2/map.png";
    const first = parseNotionExport({
      ...source,
      bodies: { ...source.bodies, "row-1": [{ type: "image", image: { kind: "notion-hosted", url: image, notionBlockId: "img-1" } }] },
    });
    requested = [];
    await stopAt(2, () => run({ source: first }));
    await run({ source: first });

    expect(requested.filter((url) => url === image)).toHaveLength(1);
  }, 120_000);

  it("leaves a finished row alone when its Notion page gets its first text later", async () => {
    const { run, textOf } = await setup();
    await run();
    const later = { ...source, bodies: { ...source.bodies, "row-4": source.bodies["row-1"] ?? [] } };

    expect((await run({ source: later })).bodies.written).toBe(0);
    expect(await textOf("row-4")).not.toContain("First");
  }, 120_000);
});

describe("importing again over a finished 0.0.1 import", () => {
  it("does not bring back files and covers removed from a row that has no text in Notion", async () => {
    const { ctx, run, pageOf, rowOf, setFiles, refAs001 } = await setup();
    await run();
    await refAs001("row", "row-4", false);
    await refAs001("collection", source.database.id);
    await setFiles("row-4", []);
    await h.pages.patch(ctx(), { pageId: await pageOf("row-4"), cover: null });

    const report = await run();

    expect(report.files).toEqual({ downloaded: 0, linked: 0, failed: 0 });
    const row4 = await rowOf("row-4");
    expect(row4.cover).toBeUndefined();
    expect(Object.values(row4.props)).toContainEqual([]);
  }, 120_000);
});

describe("working in Qotion while an import runs", () => {
  it("keeps the files, database icon and database cover set meanwhile", async () => {
    const { ctx, run, collectionId, rowOf, header, setFiles } = await setup();
    meanwhile = async () => {
      await setFiles("row-1", OWN_FILES);
      const pageId = PageId.parse(await collectionId());
      await h.pages.patch(ctx(), { pageId, icon: "🏝️", cover: { v: 1, kind: "link", url: OWN_COVER } });
    };

    await run();

    expect(Object.values((await rowOf("row-1")).props)).toContainEqual(OWN_FILES);
    expect(await header()).toMatchObject({ icon: "🏝️", cover: { url: OWN_COVER } });
  }, 120_000);

  it("keeps text written into a new row before its own arrives", async () => {
    const { ctx, run, pageOf, textOf } = await setup();
    const write = h.docs.createFromBlocks;
    const spy = vi.spyOn(h.docs, "createFromBlocks").mockImplementationOnce(async (writeCtx, input) => {
      await h.docs.applyMarkdown(ctx(), { pageId: await pageOf("row-3"), markdown: "My own notes", mode: "replace" });
      return write(writeCtx, input);
    });

    const report = await run();
    spy.mockRestore();

    expect(await textOf("row-3")).toContain("My own notes");
    expect(report.warnings).toContainEqual(expect.stringMatching(/^row row3 already has text in Qotion/));
    expect(await textOf("row-2")).toContain("Second");
    expect(await textOf("row-2")).not.toContain("seed-block");
  }, 120_000);
});
