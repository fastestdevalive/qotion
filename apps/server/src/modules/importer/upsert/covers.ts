import { createHash } from "node:crypto";
import { FileId, PageCover, PageId, type NotionExport, type NotionRow } from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { AppError } from "../../../errors.ts";
import { FetchError } from "../../../infra/fetch/port.ts";
import { downloadImageFile, isNotionHostedImage } from "../images.ts";
import { createMutationId, updateMutationId, withMutationId } from "./refs.ts";
import { editInstant } from "./rows.ts";
import type { BodyPlan, ImportServiceDeps, RefBook, RowOutcome } from "./types.ts";

export type CoverResult = Pick<BodyPlan, "files" | "warnings">;

/** What a cover belongs to: a row, or the database's own page. */
export type CoverSubject = Pick<RowOutcome, "externalId" | "rowId"> & { what?: "row" | "database" };

const nameOf = ({ what = "row", externalId }: CoverSubject): string => `${what} ${externalId}`;

export type CoverStep =
  | { kind: "link"; cover: PageCover }
  | { kind: "file"; url: string; refId: string }
  /** An upload an earlier run already stored for this page. */
  | { kind: "stored"; fileId: FileId }
  | { kind: "invalid"; warning: string };

const emptyResult = (): CoverResult => ({ files: { downloaded: 0, linked: 0, failed: 0 }, warnings: [] });

// The path of a Notion file URL names the upload; its signed query changes on every read. A file serves
// only its origin page, so the page is part of the key.
function coverRefId({ externalId, rowId }: CoverSubject, url: string): string {
  const path = new URL(url).pathname;
  return `cover:${externalId}:${rowId}:${createHash("sha1").update(path).digest("hex").slice(0, 16)}`;
}

function linkStep(url: string, outcome: CoverSubject, current: PageCover | undefined): CoverStep | null {
  const link = PageCover.safeParse({ v: 1, kind: "link", url });
  if (!link.success || link.data.kind !== "link") {
    return { kind: "invalid", warning: `cover of ${nameOf(outcome)} is not an https URL` };
  }
  // The same link keeps the position the user chose.
  return current?.kind === "link" && current.url === link.data.url ? null : { kind: "link", cover: link.data };
}

function fileStep(url: string, outcome: CoverSubject, { refBook, current }: { refBook: RefBook; current: PageCover | undefined }): CoverStep | null {
  if (!isNotionHostedImage(url)) {
    return { kind: "invalid", warning: `cover of ${nameOf(outcome)} is not on a Notion file host` };
  }
  const refId = coverRefId(outcome, url);
  const imported = refBook.files.get(refId)?.targetId;
  if (imported === undefined) return { kind: "file", url, refId };
  return current?.kind === "file" && current.fileId === imported ? null : { kind: "stored", fileId: FileId.parse(imported) };
}

/** What to do for one row's Notion cover; null when nothing changes (a cover removed in Notion is kept). */
function coverStep(row: NotionRow, outcome: RowOutcome, { refBook, refresh }: CoverInput): CoverStep | null {
  const source = row.cover;
  if (source === undefined || outcome.state === "trashed" || !(outcome.created || refresh)) return null;
  if (outcome.resumed && !refresh && outcome.cover !== undefined) return null;
  return sourceStep(source, outcome, { refBook, current: outcome.cover });
}

/** The step that makes `current` match a Notion cover; null when it already does. */
export function sourceStep(
  source: NonNullable<NotionRow["cover"]>,
  subject: CoverSubject,
  known: { refBook: RefBook; current: PageCover | undefined },
): CoverStep | null {
  if (source.type === "external") return linkStep(source.url, subject, known.current);
  return fileStep(source.url, subject, known);
}

type CoverInput = {
  export: NotionExport;
  outcomes: readonly RowOutcome[];
  refBook: RefBook;
  refresh: boolean;
};

function coverSteps(o: CoverInput): Array<{ row: NotionRow; outcome: RowOutcome; step: CoverStep }> {
  const rows = new Map(o.export.rows.map((row) => [row.id, row]));
  return o.outcomes.flatMap((outcome) => {
    const row = rows.get(outcome.notionRowId);
    const step = row === undefined ? null : coverStep(row, outcome, o);
    return row === undefined || step === null ? [] : [{ row, outcome, step }];
  });
}

/** A stored upload is neither linked nor downloaded again. */
function countCover(result: CoverResult, kind: "link" | "file" | "stored"): void {
  if (kind !== "stored") result.files[kind === "link" ? "linked" : "downloaded"] += 1;
}

