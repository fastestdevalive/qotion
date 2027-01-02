import {
  PageId,
  ROWS_LIMIT_MAX,
  RowId,
  type CollectionBundle,
  type CollectionId,
  type PropertyId,
  type PropertyValue,
  type Row,
  type UserId,
} from "@tn/core/contracts";
import type { ServiceCtx } from "../db/ctx.ts";
import { AppError } from "../errors.ts";
import type { McpRow, McpServices, PageLook, Parent, RowMeta } from "./ports.ts";
import type { McpServiceDeps } from "./service-deps.ts";
import { createPageComment, readPageComments } from "./services-comments.ts";
import { patchPageLook } from "./services-look.ts";
import { canReadTeam, readPersonalTeamId, readTeams } from "./services-teams.ts";
import {
  applyDatabaseSchemaOp,
  createCollectionView,
  createDatabaseWithProperties,
  readCollection,
} from "./services-databases.ts";

export type { McpServiceDeps } from "./service-deps.ts";

const MCP_ROWS_CAP = 5_000;


const nextWriteCtx = (ctx: ServiceCtx, newId: () => string): ServiceCtx => ({ ...ctx, clientMutationId: newId() });
const ctxWith = (ctx: ServiceCtx, mutationId: string | undefined, newId: () => string): ServiceCtx =>
  mutationId === undefined ? nextWriteCtx(ctx, newId) : { ...ctx, clientMutationId: mutationId };
const stripSentinels = (snippet: string | null): string => (snippet ?? "").replace(/[\uE000\uE001]/g, "");
const titleValue = (title: string): PropertyValue => (title === "" ? [] : [{ text: title }]);
const titlePropId = (bundle: CollectionBundle): PropertyId | null =>
  bundle.properties.find((p) => p.def.type === "title")?.def.id ?? null;

/** `lastEditedAt`/`lastEditedBy` are optional on `Row`; without them the last property write is the last edit. */
const rowMeta = (row: Row): RowMeta => ({
  createdAt: row.createdAt,
  createdBy: row.createdBy,
  lastEditedAt: row.lastEditedAt ?? row.updatedAt,
  lastEditedBy: row.lastEditedBy ?? row.updatedBy,
  ...(row.rollups === undefined ? {} : { rollups: row.rollups }),
});

async function listAllRows(deps: McpServiceDeps, ctx: ServiceCtx, collectionId: CollectionId) {
  const out: McpRow[] = [];
  const related = new Map<RowId, string>();
  let cursor: string | undefined;
  while (out.length < MCP_ROWS_CAP) {
    const limit = Math.min(ROWS_LIMIT_MAX, MCP_ROWS_CAP - out.length);
    const page = await deps.rows.list(ctx, { collectionId, limit, ...(cursor === undefined ? {} : { cursor }) });
    for (const ref of page.related ?? []) related.set(ref.id, ref.title);
    for (const row of page.rows) out.push({ id: row.id, title: row.title, properties: row.props, related, ...rowMeta(row) });
    if (page.nextCursor === null || page.rows.length === 0) break;
    cursor = page.nextCursor;
  }
  return out;
}

async function readPageOrRow(deps: McpServiceDeps, ctx: ServiceCtx, id: PageId) {
  const detail = await deps.pages.get(ctx, { pageId: id });
  const { title, teamId, collectionId, trashedAt } = detail.page;
  const locked = detail.page.locked === true ? { locked: true as const } : {};
  const look = { icon: detail.page.icon, cover: detail.page.cover ?? null };
  // `rows.list` skips trashed rows, so a trashed page is answered from its summary alone.
  if (trashedAt !== null) return { id: detail.page.id, title, teamId, collectionId, properties: {}, trashedAt, ...locked, ...look };
  if (collectionId === null) return { id: detail.page.id, title, teamId, collectionId: null, properties: {}, ...locked, ...look };
  const rowsPage = await deps.rows.list(ctx, { collectionId, ids: [RowId.parse(id)], limit: 1 });
  const row = rowsPage.rows[0];
  if (row === undefined) throw new AppError("NOT_FOUND");
  const related = new Map((rowsPage.related ?? []).map((ref) => [ref.id, ref.title]));
  return { id: detail.page.id, title: row.title, teamId, collectionId, properties: row.props, rowMeta: rowMeta(row), related, ...look };
}

/** `breadcrumbs` follow parent pages only, so a top-level row continues at its database page. */
async function readLineage(deps: McpServiceDeps, ctx: ServiceCtx, id: PageId): Promise<PageId[]> {
  const detail = await deps.pages.get(ctx, { pageId: id });
  const chain = detail.breadcrumbs.map((b) => b.id);
  const top = chain[0];
  if (top === undefined) return [id];
  const { page } = top === id ? detail : await deps.pages.get(ctx, { pageId: top });
  if (page.collectionId === null) return chain;
  return [...(await readLineage(deps, ctx, PageId.parse(page.collectionId))), ...chain];
}

