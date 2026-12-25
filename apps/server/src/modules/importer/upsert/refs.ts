import { createHash } from "node:crypto";
import { BlockAnchor, ExternalRefMeta, parseExternalRefMeta } from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import type { ExternalRef, ExternalRefsPort, RefTarget } from "../../content/index.ts";
import type { RefBook } from "./types.ts";

// External ids are source-agnostic strings stored in external_refs.
export const notionExternalId = (id: string): string => id.replaceAll("-", "").toLowerCase();

/**
 * The doc block id of a source block: the same on every run, so comment anchors survive body rewrites and
 * replays. Null when the source id is not usable as one (the markdown source's `md:` ids).
 */
export const sourceBlockId = (notionBlockId: string): string | null =>
  BlockAnchor.safeParse(notionExternalId(notionBlockId)).data ?? null;

export const propertyExternalId = (dbId: string, name: string): string => `${dbId}:prop:${name}`;

export const optionExternalId = (dbId: string, property: string, option: string): string =>
  `${dbId}:prop:${property}:opt:${option}`;

export const refGeneration = (ref: ExternalRef | null): number => ref?.meta?.generation ?? 0;

/** A ref pointing at a target that is gone recreates it at the next generation. */
export const generationFor = (ref: ExternalRef | null): number => (ref === null ? 0 : refGeneration(ref) + 1);

/** Marked at its creation, cleared by the run that wrote the rest of it: true after a run that stopped in between. */
export const isUnfinished = (ref: ExternalRef | null | undefined): boolean => ref?.meta?.unfinished === true;

export const hasBody = (ref: ExternalRef | null): boolean => ref?.meta?.bodyWritten === true;

const MAX_CMID_LENGTH = 120;

/** Deterministic mutation id for a create: a crash replays it instead of duplicating. */
export function createMutationId(targetType: RefTarget | "body" | "cover", externalId: string, generation: number): string {
  const raw = `import:notion:${targetType}:${externalId}:g${generation}`;
  if (raw.length <= MAX_CMID_LENGTH) return raw;
  const digest = createHash("sha1").update(externalId).digest("hex").slice(0, 16);
  return `import:notion:${targetType}:${digest}:g${generation}`;
}

/** Updates apply fresh values on every run, so their mutation id is per run and per write. */
export const updateMutationId = (runId: string, ordinal: number): string => `import:${runId}:${ordinal}`;

export const withMutationId = (ctx: ServiceCtx, clientMutationId: string): ServiceCtx => ({
  ...ctx,
  clientMutationId,
});

export const metaFor = (o: { generation?: number; bodyWritten?: boolean; unfinished?: true }): ExternalRefMeta =>
  parseExternalRefMeta({ v: 1, ...o });

export async function putRef(
  externalRefs: ExternalRefsPort,
  ctx: ServiceCtx,
  ref: { targetType: RefTarget; externalId: string; targetId: string; meta: ExternalRefMeta | null },
): Promise<void> {
  await externalRefs.upsert(ctx.workspaceId, { source: "notion", ...ref }, ctx.now);
}

/** Clears the unfinished mark once everything of the target is written. */
export async function finishRef(externalRefs: ExternalRefsPort, ctx: ServiceCtx, { targetType, externalId }: Pick<ExternalRef, "targetType" | "externalId">): Promise<void> {
  const ref = await externalRefs.find(ctx.workspaceId, targetType, externalId);
  if (ref === null || ref.meta === null || !isUnfinished(ref)) return;
  await putRef(externalRefs, ctx, { targetType, externalId, targetId: ref.targetId, meta: { ...ref.meta, unfinished: undefined } });
}

export async function loadRefBook(externalRefs: ExternalRefsPort, ctx: ServiceCtx): Promise<RefBook> {
  const workspaceId = ctx.workspaceId;
  const [collections, properties, options, views, rows, files] = await Promise.all([
    externalRefs.findAll(workspaceId, "collection"),
    externalRefs.findAll(workspaceId, "property"),
    externalRefs.findAll(workspaceId, "option"),
    externalRefs.findAll(workspaceId, "view"),
    externalRefs.findAll(workspaceId, "row"),
    externalRefs.findAll(workspaceId, "file"),
  ]);
  return { collections, properties, options, views, rows, files };
}