/** Predicts cover counts without writing (dry runs stop here). */
export function planCovers(o: CoverInput): CoverResult {
  const result = emptyResult();
  for (const { step } of coverSteps(o)) {
    if (step.kind === "invalid") {
      result.files.failed += 1;
      result.warnings.push(step.warning);
    } else countCover(result, step.kind);
  }
  return result;
}

type ApplyInput = CoverInput & {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  runId: string;
  nextOrdinal: () => number;
};

type CoverTarget = { row: NotionRow; outcome: RowOutcome; step: Exclude<CoverStep, { kind: "invalid" }> };

const errorCode = (err: unknown): string => {
  if (err instanceof AppError) return ` (${err.code})`;
  if (err instanceof FetchError) return "";
  throw err;
};

type HeaderFields = { icon?: string; cover?: PageCover };

/**
 * Sets a page's icon and cover and returns what was written. Only a refresh replaces the ones that are there at that
 * moment; otherwise one that someone set while the import runs stays. `instant` gives the last-edited instant to keep.
 */
export async function setHeader(
  o: { deps: ImportServiceDeps; ctx: ServiceCtx; refresh: boolean },
  { pageId, instant, ...fields }: HeaderFields & { pageId: PageId; instant?: (current?: string) => Date },
): Promise<HeaderFields> {
  const at = (current?: string) => (instant === undefined ? {} : { importUpdatedAt: instant(current) });
  if (o.refresh) {
    const current = instant === undefined ? undefined : (await o.deps.content.pages.get(o.ctx, { pageId })).page.updatedAt;
    await o.deps.content.pages.patch(o.ctx, { pageId, ...fields, ...at(current) });
    return fields;
  }
  for (;;) {
    const { page } = await o.deps.content.pages.get(o.ctx, { pageId });
    const missing: HeaderFields = {
      ...(fields.icon === undefined || page.icon ? {} : { icon: fields.icon }),
      ...(fields.cover === undefined || page.cover ? {} : { cover: fields.cover }),
    };
    if (Object.keys(missing).length === 0) return missing;
    try {
      await o.deps.content.pages.patch(o.ctx, { pageId, ...missing, ...at(page.updatedAt), ifMatch: page.version });
      return missing;
    } catch (err) {
      // The page changed since it was read: look again.
      if (!(err instanceof AppError) || err.code !== "STALE_VERSION") throw err;
    }
  }
}

type Written = { warning: string } | "set" | "kept";

/** Writes one cover; a warning when it cannot be fetched or set, `kept` when the page has got its own meanwhile. */
async function writeCover(o: ApplyInput, { row, outcome, step }: CoverTarget): Promise<Written> {
  if (outcome.rowId === null) return "kept";
  const pageId = PageId.parse(outcome.rowId);
  const mutationId = (type: "file" | "cover"): string =>
    outcome.created && !o.refresh ? createMutationId(type, outcome.externalId, outcome.generation) : updateMutationId(o.runId, o.nextOrdinal());
  let cover: PageCover;
  if (step.kind === "link") cover = step.cover;
  else if (step.kind === "stored") cover = { v: 1, kind: "file", fileId: step.fileId };
  else {
    try {
      const { fileId } = await downloadImageFile({
        deps: o.deps,
        ctx: o.ctx,
        url: step.url,
        originPageId: pageId,
        externalId: step.refId,
        mutationId: mutationId("file"),
      });
      cover = { v: 1, kind: "file", fileId };
    } catch (err) {
      return { warning: `cover of row ${outcome.externalId} could not be downloaded${errorCode(err)}` };
    }
  }
  const instant = (current?: string): Date => editInstant(row, current, o.ctx.now);
  try {
    const written = await setHeader(
      { ...o, ctx: withMutationId(o.ctx, mutationId("cover")) },
      { pageId, cover, ...(outcome.created ? { instant } : {}) },
    );
    return written.cover === undefined ? "kept" : "set";
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    return { warning: `cover of row ${outcome.externalId} could not be set${errorCode(err)}` };
  }
}

/** Sets the covers of new rows and, on a refresh, of live rows; a cover that cannot be fetched or set is reported. */
export async function applyCovers(o: ApplyInput): Promise<CoverResult> {
  const result = emptyResult();
  for (const { row, outcome, step } of coverSteps(o)) {
    const written = step.kind === "invalid" ? step : await writeCover(o, { row, outcome, step });
    if (typeof written === "object") {
      result.files.failed += 1;
      result.warnings.push(written.warning);
    } else if (written === "set" && step.kind !== "invalid") countCover(result, step.kind);
  }
  return result;
}
