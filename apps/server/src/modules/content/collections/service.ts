import {
  CollectionId,
  PageId,
  PropertyId,
  SweepOrphanInlineV1,
  ViewId,
  WorkspaceId,
  storedCollectionUpdated,
  storedPageCreated,
  type Collection,
  type CollectionBundle,
  type CreateCollectionBody,
  type ListCollectionsQuery,
  type ListCollectionsResponse,
  type PropertyDef,
} from "@tn/core/contracts";
import { can } from "@tn/core/domain";
import { subjectOf, type ServiceCtx } from "../../../db/ctx.ts";
import type { Scoped } from "../../../db/scoped.ts";
import { withWrite, type WriteDeps } from "../../../db/withWrite.ts";
import { AppError } from "../../../errors.ts";
import { OP, op, type Op } from "../../workspaces/index.ts";
import { duplicatePageTree } from "../pages/duplicate.ts";
import { createOpSupport, userActor, userOnly, type OpSupport } from "../pages/op-support.ts";
import { positionAfter } from "../pages/position.ts";
import { getPage, getPageLocked, hasCollectionRow, holdUnlocked, insertPage, listChildrenPositions, lockTree } from "../pages/repo.ts";
import { resolveDestination } from "../pages/tree-rules.ts";
import { loadCollectionSchema } from "../schema/read.ts";
import type { CollectionServiceDeps } from "./deps.ts";
import { createTemplateOps } from "./templates.ts";
import {
  getBundle,
  insertCollection,
  insertDefaultView,
  insertTitleProperty,
  listReadable,
  setUnclaimed,
  toCollectionWire,
  updateDescription,
} from "./repo.ts";

export type { CollectionServiceDeps };
export type GetCollectionInput = { collectionId: CollectionId; viewId?: ViewId };
export type DuplicateCollectionInput = { collectionId: CollectionId; forBlock?: boolean };
export type PatchCollectionInput = { collectionId: CollectionId; description?: string; descriptionHidden?: boolean };
export type CollectionSchemaSummary = { properties: PropertyDef[]; version: number };

async function resolveCreateDestination(s: Scoped, { parent, inline }: CreateCollectionBody) {
  if (parent.type === "page") {
    // Its block could not be put in a locked body, and the server would then take the database for deleted
    if (inline) await holdUnlocked(s, [parent.pageId]);
    const parentRow = await getPage(s, parent.pageId);
    if (parentRow === null) throw new AppError("NOT_FOUND");
    const siblings = await listChildrenPositions(s, { teamId: parentRow.teamId, parentPageId: parentRow.id });
    const dest = resolveDestination({
      input: { teamId: parentRow.teamId, parentPageId: parentRow.id, afterId: null },
      parent: parentRow,
      movingIds: new Set(),
      siblings,
    });
    return { dest, siblings };
  }
  const siblings = await listChildrenPositions(s, { teamId: parent.teamId, parentPageId: null });
  const dest = resolveDestination({
    input: { teamId: parent.teamId, parentPageId: null, afterId: null },
    parent: null,
    movingIds: new Set(),
    siblings,
  });
  return { dest, siblings };
}

async function insertNewCollection(o: {
  ctx: ServiceCtx;
  deps: CollectionServiceDeps;
  s: Scoped;
  input: CreateCollectionBody;
}): Promise<{ result: CollectionBundle; teamId: ReturnType<typeof toCollectionWire>["teamId"]; event: ReturnType<typeof storedPageCreated>; collectionId: CollectionId }> {
  const { ctx, deps, s, input } = o;
  await lockTree(s);
  const { dest, siblings } = await resolveCreateDestination(s, input);
  const collectionId = CollectionId.parse(deps.newId());
  const actorUserId = userActor(ctx).userId;
  const page = await insertPage(s, {
    id: PageId.parse(collectionId),
    teamId: dest.teamId,
    parentType: dest.parentType,
    parentPageId: dest.parentPageId,
    title: input.title ?? "",
    position: positionAfter(siblings, null),
    createdBy: actorUserId,
    at: ctx.now,
  });
  const col = await insertCollection(s, {
    id: collectionId,
    isInline: input.inline,
    orphanedAt: input.inline ? ctx.now : null,
    createdBy: actorUserId,
    at: ctx.now,
  });
  const titleId = PropertyId.parse(deps.newId());
  const titleProp = await insertTitleProperty(s, { collectionId, id: titleId });
  const defaultView = await insertDefaultView(s, {
    collectionId,
    id: ViewId.parse(deps.newId()),
    titleId,
    createdBy: actorUserId,
    at: ctx.now,
  });
  const event = storedPageCreated(page.teamId, {
    pageId: page.id,
    parentType: page.parentType,
    parentPageId: page.parentPageId,
    title: page.title,
    position: page.position,
    version: page.version,
  });
  const collection = {
    id: collectionId,
    workspaceId: ctx.workspaceId,
    teamId: page.teamId,
    title: page.title,
    description: col.description,
    descriptionHidden: false,
    isInline: col.isInline,
    parentPageId: page.parentPageId,
    version: col.version,
    createdAt: col.createdAt.toISOString(),
    updatedAt: col.updatedAt.toISOString(),
  };
  return { result: { collection, properties: [titleProp], views: [defaultView] }, teamId: page.teamId, event, collectionId };
}

