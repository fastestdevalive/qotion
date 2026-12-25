import { PageId, type NotionExport, type PageCover } from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { AppError } from "../../../errors.ts";
import { FetchError } from "../../../infra/fetch/port.ts";
import { downloadImageFile } from "../images.ts";
import { setHeader, sourceStep, type CoverResult, type CoverStep } from "./covers.ts";
import { isUnfinished, notionExternalId, updateMutationId, withMutationId } from "./refs.ts";
import type { ImportServiceDeps, RefBook } from "./types.ts";

// The database page's own icon and header cover. Like row covers: set on create and on a refresh, and one
// removed in Notion is kept.

type HeaderInput = {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  export: NotionExport;
  /** Null while a dry run has not created the collection. */
  pageId: PageId | null;
  created: boolean;
  refBook: RefBook;
  refresh: boolean;
};

type HeaderPlan = { icon: string | undefined; step: CoverStep | null };

/** The page's icon and cover as they are now; none for a database this run creates. */
async function currentHeader(o: HeaderInput): Promise<{ icon?: string; cover?: PageCover }> {
  if (o.created || o.pageId === null) return {};
  const { icon, cover } = (await o.deps.content.pages.get(o.ctx, { pageId: o.pageId })).page;
  return { ...(icon ? { icon } : {}), ...(cover ? { cover } : {}) };
}

async function headerPlan(o: HeaderInput): Promise<HeaderPlan | null> {
  const { icon, cover, id } = o.export.database;
  const resumed = !o.created && isUnfinished(o.refBook.collections.get(notionExternalId(id)));
  if ((icon === undefined && cover === undefined) || !(o.created || resumed || o.refresh)) return null;
  const current = await currentHeader(o);
  // After a run that stopped, an icon or cover that is there by now is the user's.
  const keeps = (value: unknown): boolean => resumed && !o.refresh && value !== undefined;
  const subject = { externalId: notionExternalId(id), rowId: o.pageId, what: "database" as const };
  const step = cover === undefined || keeps(current.cover) ? null : sourceStep(cover, subject, { refBook: o.refBook, current: current.cover });
  return { icon: icon === current.icon || keeps(current.icon) ? undefined : icon, step };
}

const result = (): CoverResult => ({ files: { downloaded: 0, linked: 0, failed: 0 }, warnings: [] });

function count(out: CoverResult, step: CoverStep): void {
  if (step.kind === "link") out.files.linked += 1;
  else if (step.kind === "file") out.files.downloaded += 1;
}

function fail(out: CoverResult, warning: string): CoverResult {
  out.files.failed += 1;
  out.warnings.push(warning);
  return out;
}

/** Predicts the counts without writing (dry runs stop here). */
export async function planDatabaseHeader(o: HeaderInput): Promise<CoverResult> {
  const out = result();
  const step = (await headerPlan(o))?.step ?? null;
  if (step?.kind === "invalid") return fail(out, step.warning);
  if (step !== null) count(out, step);
  return out;
}

async function coverOf(
  o: HeaderInput & { pageId: PageId },
  step: Exclude<CoverStep, { kind: "invalid" }>,
  mutationId: string,
): Promise<PageCover> {
  if (step.kind === "link") return step.cover;
  if (step.kind === "stored") return { v: 1, kind: "file", fileId: step.fileId };
  const { fileId } = await downloadImageFile({
    deps: o.deps,
    ctx: o.ctx,
    url: step.url,
    originPageId: o.pageId,
    externalId: step.refId,
    mutationId,
  });
  return { v: 1, kind: "file", fileId };
}

type ApplyInput = HeaderInput & { runId: string; nextOrdinal: () => number };

/** The cover to write; undefined when there is none to set or it could not be fetched (then reported). */
async function fetchedCover(o: ApplyInput & { pageId: PageId }, step: CoverStep | null, out: CoverResult): Promise<PageCover | undefined> {
  if (step === null) return undefined;
  if (step.kind === "invalid") {
    fail(out, step.warning);
    return undefined;
  }
  try {
    return await coverOf(o, step, updateMutationId(o.runId, o.nextOrdinal()));
  } catch (err) {
    if (!(err instanceof AppError) && !(err instanceof FetchError)) throw err;
    fail(out, "the database cover could not be downloaded");
    return undefined;
  }
}

/** Writes the database page's icon and cover; what cannot be fetched or set is reported. */
export async function applyDatabaseHeader(o: ApplyInput): Promise<CoverResult> {
  const out = result();
  const plan = await headerPlan(o);
  const { pageId } = o;
  if (plan === null || pageId === null) return out;
  const { icon, step } = plan;
  const cover = await fetchedCover({ ...o, pageId }, step, out);
  if (icon === undefined && cover === undefined) return out;
  try {
    const ctx = withMutationId(o.ctx, updateMutationId(o.runId, o.nextOrdinal()));
    const fields = { ...(icon === undefined ? {} : { icon }), ...(cover === undefined ? {} : { cover }) };
    const written = await setHeader({ ...o, ctx }, { pageId, ...fields });
    if (written.cover !== undefined && step !== null && step.kind !== "invalid") count(out, step);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    fail(out, `the database icon or cover could not be set (${err.code})`);
  }
  return out;
}
