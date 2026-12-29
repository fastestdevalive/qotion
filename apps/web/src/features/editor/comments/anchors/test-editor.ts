// Test helper: a real BlockNote editor bound to a Y.Doc, as a page body is.
import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYXmlFragment, CollaborationExtension } from "@blocknote/core/yjs";
import { DOC_FRAGMENT } from "@tn/core/contracts";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { editorSchema } from "../../schema.ts";
import { selectionAnchor } from "./quote.ts";
import { pmBlocks } from "./relpos.ts";
import { readDocText, resolveAnchor, type InlineAnchor, type RangeAnchor, type Resolution } from "./resolve.ts";

/** Blocks are plain JSON (as the core fixtures hold them), so the converter is called untyped. */
export function seedDoc(blocks: unknown[]): Y.Doc {
  const doc = new Y.Doc();
  const headless = BlockNoteEditor.create({ schema: editorSchema });
  Reflect.apply(blocksToYXmlFragment, undefined, [headless, blocks, doc.getXmlFragment(DOC_FRAGMENT)]);
  return doc;
}

export const paragraphs = (...blocks: [id: string, content: string][]): Y.Doc =>
  seedDoc(blocks.map(([id, content]) => ({ id, type: "paragraph", content })));

export function fork(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

const opened: (() => void)[] = [];

/** Destroys the editors and clears the page. An editor left open can run its timers after the environment is gone. */
export function closeEditors(): void {
  for (const destroy of opened.splice(0)) destroy();
  document.body.replaceChildren();
}

export async function openEditor(doc: Y.Doc) {
  const awareness = new Awareness(doc);
  const editor = BlockNoteEditor.create({
    schema: editorSchema,
    extensions: [
      CollaborationExtension({
        provider: { awareness },
        fragment: doc.getXmlFragment(DOC_FRAGMENT),
        user: { name: "Ada", color: "#000000" },
      }),
    ],
    disableExtensions: ["history"],
  });
  opened.push(() => editor._tiptapEditor.destroy());
  editor.mount(document.body.appendChild(document.createElement("div")));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const view = editor.prosemirrorView;

  const block = (blockId: string) => {
    const found = pmBlocks(view.state.doc).get(blockId);
    if (!found) throw new Error(`no block ${blockId}`);
    return found;
  };
  const pos = (blockId: string, offset: number) => block(blockId).start + offset;
  const find = (blockId: string, needle: string) => {
    const index = readDocText(doc).blocks.find((candidate) => candidate.blockId === blockId)?.text.indexOf(needle) ?? -1;
    if (index < 0) throw new Error(`no ${needle}`);
    return pos(blockId, index);
  };
  return {
    editor,
    view,
    block,
    pos,
    find,
    blockIds: () => [...pmBlocks(view.state.doc).keys()],
    insert: (at: number, text: string) => view.dispatch(view.state.tr.insertText(text, at)),
    remove: (from: number, to: number) => view.dispatch(view.state.tr.delete(from, to)),
    select: (from: number, to: number) => selectionAnchor(readDocText(doc), view.state.doc, { from, to }),
    /** A range anchor on `needle` inside one block. */
    anchorOn(blockId: string, needle: string): RangeAnchor {
      const from = find(blockId, needle);
      const anchor = selectionAnchor(readDocText(doc), view.state.doc, { from, to: from + needle.length });
      if (anchor?.kind !== "range") throw new Error("no range");
      return anchor;
    },
    resolve: (anchor: InlineAnchor): Resolution =>
      resolveAnchor(anchor, { text: readDocText(doc), pmDoc: view.state.doc, ready: true }),
  };
}
