import type {
  ConsentId,
  PasskeyAssertion,
  PasskeyAttestation,
  PasskeyCreationOptions,
  PasskeyRequestOptions,
  SetupAccount,
  UserId,
  UserRole,
} from "@tn/core/contracts";
import type { Db } from "../../db/client.ts";

/** Better Auth never leaks past infra/auth: everything here is our own shape. */
export type AuthUser = {
  id: UserId;
  email: string;
  name: string;
  image: string | null;
  role?: UserRole;
  twoFactorEnabled?: boolean;
  emailVerified?: boolean;
};

export interface AdminUserRecord {
  id: UserId;
  name: string;
  email: string;
  image: string | null;
  role: UserRole;
  twoFactorEnabled: boolean;
  banned: boolean;
  banReason: string | null;
  banExpires: string | null;
  createdAt: string;
}

export interface UserSessionInfo {
  id: string;
  createdAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
}

export interface EmailAuthResult {
  twoFactorRequired: boolean;
  user?: AuthUser;
  setCookie: Headers;
}

export interface FinishPasswordSetup {
  /** Tells this link from any other, without being the token itself */
  linkId: string;
  /** Uses the link up inside the transaction that creates/updates the user */
  claim(tx: Pick<Db, "orm">): Promise<SetupOwner>;
  password: string;
}
export type DeviceAccount = { index: number; user: AuthUser; sessionId: string; signedInAt: Date };
export type ResolvedSession = { user: AuthUser; sessionId: string; accountIndex: number; signedInAt: Date };
export type SignupGate = (email: string) => Promise<boolean>;

export interface OAuthValidatedQuery {
  clientId: string;
  clientName: string;
  redirectUri: string;
}

export interface OAuthAccessTokenClaims {
  userId: UserId;
  clientId: string;
  consentId: ConsentId;
  expiresAt: Date;
}

export type ConsentResolver = (userId: UserId, clientId: string) => Promise<ConsentId | null>;

export interface AuthOAuth {
  validateQuery(oauthQuery: string): Promise<OAuthValidatedQuery | null>;
  acceptConsent(input: { headers: Headers; oauthQuery: string; accept: boolean }): Promise<{ redirectUri: string }>;
  revokeTokens(userId: UserId, clientId: string): Promise<void>;
  /** The user of the device's active (most recently signed-in) session cookie, or null when there is none. */
  activeSessionUserId(headers: Headers): Promise<UserId | null>;
  clientNames(clientIds: string[]): Promise<Map<string, string>>;
  verifyAccessToken(token: string): Promise<OAuthAccessTokenClaims | null>;
  setConsentResolver(fn: ConsentResolver): void;
  authServerMetadata(request: Request): Promise<Record<string, unknown>>;
}

/** What a passkey check stands for. An answer given for one session and purpose is refused for any other */
export interface PasskeyConfirmScope {
  userId: UserId;
  sessionId: string;
  purpose: string;
}

/** Whom a setup link signs in: an existing user, or the first account, which `finishSetup` creates */
export type SetupOwner = AuthUser | SetupAccount;

export interface FinishSetup {
  /** Tells this link from any other, without being the token itself */
  linkId: string;
  /** Uses the link up. Runs in the transaction that stores the passkey, so a failure gives the link back */
  claim(tx: Pick<Db, "orm">): Promise<SetupOwner>;
  response: PasskeyAttestation;
}

/** `start*` returns the options for the browser, with the challenge cookie its `finish*` needs unless it says otherwise */
export interface AuthPasskeys {
  /** The host name every passkey made here belongs to; browsers offer them nowhere else */
  readonly rpId: string;
  startSignIn(headers: Headers): Promise<{ options: PasskeyRequestOptions; setCookie: Headers }>;
  finishSignIn(headers: Headers, response: PasskeyAssertion): Promise<Headers>;
  /** Asks a signed-in user for a passkey of theirs without signing in. Needs no cookie: the challenge is kept per session */
  startConfirm(scope: PasskeyConfirmScope): Promise<PasskeyRequestOptions>;
  /** Throws PASSKEY_REJECTED; a challenge works once, for 5 minutes */
  finishConfirm(scope: PasskeyConfirmScope, response: PasskeyAssertion): Promise<void>;
  /** The caller must have confirmed the user: the challenge from here is all `finishAdd` asks for */
  startAdd(headers: Headers, user: AuthUser): Promise<{ options: PasskeyCreationOptions; setCookie: Headers }>;
  finishAdd(headers: Headers, user: AuthUser, response: PasskeyAttestation): Promise<void>;
  startSetup(headers: Headers, input: { linkId: string; owner: SetupOwner }): Promise<{ options: PasskeyCreationOptions; setCookie: Headers }>;
  /** Uses the link up, stores the passkey and signs in; all of it or nothing */
  finishSetup(headers: Headers, input: FinishSetup): Promise<Headers>;
}

