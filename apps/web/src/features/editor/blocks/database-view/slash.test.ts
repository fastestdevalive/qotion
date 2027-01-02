// @vitest-environment jsdom
import { BlockNoteEditor, filterSuggestionItems } from "@blocknote/core";
import { getDefaultReactSlashMenuItems } from "@blocknote/react";
import type { CollectionBundle, CollectionId, PageId, TeamId, ViewId, WorkspaceId } from "@tn/core/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupDom } from "../../../../test/dom.ts";
import { turnIntoItems } from "../../blockMenuParts.tsx";
import { editorSchema } from "../../schema.ts";
import { buildSlashMenuItems, createDatabaseSlashHost } from "./SlashMenu.tsx";
import { databaseSlashItems, type DatabaseSlashHost } from "./slash.ts";
import { BLOCK_LABELS, itemKey, shouldOpenSlashMenu, withoutUploads } from "./slashItems.ts";

setupDom();

const mocks = vi.hoisted(() => ({
  createCollection: vi.fn(),
  createView: vi.fn(),
  deleteView: vi.fn(),
  navigate: vi.fn(),
  createProperty: vi.fn(),
  createRow: vi.fn(),
}));

vi.mock("../../../database/index.ts", () => ({
  databaseActions: {
    createCollection: mocks.createCollection,
    createView: mocks.createView,
    deleteView: mocks.deleteView,
    listCollections: vi.fn(),
    createProperty: mocks.createProperty,
    createRow: mocks.createRow,
  },
}));

vi.mock("../../../../common/routing/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../common/routing/index.ts")>();
  return { ...actual, navigate: mocks.navigate };
});

