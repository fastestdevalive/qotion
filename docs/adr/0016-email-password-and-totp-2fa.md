# 0016 — Email/Password Authentication and TOTP 2FA

- **Status:** Accepted
- **Date:** 2026-12-29
- **Builds on:** ADR 0015 (passkey sign-in & one-time setup links)

## Context

PR #12 introduced passkey sign-in and one-time server setup/recovery links (`setup-link.js`) so self-hosted Qotion instances no longer require Google OAuth. Users also want traditional email/password authentication and TOTP two-factor authentication (2FA), with:

- Strong password minimums (12+ characters) and no public first-user race.
- Password recovery that works even without an SMTP server.
- Consistent 2FA enforcement across both email/password and Google OAuth sign-in.
- Local in-browser TOTP QR code generation (never sending secrets to third-party QR APIs).
- Email verification when mail delivery is configured so strict email invitations work for password accounts.

## Decision

1. **Keep PR #12's passkey and one-time setup link model:**
   - First-account creation continues to use the server-issued setup link (`lockSignUps` inside a transaction), removing the race condition of allowing the first HTTP sign-up to become admin.
   - `POST /api/v1/setup/password` extends the same one-time setup link to either create the first account with a password or reset an existing account's password (`setup-link.js --email`), revoking existing sessions on reset.
2. **Email/Password via Better Auth:**
   - Enabled with `minPasswordLength: 12` and `autoSignIn: true`.
   - Public registration respects `SIGNUP_MODE` (`open`, `domains`, `invite-only`).
3. **TOTP 2FA via Better Auth's `twoFactor` plugin:**
   - Migration `0005_two_factor.sql` adds `user.two_factor_enabled` and `two_factor` (including lockout columns `verified`, `failed_verification_count`, and `locked_until`).
   - QR codes are rendered locally in the browser using `qrcode`.
   - Self-initiated 2FA setup/disable/password routes forward Better Auth's `Set-Cookie` headers and suppress premature `onSessionRevoked` WebSocket closes during `replaceSession()`.
4. **Google OAuth 2FA enforcement:**
   - In `enforceGoogleTwoFactor`, after Better Auth's Google callback creates a session, if `user.twoFactorEnabled === true`, the premature session is deleted, a Better Auth-compatible `2fa-*` challenge and attempt counter are stored in `verification`, the signed `two_factor` cookie is set, and the browser redirects to `/sign-in?two_factor=1`.
5. **Email verification when `MAILER !== "none"`:**
   - When mail delivery is enabled, sign-up sends a one-time verification link (`/verify-email?token=...`) and `AccountTab` shows a resend button until verified.
   - Once verified, password accounts satisfy `invitations/accept.ts`'s strict email check.

## Consequences

- Admin roles and the Users management screen are deferred to a follow-up PR so each PR stays small and easy to review.
- `two_factor` secrets and backup codes are encrypted by Better Auth using `BETTER_AUTH_SECRET`.
- Instances without `SMTP_URL` (`MAILER=none`) still work fully using setup/recovery links and passkeys or passwords.