/** The person owns this email at Google, and an account here has it without being connected to Google */
export const GOOGLE_EMAIL_TAKEN = "google_email_taken";

export interface Auth {
  /** In-process; HTTP mounts only the Google callback, which redirects with `error=GOOGLE_EMAIL_TAKEN` for that one case. */
  handle(request: Request): Promise<Response>;
  /** createdAt asc, tie session id. */
  listAccounts(headers: Headers): Promise<DeviceAccount[]>;
  /** Throws AppError. */
  resolveSession(headers: Headers, index: number, userId: UserId): Promise<ResolvedSession>;
  /** Returns Headers presenting the given session's multi-session cookie as the active cookie for BA endpoints. */
  headersForSession(headers: Headers, sessionId: string): Promise<Headers>;
  /** 60 s re-validation. */
  isSessionValid(sessionId: string): Promise<boolean>;
  /** Batch 60 s re-validation; returns the subset of `ids` that are neither expired nor revoked. */
  validSessionIds(ids: string[]): Promise<Set<string>>;
  /** Returns Set-Cookie headers; fires onSessionRevoked once. */
  signOut(headers: Headers, index: number, userId: UserId): Promise<Headers>;
  /** NOT_FOUND if unconfigured. */
  googleSignIn(headers: Headers, next: string): Promise<{ url: string; setCookie: Headers }>;
  signUpEmail(headers: Headers, body: { name: string; email: string; password: string }): Promise<{ user: AuthUser; setCookie: Headers }>;
  signInEmail(headers: Headers, body: { email: string; password: string }): Promise<EmailAuthResult>;
  verifyTwoFactorLogin(headers: Headers, body: { code: string; isBackupCode?: boolean; trustDevice?: boolean }): Promise<{ user: AuthUser; setCookie: Headers }>;
  changePassword(headers: Headers, body: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean }): Promise<{ setCookie: Headers }>;
  listUserSessions(userId: UserId, currentSessionId: string): Promise<UserSessionInfo[]>;
  revokeUserSession(userId: UserId, sessionId: string): Promise<void>;
  enableTwoFactor(headers: Headers, password?: string): Promise<{ totpURI: string; backupCodes: string[]; setCookie: Headers }>;
  verifyTwoFactorSetup(headers: Headers, code: string): Promise<{ setCookie: Headers }>;
  disableTwoFactor(headers: Headers, password?: string): Promise<{ setCookie: Headers }>;
  generateBackupCodes(headers: Headers, password?: string): Promise<{ backupCodes: string[] }>;
  finishPasswordSetup(headers: Headers, input: FinishPasswordSetup): Promise<{ twoFactorRequired: boolean; setCookie: Headers }>;
  adminListUsers(): Promise<AdminUserRecord[]>;
  adminCreateUser(body: { name: string; email: string; password: string; role: UserRole }): Promise<AdminUserRecord>;
  adminSetRole(userId: UserId, role: UserRole): Promise<AdminUserRecord>;
  adminBanUser(userId: UserId, reason?: string): Promise<AdminUserRecord>;
  adminUnbanUser(userId: UserId): Promise<AdminUserRecord>;
  adminRevokeUserSessions(userId: UserId): Promise<void>;
  adminDeleteUser(userId: UserId): Promise<void>;
  isUserBanned(userId: UserId): Promise<boolean>;
  getAllowPublicSignup(): Promise<boolean>;
  setAllowPublicSignup(allow: boolean, updatedBy: UserId): Promise<{ allowPublicSignup: boolean }>;
  onUserCreated(fn: (user: AuthUser) => Promise<void>): void;
  onSessionRevoked(fn: (e: { userId: UserId; sessionId: string }) => Promise<void>): void;
  notifySessionsRevoked(userId: UserId, sessionIds: readonly string[]): Promise<void>;
  /** Invite-only: a missing gate or a throw denies. */
  setSignupGate(fn: SignupGate | null): void;
  readonly capabilities: {
    google: boolean;
    testAuth: boolean;
    mcp?: boolean;
    passkey?: boolean;
    emailPassword?: boolean;
    twoFactor?: boolean;
    allowSignup?: boolean;
    emailVerification?: boolean;
  };
  /** For openapi securitySchemes. */
  readonly sessionCookieName: string;
  /** Present when `oauth.enabled` is true. */
  readonly oauth?: AuthOAuth;
  /** Absent when browsers would refuse passkeys at `appUrl` */
  readonly passkeys?: AuthPasskeys;
}
