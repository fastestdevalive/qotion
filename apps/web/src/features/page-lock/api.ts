import {
  LockPageResponse,
  LockRevisionResponse,
  PageLockSource,
  PageLockState,
  PageResponse,
  type ChangeLockKeyInput,
  type LockPageInput,
  type PageId,
  type RemovePageLockInput,
  type SaveLockedBodyInput,
  type UserId,
  type WorkspaceId,
} from "@tn/core/contracts";
import { api, type SendOptions } from "../../common/api/index.ts";
import { randomUuid } from "../../common/id/randomUuid.ts";

export interface LockRef {
  account: number;
  userId: UserId;
  workspaceId: WorkspaceId;
  pageId: PageId;
}

export interface PageLockApi {
  get(ref: LockRef): Promise<PageLockState>;
  source(ref: LockRef): Promise<PageLockSource>;
  lock(ref: LockRef, input: LockPageInput): Promise<LockPageResponse>;
  saveBody(ref: LockRef, input: SaveLockedBodyInput): Promise<LockRevisionResponse>;
  changeKey(ref: LockRef, input: ChangeLockKeyInput): Promise<LockRevisionResponse>;
  remove(ref: LockRef, input: RemovePageLockInput): Promise<PageResponse>;
}

const lockPath = ({ workspaceId, pageId }: LockRef): string => `/api/v1/workspaces/${workspaceId}/pages/${pageId}/lock`;

const sending = ({ account, userId }: LockRef): SendOptions => ({ account, userId, clientMutationId: randomUuid() });

// Straight to the client: a write of a locked page is never queued on the device
export const pageLockApi: PageLockApi = {
  get: (ref) => api().client.get(lockPath(ref), PageLockState, { account: ref.account, userId: ref.userId, fresh: true }),
  source: (ref) => api().client.get(`${lockPath(ref)}/source`, PageLockSource, { account: ref.account, userId: ref.userId, fresh: true }),
  lock: (ref, input) => api().client.send("POST", lockPath(ref), input, LockPageResponse, sending(ref)),
  saveBody: (ref, input) => api().client.send("PUT", `${lockPath(ref)}/body`, input, LockRevisionResponse, sending(ref)),
  changeKey: (ref, input) => api().client.send("PUT", `${lockPath(ref)}/key`, input, LockRevisionResponse, sending(ref)),
  remove: (ref, input) => api().client.send("POST", `${lockPath(ref)}/remove`, input, PageResponse, sending(ref)),
};
