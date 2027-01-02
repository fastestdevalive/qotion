import { isDeepStrictEqual } from "node:util";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import {
  checkDocLimits,
  CollectionId,
  DocBlock,
  type DeriveBlocksPayload,
  type FileId,
  type PageId,
  TeamId,
  type UserId,
  type WorkspaceId,
} from "@tn/core/contracts";
import type { Db } from "../../../../db/client.ts";
import { scopedRead } from "../../../../db/scoped.ts";
import { runInTx, type WriteTx } from "../../../../db/tx.ts";
import type { Bus, RowDerivedBusMessage } from "../../../../infra/bus/port.ts";
import { getUsersByIds } from "../../../identity/index.ts";
import { filterMemberIds } from "../../../workspaces/index.ts";
import { readPageCover } from "../../pages/repo.ts";
import { pages } from "../../pages/tables.ts";
import { yDocToBlocks } from "../blocks/convert.ts";
import { readDoc } from "../store/repo.ts";
import { blocks as blocksTable, pageDocs } from "../tables.ts";
import { blockText, fileIdFromUrl, type MentionName } from "./block-text.ts";
import { changedBlockIds, loadBlockSignatures } from "./changed-blocks.ts";
import type { DeriveHooks } from "./hooks.ts";
import type { DeriveFilesPort } from "./ports.ts";
import { buildRowPreview } from "./preview.ts";
import { propertyFileIds } from "../../rows/row-files.ts";

const BODY_TEXT_MAX_CHARS = 100_000;
const BLOCK_INSERT_CHUNK = 500;

export type DeriveLog = (msg: string, meta: Record<string, unknown>) => void;

export type DeriveBlocksDeps = {
  db: Db;
  files: DeriveFilesPort;
  now: () => Date;
  hooks?: Pick<DeriveHooks, "emitBodyDerived">;
  log?: DeriveLog;
  /** Tells open databases to re-read a row once a changed card preview is committed. */
  bus?: Pick<Bus, "publish">;
};

export type DeriveBlocksHandler = (payload: DeriveBlocksPayload) => Promise<void>;

type BlockRow = typeof blocksTable.$inferInsert;

