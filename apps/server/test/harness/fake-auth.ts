import type { UserId } from "@tn/core/contracts";
import { AppError } from "../../src/errors.ts";
import type { Auth, AuthUser, DeviceAccount, ResolvedSession, SignupGate } from "../../src/infra/auth/port.ts";

export type FakeAuth = Auth & {
  addDevice(cookie: string, users: AuthUser[]): void;
  /** Invalidates the session and fires `onSessionRevoked`, like real auth's session-delete hook. */
  revoke(sessionId: string): Promise<void>;
  /** Marks the session expired without firing `onSessionRevoked`. */
  expire(sessionId: string): void;
  created: AuthUser[];
};

const FAKE_COOKIE_NAME = "tn-fake";

function parseFakeCookie(headers: Headers): string | undefined {
  const raw = headers.get("cookie");
  if (raw === null) return undefined;
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === FAKE_COOKIE_NAME) {
      return trimmed.slice(eq + 1);
    }
  }
  return undefined;
}

/** In-memory `Auth` test double keyed by the `tn-fake` cookie. */
export function createFakeAuth(): FakeAuth {
  const devices = new Map<string, DeviceAccount[]>();
  const validSessions = new Set<string>();
  const userCreatedListeners: Array<(user: AuthUser) => Promise<void>> = [];
  const sessionRevokedListeners: Array<(e: { userId: UserId; sessionId: string }) => Promise<void>> = [];
  const created: AuthUser[] = [];
  let seq = 0;

  function activeAccounts(headers: Headers): DeviceAccount[] {
    const cookie = parseFakeCookie(headers);
    if (cookie === undefined) return [];
    const accounts = devices.get(cookie) ?? [];
    // Like real auth: revoked sessions drop out and the remaining accounts re-index from 0.
    return accounts.filter((a) => validSessions.has(a.sessionId)).map((a, index) => ({ ...a, index }));
  }

  return {
    capabilities: { google: false, testAuth: false },
    sessionCookieName: FAKE_COOKIE_NAME,
    created,

    addDevice(cookie: string, users: AuthUser[]): void {
      const prior = devices.get(cookie) ?? [];
      for (const account of prior) validSessions.delete(account.sessionId);
      const next: DeviceAccount[] = users.map((user, index) => {
        seq += 1;
        const sessionId = `fake-session-${seq}`;
        validSessions.add(sessionId);
        return { index, user, sessionId, signedInAt: new Date() };
      });
      devices.set(cookie, next);
    },

    async revoke(sessionId: string): Promise<void> {
      if (!validSessions.delete(sessionId)) return;
      for (const accounts of devices.values()) {
        const account = accounts.find((a) => a.sessionId === sessionId);
        if (account === undefined) continue;
        for (const listener of sessionRevokedListeners) {
          await listener({ userId: account.user.id, sessionId });
        }
      }
    },

    expire(sessionId: string): void {
      validSessions.delete(sessionId);
    },

    async handle(): Promise<Response> {
      return new Response("Not found", { status: 404 });
    },

    async listAccounts(headers: Headers): Promise<DeviceAccount[]> {
      return activeAccounts(headers);
    },

    async resolveSession(headers: Headers, index: number, userId: UserId): Promise<ResolvedSession> {
      const cookie = parseFakeCookie(headers);
      if (cookie === undefined) throw new AppError("ACCOUNT_NOT_SIGNED_IN");
      const account = activeAccounts(headers)[index];
      if (account === undefined) {
        throw new AppError("ACCOUNT_NOT_SIGNED_IN");
      }
      if (account.user.id !== userId) {
        throw new AppError("ACCOUNT_MISMATCH");
      }
      return {
        user: account.user,
        sessionId: account.sessionId,
        accountIndex: account.index,
        signedInAt: account.signedInAt,
      };
    },

    async isSessionValid(sessionId: string): Promise<boolean> {
      return validSessions.has(sessionId);
    },

    async validSessionIds(ids: string[]): Promise<Set<string>> {
      const valid = new Set<string>();
      for (const id of ids) {
        if (validSessions.has(id)) valid.add(id);
      }
      return valid;
    },

    async signOut(headers: Headers, index: number, userId: UserId): Promise<Headers> {
      const resolved = await this.resolveSession(headers, index, userId);
      validSessions.delete(resolved.sessionId);
      for (const listener of sessionRevokedListeners) {
        await listener({ userId: resolved.user.id, sessionId: resolved.sessionId });
      }
      return new Headers();
    },

    async googleSignIn(): Promise<{ url: string; setCookie: Headers }> {
      throw new AppError("NOT_FOUND");
    },

    async headersForSession(headers: Headers): Promise<Headers> {
      return headers;
    },

    async signUpEmail() {
      throw new AppError("NOT_FOUND");
    },

    async signInEmail() {
      throw new AppError("NOT_FOUND");
    },

    async verifyTwoFactorLogin() {
      throw new AppError("NOT_FOUND");
    },

    async changePassword() {
      throw new AppError("NOT_FOUND");
    },

    async listUserSessions() {
      return [];
    },

    async revokeUserSession() {
      throw new AppError("NOT_FOUND");
    },

    async enableTwoFactor() {
      throw new AppError("NOT_FOUND");
    },

    async verifyTwoFactorSetup() {
      throw new AppError("NOT_FOUND");
    },

    async disableTwoFactor() {
      throw new AppError("NOT_FOUND");
    },

    async generateBackupCodes() {
      throw new AppError("NOT_FOUND");
    },

    async finishPasswordSetup() {
      throw new AppError("NOT_FOUND");
    },

    async adminListUsers() {
      return [];
    },

    async adminCreateUser() {
      throw new AppError("NOT_FOUND");
    },

    async adminSetRole() {
      throw new AppError("NOT_FOUND");
    },

    async adminBanUser() {
      throw new AppError("NOT_FOUND");
    },

    async adminUnbanUser() {
      throw new AppError("NOT_FOUND");
    },

    async adminRevokeUserSessions() {
      throw new AppError("NOT_FOUND");
    },

    async adminDeleteUser() {
      throw new AppError("NOT_FOUND");
    },

    async isUserBanned() {
      return false;
    },

    async getAllowPublicSignup() {
      return false;
    },

    async setAllowPublicSignup(allow: boolean) {
      return { allowPublicSignup: allow };
    },

    onUserCreated(fn: (user: AuthUser) => Promise<void>): void {
      userCreatedListeners.push(fn);
    },

    onSessionRevoked(fn: (e: { userId: UserId; sessionId: string }) => Promise<void>): void {
      sessionRevokedListeners.push(fn);
    },

    async notifySessionsRevoked(userId: UserId, sessionIds: readonly string[]): Promise<void> {
      for (const sessionId of sessionIds) {
        for (const listener of sessionRevokedListeners) await listener({ userId, sessionId });
      }
    },

    // The fake never creates users through Google, so there is no sign-up to gate.
    setSignupGate: (() => undefined) satisfies (fn: SignupGate | null) => void,
  };
}
