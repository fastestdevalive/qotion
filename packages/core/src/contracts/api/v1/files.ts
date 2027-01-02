import { z } from "zod";
import { FileId, PageId } from "../../ids.ts";
import { Instant } from "../../stored/date.ts";

const FILE_ID = "01950000-0000-7000-8000-000000000040";
const FILE_EXAMPLE = {
  id: FILE_ID,
  pageId: "01950000-0000-7000-8000-000000000030",
  name: "diagram.png",
  mime: "image/png",
  size: 10240,
  status: "ready" as const,
  url: `/api/v1/files/${FILE_ID}`,
};

export const FILE_STATUSES = ["pending", "processing", "ready", "failed"] as const;
export const FileStatus = z.enum(FILE_STATUSES).meta({ id: "FileStatus", description: "Upload and processing state of a file", examples: ["ready"] });
export type FileStatus = z.infer<typeof FileStatus>;

/** Client reader for a status a newer server may add; anything unrecognised is "unknown". */
export function parseFileStatus(raw: unknown): FileStatus | "unknown" {
  const parsed = FileStatus.safeParse(raw);
  return parsed.success ? parsed.data : "unknown";
}

export const FileMeta = z
  .object({
    id: FileId,
    pageId: PageId,
    name: z.string().max(255),
    mime: z.string().max(255),
    size: z.number().int().min(0),
    status: FileStatus,
    url: z.string().startsWith("/api/v1/files/"),
  })
  .meta({
    id: "FileMeta",
    description: "A file attached to a page; clients read `status` with parseFileStatus (unknown fallback)",
    examples: [FILE_EXAMPLE],
  });
export type FileMeta = z.infer<typeof FileMeta>;

// The size ceiling is the server's FILES_MAX_BYTES (env); the contract only rejects non-integers and negatives.
export const CreateFileInput = z
  .strictObject({
    pageId: PageId,
    name: z.string().min(1).max(255),
    mime: z.string().min(1).max(255),
    size: z.number().int().min(0),
    cover: z.boolean().optional().meta({ description: "The file is for the page's cover, which stays readable on a locked page" }),
  })
  .meta({
    id: "CreateFileInput",
    description: "Declare a file to upload to a page; the declared mime is advisory and re-sniffed on complete",
    examples: [{ pageId: FILE_EXAMPLE.pageId, name: "diagram.png", mime: "image/png", size: 10240 }],
  });
export type CreateFileInput = z.infer<typeof CreateFileInput>;

const UPLOAD_EXAMPLE = {
  method: "PUT" as const,
  url: `/api/v1/files/${FILE_ID}/content?token=abc`,
  headers: { "Content-Type": "application/octet-stream" },
  expiresAt: "2026-12-09T11:15:00.000Z",
};

export const UploadInstruction = z
  .object({
    method: z.literal("PUT"),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    expiresAt: Instant,
  })
  .meta({
    id: "UploadInstruction",
    description: "Where and how to PUT the bytes; send exactly these headers (Content-Type: application/octet-stream)",
    examples: [UPLOAD_EXAMPLE],
  });
export type UploadInstruction = z.infer<typeof UploadInstruction>;

export const CreateFileResponse = z
  .object({ file: FileMeta, upload: UploadInstruction })
  .meta({
    id: "CreateFileResponse",
    description: "The pending file and its upload instruction",
    examples: [{ file: { ...FILE_EXAMPLE, status: "pending" }, upload: UPLOAD_EXAMPLE }],
  });
export type CreateFileResponse = z.infer<typeof CreateFileResponse>;

export const FileResponse = z
  .object({ file: FileMeta })
  .meta({ id: "FileResponse", description: "A single file's metadata", examples: [{ file: FILE_EXAMPLE }] });
export type FileResponse = z.infer<typeof FileResponse>;

export const FileTooLargeDetails = z.object({ maxBytes: z.number().int().positive() }).meta({
  id: "FileTooLargeDetails",
  description: "`details` of a FILE_TOO_LARGE answer to an upload; older servers send none",
  examples: [{ maxBytes: 52_428_800 }],
});
