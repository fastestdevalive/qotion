import type { Passkey, PasskeyAssertion, PasskeyAttestation, PasskeyChange, PasskeyId, PasskeyRequestOptions, UserId } from "@tn/core/contracts";
import type { Db } from "../../../db/client.ts";
import { runInTx, type WriteTx } from "../../../db/tx.ts";
import { AppError } from "../../../errors.ts";
import type { Auth, PasskeyConfirmScope, ResolvedSession } from "../../../infra/auth/port.ts";
import { requirePasskeys } from "../sign-in-guard.ts";
import { deletePasskey, hasGoogleAccount, listPasskeys, lockUser, renamePasskey, type StoredPasskey } from "./repo.ts";

export interface PasskeyDeps {
  db: Db;
  auth: Pick<Auth, "passkeys" | "capabilities">;
}

/** The signed-in user, and the sign-in this request came with */
export interface PasskeyActor {
  session: ResolvedSession;
  now: Date;
}

/** How long a sign-in alone is enough to change passkeys, for a user who has none to confirm with */
const RECENT_SIGN_IN_MS = 5 * 60 * 1000;

/** The signed-in user's own passkeys. Callers verify the session first */
export function createPasskeyService({ db, auth }: PasskeyDeps) {
  const isUsable = (passkey: StoredPasskey): boolean => passkey.host === auth.passkeys?.rpId;
  const toPasskey = (passkey: StoredPasskey): Passkey => ({
    ...passkey,
    createdAt: passkey.createdAt.toISOString(),
    usable: isUsable(passkey),
  });

  /** Refuses to leave the user without a way to sign in on this server as it is set up now */
  async function assertWayIn(conn: Db | WriteTx, userId: UserId, remaining: StoredPasskey[]): Promise<void> {
    if (remaining.some(isUsable)) return;
    // Without Google sign-in on this server, a linked Google account opens nothing
    if (auth.capabilities.google && (await hasGoogleAccount(conn, userId))) return;
    throw new AppError("LAST_SIGN_IN_METHOD");
  }

  async function assertRemovable(userId: UserId, id: PasskeyId): Promise<void> {
    const own = await listPasskeys(db, userId);
    if (!own.some((passkey) => passkey.id === id)) throw new AppError("NOT_FOUND");
    await assertWayIn(db, userId, own.filter((passkey) => passkey.id !== id));
  }

  /** An open session is not enough to change how the user signs in: it lasts 30 days, also in a browser left unlocked */
  async function assertConfirmed({ session, now }: PasskeyActor, change: PasskeyChange, confirmation?: PasskeyAssertion): Promise<void> {
    if ((await listPasskeys(db, session.user.id)).some(isUsable)) {
      if (confirmation === undefined) throw new AppError("PASSKEY_CONFIRM_REQUIRED");
      return requirePasskeys(auth).finishConfirm(scopeOf(session, change), confirmation);
    }
    if (now.getTime() - session.signedInAt.getTime() > RECENT_SIGN_IN_MS) throw new AppError("SIGN_IN_AGAIN");
  }

  return {
    list: async (userId: UserId): Promise<Passkey[]> => (await listPasskeys(db, userId)).map(toPasskey),

    async rename(userId: UserId, change: { id: PasskeyId; name: string }): Promise<Passkey> {
      const renamed = await renamePasskey(db, userId, change);
      if (renamed === null) throw new AppError("NOT_FOUND");
      return toPasskey(renamed);
    },

    /** Asks for one of the user's passkeys; a change that would be refused anyway is refused here, before the prompt */
    async startConfirm({ session }: PasskeyActor, change: PasskeyChange): Promise<PasskeyRequestOptions> {
      const passkeys = requirePasskeys(auth);
      const userId = session.user.id;
      if (change.action === "remove") await assertRemovable(userId, change.passkeyId);
      if (!(await listPasskeys(db, userId)).some(isUsable)) throw new AppError("NOT_FOUND");
      return passkeys.startConfirm(scopeOf(session, change));
    },

    async startAdd(actor: PasskeyActor, headers: Headers, confirmation?: PasskeyAssertion) {
      const passkeys = requirePasskeys(auth);
      await assertConfirmed(actor, { action: "add" }, confirmation);
      return passkeys.startAdd(headers, actor.session.user);
    },

    async finishAdd(actor: PasskeyActor, headers: Headers, response: PasskeyAttestation): Promise<void> {
      await requirePasskeys(auth).finishAdd(headers, actor.session.user, response);
    },

    async remove(actor: PasskeyActor, id: PasskeyId, confirmation?: PasskeyAssertion): Promise<void> {
      const userId = actor.session.user.id;
      await assertRemovable(userId, id);
      await assertConfirmed(actor, { action: "remove", passkeyId: id }, confirmation);
      await runInTx(db.pool, async (tx) => {
        await lockUser(tx, userId);
        if (!(await deletePasskey(tx, userId, id))) throw new AppError("NOT_FOUND");
        await assertWayIn(tx, userId, await listPasskeys(tx, userId));
      });
    },
  };
}

export type PasskeyService = ReturnType<typeof createPasskeyService>;

const scopeOf = ({ user, sessionId }: ResolvedSession, change: PasskeyChange): PasskeyConfirmScope => ({
  userId: user.id,
  sessionId,
  purpose: change.action === "remove" ? `remove:${change.passkeyId}` : change.action,
});
