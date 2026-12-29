import { UserId, type UserRole } from "@tn/core/contracts";
import { AppError } from "../../errors.ts";
import { expiredCookie } from "./cookies.ts";
import type { AuthUser, DeviceAccount, ResolvedSession } from "./port.ts";

/** What session.ts needs from Better Auth; instance.ts implements it, so BA types stop there. */
export interface SessionBackend {
  listDeviceSessions(headers: Headers): Promise<
    {
      session: { id: string; createdAt: Date | string };
      user: { id: string; email: string; name: string; image?: string | null; role?: string | null; twoFactorEnabled?: boolean | null; emailVerified?: boolean | null; banned?: boolean | null; banExpires?: Date | string | null };
    }[]
  >;
  findSession(sessionId: string): Promise<{ token: string; expiresAt: Date } | null>;
  findSessions?(sessionIds: readonly string[]): Promise<Array<{ id: string; expiresAt: Date }>>;
  deleteSessionByToken(token: string): Promise<void>;
  signInSocial(
    headers: Headers,
    body: { callbackURL: string; newUserCallbackURL: string; errorCallbackURL: string },
  ): Promise<{ url: string; setCookie: Headers }>;
}

export interface SessionApiOptions {
  backend: SessionBackend;
  google: boolean;
  isProduction: boolean;
  /** Name of the session-token cookie; device cookies are `<name>_multi-<token>`. */
  sessionCookieName: string;
}

export function normalizeRole(raw: string | null | undefined): UserRole {
  return raw === "admin" ? "admin" : "user";
}

export function isUserBanned(u: { banned?: boolean | null; banExpires?: Date | string | null }): boolean {
  if (u.banned !== true) return false;
  if (u.banExpires === null || u.banExpires === undefined) return true;
  return new Date(u.banExpires).getTime() > Date.now();
}

export function toAuthUser(u: {
  id: string;
  email: string;
  name: string;
  image?: string | null;
  role?: string | null;
  twoFactorEnabled?: boolean | null;
  emailVerified?: boolean | null;
}): AuthUser {
  return {
    id: UserId.parse(u.id),
    email: u.email,
    name: u.name,
    image: u.image ?? null,
    ...(u.role !== undefined && u.role !== null ? { role: normalizeRole(u.role) } : {}),
    ...(u.twoFactorEnabled === true || u.twoFactorEnabled === false ? { twoFactorEnabled: u.twoFactorEnabled } : {}),
    ...(u.emailVerified === true || u.emailVerified === false ? { emailVerified: u.emailVerified } : {}),
  };
}

/** An in-app path only: starts with one "/", never "//" or "/\". */
function assertLocalPath(next: string): void {
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) {
    throw new AppError("VALIDATION_FAILED", "next must be an in-app path");
  }
}

type DeviceRow = Awaited<ReturnType<SessionBackend["listDeviceSessions"]>>[number];

/** Device accounts in stable order: oldest session first, ties broken by session id. */
function orderDeviceAccounts(rows: DeviceRow[]): DeviceAccount[] {
  const sorted = rows
    .filter((r) => !isUserBanned(r.user))
    .map((r) => ({ at: new Date(r.session.createdAt), id: r.session.id, user: r.user }))
    .sort((a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted.map((r, index) => ({ index, user: toAuthUser(r.user), sessionId: r.id, signedInAt: r.at }));
}

/** Fallback when the backend has no batch lookup: one findSession per id. */
async function liveIdsOneByOne(backend: SessionBackend, ids: string[], nowMs: number): Promise<Set<string>> {
  const results = await Promise.all(
    ids.map(async (id) => {
      const row = await backend.findSession(id);
      return row !== null && row.expiresAt.getTime() > nowMs ? id : null;
    }),
  );
  return new Set(results.filter((id): id is string => id !== null));
}

export function createSessionApi(opts: SessionApiOptions) {
  const { backend } = opts;

  async function listAccounts(headers: Headers): Promise<DeviceAccount[]> {
    return orderDeviceAccounts(await backend.listDeviceSessions(headers));
  }

  async function pick(headers: Headers, index: number, userId: UserId): Promise<DeviceAccount> {
    const account = (await listAccounts(headers))[index];
    if (!account) throw new AppError("ACCOUNT_NOT_SIGNED_IN");
    if (account.user.id !== userId) throw new AppError("ACCOUNT_MISMATCH");
    return account;
  }

  return {
    listAccounts,

    async resolveSession(headers: Headers, index: number, userId: UserId): Promise<ResolvedSession> {
      const a = await pick(headers, index, userId);
      return { user: a.user, sessionId: a.sessionId, accountIndex: a.index, signedInAt: a.signedInAt };
    },

    async isSessionValid(sessionId: string): Promise<boolean> {
      const row = await backend.findSession(sessionId);
      return row !== null && row.expiresAt.getTime() > Date.now();
    },

    async validSessionIds(ids: string[]): Promise<Set<string>> {
      const unique = [...new Set(ids)];
      if (unique.length === 0) return new Set();
      const nowMs = Date.now();
      if (backend.findSessions) {
        const rows = await backend.findSessions(unique);
        return new Set(rows.filter((r) => r.expiresAt.getTime() > nowMs).map((r) => r.id));
      }
      return liveIdsOneByOne(backend, unique, nowMs);
    },

    /** The delete hook (instance.ts) fires onSessionRevoked, once per deleted row. */
    async signOut(headers: Headers, index: number, userId: UserId): Promise<Headers> {
      const a = await pick(headers, index, userId);
      const row = await backend.findSession(a.sessionId);
      const out = new Headers();
      if (row) {
        await backend.deleteSessionByToken(row.token);
        const multi = `${opts.sessionCookieName}_multi-${row.token.toLowerCase()}`;
        out.append("set-cookie", expiredCookie(multi, opts.isProduction));
      }
      // We never read the single "active" cookie (accounts come from the device cookies), so drop it.
      out.append("set-cookie", expiredCookie(opts.sessionCookieName, opts.isProduction));
      return out;
    },

    async googleSignIn(headers: Headers, next: string): Promise<{ url: string; setCookie: Headers }> {
      if (!opts.google) throw new AppError("NOT_FOUND");
      assertLocalPath(next);
      const enc = encodeURIComponent(next);
      return backend.signInSocial(headers, {
        callbackURL: `/sign-in/done?next=${enc}`,
        newUserCallbackURL: `/sign-in/done?new=1&next=${enc}`,
        errorCallbackURL: "/sign-in?error=google",
      });
    },
  };
}
