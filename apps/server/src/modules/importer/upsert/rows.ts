import {
  PageId,
  PropertyId,
  RowId,
  type CollectionId,
  type NotionExport,
  type NotionRow,
  type PropertyValue,
  type Row,
} from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import type { ExternalRef, PagesPort, RowService } from "../../content/index.ts";
import { mapTargetValue } from "../map/values.ts";
import { pageState } from "./target-state.ts";
import { createMutationId, finishRef, generationFor, hasBody, isUnfinished, metaFor, notionExternalId, putRef, refGeneration, updateMutationId, withMutationId } from "./refs.ts";
import type {
  Counts,
  ImportServiceDeps,
  PropertyTargets,
  RefBook,
  RowOutcome,
  RowPlan,
  RowPlanEntry,
} from "./types.ts";

const emptyCounts = (): Counts => ({ created: 0, updated: 0, unchanged: 0, skipped: 0 });

type RowsLike = Pick<RowService, "list">;

// A create keeps Notion's instants; `rows.create` refuses future or reversed ones, so they are clamped here.

export function importTimesOf(times: NonNullable<RowPlanEntry["times"]>, now: Date): { createdAt: Date; updatedAt: Date } {
  const createdAt = new Date(Math.min(Date.parse(times.createdTime), now.getTime()));
  const edited = Date.parse(times.lastEditedTime ?? times.createdTime);
  return { createdAt, updatedAt: new Date(Math.min(Math.max(edited, createdAt.getTime()), now.getTime())) };
}

/**
 * The last-edited instant of a row after the import wrote more of it: Notion's, as filling in a row is no edit, or
 * that of a later edit in Qotion.
 */
export function editInstant(row: NotionRow, current: string | undefined, now: Date): Date {
  const { updatedAt } = importTimesOf({ createdTime: row.createdTime, lastEditedTime: row.lastEditedTime }, now);
  const edited = current === undefined ? 0 : Date.parse(current);
  return new Date(Math.min(Math.max(updatedAt.getTime(), edited), now.getTime()));
}

/** A row as it is at this moment. */
export async function readRow(rows: RowsLike, ctx: ServiceCtx, { collectionId, rowId }: { collectionId: CollectionId; rowId: RowId }): Promise<Row | undefined> {
  return (await rows.list(ctx, { collectionId, limit: 1, ids: [rowId] })).rows[0];
}

const PEOPLE_TYPES: ReadonlySet<string> = new Set(["created_by", "last_edited_by"]);
const PEOPLE_WARNING = "Notion people are not mapped: Created by and Last edited by show the importing user";

export async function listAllRows(rows: RowsLike, ctx: ServiceCtx, collectionId: CollectionId): Promise<Row[]> {
  const out: Row[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await rows.list(ctx, { collectionId, limit: 1000, ...(cursor === undefined ? {} : { cursor }) });
    out.push(...page.rows);
    if (page.nextCursor === null || page.rows.length === 0) break;
    cursor = page.nextCursor;
  }
  return out;
}

export function mapRowProps(row: Pick<NotionRow, "props">, byName: PropertyTargets): { props: Record<PropertyId, PropertyValue>; warnings: string[] } {
  const props: Record<PropertyId, PropertyValue> = {};
  const warnings: string[] = [];
  for (const [name, raw] of Object.entries(row.props)) {
    const target = byName.get(name);
    if (target === undefined) continue;
    const mapped = mapTargetValue(target, raw);
    if (mapped.warning !== undefined) warnings.push(mapped.warning);
    if (mapped.value !== undefined) props[target.id] = mapped.value;
  }
  return { props, warnings };
}

function changedProps(existing: Row, mapped: Record<PropertyId, PropertyValue>): Record<PropertyId, PropertyValue> {
  const changed: Record<PropertyId, PropertyValue> = {};
  for (const [rawId, value] of Object.entries(mapped)) {
    const id = PropertyId.parse(rawId);
    if (JSON.stringify(existing.props[id]) !== JSON.stringify(value)) changed[id] = value;
  }
  return changed;
}

function createdEntry(row: NotionRow, byName: PropertyTargets, generation: number): RowPlanEntry {
  const externalId = notionExternalId(row.id);
  const mapped = mapRowProps(row, byName);
  return { notionRowId: row.id, externalId, action: "create", resumed: false, bodyWritten: false, generation, rowId: null, props: mapped.props, changed: {},
    times: { createdTime: row.createdTime, lastEditedTime: row.lastEditedTime } };
}

function liveEntry(o: {
  row: NotionRow;
  ref: ExternalRef;
  existing: Row;
  byName: PropertyTargets;
  warnings: string[];
}): RowPlanEntry {
  const mapped = mapRowProps(o.row, o.byName);
  o.warnings.push(...mapped.warnings);
  const changed = changedProps(o.existing, mapped.props);
  return {
    notionRowId: o.row.id,
    externalId: notionExternalId(o.row.id),
    action: Object.keys(changed).length === 0 ? "unchanged" : "update",
    resumed: isUnfinished(o.ref),
    bodyWritten: hasBody(o.ref),
    generation: refGeneration(o.ref),
    rowId: RowId.parse(o.ref.targetId),
    props: mapped.props,
    changed,
    cover: o.existing.cover ?? undefined,
  };
}

