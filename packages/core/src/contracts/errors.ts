import { z } from "zod";

// The wire `code` is a plain string so old clients tolerate new codes; this KNOWN list is additive only.
export const ErrorCode = z
  .enum([
    "VALIDATION_FAILED",
    "UNAUTHENTICATED",
    "FORBIDDEN",
    "NOT_FOUND",
    "CONFLICT",
    "STALE_VERSION",
    "RATE_LIMITED",
    "INTERNAL",
    "ACCOUNT_REQUIRED",
    "ACCOUNT_NOT_SIGNED_IN",
    "ACCOUNT_MISMATCH",
    "IDEMPOTENCY_CONFLICT",
    "SIGNUP_CLOSED",
    "ACCOUNT_LIMIT",
    "ORIGIN_REJECTED",
    "UNSUPPORTED_MEDIA_TYPE",
    "PAYLOAD_TOO_LARGE",
    "NOT_READY",
    "PAGE_TRASHED",
    "NOT_TRASHED",
    "INVALID_PARENT",
    "FILE_TOO_LARGE",
    "FILE_TYPE_MISMATCH",
    "UPLOAD_EXPIRED",
    "UPLOAD_CLOSED",
    "QUERY_TOO_LONG",
    "DOC_TOO_LARGE",
    "INVITE_INVALID",
    "INVITE_EXPIRED",
    "INVITE_USED",
    "INVITE_REVOKED",
    "INVITE_EMAIL_MISMATCH",
    "ROLE_NOT_ALLOWED",
    "LAST_OWNER",
    "INVALID_TOKEN",
    "WORKSPACE_REQUIRED",
    "IMPORT_SOURCE_FAILED",
    "IMPORT_SOURCE_UNAVAILABLE",
    "PUSH_ENDPOINT_NOT_ALLOWED",
    "SUBTREE_TOO_LARGE",
    "LIMIT_EXCEEDED",
    "ANCHOR_QUOTE_MISMATCH",
    "ANCHOR_NOT_SYNCED",
    "ANCHOR_TEXT_GONE",
    "ANCHOR_HEAL_REFUSED",
    "THREAD_RESOLVED",
    "SETUP_LINK_INVALID",
    "PASSKEY_UNKNOWN",
    "PASSKEY_REJECTED",
    "PASSKEY_CONFIRM_REQUIRED",
    "SIGN_IN_AGAIN",
    "LAST_SIGN_IN_METHOD",
    "PAGE_LOCKED",
    "PAGE_NOT_LOCKED",
    "PAGE_LOCK_BLOCKED",
    "WRONG_LOCK_KEY",
  ])
  .meta({ id: "ErrorCode", description: "Error codes the server emits (readers must tolerate others)" });
export type KnownErrorCode = z.infer<typeof ErrorCode>;

export const ERROR_STATUS: Readonly<
  Record<KnownErrorCode, 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 429 | 500 | 503>
> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  STALE_VERSION: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  ACCOUNT_REQUIRED: 400,
  ACCOUNT_NOT_SIGNED_IN: 401,
  ACCOUNT_MISMATCH: 409,
  IDEMPOTENCY_CONFLICT: 409,
  SIGNUP_CLOSED: 403,
  ACCOUNT_LIMIT: 409,
  ORIGIN_REJECTED: 403,
  UNSUPPORTED_MEDIA_TYPE: 415,
  PAYLOAD_TOO_LARGE: 413,
  NOT_READY: 503,
  PAGE_TRASHED: 409,
  NOT_TRASHED: 409,
  INVALID_PARENT: 400,
  FILE_TOO_LARGE: 413,
  FILE_TYPE_MISMATCH: 400,
  UPLOAD_EXPIRED: 403,
  UPLOAD_CLOSED: 409,
  QUERY_TOO_LONG: 400,
  DOC_TOO_LARGE: 400,
  INVITE_INVALID: 404,
  INVITE_EXPIRED: 410,
  INVITE_USED: 410,
  INVITE_REVOKED: 410,
  INVITE_EMAIL_MISMATCH: 403,
  ROLE_NOT_ALLOWED: 403,
  LAST_OWNER: 409,
  INVALID_TOKEN: 401,
  WORKSPACE_REQUIRED: 400,
  IMPORT_SOURCE_FAILED: 500,
  IMPORT_SOURCE_UNAVAILABLE: 400,
  PUSH_ENDPOINT_NOT_ALLOWED: 400,
  SUBTREE_TOO_LARGE: 400,
  LIMIT_EXCEEDED: 409,
  ANCHOR_QUOTE_MISMATCH: 400,
  ANCHOR_NOT_SYNCED: 409,
  ANCHOR_TEXT_GONE: 409,
  ANCHOR_HEAL_REFUSED: 409,
  THREAD_RESOLVED: 409,
  SETUP_LINK_INVALID: 410,
  PASSKEY_UNKNOWN: 404,
  PASSKEY_REJECTED: 400,
  PASSKEY_CONFIRM_REQUIRED: 403,
  SIGN_IN_AGAIN: 403,
  LAST_SIGN_IN_METHOD: 409,
  PAGE_LOCKED: 409,
  PAGE_NOT_LOCKED: 409,
  PAGE_LOCK_BLOCKED: 409,
  WRONG_LOCK_KEY: 403,
};

export const ApiError = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      details: z.unknown().optional(),
      requestId: z.string().optional(),
    }),
  })
  .meta({
    id: "ApiError",
    description: "Standard error body for every non-2xx /api response",
    examples: [{ error: { code: "NOT_FOUND", message: "Not found" } }],
  });
export type ApiError = z.infer<typeof ApiError>;

// Databases: no new error codes. These reasons ride in `details.reason` of existing codes, so older
// clients keep working and readers tolerate any other string.
export const DbValidationReason = z
  .enum([
    "IF_MATCH_REQUIRED",
    "TITLE_TYPE_IMMUTABLE",
    "CONVERSION_TOO_LARGE",
    "ROW_TOO_LARGE",
    "FORMULA_CYCLE",
    "LAST_OWN_VIEW",
    "BAD_ANCHOR",
    "LIMIT_PROPERTIES",
    "LIMIT_VIEWS",
    "INVALID_VALUE",
    "UNKNOWN_PROPERTY",
    "FORMULA_NOT_WRITABLE",
    "INLINE_NEEDS_PAGE",
    "VIEW_ID_MISMATCH",
    // FormulaError codes (core domain), reported as-is for a rejected formula.
    "FORMULA_TOO_LONG",
    "FORMULA_TOO_DEEP",
    "FORMULA_TOO_LARGE",
    "FORMULA_SYNTAX",
    "FORMULA_BUDGET",
  ])
  .meta({
    id: "DbValidationReason",
    description: "`details.reason` of a database 400 VALIDATION_FAILED (readers must tolerate other strings)",
    examples: ["BAD_ANCHOR"],
  });
export type DbValidationReason = z.infer<typeof DbValidationReason>;

export const DbConflictReason = z
  .enum(["PARENT_TRASHED"])
  .meta({
    id: "DbConflictReason",
    description: "`details.reason` of a database 409 PAGE_TRASHED: the row's database is in the trash",
    examples: ["PARENT_TRASHED"],
  });
export type DbConflictReason = z.infer<typeof DbConflictReason>;
