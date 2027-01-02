import type { PageCover, PageId } from "@tn/core/contracts";
import type { ServiceCtx } from "../db/ctx.ts";
import { AppError } from "../errors.ts";
import { shownUrl } from "./agent-images.ts";
import type { PageLook } from "./ports.ts";
import type { McpServiceDeps } from "./service-deps.ts";

type CoverChoice = { cover: PageCover | null | undefined; warnings: string[] };

/**
 * A link cover is downloaded into the page's files and set as a `file` cover, as the app stores an uploaded one:
 * signed links (Notion's last about an hour) would otherwise break. A failed download leaves the cover unchanged and
 * becomes a warning; no access, or a server fault, fails the write. Without a downloader the link is kept.
 */
async function storedCover(deps: McpServiceDeps, ctx: ServiceCtx, input: { pageId: PageId; cover: PageCover | null | undefined }): Promise<CoverChoice> {
  const { cover } = input;
  if (cover?.kind !== "link" || deps.remoteImages === undefined) return { cover, warnings: [] };
  try {
    const { fileId } = await deps.remoteImages.store({ ...ctx, clientMutationId: deps.newId() }, { originPageId: input.pageId, url: cover.url, cover: true });
    return { cover: { v: 1, kind: "file", fileId, ...(cover.positionY === undefined ? {} : { positionY: cover.positionY }) }, warnings: [] };
  } catch (err) {
    if (!(err instanceof AppError) || err.code === "FORBIDDEN" || err.code === "NOT_FOUND") throw err;
    const reason = err.message !== err.code ? err.message : "the download failed";
    return { cover: undefined, warnings: [`cover ${shownUrl(cover.url)} not set (${reason})`] };
  }
}

/**
 * Icon and cover go through the page patch, as the app sets them (validation included); rows are pages too.
 * Returns what could not be set.
 */
export async function patchPageLook(
  deps: McpServiceDeps,
  ctx: ServiceCtx,
  input: { pageId: PageId; look: PageLook | undefined; mutationId?: string },
): Promise<string[]> {
  const icon = input.look?.icon;
  const { cover, warnings } = await storedCover(deps, ctx, { pageId: input.pageId, cover: input.look?.cover });
  if (icon === undefined && cover === undefined) return warnings;
  await deps.pages.patch({ ...ctx, clientMutationId: input.mutationId ?? deps.newId() }, {
    pageId: input.pageId,
    ...(icon === undefined ? {} : { icon }),
    ...(cover === undefined ? {} : { cover }),
  });
  return warnings;
}
