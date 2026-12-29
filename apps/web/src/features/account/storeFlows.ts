import type {
  DeviceAccount,
  Meta,
  UserId,
  WorkspaceDetail,
  WorkspaceId,
  WorkspacesResponse,
  WorkspaceSummary,
} from "@tn/core/contracts";
import { ApiError } from "../../common/api/index.ts";
import { wipeUser } from "../../common/offline/wipe.ts";
import type { AccountApi } from "./api.ts";
import {
  chooseLandingSlug,
  clearCachedLastWorkspace,
  findPersonalSlug,
  readCachedLastWorkspace,
  writeCachedLastWorkspace,
} from "./lastWorkspaceCache.ts";
import { landingAfterSignIn } from "./next.ts";

export type AccountStatus = "idle" | "loading" | "signed-out" | "ready" | "not-found" | "error";

export interface AccountState {
  meta: Meta | null;
  accounts: readonly DeviceAccount[];
  current: { index: number; user: DeviceAccount } | null;
  workspaces: readonly WorkspaceSummary[];
  lastWorkspaceId: WorkspaceId | null;
  workspace: WorkspaceDetail | null;
  status: AccountStatus;
  error: string | null;
}

export interface SignInTestResult {
  accountIndex: number;
  created: boolean;
  personalSlug: string;
  landingSlug?: string;
}

export interface StoreContext {
  apiClient: AccountApi;
  getState: () => AccountState;
  setState: (patch: Partial<AccountState>) => void;
  subscribe: (listener: () => void) => () => void;
  /** Latest `getWorkspace` re-read per workspace id; older responses are stale. */
  workspaceReads: Map<string, number>;
  /** In-flight `setLastWorkspace` per user id to deduplicate concurrent writes. */
  inFlightLastWorkspace: Map<UserId, WorkspaceId>;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "Unexpected error";
}

async function fetchWorkspaces(apiClient: AccountApi, index: number, userId: UserId): Promise<WorkspacesResponse> {
  if (apiClient.listWorkspacesWithLast !== undefined) {
    return apiClient.listWorkspacesWithLast(index, userId);
  }
  const workspaces = await apiClient.listWorkspaces(index, userId);
  return { workspaces: [...workspaces], lastWorkspaceId: null };
}

function syncLastWorkspace(
  ctx: StoreContext,
  input: { index: number; userId: UserId; targetId: WorkspaceId; serverLastWorkspaceId: WorkspaceId | null },
): void {
  const { index, userId, targetId, serverLastWorkspaceId } = input;
  const needsSync = targetId !== serverLastWorkspaceId;
  writeCachedLastWorkspace(userId, targetId, needsSync);
  if (!needsSync || ctx.apiClient.setLastWorkspace === undefined) return;
  if (ctx.inFlightLastWorkspace.get(userId) === targetId) return;
  ctx.inFlightLastWorkspace.set(userId, targetId);
  void ctx.apiClient
    .setLastWorkspace(index, userId, targetId)
    .then(
      () => {
        if (readCachedLastWorkspace(userId)?.workspaceId === targetId) {
          writeCachedLastWorkspace(userId, targetId, false);
        }
      },
      () => undefined,
    )
    .finally(() => {
      if (ctx.inFlightLastWorkspace.get(userId) === targetId) {
        ctx.inFlightLastWorkspace.delete(userId);
      }
    });
}

export async function runRefreshAccounts(ctx: StoreContext): Promise<void> {
  const accounts = await ctx.apiClient.listAccounts();
  const prev = ctx.getState().current;
  if (prev === null) {
    ctx.setState({ accounts });
    return;
  }
  const match = accounts.find((a) => a.userId === prev.user.userId);
  if (match === undefined) {
    ctx.setState({ accounts, current: null, workspaces: [], lastWorkspaceId: null, workspace: null, status: "signed-out" });
    return;
  }
  ctx.setState({ accounts, current: { index: match.index, user: match } });
}

export async function runBoot(ctx: StoreContext): Promise<void> {
  // The loaded workspace belongs to the account shown before: never keep it across a boot.
  ctx.setState({ status: "loading", error: null, workspace: null });
  try {
    const [meta, accounts] = await Promise.all([ctx.apiClient.getMeta(), ctx.apiClient.listAccounts()]);
    const first = accounts[0];
    if (first === undefined) {
      ctx.setState({
        meta,
        accounts: [],
        current: null,
        workspaces: [],
        lastWorkspaceId: null,
        workspace: null,
        status: "signed-out",
      });
      return;
    }
    const { workspaces, lastWorkspaceId = null } = await fetchWorkspaces(ctx.apiClient, first.index, first.userId);
    ctx.setState({
      meta,
      accounts,
      current: { index: first.index, user: first },
      workspaces,
      lastWorkspaceId,
      status: "ready",
    });
  } catch (err) {
    ctx.setState({ status: "error", error: errorMessage(err) });
  }
}

