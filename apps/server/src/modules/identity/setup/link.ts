import { createHash, randomBytes } from "node:crypto";
import type { UserId } from "@tn/core/contracts";
import type { Db } from "../../../db/client.ts";
import { runInTx } from "../../../db/tx.ts";
import type { Env } from "../../../env.ts";
import { supportsPasskeys } from "../../../env-exposure.ts";
import { findUserByEmail } from "../users.ts";
import { deleteExpiredSetupLinks, deleteSetupLinksFor, hasUsers, insertSetupLink } from "./repo.ts";

interface SetupLinkDeps {
  env: Pick<Env, "appUrl">;
  db: Db;
  now: () => Date;
}

const LINK_TTL_MS = 60 * 60 * 1000;

/** The first-account link for the server log; null once an account exists or when passkeys cannot work here */
export async function firstAccountLink(deps: SetupLinkDeps): Promise<string | null> {
  if (!supportsPasskeys(deps.env.appUrl) || (await hasUsers(deps.db))) return null;
  return issueSetupLink(deps, null);
}

export async function requestSetupLink(deps: SetupLinkDeps, email: string | undefined): Promise<string> {
  const { env, db } = deps;
  if (!supportsPasskeys(env.appUrl)) {
    throw new Error(`Passkeys need a host name in APP_URL, over https or on localhost (it is ${env.appUrl})`);
  }
  if (email === undefined) {
    const link = await firstAccountLink(deps);
    if (link === null) throw new Error("An account already exists. Pass --email <address> to add a passkey to it");
    return link;
  }
  const user = await findUserByEmail(db, email);
  if (user === null) throw new Error(`No account has the email ${email}`);
  return issueSetupLink(deps, user.id);
}

/** A null `userId` makes a link for the first account */
async function issueSetupLink({ env, db, now }: SetupLinkDeps, userId: UserId | null): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const at = now();
  await runInTx(db.pool, async (tx) => {
    await deleteExpiredSetupLinks(tx, at);
    // One live recovery link per person: a new one replaces a link that went to the wrong place
    if (userId !== null) await deleteSetupLinksFor(tx, userId);
    await insertSetupLink(tx, { tokenHash: hashSetupToken(token), userId, expiresAt: new Date(at.getTime() + LINK_TTL_MS) });
  });
  // The token sits after "#", which browsers never send, so it reaches no request log
  return `${new URL(env.appUrl).origin}/setup#${token}`;
}

export function hashSetupToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
