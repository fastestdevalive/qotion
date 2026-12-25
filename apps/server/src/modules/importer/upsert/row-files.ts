import { createHash } from "node:crypto";
import { FileId, PageId, PropertyId, type CollectionId, type FileItem, type NotionExport, type NotionRow, type NotionValue, type PropertyValue, type Row, type RowId } from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { AppError } from "../../../errors.ts";
import { FetchError } from "../../../infra/fetch/port.ts";
import { downloadImageFile, isNotionHostedImage } from "../images.ts";
import { linkItem } from "../map/file-items.ts";
import type { CoverResult } from "./covers.ts";
import { createMutationId, updateMutationId, withMutationId } from "./refs.ts";
import { editInstant, listAllRows, readRow } from "./rows.ts";
import type { ImportServiceDeps, PropertyTargets, RefBook, RowOutcome } from "./types.ts";

// Files properties that hold Notion-hosted files. Their URLs expire and an upload belongs to one page, so they are
// downloaded into the row's page once the row exists. Link-only values are written with the row (map/values.ts).

type Entry = Extract<NotionValue, { type: "files" }>["files"][number];
type Cell = { name: string; files: readonly Entry[] };
type Target = { row: NotionRow; outcome: RowOutcome; cells: Cell[] };

type Input = { export: NotionExport; outcomes: readonly RowOutcome[]; refresh: boolean };

const emptyResult = (): CoverResult => ({ files: { downloaded: 0, linked: 0, failed: 0 }, warnings: [] });

function hostedCells(row: NotionRow): Cell[] {
  return Object.entries(row.props).flatMap(([name, value]) =>
    value.type === "files" && value.files.some((f) => isNotionHostedImage(f.url)) ? [{ name, files: value.files }] : [],
  );
}

function targets({ export: source, outcomes, refresh }: Input): Target[] {
  const rows = new Map(source.rows.map((row) => [row.id, row]));
  return outcomes.flatMap((outcome) => {
    const row = rows.get(outcome.notionRowId);
    if (row === undefined || outcome.state === "trashed" || !(outcome.created || refresh)) return [];
    const cells = hostedCells(row);
    return cells.length === 0 ? [] : [{ row, outcome, cells }];
  });
}

/** The path of a Notion file URL names the upload; a file serves only its origin page, so the page is part of the key. */
function fileRefId({ externalId, rowId }: RowOutcome, url: string): string {
  const path = new URL(url).pathname;
  return `rowfile:${externalId}:${rowId}:${createHash("sha1").update(path).digest("hex").slice(0, 16)}`;
}

/** Predicted counts, without writing (dry runs stop here). */
export function planRowFiles(o: Input & { refBook: RefBook }): CoverResult {
  const result = emptyResult();
  for (const { outcome, cells } of targets(o)) {
    for (const file of cells.flatMap((cell) => cell.files)) {
      if (!isNotionHostedImage(file.url)) result.files[linkItem(file) === null ? "failed" : "linked"] += 1;
      else if (!o.refBook.files.has(fileRefId(outcome, file.url))) result.files.downloaded += 1;
    }
  }
  return result;
}

type ApplyInput = Input & {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  refBook: RefBook;
  collectionId: CollectionId;
  byName: PropertyTargets;
  runId: string;
  nextOrdinal: () => number;
};

/** `fresh`: ignore stored refs (one of them is no longer usable) and download again. */
type Slot = { outcome: RowOutcome; result: CoverResult; fresh: boolean };

function linkOf(file: Entry, { outcome, result }: Pick<Slot, "outcome" | "result">): FileItem | null {
  const link = linkItem(file);
  result.files[link === null ? "failed" : "linked"] += 1;
  if (link === null) result.warnings.push(`a file of row ${outcome.externalId} is not a web link`);
  return link;
}

async function fileItemOf(o: ApplyInput, file: Entry, { outcome, result, fresh }: Slot): Promise<FileItem | null> {
  if (!isNotionHostedImage(file.url)) return linkOf(file, { outcome, result });
  const refId = fileRefId(outcome, file.url);
  const name = (file.name || new URL(file.url).pathname.split("/").at(-1) || "file").slice(0, 255);
  const stored = fresh ? undefined : o.refBook.files.get(refId)?.targetId;
  if (stored !== undefined) return { kind: "file", fileId: FileId.parse(stored), name };
  try {
    const ingested = await downloadImageFile({
      deps: o.deps,
      ctx: o.ctx,
      url: file.url,
      name,
      originPageId: PageId.parse(outcome.rowId),
      externalId: refId,
      mutationId: outcome.created && !fresh ? createMutationId("file", refId, outcome.generation) : updateMutationId(o.runId, o.nextOrdinal()),
    });
    result.files.downloaded += 1;
    return { kind: "file", fileId: ingested.fileId, name };
  } catch (err) {
    if (!(err instanceof AppError) && !(err instanceof FetchError)) throw err;
    result.files.failed += 1;
    result.warnings.push(`a file of row ${outcome.externalId} could not be downloaded`);
    return null;
  }
}

