import type { UserId } from "@tn/core/contracts";
import type { Db } from "../db/client.ts";
import { purgeWorkspaceActivity } from "../db/purge-workspace.ts";
import { runInTx } from "../db/tx.ts";
import type { BlobStore } from "../infra/blob/port.ts";
import { purgePagesComments, purgeWorkspaceComments } from "../modules/comments/index.ts";
import { listTeamPageIds, purgeTeamContent, purgeWorkspaceContent } from "../modules/content/index.ts";
import { collectAndPurgePagesFileRows, collectAndPurgeWorkspaceFileRows, deleteFileBlobs } from "../modules/files/index.ts";
import { assertCanDeleteAdminUser, deleteUserIdentityRows, findFallbackUserId } from "../modules/identity/index.ts";
import { purgeUserNotifications, purgeWorkspaceNotifications } from "../modules/notifications/index.ts";
import {
  assertNotLastSharedOwner,
  deleteTeamRow,
  deleteWorkspaceRowForce,
  listUserPersonalWorkspaces,
  listUserPrivateTeams,
  purgeUserWorkspaceMemberships,
} from "../modules/workspaces/index.ts";

async function purgePersonalWorkspacesTx(orm: Db["orm"], userId: UserId): Promise<string[]> {
  const blobKeys: string[] = [];
  const personalWorkspaces = await listUserPersonalWorkspaces({ orm }, userId);
  for (const wsId of personalWorkspaces) {
    await purgeWorkspaceNotifications({ orm }, wsId);
    await purgeWorkspaceComments({ orm }, wsId);
    await purgeWorkspaceContent({ orm }, wsId);
    blobKeys.push(...(await collectAndPurgeWorkspaceFileRows({ orm }, wsId)));
    await purgeWorkspaceActivity({ orm }, wsId);
    await deleteWorkspaceRowForce({ orm }, wsId);
  }
  return blobKeys;
}

async function purgePrivateTeamsTx(orm: Db["orm"], userId: UserId): Promise<string[]> {
  const blobKeys: string[] = [];
  const privateTeams = await listUserPrivateTeams({ orm }, userId);
  for (const teamId of privateTeams) {
    const pageIds = await listTeamPageIds({ orm }, teamId);
    await purgePagesComments({ orm }, pageIds);
    blobKeys.push(...(await collectAndPurgePagesFileRows({ orm }, pageIds)));
    await purgeTeamContent({ orm }, teamId);
    await deleteTeamRow({ orm }, teamId);
  }
  return blobKeys;
}

/**
 * Deletes a user atomically in a single transaction holding the admin advisory lock:
 * - Guards against deleting the last active admin or last owner of a shared workspace.
 * - Purges the user's personal workspaces (pages, files, comments, notifications).
 * - Permanently deletes the user's Private teams, private pages, and private files in shared workspaces.
 * - Removes remaining user-owned rows, reassigns shared workspace/team `createdBy`, and deletes the user.
 * - Deletes collected blobs after commit and returns revoked session IDs for `onSessionRevoked` fan-out.
 */
export async function prepareUserDeletion(db: Db, blob: BlobStore, userId: UserId): Promise<string[]> {
  const { blobKeys, sessionIds } = await runInTx(db.pool, async (tx) => {
    await assertCanDeleteAdminUser({ orm: tx.orm }, userId);
    await assertNotLastSharedOwner({ orm: tx.orm }, userId);
    const wsBlobKeys = await purgePersonalWorkspacesTx(tx.orm, userId);
    const teamBlobKeys = await purgePrivateTeamsTx(tx.orm, userId);
    const fallbackUserId = await findFallbackUserId({ orm: tx.orm }, userId);
    await purgeUserNotifications({ orm: tx.orm }, userId);
    await purgeUserWorkspaceMemberships({ orm: tx.orm }, userId, fallbackUserId);
    const deletedSessionIds = await deleteUserIdentityRows({ orm: tx.orm }, userId);
    return { blobKeys: [...wsBlobKeys, ...teamBlobKeys], sessionIds: deletedSessionIds };
  });
  await deleteFileBlobs(blob, blobKeys);
  return sessionIds;
}
