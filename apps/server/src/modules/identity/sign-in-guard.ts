import { MAX_DEVICE_ACCOUNTS } from "@tn/core/contracts";
import type { IncomingHttpHeaders } from "node:http";
import { AppError } from "../../errors.ts";
import type { Auth, AuthPasskeys } from "../../infra/auth/port.ts";
import { toWebHeaders } from "./http-adapters.ts";

/** Same `auth` bucket as `bucketFor("/api/auth/*")`, stated per route so the limit is explicit. */
export const AUTH_RATE_LIMIT = { bucket: "auth", max: 20, windowMs: 60_000, keyBy: "ip" } as const;

/** A device holds `MAX_DEVICE_ACCOUNTS`; one more sign-in would leave a live session no cookie points at (S2). */
export async function deviceIsFull(auth: Auth, req: { headers: IncomingHttpHeaders }): Promise<boolean> {
  return (await auth.listAccounts(toWebHeaders(req.headers))).length >= MAX_DEVICE_ACCOUNTS;
}

export async function assertDeviceHasRoom(auth: Auth, req: { headers: IncomingHttpHeaders }): Promise<void> {
  if (await deviceIsFull(auth, req)) throw new AppError("ACCOUNT_LIMIT");
}

export function requirePasskeys(auth: Pick<Auth, "passkeys">): AuthPasskeys {
  if (auth.passkeys === undefined) throw new AppError("NOT_FOUND");
  return auth.passkeys;
}
