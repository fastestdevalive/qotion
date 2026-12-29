import { UserId, type UserRole } from "@tn/core/contracts";
import { desc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import { oauthAccessToken, oauthRefreshToken, session as sessionTable, user as userTable } from "../../modules/identity/tables.ts";
import { isRecord } from "./auth-helpers.ts";
import type { AdminUserRecord } from "./port.ts";
import { isUserBanned, normalizeRole } from "./session.ts";

export interface AdminUserOps {
  adminListUsers(): Promise<AdminUserRecord[]>;
  adminCreateUser(body: { name: string; email: string; password: string; role: UserRole }): Promise<AdminUserRecord>;
  adminSetRole(userId: UserId, role: UserRole): Promise<AdminUserRecord>;
  adminBanUser(userId: UserId, reason?: string): Promise<AdminUserRecord>;
  adminUnbanUser(userId: UserId): Promise<AdminUserRecord>;
  adminRevokeUserSessions(userId: UserId): Promise<void>;
  adminDeleteUser(userId: UserId): Promise<void>;
  isUserBanned(userId: UserId): Promise<boolean>;
}

const adminUserColumns = {
  id: userTable.id, name: userTable.name, email: userTable.email, image: userTable.image,
  role: userTable.role, twoFactorEnabled: userTable.twoFactorEnabled, banned: userTable.banned,
  banReason: userTable.banReason, banExpires: userTable.banExpires, createdAt: userTable.createdAt,
};

type RawAdminRow = {
  id: string; name: string; email: string; image: string | null; role: string;
  twoFactorEnabled: boolean | null; banned: boolean | null; banReason: string | null;
  banExpires: Date | null; createdAt: Date;
};

function toAdminUser(row: RawAdminRow): AdminUserRecord {
  return {
    id: UserId.parse(row.id), name: row.name, email: row.email, image: row.image,
    role: normalizeRole(row.role), twoFactorEnabled: row.twoFactorEnabled === true,
    banned: row.banned === true, banReason: row.banReason,
    banExpires: row.banExpires ? row.banExpires.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface AdminOpsDeps {
  db: Pick<Db, "orm">;
  runAsAdmin<T>(fn: () => Promise<T>): Promise<T>;
  onSessionRevoked(e: { userId: UserId; sessionId: string }): Promise<void>;
  signUpWithPassword(body: { name: string; email: string; password: string }): Promise<string>;
}

const ADMIN_LOCK_ID = 71001;

async function countActiveAdmins(tx: Pick<Db, "orm">): Promise<number> {
  const rows = await tx.orm
    .select({ id: userTable.id, banned: userTable.banned, banExpires: userTable.banExpires })
    .from(userTable)
    .where(eq(userTable.role, "admin"));
  return rows.filter((r) => !isUserBanned(r)).length;
}

async function deleteSessionsAndNotify(deps: AdminOpsDeps, userId: UserId): Promise<void> {
  const rows = await deps.db.orm.delete(sessionTable).where(eq(sessionTable.userId, userId)).returning({ id: sessionTable.id });
  for (const row of rows) await deps.onSessionRevoked({ userId, sessionId: row.id });
}

async function setRoleImpl(db: Pick<Db, "orm">, userId: UserId, role: UserRole): Promise<AdminUserRecord> {
  return db.orm.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ADMIN_LOCK_ID})`);
    const [target] = await tx.select(adminUserColumns).from(userTable).where(eq(userTable.id, userId)).limit(1);
    if (!target) throw new AppError("NOT_FOUND");
    if (normalizeRole(target.role) === "admin" && !isUserBanned(target) && role !== "admin" && (await countActiveAdmins({ orm: tx })) <= 1) {
      throw new AppError("LAST_ADMIN", "Cannot demote the last remaining admin");
    }
    const [updated] = await tx.update(userTable).set({ role }).where(eq(userTable.id, userId)).returning(adminUserColumns);
    if (!updated) throw new AppError("NOT_FOUND");
    return toAdminUser(updated);
  });
}

async function banUserImpl(deps: AdminOpsDeps, userId: UserId, reason?: string): Promise<AdminUserRecord> {
  const result = await deps.db.orm.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ADMIN_LOCK_ID})`);
    const [target] = await tx.select(adminUserColumns).from(userTable).where(eq(userTable.id, userId)).limit(1);
    if (!target) throw new AppError("NOT_FOUND");
    if (normalizeRole(target.role) === "admin" && !isUserBanned(target) && (await countActiveAdmins({ orm: tx })) <= 1) {
      throw new AppError("LAST_ADMIN", "Cannot ban the last remaining admin");
    }
    const [updated] = await tx
      .update(userTable)
      .set({ banned: true, banReason: reason ?? null, banExpires: null })
      .where(eq(userTable.id, userId))
      .returning(adminUserColumns);
    if (!updated) throw new AppError("NOT_FOUND");
    await tx.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId));
    await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId));
    return toAdminUser(updated);
  });
  await deleteSessionsAndNotify(deps, userId);
  return result;
}

