import { betterAuth, type BetterAuthOptions } from "better-auth";
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import * as identityTables from "../../modules/identity/tables.ts";
import type { AuthUser, FinishPasswordSetup } from "./port.ts";
import { toAuthUser } from "./session.ts";

export interface PasswordSetupDeps {
  db: Pick<Db, "orm">;
  baseConfig: (orm: Db["orm"]) => BetterAuthOptions;
  onUserCreated: (user: AuthUser) => Promise<void>;
  signInEmail: (headers: Headers, body: { email: string; password: string }) => Promise<{ twoFactorRequired: boolean; setCookie: Headers }>;
  onSessionsRevoked: (userId: AuthUser["id"], sessionIds: string[]) => Promise<void>;
}

async function upsertCredentialAccount(
  tx: Db["orm"],
  opts: { userId: string; passwordHash: string; accountId: string },
): Promise<void> {
  const existing = await tx
    .select({ id: identityTables.account.id })
    .from(identityTables.account)
    .where(and(eq(identityTables.account.userId, opts.userId), eq(identityTables.account.providerId, "credential")))
    .limit(1);
  if (existing[0] !== undefined) {
    await tx
      .update(identityTables.account)
      .set({ password: opts.passwordHash, updatedAt: new Date() })
      .where(eq(identityTables.account.id, existing[0].id));
    return;
  }
  await tx.insert(identityTables.account).values({
    id: opts.accountId,
    accountId: opts.userId,
    providerId: "credential",
    userId: opts.userId,
    password: opts.passwordHash,
  });
}

/**
 * Consumes a one-time setup link inside a transaction to either create the first account with a
 * password or set/reset the password on an existing user's account, then signs in through Better Auth.
 */
export async function finishPasswordSetupFlow(
  deps: PasswordSetupDeps,
  headers: Headers,
  input: FinishPasswordSetup,
): Promise<{ twoFactorRequired: boolean; setCookie: Headers }> {
  let createdUser: AuthUser | null = null;
  let targetEmail = "";
  let revokedSessionIds: string[] = [];
  let targetUserId: AuthUser["id"] | null = null;

  await deps.db.orm.transaction(async (tx) => {
    const baCtx = await betterAuth({ ...deps.baseConfig(tx), databaseHooks: {} }).$context;
    const owner = await input.claim({ orm: tx });
    const passwordHash = await baCtx.password.hash(input.password);
    const accountId = baCtx.generateId({ model: "account" }) || crypto.randomUUID();
    targetEmail = owner.email.trim().toLowerCase();

    if ("id" in owner) {
      targetUserId = owner.id;
      await upsertCredentialAccount(tx, { userId: owner.id, passwordHash, accountId });
      const deleted = await tx.delete(identityTables.session).where(eq(identityTables.session.userId, owner.id)).returning({ id: identityTables.session.id });
      revokedSessionIds = deleted.map((r) => r.id);
    } else {
      const user = await baCtx.internalAdapter.createUser({ name: owner.name, email: targetEmail, emailVerified: false }, { method: "email" });
      if (!user) throw new AppError("INTERNAL", "Could not create user");
      await tx.update(identityTables.user).set({ role: "admin" }).where(eq(identityTables.user.id, user.id));
      await upsertCredentialAccount(tx, { userId: user.id, passwordHash, accountId });
      createdUser = toAuthUser({ ...user, role: "admin" });
    }
  });

  if (targetUserId !== null && revokedSessionIds.length > 0) await deps.onSessionsRevoked(targetUserId, revokedSessionIds);
  if (createdUser !== null) await deps.onUserCreated(createdUser);
  const signedIn = await deps.signInEmail(headers, { email: targetEmail, password: input.password });
  return { twoFactorRequired: signedIn.twoFactorRequired, setCookie: signedIn.setCookie };
}