function createCollectionOp(sup: OpSupport, deps: CollectionServiceDeps): Op<CreateCollectionBody, CollectionBundle> {
  return op(
    "page.create",
    (ctx, input) =>
      input.parent.type === "team" ? sup.teamFacts(ctx, input.parent.teamId) : sup.pageFacts(ctx, input.parent.pageId),
    userOnly(async (ctx, input) => {
      if (input.inline && input.parent.type !== "page") {
        throw new AppError("VALIDATION_FAILED", "an inline database needs a page parent");
      }
      return withWrite(deps.write, ctx, {
        intent: { verb: "collection.create", targetType: "collection" },
        run: async (tx, s) => {
          const { result, teamId, event, collectionId } = await insertNewCollection({ ctx, deps, s, input });
          if (input.inline && input.parent.type === "page") {
            await sweepUnlessClaimed(tx, { ctx, deps, hostPageId: input.parent.pageId, collectionId });
          }
          return {
            result,
            activity: { verb: "collection.create", targetType: "collection", targetId: collectionId, teamId, event },
          };
        },
        replay: async (_tx, s, prior) => {
          const res = await getBundle(s, CollectionId.parse(prior.targetId));
          if (res === null) throw new AppError("NOT_FOUND");
          return res.bundle;
        },
      });
    }),
  );
}

function getCollectionOp(sup: OpSupport): Op<GetCollectionInput, CollectionBundle> {
  return op(
    "page.read",
    (ctx, input) => sup.pageFacts(ctx, PageId.parse(input.collectionId)),
    userOnly(async (ctx, input) => {
      const res = await getBundle(
        sup.read(ctx),
        input.collectionId,
        input.viewId === undefined ? undefined : { viewId: input.viewId },
      );
      if (res === null) throw new AppError("NOT_FOUND");
      if (res.hostPageId !== null) {
        const hostFacts = await sup.pageFacts(ctx, res.hostPageId);
        if (!can(userActor(ctx), "page.read", hostFacts)) throw new AppError("NOT_FOUND");
      }
      return res.bundle;
    }),
  );
}

function listCollectionsOp(sup: OpSupport, deps: CollectionServiceDeps): Op<ListCollectionsQuery, ListCollectionsResponse> {
  return op(
    "workspace.read",
    (ctx) => deps.access.accessFacts(subjectOf(ctx)),
    userOnly(async (ctx, input) => {
      const teamIds = await deps.access.readablePageTeamIds(subjectOf(ctx));
      const items = await listReadable(sup.read(ctx), { teamIds, q: input.q, limit: input.limit });
      return { items };
    }),
  );
}

function patchCollectionOp(sup: OpSupport, deps: CollectionServiceDeps): Op<PatchCollectionInput, Collection> {
  return op(
    "page.update",
    (ctx, input) => sup.pageFacts(ctx, PageId.parse(input.collectionId)),
    userOnly((ctx, input) =>
      withWrite(deps.write, ctx, {
        intent: { verb: "collection.update", targetType: "collection", targetId: input.collectionId },
        run: async (_tx, s) => {
          const schema = await loadCollectionSchema(s, input.collectionId, { lock: "update" });
          if (schema === null) throw new AppError("NOT_FOUND");
          if (schema.trashedAt !== null) throw new AppError("PAGE_TRASHED");
          const updated = await updateDescription(s, {
            id: input.collectionId,
            description: input.description,
            descriptionHidden: input.descriptionHidden,
            at: ctx.now,
          });
          if (updated === null) throw new AppError("NOT_FOUND");
          const result: Collection = {
            ...toCollectionWire(schema),
            description: updated.description,
            descriptionHidden: updated.descriptionHidden,
            version: updated.version,
            updatedAt: updated.updatedAt.toISOString(),
          };
          const event = storedCollectionUpdated(schema.teamId, {
            collectionId: result.id,
            version: result.version,
            description: result.description,
            descriptionHidden: updated.descriptionHidden,
          });
          return {
            result,
            activity: { verb: "collection.update", targetType: "collection", targetId: result.id, teamId: schema.teamId, event },
          };
        },
        replay: async (_tx, s, prior) => {
          const schema = await loadCollectionSchema(s, CollectionId.parse(prior.targetId));
          if (schema === null) throw new AppError("NOT_FOUND");
          return toCollectionWire(schema);
        },
      }),
    ),
  );
}

