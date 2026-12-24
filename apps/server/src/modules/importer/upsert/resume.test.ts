import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CollectionId, PageId, parseNotionExport, RowId, type NotionExport } from "@tn/core/contracts";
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

const fetch: Fetch = {
  request: async () => ({ status: 200, headers: { "content-type": "application/pdf" }, body: Buffer.from("%PDF-1.4\n%%EOF\n") }),
};

const body = (text: string) => [{ type: "paragraph", content: [{ type: "text", text }] }];
const row = (id: string, day: number) => ({
  id,
  createdTime: `2026-01-0${day}T00:00:00Z`,
  cover: { type: "external", url: COVER },
  props: {
    Name: { type: "rich_text", spans: [{ text: id }] },
    Files: { type: "files", files: [{ url: `${HOSTED}?sig=1`, name: "Brief.pdf" }] },
  },
});

const source: NotionExport = parseNotionExport({
  v: 1,
  source: "api",
  database: { id: "db-resume", title: "Trips", icon: "🧳", cover: { type: "external", url: COVER } },
  properties: [
    { name: "Name", type: "title", notionType: "title" },
    { name: "Files", type: "files", notionType: "files" },
  ],
  views: [],
  rows: [row("row-1", 1), row("row-2", 2), row("row-3", 3), row("row-4", 4)],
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
  const run = (over: { source?: NotionExport; refreshBodies?: boolean; dryRun?: boolean } = {}) =>
    h.importer.run(ctx(), {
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
  return { ctx, run, pageOf, textOf, collectionId, rows, header };
}

describe("re-running an import that stopped", () => {
  it.each([
    { stoppedAt: "a row body", n: 2, planned: 3 },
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
    const { ctx, run, pageOf, textOf, rows, header, collectionId } = await setup();
    await stopAt(2, run);
    await h.docs.applyMarkdown(ctx(), { pageId: await pageOf("row-3"), markdown: "My own notes", mode: "replace" });
    await h.pages.patch(ctx(), { pageId: await pageOf("row-3"), cover: { v: 1, kind: "link", url: OWN_COVER } });
    await h.pages.patch(ctx(), { pageId: PageId.parse(await collectionId()), icon: "🏝️" });
    const { properties } = await h.collections.get(ctx(), { collectionId: await collectionId() });
    const files = properties.find((p) => p.def.type === "files")!.def.id;
    const ownFile = [{ kind: "link" as const, url: "https://example.com/own.pdf", name: "Own" }];
    await h.rows.patch(ctx(), { rowId: RowId.parse(await pageOf("row-3")), props: { [files]: ownFile } });

    const report = await run();

    expect(await textOf("row-2")).toContain("Second");
    expect(await textOf("row-3")).toContain("My own notes");
    expect(await textOf("row-3")).not.toContain("Third");
    expect(report.warnings).toContainEqual(expect.stringMatching(/^row row3 already has text in Qotion/));
    const kept = await pageOf("row-3");
    const third = (await rows()).find((r) => r.id === kept);
    expect(third?.cover).toMatchObject({ url: OWN_COVER });
    expect(third?.props[files]).toEqual(ownFile);
    expect(await header()).toMatchObject({ icon: "🏝️", cover: { url: COVER } });

    expect((await run()).warnings).not.toContainEqual(expect.stringContaining("already has text"));

    await run({ refreshBodies: true });
    expect(await textOf("row-3")).toContain("Third");
  }, 120_000);

  it("leaves a finished row alone when its Notion page gets its first text later", async () => {
    const { run, textOf } = await setup();
    await run();
    const later = { ...source, bodies: { ...source.bodies, "row-4": source.bodies["row-1"] ?? [] } };

    expect((await run({ source: later })).bodies.written).toBe(0);
    expect(await textOf("row-4")).not.toContain("First");
  }, 120_000);
});
