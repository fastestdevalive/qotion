import { FetchInput, FetchOutput, PageId, RowId } from "@tn/core/contracts";
import type { ServiceCtx } from "../../db/ctx.ts";
import { AppError } from "../../errors.ts";
import type { Located, McpServices } from "../ports.ts";
import { pageUrl, rowToJsonProps, withNotice } from "../render.ts";
import { defineToolDef, type ToolEnv } from "../tool.ts";
import { lookFields } from "./page-look.ts";
import { toSchemaEntries } from "./schema-entries.ts";
import { toViewEntry } from "./view-entry.ts";

type Workspace = Awaited<ReturnType<McpServices["workspace"]>>;

/** `{ team }` of a readable page, empty if the team is not listed for this user. */
function teamField(ws: Workspace, teamId: Workspace["teams"][number]["id"]): Pick<FetchOutput, "team"> {
  const team = ws.teams.find((t) => t.id === teamId);
  return team === undefined ? {} : { team };
}

const lockFields = {
  locked: true,
  lock_notice: "This page is locked with a password. Its body is encrypted and can only be read in the app by someone who knows the password.",
} as const;

const trashFields = { in_trash: true, trash_notice: "This page is in Trash." } as const;

async function fetchPageOrRow(
  env: ToolEnv,
  ctx: ServiceCtx,
  located: Extract<Located, { kind: "page" }>,
): Promise<FetchOutput> {
  const [ws, page] = await Promise.all([env.services.workspace(ctx), env.services.page(ctx, located.pageId)]);
  const body = page.locked === true ? lockFields : { markdown: await env.services.pageMarkdown(ctx, located.pageId) };
  const base = {
    id: page.id,
    title: page.title,
    url: pageUrl(env.appUrl, ws.slug, page.id),
    workspace_id: ctx.workspaceId,
    ...teamField(ws, page.teamId),
    ...lookFields(page),
    ...body,
  };
  // The database of a trashed row may be in Trash too, so its schema is not read.
  if (page.trashedAt !== undefined) {
    return withNotice({ ...base, ...trashFields, type: located.collectionId === null ? "page" : "row" });
  }
  const col = located.collectionId === null ? null : await env.services.collection(ctx, located.collectionId);
  if (col === null) return withNotice({ ...base, type: "page" as const });
  if (page.rowMeta === undefined) throw new AppError("NOT_FOUND");
  const defs = col.properties.map((p) => p.def);
  const members = await env.services.memberNames(ctx);
  const row = { id: RowId.parse(page.id), properties: page.properties, ...page.rowMeta };
  const links = { related: page.related ?? new Map(), url: (id: RowId) => pageUrl(env.appUrl, ws.slug, id) };
  const properties = rowToJsonProps(defs, row, { people: new Map(members.map((m) => [m.userId, m.name])), links });
  return withNotice({ ...base, type: "row" as const, properties });
}

async function fetchDatabaseOrView(
  env: ToolEnv,
  ctx: ServiceCtx,
  located: Extract<Located, { kind: "database" | "view" }>,
): Promise<FetchOutput> {
  // A database shares its id with its page. Reading the page first matters: `collection` refuses a trashed one.
  const pageId = PageId.parse(located.collectionId);
  const [ws, page] = await Promise.all([env.services.workspace(ctx), env.services.page(ctx, pageId)]);
  const id = located.kind === "view" ? located.viewId : located.collectionId;
  const url = pageUrl(env.appUrl, ws.slug, pageId);
  const markdown = await env.services.pageMarkdown(ctx, pageId);
  if (page.trashedAt !== undefined) {
    const base = { id, type: located.kind, title: page.title, url, workspace_id: ctx.workspaceId, ...lookFields(page), markdown };
    return withNotice({ ...trashFields, ...teamField(ws, page.teamId), ...base });
  }
  const col = await env.services.collection(ctx, located.collectionId);
  const view = located.kind === "view" ? col.views.find((v) => v.id === located.viewId) : undefined;
  if (located.kind === "view" && view === undefined) throw new AppError("NOT_FOUND");
  const defs = col.properties.map((p) => p.def);
  return withNotice({
    id,
    type: located.kind,
    title: view ? view.name : col.title,
    url,
    workspace_id: ctx.workspaceId,
    ...teamField(ws, page.teamId),
    ...lookFields(page),
    markdown,
    description: col.description,
    schema: toSchemaEntries(col.properties),
    views: col.views.map((v) => toViewEntry(defs, v)),
  });
}

async function runFetch(env: ToolEnv, input: FetchInput): Promise<FetchOutput> {
  const { ctx, located } = await env.resolve(input.id);
  if (located.kind === "page") return fetchPageOrRow(env, ctx, located);
  return fetchDatabaseOrView(env, ctx, located);
}

export const fetch = defineToolDef({
  name: "fetch",
  input: FetchInput,
  output: FetchOutput,
  write: false,
  run: runFetch,
});
