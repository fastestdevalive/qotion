import type { UserId } from "@tn/core/contracts";
import { and, desc, eq, gt } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import * as identityTables from "../../modules/identity/tables.ts";
import type { UserSessionInfo } from "./port.ts";

export interface UserSessionOps {
  listUserSessions(userId: UserId, currentSessionId: string): Promise<UserSessionInfo[]>;
  revokeUserSession(userId: UserId, sessionId: string): Promise<void>;
}

export function createUserSessionOps(
  db: Pick<Db, "orm">,
  onSessionRevoked: (e: { userId: UserId; sessionId: string }) => Promise<void>,
): UserSessionOps {
  return {
    async listUserSessions(userId, currentSessionId) {
      const rows = await db.orm
        .select()
        .from(identityTables.session)
        .where(and(eq(identityTables.session.userId, userId), gt(identityTables.session.expiresAt, new Date())))
        .orderBy(desc(identityTables.session.createdAt));
      return rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        ipAddress: row.ipAddress ?? null,
        userAgent: row.userAgent ?? null,
        current: row.id === currentSessionId,
      }));
    },

    async revokeUserSession(userId, sessionId) {
      const [deleted] = await db.orm
        .delete(identityTables.session)
        .where(and(eq(identityTables.session.id, sessionId), eq(identityTables.session.userId, userId)))
        .returning({ id: identityTables.session.id });
      if (!deleted) throw new AppError("NOT_FOUND", "Session not found");
      await onSessionRevoked({ userId, sessionId });
    },
  };
}
