import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { CollectionId, PageId, ROWS_IDS_MAX, RowId, type FileId, type PropertyDefParsed, type UserId } from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { scopedRead } from "../../../db/scoped.ts";
import { AppError } from "../../../errors.ts";
import { createPageMarkdown, type PortableLinks } from "../docs/export/public.ts";
import type { PageService } from "../pages/service.ts";
import type { RowService } from "../rows/service.ts";
import { loadCollectionSchema } from "../schema/read.ts";
import { csvLine, CSV_BOM, rowCells } from "./csv.ts";
import { createFileShelf, type ExportFilesPort, type FileShelf } from "./files.ts";
import { relativeLink, type PlacedPage } from "./layout.ts";
import { orNull } from "./or-null.ts";
import type { ZipEntry } from "./zip.ts";

const LOCKED_NOTE = "This page is locked with a password. Its content is encrypted and was left out of the export.";

export type EntriesDeps = {
  db: { orm: NodePgDatabase };
  pages: Pick<PageService, "get">;
  rows: Pick<RowService, "list">;
  files: ExportFilesPort;
  appUrl: string;
};

type Source = {
  deps: EntriesDeps;
  ctx: ServiceCtx;
  pages: readonly PlacedPage[];
  byId: ReadonlyMap<PageId, PlacedPage>;
  people: ReadonlyMap<UserId, string>;
  shelf: FileShelf;
};

/** The files of the archive, made as they are asked for. Every page is read as `ctx`, so lost access drops it. */
export async function* exportEntries(
  deps: EntriesDeps,
  ctx: ServiceCtx,
  plan: { pages: readonly PlacedPage[]; people: ReadonlyMap<UserId, string> },
): AsyncGenerator<ZipEntry> {
  const byId = new Map(plan.pages.map((page) => [page.id, page]));
  const source: Source = { deps, ctx, ...plan, byId, shelf: createFileShelf(deps.files, ctx) };
  for (const page of plan.pages) {
    if (page.csvPath === null && page.markdownPath === null) continue;
    if (!(await isLive(source, page.id))) continue;
    if (page.csvPath !== null) yield { name: page.csvPath, data: databaseCsv(source, page.id, page.csvPath) };
    if (page.markdownPath !== null) {
      const markdown = await pageMarkdown(source, page, page.markdownPath);
      if (markdown !== null) yield { name: page.markdownPath, data: once(markdown) };
    }
    yield* source.shelf.take();
  }
}

/** False too for a page moved to Trash since the export began, which can still be read. */
async function isLive({ deps, ctx }: Source, pageId: PageId): Promise<boolean> {
  const found = await orNull(deps.pages.get(ctx, { pageId }));
  return found !== null && found.page.trashedAt === null;
}

async function* once(content: string): AsyncGenerator<Uint8Array> {
  yield Buffer.from(content);
}

async function pageMarkdown(source: Source, page: PlacedPage, path: string): Promise<string | null> {
  const { deps, ctx } = source;
  const body = await orNull(createPageMarkdown(deps)(ctx, page.id, linksFrom(source, path)).catch(lockedNote));
  if (body === null) return null;
  const title = page.title.replace(/\s+/g, " ").trim() || "Untitled";
  return body.trim() === "" ? `# ${title}\n` : `# ${title}\n\n${body.trim()}\n`;
}

/** Stands for the body of a page locked with a password, which only its readers' browsers can decrypt */
function lockedNote(err: unknown): string {
  if (err instanceof AppError && err.code === "PAGE_LOCKED") return LOCKED_NOTE;
  throw err;
}

function linksFrom({ deps, ctx, byId, people, shelf }: Source, path: string): PortableLinks {
  return {
    file: fileLinks(shelf, path),
    async page(pageId) {
      const placed = byId.get(pageId);
      if (placed !== undefined) {
        return { title: placed.title || "Untitled", href: placed.linkPath === null ? null : relativeLink(path, placed.linkPath) };
      }
      const found = await orNull(deps.pages.get(ctx, { pageId }));
      return found === null ? null : { title: found.page.title || "Untitled", href: null };
    },
    person: (userId) => people.get(userId) ?? "someone",
    pageIdOf: (href) => pageIdOf(href, deps.appUrl),
  };
}

const fileLinks = (shelf: FileShelf, from: string) => async (fileId: FileId): Promise<string | null> => {
  const target = await shelf.pathOf(fileId);
  return target === null ? null : relativeLink(from, target);
};

/** `<app>/u/0/w/<slug>/p/<page id>`, whatever follows it. */
export function pageIdOf(href: string, appUrl: string): PageId | null {
  if (!URL.canParse(href) || new URL(href).origin !== new URL(appUrl).origin) return null;
  const id = /\/w\/[^/]+\/p\/([^/]+)\/?$/.exec(new URL(href).pathname)?.[1];
  const parsed = PageId.safeParse(id);
  return parsed.success ? parsed.data : null;
}

async function* databaseCsv(source: Source, databaseId: PageId, path: string): AsyncGenerator<Uint8Array> {
  const { deps, ctx } = source;
  const collectionId = CollectionId.parse(databaseId);
  const schema = await loadCollectionSchema(scopedRead(deps.db.orm, ctx.workspaceId), collectionId);
  const defs = schema?.properties ?? [];
  yield Buffer.from(CSV_BOM + csvLine(defs.map((def) => def.name)));
  const ids = source.pages.filter((page) => page.kind === "row" && page.parentId === databaseId).map((page) => RowId.parse(page.id));
  for (let i = 0; i < ids.length; i += ROWS_IDS_MAX) {
    const complete = yield* rowLines(source, { collectionId, defs, path, ids: ids.slice(i, i + ROWS_IDS_MAX) });
    if (!complete) return;
  }
}

type RowBatch = { collectionId: CollectionId; defs: readonly PropertyDefParsed[]; path: string; ids: RowId[] };

/** Asked for by id: a plain list stops at a number of rows. False when the database went away meanwhile. */
async function* rowLines({ deps, ctx, people, shelf }: Source, { collectionId, defs, path, ids }: RowBatch): AsyncGenerator<Uint8Array, boolean> {
  let cursor: string | null = null;
  do {
    const query: Parameters<RowService["list"]>[1] = { collectionId, ids, limit: ROWS_IDS_MAX, ...(cursor === null ? {} : { cursor }) };
    const batch = await orNull(deps.rows.list(ctx, query));
    if (batch === null) return false;
    const related = new Map((batch.related ?? []).map((ref) => [ref.id, ref.title]));
    const cells = { people, related, file: fileLinks(shelf, path) };
    for (const row of batch.rows) yield Buffer.from(csvLine(await rowCells(defs, row, cells)));
    cursor = batch.nextCursor;
  } while (cursor !== null);
  return true;
}