/** Plans rows in creation-time order against refs and the live rows; never writes. */
export async function planRows(o: {
  export: NotionExport;
  collectionId: CollectionId | null;
  collectionAction: "create" | "update" | "skip";
  refBook: RefBook;
  pages: PagesPort;
  rows: RowsLike;
  ctx: ServiceCtx;
  byName: PropertyTargets;
}): Promise<RowPlan> {
  const counts = emptyCounts();
  const warnings: string[] = o.export.properties.some((p) => PEOPLE_TYPES.has(p.type)) ? [PEOPLE_WARNING] : [];
  const entries: RowPlanEntry[] = [];
  const ordered = [...o.export.rows].sort((a, b) => a.createdTime.localeCompare(b.createdTime));
  if (o.collectionId === null) {
    for (const row of ordered) {
      counts.created += 1;
      entries.push(createdEntry(row, o.byName, 0));
    }
    return { counts, warnings, entries };
  }
  const existing = new Map((await listAllRows(o.rows, o.ctx, o.collectionId)).map((row) => [row.id, row]));
  for (const row of ordered) {
    const externalId = notionExternalId(row.id);
    const ref = o.refBook.rows.get(externalId) ?? null;
    const state = ref === null ? "missing" : await pageState(o.pages, o.ctx, PageId.parse(ref.targetId));
    if (state === "trashed") {
      counts.skipped += 1;
      warnings.push(`row ${externalId} is in trash in Qotion; skipped`);
      entries.push({ notionRowId: row.id, externalId, action: "skip", resumed: false, bodyWritten: false, generation: 0, rowId: null, props: {}, changed: {} });
      continue;
    }
    if (state === "missing" || ref === null) {
      counts.created += 1;
      entries.push(createdEntry(row, o.byName, generationFor(ref)));
      continue;
    }
    const live = existing.get(RowId.parse(ref.targetId));
    if (live === undefined) {
      counts.created += 1;
      entries.push(createdEntry(row, o.byName, generationFor(ref)));
      continue;
    }
    const entry = liveEntry({ row, ref, existing: live, byName: o.byName, warnings });
    counts[entry.action === "update" ? "updated" : "unchanged"] += 1;
    entries.push(entry);
  }
  return { counts, warnings, entries };
}

async function applyEntry(o: {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  collectionId: CollectionId;
  entry: RowPlanEntry;
  runId: string;
  nextOrdinal: () => number;
}): Promise<RowOutcome> {
  const { deps, ctx, entry } = o;
  const base: RowOutcome = {
    notionRowId: entry.notionRowId,
    externalId: entry.externalId,
    state: entry.action === "skip" ? "trashed" : "live",
    created: entry.action === "create" || entry.resumed,
    resumed: entry.resumed,
    bodyWritten: entry.bodyWritten,
    generation: entry.generation,
    rowId: entry.rowId,
    cover: entry.cover,
  };
  if (entry.action === "create") {
    const created = await deps.content.rows.create(
      withMutationId(ctx, createMutationId("row", entry.externalId, entry.generation)),
      {
        collectionId: o.collectionId,
        props: entry.props,
        silent: true,
        ...(entry.times === undefined ? {} : { importTimes: importTimesOf(entry.times, ctx.now) }),
      },
    );
    const rowId = created.row.id;
    await putRef(deps.externalRefs, ctx, {
      targetType: "row",
      externalId: entry.externalId,
      targetId: rowId,
      meta: metaFor({ generation: entry.generation, bodyWritten: false, unfinished: true }),
    });
    return { ...base, rowId };
  }
  if (entry.action === "update" && entry.rowId !== null) {
    await deps.content.rows.patch(withMutationId(ctx, updateMutationId(o.runId, o.nextOrdinal())), {
      rowId: entry.rowId,
      props: entry.changed,
      silent: true,
    });
  }
  return base;
}

/** Creates, patches or skips rows; returns one outcome per Notion row (skipped ones have no row id). */
export async function applyRows(o: {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  collectionId: CollectionId;
  plan: RowPlan;
  runId: string;
  nextOrdinal: () => number;
}): Promise<RowOutcome[]> {
  const outcomes: RowOutcome[] = [];
  for (const entry of o.plan.entries) {
    outcomes.push(await applyEntry({ deps: o.deps, ctx: o.ctx, collectionId: o.collectionId, entry, runId: o.runId, nextOrdinal: o.nextOrdinal }));
  }
  return outcomes;
}

/** Clears the unfinished mark of the rows this run wrote, once their bodies, covers and files are in place. */
export async function finishRows(o: { deps: ImportServiceDeps; ctx: ServiceCtx; outcomes: readonly RowOutcome[] }): Promise<void> {
  for (const { created, externalId } of o.outcomes) {
    if (created) await finishRef(o.deps.externalRefs, o.ctx, { targetType: "row", externalId });
  }
}
