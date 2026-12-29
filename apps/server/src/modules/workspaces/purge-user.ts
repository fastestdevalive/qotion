import { TeamId, WorkspaceId, type UserId } from "@tn/core/contracts";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import { apiTokens, mcpGrants, teamJoinRequests, teamMembers, teams, userPrefs, workspaceMembers, workspaces } from "./tables.ts";

/** Throws `LAST_OWNER` if `userId` is the sole owner of any active shared workspace. */
export async function assertNotLastSharedOwner(db: Pick<Db, "orm">, userId: UserId): Promise<void> {
  const owned = await db.orm
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.kind, "shared"),
        isNull(workspaces.deletedAt),
        sql`EXISTS (SELECT 1 FROM ${workspaceMembers} wm WHERE wm.workspace_id = ${workspaces.id} AND wm.user_id = ${userId} AND wm.role = 'owner')`,
        sql`NOT EXISTS (SELECT 1 FROM ${workspaceMembers} wm2 WHERE wm2.workspace_id = ${workspaces.id} AND wm2.user_id <> ${userId} AND wm2.role = 'owner')`,
      ),
    )
    .limit(1);
  if (owned.length > 0) {
    throw new AppError("LAST_OWNER", "Transfer ownership of shared workspaces before deleting this user");
  }
}

export async function listUserPersonalWorkspaces(db: Pick<Db, "orm">, userId: UserId): Promise<WorkspaceId[]> {
  const rows = await db.orm
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.createdBy, userId), eq(workspaces.kind, "personal")));
  return rows.map((r) => WorkspaceId.parse(r.id));
}

/** Lists every Private team owned by `userId` inside shared workspaces so its notes are permanently deleted. */
export async function listUserPrivateTeams(db: Pick<Db, "orm">, userId: UserId): Promise<TeamId[]> {
  const rows = await db.orm
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.ownerUserId, userId), eq(teams.kind, "personal")));
  return rows.map((r) => TeamId.parse(r.id));
}

/** Deletes a workspace row unconditionally (unlike `deleteWorkspaceRow`, which requires `deleted_at IS NOT NULL`). */
export async function deleteWorkspaceRowForce(db: Pick<Db, "orm">, workspaceId: WorkspaceId): Promise<void> {
  await db.orm.delete(workspaces).where(eq(workspaces.id, workspaceId));
}

export async function deleteTeamRow(db: Pick<Db, "orm">, teamId: TeamId): Promise<void> {
  await db.orm.delete(teams).where(eq(teams.id, teamId));
}

/** Removes all workspace-module rows owned by `userId` and reassigns shared workspace/team `createdBy`. */
export async function purgeUserWorkspaceMemberships(
  db: Pick<Db, "orm">,
  userId: UserId,
  fallbackUserId: UserId | null,
): Promise<void> {
  await db.orm.delete(apiTokens).where(eq(apiTokens.userId, userId));
  await db.orm.delete(mcpGrants).where(eq(mcpGrants.userId, userId));
  await db.orm.delete(userPrefs).where(eq(userPrefs.userId, userId));
  await db.orm.delete(teamMembers).where(eq(teamMembers.userId, userId));
  await db.orm.delete(teamJoinRequests).where(eq(teamJoinRequests.userId, userId));
  await db.orm.delete(workspaceMembers).where(eq(workspaceMembers.userId, userId));
  if (fallbackUserId !== null) {
    await db.orm
      .update(workspaces)
      .set({ createdBy: fallbackUserId })
      .where(and(eq(workspaces.createdBy, userId), eq(workspaces.kind, "shared")));
    await db.orm
      .update(teams)
      .set({ createdBy: fallbackUserId })
      .where(and(eq(teams.createdBy, userId), ne(teams.kind, "personal")));
  }
}

/** Revokes all PATs and MCP grants for a banned user so they immediately lose MCP access. */
export async function revokeUserMcpCredentials(db: Pick<Db, "orm">, userId: UserId): Promise<void> {
  const now = new Date();
  await db.orm
    .update(apiTokens)
    .set({ revokedAt: now })
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
  await db.orm
    .update(mcpGrants)
    .set({ revokedAt: now })
    .where(and(eq(mcpGrants.userId, userId), isNull(mcpGrants.revokedAt)));
}
