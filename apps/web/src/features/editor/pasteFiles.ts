// Pasted and dropped files. Replaces BlockNote's handler, which records the url as a second undo step (undoing past
// it breaks y-prosemirror) and leaves an empty block behind when the upload fails. Runs before BlockNote's by
// listening in the capture phase on the editor element, so it does not depend on extension priorities.
import type { BlockNoteEditor, PartialBlock } from "@blocknote/core";
import { Plugin } from "prosemirror-state";
import { isOfflineError } from "../../common/offline/errors.ts";
import { toastStore } from "../../common/ui/toast.ts";
import { OFFLINE_MESSAGE, UploadReportedError } from "../../common/files/upload.ts";

/** Clipboard types BlockNote prefers over files; with any of them present the paste is not a file paste. */
const TEXT_TYPES = ["vscode-editor-data", "blocknote/html", "text/markdown", "text/html", "text/plain"];

// Only what the server serves inline can be shown: an SVG or an AVI comes back as an attachment. Browsers disagree on
// the names of some audio types.
const INLINE_TYPES = {
  image: ["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"],
  video: ["video/mp4", "video/x-m4v", "video/quicktime", "video/webm", "video/ogg"],
  audio: [
    ...["audio/mpeg", "audio/mp3", "audio/mp4", "audio/x-m4a", "audio/m4a", "audio/ogg", "audio/webm"],
    ...["audio/wav", "audio/x-wav", "audio/vnd.wave", "audio/flac", "audio/x-flac"],
  ],
};

function blockTypeFor(file: File): "image" | "video" | "audio" | "file" {
  if (INLINE_TYPES.image.includes(file.type)) return "image";
  if (INLINE_TYPES.video.includes(file.type)) return "video";
  return INLINE_TYPES.audio.includes(file.type) ? "audio" : "file";
}

export interface DropTarget {
  blockId: string;
  placement: "before" | "after";
}

function isEmptyParagraph(block: { type: string; content?: unknown }): boolean {
  return block.type === "paragraph" && Array.isArray(block.content) && block.content.length === 0;
}

/**
 * Leaves the caret in a text block after `id`, adding one if needed. A selected image would stay selected, and
 * y-prosemirror throws when it restores a node selection after an undo that removed the node.
 */
function moveCaretAfter(editor: BlockNoteEditor, id: string): void {
  const after = editor.getNextBlock(id);
  const next = after !== undefined && Array.isArray(after.content) ? after : editor.insertBlocks([{ type: "paragraph" }], id, "after")[0];
  if (next !== undefined) editor.setTextCursorPosition(next, "start");
}

/** Puts an empty file block at the target (an empty paragraph there is replaced); returns its id. One undo step. */
function placeBlock(editor: BlockNoteEditor, file: File, target: DropTarget): string | null {
  const at = editor.getBlock(target.blockId);
  if (at === undefined) return null;
  const block: PartialBlock = { type: blockTypeFor(file), props: { name: file.name } };
  return editor.transact(() => {
    const placed = isEmptyParagraph(at) ? editor.updateBlock(at, block) : editor.insertBlocks([block], at, target.placement)[0];
    if (placed === undefined) return null;
    moveCaretAfter(editor, placed.id);
    return placed.id;
  });
}

/** A change that is not an undo step of its own: undo and redo carry it along with the block's insertion. */
function untracked(editor: BlockNoteEditor, change: () => void): void {
  editor.transact((tr) => {
    tr.setMeta("addToHistory", false);
    change();
  });
}

async function fillBlock(editor: BlockNoteEditor, file: File, id: string): Promise<void> {
  let result: Awaited<ReturnType<NonNullable<BlockNoteEditor["uploadFile"]>>> | undefined;
  try {
    result = await editor.uploadFile?.(file, id);
  } catch (error) {
    if (editor.getBlock(id) !== undefined) untracked(editor, () => editor.removeBlocks([id]));
    if (error instanceof UploadReportedError) return;
    // A connection dropped mid-flight rejects the PUT with a plain fetch error.
    const offline = isOfflineError(error) || navigator.onLine === false;
    toastStore.show({ message: offline ? OFFLINE_MESSAGE : `Couldn't upload ${file.name}` });
    return;
  }
  if (result === undefined || editor.getBlock(id) === undefined) return;
  const update = typeof result === "string" ? { props: { url: result } } : result;
  untracked(editor, () => editor.updateBlock(id, update));
}

export const NO_FILES_MESSAGE = "Files can't be added to a locked page";

/** Inserts one block per file, in order, from `target` on, and uploads each. Offline or in a locked page, inserts nothing. */
export async function insertFiles(editor: BlockNoteEditor, files: readonly File[], target: DropTarget): Promise<void> {
  // Only a locked page has no uploads
  if (editor.uploadFile === undefined) {
    toastStore.show({ message: NO_FILES_MESSAGE });
    return;
  }
  if (navigator.onLine === false) {
    toastStore.show({ message: OFFLINE_MESSAGE });
    return;
  }
  const uploads: Promise<void>[] = [];
  let next = target;
  for (const file of files) {
    const id = placeBlock(editor, file, next);
    if (id === null) continue;
    next = { blockId: id, placement: "after" };
    uploads.push(fillBlock(editor, file, id));
  }
  await Promise.all(uploads);
}

/** The files of a file-only paste or drop; empty for anything BlockNote should handle itself. */
export function filesOf(data: DataTransfer | null): File[] {
  if (data === null || !data.types.includes("Files") || TEXT_TYPES.some((type) => data.types.includes(type))) return [];
  return Array.from(data.files);
}

/** The live database claims pastes aimed inside it (see blocks/database-view/editorEvents.ts). */
function isClaimedByBlock(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('input, textarea, [data-content-type="databaseView"]') !== null;
}

/** The block under the pointer, and which half of it; otherwise the end of the page. */
function dropTarget(editor: BlockNoteEditor, event: DragEvent): DropTarget | null {
  const under = event.target instanceof Element ? event.target.closest('[data-node-type="blockContainer"]') : null;
  const id = under?.getAttribute("data-id");
  if (under !== null && id !== null && id !== undefined) {
    const box = under.getBoundingClientRect();
    return { blockId: id, placement: event.clientY < (box.top + box.bottom) / 2 ? "before" : "after" };
  }
  const last = editor.document.at(-1);
  return last === undefined ? null : { blockId: last.id, placement: "after" };
}

export function pasteFilesPlugin(editor: BlockNoteEditor): Plugin {
  return new Plugin({
    view(view) {
      const take = (event: Event, files: readonly File[], target: DropTarget | null): void => {
        if (files.length === 0 || target === null || !view.editable) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void insertFiles(editor, files, target);
      };
      const onPaste = (event: ClipboardEvent): void => {
        if (isClaimedByBlock(event.target)) return;
        const files = filesOf(event.clipboardData);
        if (files.length > 0) take(event, files, { blockId: editor.getTextCursorPosition().block.id, placement: "after" });
      };
      const onDrop = (event: DragEvent): void => {
        const files = filesOf(event.dataTransfer);
        if (files.length > 0) take(event, files, dropTarget(editor, event));
      };
      view.dom.addEventListener("paste", onPaste, true);
      view.dom.addEventListener("drop", onDrop, true);
      return {
        destroy() {
          view.dom.removeEventListener("paste", onPaste, true);
          view.dom.removeEventListener("drop", onDrop, true);
        },
      };
    },
  });
}
