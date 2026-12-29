// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { ThreadId } from "@tn/core/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import { closeEditors, openEditor, paragraphs } from "./anchors/test-editor.ts";
import { commentRangesPlugin } from "./rangeDecorations.ts";
import { RangeHighlights } from "./RangeHighlights.tsx";

const store = vi.hoisted(() => ({ threads: [] as unknown[], report: vi.fn() }));

vi.mock("../../comments/index.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  reportOrphans: store.report,
  commentsStore: {
    subscribe: () => () => undefined,
    getState: () => store,
    actions: { clearHealRefusals: vi.fn(), healAnchors: vi.fn() },
  },
}));

const ID = ThreadId.parse("00000000-0000-7000-8000-000000000001");

afterEach(() => {
  cleanup();
  closeEditors();
});

describe("RangeHighlights", () => {
  it("reports a resolved range that lost its text, without drawing it", async () => {
    const doc = paragraphs(["a", "alpha beta"]);
    const editor = await openEditor(doc);
    const { view } = editor;
    view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, commentRangesPlugin(doc)] }));
    const anchor = editor.anchorOn("a", "beta");
    store.threads = [{ id: ID, pageId: "page", version: 1, resolvedAt: "2026-01-01T00:00:00.000Z", anchor, blockId: "a", comments: [] }];
    render(<RangeHighlights doc={doc} awareness={new Awareness(doc)} threads={[]} />);
    expect(view.dom.querySelector(".comment-range")).toBeNull();
    editor.remove(editor.find("a", "beta"), editor.find("a", "beta") + 4);
    await waitFor(() => expect(store.report).toHaveBeenLastCalledWith([ID], [ID]));
    expect(view.dom.querySelector(".comment-range")).toBeNull();
  });
});
