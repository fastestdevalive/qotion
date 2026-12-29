import { z } from "zod";
import { UserId } from "../../ids.ts";
import { HttpsUrl } from "./accounts.ts";

export const MeResponse = z
  .object({
    user: z.object({
      id: UserId,
      email: z.string(),
      name: z.string(),
      image: HttpsUrl.nullable(),
      twoFactorEnabled: z.boolean().optional(),
      emailVerified: z.boolean().optional(),
      role: z.enum(["admin", "user"]).optional(),
    }),
    accountIndex: z.number().int().min(0).max(4),
  })
  .meta({
    id: "MeResponse",
    description: "Current pinned user profile and device account index",
    examples: [
      {
        user: {
          id: "01950000-0000-7000-8000-000000000001",
          email: "ada@example.com",
          name: "Ada Lovelace",
          image: null,
        },
        accountIndex: 0,
      },
    ],
  });
export type MeResponse = z.infer<typeof MeResponse>;

/** Display-name limit, the same 1..80 range as workspace and team names. */
export const DISPLAY_NAME_MAX = 80;

export const UpdateMeRequest = z
  .strictObject({
    name: z.string().trim().min(1).max(DISPLAY_NAME_MAX),
  })
  .meta({
    id: "UpdateMeRequest",
    description: "Set the signed-in user's display name (trimmed, 1 to 80 characters)",
    examples: [{ name: "Ada Lovelace" }],
  });
export type UpdateMeRequest = z.infer<typeof UpdateMeRequest>;
