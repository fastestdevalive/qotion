import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CollectionId, PageId, parseNotionExport, type NotionExport, type PageCover } from "@tn/core/contracts";
import { closeTestDb, getTestDb } from "../../../../test/harness/db.ts";
import { AppError } from "../../../errors.ts";
import { createRecordedFetch, type RecordedEntry } from "../../../infra/fetch/recorded.ts";
import { FetchError, type Fetch } from "../../../infra/fetch/port.ts";
import { seedWorkspace, userCtx } from "../../workspaces/test-helpers.ts";
import { startImportHarness, type ImportHarness } from "../__parity__/harness.ts";
import { createNotionApiSource } from "../sources/notion-api/index.ts";
import { notionExternalId } from "./refs.ts";

// Covers of the recorded Event Planner rows: one external link, one Notion-hosted file.

const DATABASE_ID = "5a1c0de0000040008000000000000001";
const LINK = "https://images.example.com/cover.jpg";
const HOSTED = "https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/file-1/cover.png";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const db = getTestDb();
let h: ImportHarness;
let source: NotionExport;
let downloads: string[] = [];
let broken = false;
/** Runs once, while a file is being downloaded. */
let meanwhile: (() => Promise<unknown>) | undefined;

const fetch: Fetch = {
  request: async (req) => {
    if (broken) throw new FetchError("FETCH_FAILED", "offline");
    downloads.push(req.url);
    const act = meanwhile;
    meanwhile = undefined;
    await act?.();
    return { status: 200, headers: { "content-type": "image/png" }, body: png };
  },
};

async function recordedExport(): Promise<NotionExport> {
  const raw = await readFile(new URL("../sources/notion-api/__recorded__/event-planner-small.json", import.meta.url), "utf8");
  const entries = JSON.parse(raw) as RecordedEntry[];
  const covers = [
    { type: "external", external: { url: LINK } },
    { type: "file", file: { url: `${HOSTED}?X-Amz-Signature=one`, expiry_time: "2026-10-25T00:00:00.000Z" } },
  ];
  let next = 0;
  for (const entry of entries) {
    if (!entry.url.endsWith("/query")) continue;
    const { results } = entry.response as { results?: Array<Record<string, unknown>> };
    for (const page of results ?? []) {
      const cover = covers[next];
      next += 1;
      if (cover !== undefined) page["cover"] = cover;
    }
  }
  entries.push({
    method: "GET",
    url: `https://api.notion.com/v1/views?database_id=${DATABASE_ID}&page_size=100`,
    status: 404,
    response: { object: "error", status: 404, code: "object_not_found", message: "not found" },
  });
  const api = createNotionApiSource({ fetch: createRecordedFetch(entries), token: "test-token", sleep: async () => undefined });
  const loaded = await api.load(DATABASE_ID);
  // Bodies carry their own images; only covers are under test.
  return parseNotionExport({ ...loaded, bodies: {} });
}

beforeAll(async () => {
  source = await recordedExport();
  h = await startImportHarness({ fetch });
}, 120_000);

afterAll(async () => {
  await h.close();
  await closeTestDb();
});

async function setup() {
  const ws = await seedWorkspace(db);
  const ctx = userCtx({ userId: ws.userId, workspaceId: ws.workspaceId });
  const run = (over: { source?: NotionExport; dryRun?: boolean; refreshBodies?: boolean } = {}) =>
    h.importer.run(ctx, {
      source,
      workspaceId: ws.workspaceId,
      teamId: ws.teamId,
      dryRun: false,
      refreshBodies: false,
      refreshViews: false,
      ...over,
    });
  const covers = async () => {
    const ref = await h.externalRefs.find(ws.workspaceId, "collection", notionExternalId(source.database.id));
    const { rows } = await h.rows.list(ctx, { collectionId: CollectionId.parse(ref!.targetId), limit: 100 });
    const refs = await h.externalRefs.findAll(ws.workspaceId, "row");
    return source.rows.map((row) => rows.find((r) => r.id === refs.get(notionExternalId(row.id))?.targetId));
  };
  const header = async () => {
    const ref = await h.externalRefs.find(ws.workspaceId, "collection", notionExternalId(source.database.id));
    return (await h.pages.get(ctx, { pageId: PageId.parse(ref!.targetId) })).page;
  };
  const setCover = async (index: number, cover: PageCover) => {
    const pageId = PageId.parse((await covers())[index]?.id);
    await h.pages.patch(userCtx({ userId: ws.userId, workspaceId: ws.workspaceId }), { pageId, cover });
  };
  return { run, covers, header, setCover };
}

const withCoverUrl = (index: number, url: string): NotionExport => ({
  ...source,
  rows: source.rows.map((row, i) => (i === index && row.cover !== undefined ? { ...row, cover: { ...row.cover, url } } : row)),
});

