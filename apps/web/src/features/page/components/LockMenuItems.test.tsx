// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { PageDetail } from "@tn/core/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { LockMenuItems } from "./LockMenuItems.tsx";

const page = {
  id: "01950000-0000-7000-8000-000000000101",
  workspaceId: "01950000-0000-7000-8000-000000000010",
  teamId: "01950000-0000-7000-8000-000000000020",
  parentType: "team",
  parentPageId: null,
  collectionId: null,
  title: "Diary",
  icon: null,
  position: "a0",
  version: 1,
  createdBy: "01950000-0000-7000-8000-000000000001",
  updatedAt: "2026-12-09T11:00:00.000Z",
  trashedAt: null,
};
const shown = vi.hoisted((): { detail: unknown } => ({ detail: null }));
vi.mock("../../account/index.ts", () => ({
  useAccount: () => ({ accountIndex: 0, userId: "01950000-0000-7000-8000-000000000001", workspace: { id: "w", slug: "ws" } }),
  onSignedOut: () => undefined,
}));
vi.mock("../useStore.ts", () => ({ usePage: (select: (state: { detail: unknown }) => unknown) => select(shown) }));

afterEach(cleanup);

it.each([
  [true, 1],
  [false, 0],
  [undefined, 0],
])("offers the lock to people who may lock the page (%s)", (canLock, count) => {
  const detail = PageDetail.parse({ page, breadcrumbs: [], canEdit: true, canLock });
  shown.detail = detail;
  render(<LockMenuItems pageId={detail.page.id} disabled={false} then={(run) => run} open={() => undefined} />);
  expect(screen.queryAllByRole("menuitem", { name: /^Lock with a password/ })).toHaveLength(count);
});
