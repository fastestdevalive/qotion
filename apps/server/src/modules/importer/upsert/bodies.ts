import { PageId } from "@tn/core/contracts";
import type { DocBlock, ImportBlock, ImportInline, InlineContent, NotionExport } from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import { isExternalHttpsImage, isNotionHostedImage, resolveImageBlock } from "../images.ts";
import { createMutationId, metaFor, putRef, sourceBlockId, updateMutationId, withMutationId } from "./refs.ts";
import type { BodyPlan, ImportServiceDeps, RowOutcome, UnsupportedItem } from "./types.ts";

type InlineTextInput = Extract<ImportInline, { type: "text" }>;

const stylesOf = (text: InlineTextInput): Record<string, boolean> => ({
  ...(text.bold === true ? { bold: true } : {}),
  ...(text.italic === true ? { italic: true } : {}),
  ...(text.code === true ? { code: true } : {}),
  ...(text.strike === true ? { strike: true } : {}),
});

function toInline(items: readonly ImportInline[] | undefined): InlineContent {
  const out: InlineContent = [];
  for (const item of items ?? []) {
    if (item.type === "text") out.push({ type: "text", text: item.text, styles: stylesOf(item) });
    else out.push({ type: "link", href: item.href, content: item.content.map((t) => ({ type: "text", text: t.text, styles: stylesOf(t) })) });
  }
  return out;
}

type ConvertCtx = {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  rowPageId: PageId;
  /** Source-derived ids already used, so a repeated source id never repeats a block id. */
  usedIds: Set<string>;
  unsupported: UnsupportedItem[];
  warnings: string[];
  files: { downloaded: number; linked: number; failed: number };
};

async function convertImageBlock(o: { block: ImportBlock; c: ConvertCtx; id: string; children: DocBlock[] }): Promise<DocBlock> {
  const resolved = await resolveImageBlock({
    deps: o.c.deps,
    ctx: o.c.ctx,
    rowPageId: o.c.rowPageId,
    block: o.block,
    externalId: o.block.image?.notionBlockId ?? o.id,
  });
  if (resolved.outcome === "downloaded") o.c.files.downloaded += 1;
  else if (resolved.outcome === "linked") o.c.files.linked += 1;
  else o.c.files.failed += 1;
  if (resolved.warning !== undefined) o.c.warnings.push(resolved.warning);
  return { ...resolved.block, children: o.children };
}

function convertUnsupportedBlock(o: { block: ImportBlock; c: ConvertCtx; id: string; children: DocBlock[] }): DocBlock {
  const notionType = o.block.notionType ?? "unsupported";
  o.c.unsupported.push({ kind: "block", name: notionType, notionType, detail: "Notion block type is not imported" });
  return { id: o.id, type: "paragraph", content: toInline(o.block.content), children: o.children };
}

function convertCalloutBlock({ block, id, children }: { block: ImportBlock; id: string; children: DocBlock[] }): DocBlock {
  const { icon, textColor, backgroundColor } = block;
  const props = Object.fromEntries(Object.entries({ icon, textColor, backgroundColor }).filter(([, value]) => value !== undefined));
  return { id, type: "callout", props, content: toInline(block.content), children };
}

function convertPropBlock({ block, id, children }: { block: ImportBlock; id: string; children: DocBlock[] }): DocBlock {
  const content = toInline(block.content);
  if (block.type === "heading") return { id, type: "heading", props: { level: block.level ?? 1 }, content, children };
  return { id, type: "checkListItem", props: { checked: block.checked ?? false }, content, children };
}

async function convertBlock(block: ImportBlock, c: ConvertCtx): Promise<DocBlock> {
  const derived = block.notionBlockId === undefined ? null : sourceBlockId(block.notionBlockId);
  const id = derived === null || c.usedIds.has(derived) ? c.deps.newId() : derived;
  c.usedIds.add(id);
  const children = await convertBlocks(block.children ?? [], c);
  switch (block.type) {
    case "divider":
      return { id, type: "divider", children };
    case "image":
      return convertImageBlock({ block, c, id, children });
    case "unsupported":
      return convertUnsupportedBlock({ block, c, id, children });
    case "callout":
      return convertCalloutBlock({ block, id, children });
    case "heading":
    case "checkListItem":
      return convertPropBlock({ block, id, children });
    default:
      return { id, type: block.type, content: toInline(block.content), children };
  }
}

async function convertBlocks(blocks: readonly ImportBlock[], c: ConvertCtx): Promise<DocBlock[]> {
  const out: DocBlock[] = [];
  for (const block of blocks) out.push(await convertBlock(block, c));
  return out;
}