function getSchemaOp(sup: OpSupport): Op<CollectionId, CollectionSchemaSummary | null> {
  const guarded = op(
    "page.read",
    (ctx, collectionId: CollectionId) => sup.pageFacts(ctx, PageId.parse(collectionId)),
    userOnly(async (ctx, collectionId) => {
      const schema = await loadCollectionSchema(sup.read(ctx), collectionId);
      if (schema === null || schema.trashedAt !== null) return null;
      return {
        properties: schema.properties.filter((p): p is PropertyDef => p.type !== "unknown"),
        version: schema.version,
      };
    }),
  );
  return Object.assign(
    async (ctx: ServiceCtx, collectionId: CollectionId) => {
      try {
        return await guarded(ctx, collectionId);
      } catch (err) {
        if (err instanceof AppError && (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")) return null;
        throw err;
      }
    },
    { [OP]: guarded[OP] },
  );
}

/**
 * An inline database made for a block starts unclaimed: if no block of the host page claims it within
 * `inlineDbUnclaimedSeconds` (an immediate undo, a closed tab), the sweep moves it to Trash.
 */
async function sweepUnlessClaimed(
  tx: Parameters<WriteDeps["jobs"]["enqueue"]>[0],
  o: { ctx: { workspaceId: WorkspaceId; now: Date }; deps: CollectionServiceDeps; hostPageId: PageId; collectionId: CollectionId },
): Promise<void> {
  const { ctx, deps, collectionId } = o;
  const payload = SweepOrphanInlineV1.parse({
    v: 1,
    workspaceId: ctx.workspaceId,
    hostPageId: o.hostPageId,
    collections: [{ id: collectionId, orphanedAt: ctx.now.toISOString() }],
    views: [],
  });
  const startAfter = new Date(ctx.now.getTime() + deps.inlineDbUnclaimedSeconds * 1000);
  await deps.write.jobs.enqueue(tx, "sweep-orphan-inline", payload, { startAfter });
}

function duplicateCollectionOp(sup: OpSupport, deps: CollectionServiceDeps): Op<DuplicateCollectionInput, CollectionBundle> {
  return op(
    "page.create",
    (ctx, input) => sup.pageFacts(ctx, PageId.parse(input.collectionId)),
    userOnly((ctx, input) =>
      withWrite(deps.write, ctx, {
        intent: { verb: "collection.duplicate", targetType: "collection" },
        run: async (tx, s) => {
          await lockTree(s);
          const sourcePageId = PageId.parse(input.collectionId);
          const source = await getPageLocked(s, sourcePageId);
          if (source === null) throw new AppError("NOT_FOUND");
          if (source.trashedAt !== null) throw new AppError("PAGE_TRASHED");
          if (!(await hasCollectionRow(s, input.collectionId))) throw new AppError("NOT_FOUND");

          const siblings = await listChildrenPositions(s, { teamId: source.teamId, parentPageId: source.parentPageId });
          const dupCtx = { actorUserId: userActor(ctx).userId, at: ctx.now, newId: deps.newId, jobs: deps.write.jobs };
          const { root } = await duplicatePageTree(s, dupCtx, {
            source,
            position: positionAfter(siblings, source.id),
            includeChildren: true,
            isFullPageDb: true,
          });
          const newColId = CollectionId.parse(root.id);
          const bundle = await getBundle(s, newColId, undefined);
          if (bundle === null) throw new Error("duplicateCollectionOp: bundle missing after insert");
          if (input.forBlock === true && bundle.bundle.collection.isInline && root.parentPageId !== null) {
            await setUnclaimed(s, newColId, ctx.now);
            await sweepUnlessClaimed(tx, { ctx, deps, hostPageId: root.parentPageId, collectionId: newColId });
          }
          const event = storedPageCreated(root.teamId, {
            pageId: root.id,
            parentType: root.parentType,
            parentPageId: root.parentPageId,
            title: root.title,
            position: root.position,
            version: root.version,
          });
          return {
            result: bundle.bundle,
            activity: { verb: "collection.duplicate", targetType: "collection", targetId: newColId, teamId: root.teamId, event },
          };
        },
        replay: async (_tx, s, prior) => {
          const bundle = await getBundle(s, CollectionId.parse(prior.targetId), undefined);
          if (bundle === null) throw new AppError("NOT_FOUND");
          return bundle.bundle;
        },
      }),
    ),
  );
}

export function createCollectionService(deps: CollectionServiceDeps) {
  const sup = createOpSupport({
    write: deps.write,
    db: deps.db,
    access: deps.access,
    pagesPort: deps.pagesPort,
    now: deps.now,
    newId: deps.newId,
    // No collection op restores a page; the pages ops' type still wants the hook.
    hooks: { emitPagesAccessChanged: async () => undefined, emitPageRestored: async () => undefined, ...deps.hooks },
  });
  return {
    ...createTemplateOps(sup, deps),
    create: createCollectionOp(sup, deps),
    get: getCollectionOp(sup),
    list: listCollectionsOp(sup, deps),
    patch: patchCollectionOp(sup, deps),
    getSchema: getSchemaOp(sup),
    duplicate: duplicateCollectionOp(sup, deps),
  };
}

export type CollectionService = ReturnType<typeof createCollectionService>;