async function createPageOrRow(
  deps: McpServiceDeps,
  ctx: ServiceCtx,
  input: { parent: Parent; title: string; properties?: Record<PropertyId, PropertyValue>; append?: boolean; look?: PageLook; ids?: { create: string; look: string } },
): Promise<{ id: PageId; warnings: string[] }> {
  const { id } = await createBarePageOrRow(deps, ctx, input);
  const warnings = await patchPageLook(deps, ctx, { pageId: id, look: input.look, mutationId: input.ids?.look });
  return { id, warnings };
}

async function createBarePageOrRow(
  deps: McpServiceDeps,
  ctx: ServiceCtx,
  input: { parent: Parent; title: string; properties?: Record<PropertyId, PropertyValue>; append?: boolean; ids?: { create: string; look: string } },
): Promise<{ id: PageId }> {
  const writeCtx = ctxWith(ctx, input.ids?.create, deps.newId);
  if (input.parent.type === "collection") {
    const props: Record<PropertyId, PropertyValue> = { ...(input.properties ?? {}) };
    const titleId = titlePropId(await deps.collections.get(ctx, { collectionId: input.parent.collectionId }));
    if (titleId !== null && props[titleId] === undefined) props[titleId] = titleValue(input.title);
    const { row } = await deps.rows.create(writeCtx, { collectionId: input.parent.collectionId, props });
    return { id: PageId.parse(row.id) };
  }
  if (input.properties !== undefined && Object.keys(input.properties).length > 0) {
    throw new AppError("VALIDATION_FAILED", "Pages outside a database cannot have properties");
  }
  const teamId =
    input.parent.type === "team" ? input.parent.teamId : (await deps.pages.get(ctx, { pageId: input.parent.pageId })).page.teamId;
  const parentPageId = input.parent.type === "page" ? input.parent.pageId : null;
  const { page } = await deps.pages.create(writeCtx, {
    teamId,
    parentPageId,
    afterId: null,
    title: input.title,
    ...(input.append === undefined ? {} : { append: input.append }),
  });
  return { id: page.id };
}

async function updatePageOrRow(
  deps: McpServiceDeps,
  ctx: ServiceCtx,
  input: { id: PageId; title?: string; properties?: Record<PropertyId, PropertyValue>; look?: PageLook },
): Promise<{ overwrote: PropertyId[]; warnings: string[] }> {
  const result = await updatePageOrRowFields(deps, ctx, input);
  const warnings = await patchPageLook(deps, ctx, { pageId: input.id, look: input.look });
  return { ...result, warnings };
}

async function updatePageOrRowFields(
  deps: McpServiceDeps,
  ctx: ServiceCtx,
  input: { id: PageId; title?: string; properties?: Record<PropertyId, PropertyValue> },
): Promise<{ overwrote: PropertyId[] }> {
  const detail = await deps.pages.get(ctx, { pageId: input.id });
  if (detail.page.collectionId !== null) {
    const props: Record<PropertyId, PropertyValue> = { ...(input.properties ?? {}) };
    if (input.title !== undefined) {
      const titleId = titlePropId(await deps.collections.get(ctx, { collectionId: detail.page.collectionId }));
      if (titleId !== null && props[titleId] === undefined) props[titleId] = titleValue(input.title);
    }
    if (Object.keys(props).length === 0) return { overwrote: [] };
    const patched = await deps.rows.patch(nextWriteCtx(ctx, deps.newId), { rowId: RowId.parse(input.id), props, keepHidden: true });
    return { overwrote: patched.overwrote };
  }
  if (input.properties !== undefined && Object.keys(input.properties).length > 0) {
    throw new AppError("VALIDATION_FAILED", "Pages outside a database cannot have properties");
  }
  if (input.title === undefined) return { overwrote: [] };
  await deps.pages.patch(nextWriteCtx(ctx, deps.newId), { pageId: input.id, title: input.title });
  return { overwrote: [] };
}

async function movePageToParent(
  deps: McpServiceDeps,
  ctx: ServiceCtx,
  input: { id: PageId; parent: Exclude<Parent, { type: "collection" }>; afterId: PageId | null },
): Promise<void> {
  const teamId =
    input.parent.type === "team"
      ? input.parent.teamId
      : (await deps.pages.get(ctx, { pageId: input.parent.pageId })).page.teamId;
  const parentPageId = input.parent.type === "page" ? input.parent.pageId : null;
  await deps.pages.move(nextWriteCtx(ctx, deps.newId), { pageId: input.id, teamId, parentPageId, afterId: input.afterId });
}