const defaultLog: DeriveLog = (msg, meta) => {
  console.warn(JSON.stringify({ level: "warn", msg, ...meta }));
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateBlockList(items: readonly unknown[], ctx: { workspaceId: WorkspaceId; pageId: PageId; log: DeriveLog }): DocBlock[] {
  const out: DocBlock[] = [];
  for (const raw of items) {
    if (!isRecord(raw)) {
      ctx.log("derive-blocks: dropped non-object block", { workspaceId: ctx.workspaceId, pageId: ctx.pageId });
      continue;
    }
    const rawChildren = Array.isArray(raw.children) ? raw.children : [];
    const children = validateBlockList(rawChildren, ctx);
    const parsed = DocBlock.safeParse({ ...raw, children });
    if (!parsed.success) {
      ctx.log("derive-blocks: dropped invalid block", {
        workspaceId: ctx.workspaceId,
        pageId: ctx.pageId,
        blockId: typeof raw.id === "string" ? raw.id : null,
      });
      continue;
    }
    out.push(parsed.data);
  }
  return out;
}

function flattenBlocks(input: {
  blocks: readonly DocBlock[];
  workspaceId: WorkspaceId;
  pageId: PageId;
  parentBlockId: string | null;
  seenIds: Set<string>;
}): BlockRow[] {
  const rows: BlockRow[] = [];
  let ord = 0;
  for (const block of input.blocks) {
    if (input.seenIds.has(block.id)) continue;
    input.seenIds.add(block.id);
    const props = "props" in block && block.props !== undefined ? block.props : {};
    const content = "content" in block && block.content !== undefined ? block.content : [];
    rows.push({
      workspaceId: input.workspaceId,
      pageId: input.pageId,
      id: block.id,
      parentBlockId: input.parentBlockId,
      type: block.type,
      props,
      content,
      ord,
    });
    ord += 1;
    if (block.children.length > 0) {
      rows.push(
        ...flattenBlocks({
          blocks: block.children,
          workspaceId: input.workspaceId,
          pageId: input.pageId,
          parentBlockId: block.id,
          seenIds: input.seenIds,
        }),
      );
    }
  }
  return rows;
}

function extractBodyText(docBlocks: readonly DocBlock[], mention: MentionName): string {
  const lines: string[] = [];
  const stack: DocBlock[] = [...docBlocks].reverse();
  let totalLen = 0;

  while (stack.length > 0 && totalLen < BODY_TEXT_MAX_CHARS) {
    const block = stack.pop();
    if (block === undefined) break;
    const text = blockText(block, mention).trim();
    if (text.length > 0) {
      lines.push(text);
      totalLen += text.length + 1;
    }
    for (let i = block.children.length - 1; i >= 0; i -= 1) {
      const child = block.children[i];
      if (child !== undefined) stack.push(child);
    }
  }
  return lines.join("\n").slice(0, BODY_TEXT_MAX_CHARS);
}

/** Names the mentioned workspace members; anyone else reads "@someone", never an id. */
async function mentionNamesOf(tx: WriteTx, workspaceId: WorkspaceId, docBlocks: readonly DocBlock[]): Promise<MentionName> {
  const mentioned = new Set<UserId>();
  extractBodyText(docBlocks, (id) => {
    mentioned.add(id);
    return "someone";
  });
  if (mentioned.size === 0) return () => "someone";
  const users = await getUsersByIds(tx, await filterMemberIds(tx, workspaceId, [...mentioned]));
  const names = new Map(users.map((u) => [u.id, u.name]));
  return (id) => names.get(id) || "someone";
}

const urlOf = (props: unknown): string | undefined =>
  typeof props === "object" && props !== null && "url" in props && typeof props.url === "string" ? props.url : undefined;

const FILE_BLOCKS: ReadonlySet<string> = new Set(["image", "file", "video", "audio"]);

type FileHolder = { type: string; props?: unknown; children: readonly FileHolder[] };

export function extractFileIds(docBlocks: readonly FileHolder[]): FileId[] {
  const ids = new Set<FileId>();
  const stack: FileHolder[] = [...docBlocks];
  while (stack.length > 0) {
    const block = stack.pop();
    if (block === undefined) break;
    if (FILE_BLOCKS.has(block.type)) {
      const id = fileIdFromUrl(urlOf(block.props) ?? "");
      if (id !== null) ids.add(id);
    }
    for (const child of block.children) stack.push(child);
  }
  return [...ids];
}

async function replaceBlocks(tx: WriteTx, input: { workspaceId: WorkspaceId; pageId: PageId; rows: BlockRow[] }): Promise<void> {
  await tx.orm
    .delete(blocksTable)
    .where(and(eq(blocksTable.workspaceId, input.workspaceId), eq(blocksTable.pageId, input.pageId)));
  for (let i = 0; i < input.rows.length; i += BLOCK_INSERT_CHUNK) {
    await tx.orm.insert(blocksTable).values(input.rows.slice(i, i + BLOCK_INSERT_CHUNK));
  }
}

/** The files a database row's (or row template's) properties name; null for any other page. */
export async function rowPropertyFiles(tx: WriteTx, workspaceId: WorkspaceId, pageId: PageId): Promise<FileId[] | null> {
  const [page] = await tx.orm
    .select({ collectionId: pages.collectionId, properties: pages.properties })
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), eq(pages.id, pageId)));
  return page === undefined || page.collectionId === null ? null : propertyFileIds(page.properties);
}

/** `ids` plus the page cover's file, which counts as a page reference too, or file GC would delete it. */
export async function refIds(tx: WriteTx, { workspaceId, pageId }: Pick<DeriveBlocksPayload, "workspaceId" | "pageId">, ids: readonly FileId[]): Promise<FileId[]> {
  const cover = await readPageCover(scopedRead(tx.orm, workspaceId), pageId);
  return [...new Set([...ids, ...(cover?.kind === "file" ? [cover.fileId] : [])])];
}

