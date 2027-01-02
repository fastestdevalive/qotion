import type { PageId } from "@tn/core/contracts";
import { AppError } from "../../errors.ts";
import { op, type Op } from "../workspaces/index.ts";
import { createFileIngest, originPageFacts, type IngestFileResult } from "./ingest.ts";
import { createFileStore, type RemoteFileStore } from "./remote-file.ts";
import {
  createSlots,
  fetchGuarded,
  remoteFileName,
  REMOTE_DOWNLOAD_CONCURRENCY,
  REMOTE_IMAGE_TIMEOUT_MS,
  type RemoteDownloadDeps,
  type Slot,
} from "./remote-download.ts";
import { SNIFF_BYTES, sniffMime } from "./sniff.ts";

// An image an agent names by URL, downloaded by the server and stored like an upload (ADR 0011). Image and
// attachment downloads share one server-wide slot limiter and the same guarded `Fetch` (ADR 0014).

export { REMOTE_IMAGE_TIMEOUT_MS };
export const REMOTE_IMAGE_CONCURRENCY = REMOTE_DOWNLOAD_CONCURRENCY;

export type RemoteImageDeps = RemoteDownloadDeps;
export type StoreRemoteImageInput = { originPageId: PageId; url: string; cover?: boolean };

export type RemoteImageStore = {
  /** Throws AppError: NOT_FOUND / FORBIDDEN before any fetch; VALIDATION_FAILED, FILE_TOO_LARGE or FILE_TYPE_MISMATCH after. */
  store: Op<StoreRemoteImageInput, IngestFileResult>;
};

/** Blocked, unresolvable and unreachable hosts read the same, so an agent cannot tell an internal name from a dead one. */
export const NOT_DOWNLOADED = "the image could not be downloaded";

/** What a header may declare: an image (not SVG, which the sniffer cannot confirm), or a generic binary type. */
function isAcceptableDeclared(header: string | undefined): boolean {
  const mime = header?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime === "" || mime === "application/octet-stream" || mime === "binary/octet-stream") return true;
  return mime.startsWith("image/") && mime !== "image/svg+xml";
}

/** The last path segment without control characters, or `image`. */
export function remoteImageName(url: string): string {
  return remoteFileName(url, "image");
}

async function download(deps: RemoteImageDeps, url: string): Promise<{ mime: string; bytes: Uint8Array }> {
  const res = await fetchGuarded(deps, {
    url,
    accept: "image/*",
    timeoutMs: REMOTE_IMAGE_TIMEOUT_MS,
    what: "remote image",
    notDownloaded: NOT_DOWNLOADED,
    tooLarge: "the image is larger than the upload limit",
  });
  if (res.status < 200 || res.status >= 300) throw new AppError("VALIDATION_FAILED", `the host answered ${res.status}`);
  const sniffed = await sniffMime(Buffer.from(res.body.subarray(0, SNIFF_BYTES)));
  if (!isAcceptableDeclared(res.headers["content-type"]) || sniffed === null || !sniffed.startsWith("image/")) {
    throw new AppError("FILE_TYPE_MISMATCH", "the URL is not an image");
  }
  return { mime: sniffed, bytes: res.body };
}

function createImageStore(
  deps: RemoteImageDeps,
  files: ReturnType<typeof createFileIngest>,
  slot: Slot,
): RemoteImageStore {
  return {
    // The slot is held until the bytes are stored, so at most REMOTE_DOWNLOAD_CONCURRENCY downloads sit in memory.
    store: op("page.update", originPageFacts<StoreRemoteImageInput>(deps), (ctx, input) =>
      slot(async () => {
        const image = await download(deps, input.url);
        const { originPageId, url, cover = false } = input;
        return files.ingest(ctx, { originPageId, name: remoteImageName(url), contentType: image.mime, bytes: image.bytes, cover });
      }),
    ),
  };
}

/**
 * Downloads an https image and stores it as a file of `originPageId`, exactly like an editor upload: the page-update
 * permission is checked before anything is fetched, and the files ingest checks size, magic bytes and access again.
 */
export function createRemoteImageStore(deps: RemoteImageDeps): RemoteImageStore {
  return createRemoteStores(deps).image;
}

/** Image and attachment stores over one download limiter: at most `REMOTE_DOWNLOAD_CONCURRENCY` fetches at once. */
export function createRemoteStores(deps: RemoteImageDeps): { image: RemoteImageStore; file: RemoteFileStore } {
  const files = createFileIngest(deps);
  const slot = createSlots(REMOTE_DOWNLOAD_CONCURRENCY);
  return { image: createImageStore(deps, files, slot), file: createFileStore(deps, files, slot) };
}
