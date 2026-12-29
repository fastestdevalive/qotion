import { z } from "zod";
import { UserId } from "../../ids.ts";
import { HttpsUrl } from "./accounts.ts";
import { DISPLAY_NAME_MAX } from "./me.ts";
import { SetupAccount } from "./passkeys.ts";

export const MIN_PASSWORD_LENGTH = 12;

export const EmailSignUpRequest = z
  .strictObject({
    name: z.string().trim().min(1).max(DISPLAY_NAME_MAX),
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(256),
  })
  .meta({
    id: "EmailSignUpRequest",
    description: "Register a new account with email and password (minimum 12 characters)",
    examples: [{ name: "Ada Lovelace", email: "ada@example.com", password: "correct-horse-battery-staple" }],
  });
export type EmailSignUpRequest = z.infer<typeof EmailSignUpRequest>;

export const EmailSignInRequest = z
  .strictObject({
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
    password: z.string().min(1).max(256),
  })
  .meta({
    id: "EmailSignInRequest",
    description: "Sign in with email and password",
    examples: [{ email: "ada@example.com", password: "correct-horse-battery-staple" }],
  });
export type EmailSignInRequest = z.infer<typeof EmailSignInRequest>;

export const TwoFactorVerifyRequest = z
  .strictObject({
    code: z.string().trim().min(6).max(32),
    isBackupCode: z.boolean().optional(),
    trustDevice: z.boolean().optional(),
  })
  .meta({
    id: "TwoFactorVerifyRequest",
    description: "Verify a TOTP code or single-use backup code during sign-in",
    examples: [{ code: "123456", isBackupCode: false, trustDevice: false }],
  });
export type TwoFactorVerifyRequest = z.infer<typeof TwoFactorVerifyRequest>;

const AuthUserSummary = z.object({
  id: UserId,
  email: z.string(),
  name: z.string(),
  image: HttpsUrl.nullable(),
  twoFactorEnabled: z.boolean().optional(),
  emailVerified: z.boolean().optional(),
  role: z.enum(["admin", "user"]).optional(),
});

export const AuthSignInResponse = z
  .union([
    z.object({ twoFactorRequired: z.literal(true) }),
    z.object({ twoFactorRequired: z.literal(false), accountIndex: z.number().int().min(0).max(4), user: AuthUserSummary }),
  ])
  .meta({
    id: "AuthSignInResponse",
    description: "Result of email/password or 2FA sign-in",
    examples: [
      {
        twoFactorRequired: false,
        accountIndex: 0,
        user: { id: "01950000-0000-7000-8000-000000000001", email: "ada@example.com", name: "Ada Lovelace", image: null },
      },
    ],
  });
export type AuthSignInResponse = z.infer<typeof AuthSignInResponse>;

export const ChangePasswordRequest = z
  .strictObject({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(256),
    revokeOtherSessions: z.boolean().optional(),
  })
  .meta({
    id: "ChangePasswordRequest",
    description: "Change the signed-in user's password",
    examples: [{ currentPassword: "old-password-123", newPassword: "new-strong-password-456", revokeOtherSessions: true }],
  });
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

export const TwoFactorPasswordRequest = z
  .strictObject({
    password: z.string().min(1).max(256).optional(),
  })
  .meta({
    id: "TwoFactorPasswordRequest",
    description: "Current password confirmation (optional for passwordless accounts)",
    examples: [{ password: "correct-horse-battery-staple" }],
  });
export type TwoFactorPasswordRequest = z.infer<typeof TwoFactorPasswordRequest>;

export const TwoFactorEnableResponse = z
  .object({
    totpURI: z.string(),
    backupCodes: z.array(z.string()),
  })
  .meta({
    id: "TwoFactorEnableResponse",
    description: "TOTP provisioning URI for local QR rendering and single-use backup codes",
    examples: [{ totpURI: "otpauth://totp/Qotion:ada@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Qotion", backupCodes: ["abc-123"] }],
  });
export type TwoFactorEnableResponse = z.infer<typeof TwoFactorEnableResponse>;

export const TwoFactorVerifySetupRequest = z
  .strictObject({
    code: z.string().trim().min(6).max(16),
  })
  .meta({
    id: "TwoFactorVerifySetupRequest",
    description: "Verify a 6-digit TOTP code to complete 2FA enrollment",
    examples: [{ code: "123456" }],
  });
export type TwoFactorVerifySetupRequest = z.infer<typeof TwoFactorVerifySetupRequest>;

export const BackupCodesResponse = z
  .object({
    backupCodes: z.array(z.string()),
  })
  .meta({
    id: "BackupCodesResponse",
    description: "Newly generated single-use backup codes",
    examples: [{ backupCodes: ["CODE-ONE", "CODE-TWO"] }],
  });
export type BackupCodesResponse = z.infer<typeof BackupCodesResponse>;

export const SessionInfo = z
  .object({
    id: z.string(),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
    current: z.boolean(),
  })
  .meta({
    id: "SessionInfo",
    description: "Active session entry for the signed-in user",
    examples: [
      {
        id: "01950000-0000-7000-8000-000000000002",
        createdAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-01-31T00:00:00.000Z",
        ipAddress: "127.0.0.1",
        userAgent: "Mozilla/5.0",
        current: true,
      },
    ],
  });
export type SessionInfo = z.infer<typeof SessionInfo>;

export const SessionsListResponse = z
  .object({
    sessions: z.array(SessionInfo),
  })
  .meta({
    id: "SessionsListResponse",
    description: "All active sessions for the signed-in user",
    examples: [{ sessions: [] }],
  });
export type SessionsListResponse = z.infer<typeof SessionsListResponse>;

// Do not add .meta({ id }) on params schemas (fastify-swagger crashes in resolveLocalRef).
export const SessionIdParam = z.object({ sessionId: z.string().min(1).max(128) });
export type SessionIdParam = z.infer<typeof SessionIdParam>;

/** 32 random bytes in base64url (matches SetupToken in passkeys.ts) */
const SetupToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const FinishPasswordSetupRequest = z
  .strictObject({
    token: SetupToken,
    password: z.string().min(MIN_PASSWORD_LENGTH).max(256),
    account: SetupAccount.optional(),
  })
  .meta({
    id: "FinishPasswordSetupRequest",
    description: "Use a setup link to create the first account with a password or reset an existing user's password",
  });
export type FinishPasswordSetupRequest = z.infer<typeof FinishPasswordSetupRequest>;

export const FinishPasswordSetupResponse = z
  .object({
    twoFactorRequired: z.boolean(),
  })
  .meta({
    id: "FinishPasswordSetupResponse",
    description: "Result of setting a password through a setup link",
    examples: [{ twoFactorRequired: false }],
  });
export type FinishPasswordSetupResponse = z.infer<typeof FinishPasswordSetupResponse>;

export const VerifyEmailRequest = z
  .strictObject({
    token: z.string().min(16).max(128),
  })
  .meta({
    id: "VerifyEmailRequest",
    description: "Email verification token from the verification link",
    examples: [{ token: "EXAMPLE-verify-token-0123456789" }],
  });
export type VerifyEmailRequest = z.infer<typeof VerifyEmailRequest>;
