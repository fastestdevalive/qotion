import type { AppSignInCodeRequest, DeviceAccount, UserId, WorkspaceSummary } from "@tn/core/contracts";
import { accountApi, type AccountApi } from "./api.ts";
import { onSignedOut } from "./authChannel.ts";
import { runSignedOut, watchSession, type SessionContext } from "./session.ts";
import {
  type AccountState,
  type AccountStatus,
  runBoot,
  runEnterWorkspace,
  runFinishGoogle,
  runSignInTest,
  runSignOut,
  type SignInTestResult,
  type StoreContext,
} from "./storeFlows.ts";

export type { AccountState, AccountStatus, SignInTestResult };

export interface AccountStore {
  getState(): AccountState;
  subscribe(listener: () => void): () => void;
  actions: {
    boot(): Promise<void>;
    /** Fetches `meta` if a path that skips `boot` (a direct workspace load) left it empty. Rejects if the fetch fails. */
    loadMeta(): Promise<void>;
    signInTest(email: string, name: string): Promise<SignInTestResult>;
    signInGoogle(next: string): Promise<string>;
    /** Returns the link that reopens the phone app signed in as `account`. */
    createAppCode(account: DeviceAccount, request: AppSignInCodeRequest): Promise<string>;
    finishGoogle(input: { next: string | null; isNew: boolean }): Promise<string | null>;
    enterWorkspace(index: number, slug: string): Promise<void>;
    signOut(): Promise<void>;
    /** Optimistic display-name change for the active account; rolls back and rethrows on failure. */
    rename(name: string): Promise<void>;
    /** Shows a saved workspace change (name, icon) in the sidebar and switcher without a reload. */
    patchWorkspace(updated: WorkspaceSummary): void;
    /** Someone renamed the open workspace or changed its icon: re-read it and show that. */
    refreshWorkspace(workspaceId: string): Promise<void>;
    /**
     * The server no longer lets `userId` into `workspaceId`: drop it, and leave the shell if it is the open one.
     * Ignored unless `userId` is the current account: another account on this device losing it changes nothing here.
     */
    workspaceLost(userId: UserId, workspaceId: string): void;
    /** Another tab (or the server) ended `userId`'s session: leave their data and pages. */
    handleSignedOut(userId: UserId): Promise<void>;
  };
}

const INITIAL_STATE: AccountState = {
  meta: null,
  accounts: [],
  current: null,
  workspaces: [],
  lastWorkspaceId: null,
  workspace: null,
  status: "idle",
  error: null,
};

function withName(accounts: readonly DeviceAccount[], userId: string, name: string): readonly DeviceAccount[] {
  return accounts.map((a) => (a.userId === userId ? { ...a, name } : a));
}

function applyName(ctx: StoreContext, userId: string, name: string): void {
  const now = ctx.getState();
  const cur = now.current;
  ctx.setState({
    accounts: withName(now.accounts, userId, name),
    current: cur !== null && cur.user.userId === userId ? { index: cur.index, user: { ...cur.user, name } } : cur,
  });
}

async function runRename(ctx: StoreContext, name: string): Promise<void> {
  const active = ctx.getState().current;
  if (active === null) throw new Error("Not signed in");
  const { userId } = active.user;
  const previous = active.user.name;
  applyName(ctx, userId, name);
  try {
    const res = await ctx.apiClient.updateName(active.index, userId, name);
    applyName(ctx, userId, res.user.name);
  } catch (err) {
    applyName(ctx, userId, previous);
    throw err;
  }
}

function patchWorkspace(ctx: StoreContext, updated: WorkspaceSummary): void {
  const { workspace, workspaces } = ctx.getState();
  ctx.setState({
    workspaces: workspaces.map((w) => (w.id === updated.id ? updated : w)),
    workspace:
      workspace !== null && workspace.workspace.id === updated.id ? { ...workspace, workspace: updated } : workspace,
  });
}

async function refreshWorkspace(ctx: StoreContext, workspaceId: string): Promise<void> {
  const { current, workspace } = ctx.getState();
  if (current === null || workspace?.workspace.id !== workspaceId) return;
  const read = (ctx.workspaceReads.get(workspaceId) ?? 0) + 1;
  ctx.workspaceReads.set(workspaceId, read);
  try {
    const fresh = await ctx.apiClient.getWorkspace(current.index, current.user.userId, workspace.workspace.id);
    if (ctx.workspaceReads.get(workspaceId) !== read) return;
    if (ctx.getState().current?.user.userId === current.user.userId) patchWorkspace(ctx, fresh.workspace);
  } catch {
    // The old name stays until the next load; losing access is handled by the socket's reset.
  }
}

function workspaceLost(ctx: StoreContext, userId: UserId, workspaceId: string): void {
  const { current, workspace, workspaces } = ctx.getState();
  if (current?.user.userId !== userId) return;
  const isOpen = workspace?.workspace.id === workspaceId;
  ctx.setState({
    workspaces: workspaces.filter((w) => w.id !== workspaceId),
    ...(isOpen ? { workspace: null, status: "not-found" as const } : {}),
  });
}

export function createAccountStore(deps: { api?: AccountApi; watchSession?: boolean } = {}): AccountStore {
  const apiClient = deps.api ?? accountApi;
  let state: AccountState = INITIAL_STATE;
  const listeners = new Set<() => void>();

  const ctx: StoreContext = {
    apiClient,
    workspaceReads: new Map(),
    inFlightLastWorkspace: new Map(),
    getState: () => state,
    setState: (patch) => {
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const session: SessionContext = { ...ctx, reboot: () => runBoot(ctx) };
  if (deps.watchSession === true) watchSession(session);
  // The request in flight, shared by every caller that asks before it settles.
  let metaLoad: Promise<void> | undefined;

  return {
    getState: ctx.getState,
    subscribe: ctx.subscribe,
    actions: {
      boot: () => runBoot(ctx),
      loadMeta: () => {
        if (state.meta !== null) return Promise.resolve();
        metaLoad ??= apiClient
          .getMeta()
          .then((meta) => ctx.setState({ meta }))
          .finally(() => {
            metaLoad = undefined;
          });
        return metaLoad;
      },
      signInTest: (email, name) => runSignInTest(ctx, email, name),
      signInGoogle: async (next) => (await apiClient.googleSignIn(next)).url,
      createAppCode: async (account, request) =>
        (await apiClient.createAppCode(account.index, account.userId, request)).url,
      finishGoogle: (input) => runFinishGoogle(ctx, input),
      enterWorkspace: (index, slug) => runEnterWorkspace(ctx, index, slug),
      signOut: () => runSignOut(ctx),
      rename: (name) => runRename(ctx, name),
      patchWorkspace: (updated) => patchWorkspace(ctx, updated),
      refreshWorkspace: (workspaceId) => refreshWorkspace(ctx, workspaceId),
      workspaceLost: (userId, workspaceId) => workspaceLost(ctx, userId, workspaceId),
      handleSignedOut: (userId) => runSignedOut(session, userId),
    },
  };
}

export const accountStore = createAccountStore({ watchSession: typeof WebSocket !== "undefined" });
export const accountActions = accountStore.actions;
onSignedOut((userId) => void accountActions.handleSignedOut(userId));