async function rowValues(o: ApplyInput, { cells }: Target, slot: Slot): Promise<Record<PropertyId, PropertyValue>> {
  const props: Record<PropertyId, PropertyValue> = {};
  for (const cell of cells) {
    const target = o.byName.get(cell.name);
    if (target?.def.type !== "files") continue;
    const items: FileItem[] = [];
    for (const file of cell.files) {
      const item = await fileItemOf(o, file, slot);
      if (item !== null) items.push(item);
    }
    if (items.length > 0) props[PropertyId.parse(target.id)] = items.slice(0, 50);
  }
  return props;
}

const hasFiles = (value: PropertyValue | undefined): boolean => Array.isArray(value) && value.length > 0;

type Write = { target: Target; rowId: RowId; current: Row["props"] | undefined; fresh: boolean };

async function writeRow(o: ApplyInput, { target, rowId, current, fresh }: Write): Promise<CoverResult> {
  const { row, outcome } = target;
  const result = emptyResult();
  const values = await rowValues(o, target, { outcome, result, fresh });
  if (Object.keys(values).length === 0) return result;
  // Read after the downloads: files that someone added meanwhile stay.
  const latest = outcome.created ? await readRow(o.deps.content.rows, o.ctx, { collectionId: o.collectionId, rowId }) : undefined;
  const keeps = (id: string): boolean => !o.refresh && hasFiles(latest?.props[PropertyId.parse(id)]);
  const props = Object.fromEntries(Object.entries(values).filter(([id]) => !keeps(id)));
  const changed = Object.entries(props).some(([id, value]) => JSON.stringify(current?.[PropertyId.parse(id)]) !== JSON.stringify(value));
  if (!changed) return result;
  try {
    await o.deps.content.rows.patch(withMutationId(o.ctx, updateMutationId(o.runId, o.nextOrdinal())), {
      rowId,
      props,
      silent: true,
      ...(outcome.created ? { importUpdatedAt: editInstant(row, latest?.updatedAt, o.ctx.now) } : {}),
    });
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    // A stored ref may name a file that was since removed and collected: download again, once.
    if (!fresh && err.code === "VALIDATION_FAILED") return writeRow(o, { target, rowId, current, fresh: true });
    result.files.failed += 1;
    result.warnings.push(`the files of row ${outcome.externalId} could not be set (${err.code})`);
  }
  return result;
}

/** A resumed row's cells that already hold files are the user's by now. */
function emptyCells(o: ApplyInput, target: Target, current: Row["props"] | undefined): Target {
  if (!target.outcome.resumed || o.refresh) return target;
  const isEmpty = ({ name }: Cell): boolean => {
    const property = o.byName.get(name);
    return property === undefined || !hasFiles(current?.[property.id]);
  };
  return { ...target, cells: target.cells.filter(isEmpty) };
}

/** Downloads and writes the hosted files of new rows and, on a refresh, of live rows; failures are reported. */
export async function applyRowFiles(o: ApplyInput): Promise<CoverResult> {
  let result = emptyResult();
  const todo = targets(o);
  if (todo.length === 0) return result;
  const live = new Map((await listAllRows(o.deps.content.rows, o.ctx, o.collectionId)).map((row) => [row.id, row]));
  for (const target of todo) {
    const { rowId } = target.outcome;
    if (rowId === null) continue;
    const current = live.get(rowId)?.props;
    result = mergeFileResults(result, await writeRow(o, { target: emptyCells(o, target, current), rowId, current, fresh: false }));
  }
  return result;
}

export function mergeFileResults(a: CoverResult, b: CoverResult): CoverResult {
  return {
    files: {
      downloaded: a.files.downloaded + b.files.downloaded,
      linked: a.files.linked + b.files.linked,
      failed: a.files.failed + b.files.failed,
    },
    warnings: [...a.warnings, ...b.warnings],
  };
}
