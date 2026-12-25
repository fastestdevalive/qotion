import {
  type AppSignInCodeRequest,
  AppSignInCodeResponse,
  type DeviceAccount,
  GoogleSignInResponse,
  LastWorkspaceResponse,
  Meta,
  MeResponse,
  TestSignInResponse,
  WorkspaceDetail,
  type UserId,
  type WorkspaceId,
  WorkspacesResponse,
  type WorkspaceSummary,
} from "@tn/core/contracts";
import { api, type ResponseSchema } from "../../common/api/index.ts";

const EmptyResponse: ResponseSchema<void> = {
  parse: () => undefined,
};

export interface AccountApi {
  getMeta(): Promise<Meta>;
  listAccounts(): Promise<readonly DeviceAccount[]>;
  testSignIn(email: string, name: string): Promise<TestSignInResponse>;
  googleSignIn(next: string): Promise<GoogleSignInResponse>;
  /** The link that reopens the phone app signed in as this account. */
  createAppCode(index: number, userId: UserId, request: AppSignInCodeRequest): Promise<AppSignInCodeResponse>;
  /** `userId` is the account the UI shows at `index`: a shifted index fails and moves, it never acts as another user (S1). */
  signOut(index: number, userId: UserId): Promise<void>;
  listWorkspaces(index: number, userId: UserId): Promise<readonly WorkspaceSummary[]>;
  listWorkspacesWithLast?(index: number, userId: UserId): Promise<WorkspacesResponse>;
  setLastWorkspace?(index: number, userId: UserId, workspaceId: WorkspaceId): Promise<void>;
  getWorkspace(index: number, userId: UserId, workspaceId: WorkspaceId): Promise<WorkspaceDetail>;
  updateName(index: number, userId: UserId, name: string): Promise<MeResponse>;
}

export function getMeta(): Promise<Meta> {
  return api().client.getUnpinned("/api/v1/meta", Meta);
}

export function listAccounts(): Promise<readonly DeviceAccount[]> {
  return api().accounts.refresh();
}

export function testSignIn(email: string, name: string): Promise<TestSignInResponse> {
  return api().client.sendUnpinned("POST", "/api/test/sign-in", { email, name }, TestSignInResponse);
}

export function googleSignIn(next: string): Promise<GoogleSignInResponse> {
  return api().client.sendUnpinned("POST", "/api/v1/accounts/google", { next }, GoogleSignInResponse);
}

export function createAppCode(index: number, userId: UserId, request: AppSignInCodeRequest): Promise<AppSignInCodeResponse> {
  return api().client.send("POST", "/api/v1/me/app-sign-in", request, AppSignInCodeResponse, { account: index, userId });
}

export function signOut(index: number, userId: UserId): Promise<void> {
  return api().client.send("POST", "/api/v1/me/sign-out", undefined, EmptyResponse, { account: index, userId });
}

export async function listWorkspaces(index: number, userId: UserId): Promise<readonly WorkspaceSummary[]> {
  const res = await api().client.get("/api/v1/workspaces", WorkspacesResponse, { account: index, userId });
  return res.workspaces;
}

export function listWorkspacesWithLast(index: number, userId: UserId): Promise<WorkspacesResponse> {
  return api().client.get("/api/v1/workspaces", WorkspacesResponse, { account: index, userId });
}

export async function setLastWorkspace(index: number, userId: UserId, workspaceId: WorkspaceId): Promise<void> {
  await api().client.send("PUT", "/api/v1/me/last-workspace", { workspaceId }, LastWorkspaceResponse, {
    account: index,
    userId,
  });
}

export function getWorkspace(index: number, userId: UserId, workspaceId: WorkspaceId): Promise<WorkspaceDetail> {
  return api().client.get(`/api/v1/workspaces/${workspaceId}`, WorkspaceDetail, { account: index, userId });
}

export function updateName(index: number, userId: UserId, name: string): Promise<MeResponse> {
  return api().client.send("PATCH", "/api/v1/me", { name }, MeResponse, { account: index, userId });
}

export const accountApi: AccountApi = {
  getMeta,
  listAccounts,
  testSignIn,
  googleSignIn,
  createAppCode,
  signOut,
  listWorkspaces,
  listWorkspacesWithLast,
  setLastWorkspace,
  getWorkspace,
  updateName,
};
