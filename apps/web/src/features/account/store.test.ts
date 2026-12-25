// @vitest-environment jsdom
import {
  type DeviceAccount,
  type Meta,
  TeamId,
  UserId,
  type WorkspaceDetail,
  WorkspaceId,
  type WorkspaceSummary,
} from "@tn/core/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRevocationHandler } from "../../common/offline/revocation.ts";
import type { AccountApi } from "./api.ts";
import { readCachedLastWorkspace } from "./lastWorkspaceCache.ts";
import { createAccountStore } from "./store.ts";

afterEach(() => {
  localStorage.clear();
});

const USER_1 = UserId.parse("01950000-0000-7000-8000-000000000001");
const WS_1 = WorkspaceId.parse("01950000-0000-7000-8000-000000000010");
const TEAM_1 = TeamId.parse("01950000-0000-7000-8000-000000000020");

const META: Meta = {
  serverVersion: "0.1.0",
  protocol: 1,
  minClientVersion: "0.1.0",
  capabilities: { google: false, testAuth: true },
};

const ACCOUNT_0: DeviceAccount = {
  index: 0,
  userId: USER_1,
  email: "ada@test.local",
  name: "Ada",
  image: null,
};

const WORKSPACE_PERSONAL: WorkspaceSummary = {
  id: WS_1,
  slug: "ada-1a2b",
  name: "Ada's workspace",
  icon: null,
  kind: "personal",
  role: "owner",
};

const WORKSPACE_DETAIL: WorkspaceDetail = {
  workspace: WORKSPACE_PERSONAL,
  teams: [
    {
      id: TEAM_1,
      name: "General",
      icon: null,
      visibility: "open",
      kind: "team",
      isDefault: true,
      myRole: "owner",
    },
  ],
};

function createFakeApi(overrides: Partial<AccountApi> = {}): AccountApi {
  return {
    getMeta: vi.fn(async () => META),
    listAccounts: vi.fn(async () => []),
    testSignIn: vi.fn(async () => ({ userId: USER_1, accountIndex: 0, created: true })),
    googleSignIn: vi.fn(async () => ({ url: "https://accounts.google.com/o/oauth2/v2/auth" })),
    createAppCode: vi.fn(async () => ({ url: "qotion://auth?code=c" })),
    signOut: vi.fn(async () => undefined),
    listWorkspaces: vi.fn(async () => [WORKSPACE_PERSONAL]),
    getWorkspace: vi.fn(async () => WORKSPACE_DETAIL),
    updateName: vi.fn(async (_i, _u, name) => ({ user: { id: USER_1, email: ACCOUNT_0.email, name, image: null }, accountIndex: 0 })),
    ...overrides,
  };
}

