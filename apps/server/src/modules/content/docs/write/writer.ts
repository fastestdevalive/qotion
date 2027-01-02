import type { Hocuspocus } from "@hocuspocus/server";
import { DOC_FRAGMENT, type DocBlock, type PageId } from "@tn/core/contracts";
import { can } from "@tn/core/domain";
import * as Y from "yjs";
import { subjectOf, type ServiceCtx } from "../../../../db/ctx.ts";
import { withNestedSlot } from "../../../../db/nested-slot.ts";
import { withWrite, type WriteDeps } from "../../../../db/withWrite.ts";
import { AppError } from "../../../../errors.ts";
import { op, type Op, type WorkspaceAccess } from "../../../workspaces/index.ts";
import { pageAccessFacts, pageLocked, type PageFacts, type PagesPort } from "../../pages/access.ts";
import { holdUnlocked } from "../../pages/repo.ts";
import { blocksToYDoc } from "../blocks/convert.ts";
import type { CollabContext } from "../collab/types.ts";
import { isBlankGroup } from "./blank-group.ts";
import { hasDatabaseBlock, insertDatabaseBlock, type DatabaseBlockAt } from "./database-block.ts";
import { markdownToBlocks } from "../markdown/convert.ts";
import { sanitizeBlocks } from "../markdown/sanitize.ts";
import { toServerBlock } from "./server-block.ts";

export type DocWriterDeps = {
  write: WriteDeps;
  hocuspocus: Hocuspocus<CollabContext>;
  access: WorkspaceAccess;
  pagesPort: PagesPort;
  now: () => Date;
};

export type ApplyMarkdownInput = {
  pageId: PageId;
  markdown: string;
  mode: "replace" | "append";
};

export type CreateFromBlocksInput = {
  pageId: PageId;
  blocks: readonly unknown[];
  /**
   * Write only into a page nobody has written on; otherwise the body stays and `written` is false.
   * `after` leaves the page's empty paragraph in place, so that keystrokes on their way into it are not lost.
   */
  onlyIfBlank?: "after" | "replace";
};

export type PlaceDatabaseBlockInput = DatabaseBlockAt & { pageId: PageId };

export type DocWriter = {
  /** Puts a database's block in the body: where it was when known, else at the end; nothing when the body already has one. */
  placeDatabaseBlock: Op<PlaceDatabaseBlockInput, void>;
  applyMarkdown: Op<ApplyMarkdownInput, void>;
  createFromBlocks: Op<CreateFromBlocksInput, { written: boolean }>;
};

export function cloneXmlNodes(
  items: readonly (Y.XmlElement | Y.XmlText | Y.XmlHook)[],
): (Y.XmlElement | Y.XmlText)[] {
  const out: (Y.XmlElement | Y.XmlText)[] = [];
  for (const item of items) {
    const cloned = item.clone();
    if (cloned instanceof Y.XmlElement || cloned instanceof Y.XmlText) {
      out.push(cloned);
    }
  }
  return out;
}

type WriteMode = "replace" | "append" | "after_blank";

function applyBlocksToDoc(doc: Y.Doc, blocks: readonly DocBlock[], mode: WriteMode): void {
  const fragment = doc.getXmlFragment(DOC_FRAGMENT);
  if (mode === "replace") {
    fragment.delete(0, fragment.length);
  }
  if (blocks.length === 0) return;

  const source = blocksToYDoc(blocks.map(toServerBlock));
  const sourceFragment = source.getXmlFragment(DOC_FRAGMENT);

  if (fragment.length === 0) {
    fragment.insert(0, cloneXmlNodes(sourceFragment.toArray()));
    return;
  }

  const targetGroup = fragment.get(0);
  const sourceGroup = sourceFragment.get(0);
  if (targetGroup instanceof Y.XmlElement && sourceGroup instanceof Y.XmlElement) {
    if (mode !== "after_blank" && isBlankGroup(targetGroup)) targetGroup.delete(0, 1);
    targetGroup.insert(targetGroup.length, cloneXmlNodes(sourceGroup.toArray()));
    return;
  }
  fragment.insert(fragment.length, cloneXmlNodes(sourceFragment.toArray()));
}

const blocksWrite = (pageId: PageId, blocks: readonly DocBlock[], mode: WriteMode) => ({
  pageId,
  apply: (doc: Y.Doc) => applyBlocksToDoc(doc, blocks, mode),
});

function newBody({ pageId, blocks, onlyIfBlank }: CreateFromBlocksInput): BodyWrite {
  const { apply } = blocksWrite(pageId, sanitizeBlocks(blocks), onlyIfBlank === "after" ? "after_blank" : "replace");
  return { pageId, apply: (doc) => (onlyIfBlank !== undefined && !isBlankDoc(doc) ? false : apply(doc)) };
}

type PageWriteFacts = Parameters<typeof op<PlaceDatabaseBlockInput, void>>[1];
/** `apply` returns false when it left the body as it was: no `page.body_written` row then. */
type BodyWrite = { pageId: PageId; apply: (doc: Y.Doc) => boolean | void };
/** False when `apply` left the body as it was. */
type WriteBody = (ctx: ServiceCtx, input: BodyWrite) => Promise<boolean>;

