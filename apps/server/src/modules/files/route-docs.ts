import {
  CreateFileInput,
  CreateFileResponse,
  EmptyBody,
  FileIdParam,
  FileResponse,
  UploadTokenQuery,
  WorkspaceFileParams,
  WorkspaceParams,
} from "@tn/core/contracts";
import { routeSchema } from "../../http/route-doc.ts";

const FILE = {
  id: "01950000-0000-7000-8000-000000000040",
  pageId: "01950000-0000-7000-8000-000000000030",
  name: "diagram.png",
  mime: "image/png",
  size: 10240,
  url: "/api/v1/files/01950000-0000-7000-8000-000000000040",
};
const UPLOAD = {
  method: "PUT" as const,
  url: `${FILE.url}/content?token=abc`,
  headers: { "Content-Type": "application/octet-stream", "Content-Length": "10240" },
  expiresAt: "2026-12-09T11:15:00.000Z",
};
const OCTET = "application/octet-stream";

export const createFileDoc = routeSchema({
  operationId: "createFile",
  summary: "Declare a file to upload to a page",
  description:
    "Creates a pending file on a page the caller may edit and returns where to PUT the bytes. " +
    "The declared mime is advisory: the bytes are sniffed when the upload is completed. Needs page.update. " +
    "A page locked with a password takes a cover only.",
  tags: ["files"],
  auth: "session",
  params: WorkspaceParams,
  body: CreateFileInput,
  response: {
    status: 201,
    schema: CreateFileResponse,
    description: "The pending file and its upload instruction",
    example: { file: { ...FILE, status: "pending" }, upload: UPLOAD },
  },
  errors: ["NOT_FOUND", "FORBIDDEN", "PAGE_TRASHED", "PAGE_LOCKED", "FILE_TOO_LARGE"],
});

export const uploadFileContentDoc = routeSchema({
  operationId: "uploadFileContent",
  summary: "Upload a file's bytes (local storage)",
  description:
    "Streams the raw bytes of a pending file; Content-Length must equal the declared size. Authorised by the signed " +
    "token from createFile and the uploader's device session. At most two concurrent uploads per user.",
  tags: ["files"],
  auth: "signedUpload",
  method: "PUT",
  params: FileIdParam,
  querystring: UploadTokenQuery,
  rawBody: { contentType: OCTET, description: "The file's bytes" },
  response: { status: 204, description: "The bytes are stored; call completeFile next" },
  errors: ["FORBIDDEN", "UPLOAD_EXPIRED", "UPLOAD_CLOSED", "NOT_FOUND"],
});

export const completeFileDoc = routeSchema({
  operationId: "completeFile",
  summary: "Close an upload",
  description:
    "Checks the uploaded object, sniffs its real type and finishes the file: ready at once, or processing while a " +
    "raster image is stripped of metadata and thumbnailed. Only the uploader may call it.",
  tags: ["files"],
  auth: "session",
  method: "POST",
  params: WorkspaceFileParams,
  body: EmptyBody,
  response: {
    status: 200,
    schema: FileResponse,
    description: "The file after completion",
    example: { file: { ...FILE, status: "processing" } },
  },
  errors: ["NOT_FOUND", "FORBIDDEN", "FILE_TYPE_MISMATCH", "VALIDATION_FAILED"],
});

export const getFileMetaDoc = routeSchema({
  operationId: "getFileMeta",
  summary: "Get a file's metadata",
  description: "Metadata and status of a file in the workspace; poll it while a file is processing. Needs page.read on its page.",
  tags: ["files"],
  auth: "session",
  params: WorkspaceFileParams,
  response: { status: 200, schema: FileResponse, description: "The file", example: { file: { ...FILE, status: "ready" } } },
  errors: ["NOT_FOUND"],
});

export const getFileContentDoc = routeSchema({
  operationId: "getFileContent",
  summary: "Download a file",
  description:
    "Serves a ready file to any signed-in device account that may read its page: inline for raster images, " +
    "else as an attachment. Video and audio keep their type, so a page can play them, and honour a single byte Range. " +
    "Everything else answers a 60 second redirect with S3 storage. Unknown, not ready and not allowed all answer 404.",
  tags: ["files"],
  auth: "device",
  params: FileIdParam,
  response: { status: 200, binary: { contentType: OCTET, description: "The file's bytes" }, redirectStatus: 302, ranges: true },
  errors: ["NOT_FOUND"],
});

export const getFileThumbDoc = routeSchema({
  operationId: "getFileThumb",
  summary: "Download a file's thumbnail",
  description: "The 400 px webp thumbnail of a ready raster image, under the same access rule as getFileContent.",
  tags: ["files"],
  auth: "device",
  params: FileIdParam,
  response: { status: 200, binary: { contentType: "image/webp", description: "The thumbnail" } },
  errors: ["NOT_FOUND"],
});
