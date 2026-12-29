import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import * as identityTables from "../../modules/identity/tables.ts";
import { cookieConfig, expiredCookie } from "./cookies.ts";

const TWO_FACTOR_MAX_AGE_SECONDS = 600;

function signCookieValue(value: string, secret: string): string {
  const sig = crypto.createHmac("sha256", secret).update(value).digest("base64");
  return encodeURIComponent(`${value}.${sig}`);
}

function parseSessionTokenFromSetCookies(setCookies: readonly string[], sessionCookieName: string): string | null {
  const prefix = `${sessionCookieName}=`;
  for (const line of setCookies) {
    const first = line.split(";")[0]?.trim() ?? "";
    if (!first.startsWith(prefix)) continue;
    const raw = decodeURIComponent(first.slice(prefix.length));
    const dot = raw.lastIndexOf(".");
    if (dot > 0) return raw.slice(0, dot);
  }
  return null;
}

export interface GoogleTwoFactorDeps {
  db: Pick<Db, "orm">;
  secret: string;
  isProduction: boolean;
  sessionCookieName: string;
  newId: () => string;
}

/**
 * After Better Auth's Google OAuth callback redirects to `/sign-in/done`, check whether the user has
 * 2FA enabled. If so, revoke the freshly created session, store a Better Auth-compatible two-factor
 * challenge, set the signed `two_factor` cookie, and redirect to `/sign-in?two_factor=1`.
 */
export async function enforceGoogleTwoFactor(deps: GoogleTwoFactorDeps, res: Response): Promise<Response> {
  const location = res.headers.get("location");
  if (!location || res.status < 300 || res.status >= 400) return res;
  let parsed: URL;
  try {
    parsed = new URL(location, "http://app.invalid");
  } catch {
    return res;
  }
  if (parsed.pathname !== "/sign-in/done") return res;

  const setCookies = res.headers.getSetCookie();
  const token = parseSessionTokenFromSetCookies(setCookies, deps.sessionCookieName);
  if (!token) return res;

  const [row] = await deps.db.orm
    .select({ sessionId: identityTables.session.id, userId: identityTables.user.id, twoFactorEnabled: identityTables.user.twoFactorEnabled })
    .from(identityTables.session)
    .innerJoin(identityTables.user, eq(identityTables.session.userId, identityTables.user.id))
    .where(eq(identityTables.session.token, token))
    .limit(1);
  if (!row || !row.twoFactorEnabled) return res;

  // Delete the premature session before redirecting to the 2FA challenge.
  await deps.db.orm.delete(identityTables.session).where(eq(identityTables.session.id, row.sessionId));

  const identifier = `2fa-${crypto.randomBytes(15).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + TWO_FACTOR_MAX_AGE_SECONDS * 1000);
  await deps.db.orm.insert(identityTables.verification).values([
    { id: deps.newId(), identifier, value: row.userId, expiresAt },
    { id: deps.newId(), identifier: `2fa-attempts-${identifier}`, value: "0", expiresAt },
  ]);

  const outHeaders = new Headers();
  const cfg = cookieConfig(deps.isProduction);
  outHeaders.append("set-cookie", expiredCookie(deps.sessionCookieName, deps.isProduction));
  outHeaders.append("set-cookie", expiredCookie(`${deps.sessionCookieName}_multi-${token.toLowerCase()}`, deps.isProduction));
  const twoFactorCookieName = `${cfg.cookiePrefix}.two_factor`;
  const signedVal = signCookieValue(identifier, deps.secret);
  const secureAttr = deps.isProduction ? "; Secure" : "";
  outHeaders.append(
    "set-cookie",
    `${twoFactorCookieName}=${signedVal}; Max-Age=${TWO_FACTOR_MAX_AGE_SECONDS}; Path=/; HttpOnly; SameSite=Lax${secureAttr}`,
  );

  const next = parsed.searchParams.get("next");
  const dest = next ? `/sign-in?two_factor=1&next=${encodeURIComponent(next)}` : "/sign-in?two_factor=1";
  outHeaders.set("location", dest);
  return new Response(null, { status: 302, headers: outHeaders });
}
