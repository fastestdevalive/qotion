import { PageId,
  ImportReport,
  type CollectionBundle,
  type CollectionId,
} from "@tn/core/contracts";
import type { ServiceCtx } from "../../db/ctx.ts";
import { subjectOf } from "../../db/ctx.ts";
import { AppError } from "../../errors.ts";
import { op } from "../workspaces/index.ts";
import { importComments } from "./sources/notion-api/comments.ts";
import { planCollection, applyCollection } from "./upsert/collection.ts";
import { planPropertiesFor } from "./upsert/properties.ts";
import { applyRowRelations, relationConfigs } from "./upsert/relations.ts";
import { applyProperties } from "./upsert/properties-apply.ts";
import { planViews, applyViews } from "./upsert/views.ts";
import { planRows, applyRows, finishRows } from "./upsert/rows.ts";
import { planBodies, applyBodies, missingBodyWarnings } from "./upsert/bodies.ts";
import { applyTemplates } from "./upsert/templates.ts";
import { planCovers, applyCovers, type CoverResult } from "./upsert/covers.ts";
import { applyDatabaseHeader, planDatabaseHeader } from "./upsert/database-header.ts";
import { applyRowFiles, mergeFileResults, planRowFiles } from "./upsert/row-files.ts";
import { finishRef, loadRefBook, notionExternalId } from "./upsert/refs.ts";
import type {
  BodyPlan,
  Counts,
  ImportInputs,
  ImportServiceDeps,
  PropertyPlanResult,
  PropertyTargets,
  RefBook,
  RowOutcome,
  RowPlan,
  ViewPlan,
} from "./upsert/types.ts";
import type { ImportInput, ImportService } from "./types.ts";

const emptyCounts = (): Counts => ({ created: 0, updated: 0, unchanged: 0, skipped: 0 });

const refreshesCovers = (input: ImportInputs): boolean => input.refreshBodies || input.refreshViews;

type Planned = {
  properties: PropertyPlanResult;
  views: ViewPlan;
  rows: RowPlan;
  bodies: BodyPlan;
  covers: CoverResult;
};

function outcomesOf(rows: RowPlan): RowOutcome[] {
  return rows.entries.map((entry) => ({
    notionRowId: entry.notionRowId,
    externalId: entry.externalId,
    state: entry.action === "skip" ? "trashed" : "live",
    created: entry.action === "create" || entry.resumed,
    resumed: entry.resumed,
    bodyWritten: entry.bodyWritten,
    generation: entry.generation,
    rowId: entry.rowId,
    cover: entry.cover,
  }));
}

async function planAll(o: {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  input: ImportInputs;
  refBook: RefBook;
  collectionAction: "create" | "update";
  collectionId: CollectionId | null;
  bundle: CollectionBundle | null;
}): Promise<Planned> {
  const dbId = notionExternalId(o.input.export.database.id);
  const relationConfig = await relationConfigs({ ...o, dbId, exportProps: o.input.export.properties });
  const properties = planPropertiesFor({
    exportProps: o.input.export.properties,
    dbId,
    bundle: o.bundle,
    collectionAction: o.collectionAction,
    refBook: o.refBook,
    newId: o.deps.newId,
    relationConfig,
  });
  await attachMembers(o, properties.byName);
  const views = planViews({
    export: o.input.export,
    bundle: o.bundle,
    collectionAction: o.collectionAction,
    refBook: o.refBook,
    byName: properties.byName,
    refreshViews: o.input.refreshViews,
    newId: o.deps.newId,
  });
  const rows = await planRows({
    export: o.input.export,
    collectionId: o.collectionId,
    collectionAction: o.collectionAction,
    refBook: o.refBook,
    pages: o.deps.pages,
    rows: o.deps.content.rows,
    ctx: o.ctx,
    byName: properties.byName,
  });
  const outcomes = outcomesOf(rows);
  const bodies = planBodies({ export: o.input.export, outcomes, refreshBodies: o.input.refreshBodies });
  const files = { export: o.input.export, outcomes, refBook: o.refBook, refresh: refreshesCovers(o.input) };
  const header = await planDatabaseHeader({
    ...files,
    deps: o.deps,
    ctx: o.ctx,
    pageId: o.collectionId === null ? null : PageId.parse(o.collectionId),
    created: o.collectionAction === "create",
  });
  const covers = mergeFileResults(header, mergeFileResults(planCovers(files), planRowFiles(files)));
  return { properties, views, rows, bodies, covers };
}

