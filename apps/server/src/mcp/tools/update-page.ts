import {
  type PageId,
  type PropertyDef,
  type PropertyId,
  type PropertyValue,
  UpdatePageInput,
  UpdatePageOutput,
} from "@tn/core/contracts";
import type { ServiceCtx } from "../../db/ctx.ts";
import { AppError } from "../../errors.ts";
import { pageLocked } from "../../modules/content/index.ts";
import type { Located, PageLook } from "../ports.ts";
import { imageBudget, writeAgentMarkdown } from "../agent-images.ts";
import { type EmailIds, personEmails, toStoredProps } from "../refs.ts";
import { pageUrl } from "../render.ts";
import { defineToolDef, type ToolEnv } from "../tool.ts";
import { hasLook, toPageLook } from "./page-look.ts";
import { resolveEmails } from "./person-emails.ts";
import { resolveReadable } from "./readable.ts";

async function loadPropDefs(
  env: ToolEnv,
  ctx: ServiceCtx,
  located: Located,
): Promise<readonly PropertyDef[] | null> {
  if (located.kind !== "page" || located.collectionId === null) return null;
  const col = await env.services.collection(ctx, located.collectionId);
  return col.properties.map((p) => p.def);
}

function buildUpdateProps(
  propDefs: readonly PropertyDef[] | null,
  { raw, emails }: { raw: UpdatePageInput["properties"]; emails: EmailIds },
): Record<string, PropertyValue> | undefined {
  if (raw === undefined) return undefined;
  if (propDefs === null) {
    if (Object.keys(raw).length > 0) {
      throw new AppError("VALIDATION_FAILED", "Pages outside a database cannot have properties");
    }
    return undefined;
  }
  return toStoredProps(propDefs, raw, emails);
}

function mapOverwroteNames(propDefs: readonly PropertyDef[] | null, overwrote: readonly PropertyId[]): string[] {
  if (overwrote.length === 0 || propDefs === null) return [];
  const nameById = new Map(propDefs.map((p) => [p.id, p.name]));
  return overwrote.map((id) => nameById.get(id) ?? id);
}

type FieldsUpdate = {
  ctx: ServiceCtx;
  pageId: PageId;
  title: string | undefined;
  properties: Record<PropertyId, PropertyValue> | undefined;
  look: PageLook;
};

/** Title, properties, icon and cover in one page write, when any is given; the warnings are covers not set. */
async function updateFields(env: ToolEnv, u: FieldsUpdate): Promise<{ overwrote: PropertyId[]; warnings: string[] }> {
  if (u.title === undefined && u.properties === undefined && !hasLook(u.look)) return { overwrote: [], warnings: [] };
  const res = await env.services.updatePage(u.ctx, u.pageId, {
    ...(u.title === undefined ? {} : { title: u.title }),
    ...(u.properties === undefined ? {} : { properties: u.properties }),
    look: u.look,
  });
  return { overwrote: res.overwrote, warnings: res.warnings ?? [] };
}

async function runUpdatePage(env: ToolEnv, input: UpdatePageInput): Promise<UpdatePageOutput> {
  const { ctx, located } = await resolveReadable(env, input.page_id);
  if (located.kind === "view") throw new AppError("NOT_FOUND");
  // Before the title is written or an image is downloaded
  if (input.content !== undefined && (await env.services.page(ctx, located.pageId)).locked === true) throw pageLocked();
  const propDefs = await loadPropDefs(env, ctx, located);
  const named = propDefs === null || input.properties === undefined ? [] : personEmails(propDefs, input.properties);
  const properties = buildUpdateProps(propDefs, { raw: input.properties, emails: await resolveEmails(env, ctx, named) });
  const look = toPageLook(input);
  const fields = await updateFields(env, { ctx, pageId: located.pageId, title: input.title, properties, look });
  const overwrote = fields.overwrote;
  const warnings = [...fields.warnings];
  const body = input.content === undefined ? undefined : { pageId: located.pageId, ...input.content, budget: imageBudget() };
  if (body !== undefined) warnings.push(...(await writeAgentMarkdown(env, ctx, body)));
  const ws = await env.services.workspace(ctx);
  const out = { id: located.pageId, url: pageUrl(env.appUrl, ws.slug, located.pageId), overwrote: mapOverwroteNames(propDefs, overwrote) };
  return warnings.length === 0 ? out : { ...out, warnings };
}

export const updatePageTool = defineToolDef({
  name: "update_page",
  input: UpdatePageInput,
  output: UpdatePageOutput,
  write: true,
  run: (env, input) => runUpdatePage(env, input),
});
