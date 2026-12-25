// Notion database templates become our templates: title, icon, values, body and the database's default.
import { PageId, RowId, type CollectionId, type NotionExport, type NotionTemplate, type PropertyId, type PropertyValue } from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { applyBodies } from "./bodies.ts";
import { createMutationId, generationFor, hasBody, isUnfinished, metaFor, notionExternalId, putRef, refGeneration, updateMutationId, withMutationId } from "./refs.ts";
import { finishRows, mapRowProps } from "./rows.ts";
import { pageState } from "./target-state.ts";
import type { BodyPlan, ImportServiceDeps, PropertyTargets, RefBook, RowOutcome } from "./types.ts";

type TemplatesInput = {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  export: NotionExport;
  refBook: RefBook;
  /** Rewrite templates an earlier run created. */
  refresh: boolean;
  collectionId: CollectionId;
  byName: PropertyTargets;
  runId: string;
  nextOrdinal: () => number;
};

// Kept among the row refs (a template is a page with values); the prefix keeps the two apart.
const templateExternalId = (id: string): string => `template:${notionExternalId(id)}`;

const titleOf = (template: NotionTemplate): string => template.name.slice(0, 2_000);

/** `resumed`: an earlier run made it and stopped before its body was written. */
type Target = { externalId: string; id: PageId; created: boolean; resumed: boolean; bodyWritten: boolean; generation: number };

const setDefault = (o: TemplatesInput, templateId: PageId) =>
  o.deps.content.collections.setDefaultTemplate(withMutationId(o.ctx, updateMutationId(o.runId, o.nextOrdinal())), {
    collectionId: o.collectionId,
    templateId,
    scope: "all",
  });

/** The page to write: a new one, a live one on a refresh or when it is unfinished, else null. */
async function targetOf(o: TemplatesInput, template: NotionTemplate): Promise<Target | null> {
  const { deps, ctx, collectionId } = o;
  const externalId = templateExternalId(template.id);
  const ref = o.refBook.rows.get(externalId) ?? null;
  const state = ref === null ? "missing" : await pageState(deps.pages, ctx, PageId.parse(ref.targetId));
  const resumed = state === "live" && isUnfinished(ref);
  if (state === "trashed" || (state === "live" && !o.refresh && !resumed)) return null;
  if (state === "live") return { externalId, id: PageId.parse(ref?.targetId), created: false, resumed, bodyWritten: hasBody(ref), generation: refGeneration(ref) };
  const generation = generationFor(ref);
  const { id } = await deps.content.collections.createTemplate(
    withMutationId(ctx, createMutationId("row", externalId, generation)),
    { collectionId, title: titleOf(template) },
  );
  if (template.isDefault) await setDefault(o, id);
  return { externalId, id, created: true, resumed: false, bodyWritten: false, generation };
}

/** The title is the template's own (the page's), never a value. */
function valuesOf(template: NotionTemplate, byName: PropertyTargets): Record<PropertyId, PropertyValue> {
  const { props } = mapRowProps(template, byName);
  for (const target of byName.values()) if (target.def.type === "title") delete props[target.id];
  return props;
}

async function writeTemplate(o: TemplatesInput, template: NotionTemplate, { id, created }: Target): Promise<void> {
  const { deps, ctx } = o;
  const mutation = () => withMutationId(ctx, updateMutationId(o.runId, o.nextOrdinal()));
  const patch = { ...(created ? {} : { title: titleOf(template) }), ...(template.icon === undefined ? {} : { icon: template.icon }) };
  if (Object.keys(patch).length > 0) await deps.content.pages.patch(mutation(), { pageId: id, ...patch });
  const props = valuesOf(template, o.byName);
  if (Object.keys(props).length > 0) await deps.content.rows.patch(mutation(), { rowId: RowId.parse(id), props, silent: true });
  // A refresh takes Notion's current default.
  if (!created && template.isDefault) await setDefault(o, id);
}

async function applyTemplate(o: TemplatesInput, template: NotionTemplate): Promise<RowOutcome | null> {
  const target = await targetOf(o, template);
  if (target === null) return null;
  const { externalId, id, created, resumed, bodyWritten, generation } = target;
  // Only the body is missing from an unfinished template: its ref is saved after everything else.
  if (!resumed || o.refresh) await writeTemplate(o, template, target);
  // A run that fails before the ref is retried as a creation, so the default, icon and values are not lost.
  if (created) await putRef(o.deps.externalRefs, o.ctx, { targetType: "row", externalId, targetId: id, meta: metaFor({ generation, bodyWritten: false, unfinished: true }) });
  return { notionRowId: template.id, externalId, state: "live", created: created || resumed, resumed, bodyWritten, generation, rowId: RowId.parse(id) };
}

/** Templates in Notion's order; their bodies are written like row bodies. */
export async function applyTemplates(o: TemplatesInput): Promise<BodyPlan> {
  const outcomes: RowOutcome[] = [];
  for (const template of o.export.templates ?? []) {
    const outcome = await applyTemplate(o, template);
    if (outcome !== null) outcomes.push(outcome);
  }
  const plan = await applyBodies({
    deps: o.deps,
    ctx: o.ctx,
    export: o.export,
    outcomes,
    refreshBodies: o.refresh,
    runId: o.runId,
    nextOrdinal: o.nextOrdinal,
  });
  await finishRows({ deps: o.deps, ctx: o.ctx, outcomes });
  return plan;
}
