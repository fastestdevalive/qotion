import type { UserId } from "@tn/core/contracts";
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { Db } from "../../../db/client.ts";
import type { WriteTx } from "../../../db/tx.ts";
import { setupLink, user } from "../tables.ts";

type Conn = Pick<Db, "orm"> | WriteTx;

/** `userId` null: the link creates the first account */
export interface SetupLinkRow {
  tokenHash: string;
  userId: string | null;
  expiresAt: Date;
}

export async function insertSetupLink(tx: WriteTx, link: SetupLinkRow): Promise<void> {
  await tx.orm.insert(setupLink).values(link);
}

export async function findSetupLink(db: Conn, tokenHash: string, now: Date): Promise<SetupLinkRow | null> {
  const [row] = await db.orm.select().from(setupLink).where(liveLink(tokenHash, now));
  return row ?? null;
}

/** False when it is gone or expired, also when a parallel request was first */
export async function deleteSetupLink(db: Conn, tokenHash: string, now: Date): Promise<boolean> {
  return (await db.orm.delete(setupLink).where(liveLink(tokenHash, now)).returning({ hash: setupLink.tokenHash })).length > 0;
}

export async function deleteExpiredSetupLinks(tx: WriteTx, now: Date): Promise<void> {
  await tx.orm.delete(setupLink).where(lte(setupLink.expiresAt, now));
}

/** Null deletes the links for the first account */
export async function deleteSetupLinksFor(db: Conn, userId: UserId | null): Promise<void> {
  await db.orm.delete(setupLink).where(userId === null ? isNull(setupLink.userId) : eq(setupLink.userId, userId));
}

export async function hasUsers(db: Conn): Promise<boolean> {
  return (await db.orm.select({ id: user.id }).from(user).limit(1)).length > 0;
}

/** Blocks every insert into "user" until the transaction ends */
export async function lockSignUps(tx: Conn): Promise<void> {
  await tx.orm.execute(sql`LOCK TABLE ${user} IN SHARE ROW EXCLUSIVE MODE`);
}

const liveLink = (tokenHash: string, now: Date) => and(eq(setupLink.tokenHash, tokenHash), gt(setupLink.expiresAt, now));
