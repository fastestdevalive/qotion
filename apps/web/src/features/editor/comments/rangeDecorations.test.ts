// @vitest-environment jsdom
import { type HealAnchorItem, ThreadId } from "@tn/core/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createHealScheduler } from "./healScheduler.ts";
import { closeEditors, fork, paragraphs, openEditor } from "./anchors/test-editor.ts";
import { readDocText, type InlineAnchor } from "./anchors/resolve.ts";
import { rangeChannel, type RangeInput, type RangeThread } from "./rangeChannel.ts";
import { commentRangesPlugin } from "./rangeDecorations.ts";

const id = (n: number): ThreadId => ThreadId.parse(`00000000-0000-7000-8000-00000000000${n}`);

function thread(n: number, anchor: InlineAnchor, resolvedAt: string | null = null): RangeThread {
  return { id: id(n), pageId: "page", version: 1, resolvedAt, anchor, comments: [{ deletedAt: null }] };
}

async function setup() {
  const doc = paragraphs(["a", "alpha beta"], ["b", "gamma delta"]);
  const editor = await openEditor(doc);
  const { view } = editor;
  view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, commentRangesPlugin(doc)] }));
  const set = (input: Partial<RangeInput>) => rangeChannel(doc).setInput({ threads: [], activeThreadId: null, draft: null, ...input });
  const spans = (selector = ".comment-range") => [...view.dom.querySelectorAll<HTMLElement>(selector)];
  const range = (from: number, to: number): InlineAnchor => {
    const anchor = editor.select(from, to);
    if (anchor?.kind !== "range") throw new Error("no range");
    return anchor;
  };
  return { ...editor, doc, set, spans, range };
}

afterEach(closeEditors);

describe("comment range decorations", () => {
  it("hovers every segment of a cross-block thread", async () => {
    const t = await setup();
    t.set({ threads: [thread(1, t.range(t.find("a", "beta"), t.find("b", "gamma") + 5))] });
    expect(t.spans().map((span) => span.textContent)).toEqual(["beta", "gamma"]);
    t.spans()[0]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(t.spans(".comment-range--hover").map((span) => span.textContent)).toEqual(["beta", "gamma"]);
    t.spans()[0]?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    expect(t.spans(".comment-range--hover")).toHaveLength(0);
  });

  it("shows the draft until it is cancelled", async () => {
    const t = await setup();
    const from = t.find("a", "alpha");
    t.set({ draft: t.range(from, from + 5) });
    expect(t.spans(".comment-range--draft").map((span) => span.textContent)).toEqual(["alpha"]);
    t.set({ draft: { v: 1, kind: "block", blockId: "b" } });
    expect(t.spans(".comment-block--draft").map((span) => span.textContent)).toEqual(["gamma delta"]);
    expect(t.spans()).toHaveLength(0);
    t.set({});
    expect(t.spans(".comment-block")).toHaveLength(0);
  });

  it("keeps highlights in place the moment a remote change lands", async () => {
    const t = await setup();
    t.set({ threads: [thread(1, t.anchorOn("b", "delta"))] });
    const remoteInsert = (block: number, value: string): void => {
      const remote = fork(t.doc);
      const run = readDocText(remote).blocks[block]?.runs[0]?.ref;
      if (!(run instanceof Y.XmlText)) throw new Error("no text");
      run.insert(0, value);
      Y.applyUpdate(t.doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(t.doc)));
    };
    const highlighted = () => t.spans().map((span) => span.textContent);
    remoteInsert(0, "remote ");
    expect(highlighted()).toEqual(["delta"]);
    t.insert(t.pos("b", 0), "xx ");
    remoteInsert(1, "yy ");
    expect(highlighted()).toEqual(["delta"]);
  });

  it("leaves a resolved thread undecorated and maps the others through typing", async () => {
    const t = await setup();
    const anchor = t.anchorOn("a", "beta");
    t.set({ threads: [thread(1, anchor, "2026-01-01T00:00:00.000Z"), thread(2, t.anchorOn("b", "delta"))] });
    expect(t.spans().map((span) => span.textContent)).toEqual(["delta"]);
    t.insert(t.pos("b", 0), "xx ");
    expect(t.spans().map((span) => span.textContent)).toEqual(["delta"]);
  });

  it("nests overlapping threads and opens them shortest first", async () => {
    const t = await setup();
    const onOpen = vi.fn();
    const from = t.find("a", "alpha");
    t.set({ threads: [thread(1, t.range(from, from + 10)), thread(2, t.anchorOn("a", "beta"))], activeThreadId: id(2), onOpen });
    const inner = t.view.dom.querySelector<HTMLElement>(".comment-range .comment-range");
    expect(inner?.textContent).toBe("beta");
    expect(t.spans(".comment-range--active").map((span) => span.textContent)).toEqual(["beta"]);
    window.getSelection()?.removeAllRanges();
    t.view.dom.querySelector<HTMLElement>(".comment-range .comment-range")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOpen.mock.calls[0]?.[0]).toEqual([id(2), id(1)]);
  });
});

describe("heal scheduler", () => {
  afterEach(() => vi.useRealTimers());

  it("sends once after the leader is idle, and again only after the doc changes", () => {
    vi.useFakeTimers();
    const item: HealAnchorItem = { threadId: id(1), version: 1, start: { fmt: "y13", b64: "AAAA" }, end: { fmt: "y13", b64: "BBBB" } };
    const send = vi.fn();
    const candidates = vi.fn(() => [item]);
    const scheduler = createHealScheduler({ hasCandidates: () => true, candidates, isLeader: () => true, send, random: () => 0 });
    scheduler.pass();
    vi.advanceTimersByTime(1500);
    // The page search waits for the timer.
    expect(candidates).not.toHaveBeenCalled();
    scheduler.docChanged();
    vi.advanceTimersByTime(1500);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    scheduler.pass();
    vi.advanceTimersByTime(10_000);
    expect(send).toHaveBeenCalledTimes(1);
    scheduler.docChanged();
    scheduler.pass();
    vi.advanceTimersByTime(2000);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
