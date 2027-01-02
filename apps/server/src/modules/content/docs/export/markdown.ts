import type { PageId } from "@tn/core/contracts";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as Y from "yjs";
import type { ServiceCtx } from "../../../../db/ctx.ts";
import { scopedRead } from "../../../../db/scoped.ts";
import { pageLocked } from "../../pages/access.ts";
import type { PageService } from "../../pages/service.ts";
import { yDocToBlocks, type ServerPartialBlock } from "../blocks/convert.ts";
import { blocksToMarkdown } from "../markdown/convert.ts";
import { encodeAttr } from "../markdown/media-attr.ts";
import { readDoc } from "../store/repo.ts";
import { toPortableBlocks, type PortableLinks } from "./portable.ts";

export type PageMarkdownDeps = {
  db: { orm: NodePgDatabase };
  /** The page service `get` op: its `can(page.read)` and membership checks run before any body read. */
  pages: Pick<PageService, "get">;
};

// BlockNote's Markdown exporter has no file block and drops a video's name: these blocks become a plain placeholder
// paragraph, swapped for Notion's `<file source="…">name</file>` tag (`<video>`, `<audio>`) once the Markdown is
// built, so the tag is never escaped. The MCP path reads it back as the same block (ADR 0014). The placeholder's stem is chosen so
// it occurs nowhere in the page's own text, so body text that looks like a placeholder is never replaced.

function placeholderStem(blocks: readonly ServerPartialBlock[]): string {
  const text = JSON.stringify(blocks);
  let n = 0;
  while (text.includes(`tnfile${n}x`)) n += 1;
  return `tnfile${n}x`;
}

/** Quotes, angle brackets and whitespace would end the attribute or the tag: they are percent-encoded. */
const attrUrl = (url: string): string => url.replace(/["<>\s]/g, encodeURIComponent);

type FileTag = "file" | "video" | "audio";
const isFileTag = (type: string | undefined): type is FileTag => type === "file" || type === "video" || type === "audio";

function fileTagFor(tag: FileTag, block: ServerPartialBlock): string {
  const props: Record<string, unknown> = block.props ?? {};
  const url = typeof props["url"] === "string" ? props["url"] : "";
  const name = typeof props["name"] === "string" ? props["name"] : "";
  const caption = tag !== "file" && typeof props["caption"] === "string" ? props["caption"] : "";
  const captionAttr = caption === "" ? "" : ` caption="${encodeAttr(caption)}"`;
  return `<${tag} source="${attrUrl(url)}"${captionAttr}>${name.replace(/[<>]/g, "_")}</${tag}>`;
}

type FileTags = { stem: string; tags: string[] };

function replaceFileBlocks(blocks: readonly ServerPartialBlock[], out: FileTags): ServerPartialBlock[] {
  return blocks.map((block) => {
    if (isFileTag(block.type)) {
      const index = out.tags.push(fileTagFor(block.type, block)) - 1;
      return {
        id: block.id,
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: `${out.stem}${index}tn`, styles: {} }],
        children: block.children ?? [],
      };
    }
    if (block.children === undefined || block.children.length === 0) return block;
    return { ...block, children: replaceFileBlocks(block.children, out) };
  });
}

function restoreFileTags(markdown: string, out: FileTags): string {
  if (out.tags.length === 0) return markdown;
  const placeholder = new RegExp(`${out.stem}(\\d+)tn`, "g");
  return markdown.replace(placeholder, (whole: string, index: string) => out.tags[Number(index)] ?? whole);
}

/**
 * Markdown of a page body: stored Y.Doc state → blocks → Markdown. File, video and audio blocks are written as
 * tags with their stored `/api/v1/files/<id>` links; the export never mints a signed blob URL. A page with no
 * `page_docs` row exports as the empty string. With `links` the Markdown stands on its own outside Qotion.
 */
export function createPageMarkdown(deps: PageMarkdownDeps) {
  return async function pageMarkdown(ctx: ServiceCtx, pageId: PageId, links?: PortableLinks): Promise<string> {
    const { page } = await deps.pages.get(ctx, { pageId });
    if (page.locked === true) throw pageLocked();
    const row = await readDoc(scopedRead(deps.db.orm, ctx.workspaceId), pageId);
    if (row === null) return "";
    const doc = new Y.Doc();
    Y.applyUpdate(doc, row.ydoc);
    const stored = yDocToBlocks(doc);
    if (links !== undefined) return blocksToMarkdown(await toPortableBlocks(stored, links));
    const out: FileTags = { stem: placeholderStem(stored), tags: [] };
    const blocks = replaceFileBlocks(stored, out);
    return restoreFileTags(await blocksToMarkdown(blocks), out);
  };
}
