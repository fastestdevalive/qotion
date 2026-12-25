import { PropertyId, RowId, CollectionId, type NotionExport, type NotionProperty, type NotionRow, type Property, type Row } from "@tn/core/contracts";
import { rollupFunctionsFor } from "@tn/core/domain";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { AppError } from "../../../errors.ts";
import { type LinkConfig, propertyRefId } from "../map/properties.ts";
import type { CoverResult } from "./covers.ts";
import { notionExternalId, updateMutationId, withMutationId } from "./refs.ts";
import { editInstant, listAllRows, readRow } from "./rows.ts";
import type { ImportServiceDeps, PropertyTargets, RefBook, RowOutcome } from "./types.ts";

// Relations name other databases and other rows by Notion id, so they resolve through the external refs: a
// relation property is created once its database is imported, and values are written once every row exists.

type ConfigInput = {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  dbId: string;
  exportProps: readonly NotionProperty[];
  refBook: RefBook;
  collectionAction: "create" | "update" | "skip";
  collectionId: CollectionId | null;
};

/** The properties of a live database; null when it is gone or in Trash. */
async function liveProperties(o: ConfigInput, id: CollectionId): Promise<readonly Property[] | null> {
  try {
    return (await o.deps.content.collections.get(o.ctx, { collectionId: id })).properties;
  } catch (err) {
    if (err instanceof AppError && (err.code === "NOT_FOUND" || err.code === "PAGE_TRASHED")) return null;
    throw err;
  }
}

type IdOf = (name: string) => PropertyId | undefined;
type Targets = ReadonlyMap<string, { id: string; props: readonly Property[] }>;

/** The databases the relations link that are here already (the one being imported included). */
async function linkedDatabases(o: ConfigInput): Promise<Targets> {
  const targets = new Map<string, { id: string; props: readonly Property[] }>();
  for (const prop of o.exportProps) {
    if (prop.type !== "relation" || prop.relation === undefined) continue;
    const wanted = notionExternalId(prop.relation.targetNotionDatabaseId);
    // A dry run of a new database has no id for it yet.
    if (wanted === o.dbId) targets.set(wanted, { id: o.collectionId ?? o.deps.newId(), props: [] });
    const ref = o.refBook.collections.get(wanted);
    if (wanted === o.dbId || ref === undefined) continue;
    const props = await liveProperties(o, CollectionId.parse(ref.targetId));
    if (props !== null) targets.set(wanted, { id: ref.targetId, props });
  }
  return targets;
}

function relationConfig(o: ConfigInput, targets: Targets, prop: NotionProperty): Record<string, unknown> | undefined {
  if (prop.relation === undefined) return undefined;
  const db = notionExternalId(prop.relation.targetNotionDatabaseId);
  const target = targets.get(db);
  if (target === undefined) return undefined;
  // Two-way only once the other side exists: it is adopted, never created a second time.
  const other = prop.relation.pairPropertyName === undefined || db === o.dbId ? undefined : o.refBook.properties.get(propertyRefId(db, prop.relation.pairPropertyName));
  return { targetCollectionId: target.id, limit: "no_limit", pair: other === undefined ? null : { propertyId: other.targetId } };
}

type Source = { id: PropertyId | undefined; type: NotionProperty["type"] | Property["def"]["type"] | undefined };

/** The property a rollup reads: one of this export, else one of the imported database its relation links. */
function rolledUp(o: ConfigInput, targets: Targets, { db, name, idOf }: { db: string; name: string; idOf: IdOf }): Source {
  if (db === o.dbId) return { id: idOf(name), type: o.exportProps.find((p) => p.name === name)?.type };
  const def = targets.get(db)?.props.find((p) => p.def.name === name)?.def;
  return { id: def?.id, type: def?.type };
}

/** A rollup maps when its relation does and the property it reads fits the calculation. */
function rollupConfig(o: ConfigInput, targets: Targets, { prop, idOf }: { prop: NotionProperty; idOf: IdOf }) {
  const rollup = prop.rollup;
  const relation = o.exportProps.find((p) => p.name === rollup?.relation);
  if (rollup === undefined || relation?.relation === undefined) return undefined;
  const db = notionExternalId(relation.relation.targetNotionDatabaseId);
  const source = rolledUp(o, targets, { db, name: rollup.property, idOf });
  const relationPropertyId = idOf(relation.name);
  if (!targets.has(db) || source.type === undefined || source.type === "unsupported" || !rollupFunctionsFor(source.type).includes(rollup.function)) return undefined;
  if (source.id === undefined || relationPropertyId === undefined) return undefined;
  return { rollupVersion: 1, relationPropertyId, targetPropertyId: source.id, function: rollup.function };
}

