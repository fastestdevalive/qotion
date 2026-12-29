import {
  BackupCodesResponse,
  SessionsListResponse,
  TwoFactorEnableResponse,
  type UserId,
} from "@tn/core/contracts";
import { api, type ResponseSchema } from "../../../../common/api/index.ts";

export interface Pin {
  account: number;
  userId: UserId;
}

const EmptyResponse: ResponseSchema<void> = { parse: () => undefined };

export const securityApi = {
  changePassword(pin: Pin, body: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean }): Promise<void> {
    return api().client.send("POST", "/api/v1/me/security/password", body, EmptyResponse, pin);
  },
  listSessions(pin: Pin): Promise<SessionsListResponse> {
    return api().client.get("/api/v1/me/security/sessions", SessionsListResponse, pin);
  },
  revokeSession(pin: Pin, sessionId: string): Promise<void> {
    return api().client.send("DELETE", `/api/v1/me/security/sessions/${sessionId}`, {}, EmptyResponse, pin);
  },
  enableTwoFactor(pin: Pin, password?: string): Promise<TwoFactorEnableResponse> {
    return api().client.send("POST", "/api/v1/me/security/two-factor/enable", password ? { password } : {}, TwoFactorEnableResponse, pin);
  },
  verifyTwoFactorSetup(pin: Pin, code: string): Promise<void> {
    return api().client.send("POST", "/api/v1/me/security/two-factor/verify", { code }, EmptyResponse, pin);
  },
  disableTwoFactor(pin: Pin, password?: string): Promise<void> {
    return api().client.send("POST", "/api/v1/me/security/two-factor/disable", password ? { password } : {}, EmptyResponse, pin);
  },
  regenerateBackupCodes(pin: Pin, password?: string): Promise<BackupCodesResponse> {
    return api().client.send("POST", "/api/v1/me/security/two-factor/backup-codes", password ? { password } : {}, BackupCodesResponse, pin);
  },
  resendEmailVerification(pin: Pin): Promise<void> {
    return api().client.send("POST", "/api/v1/me/security/verify-email/resend", {}, EmptyResponse, pin);
  },
};
