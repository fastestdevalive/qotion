import type { ConsentId, UserId } from "@tn/core/contracts";

/** Better Auth never leaks past infra/auth: everything here is our own shape. */
export type AuthUser = { id: UserId; email: string; name: string; image: string | null };
export type DeviceAccount = { index: number; user: AuthUser; sessionId: string };
export type ResolvedSession = { user: AuthUser; sessionId: string; accountIndex: number };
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

export interface Auth {
  /** In-process; HTTP mounts only the Google callback. */
  handle(request: Request): Promise<Response>;
  /** createdAt asc, tie session id. */
  listAccounts(headers: Headers): Promise<DeviceAccount[]>;
  /** Throws AppError. */
  resolveSession(headers: Headers, index: number, userId: UserId): Promise<ResolvedSession>;
  /** 60 s re-validation. */
  isSessionValid(sessionId: string): Promise<boolean>;
  /** Batch 60 s re-validation; returns the subset of `ids` that are neither expired nor revoked. */
  validSessionIds(ids: string[]): Promise<Set<string>>;
  /** Returns Set-Cookie headers; fires onSessionRevoked once. */
  signOut(headers: Headers, index: number, userId: UserId): Promise<Headers>;
  /** NOT_FOUND if unconfigured. */
  googleSignIn(headers: Headers, next: string): Promise<{ url: string; setCookie: Headers }>;
  /** A single-use code (one minute) that signs the phone app in as `userId`, bound to a PKCE S256 challenge. */
  createAppCode(userId: UserId, codeChallenge: string): Promise<string>;
  /** Trades the code for a new session; returns its Set-Cookie headers. INVALID_TOKEN if it is unknown, used or not the caller's. */
  redeemAppCode(headers: Headers, input: { code: string; codeVerifier: string }): Promise<Headers>;
  onUserCreated(fn: (user: AuthUser) => Promise<void>): void;
  onSessionRevoked(fn: (e: { userId: UserId; sessionId: string }) => Promise<void>): void;
  /** Invite-only: a missing gate or a throw denies. */
  setSignupGate(fn: SignupGate | null): void;
  readonly capabilities: { google: boolean; testAuth: boolean; mcp?: boolean; appSignIn?: boolean };
  /** For openapi securitySchemes. */
  readonly sessionCookieName: string;
  /** Present when `oauth.enabled` is true. */
  readonly oauth?: AuthOAuth;
}
