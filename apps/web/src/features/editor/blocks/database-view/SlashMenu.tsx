// `/` slash menu for the BlockNote editor (items and their order: slashItems.ts) and the LinkedPicker
// modal for "Linked view of data source".
import { insertOrUpdateBlockForSlashMenu, SuggestionMenu } from "@blocknote/core/extensions";
import {
  type DefaultReactSuggestionItem,
  getDefaultReactSlashMenuItems,
  useBlockNoteEditor,
} from "@blocknote/react";
import type { CollectionId, PageId } from "@tn/core/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { databaseActions } from "../../../database/index.ts";
import { insertPageMention } from "../../mentions/insertPageMention.ts";
import { editorSchema } from "../../schema.ts";
import { withEmojiCleanup } from "./emojiEscape.ts";
import { LinkedPicker, type LinkedChoice } from "./LinkedPicker.tsx";
import { SlashController } from "./SlashController.tsx";
import { type DatabaseBlockProps, type DatabaseSlashHost } from "./slash.ts";
import { buildSlashMenuItems, withoutUploads } from "./slashItems.ts";
import { createSubPage } from "./subPage.ts";
import "./LinkedPicker.css";

export { buildSlashMenuItems };

type DatabaseBlock = { type: "databaseView"; props: DatabaseBlockProps };

export interface BlockInsertEditor<B = unknown> {
  getTextCursorPosition(): { block: B; nextBlock?: B };
  insertBlocks(blocks: Array<DatabaseBlock | { type: "paragraph" }>, ref: B, placement: "after"): unknown;
  setTextCursorPosition(blockId: string, placement: "start"): void;
  replaceBlocks(remove: B[], blocks: DatabaseBlock[]): { insertedBlocks: unknown[] };
}

export interface HostConfig<B = unknown> {
  editor: BlockInsertEditor<B>;
  pageId: PageId;
  workspace?: { n: string; slug: string };
  pickCollection: () => Promise<CollectionId | null>;
  createSubPage?: () => Promise<void>;
  openMenu?: (trigger: "[[" | "@") => void;
  onFullPageCreated?: (id: CollectionId) => void;
  /** The editor's DOM, where an inserted block's title is looked for. */
  root?: () => HTMLElement | undefined;
  /** The editor state, read to tell whether the user has typed or clicked since an insert. */
  editorState?: () => EditorSnapshot;
}

