import { z } from "zod";
import { UserId } from "../../ids.ts";

const EXAMPLE_USER_ID = "01950000-0000-7000-8000-000000000001";

export const SafeNextPath = z
  .string()
  .max(2048)
  // eslint-disable-next-line no-control-regex -- intentionally rejects ASCII control chars in path
  .regex(/^\/(?![/\\])[^\\\u0000-\u001f]*$/)
  .meta({
    id: "SafeNextPath",
    description: "Relative app path starting with a single slash, no backslashes or control characters",
    examples: ["/u/0/w/my-workspace"],
  });
export type SafeNextPath = z.infer<typeof SafeNextPath>;

/** https-only URL for fields a client puts into `<img src>` or navigates to (no `javascript:`, `data:`, `http:`). */
export const HttpsUrl = z.url({ protocol: /^https$/ }).max(2048);

/** Accounts one device can hold (indexes 0..MAX-1; `X-TN-Account` and Better Auth's `maximumSessions` follow it). */
export const MAX_DEVICE_ACCOUNTS = 5;

export const DeviceAccount = z
  .object({
    index: z.number().int().min(0).max(MAX_DEVICE_ACCOUNTS - 1),
    userId: UserId,
    email: z.string(),
    name: z.string(),
    image: HttpsUrl.nullable(),
    twoFactorEnabled: z.boolean().optional(),
    emailVerified: z.boolean().optional(),
    role: z.enum(["admin", "user"]).optional(),
  })
  .meta({
    id: "DeviceAccount",
    description: "Signed-in account slot on the current device",
    examples: [
      {
        index: 0,
        userId: EXAMPLE_USER_ID,
        email: "ada@example.com",
        name: "Ada Lovelace",
        image: null,
      },
    ],
  });
export type DeviceAccount = z.infer<typeof DeviceAccount>;

export const AccountsResponse = z
  .object({
    accounts: z.array(DeviceAccount),
  })
  .meta({
    id: "AccountsResponse",
    description: "List of signed-in accounts on the current device",
    examples: [
      {
        accounts: [
          {
            index: 0,
            userId: EXAMPLE_USER_ID,
            email: "ada@example.com",
            name: "Ada Lovelace",
            image: null,
          },
        ],
      },
    ],
  });
export type AccountsResponse = z.infer<typeof AccountsResponse>;

export const GoogleSignInRequest = z
  .object({
    next: SafeNextPath,
  })
  .meta({
    id: "GoogleSignInRequest",
    description: "Request body to initiate Google OAuth sign-in",
    examples: [{ next: "/u/0/w/my-workspace" }],
  });
export type GoogleSignInRequest = z.infer<typeof GoogleSignInRequest>;

export const GoogleSignInResponse = z
  .object({
    url: HttpsUrl,
  })
  .meta({
    id: "GoogleSignInResponse",
    description: "Google OAuth authorization URL to redirect the browser to",
    examples: [{ url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=example" }],
  });
export type GoogleSignInResponse = z.infer<typeof GoogleSignInResponse>;

export const GoogleCallbackQuery = z
  .looseObject({
    code: z.string().optional(),
    state: z.string().optional(),
    error: z.string().optional(),
  })
  .meta({
    description: "Query parameters received on the Google OAuth callback",
    examples: [{ code: "4/0AY0e-g7example", state: "opaque-state-token" }],
  });
export type GoogleCallbackQuery = z.infer<typeof GoogleCallbackQuery>;

export const Redirect = z.null().meta({
  id: "Redirect",
  description: "Empty body for 302 redirect responses",
  examples: [null],
});
export type Redirect = z.infer<typeof Redirect>;