async function deleteUserImpl(deps: AdminOpsDeps, userId: UserId): Promise<void> {
  const deletedSessions = await deps.db.orm.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ADMIN_LOCK_ID})`);
    const [target] = await tx.select(adminUserColumns).from(userTable).where(eq(userTable.id, userId)).limit(1);
    if (!target) throw new AppError("NOT_FOUND");
    if (normalizeRole(target.role) === "admin" && !isUserBanned(target) && (await countActiveAdmins({ orm: tx })) <= 1) {
      throw new AppError("LAST_ADMIN", "Cannot delete the last remaining admin");
    }
    const sessions = await tx.delete(sessionTable).where(eq(sessionTable.userId, userId)).returning({ id: sessionTable.id });
    const deleted = await tx.delete(userTable).where(eq(userTable.id, userId)).returning({ id: userTable.id });
    if (deleted.length === 0) throw new AppError("NOT_FOUND");
    return sessions;
  });
  for (const s of deletedSessions) await deps.onSessionRevoked({ userId, sessionId: s.id });
}

export async function isBannedById(orm: Pick<Db, "orm">["orm"], userId: string): Promise<boolean> {
  const [row] = await orm
    .select({ banned: userTable.banned, banExpires: userTable.banExpires })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);
  return row !== undefined && isUserBanned(row);
}

export function createAdminUserOps(deps: AdminOpsDeps): AdminUserOps {
  const { db } = deps;
  return {
    async adminListUsers() {
      return (await db.orm.select(adminUserColumns).from(userTable).orderBy(desc(userTable.createdAt))).map(toAdminUser);
    },
    async adminCreateUser(body) {
      const createdId = await deps.runAsAdmin(() =>
        deps.signUpWithPassword({ name: body.name, email: body.email, password: body.password }),
      );
      await db.orm.delete(sessionTable).where(eq(sessionTable.userId, createdId));
      const [updated] = await db.orm.update(userTable).set({ role: body.role }).where(eq(userTable.id, createdId)).returning(adminUserColumns);
      if (!updated) throw new AppError("INTERNAL", "Created user missing");
      return toAdminUser(updated);
    },
    adminSetRole: (userId, role) => setRoleImpl(db, userId, role),
    adminBanUser: (userId, reason) => banUserImpl(deps, userId, reason),
    async adminUnbanUser(userId) {
      const [updated] = await db.orm
        .update(userTable)
        .set({ banned: false, banReason: null, banExpires: null })
        .where(eq(userTable.id, userId))
        .returning(adminUserColumns);
      if (!updated) throw new AppError("NOT_FOUND");
      return toAdminUser(updated);
    },
    async adminRevokeUserSessions(userId) {
      const [target] = await db.orm.select({ id: userTable.id }).from(userTable).where(eq(userTable.id, userId)).limit(1);
      if (!target) throw new AppError("NOT_FOUND");
      await deleteSessionsAndNotify(deps, userId);
    },
    adminDeleteUser: (userId) => deleteUserImpl(deps, userId),
    isUserBanned: (userId) => isBannedById(db.orm, userId),
  };
}

export function extractUserIdFromSignup(json: unknown): string {
  const obj = isRecord(json) ? json : {};
  const userObj = isRecord(obj.user) ? obj.user : {};
  if (typeof userObj.id !== "string") throw new AppError("INTERNAL", "Missing created user id");
  return userObj.id;
}
