export {
  createFileGcHandler,
  createFilesService,
  createFileThumbnailHandler,
  filesRoutes,
  type FileDownload,
  type FileGcDeps,
  type FilesPageFacts,
  type FilesPagesPort,
  type FilesRoutesOptions,
  type FilesService,
  type FilesServiceDeps,
  type FileThumbnailDeps,
  type PutContentInput,
  type SetPageRefsInput,
} from "./public.ts";

export {
  createFileIngest,
  type FileIngest,
  type FileIngestDeps,
  type IngestFileInput,
  type IngestFileResult,
} from "./ingest.ts";

export {
  createRemoteImageStore,
  createRemoteStores,
  type RemoteImageDeps,
  type RemoteImageStore,
  type StoreRemoteImageInput,
} from "./remote-image.ts";
export {
  createFileStore,
  type RemoteFileDeps,
  type RemoteFileStore,
  type StoreRemoteFileInput,
} from "./remote-file.ts";

export { findImageFile, findUploadedFile } from "./cover-image.ts";
export { moveFileOrigin } from "./page-refs.ts";
export {
  collectAndPurgePagesFileRows,
  collectAndPurgeWorkspaceFileRows,
  deleteFileBlobs,
  purgeWorkspaceFiles,
  type PurgeWorkspaceFilesDeps,
} from "./purge-workspace.ts";