/** Thrown inside the write transaction to roll back a write that changed nothing. */
class UnchangedBody extends Error {}

function unchanged(err: unknown): false {
  if (!(err instanceof UnchangedBody)) throw err;
  return false;
}

function isBlankDoc(doc: Y.Doc): boolean {
  const [group, ...others] = doc.getXmlFragment(DOC_FRAGMENT).toArray();
  return group === undefined || (others.length === 0 && group instanceof Y.XmlElement && isBlankGroup(group));
}

async function bodyHasDatabase(deps: DocWriterDeps, input: PlaceDatabaseBlockInput): Promise<boolean> {
  if ((await deps.pagesPort.getFacts(input.pageId))?.locked === true) throw pageLocked();
  const conn = await deps.hocuspocus.openDirectConnection(input.pageId, { kind: "server-writer" });
  try {
    return conn.document !== null && hasDatabaseBlock(conn.document, input.databaseId);
  } finally {
    await conn.disconnect();
  }
}

async function writablePage(deps: DocWriterDeps, ctx: ServiceCtx, pageId: PageId): Promise<PageFacts> {
  const page = await deps.pagesPort.getFacts(pageId);
  if (page === null || page.workspaceId !== ctx.workspaceId) throw new AppError("NOT_FOUND");
  if (page.trashedAt !== null) throw new AppError("PAGE_TRASHED");
  if (page.locked) throw pageLocked();
  return page;
}

/** The check first spares a transaction; `insertDatabaseBlock` checks again, for a racing restore. */
function placeDatabaseBlockOp(deps: DocWriterDeps, pageFacts: PageWriteFacts, writeBody: WriteBody) {
  return op<PlaceDatabaseBlockInput, void>("page.update", pageFacts, async (ctx, input) => {
    if (ctx.actor.kind === "system") throw new AppError("FORBIDDEN");
    if (await withNestedSlot(deps.write.pool, () => bodyHasDatabase(deps, input))) return;
    await writeBody(ctx, { pageId: input.pageId, apply: (doc) => insertDatabaseBlock(doc, input, deps.write.newId) });
  });
}

/**
 * Server-side document writer for Markdown and structured blocks (used by MCP and the importer).
 * Enforces `page.update`, sanitizes and checks limits before opening a direct Hocuspocus connection,
 * and records a `page.body_written` activity row (only once the body was written) without emitting a `/ws` event.
 */
export function createDocWriter(deps: DocWriterDeps): DocWriter {
  const pageFacts = async (ctx: ServiceCtx, input: { pageId: PageId }) => {
    if (ctx.actor.kind === "system") throw new Error("pageFacts: system actor");
    const subject = subjectOf(ctx);
    const page = await deps.pagesPort.getFacts(input.pageId);
    if (page === null || page.workspaceId !== ctx.workspaceId) throw new AppError("NOT_FOUND");
    const facts = await deps.access.accessFacts(subject, page.teamId);
    if (facts.membership !== null && !can(ctx.actor, "page.read", facts)) throw new AppError("NOT_FOUND");
    return facts.team === undefined ? facts : pageAccessFacts(page, facts.membership, facts.team);
  };

  const writeBody: WriteBody = async (ctx, input) => {
    const facts = () => writablePage(deps, ctx, input.pageId);
    await facts();

    // The body is written inside the activity transaction, before its row exists: a failed write rolls the
    // row back, so a retry with the same clientMutationId runs the write again instead of replaying a success.
    // The document is loaded and saved on a second connection while this transaction holds one.
    const write = () => withWrite(deps.write, ctx, {
      intent: { verb: "page.body_written", targetType: "page", targetId: input.pageId },
      run: async (_tx, s) => {
        await holdUnlocked(s, [input.pageId]);
        // Re-read right before writing: the page may have been trashed or deleted since the first check.
        const page = await facts();
        const conn = await deps.hocuspocus.openDirectConnection(input.pageId, { kind: "server-writer" });
        let changed = true;
        try {
          await conn.transact((doc) => {
            changed = input.apply(doc) !== false;
          });
        } finally {
          await conn.disconnect();
        }
        if (!changed) throw new UnchangedBody();
        return {
          result: undefined,
          activity: {
            verb: "page.body_written",
            targetType: "page",
            targetId: input.pageId,
            teamId: page.teamId,
          },
        };
      },
      replay: async () => undefined,
    });
    return withNestedSlot(deps.write.pool, write).then(() => true, unchanged);
  };

  return {
    placeDatabaseBlock: placeDatabaseBlockOp(deps, pageFacts, writeBody),
    applyMarkdown: op<ApplyMarkdownInput, void>("page.update", pageFacts, async (ctx, input) => {
      if (ctx.actor.kind === "system") throw new AppError("FORBIDDEN");
      const blocks = await markdownToBlocks(input.markdown);
      await writeBody(ctx, blocksWrite(input.pageId, blocks, input.mode));
    }),
    createFromBlocks: op<CreateFromBlocksInput, { written: boolean }>("page.update", pageFacts, async (ctx, input) => {
      if (ctx.actor.kind === "system") throw new AppError("FORBIDDEN");
      return { written: await writeBody(ctx, newBody(input)) };
    }),
  };
}
