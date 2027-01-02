import {
  ChangeLockKeyInput,
  LockPageInput,
  LockPageResponse,
  LockRevisionResponse,
  PageLockSource,
  PageLockState,
  PageResponse,
  RemovePageLockInput,
  SaveLockedBodyInput,
  WorkspacePageParams,
} from "@tn/core/contracts";
import type { z } from "zod";
import { routeSchema } from "../../../http/route-doc.ts";

function exampleOf<T>(schema: z.ZodType<T>): T {
  const examples: unknown = schema.meta()?.examples;
  return schema.parse(Array.isArray(examples) ? examples[0] : undefined);
}

const { envelope } = exampleOf(PageLockState);
const { page } = exampleOf(LockPageResponse);

export const pageLockRouteSchemas = {
  getPageLock: routeSchema({
    operationId: "getPageLock",
    summary: "Get the encrypted body of a locked page",
    description: "Returns the ciphertext and the password-wrapped key. Only a client that knows the password can read the body.",
    tags: ["pages"],
    auth: "session",
    params: WorkspacePageParams,
    response: { status: 200, schema: PageLockState, description: "The encrypted body", example: { envelope, revision: 1 } },
    errors: ["NOT_FOUND", "PAGE_NOT_LOCKED"],
  }),
  getPageLockSource: routeSchema({
    operationId: "getPageLockSource",
    summary: "Get the body to encrypt",
    description:
      "Returns the page's current body, a value that names it, and what still forbids the lock. " +
      "Databases, database rows and pages that are locked already are refused. Needs page.delete_forever.",
    tags: ["pages"],
    auth: "session",
    params: WorkspacePageParams,
    response: { status: 200, schema: PageLockSource, description: "The body and what forbids the lock", example: exampleOf(PageLockSource) },
    errors: ["NOT_FOUND", "FORBIDDEN", "PAGE_TRASHED", "PAGE_LOCKED", "PAGE_LOCK_BLOCKED"],
  }),
  lockPage: routeSchema({
    operationId: "lockPage",
    summary: "Lock a page with a password",
    description:
      "Stores the encrypted body and deletes the readable one with everything derived from it, in one transaction. " +
      "STALE_VERSION when the body changed since `base`: read the source again and retry. " +
      "Needs page.delete_forever, as nobody gets the page back without the password. Agents are refused.",
    tags: ["pages"],
    auth: "session",
    params: WorkspacePageParams,
    body: LockPageInput,
    response: { status: 200, schema: LockPageResponse, description: "The locked page", example: { page, revision: 1 } },
    errors: ["NOT_FOUND", "FORBIDDEN", "PAGE_TRASHED", "PAGE_LOCKED", "PAGE_LOCK_BLOCKED", "STALE_VERSION", "IDEMPOTENCY_CONFLICT"],
  }),
  saveLockedBody: routeSchema({
    operationId: "saveLockedBody",
    summary: "Save the encrypted body",
    description:
      "Replaces the encrypted body. STALE_VERSION when `baseRevision` is not the current one or the page was locked anew: " +
      "read the lock again, merge and retry. WRONG_LOCK_KEY without the write secret of this lock. Agents are refused.",
    tags: ["pages"],
    auth: "session",
    method: "PUT",
    params: WorkspacePageParams,
    body: SaveLockedBodyInput,
    response: { status: 200, schema: LockRevisionResponse, description: "The new revision", example: { revision: 2 } },
    errors: ["NOT_FOUND", "FORBIDDEN", "PAGE_TRASHED", "PAGE_NOT_LOCKED", "WRONG_LOCK_KEY", "STALE_VERSION"],
  }),
  changePageLockKey: routeSchema({
    operationId: "changePageLockKey",
    summary: "Change the password of a locked page",
    description: "Stores the same data key wrapped with a new password; the body is not encrypted again. Takes the write secret, as a save does. Agents are refused.",
    tags: ["pages"],
    auth: "session",
    method: "PUT",
    params: WorkspacePageParams,
    body: ChangeLockKeyInput,
    response: { status: 200, schema: LockRevisionResponse, description: "The new revision", example: { revision: 2 } },
    errors: ["NOT_FOUND", "FORBIDDEN", "PAGE_TRASHED", "PAGE_NOT_LOCKED", "WRONG_LOCK_KEY", "STALE_VERSION"],
  }),
  removePageLock: routeSchema({
    operationId: "removePageLock",
    summary: "Remove the lock of a page",
    description: "Stores the decrypted body, which the server can read, search and share again, and deletes the encrypted one. " +
      "Takes the write secret, as a save does. Agents are refused.",
    tags: ["pages"],
    auth: "session",
    params: WorkspacePageParams,
    body: RemovePageLockInput,
    response: { status: 200, schema: PageResponse, description: "The page without a lock", example: { page: { ...page, locked: undefined } } },
    errors: ["NOT_FOUND", "FORBIDDEN", "PAGE_TRASHED", "PAGE_NOT_LOCKED", "WRONG_LOCK_KEY", "STALE_VERSION", "DOC_TOO_LARGE", "IDEMPOTENCY_CONFLICT"],
  }),
};
