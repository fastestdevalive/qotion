import { FileId, type CreateFileInput, type CreateFileResponse, type UploadInstruction } from "@tn/core/contracts";
import { actorId } from "../../db/ctx.ts";
import { runInTx } from "../../db/tx.ts";
import { AppError } from "../../errors.ts";
import type { Op } from "../workspaces/index.ts";
import { OCTET_STREAM, type FilesServiceDeps } from "./deps.ts";
import type { FileFacts } from "./facts.ts";
import { uploadKeyFor } from "./keys.ts";
import { toMeta } from "./meta.ts";
import { insertFile, type FileRow } from "./repo.ts";
import { UPLOAD_TOKEN_TTL_MS, signUploadToken } from "./signing.ts";
import { userOp } from "./user-op.ts";

const PRESIGN_SECONDS = UPLOAD_TOKEN_TTL_MS / 1000;

/** Where the client PUTs: the store's presigned URL (s3), else our own signed `/content` route (local disk). */
async function uploadInstruction(deps: FilesServiceDeps, row: FileRow): Promise<UploadInstruction> {
  const headers = { "Content-Type": OCTET_STREAM, "Content-Length": String(row.size) };
  const presigned = await deps.blob.signedPutUrl(row.uploadKey, {
    expiresIn: PRESIGN_SECONDS,
    contentType: OCTET_STREAM,
    contentLength: row.size,
  });
  if (presigned !== null) {
    const expiresAt = new Date(deps.now().getTime() + UPLOAD_TOKEN_TTL_MS);
    return { method: "PUT", url: presigned, headers, expiresAt: expiresAt.toISOString() };
  }
  const { token, expiresAt } = signUploadToken(deps.env.betterAuthSecret, {
    fileId: FileId.parse(row.id),
    size: row.size,
    now: deps.now(),
  });
  return { method: "PUT", url: `/api/v1/files/${row.id}/content?token=${token}`, headers, expiresAt: expiresAt.toISOString() };
}

/** Declares a file on a page: checks size and page state, stores a `pending` row and tells the client where to PUT. */
export function createFileOp(deps: FilesServiceDeps, facts: FileFacts): Op<CreateFileInput, CreateFileResponse> {
  return userOp(
    "page.update",
    (ctx, input) => facts.ofPage(ctx, input.pageId),
    async (ctx, input) => {
      const page = await deps.pages.getFacts(input.pageId);
      if (page === null || page.workspaceId !== ctx.workspaceId) throw new AppError("NOT_FOUND");
      if (page.trashedAt !== null) throw new AppError("PAGE_TRASHED");
      if (input.size > deps.env.filesMaxBytes) throw new AppError("FILE_TOO_LARGE", undefined, { maxBytes: deps.env.filesMaxBytes });
      const id = FileId.parse(deps.newId());
      const row = await runInTx(deps.db.pool, async (tx) => {
        if (input.cover !== true) await deps.pages.holdUnlocked(tx, { workspaceId: ctx.workspaceId, pageId: input.pageId });
        return insertFile(tx.orm, {
          id,
          workspaceId: ctx.workspaceId,
          pageId: input.pageId,
          name: input.name,
          mime: input.mime,
          size: input.size,
          uploadKey: uploadKeyFor(ctx.workspaceId, id),
          status: "pending",
          uploadedBy: actorId(ctx.actor),
          createdAt: deps.now(),
        });
      });
      return { file: toMeta(row), upload: await uploadInstruction(deps, row) };
    },
  );
}
