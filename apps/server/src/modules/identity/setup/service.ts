import { eq } from "drizzle-orm";
import { UserId, type PasskeyAttestation, type SetupAccount } from "@tn/core/contracts";
import type { Db } from "../../../db/client.ts";
import { AppError } from "../../../errors.ts";
import type { Auth, AuthUser } from "../../../infra/auth/port.ts";
import { isUserBanned } from "../../../infra/auth/session.ts";
import { requirePasskeys } from "../sign-in-guard.ts";
import { user } from "../tables.ts";
import { getUsersByIds } from "../users.ts";
import { hashSetupToken } from "./link.ts";
import { deleteSetupLink, deleteSetupLinksFor, findSetupLink, hasUsers, lockSignUps } from "./repo.ts";

export interface SetupDeps {
  db: Pick<Db, "orm">;
  auth: Pick<Auth, "passkeys" | "finishPasswordSetup">;
  now: () => Date;
}

/** `account` is for the link that creates the first account; a recovery link ignores it */
export interface SetupInput {
  token: string;
  account?: SetupAccount | undefined;
}

/** What a person can do with a setup link. The token is the only proof asked for */
export function createSetupService({ db, auth, now }: SetupDeps) {
  return {
    /** Null means the link creates the first account; reading does not use it up */
    async read(token: string): Promise<AuthUser | null> {
      requirePasskeys(auth);
      return linkOwner(db, hashSetupToken(token), now());
    },

    async start(headers: Headers, input: SetupInput) {
      const passkeys = requirePasskeys(auth);
      const linkId = hashSetupToken(input.token);
      return passkeys.startSetup(headers, { linkId, owner: (await linkOwner(db, linkId, now())) ?? firstAccount(input) });
    },

    async finish(headers: Headers, input: SetupInput & { response: PasskeyAttestation }): Promise<Headers> {
      const linkId = hashSetupToken(input.token);
      return requirePasskeys(auth).finishSetup(headers, {
        linkId,
        response: input.response,
        claim: async (tx) => (await useLink(tx, linkId, now())) ?? firstAccount(input),
      });
    },

    async finishPassword(headers: Headers, input: SetupInput & { password: string }): Promise<{ twoFactorRequired: boolean; setCookie: Headers }> {
      const linkId = hashSetupToken(input.token);
      return auth.finishPasswordSetup(headers, {
        linkId,
        password: input.password,
        claim: async (tx) => (await useLink(tx, linkId, now())) ?? firstAccount(input),
      });
    },
  };
}

export type SetupService = ReturnType<typeof createSetupService>;

/** Run it inside the transaction that acts on the link, so a failure gives the link back */
async function useLink(tx: Pick<Db, "orm">, linkId: string, now: Date): Promise<AuthUser | null> {
  const owner = await linkOwner(tx, linkId, now);
  if (owner === null) {
    // So a second link or a Google sign-up cannot also be first
    await lockSignUps(tx);
    if (await hasUsers(tx)) throw new AppError("SETUP_LINK_INVALID");
  }
  if (!(await deleteSetupLink(tx, linkId, now))) throw new AppError("SETUP_LINK_INVALID");
  // Otherwise they would come back to life if that first user were ever deleted
  if (owner === null) await deleteSetupLinksFor(tx, null);
  return owner;
}

async function linkOwner(db: Pick<Db, "orm">, linkId: string, now: Date): Promise<AuthUser | null> {
  const link = await findSetupLink(db, linkId, now);
  if (link === null) throw new AppError("SETUP_LINK_INVALID");
  if (link.userId === null) {
    if (await hasUsers(db)) throw new AppError("SETUP_LINK_INVALID");
    return null;
  }
  const [owner] = await getUsersByIds(db, [UserId.parse(link.userId)]);
  if (owner === undefined) throw new AppError("SETUP_LINK_INVALID");
  const [banRow] = await db.orm
    .select({ banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, owner.id))
    .limit(1);
  if (banRow !== undefined && isUserBanned(banRow)) throw new AppError("FORBIDDEN", "Account is banned");
  return owner;
}

function firstAccount(input: SetupInput): SetupAccount {
  if (input.account === undefined) throw new AppError("VALIDATION_FAILED", "The first account needs a name and an email");
  return input.account;
}