const uid = (n: number): string => `01950000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const PAGE_ID = uid(1) as PageId;
const COLLECTION_ID = uid(2) as CollectionId;
const VIEW_ID = uid(3) as ViewId;
const LINKED_VIEW_ID = uid(4) as ViewId;
const WS_ID = uid(10) as WorkspaceId;
const TEAM_ID = uid(11) as TeamId;
const AT = "2026-12-09T10:00:00.000Z";

const BUNDLE: CollectionBundle = {
  collection: {
    id: COLLECTION_ID,
    workspaceId: WS_ID,
    teamId: TEAM_ID,
    title: "Tasks",
    description: "",
    isInline: true,
    parentPageId: PAGE_ID,
    version: 1,
    createdAt: AT,
    updatedAt: AT,
  },
  properties: [],
  views: [
    {
      collectionId: COLLECTION_ID,
      hostPageId: null,
      position: "a0",
      version: 1,
      config: { v: 1, id: VIEW_ID, name: "Table", type: "table", visible: [], widths: {}, sorts: [], quickFilters: [] },
    },
  ],
};

function makeHost(overrides?: Partial<DatabaseSlashHost>): DatabaseSlashHost {
  return {
    pageId: PAGE_ID,
    workspace: { n: "1", slug: "acme" },
    insertDatabaseBlock: vi.fn(),
    pickCollection: vi.fn(async () => null),
    ...overrides,
  };
}

describe("database slash items & host", () => {
  beforeEach(() => {
    mocks.createCollection.mockReset();
    mocks.createView.mockReset();
    mocks.navigate.mockReset();
    mocks.createProperty.mockReset().mockResolvedValue(uid(5));
    mocks.createRow.mockReset().mockResolvedValue(uid(6));
  });

  it("Database – inline creates an inline collection and inserts a databaseView block", async () => {
    mocks.createCollection.mockResolvedValue(BUNDLE);
    mocks.createView.mockResolvedValue(LINKED_VIEW_ID);
    const host = makeHost();
    const item = databaseSlashItems.find((i) => i.trigger === "inline")!;
    await item.run(host);

    expect(mocks.createCollection).toHaveBeenCalledWith({ parent: { type: "page", pageId: PAGE_ID }, inline: true });
    // Notion's starting shape: a second column, shown, and three blank rows.
    expect(mocks.createProperty).toHaveBeenCalledWith(COLLECTION_ID, { name: "Tags", type: "multi_select" });
    expect(mocks.createView).toHaveBeenCalledWith(COLLECTION_ID, { name: "Table", type: "table", config: { visible: [uid(5)] } });
    expect(mocks.createRow).toHaveBeenCalledTimes(3);
    expect(mocks.createRow).toHaveBeenCalledWith({ collectionId: COLLECTION_ID, viewId: LINKED_VIEW_ID });
    expect(host.insertDatabaseBlock).toHaveBeenCalledWith({ databaseId: COLLECTION_ID, viewId: LINKED_VIEW_ID });
  });

  it("/table inserts the block without waiting for the blank rows", async () => {
    mocks.createCollection.mockResolvedValue(BUNDLE);
    mocks.createView.mockResolvedValue(LINKED_VIEW_ID);
    mocks.createRow.mockReturnValue(new Promise(() => {}));
    const host = makeHost();
    void databaseSlashItems.find((i) => i.trigger === "table")!.run(host);

    await vi.waitFor(() => expect(mocks.createRow).toHaveBeenCalled());
    expect(host.insertDatabaseBlock).toHaveBeenCalled();
  });

  it("/board makes an inline database whose only view is a board", async () => {
    mocks.createCollection.mockResolvedValue(BUNDLE);
    mocks.createView.mockResolvedValue(LINKED_VIEW_ID);
    const host = makeHost();
    await databaseSlashItems.find((i) => i.trigger === "board")!.run(host);

    expect(mocks.createView).toHaveBeenCalledWith(COLLECTION_ID, { name: "Board", type: "board" });
    expect(mocks.deleteView).toHaveBeenCalledWith(VIEW_ID);
    expect(host.insertDatabaseBlock).toHaveBeenCalledWith({ databaseId: COLLECTION_ID, viewId: LINKED_VIEW_ID });
  });

  it("/board keeps the database reachable when the board view cannot be made", async () => {
    mocks.createCollection.mockResolvedValue(BUNDLE);
    mocks.createView.mockRejectedValue(new Error("offline"));
    mocks.deleteView.mockClear();
    const host = makeHost();
    await databaseSlashItems.find((i) => i.trigger === "board")!.run(host);

    expect(mocks.deleteView).not.toHaveBeenCalled();
    expect(host.insertDatabaseBlock).toHaveBeenCalledWith({ databaseId: COLLECTION_ID, viewId: VIEW_ID });
  });

  it("/linked picks a collection, creates a hosted view, and inserts a databaseView block", async () => {
    mocks.createView.mockResolvedValue(LINKED_VIEW_ID);
    const host = makeHost({ pickCollection: vi.fn(async () => COLLECTION_ID) });
    const item = databaseSlashItems.find((i) => i.trigger === "linked")!;
    await item.run(host);

    expect(mocks.createView).toHaveBeenCalledWith(COLLECTION_ID, {
      name: "Linked view",
      type: "table",
      hostPageId: PAGE_ID,
    });
    expect(host.insertDatabaseBlock).toHaveBeenCalledWith({ databaseId: COLLECTION_ID, viewId: LINKED_VIEW_ID });
  });

  it("/linked does nothing when the user cancels the picker", async () => {
    const host = makeHost({ pickCollection: vi.fn(async () => null) });
    const item = databaseSlashItems.find((i) => i.trigger === "linked")!;
    await item.run(host);

    expect(mocks.createView).not.toHaveBeenCalled();
    expect(host.insertDatabaseBlock).not.toHaveBeenCalled();
  });

  it("/database creates a full-page collection and navigates to the real workspace route", async () => {
    mocks.createCollection.mockResolvedValue({ ...BUNDLE, collection: { ...BUNDLE.collection, isInline: false } });
    const onFullPageCreated = vi.fn(() => expect(mocks.navigate).not.toHaveBeenCalled());
    const host = makeHost({ workspace: { n: "2", slug: "team-space" }, onFullPageCreated });
    const item = databaseSlashItems.find((i) => i.trigger === "database")!;
    await item.run(host);

    expect(mocks.createCollection).toHaveBeenCalledWith({ parent: { type: "page", pageId: PAGE_ID }, inline: false });
    expect(mocks.navigate).toHaveBeenCalledWith(`/u/2/w/team-space/p/${COLLECTION_ID}`);
    expect(onFullPageCreated).toHaveBeenCalledWith(COLLECTION_ID);

    onFullPageCreated.mockClear();
    mocks.createCollection.mockRejectedValue(new Error("offline"));
    await expect(item.run(host)).rejects.toThrow("offline");
    expect(onFullPageCreated).not.toHaveBeenCalled();
  });

  it("orders the menu like Notion, keeps groups together and formats shortcuts", () => {
    const item = (key: string, title: string, badge?: string) => ({ key, title, badge, group: "x", onItemClick: vi.fn() });
    const defaults = [
      item("heading", "Heading 1", "⌘-Alt-1"),
      item("image", "Image"),
      item("check_list", "Check List"),
      item("table", "Table"),
      item("paragraph", "Paragraph"),
    ];
    const items = buildSlashMenuItems(defaults, makeHost({ createSubPage: vi.fn(async () => undefined) }));

    expect(items.map((i) => i.title)).toEqual([
      "Text",
      "Page",
      "To-do list",
      "Heading 1",
      "Table",
      "Image",
      "Database – inline",
      "Database – full page",
      "Linked view of data source",
      "Table view",
      "Board view",
      "List view",
      "Calendar view",
    ]);
    expect(items.find((i) => i.title === "Heading 1")?.badge).toBe("⌘⌥1");
    const groups = items.map((i) => i.group).filter((g, i, all) => g !== all[i - 1]);
    expect(groups).toEqual(["Basic blocks", "Media", "Database"]);
  });

  it("createDatabaseSlashHost inserts databaseView after the cursor block", () => {
    const cursorBlock = { id: "b1", type: "paragraph" };
    const editor = {
      getTextCursorPosition: vi.fn(() => ({ block: cursorBlock })),
      insertBlocks: vi.fn(),
      replaceBlocks: vi.fn(),
      setTextCursorPosition: vi.fn(),
    };
    const host = createDatabaseSlashHost({
      editor,
      pageId: PAGE_ID,
      workspace: { n: "0", slug: "ws" },
      pickCollection: vi.fn(async () => null),
    });

    host.insertDatabaseBlock({ databaseId: COLLECTION_ID, viewId: VIEW_ID });
    expect(editor.insertBlocks).toHaveBeenCalledWith(
      [{ type: "databaseView", props: { databaseId: COLLECTION_ID, viewId: VIEW_ID } }],
      cursorBlock,
      "after",
    );
  });
});

describe("slash menu rules", () => {
  const caretAfter = (nodeBefore: { isText: boolean; text?: string; type: { name: string } } | null) => ({
    selection: { $from: { nodeBefore } },
  });
  const text = (value: string) => caretAfter({ isText: true, text: value, type: { name: "text" } });

  it("opens only at a word start", () => {
    expect(shouldOpenSlashMenu(caretAfter(null))).toBe(true);
    expect(shouldOpenSlashMenu(caretAfter({ isText: false, type: { name: "hardBreak" } }))).toBe(true);
    expect(shouldOpenSlashMenu(text("a "))).toBe(true);
    for (const before of ["mix 1", "either", "km", "n", "I", "open 9", "https:"]) expect(shouldOpenSlashMenu(text(before))).toBe(false);
    expect(shouldOpenSlashMenu(caretAfter({ isText: false, type: { name: "mention" } }))).toBe(false);
  });

  it("gives every added row an icon and finds Link to page and /database inline", () => {
    const openMenu = vi.fn();
    const items = buildSlashMenuItems([], makeHost({ openMenu, createSubPage: vi.fn(async () => undefined) }));
    expect(items.every((i) => i.icon !== undefined)).toBe(true);
    const [link] = filterSuggestionItems(items, "link");
    expect(link?.title).toBe("Link to page");
    link?.onItemClick();
    expect(openMenu).toHaveBeenCalledWith("[[");
    items.find((i) => i.title === "Mention a person")?.onItemClick();
    expect(openMenu).toHaveBeenCalledWith("@");
    expect(filterSuggestionItems(items, "database inline").map((i) => i.title)).toEqual(["Database – inline"]);
  });

  it("offers only the media blocks that take a link when nothing can be uploaded", () => {
    const keys = withoutUploads(getDefaultReactSlashMenuItems(BlockNoteEditor.create({ schema: editorSchema }))).map(itemKey);
    expect(keys.filter((key) => ["image", "video", "audio", "file"].includes(key)).sort()).toEqual(["file", "image"]);
  });

  it("names block types alike in the toolbar, the slash menu and Turn into", () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    // The toolbar's type select reads the same dictionary titles that turnIntoItems relabels.
    const turnInto = turnIntoItems(editor);
    const slash = new Map(buildSlashMenuItems(getDefaultReactSlashMenuItems(editor), null).map((i) => [itemKey(i), i.title]));
    const heading = (level: number) => ({ type: "heading", props: { level, isToggleable: false } });
    const blocks: Record<keyof typeof BLOCK_LABELS, { type: string; props?: object }> = {
      paragraph: { type: "paragraph" },
      heading: heading(1),
      heading_2: heading(2),
      heading_3: heading(3),
      bullet_list: { type: "bulletListItem" },
      numbered_list: { type: "numberedListItem" },
      check_list: { type: "checkListItem" },
      toggle_list: { type: "toggleListItem" },
      quote: { type: "quote" },
      code_block: { type: "codeBlock" },
    };
    for (const [key, { type, props }] of Object.entries(blocks)) {
      const item = turnInto.find((i) => i.type === type && Object.entries(props ?? {}).every(([k, v]) => i.props?.[k] === v));
      expect(slash.get(key), key).toBeDefined();
      expect(item?.name, key).toBe(slash.get(key));
    }
    expect(turnInto.filter((i) => i.name === "Code")).toHaveLength(1);
  });

  it("leaves the focus alone once the user types while the title is still loading", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    let state = { doc: {}, selection: { anchor: 1, head: 1 } };
    const editor = {
      getTextCursorPosition: () => ({ block: { id: "b1", type: "paragraph", content: [], children: [] } }),
      insertBlocks: vi.fn(() => [{ id: "b3" }]),
      replaceBlocks: vi.fn(() => ({ insertedBlocks: [{ id: "b2" }] })),
      setTextCursorPosition: vi.fn(),
    };
    const host = createDatabaseSlashHost({
      editor,
      pageId: PAGE_ID,
      pickCollection: vi.fn(async () => null),
      root: () => root,
      editorState: () => state,
    });
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

    host.insertDatabaseBlock({ databaseId: COLLECTION_ID, viewId: VIEW_ID });
    host.focusDatabaseTitle?.();
    state = { ...state, doc: {} };
    await frame();
    root.innerHTML = '<div data-id="b2"><input aria-label="Database title" /></div>';
    await frame();
    await frame();
    expect(document.activeElement).not.toBe(root.querySelector("input"));
    root.remove();
  });

  it("replaces an empty paragraph with the database block and focuses its title", () => {
    const cursorBlock = { id: "b1", type: "paragraph", content: [], children: [] };
    const root = document.createElement("div");
    root.innerHTML = '<div data-id="b2"><input aria-label="Database title" /></div>';
    document.body.append(root);
    const editor = {
      getTextCursorPosition: () => ({ block: cursorBlock }),
      insertBlocks: vi.fn(() => [{ id: "b3" }]),
      replaceBlocks: vi.fn(() => ({ insertedBlocks: [{ id: "b2" }] })),
      setTextCursorPosition: vi.fn(),
    };
    const host = createDatabaseSlashHost({ editor, pageId: PAGE_ID, pickCollection: vi.fn(async () => null), root: () => root });

    host.insertDatabaseBlock({ databaseId: COLLECTION_ID, viewId: VIEW_ID });
    host.focusDatabaseTitle?.();
    expect(editor.replaceBlocks).toHaveBeenCalledWith(
      [cursorBlock],
      [{ type: "databaseView", props: { databaseId: COLLECTION_ID, viewId: VIEW_ID } }],
    );
    // The caret moves to a text line below, not onto the database block.
    expect(editor.insertBlocks).toHaveBeenCalledWith([{ type: "paragraph" }], { id: "b2" }, "after");
    expect(document.activeElement).toBe(root.querySelector("input"));
    root.remove();
  });
});

describe("/date", () => {
  it("offers Date, which writes today's date", () => {
    const text = vi.fn();
    const item = buildSlashMenuItems([], null, { text }).find((i) => i.title === "Date");
    expect(item?.aliases).toContain("date");
    item?.onItemClick();
    expect(text).toHaveBeenCalledWith(expect.stringMatching(/^[A-Z][a-z]+ \d{1,2}, \d{4} $/));
  });
});
