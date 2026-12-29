import type { UserId } from "@tn/core/contracts";
import type { Db } from "../db/client.ts";
import { purgeWorkspaceActivity } from "../db/purge-workspace.ts";
import { runInTx } from "../db/tx.ts";
import type { BlobStore } from "../infra/blob/port.ts";
import { purgePagesComments, purgeWorkspaceComments } from "../modules/comments/index.ts";
import { listTeamPageIds, purgeTeamContent, purgeWorkspaceContent } from "../modules/content/index.ts";
import { purgeWorkspaceFiles } from "../modules/files/index.ts";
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

/**
 * Deletes a user safely by orchestrating each module's own purge helpers (no cross-module raw SQL):
 * - Guards against deleting the last active admin or last owner of a shared workspace.
 * - Purges the user's personal workspaces (including pages, files/blobs, comments, notifications).
 * - Permanently deletes the user's Private teams and private pages in shared workspaces (never exposing them).
 * - Removes remaining user-owned rows, reassigns shared workspace/team `createdBy`, and deletes the user.
 */
export async function prepareUserDeletion(db: Db, blob: BlobStore, userId: UserId): Promise<void> {
  await runInTx(db.pool, async (tx) => {
    await assertCanDeleteAdminUser({ orm: tx.orm }, userId);
    await assertNotLastSharedOwner({ orm: tx.orm }, userId);
  });

  const personalWorkspaces = await listUserPersonalWorkspaces({ orm: db.orm }, userId);
  for (const wsId of personalWorkspaces) {
    await runInTx(db.pool, (tx) => purgeWorkspaceNotifications({ orm: tx.orm }, wsId));
    await runInTx(db.pool, (tx) => purgeWorkspaceComments({ orm: tx.orm }, wsId));
    await runInTx(db.pool, (tx) => purgeWorkspaceContent({ orm: tx.orm }, wsId));
    await runInTx(db.pool, (tx) => purgeWorkspaceFiles({ db: { orm: tx.orm }, blob }, wsId));
    await runInTx(db.pool, (tx) => purgeWorkspaceActivity({ orm: tx.orm }, wsId));
    await deleteWorkspaceRowForce({ orm: db.orm }, wsId);
  }

  const privateTeams = await listUserPrivateTeams({ orm: db.orm }, userId);
  for (const teamId of privateTeams) {
    await runInTx(db.pool, async (tx) => {
      const pageIds = await listTeamPageIds({ orm: tx.orm }, teamId);
      await purgePagesComments({ orm: tx.orm }, pageIds);
      await purgeTeamContent({ orm: tx.orm }, teamId);
      await deleteTeamRow({ orm: tx.orm }, teamId);
    });
  }

  await runInTx(db.pool, async (tx) => {
    await assertCanDeleteAdminUser({ orm: tx.orm }, userId);
    await assertNotLastSharedOwner({ orm: tx.orm }, userId);
    const fallbackUserId = await findFallbackUserId({ orm: tx.orm }, userId);
    await purgeUserNotifications({ orm: tx.orm }, userId);
    await purgeUserWorkspaceMemberships({ orm: tx.orm }, userId, fallbackUserId);
    await deleteUserIdentityRows({ orm: tx.orm }, userId);
  });
}
