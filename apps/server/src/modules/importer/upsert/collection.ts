import { CollectionId, PageId, type CollectionBundle } from "@tn/core/contracts";
import { AppError } from "../../../errors.ts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import type { ExternalRef } from "../../content/index.ts";
import { pageState } from "./target-state.ts";
import { createMutationId, generationFor, isUnfinished, metaFor, notionExternalId, putRef, refGeneration, updateMutationId, withMutationId } from "./refs.ts";
import type { CollectionPlan, ImportInputs, ImportServiceDeps, RefBook } from "./types.ts";

type Deps = ImportServiceDeps;

// The collection description cap (contracts/api/v1/collections.ts); the report path never fails on a long one.
const descriptionOf = (input: ImportInputs): string => (input.export.database.description ?? "").slice(0, 2_000);

async function readBundle(deps: Deps, ctx: ServiceCtx, ref: { targetId: string } | null): Promise<CollectionBundle | null> {
  if (ref === null) return null;
  try {
    return await deps.content.collections.get(ctx, { collectionId: CollectionId.parse(ref.targetId) });
  } catch (err) {
    if (err instanceof AppError && err.code === "NOT_FOUND") return null;
    throw err;
  }
}

/** Resolves the collection ref into create/update/skip without writing (dry runs stop here). */
export async function planCollection(o: {
  deps: Deps;
  ctx: ServiceCtx;
  input: ImportInputs;
  refs: Map<string, ExternalRef>;
}): Promise<CollectionPlan> {
  const { deps, ctx, input, refs } = o;
  const externalId = notionExternalId(input.export.database.id);
  const ref = refs.get(externalId) ?? null;
  if (ref === null) {
    return { action: "create", collectionId: null, pageId: null, bundle: null, generation: 0, warning: null };
  }
  const state = await pageState(deps.pages, ctx, PageId.parse(ref.targetId));
  if (state === "trashed") {
    return {
      action: "skip",
      collectionId: null,
      pageId: null,
      bundle: null,
      generation: 0,
      warning: `collection ${input.export.database.title} is in trash in Qotion; skipped`,
    };
  }
  if (state === "missing") {
    return { action: "create", collectionId: null, pageId: null, bundle: null, generation: generationFor(ref), warning: null };
  }
  const bundle = await readBundle(deps, ctx, ref);
  if (bundle === null) {
    return { action: "create", collectionId: null, pageId: null, bundle: null, generation: generationFor(ref), warning: null };
  }
  return {
    action: "update",
    collectionId: bundle.collection.id,
    pageId: PageId.parse(bundle.collection.id),
    bundle,
    generation: refGeneration(ref),
    warning: null,
  };
}

/** Creates or updates the collection; returns the plan with ids filled in. */
export async function applyCollection(o: {
  deps: Deps;
  ctx: ServiceCtx;
  input: ImportInputs;
  plan: CollectionPlan;
  runId: string;
}): Promise<CollectionPlan> {
  const { deps, ctx, input, plan, runId } = o;
  if (plan.action === "skip") return plan;
  const externalId = notionExternalId(input.export.database.id);
  if (plan.action === "create") {
    const bundle = await deps.content.collections.create(
      withMutationId(ctx, createMutationId("collection", externalId, plan.generation)),
      { parent: { type: "team", teamId: input.teamId }, inline: false, title: input.export.database.title },
    );
    const collectionId = CollectionId.parse(bundle.collection.id);
    await putRef(deps.externalRefs, ctx, {
      targetType: "collection",
      externalId,
      targetId: collectionId,
      meta: metaFor({ generation: plan.generation, bodyWritten: false }),
    });
    // `collections.create` takes no description, so it is a second write with its own deterministic id.
    const description = descriptionOf(input);
    if (description !== "") {
      await deps.content.collections.patch(
        withMutationId(ctx, createMutationId("collection", `${externalId}:description`, plan.generation)),
        { collectionId, description },
      );
    }
    return { ...plan, collectionId, pageId: PageId.parse(collectionId), bundle };
  }
  const bundle = plan.bundle;
  if (bundle === null) throw new AppError("INTERNAL", "collection update without a bundle");
  if (bundle.collection.description !== descriptionOf(input)) {
    await deps.content.collections.patch(withMutationId(ctx, updateMutationId(runId, 1)), {
      collectionId: bundle.collection.id,
      description: descriptionOf(input),
    });
  }
  return plan;
}

/** Clears the unfinished mark of the database once its rows, icon and cover are in place. */
export async function finishCollection(o: {
  deps: Deps;
  ctx: ServiceCtx;
  input: ImportInputs;
  refBook: RefBook;
  collectionAction: "create" | "update";
  collectionId: CollectionId;
}): Promise<void> {
  const externalId = notionExternalId(o.input.export.database.id);
  const ref = o.refBook.collections.get(externalId) ?? null;
  const created = o.collectionAction === "create";
  if (!created && !isUnfinished(ref)) return;
  const generation = created ? generationFor(ref) : refGeneration(ref);
  await putRef(o.deps.externalRefs, o.ctx, {
    targetType: "collection",
    externalId,
    targetId: o.collectionId,
    meta: metaFor({ generation, bodyWritten: true }),
  });
}
