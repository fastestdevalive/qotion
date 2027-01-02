import { createHash } from "node:crypto";
import { FileId, type FileThumbnailPayload, type PageId, type TeamId } from "@tn/core/contracts";
import type { AccessFacts } from "@tn/core/domain";
import type { Db } from "../../db/client.ts";
import { actorId, subjectOf, type ServiceCtx } from "../../db/ctx.ts";
import { withWrite, type WriteDeps } from "../../db/withWrite.ts";
import { AppError } from "../../errors.ts";
import type { BlobStore } from "../../infra/blob/port.ts";
import { createWorkspaceAccess, op, type Op, type WorkspaceAccess } from "../workspaces/index.ts";
import { OCTET_STREAM } from "./deps.ts";
import { finalKeyFor, uploadKeyFor } from "./keys.ts";
import { setPageRefs } from "./page-refs.ts";
import type { FilesPagesPort } from "./ports.ts";
import { insertFile, refsOfPage } from "./repo.ts";
import { SNIFF_BYTES, isRaster, isTypeMismatch, sniffMime } from "./sniff.ts";

export type FileIngestDeps = {
  db: Pick<Db, "pool" | "orm">;
  write: WriteDeps;
  blob: BlobStore;
  pages: FilesPagesPort;
  access?: Pick<WorkspaceAccess, "accessFacts">;
  env: { filesMaxBytes: number };
  now: () => Date;
  newId: () => string;
};

export type IngestFileInput = {
  originPageId: PageId;
  name: string;
  contentType: string;
  bytes: Uint8Array;
  /** For the page's cover, which a locked page may have */
  cover?: boolean;
};

export type IngestFileResult = {
  fileId: FileId;
  url: `/api/v1/files/${string}`;
};

export type FileIngest = {
  ingest: Op<IngestFileInput, IngestFileResult>;
};

type ValidatedIngest = {
  teamId: TeamId;
  sniffed: string | null;
  sha256: string;
};

const notAMember = (ctx: ServiceCtx): AccessFacts => ({ workspaceId: ctx.workspaceId, membership: null });

async function validateIngest(deps: FileIngestDeps, ctx: ServiceCtx, input: IngestFileInput): Promise<ValidatedIngest> {
  const page = await deps.pages.getFacts(input.originPageId);
  if (page === null || page.workspaceId !== ctx.workspaceId || page.trashedAt !== null) {
    throw new AppError("NOT_FOUND");
  }
  if (input.name.length < 1 || input.name.length > 255) {
    throw new AppError("VALIDATION_FAILED", "invalid file name");
  }
  if (input.bytes.byteLength > deps.env.filesMaxBytes) {
    throw new AppError("FILE_TOO_LARGE");
  }
  const sniffed = await sniffMime(Buffer.from(input.bytes.subarray(0, SNIFF_BYTES)));
  if (isTypeMismatch(input.contentType, sniffed)) {
    throw new AppError("FILE_TYPE_MISMATCH");
  }
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  return { teamId: page.teamId, sniffed, sha256 };
}

type PersistContext = {
  deps: FileIngestDeps;
  ctx: ServiceCtx;
  input: IngestFileInput;
  validated: ValidatedIngest;
  fileId: FileId;
  storageKey: string;
  now: Date;
};

async function writeFileTx(tx: Parameters<typeof setPageRefs>[0], p: PersistContext): Promise<{
  result: IngestFileResult;
  activity: { verb: string; targetType: string; targetId: string; teamId: TeamId };
}> {
  const { deps, ctx, input, validated, fileId, storageKey, now } = p;
  if (input.cover !== true) await deps.pages.holdUnlocked(tx, { workspaceId: ctx.workspaceId, pageId: input.originPageId });
  await insertFile(tx.orm, {
    id: fileId,
    workspaceId: ctx.workspaceId,
    pageId: input.originPageId,
    name: input.name,
    mime: input.contentType,
    sniffedMime: validated.sniffed,
    size: input.bytes.byteLength,
    sha256: validated.sha256,
    uploadKey: uploadKeyFor(ctx.workspaceId, fileId),
    storageKey,
    status: "ready",
    uploadedBy: actorId(ctx.actor),
    createdAt: now,
    completedAt: now,
    processedAt: now,
  });
  const existingRefs = await refsOfPage(tx.orm, ctx.workspaceId, input.originPageId);
  await setPageRefs(tx, { workspaceId: ctx.workspaceId, pageId: input.originPageId, fileIds: [...existingRefs, fileId] }, now);
  if (isRaster(validated.sniffed)) {
    const payload: FileThumbnailPayload = { v: 1, workspaceId: ctx.workspaceId, fileId };
    await deps.write.jobs.enqueue(tx, "file-thumbnail", payload, { singletonKey: fileId });
  }
  const result: IngestFileResult = { fileId, url: `/api/v1/files/${fileId}` };
  return {
    result,
    activity: { verb: "file.created", targetType: "file", targetId: fileId, teamId: validated.teamId },
  };
}

async function persistIngest(o: {
  deps: FileIngestDeps;
  ctx: ServiceCtx;
  input: IngestFileInput;
  validated: ValidatedIngest;
}): Promise<IngestFileResult> {
  const { deps, ctx, input, validated } = o;
  const fileId = FileId.parse(deps.newId());
  const storageKey = finalKeyFor(ctx.workspaceId, fileId);
  const now = deps.now();

  // A view over the same memory: copying a large download would hold it twice.
  const body = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
  await deps.blob.put(storageKey, body, {
    contentType: validated.sniffed ?? OCTET_STREAM,
    contentLength: input.bytes.byteLength,
  });

  let replayed = false;
  try {
    const result = await withWrite<IngestFileResult>(deps.write, ctx, {
      intent: { verb: "file.created", targetType: "file" },
      run: (tx) => writeFileTx(tx, { deps, ctx, input, validated, fileId, storageKey, now }),
      replay: async (_tx, _s, prior) => {
        replayed = true;
        const priorId = FileId.parse(prior.targetId);
        return { fileId: priorId, url: `/api/v1/files/${priorId}` };
      },
    });
    if (replayed) await deps.blob.delete(storageKey).catch(() => {});
    return result;
  } catch (err) {
    await deps.blob.delete(storageKey).catch(() => {});
    throw err;
  }
}

/** Access facts for a write to the live page `originPageId` of the ctx's workspace (anything else: not a member). */
export function originPageFacts<I extends { originPageId: PageId }>(deps: Pick<FileIngestDeps, "db" | "pages" | "access">): (ctx: ServiceCtx, input: I) => Promise<AccessFacts> {
  const access = deps.access ?? createWorkspaceAccess({ orm: deps.db.orm });
  return async (ctx, input) => {
    const page = await deps.pages.getFacts(input.originPageId);
    if (page === null || page.workspaceId !== ctx.workspaceId || page.trashedAt !== null) {
      return notAMember(ctx);
    }
    return access.accessFacts(subjectOf(ctx), page.teamId);
  };
}

/**
 * Server-side file ingest (used by the Notion importer): validates page ownership and access,
 * checks size and magic bytes, stores the blob at the final key, and records the file row,
 * page ref, and thumbnail job atomically via `withWrite`.
 */
export function createFileIngest(deps: FileIngestDeps): FileIngest {
  return {
    ingest: op(
      "page.update",
      originPageFacts<IngestFileInput>(deps),
      async (ctx, input) => {
        const validated = await validateIngest(deps, ctx, input);
        return persistIngest({ deps, ctx, input, validated });
      },
    ),
  };
}
