// What the sidebar tells the user when a request fails: never a raw error code.
import { toastStore } from "../../common/ui/index.ts";
import { ApiError } from "../../common/api/index.ts";
import { isOfflineError } from "../../common/offline/errors.ts";

export const OFFLINE_TEXT = "You're offline — this needs a connection";
const GENERIC_TEXT = "Something went wrong. Please try again.";
const CODE_TEXT: Readonly<Record<string, string>> = {
  NOT_FOUND: "That page no longer exists",
  FORBIDDEN: "You don't have permission to do that",
  LAST_OWNER: "The last owner cannot leave",
  INVALID_PARENT: "A page can't be moved inside itself",
  PAGE_TRASHED: "That page is in Trash",
  PAGE_LOCKED: "That page, or one inside it, is locked with a password",
  // The page is where the user wanted it; nothing to say.
  NOT_TRASHED: "",
};
const RAW_CODE = /^[A-Z][A-Z0-9_]+$/;

function isOffline(err: unknown): boolean {
  return isOfflineError(err) || (err instanceof ApiError && err.code === "NETWORK");
}

export function errorMessage(err: unknown): string {
  if (isOffline(err)) return OFFLINE_TEXT;
  if (!(err instanceof Error)) return "Could not update the page tree";
  // ApiError carries the server's developer message, so known codes are mapped first.
  const mapped = err instanceof ApiError ? CODE_TEXT[err.code] : undefined;
  if (mapped !== undefined) return mapped;
  if (!RAW_CODE.test(err.message)) return err.message;
  return CODE_TEXT[err.message] ?? GENERIC_TEXT;
}

/** A failed action is a toast next to what the user did; `state.error` is for load failures only. */
export function reportError(err: unknown): void {
  const message = errorMessage(err);
  if (message === "") return;
  toastStore.clear();
  toastStore.show({ message });
}