describe("account store", () => {
  it("loadMeta fetches once for concurrent callers, then leaves the loaded meta alone", async () => {
    const api = createFakeApi();
    const store = createAccountStore({ api });
    await Promise.all([store.actions.loadMeta(), store.actions.loadMeta()]);
    expect(store.getState().meta).toBe(META);
    await store.actions.loadMeta();
    expect(api.getMeta).toHaveBeenCalledTimes(1);
  });

  it("loadMeta rejects every caller without setting state when the fetch fails, and can be retried", async () => {
    const getMeta = vi.fn(async () => META).mockRejectedValueOnce(new Error("offline"));
    const store = createAccountStore({ api: createFakeApi({ getMeta }) });
    const before = store.getState();
    const results = await Promise.allSettled([store.actions.loadMeta(), store.actions.loadMeta()]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(store.getState()).toBe(before);
    expect(getMeta).toHaveBeenCalledTimes(1);
    await store.actions.loadMeta();
    expect(store.getState().meta).toBe(META);
  });

  it("refreshWorkspace re-reads the open workspace only, and shows its new name", async () => {
    const getWorkspace = vi.fn(async () => WORKSPACE_DETAIL);
    const store = createAccountStore({ api: createFakeApi({ listAccounts: vi.fn(async () => [ACCOUNT_0]), getWorkspace }) });
    await store.actions.enterWorkspace(0, WORKSPACE_PERSONAL.slug);
    getWorkspace.mockResolvedValue({ ...WORKSPACE_DETAIL, workspace: { ...WORKSPACE_DETAIL.workspace, name: "Renamed", icon: "x" } });

    await store.actions.refreshWorkspace("another-workspace");
    expect(getWorkspace).toHaveBeenCalledTimes(1);

    await store.actions.refreshWorkspace(WORKSPACE_DETAIL.workspace.id);
    expect(store.getState().workspace?.workspace).toMatchObject({ name: "Renamed", icon: "x" });
    expect(store.getState().workspaces.find((w) => w.id === WORKSPACE_DETAIL.workspace.id)?.name).toBe("Renamed");
  });

  it("refreshWorkspace ignores a response that arrives after a newer one", async () => {
    const named = (name: string): WorkspaceDetail => ({ ...WORKSPACE_DETAIL, workspace: { ...WORKSPACE_DETAIL.workspace, name } });
    const getWorkspace = vi.fn(async () => WORKSPACE_DETAIL);
    const store = createAccountStore({ api: createFakeApi({ listAccounts: vi.fn(async () => [ACCOUNT_0]), getWorkspace }) });
    await store.actions.enterWorkspace(0, WORKSPACE_PERSONAL.slug);
    let answerFirst: (detail: WorkspaceDetail) => void = () => undefined;
    getWorkspace.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)));
    getWorkspace.mockResolvedValueOnce(named("B"));

    const first = store.actions.refreshWorkspace(WORKSPACE_DETAIL.workspace.id);
    await store.actions.refreshWorkspace(WORKSPACE_DETAIL.workspace.id);
    answerFirst(named("A"));
    await first;
    expect(store.getState().workspace?.workspace.name).toBe("B");
  });

  it("patchWorkspace updates the loaded workspace and its list entry", async () => {
    const store = createAccountStore({ api: createFakeApi({ listAccounts: vi.fn(async () => [ACCOUNT_0]) }) });
    await store.actions.enterWorkspace(0, WORKSPACE_PERSONAL.slug);

    store.actions.patchWorkspace({ ...WORKSPACE_PERSONAL, name: "Renamed" });

    expect(store.getState().workspace?.workspace.name).toBe("Renamed");
    expect(store.getState().workspaces[0]?.name).toBe("Renamed");
  });

  it("handleSignedOut drops the workspace when the active user is signed out elsewhere", async () => {
    const listAccounts = vi.fn(async () => [ACCOUNT_0]);
    const store = createAccountStore({ api: createFakeApi({ listAccounts }) });
    await store.actions.enterWorkspace(0, WORKSPACE_PERSONAL.slug);

    listAccounts.mockResolvedValue([]);
    await store.actions.handleSignedOut(USER_1);

    expect(store.getState()).toMatchObject({ status: "signed-out", current: null, workspace: null });
  });

  it("sets status to signed-out when boot finds no accounts", async () => {
    const api = createFakeApi({ listAccounts: vi.fn(async () => []) });
    const store = createAccountStore({ api });

    await store.actions.boot();

    expect(store.getState().status).toBe("signed-out");
    expect(store.getState().accounts).toEqual([]);
    expect(store.getState().current).toBeNull();
    expect(store.getState().meta).toEqual(META);
  });

  it("sets status to not-found when enterWorkspace slug is unknown", async () => {
    const api = createFakeApi({ listAccounts: vi.fn(async () => [ACCOUNT_0]) });
    const store = createAccountStore({ api });

    await store.actions.enterWorkspace(0, "missing-slug");

    expect(store.getState().status).toBe("not-found");
    expect(store.getState().workspace).toBeNull();
    expect(api.getWorkspace).not.toHaveBeenCalled();
  });

  it("calls getWorkspace with workspace id when enterWorkspace slug matches", async () => {
    const api = createFakeApi({ listAccounts: vi.fn(async () => [ACCOUNT_0]) });
    const store = createAccountStore({ api });

    await store.actions.enterWorkspace(0, "ada-1a2b");

    expect(api.getWorkspace).toHaveBeenCalledWith(0, USER_1, WS_1);
    expect(store.getState().status).toBe("ready");
    expect(store.getState().workspace).toEqual(WORKSPACE_DETAIL);
    expect(store.getState().current).toEqual({ index: 0, user: ACCOUNT_0 });
  });

  it("refreshes accounts and loads workspaces after signInTest", async () => {
    const listAccounts = vi.fn(async () => [ACCOUNT_0]);
    const api = createFakeApi({ listAccounts });
    const store = createAccountStore({ api });

    const res = await store.actions.signInTest("ada@test.local", "Ada");

    expect(api.testSignIn).toHaveBeenCalledWith("ada@test.local", "Ada");
    expect(listAccounts).toHaveBeenCalledTimes(1);
    expect(api.listWorkspaces).toHaveBeenCalledWith(0, USER_1);
    expect(res).toEqual({ accountIndex: 0, created: true, personalSlug: "ada-1a2b", landingSlug: "ada-1a2b" });
    expect(store.getState().accounts).toEqual([ACCOUNT_0]);
    expect(store.getState().status).toBe("ready");
  });

  it("signs out active account and refreshes accounts", async () => {
    const listAccounts = vi
      .fn<() => Promise<readonly DeviceAccount[]>>()
      .mockResolvedValueOnce([ACCOUNT_0])
      .mockResolvedValueOnce([]);
    const api = createFakeApi({ listAccounts });
    const store = createAccountStore({ api });

    await store.actions.enterWorkspace(0, "ada-1a2b");
    await store.actions.signOut();

    expect(api.signOut).toHaveBeenCalledWith(0, USER_1);
    expect(store.getState().status).toBe("signed-out");
    expect(store.getState().current).toBeNull();
    expect(store.getState().workspace).toBeNull();
  });

  it("S1: after the directory shifts to [B0, A1], enterWorkspace(1, A's slug) shows A and sign-out is sent as A", async () => {
    const USER_B = UserId.parse("01950000-0000-7000-8000-000000000002");
    const WS_B = WorkspaceId.parse("01950000-0000-7000-8000-000000000011");
    const accountA = (index: number): DeviceAccount => ({ ...ACCOUNT_0, index });
    const accountB = (index: number): DeviceAccount => ({ ...ACCOUNT_0, index, userId: USER_B, email: "bob@test.local", name: "Bob" });
    const workspaceB: WorkspaceSummary = { ...WORKSPACE_PERSONAL, id: WS_B, slug: "bob-9z9z", name: "Bob's workspace" };
    // The directory a request resolves through; the store must not keep a second, older copy of it.
    let directory: readonly DeviceAccount[] = [accountA(0), accountB(1)];
    const api = createFakeApi({
      listAccounts: vi.fn(async () => directory),
      listWorkspaces: vi.fn(async (_index: number, userId: UserId) => [userId === USER_B ? workspaceB : WORKSPACE_PERSONAL]),
    });
    const store = createAccountStore({ api });

    await store.actions.boot();
    expect(store.getState().current?.user.userId).toBe(USER_1);

    directory = [accountB(0), accountA(1)];
    await store.actions.enterWorkspace(1, "ada-1a2b");
    expect(store.getState().current).toEqual({ index: 1, user: accountA(1) });
    expect(api.listWorkspaces).toHaveBeenLastCalledWith(1, USER_1);
    expect(api.getWorkspace).toHaveBeenLastCalledWith(1, USER_1, WS_1);

    await store.actions.signOut();
    expect(api.signOut).toHaveBeenCalledWith(1, USER_1);
  });

  it("picks the personal workspace the user owns, not one they were added to", async () => {
    const other: WorkspaceSummary = { ...WORKSPACE_PERSONAL, id: WS_1, slug: "someone-else-0000", role: "member" };
    const api = createFakeApi({
      listAccounts: vi.fn(async () => [ACCOUNT_0]),
      listWorkspaces: vi.fn(async () => [other, WORKSPACE_PERSONAL]),
    });
    const store = createAccountStore({ api });
    const res = await store.actions.signInTest("ada@test.local", "Ada");
    expect(res.personalSlug).toBe("ada-1a2b");
  });

  it("rename updates the name optimistically and rolls back on failure", async () => {
    const accounts = [ACCOUNT_0];
    const ok = createAccountStore({ api: createFakeApi({ listAccounts: vi.fn(async () => accounts) }) });
    await ok.actions.boot();
    await ok.actions.rename("Ada L");
    expect(ok.getState().current?.user.name).toBe("Ada L");
    expect(ok.getState().accounts[0]?.name).toBe("Ada L");

    const failing = createAccountStore({
      api: createFakeApi({
        listAccounts: vi.fn(async () => accounts),
        updateName: vi.fn(async () => Promise.reject(new Error("no"))),
      }),
    });
    await failing.actions.boot();
    await expect(failing.actions.rename("Zed")).rejects.toThrow();
    expect(failing.getState().current?.user.name).toBe("Ada");
  });

  it("a failed rename only restores the name, not state that changed mid-flight", async () => {
    let fail: (e: Error) => void = () => undefined;
    const api = createFakeApi({
      listAccounts: vi.fn(async () => [ACCOUNT_0]),
      updateName: vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            fail = reject;
          }),
      ),
    });
    const store = createAccountStore({ api });
    await store.actions.boot();
    const pending = store.actions.rename("Zed");
    await store.actions.enterWorkspace(0, "ada-1a2b");
    fail(new Error("no"));
    await expect(pending).rejects.toThrow();
    expect(store.getState().workspace).not.toBeNull();
    expect(store.getState().current?.user.name).toBe("Ada");
  });

  it("workspaceLost leaves the open workspace as not-found, and only unlists any other", async () => {
    const other: WorkspaceSummary = { ...WORKSPACE_PERSONAL, id: WorkspaceId.parse("01950000-0000-7000-8000-000000000012"), slug: "o" };
    const store = createAccountStore({
      api: createFakeApi({
        listAccounts: vi.fn(async () => [ACCOUNT_0]),
        listWorkspaces: vi.fn(async () => [WORKSPACE_PERSONAL, other]),
      }),
    });
    await store.actions.enterWorkspace(0, WORKSPACE_PERSONAL.slug);

    store.actions.workspaceLost(USER_1, other.id);
    expect(store.getState()).toMatchObject({ status: "ready", workspaces: [WORKSPACE_PERSONAL], workspace: WORKSPACE_DETAIL });

    store.actions.workspaceLost(USER_1, WS_1);
    expect(store.getState()).toMatchObject({ status: "not-found", workspaces: [], workspace: null });
  });

  it("an onBoot 'gone' for another account on this device leaves the current user's workspace alone", async () => {
    const otherUser = UserId.parse("01950000-0000-7000-8000-000000000002");
    const store = createAccountStore({ api: createFakeApi({ listAccounts: vi.fn(async () => [ACCOUNT_0]) }) });
    await store.actions.enterWorkspace(0, WORKSPACE_PERSONAL.slug);
    const onGone = vi.fn(({ userId, workspaceId }) => store.actions.workspaceLost(userId, workspaceId));
    const revocation = createRevocationHandler({
      probe: async () => "gone",
      onGone,
      currentWorkspaces: () => [],
      cachedWorkspaces: () => [{ userId: otherUser, workspaceId: WS_1 }],
      isOnline: () => true,
    });

    await revocation.onBoot();

    expect(onGone).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({ status: "ready", workspaces: [WORKSPACE_PERSONAL], workspace: WORKSPACE_DETAIL });
  });

  it("enterWorkspace records lastWorkspaceId only when changed and retries after offline failure", async () => {
    const sharedId = WorkspaceId.parse("01950000-0000-7000-8000-000000000012");
    const shared: WorkspaceSummary = { ...WORKSPACE_PERSONAL, id: sharedId, slug: "shared", kind: "shared" };
    const setLastWorkspace = vi
      .fn<NonNullable<AccountApi["setLastWorkspace"]>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    const listWorkspacesWithLast = vi.fn(async () => ({
      workspaces: [WORKSPACE_PERSONAL, shared],
      lastWorkspaceId: WS_1,
    }));
    const store = createAccountStore({
      api: createFakeApi({
        listAccounts: vi.fn(async () => [ACCOUNT_0]),
        listWorkspacesWithLast,
        setLastWorkspace,
        getWorkspace: vi.fn(async (_i, _u, id) => ({
          workspace: id === sharedId ? shared : WORKSPACE_PERSONAL,
          teams: [],
        })),
      }),
    });

    // Opening the workspace that is already lastWorkspaceId does not write
    await store.actions.enterWorkspace(0, WORKSPACE_PERSONAL.slug);
    expect(setLastWorkspace).not.toHaveBeenCalled();

    // Switching to another workspace offline swallows error and marks local cache pending
    await store.actions.enterWorkspace(0, shared.slug);
    expect(setLastWorkspace).toHaveBeenCalledTimes(1);
    expect(setLastWorkspace).toHaveBeenCalledWith(0, USER_1, sharedId);
    await vi.waitFor(() => {
      expect(readCachedLastWorkspace(USER_1)).toEqual({ v: 1, workspaceId: sharedId, pending: true });
    });

    // Re-entering while server still reports WS_1 retries and clears pending on success
    await store.actions.enterWorkspace(0, shared.slug);
    expect(setLastWorkspace).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => {
      expect(readCachedLastWorkspace(USER_1)).toEqual({ v: 1, workspaceId: sharedId, pending: false });
    });
  });
});
