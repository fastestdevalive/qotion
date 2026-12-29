import { UserId } from "@tn/core/contracts";
import { asc, desc, eq, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import { isUserBanned, normalizeRole } from "../../infra/auth/session.ts";
import { oauthAccessToken, oauthConsent, oauthRefreshToken, session, user } from "./tables.ts";

const ADMIN_LOCK_ID = 71001;

/** Locks admin mutations and ensures `userId` exists and is not the last active admin. */
export async function assertCanDeleteAdminUser(db: Pick<Db, "orm">, userId: UserId): Promise<void> {
  await db.orm.execute(sql`SELECT pg_advisory_xact_lock(${ADMIN_LOCK_ID})`);
  const [target] = await db.orm
    .select({ role: user.role, banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!target) throw new AppError("NOT_FOUND");
  if (normalizeRole(target.role) === "admin" && !isUserBanned(target)) {
    const admins = await db.orm
      .select({ id: user.id, banned: user.banned, banExpires: user.banExpires })
      .from(user)
      .where(eq(user.role, "admin"));
    const activeCount = admins.filter((a) => !isUserBanned(a)).length;
    if (activeCount <= 1) {
      throw new AppError("LAST_ADMIN", "Cannot delete the last remaining admin");
    }
  }
}

/** Finds another user (preferring an admin) to inherit `created_by` on shared workspaces/teams. */
export async function findFallbackUserId(db: Pick<Db, "orm">, excludeUserId: UserId): Promise<UserId | null> {
  const [row] = await db.orm
    .select({ id: user.id })
    .from(user)
    .where(ne(user.id, excludeUserId))
    .orderBy(desc(sql`${user.role} = 'admin'`), asc(user.createdAt))
    .limit(1);
  return row ? UserId.parse(row.id) : null;
}

/** Deletes OAuth tokens/consents, sessions, and finally the user row. Returns deleted session IDs. */
export async function deleteUserIdentityRows(db: Pick<Db, "orm">, userId: UserId): Promise<string[]> {
  await db.orm.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId));
  await db.orm.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId));
  await db.orm.delete(oauthConsent).where(eq(oauthConsent.userId, userId));
  const sessions = await db.orm.delete(session).where(eq(session.userId, userId)).returning({ id: session.id });
  const deleted = await db.orm.delete(user).where(eq(user.id, userId)).returning({ id: user.id });
  if (deleted.length === 0) throw new AppError("NOT_FOUND");
  return sessions.map((s) => s.id);
}