export interface EditorSnapshot {
  doc: unknown;
  selection: { anchor: number; head: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEmptyParagraph(block: unknown): boolean {
  if (!isRecord(block) || block["type"] !== "paragraph") return false;
  const { content, children } = block;
  return Array.isArray(content) && content.length === 0 && (!Array.isArray(children) || children.length === 0);
}

function firstBlockId(blocks: unknown): string | undefined {
  const first: unknown = Array.isArray(blocks) ? blocks[0] : undefined;
  return isRecord(first) && typeof first["id"] === "string" ? first["id"] : undefined;
}

/**
 * Puts the database block where the empty line was. The caret goes to the paragraph below (added if there is none),
 * as it would otherwise select the whole block.
 */
function replaceLine<B>(editor: BlockInsertEditor<B>, at: { block: B; nextBlock?: B }, block: DatabaseBlock): string | undefined {
  const { block: line, nextBlock: next } = at;
  const { insertedBlocks } = editor.replaceBlocks([line], [block]);
  let below = isRecord(next) && next["type"] === "paragraph" ? firstBlockId([next]) : undefined;
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the editor's own block, handed back
  below ??= firstBlockId(editor.insertBlocks([{ type: "paragraph" }], insertedBlocks[0] as B, "after"));
  if (below !== undefined) editor.setTextCursorPosition(below, "start");
  return firstBlockId(insertedBlocks);
}

/** True once the user has typed, moved the caret or moved focus since this was called. */
function watchUser(editorState: (() => EditorSnapshot) | undefined): () => boolean {
  const before = editorState?.();
  const focused = document.activeElement;
  return () => {
    const now = editorState?.();
    return (
      document.activeElement !== focused ||
      now?.doc !== before?.doc ||
      now?.selection.anchor !== before?.selection.anchor ||
      now?.selection.head !== before?.selection.head
    );
  };
}

/**
 * The block renders, and its database loads, after the insert: wait up to ~2s for the title input, unless the user
 * has moved on. Returns a cancel function.
 */
function focusTitle(root: () => HTMLElement | undefined, blockId: string, movedOn: () => boolean): () => void {
  let frame: number | undefined;
  const attempt = (frames: number): void => {
    if (movedOn()) return;
    const input = root()?.querySelector<HTMLInputElement>(`[data-id="${CSS.escape(blockId)}"] input[aria-label="Database title"]`);
    if (input) input.focus();
    else if (frames > 0) frame = requestAnimationFrame(() => attempt(frames - 1));
  };
  attempt(120);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}

/** Build the `DatabaseSlashHost` that inserts a `databaseView` block at the cursor. */
export function createDatabaseSlashHost<B>(config: HostConfig<B>): DatabaseSlashHost {
  const { editor, pageId, workspace, pickCollection, createSubPage, openMenu, onFullPageCreated, root, editorState } = config;
  let insertedId: string | undefined;
  let cancelFocus: (() => void) | undefined;
  return {
    pageId,
    workspace,
    insertDatabaseBlock(props) {
      cancelFocus?.();
      const at = editor.getTextCursorPosition();
      const block: DatabaseBlock = { type: "databaseView", props };
      insertedId = isEmptyParagraph(at.block)
        ? replaceLine(editor, at, block)
        : firstBlockId(editor.insertBlocks([block], at.block, "after"));
    },
    focusDatabaseTitle() {
      if (root !== undefined && insertedId !== undefined) cancelFocus = focusTitle(root, insertedId, watchUser(editorState));
    },
    pickCollection,
    createSubPage,
    openMenu,
    onFullPageCreated,
  };
}

export interface SlashMenuProps {
  pageId?: PageId;
  workspace?: { n: string; slug: string };
}

/** Custom `/` slash menu with database commands; must render inside `BlockNoteView`. */
export function SlashMenu({ pageId, workspace }: SlashMenuProps): ReactElement {
  const editor = useBlockNoteEditor(editorSchema);
  const [picker, setPicker] = useState<{ resolve: (id: CollectionId | null) => void; openedFrom: string } | null>(null);

  const pickCollection = useCallback(
    (): Promise<CollectionId | null> =>
      new Promise((resolve) => {
        setPicker({ resolve, openedFrom: editor.getTextCursorPosition().block.id });
      }),
    [editor],
  );

  /** Closes the picker and puts the caret back in the block it was opened from. */
  const cancelPicker = useCallback(() => {
    if (picker === null) return;
    picker.resolve(null);
    setPicker(null);
    editor.focus();
    if (editor.getBlock(picker.openedFrom) !== undefined) editor.setTextCursorPosition(picker.openedFrom, "end");
  }, [editor, picker]);

  useEffect(() => {
    if (picker === null) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      // A search input would otherwise only clear itself.
      event.preventDefault();
      cancelPicker();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [picker, cancelPicker]);

  const host = useMemo<DatabaseSlashHost | null>(
    () => (pageId === undefined
      ? null
      : createDatabaseSlashHost({
        editor,
        pageId,
        workspace,
        pickCollection,
        createSubPage: () =>
          createSubPage(pageId, workspace, (id) => insertPageMention(editor, id, { asBlock: true })),
        onFullPageCreated: (id) => insertPageMention(editor, id, { asBlock: true }),
        openMenu: (trigger) => editor.getExtension(SuggestionMenu)?.openSuggestionMenu(trigger, { deleteTriggerCharacter: true }),
        root: () => editor.domElement,
        editorState: () => editor.prosemirrorState,
      })),
    [editor, pageId, workspace, pickCollection],
  );

  const allItems = useCallback(
    (): DefaultReactSuggestionItem[] => {
      const defaults = getDefaultReactSlashMenuItems(editor);
      return withEmojiCleanup(
        buildSlashMenuItems(editor.uploadFile === undefined ? withoutUploads(defaults) : defaults, host, {
          // The empty line keeps its props when retyped, so the callout's own gray is named.
          callout: () => insertOrUpdateBlockForSlashMenu(editor, { type: "callout", props: { backgroundColor: "gray" } }),
          text: (text) => editor.insertInlineContent(text),
        }),
        editor,
      );
    },
    [editor, host],
  );

  const searchCollections = useCallback(async (query: string): Promise<readonly LinkedChoice[]> => {
    const items = await databaseActions.listCollections({ q: query, limit: 20 });
    return items.map((c) => ({ id: c.id, title: c.title }));
  }, []);

  return (
    <>
      <SlashController allItems={allItems} />
      {picker !== null && (
        <div
          className="linked-picker-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) cancelPicker();
          }}
        >
          <div className="linked-picker-modal">
            <div className="linked-picker-header">
              <span>Link an existing database</span>
              <button type="button" className="linked-picker-close" aria-label="Cancel" onClick={cancelPicker}>
                Cancel
              </button>
            </div>
            <LinkedPicker
              search={searchCollections}
              onPick={(id) => {
                picker.resolve(id);
                setPicker(null);
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