export async function runSignInTest(ctx: StoreContext, email: string, name: string): Promise<SignInTestResult> {
  const res = await ctx.apiClient.testSignIn(email, name);
  const accounts = await ctx.apiClient.listAccounts();
  const user = accounts.find((a) => a.index === res.accountIndex) ?? null;
  const { workspaces, lastWorkspaceId = null } = await fetchWorkspaces(ctx.apiClient, res.accountIndex, res.userId);
  ctx.setState({
    accounts,
    current: user !== null ? { index: res.accountIndex, user } : null,
    workspaces,
    lastWorkspaceId,
    workspace: null,
    status: "ready",
    error: null,
  });
  const personalSlug = findPersonalSlug(workspaces);
  const landingSlug = chooseLandingSlug({
    workspaces,
    serverLastWorkspaceId: lastWorkspaceId,
    cached: readCachedLastWorkspace(res.userId),
  });
  return { accountIndex: res.accountIndex, created: res.created, personalSlug, landingSlug };
}

export async function runFinishSignIn(
  ctx: StoreContext,
  input: { next: string | null; isNew: boolean },
): Promise<string | null> {
  ctx.setState({ status: "loading", error: null });
  try {
    const accounts = await ctx.apiClient.listAccounts();
    const newest = accounts.at(-1);
    if (newest === undefined) {
      ctx.setState({
        accounts: [],
        current: null,
        workspaces: [],
        lastWorkspaceId: null,
        workspace: null,
        status: "signed-out",
      });
      return null;
    }
    const { workspaces, lastWorkspaceId = null } = await fetchWorkspaces(ctx.apiClient, newest.index, newest.userId);
    ctx.setState({
      accounts,
      current: { index: newest.index, user: newest },
      workspaces,
      lastWorkspaceId,
      workspace: null,
      status: "ready",
    });
    const personalSlug = findPersonalSlug(workspaces);
    const landingSlug = chooseLandingSlug({
      workspaces,
      serverLastWorkspaceId: lastWorkspaceId,
      cached: readCachedLastWorkspace(newest.userId),
    });
    return landingAfterSignIn({
      next: input.next,
      created: input.isNew,
      accountIndex: newest.index,
      personalSlug,
      landingSlug,
    });
  } catch (err) {
    ctx.setState({ status: "error", error: errorMessage(err) });
    return null;
  }
}

export async function runEnterWorkspace(ctx: StoreContext, index: number, slug: string): Promise<void> {
  ctx.setState({ status: "loading", error: null });
  try {
    // Always the directory's current answer, never the store's copy: an index shifts when another tab signs an
    // account in or out, and the identity shown must be the one every request below is pinned to (S1).
    const accounts = await ctx.apiClient.listAccounts();
    const user = accounts.find((a) => a.index === index);
    if (user === undefined) {
      ctx.setState({
        accounts,
        current: null,
        workspaces: [],
        lastWorkspaceId: null,
        workspace: null,
        status: "signed-out",
      });
      return;
    }
    const { workspaces, lastWorkspaceId = null } = await fetchWorkspaces(ctx.apiClient, index, user.userId);
    const target = workspaces.find((w) => w.slug === slug);
    if (target === undefined) {
      ctx.setState({
        accounts,
        current: { index, user },
        workspaces,
        lastWorkspaceId,
        workspace: null,
        status: "not-found",
      });
      return;
    }
    const workspace = await ctx.apiClient.getWorkspace(index, user.userId, target.id);
    ctx.setState({
      accounts,
      current: { index, user },
      workspaces,
      lastWorkspaceId: target.id,
      workspace,
      status: "ready",
    });
    syncLastWorkspace(ctx, { index, userId: user.userId, targetId: target.id, serverLastWorkspaceId: lastWorkspaceId });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      ctx.setState({ workspace: null, status: "not-found" });
      return;
    }
    ctx.setState({ status: "error", error: errorMessage(err) });
  }
}

export async function runSignOut(ctx: StoreContext): Promise<void> {
  const active = ctx.getState().current;
  if (active === null) return;
  await ctx.apiClient.signOut(active.index, active.user.userId);
  clearCachedLastWorkspace(active.user.userId);
  ctx.inFlightLastWorkspace.delete(active.user.userId);
  await wipeUser(active.user.userId);
  const accounts = await ctx.apiClient.listAccounts();
  ctx.setState({
    accounts,
    current: null,
    workspaces: [],
    lastWorkspaceId: null,
    workspace: null,
    status: "signed-out",
    error: null,
  });
}
