import { eq } from "drizzle-orm";
import type { UserId } from "@tn/core/contracts";
import type { Db } from "../../db/client.ts";
import type { SignupMode } from "../../env.ts";
import { authSettings } from "../../modules/identity/tables.ts";

const SETTINGS_ROW_ID = "default";

/**
 * Returns the effective SignupMode considering the admin-toggled `auth_settings` row in Postgres.
 * Falls back to the env-configured `baseMode` when no override has been saved yet.
 */
export async function resolveEffectiveSignupMode(db: Pick<Db, "orm">, baseMode: SignupMode): Promise<SignupMode> {
  const [row] = await db.orm
    .select({ allowPublicSignup: authSettings.allowPublicSignup })
    .from(authSettings)
    .where(eq(authSettings.id, SETTINGS_ROW_ID))
    .limit(1);
  if (!row) return baseMode;
  return row.allowPublicSignup ? (baseMode.kind === "domains" ? baseMode : { kind: "open" }) : { kind: "invite-only" };
}

export function makeRegistrationOps(db: Pick<Db, "orm">, defaultAllow: boolean) {
  async function getAllowPublicSignup(): Promise<boolean> {
    const [row] = await db.orm
      .select({ allowPublicSignup: authSettings.allowPublicSignup })
      .from(authSettings)
      .where(eq(authSettings.id, SETTINGS_ROW_ID))
      .limit(1);
    return row ? row.allowPublicSignup : defaultAllow;
  }

  async function setAllowPublicSignup(allow: boolean, updatedBy: UserId): Promise<{ allowPublicSignup: boolean }> {
    const now = new Date();
    await db.orm
      .insert(authSettings)
      .values({ id: SETTINGS_ROW_ID, allowPublicSignup: allow, updatedAt: now, updatedBy })
      .onConflictDoUpdate({
        target: authSettings.id,
        set: { allowPublicSignup: allow, updatedAt: now, updatedBy },
      });
    return { allowPublicSignup: allow };
  }

  return { getAllowPublicSignup, setAllowPublicSignup };
}