/** Page body writes; each stored image is its own write (own `clientMutationId`), like an upload from the editor. */
function contentWrites(deps: McpServiceDeps): Pick<McpServices, "writeMarkdown" | "storeRemoteImage" | "storeRemoteFile"> {
  const writeMarkdown: McpServices["writeMarkdown"] = (...[ctx, id, markdown, opts]) =>
    deps.docWriter.applyMarkdown(ctxWith(ctx, opts.mutationId, deps.newId), { pageId: id, markdown, mode: opts.mode });
  const image = deps.remoteImages;
  const file = deps.remoteFiles;
  const out: Pick<McpServices, "writeMarkdown" | "storeRemoteImage" | "storeRemoteFile"> = { writeMarkdown };
  if (image !== undefined) {
    out.storeRemoteImage = async (...[ctx, id, url]) =>
      (await image.store(nextWriteCtx(ctx, deps.newId), { originPageId: id, url })).url;
  }
  if (file !== undefined) {
    out.storeRemoteFile = async (...[ctx, id, url, name]) =>
      (await file.store(nextWriteCtx(ctx, deps.newId), { originPageId: id, url, ...(name === undefined ? {} : { name }) })).url;
  }
  return out;
}

/** The names read is the permission check; only ids of members of this workspace come back. */
async function readMemberIdsByEmail(deps: McpServiceDeps, ...[ctx, emails]: Parameters<McpServices["memberIdsByEmail"]>) {
  if (emails.length === 0) return new Map<string, UserId>();
  const members = new Set<string>((await deps.directory.names(ctx, undefined)).map((m) => m.userId));
  const found = await Promise.all(emails.map(async (email) => ({ email, id: (await deps.userIdByEmail?.(email)) ?? null })));
  return new Map(found.flatMap(({ email, id }) => (id !== null && members.has(id) ? [[email, id] as const] : [])));
}

/** Maps real module services (passed as structural deps) to the MCP `McpServices` port. */
export function createMcpServices(deps: McpServiceDeps): McpServices {
  return {
    async workspace(ctx) {
      const detail = await deps.workspaces.get(ctx, undefined);
      return {
        id: detail.workspace.id,
        slug: detail.workspace.slug,
        name: detail.workspace.name,
        teams: detail.teams.filter((t) => canReadTeam(ctx, t)).map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
      };
    },
    teams: (ctx, input) => readTeams(deps, ctx, input),
    personalTeamId: (ctx) => readPersonalTeamId(deps, ctx),
    async listPages(ctx, input) {
      if (deps.pages.listChildren === undefined) throw new AppError("NOT_FOUND");
      return deps.pages.listChildren(ctx, input);
    },
    memberNames: (ctx) => deps.directory.names(ctx, undefined),
    memberIdsByEmail: (ctx, emails) => readMemberIdsByEmail(deps, ctx, emails),
    async search(ctx, input) {
      const scope = input.trashed === true ? ("trash" as const) : undefined;
      const { teamId } = input;
      const res = await deps.search.search(ctx, { q: input.query, limit: input.limit, ...(scope && { scope }), ...(teamId && { teamId }) });
      return res.hits.map((h) => ({ id: h.pageId, kind: h.kind, title: h.title, snippet: stripSentinels(h.snippet) }));
    },
    page: (ctx, id) => readPageOrRow(deps, ctx, id),
    pageMarkdown: (ctx, id) => deps.pageMarkdown(ctx, id),
    collection: (ctx, id) => readCollection(deps, ctx, id),
    rows: (ctx, id) => listAllRows(deps, ctx, id),
    createPage: (ctx, input) => createPageOrRow(deps, ctx, input),
    updatePage: (ctx, id, input) => updatePageOrRow(deps, ctx, { id, ...input }),
    ...contentWrites(deps),
    movePage: (ctx, id, target) => movePageToParent(deps, ctx, { id, parent: target, afterId: target.afterId ?? null }),
    trashPage: async (ctx, id) => {
      await deps.pages.trash(nextWriteCtx(ctx, deps.newId), { pageId: id });
    },
    lineage: (ctx, id) => readLineage(deps, ctx, id),
    restorePage: async (ctx, id) => {
      const res = await deps.pages.restore(nextWriteCtx(ctx, deps.newId), { pageId: id });
      return { restoredIds: res.restoredIds, restoredTo: res.restoredTo };
    },
    createDatabase: (ctx, input) => createDatabaseWithProperties(deps, ctx, input),
    applySchemaOp: (ctx, id, op) => applyDatabaseSchemaOp(deps, ctx, { collectionId: id, op }),
    createView: (ctx, input) => createCollectionView(deps, ctx, input),
    updateView: async (...[ctx, id, input, ifMatch]) => {
      if (input.config === undefined) throw new AppError("VALIDATION_FAILED", "View config is required");
      const config = input.name === undefined ? input.config : { ...input.config, name: input.name };
      await deps.views.update(nextWriteCtx(ctx, deps.newId), { id, config, ifMatch });
    },
    async defaultTeamId(ctx) {
      const detail = await deps.workspaces.get(ctx, undefined);
      const team = detail.teams.find((t) => t.isDefault);
      if (team === undefined) throw new AppError("NOT_FOUND", "Default team not found");
      return team.id;
    },
    getComments: (ctx, input) => readPageComments(deps, ctx, input),
    createComment: (ctx, input) => createPageComment(deps, ctx, input),
  };
}