/** The notice for a page that is a database row; null for any other page. */
async function rowNotice(tx: WriteTx, workspaceId: WorkspaceId, pageId: PageId): Promise<RowDerivedBusMessage | null> {
  const [page] = await tx.orm
    .select({ teamId: pages.teamId, parentType: pages.parentType, collectionId: pages.collectionId })
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), eq(pages.id, pageId)));
  if (page?.parentType !== "collection" || page.collectionId === null) return null;
  return { kind: "notice", notice: "row.derived", workspaceId, teamId: TeamId.parse(page.teamId), collectionId: CollectionId.parse(page.collectionId), rowId: pageId };
}

/**
 * Rebuilds derived `blocks`, `page_docs.body_text`/`preview`, and file references from `page_docs.ydoc` in one transaction.
 * Docs exceeding `DOC_LIMITS` are skipped and logged; invalid blocks are dropped and logged.
 */
export function createDeriveBlocksHandler(deps: DeriveBlocksDeps): DeriveBlocksHandler {
  const log = deps.log ?? defaultLog;

  return async function deriveBlocks(payload: DeriveBlocksPayload): Promise<void> {
    const { workspaceId, pageId } = payload;
    const notice = await runInTx(deps.db.pool, async (tx) => {
      // One derive per page at a time, so a slower run cannot overwrite the result of a newer one.
      await tx.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`derive-blocks:${pageId}`]);
      const row = await readDoc(scopedRead(tx.orm, workspaceId), pageId);
      const propertyFiles = await rowPropertyFiles(tx, workspaceId, pageId);
      if (row === null) {
        // A database row without a saved body still holds files in its properties.
        // So does the cover of a locked page
        await deps.files.setPageRefs(tx, { workspaceId, pageId, fileIds: await refIds(tx, payload, propertyFiles ?? []) });
        return null;
      }

      const doc = new Y.Doc();
      Y.applyUpdate(doc, row.ydoc);
      const rawBlocks = yDocToBlocks(doc);

      const limitStatus = checkDocLimits(rawBlocks);
      if (limitStatus !== "ok") {
        log("derive-blocks: skipped document exceeding limits", { workspaceId, pageId, reason: limitStatus });
        return null;
      }

      const validBlocks = validateBlockList(rawBlocks, { workspaceId, pageId, log });
      const rows = flattenBlocks({
        blocks: validBlocks,
        workspaceId,
        pageId,
        parentBlockId: null,
        seenIds: new Set(),
      });
      const previous = deps.hooks === undefined ? null : await loadBlockSignatures(tx, { workspaceId, pageId });
      await replaceBlocks(tx, { workspaceId, pageId, rows });

      const mention = await mentionNamesOf(tx, workspaceId, validBlocks);
      const bodyText = extractBodyText(validBlocks, mention);
      const thisDoc = and(eq(pageDocs.workspaceId, workspaceId), eq(pageDocs.pageId, pageId));
      const [stored] = await tx.orm.select({ preview: pageDocs.preview }).from(pageDocs).where(thisDoc);
      const preview = buildRowPreview(validBlocks, mention);
      await tx.orm.update(pageDocs).set({ bodyText, preview }).where(thisDoc);

      // The cover's file counts as a page reference too, or file GC would delete it; so does one in a dropped block.
      const fileIds = await refIds(tx, payload, [...extractFileIds(rawBlocks), ...(propertyFiles ?? [])]);
      await deps.files.setPageRefs(tx, { workspaceId, pageId, fileIds });
      await deps.hooks?.emitBodyDerived(tx, {
        workspaceId,
        pageId,
        blocks: validBlocks,
        ...(previous === null ? {} : { changedBlockIds: changedBlockIds(previous, rows) }),
      });
      // A card shows only the preview: a save that leaves it alone is not worth a re-read by every viewer.
      return isDeepStrictEqual(stored?.preview, preview) ? null : rowNotice(tx, workspaceId, pageId);
    });
    if (notice !== null) deps.bus?.publish(notice);
  };
}
