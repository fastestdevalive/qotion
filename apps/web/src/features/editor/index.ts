// features/editor public API: the only import surface for other features (SKILL §2 feature-via-index).
// BlockNote and Mantine are imported only inside this feature (team-notes-coding §4).
import { lazy } from "react";

export const Editor = lazy(() => import("./EditorImpl.tsx").then((m) => ({ default: m.EditorImpl })));

export const CollabEditor = lazy(() => import("./CollabEditor.tsx").then((m) => ({ default: m.CollabEditor })));
/** The body of an unlocked page that is encrypted: no server connection, comments, mentions or databases */
export const LockedEditor = lazy(() => import("./LockedEditor.tsx").then((m) => ({ default: m.LockedEditor })));
export type { CollabEditorProps } from "./CollabEditor.tsx";
export type { MoveBlocksHandler, MoveOrigin } from "./moveBlocks.ts";

/** The image-block upload path, reused for page covers. */
export { uploadFile, UploadReportedError, type UploadFileInput } from "../../common/files/upload.ts";
