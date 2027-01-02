// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageBody, type PageBodyProps } from "./PageBody.tsx";

const state = vi.hoisted(() => ({ mobile: true, settled: false, lock: null as { status: string } | null }));

vi.mock("../../common/layout/useIsMobile.ts", () => ({ useIsMobile: () => state.mobile }));
vi.mock("../../common/routing/index.ts", () => ({ useLocation: () => ({ search: "" }) }));
vi.mock("../comments/index.ts", () => ({
  PageDiscussion: () => null,
  useInlineThreads: () => [],
  useThreadsSettled: () => state.settled,
}));
vi.mock("../database/index.ts", () => ({
  RowHeader: () => null,
  databaseActions: {},
  databaseSelectors: {},
  useDatabase: (select: (s: { scope: null }) => unknown) => select({ scope: null }),
}));
vi.mock("../page-lock/index.ts", () => ({ LockedBody: () => <div data-testid="locked" />, usePageLock: () => state.lock }));
vi.mock("../editor/index.ts", () => ({ CollabEditor: () => <div data-testid="editor" /> }));
vi.mock("./components/MoveBlocksDialog.tsx", () => ({ useBlockMove: () => ({ onMoveBlocks: () => undefined, ui: null }) }));
vi.mock("./components/BlankPageStart.tsx", () => ({ BlankPageStart: () => null, canStartFromTemplate: () => false }));
vi.mock("./RowDiscussion.tsx", () => ({ RowDiscussion: () => null }));

afterEach(cleanup);

const props = {
  detail: { page: { id: "01950000-0000-7000-8000-000000000101", trashedAt: null }, canEdit: true },
  draftTitle: "",
  isRow: false,
  account: { accountIndex: 0, userId: "u", workspaceId: "w", workspaceSlug: "s" },
  comments: { selectedBlockId: undefined, linked: null, draft: null, activeThreadId: undefined },
} as unknown as PageBodyProps;

const hidden = (): boolean => screen.getByTestId("editor").closest(".page-body-hold--waiting") !== null;

describe("PageBody while comments load", () => {
  it("mounts the editor out of sight on a phone, and shows the same editor once settled", () => {
    state.mobile = true;
    state.settled = false;
    const view = render(<PageBody {...props} />);
    const editor = screen.getByTestId("editor");
    expect(hidden()).toBe(true);
    expect(screen.getByLabelText("Loading comments")).toBeTruthy();

    state.settled = true;
    view.rerender(<PageBody {...props} />);
    expect(screen.getByTestId("editor")).toBe(editor);
    expect(hidden()).toBe(false);
    expect(screen.queryByLabelText("Loading comments")).toBeNull();
  });

  it("does not hold the body back on a desktop", () => {
    state.mobile = false;
    state.settled = false;
    render(<PageBody {...props} />);
    expect(hidden()).toBe(false);
    expect(screen.queryByLabelText("Loading comments")).toBeNull();
  });
});

describe("PageBody of a page with a password", () => {
  const locked = { ...props, detail: { ...props.detail, page: { ...props.detail.page, locked: true } } };

  it("never mounts the normal editor, which would open a plain copy", () => {
    render(<PageBody {...locked} />);
    expect(screen.getByTestId("locked")).toBeTruthy();
    expect(screen.queryByTestId("editor")).toBeNull();
  });

  it("keeps the locked body until it has handed over its edits, also when the lock is gone already", () => {
    state.lock = { status: "open" };
    const view = render(<PageBody {...props} />);
    expect(screen.queryByTestId("editor")).toBeNull();
    state.lock = { status: "gone" };
    view.rerender(<PageBody {...props} />);
    expect(screen.getByTestId("editor")).toBeTruthy();
    state.lock = null;
  });
});
