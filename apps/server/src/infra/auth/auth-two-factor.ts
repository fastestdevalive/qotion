import { AppError } from "../../errors.ts";
import { appendExpiredOldMulti, callBa, extractCookieToken, extractString, isRecord, type BaCallContext } from "./auth-helpers.ts";

export interface TwoFactorOps {
  enableTwoFactor(headers: Headers, password?: string): Promise<{ totpURI: string; backupCodes: string[]; setCookie: Headers }>;
  verifyTwoFactorSetup(headers: Headers, code: string): Promise<{ setCookie: Headers }>;
  disableTwoFactor(headers: Headers, password?: string): Promise<{ setCookie: Headers }>;
  generateBackupCodes(headers: Headers, password?: string): Promise<{ backupCodes: string[] }>;
}

export interface TwoFactorOpsOptions {
  cookieName: string;
  isProduction: boolean;
  runWithSessionRotation: <T>(fn: () => Promise<T>) => Promise<T>;
}

function parseBackupCodes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

export function createTwoFactorOps(ctx: BaCallContext, opts: TwoFactorOpsOptions): TwoFactorOps {
  const { cookieName, isProduction, runWithSessionRotation } = opts;
  return {
    async enableTwoFactor(headers, password) {
      const oldToken = extractCookieToken(headers.get("cookie"), cookieName);
      const res = await runWithSessionRotation(() => callBa(ctx, {
        method: "POST",
        path: "/api/auth/two-factor/enable",
        headers,
        body: { password: password ?? "", issuer: "Qotion" },
      }));
      const obj = isRecord(res.json) ? res.json : {};
      const totpURI = extractString(obj, "totpURI");
      if (!totpURI) throw new AppError("INTERNAL", "Missing TOTP URI");
      return {
        totpURI,
        backupCodes: parseBackupCodes(obj.backupCodes),
        setCookie: appendExpiredOldMulti(res.headers, { oldToken, cookieName, isProduction }),
      };
    },

    async verifyTwoFactorSetup(headers, code) {
      const oldToken = extractCookieToken(headers.get("cookie"), cookieName);
      const res = await runWithSessionRotation(() => callBa(ctx, {
        method: "POST",
        path: "/api/auth/two-factor/verify-totp",
        headers,
        body: { code, trustDevice: false },
      }));
      return { setCookie: appendExpiredOldMulti(res.headers, { oldToken, cookieName, isProduction }) };
    },

    async disableTwoFactor(headers, password) {
      const oldToken = extractCookieToken(headers.get("cookie"), cookieName);
      const res = await runWithSessionRotation(() => callBa(ctx, {
        method: "POST",
        path: "/api/auth/two-factor/disable",
        headers,
        body: { password: password ?? "" },
      }));
      return { setCookie: appendExpiredOldMulti(res.headers, { oldToken, cookieName, isProduction }) };
    },

    async generateBackupCodes(headers, password) {
      const res = await callBa(ctx, {
        method: "POST",
        path: "/api/auth/two-factor/generate-backup-codes",
        headers,
        body: { password: password ?? "" },
      });
      const obj = isRecord(res.json) ? res.json : {};
      return { backupCodes: parseBackupCodes(obj.backupCodes) };
    },
  };
}