type ApplyBase = {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  input: ImportInputs;
  refBook: RefBook;
  collectionAction: "create" | "update";
  collectionId: CollectionId;
  bundle: CollectionBundle | null;
  runId: string;
  nextOrdinal: () => number;
};

/** Person properties get the member list their Notion people are matched against. */
async function attachMembers(o: Pick<ApplyBase, "deps" | "input">, byName: PropertyTargets): Promise<void> {
  const persons = [...byName].filter(([, target]) => target.def.type === "person");
  if (persons.length === 0 || o.deps.members === undefined) return;
  const members = await o.deps.members(o.input.workspaceId);
  for (const [name, target] of persons) byName.set(name, { ...target, members });
}

async function applyPropertiesAndViews(o: ApplyBase): Promise<{ properties: PropertyPlanResult; views: ViewPlan; byName: PropertyTargets }> {
  const dbId = notionExternalId(o.input.export.database.id);
  const relationConfig = await relationConfigs({ ...o, dbId, exportProps: o.input.export.properties });
  const properties = planPropertiesFor({
    exportProps: o.input.export.properties,
    dbId,
    bundle: o.bundle,
    collectionAction: o.collectionAction,
    refBook: o.refBook,
    newId: o.deps.newId,
    relationConfig,
  });
  const byName = await applyProperties({
    deps: o.deps,
    ctx: o.ctx,
    exportProps: o.input.export.properties,
    collectionId: o.collectionId,
    plan: properties,
    dbId,
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
  await attachMembers(o, byName);
  const views = planViews({
    export: o.input.export,
    bundle: o.bundle,
    collectionAction: o.collectionAction,
    refBook: o.refBook,
    byName,
    refreshViews: o.input.refreshViews,
    newId: o.deps.newId,
  });
  const appliedViews = await applyViews({
    deps: o.deps,
    ctx: o.ctx,
    collectionId: o.collectionId,
    plan: views,
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
  return { properties: { ...properties, byName }, views: appliedViews, byName };
}

const mergeBodies = (a: BodyPlan, b: BodyPlan): BodyPlan => ({
  written: a.written + b.written,
  skipped: a.skipped + b.skipped,
  files: {
    downloaded: a.files.downloaded + b.files.downloaded,
    linked: a.files.linked + b.files.linked,
    failed: a.files.failed + b.files.failed,
  },
  unsupported: [...a.unsupported, ...b.unsupported],
  warnings: [...a.warnings, ...b.warnings],
});

/** Row covers, row files and the database's own icon and cover. */
async function applyFiles(o: ApplyBase & { byName: PropertyTargets }, outcomes: RowOutcome[]): Promise<CoverResult> {
  const coverResult = await applyCovers({
    deps: o.deps,
    ctx: o.ctx,
    export: o.input.export,
    outcomes,
    refBook: o.refBook,
    refresh: refreshesCovers(o.input),
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
  const rowFiles = await applyRowFiles({
    deps: o.deps,
    ctx: o.ctx,
    export: o.input.export,
    outcomes,
    refBook: o.refBook,
    refresh: refreshesCovers(o.input),
    collectionId: o.collectionId,
    byName: o.byName,
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
  const header = await applyDatabaseHeader({
    deps: o.deps,
    ctx: o.ctx,
    export: o.input.export,
    pageId: PageId.parse(o.collectionId),
    created: o.collectionAction === "create",
    refBook: o.refBook,
    refresh: refreshesCovers(o.input),
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
  const links = await applyRowRelations({ ...o, outcomes, export: o.input.export });
  return mergeFileResults(header, mergeFileResults(coverResult, mergeFileResults(rowFiles, links)));
}

async function applyRowsAndBodies(o: ApplyBase & { byName: PropertyTargets }): Promise<{ rows: RowPlan; bodies: BodyPlan; covers: CoverResult; outcomes: RowOutcome[] }> {
  const rows = await planRows({
    export: o.input.export,
    collectionId: o.collectionId,
    collectionAction: o.collectionAction,
    refBook: o.refBook,
    pages: o.deps.pages,
    rows: o.deps.content.rows,
    ctx: o.ctx,
    byName: o.byName,
  });
  const outcomes = await applyRows({
    deps: o.deps,
    ctx: o.ctx,
    collectionId: o.collectionId,
    plan: rows,
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
  const bodies = await applyBodies({
    deps: o.deps,
    ctx: o.ctx,
    export: o.input.export,
    outcomes,
    refreshBodies: o.input.refreshBodies,
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
  const covers = await applyFiles(o, outcomes);
  await finishRows({ deps: o.deps, ctx: o.ctx, outcomes });
  const templates = await applyTemplates({
    deps: o.deps,
    ctx: o.ctx,
    export: o.input.export,
    refBook: o.refBook,
    refresh: o.input.refreshBodies,
    collectionId: o.collectionId,
    byName: o.byName,
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
    // Once per run: templates share applyBodies, so it cannot own this warning.
  const merged = mergeBodies(bodies, templates);
  const warnings = [...missingBodyWarnings(o.input.export), ...merged.warnings];
  return { rows, bodies: { ...merged, warnings }, covers, outcomes };
}

async function applyAll(o: ApplyBase): Promise<Planned & { outcomes: RowOutcome[] }> {
  const first = await applyPropertiesAndViews(o);
  const second = await applyRowsAndBodies({ ...o, byName: first.byName });
  await finishRef(o.deps.externalRefs, o.ctx, { targetType: "collection", externalId: notionExternalId(o.input.export.database.id) });
  return { properties: first.properties, views: first.views, rows: second.rows, bodies: second.bodies, covers: second.covers, outcomes: second.outcomes };
}

type ReportParts = {
  properties: Counts;
  options: Counts;
  views: Counts;
  rows: Counts;
  bodies: ImportReport["bodies"];
  files: ImportReport["files"];
  unsupported: ImportReport["unsupported"];
  warnings: string[];
};

function partsOf(planned: Planned | null): ReportParts {
  if (planned === null) {
    return {
      properties: emptyCounts(),
      options: emptyCounts(),
      views: emptyCounts(),
      rows: emptyCounts(),
      bodies: { written: 0, skipped: 0 },
      files: { downloaded: 0, linked: 0, failed: 0 },
      unsupported: [],
      warnings: [],
    };
  }
  return {
    properties: planned.properties.counts,
    options: planned.properties.options,
    views: planned.views.counts,
    rows: planned.rows.counts,
    bodies: { written: planned.bodies.written, skipped: planned.bodies.skipped },
    files: {
      downloaded: planned.bodies.files.downloaded + planned.covers.files.downloaded,
      linked: planned.bodies.files.linked + planned.covers.files.linked,
      failed: planned.bodies.files.failed + planned.covers.files.failed,
    },
    unsupported: [...planned.properties.unsupported, ...planned.views.unsupported, ...planned.bodies.unsupported],
    warnings: [...planned.properties.warnings, ...planned.views.warnings, ...planned.rows.warnings, ...planned.bodies.warnings, ...planned.covers.warnings],
  };
}

function buildReport(o: {
  input: ImportInputs;
  action: "create" | "update" | "skip";
  collectionId: string | null;
  pageId: string | null;
  planned: Planned | null;
  warning: string | null;
}): ImportReport {
  const parts = partsOf(o.planned);
  const warnings = o.warning === null ? parts.warnings : [o.warning, ...parts.warnings];
  return ImportReport.parse({
    v: 1,
    source: o.input.export.source,
    databaseId: o.input.export.database.id,
    dryRun: o.input.dryRun,
    collection: { action: o.action, collectionId: o.collectionId, pageId: o.pageId },
    ...parts,
    warnings: [...new Set(warnings)],
  });
}

function toInputs(input: ImportInput): ImportInputs {
  return {
    export: input.source,
    workspaceId: input.workspaceId,
    teamId: input.teamId,
    dryRun: input.dryRun,
    refreshBodies: input.refreshBodies,
    refreshViews: input.refreshViews,
  };
}

/** Comments go last: they need the row pages and written blocks. Skipped without a comment source. */
async function withComments(
  report: ImportReport,
  o: { deps: ImportServiceDeps; ctx: ServiceCtx; input: ImportInput; planned: Awaited<ReturnType<typeof applyAll>> },
): Promise<ImportReport> {
  const { deps, ctx, input, planned } = o;
  if (deps.comments === undefined || input.comments === undefined) return report;
  const warnings = await importComments({
    deps: { comments: deps.comments, externalRefs: deps.externalRefs },
    ctx,
    source: input.comments,
    export: input.source,
    outcomes: planned.outcomes,
  });
  return { ...report, warnings: [...report.warnings, ...warnings] };
}

/**
 * The importer: one `workspace.update` op (owner/admin) over real content services, external refs,
 * file ingest and the outbound Fetch port. Creates are idempotent through deterministic mutation ids;
 * dry runs compute the same report from refs and target state without writing.
 */
export function createImportService(deps: ImportServiceDeps): ImportService {
  const run = op(
    "workspace.update",
    (ctx) => deps.access.accessFacts(subjectOf(ctx)),
    async (ctx, input: ImportInput) => {
      const inputs = toInputs(input);
      const refBook = await loadRefBook(deps.externalRefs, ctx);
      const collection = await planCollection({ deps, ctx, input: inputs, refs: refBook.collections });
      if (collection.action === "skip") {
        return buildReport({ input: inputs, action: "skip", collectionId: null, pageId: null, planned: null, warning: collection.warning });
      }
      if (inputs.dryRun) {
        const planned = await planAll({
          deps,
          ctx,
          input: inputs,
          refBook,
          collectionAction: collection.action,
          collectionId: collection.collectionId,
          bundle: collection.bundle,
        });
        return buildReport({ input: inputs, action: collection.action, collectionId: null, pageId: null, planned, warning: null });
      }
      // Pure planning first: it rejects an export the services would refuse, before anything is written.
      planPropertiesFor({
        exportProps: inputs.export.properties,
        dbId: notionExternalId(inputs.export.database.id),
        bundle: collection.bundle,
        collectionAction: collection.action,
        refBook,
        newId: deps.newId,
      });
      const runId = deps.newId();
      const applied = await applyCollection({ deps, ctx, input: inputs, plan: collection, runId });
      if (applied.collectionId === null) throw new AppError("INTERNAL", "import: collection id missing after apply");
      let ordinal = 2;
      const nextOrdinal = (): number => ordinal++;
      const planned = await applyAll({
        deps,
        ctx,
        input: inputs,
        refBook,
        collectionAction: applied.action === "update" ? "update" : "create",
        collectionId: applied.collectionId,
        bundle: applied.bundle,
        runId,
        nextOrdinal,
      });
      const report = buildReport({
        input: inputs,
        action: applied.action,
        collectionId: applied.collectionId,
        pageId: applied.pageId,
        planned,
        warning: null,
      });
      return withComments(report, { deps, ctx, input, planned });
    },
  );
  return { run };
}