function predictedImages(blocks: readonly ImportBlock[], files: BodyPlan["files"]): void {
  for (const block of blocks) {
    if (block.type === "image") {
      const image = block.image;
      if (image?.kind === "external" && isExternalHttpsImage(image.url)) files.linked += 1;
      else if (image?.kind === "notion-hosted" && isNotionHostedImage(image.url)) files.downloaded += 1;
      else files.failed += 1;
    }
    predictedImages(block.children ?? [], files);
  }
}

function predictedUnsupported(blocks: readonly ImportBlock[], out: UnsupportedItem[]): void {
  for (const block of blocks) {
    if (block.type === "unsupported") {
      const notionType = block.notionType ?? "unsupported";
      out.push({ kind: "block", name: notionType, notionType, detail: "Notion block type is not imported" });
    }
    predictedUnsupported(block.children ?? [], out);
  }
}

function shouldWrite(outcome: RowOutcome, refreshBodies: boolean): boolean {
  return outcome.state !== "trashed" && (refreshBodies || (outcome.created && !outcome.bodyWritten));
}

/** The fixture holds one body file per row; a gap there means content silently missing from the import. */
export function missingBodyWarnings(source: NotionExport): string[] {
  if (source.source !== "fixture") return [];
  return source.rows
    .filter((row) => source.bodies[row.id] === undefined)
    .map((row) => `row ${row.id} has no body file in the fixture (bodies/${row.id}.md)`);
}

/** A page of an earlier run may be open by now, so its empty paragraph stays; a new one starts with its own text. */
function blankRule(outcome: RowOutcome, refreshBodies: boolean): "after" | "replace" | undefined {
  if (refreshBodies) return undefined;
  return outcome.resumed ? "after" : "replace";
}

/** Predicts body and file counts from the export without writing (dry runs stop here). */
export function planBodies(o: {
  export: NotionExport;
  outcomes: readonly RowOutcome[];
  refreshBodies: boolean;
}): BodyPlan {
  const files = { downloaded: 0, linked: 0, failed: 0 };
  const unsupported: UnsupportedItem[] = [];
  const warnings = missingBodyWarnings(o.export);
  let written = 0;
  let skipped = 0;
  for (const outcome of o.outcomes) {
    const blocks = o.export.bodies[outcome.notionRowId];
    if (blocks === undefined) continue;
    if (!shouldWrite(outcome, o.refreshBodies)) {
      skipped += 1;
      continue;
    }
    written += 1;
    predictedUnsupported(blocks, unsupported);
    predictedImages(blocks, files);
  }
  return { written, skipped, files, unsupported, warnings };
}

/**
 * Writes bodies for new rows and, when asked, replaces those of live rows; downloads images on the way.
 * A first body goes only into a page that is still blank.
 */
export async function applyBodies(o: {
  deps: ImportServiceDeps;
  ctx: ServiceCtx;
  export: NotionExport;
  outcomes: readonly RowOutcome[];
  refreshBodies: boolean;
  runId: string;
  nextOrdinal: () => number;
}): Promise<BodyPlan> {
  const files = { downloaded: 0, linked: 0, failed: 0 };
  const unsupported: UnsupportedItem[] = [];
  const warnings: string[] = [];
  let written = 0;
  let skipped = 0;
  for (const outcome of o.outcomes) {
    const blocks = o.export.bodies[outcome.notionRowId];
    if (blocks === undefined) continue;
    if (!shouldWrite(outcome, o.refreshBodies)) {
      skipped += 1;
      continue;
    }
    if (outcome.rowId === null) continue;
    const rowPageId = PageId.parse(outcome.rowId);
    const convert: ConvertCtx = { deps: o.deps, ctx: o.ctx, rowPageId, usedIds: new Set(), unsupported, warnings, files };
    const docBlocks = await convertBlocks(blocks, convert);
    const cmid = outcome.created && !o.refreshBodies
      ? createMutationId("body", outcome.externalId, outcome.generation)
      : updateMutationId(o.runId, o.nextOrdinal());
    const onlyIfBlank = blankRule(outcome, o.refreshBodies);
    const write = await o.deps.content.docs.createFromBlocks(withMutationId(o.ctx, cmid), {
      pageId: rowPageId,
      blocks: docBlocks,
      ...(onlyIfBlank === undefined ? {} : { onlyIfBlank }),
    });
    if (write.written) {
      written += 1;
      await putRef(o.deps.externalRefs, o.ctx, {
        targetType: "row",
        externalId: outcome.externalId,
        targetId: outcome.rowId,
        meta: metaFor({ generation: outcome.generation, bodyWritten: true, ...(outcome.created ? { unfinished: true } : {}) }),
      });
    } else {
      skipped += 1;
      warnings.push(`row ${outcome.externalId} already has text in Qotion; its Notion text was left out (--refresh-bodies replaces it)`);
    }
  }
  return { written, skipped, files, unsupported, warnings };
}