/** The config of each relation and rollup whose databases are here. */
export async function relationConfigs(o: ConfigInput): Promise<LinkConfig> {
  const targets = await linkedDatabases(o);
  return (prop, idOf) => (prop.type === "rollup" ? rollupConfig(o, targets, { prop, idOf }) : relationConfig(o, targets, prop));
}

type ApplyInput = {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  export: NotionExport;
  outcomes: readonly RowOutcome[];
  refBook: RefBook;
  collectionId: CollectionId;
  byName: PropertyTargets;
  runId: string;
  nextOrdinal: () => number;
};

type Wanted = { props: Record<PropertyId, RowId[]>; missing: Map<string, number> };

function linksOf(o: ApplyInput, row: NotionRow, rowIds: ReadonlyMap<string, RowId>): Wanted {
  const out: Wanted = { props: {}, missing: new Map() };
  for (const [name, value] of Object.entries(row.props)) {
    const target = o.byName.get(name);
    if (value.type !== "relation" || target?.def.type !== "relation") continue;
    const found = value.notionPageIds.map((id) => rowIds.get(notionExternalId(id)));
    const lost = found.filter((id) => id === undefined).length;
    if (lost > 0) out.missing.set(name, lost);
    const ids = [...new Set(found.flatMap((id) => id ?? []))];
    if (ids.length > 0) out.props[PropertyId.parse(target.id)] = target.def.config.limit === "one" ? ids.slice(0, 1) : ids;
  }
  return out;
}

/** Rows imported before (any database) and in this run, by Notion page id. */
function knownRows(o: ApplyInput): Map<string, RowId> {
  const ids = new Map<string, RowId>([...o.refBook.rows].map(([externalId, ref]) => [externalId, RowId.parse(ref.targetId)]));
  for (const outcome of o.outcomes) if (outcome.rowId !== null) ids.set(outcome.externalId, outcome.rowId);
  return ids;
}

type Write = { outcome: RowOutcome; rowId: RowId; row: NotionRow; props: Record<PropertyId, RowId[]>; current: Row["props"] | undefined };

async function writeLinks(o: ApplyInput, { outcome, rowId, row, props, current }: Write): Promise<string[]> {
  const changed = Object.entries(props).filter(([id, ids]) => JSON.stringify(current?.[PropertyId.parse(id)]) !== JSON.stringify(ids));
  if (changed.length === 0) return [];
  const latest = outcome.created ? await readRow(o.deps.content.rows, o.ctx, { collectionId: o.collectionId, rowId }) : undefined;
  try {
    await o.deps.content.rows.patch(withMutationId(o.ctx, updateMutationId(o.runId, o.nextOrdinal())), {
      rowId,
      props: Object.fromEntries(changed),
      silent: true,
      ...(outcome.created ? { importUpdatedAt: editInstant(row, latest?.updatedAt, o.ctx.now) } : {}),
    });
    return [];
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    return [`the links of row ${outcome.externalId} could not be set (${err.code})`];
  }
}

/** Writes the relation values of every imported row; pages outside the import are counted and left out. */
export async function applyRowRelations(o: ApplyInput): Promise<CoverResult> {
  const result: CoverResult = { files: { downloaded: 0, linked: 0, failed: 0 }, warnings: [] };
  if (![...o.byName.values()].some((t) => t.def.type === "relation")) return result;
  const rowIds = knownRows(o);
  const rows = new Map(o.export.rows.map((row) => [row.id, row]));
  const live = new Map((await listAllRows(o.deps.content.rows, o.ctx, o.collectionId)).map((row) => [row.id, row]));
  const missing = new Map<string, number>();
  for (const outcome of o.outcomes) {
    const row = rows.get(outcome.notionRowId);
    if (row === undefined || outcome.rowId === null || outcome.state === "trashed") continue;
    const wanted = linksOf(o, row, rowIds);
    for (const [name, n] of wanted.missing) missing.set(name, (missing.get(name) ?? 0) + n);
    result.warnings.push(...(await writeLinks(o, { outcome, rowId: outcome.rowId, row, props: wanted.props, current: live.get(outcome.rowId)?.props })));
  }
  for (const [name, n] of missing) result.warnings.push(`${n} linked pages in "${name}" are not part of the import and were left out`);
  return result;
}
