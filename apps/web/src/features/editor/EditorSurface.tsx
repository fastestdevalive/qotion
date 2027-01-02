import { isAllowedHref, type CollabAwarenessUser } from "@tn/core/contracts";
import { DOC_FRAGMENT } from "@tn/core/contracts";
import { CollaborationExtension } from "@blocknote/core/yjs";
import { FilePanelController, useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import { createTheme, MantineProvider, Popover } from "@mantine/core";
import { useEffect, useRef } from "react";
import type { ReactElement, ReactNode } from "react";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import "./Editor.css";
import { pasteCallout } from "./blocks/callout/pasteCallout.ts";
import { UploadPanel } from "./blocks/media/UploadPanel.tsx";
import { pasteText } from "./pasteText.ts";
import { tableEnter } from "./tableEnter.ts";
import { commentRanges } from "./comments/rangeDecorations.ts";
import { navigate } from "../../common/routing/index.ts";
import { useTheme } from "../../common/theme/index.ts";
import { installLinkGuard, installLinkOpen, resolveFileUrl } from "./links.ts";
import { editorSchema, listEnterOutdent } from "./schema.ts";
import type { lockedGuard } from "./lockedGuard.ts";
import { staleViewGuard } from "./staleViewGuard.ts";
import { installClickBelow, installTabGuard, keepCaretOnCheckbox, surfaceKeys } from "./surfaceKeys.ts";

const PLACEHOLDER = "Write, or press '/' for commands…";
const TOUCH_PLACEHOLDER = "Tap to write, or type / for blocks";

// An animated popover mounts (and focuses its input) a few frames after the click that opens it, so the first
// characters of a link URL typed straight away were lost.
const EDITOR_THEME = createTheme({ components: { Popover: Popover.extend({ defaultProps: { transitionProps: { duration: 0 } } }) } });

/** Touch devices get no key names (design.md CRIT-13). */
function placeholderText(): string {
  const touch = typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches;
  return touch ? TOUCH_PLACEHOLDER : PLACEHOLDER;
}

export interface EditorSurfaceProps {
  doc: Y.Doc;
  awareness: Awareness;
  user: CollabAwarenessUser;
  editable: boolean;
  /** Absent where files cannot be stored: the image and file blocks then take a link only */
  uploadFile?: (file: File) => Promise<string>;
  guard?: ReturnType<typeof lockedGuard>;
  /** Rendered inside BlockNoteView, so BlockNote hooks (editor context) work in them. */
  children?: ReactNode;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** ProseMirror's `Plugin` type does not expose its runtime `key`; read it defensively. */
function pluginKey(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const key = value["key"];
  return typeof key === "string" ? key : null;
}

function isPluginLike(value: unknown): value is { getState(state: unknown): unknown } {
  return isRecord(value) && typeof value["getState"] === "function";
}

/** The two Yjs observer methods the collaboration undo manager needs; narrowed from its plugin state. */
interface UndoDoc {
  on(event: string, handler: unknown): unknown;
  off(event: string, handler: unknown): unknown;
}

function isUndoDoc(value: unknown): value is UndoDoc {
  return isRecord(value) && typeof value["on"] === "function" && typeof value["off"] === "function";
}

/**
 * BlockNote's collaboration undo plugin creates its UndoManager on the first mount and destroys it on unmount.
 * A remount reuses the same plugin state, so the manager's `afterTransaction` listener is not re-added and the
 * editor records no undo steps (Ctrl+Z does nothing). Re-attach the same handler after every mount; `off` first
 * keeps it to exactly one listener even on the initial mount.
 */
function reattachUndo(editor: { prosemirrorState: { plugins: ReadonlyArray<unknown> } }): void {
  const state = editor.prosemirrorState;
  const plugin = state.plugins.find((p) => pluginKey(p)?.startsWith("y-undo") === true);
  if (!isPluginLike(plugin)) return;
  const pluginState: unknown = plugin.getState(state);
  if (!isRecord(pluginState)) return;
  const undoManager = pluginState["undoManager"];
  if (!isRecord(undoManager)) return;
  const undoDoc = undoManager["doc"];
  const handler = undoManager["afterTransactionHandler"];
  if (!isUndoDoc(undoDoc) || typeof handler !== "function") return;
  undoDoc.off("afterTransaction", handler);
  undoDoc.on("afterTransaction", handler);
  // Redo records its steps with the manager itself as the transaction origin; `destroy()` removes that entry.
  const origins = undoManager["trackedOrigins"];
  if (origins instanceof Set) origins.add(undoManager);
}

/** Notion calls it "Default"; BlockNote's colour menu says "Auto". */
function nameDefaultColor(dictionary: { color_picker: { colors: Record<string, string> } }): void {
  dictionary.color_picker.colors["default"] = "Default";
}

/** The BlockNote view bound to a Y.Doc; the transport (provider) lives in CollabEditor. */
export function EditorSurface({ doc, awareness, user, editable, uploadFile, guard, children }: EditorSurfaceProps): ReactElement {
  const { mode } = useTheme();
  const placeholder = placeholderText();
  const editor = useCreateBlockNote(
    {
      schema: editorSchema,
      extensions: [listEnterOutdent, tableEnter, surfaceKeys, staleViewGuard(), CollaborationExtension({ provider: { awareness }, fragment: doc.getXmlFragment(DOC_FRAGMENT), user }), commentRanges(doc), ...(guard === undefined ? [] : [guard])],
      disableExtensions: ["history"],
      ...(uploadFile === undefined ? {} : { uploadFile }),
      // Never settles for an empty url, so BlockNote sets no `src`.
      resolveFileUrl: (url: string) => resolveFileUrl(url) ?? new Promise<string>(() => undefined),
      placeholders: { default: placeholder, emptyDocument: placeholder, checkListItem: "To-do" },
      links: { isValidLink: isAllowedHref },
      pasteHandler: ({ event, editor: target, defaultPasteHandler }) => pasteCallout(target, event) || pasteText(target, event) || defaultPasteHandler({ prioritizeMarkdownOverHTML: false }),
    },
    [doc, awareness],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => nameDefaultColor(editor.dictionary), [editor]);

  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return undefined;
    // The guard goes first: a refused link is stopped before the opener sees it.
    const uninstallers = [installLinkGuard(root), installLinkOpen(root, { navigate }), installClickBelow(root, editor), installTabGuard(root)];
    root.addEventListener("mousedown", keepCaretOnCheckbox, true);
    return () => {
      uninstallers.forEach((uninstall) => uninstall());
      root.removeEventListener("mousedown", keepCaretOnCheckbox, true);
    };
  }, [editor]);

  // The `editable` prop flips once the page finishes syncing, which remounts the editor view; see reattachUndo.
  useEffect(() => {
    reattachUndo(editor);
    return editor.onMount(() => reattachUndo(editor));
  }, [editor]);

  return (
    <div ref={rootRef} className="page-body">
      {/* Default menus off: the page supplies its own side menu, slash menu, selection toolbar and file panel. */}
      {/* BlockNoteView skips its own provider under this one, so these props repeat what it would set. */}
      <MantineProvider theme={EDITOR_THEME} withCssVariables={false} getRootElement={() => undefined}>
        <BlockNoteView editor={editor} theme={mode} editable={editable} sideMenu={false} slashMenu={false} formattingToolbar={false} filePanel={false}>
          <FilePanelController filePanel={UploadPanel} />
          {children}
        </BlockNoteView>
      </MantineProvider>
    </div>
  );
}
