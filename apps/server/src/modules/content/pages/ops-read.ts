import { CollectionId, PageId, TRASH_PAGE_LIMIT, type PageDetail, type PageTree, type TrashList, type TrashQuery } from "@tn/core/contracts";
import { can } from "@tn/core/domain";
import { subjectOf, type ServiceCtx } from "../../../db/ctx.ts";
import { AppError } from "../../../errors.ts";
import { ensurePersonalTeam, op, type Op } from "../../workspaces/index.ts";
import { userActor, userOnly, type OpSupport } from "./op-support.ts";
import { ancestorChain, getPage, hasCollectionRow, hasLiveChildren, listTeamRefs, listTree, listTrash, type TrashCursor } from "./repo.ts";
import { toSummary, toTrashItem } from "./summary.ts";

/** The most pages one tree response carries (the API contract's cap). */
export const TREE_CAP = 5_000;

const workspaceFacts = (sup: OpSupport) => (ctx: ServiceCtx) => sup.deps.access.accessFacts(subjectOf(ctx));

/**
 * `page.read` is per team, so the tree and the trash list check membership (`workspace.read`) and filter
 * teams in SQL (Permission map): the tree lists joined teams only (open ones are joined from Settings),
 * the trash list every readable team.
 */
export function getTreeOp(sup: OpSupport): Op<undefined, PageTree> {
  return op("workspace.read", workspaceFacts(sup), userOnly(async (ctx) => {
    // Agents too: MCP `create_pages` into Private may be the first thing that needs the personal team.
    await ensurePersonalTeam(
      { orm: sup.deps.db.orm, write: sup.deps.write, newId: sup.deps.newId, now: sup.deps.now },
      ctx.workspaceId,
      userActor(ctx).userId,
    );
    const teamIds = await sup.deps.access.memberTeamIds(subjectOf(ctx));
    const [rows, teams] = await Promise.all([listTree(sup.read(ctx), teamIds, TREE_CAP), listTeamRefs(sup.read(ctx), teamIds)]);
    return { teams, pages: rows.map(toSummary) };
  }));
}

export function getOp(sup: OpSupport): Op<{ pageId: PageId }, PageDetail> {
  return op("page.read", (ctx, input) => sup.pageFacts(ctx, input.pageId), userOnly(async (ctx, input, facts) => {
    const r = sup.read(ctx);
    const row = await getPage(r, input.pageId);
    if (row === null) throw new AppError("NOT_FOUND");
    const [breadcrumbs, isDatabase, hasChildren] = await Promise.all([
      ancestorChain(r, row.id),
      row.parentType === "collection" ? Promise.resolve(false) : hasCollectionRow(r, CollectionId.parse(row.id)),
      hasLiveChildren(r, row.id),
    ]);
    return {
      page: toSummary(row),
      breadcrumbs,
      canEdit: row.trashedAt === null && can(userActor(ctx), "page.update", facts),
      canLock: row.trashedAt === null && can(userActor(ctx), "page.delete_forever", facts),
      isDatabase,
      hasChildren,
    };
  }));
}

function encodeCursor(cursor: TrashCursor): string {
  return Buffer.from(`${cursor.trashedAt.toISOString()}|${cursor.id}`).toString("base64url");
}

function decodeCursor(raw: string): TrashCursor {
  const [at, id, ...rest] = Buffer.from(raw, "base64url").toString("utf8").split("|");
  const trashedAt = new Date(at ?? "");
  const parsedId = PageId.safeParse(id);
  if (rest.length > 0 || Number.isNaN(trashedAt.getTime()) || !parsedId.success) {
    throw new AppError("VALIDATION_FAILED", "Invalid cursor");
  }
  return { trashedAt, id: parsedId.data };
}

export function listTrashOp(sup: OpSupport): Op<TrashQuery, TrashList> {
  return op("workspace.read", workspaceFacts(sup), userOnly(async (ctx, query) => {
    const limit = query.limit ?? TRASH_PAGE_LIMIT;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const teamIds = await sup.deps.access.readablePageTeamIds(subjectOf(ctx));
    const rows = await listTrash(sup.read(ctx), teamIds, { cursor, limit: limit + 1 });
    const page = rows.slice(0, limit);
    const trashedAt = page[page.length - 1]?.trashedAt ?? null;
    const lastId = page[page.length - 1]?.id;
    const hasMore = rows.length > limit && trashedAt !== null && lastId !== undefined;
    return { items: page.map(toTrashItem), nextCursor: hasMore ? encodeCursor({ trashedAt, id: lastId }) : null };
  }));
}
