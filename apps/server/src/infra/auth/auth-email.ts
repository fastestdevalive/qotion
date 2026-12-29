import { AppError } from "../../errors.ts";
import {
  appendExpiredOldMulti,
  applySetCookiesToHeader,
  callBa,
  extractCookieToken,
  isRecord,
  parseAuthUserFromJson,
  stripCookie,
  type BaCallContext,
} from "./auth-helpers.ts";
import type { AuthUser, EmailAuthResult } from "./port.ts";

export interface EmailAuthOps {
  signUpEmail(headers: Headers, body: { name: string; email: string; password: string }): Promise<{ user: AuthUser; setCookie: Headers }>;
  signInEmail(headers: Headers, body: { email: string; password: string }): Promise<EmailAuthResult>;
  verifyTwoFactorLogin(headers: Headers, body: { code: string; isBackupCode?: boolean; trustDevice?: boolean }): Promise<{ user: AuthUser; setCookie: Headers }>;
  changePassword(headers: Headers, body: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean }): Promise<{ setCookie: Headers }>;
}

async function resolveUserAfterVerify(ctx: BaCallContext, headers: Headers, res: { json: unknown; headers: Headers }): Promise<AuthUser> {
  const obj = isRecord(res.json) ? res.json : {};
  let userRaw = obj.user;
  if (!isRecord(userRaw)) {
    const merged = new Headers(headers);
    merged.set("cookie", applySetCookiesToHeader(headers.get("cookie"), res.headers));
    const sessionRes = await callBa(ctx, { method: "GET", path: "/api/auth/get-session", headers: merged });
    userRaw = isRecord(sessionRes.json) ? sessionRes.json.user : undefined;
  }
  if (!isRecord(userRaw)) throw new AppError("UNAUTHENTICATED", "Two-factor verification failed");
  return parseAuthUserFromJson(userRaw);
}

export function createEmailAuthOps(
  ctx: BaCallContext,
  opts: { cookieName: string; isProduction: boolean },
): EmailAuthOps {
  return {
    async signUpEmail(headers, body) {
      const res = await callBa(ctx, { method: "POST", path: "/api/auth/sign-up/email", headers, body });
      const obj = isRecord(res.json) ? res.json : {};
      return { user: parseAuthUserFromJson(obj.user), setCookie: res.headers };
    },
    async signInEmail(headers, body) {
      const res = await callBa(ctx, { method: "POST", path: "/api/auth/sign-in/email", headers, body });
      const obj = isRecord(res.json) ? res.json : {};
      if (obj.twoFactorRedirect === true) return { twoFactorRequired: true, setCookie: res.headers };
      return { twoFactorRequired: false, user: parseAuthUserFromJson(obj.user), setCookie: res.headers };
    },
    async verifyTwoFactorLogin(headers, body) {
      const stripped = new Headers(headers);
      const filtered = stripCookie(headers.get("cookie"), opts.cookieName);
      if (filtered === "") stripped.delete("cookie");
      else stripped.set("cookie", filtered);
      const path = body.isBackupCode === true ? "/api/auth/two-factor/verify-backup-code" : "/api/auth/two-factor/verify-totp";
      const res = await callBa(ctx, { method: "POST", path, headers: stripped, body: { code: body.code, trustDevice: body.trustDevice === true } });
      return { user: await resolveUserAfterVerify(ctx, stripped, res), setCookie: res.headers };
    },
    async changePassword(headers, body) {
      const oldToken = extractCookieToken(headers.get("cookie"), opts.cookieName);
      const res = await callBa(ctx, {
        method: "POST",
        path: "/api/auth/change-password",
        headers,
        body: { currentPassword: body.currentPassword, newPassword: body.newPassword, revokeOtherSessions: body.revokeOtherSessions === true },
      });
      return { setCookie: appendExpiredOldMulti(res.headers, { oldToken, cookieName: opts.cookieName, isProduction: opts.isProduction }) };
    },
  };
}
