import { PasskeyId, type UserId } from "@tn/core/contracts";
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../../../db/client.ts";
import type { WriteTx } from "../../../db/tx.ts";
import { account, passkey, user } from "../tables.ts";

type Conn = Pick<Db, "orm"> | WriteTx;

/** `host`: the host name it was created for, the only one it works on */
export interface StoredPasskey {
  id: PasskeyId;
  name: string;
  createdAt: Date;
  host: string;
}

const COLUMNS = { id: passkey.id, name: passkey.name, createdAt: passkey.createdAt, host: passkey.rpId };

const ownPasskey = (userId: UserId, id: PasskeyId) => and(eq(passkey.id, id), eq(passkey.userId, userId));

function toStored(row: { id: string; name: string | null; createdAt: Date; host: string }): StoredPasskey {
  return { ...row, id: PasskeyId.parse(row.id), name: row.name ?? "Passkey" };
}

export async function listPasskeys(db: Conn, userId: UserId): Promise<StoredPasskey[]> {
  const rows = await db.orm
    .select(COLUMNS)
    .from(passkey)
    .where(eq(passkey.userId, userId))
    .orderBy(asc(passkey.createdAt), asc(passkey.id));
  return rows.map(toStored);
}

/** `null` when this user has no such passkey, also when it belongs to someone else */
export async function renamePasskey(db: Conn, userId: UserId, change: { id: PasskeyId; name: string }): Promise<StoredPasskey | null> {
  const [row] = await db.orm.update(passkey).set({ name: change.name }).where(ownPasskey(userId, change.id)).returning(COLUMNS);
  return row === undefined ? null : toStored(row);
}

export async function deletePasskey(db: Conn, userId: UserId, id: PasskeyId): Promise<boolean> {
  return (await db.orm.delete(passkey).where(ownPasskey(userId, id)).returning({ id: passkey.id })).length > 0;
}

/** Makes concurrent sign-in method changes of one user run one after another */
export async function lockUser(tx: WriteTx, userId: UserId): Promise<void> {
  await tx.orm.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
}

export async function hasGoogleAccount(db: Conn, userId: UserId): Promise<boolean> {
  const rows = await db.orm
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "google")))
    .limit(1);
  return rows.length > 0;
}