describe("importing page covers", () => {
  it("maps both Notion cover kinds from the API", () => {
    expect(source.rows.map((r) => r.cover?.type)).toEqual(["external", "file", undefined, undefined]);
  });

  it("links an external cover, downloads a hosted one, and re-imports without changes", async () => {
    const { run, covers } = await setup();
    downloads = [];
    const dry = await run({ dryRun: true });
    expect(dry.files).toEqual({ downloaded: 1, linked: 1, failed: 0 });

    const first = await run();
    expect(first.files).toEqual(dry.files);
    const [linked, hosted, none] = await covers();
    expect(linked?.cover).toEqual({ v: 1, kind: "link", url: LINK });
    expect(hosted?.cover).toMatchObject({ v: 1, kind: "file" });
    expect(none?.cover).toBeUndefined();
    // The cover write does not count as a later edit than Notion's.
    expect(linked?.updatedAt).toBe(new Date(source.rows[0]!.lastEditedTime ?? source.rows[0]!.createdTime).toISOString());
    // Its activity is dated when it happened, so history stays in order.
    const { rows: log } = await db.pool.query<{ verb: string; at: Date }>(
      "select verb, at from activity where target_id = $1 order by seq",
      [linked!.id],
    );
    expect(log.map((a) => a.verb)).toEqual(["row.create", "page.updated"]);
    expect(log[1]!.at.getTime()).toBeGreaterThanOrEqual(log[0]!.at.getTime());

    // A new signature on the same upload is the same cover.
    const second = await run({ source: withCoverUrl(1, `${HOSTED}?X-Amz-Signature=two`), refreshBodies: true });
    expect(second.files).toEqual({ downloaded: 0, linked: 0, failed: 0 });
    expect(downloads).toHaveLength(1);
    expect((await covers())[1]?.cover).toEqual(hosted?.cover);
  }, 120_000);

  it("updates changed covers only on a refresh", async () => {
    const { run, covers } = await setup();
    await run();
    const before = await covers();
    const changed = withCoverUrl(0, "https://images.example.com/other.jpg");

    await run({ source: changed });
    expect((await covers())[0]?.cover).toEqual(before[0]?.cover);

    const report = await run({ source: changed, refreshBodies: true });
    expect(report.files.linked).toBe(1);
    expect((await covers())[0]?.cover).toMatchObject({ url: "https://images.example.com/other.jpg" });
  }, 120_000);

  it("reports a refused cover and reuses the stored file instead of downloading it again", async () => {
    const { run, covers } = await setup();
    const patch = vi.spyOn(h.pages, "patch").mockRejectedValue(new AppError("VALIDATION_FAILED", "refused"));
    downloads = [];
    const first = await run();
    expect(first.warnings).toContainEqual(expect.stringMatching(/^cover of row .* could not be set \(VALIDATION_FAILED\)$/));
    patch.mockRestore();

    const second = await run({ refreshBodies: true });
    expect(second.files).toEqual({ downloaded: 0, linked: 1, failed: 0 });
    expect(downloads).toHaveLength(1);
    expect((await covers())[1]?.cover).toMatchObject({ kind: "file" });
  }, 120_000);

  it("keeps a cover someone sets while the import runs", async () => {
    const { run, covers, setCover } = await setup();
    const own = { v: 1, kind: "link", url: "https://images.example.com/own.jpg" } as const;
    meanwhile = () => setCover(1, own);

    const report = await run();

    expect((await covers())[1]?.cover).toEqual(own);
    expect(report.files).toEqual({ downloaded: 0, linked: 1, failed: 0 });
    expect(report.warnings).not.toContainEqual(expect.stringContaining("cover of row"));
  }, 120_000);

  it("keeps a cover someone sets between the import's last look at the page and its write", async () => {
    const { run, covers, setCover } = await setup();
    const own = { v: 1, kind: "link", url: "https://images.example.com/own.jpg" } as const;
    const read = h.pages.get;
    const spy = vi.spyOn(h.pages, "get").mockImplementationOnce(async (ctx, input) => {
      const seen = await read(ctx, input);
      await setCover(0, own);
      return seen;
    });

    const report = await run();
    spy.mockRestore();

    expect((await covers())[0]?.cover).toEqual(own);
    expect(report.files).toEqual({ downloaded: 1, linked: 0, failed: 0 });
  }, 120_000);

  it("sets the database page's own icon and cover", async () => {
    const { run, header } = await setup();
    const withHeader: NotionExport = { ...source, database: { ...source.database, icon: "\u{1F4C5}", cover: { type: "external", url: LINK } } };
    const dry = await run({ source: withHeader, dryRun: true });
    expect(dry.files).toEqual({ downloaded: 1, linked: 2, failed: 0 });
    const first = await run({ source: withHeader });
    expect(first.files).toEqual(dry.files);
    expect(await header()).toMatchObject({ icon: "\u{1F4C5}", cover: { v: 1, kind: "link", url: LINK } });
  }, 120_000);

  it("reports a failed download and leaves the row without a cover", async () => {
    const { run, covers } = await setup();
    broken = true;
    const report = await run();
    broken = false;
    expect(report.files.failed).toBe(1);
    expect(report.warnings).toContainEqual(expect.stringMatching(/^cover of row .* could not be downloaded$/));
    expect((await covers())[1]?.cover).toBeUndefined();
  }, 120_000);
});
