import { z } from "zod";

export const Meta = z
  .object({
    serverVersion: z.string(),
    // Not a literal: an old client must still parse a newer server's answer to learn `minClientVersion`.
    protocol: z.number().int().min(1),
    minClientVersion: z.string(),
    capabilities: z.object({
      google: z.boolean(),
      testAuth: z.boolean(),
      mcp: z.boolean().optional(),
      passkey: z.boolean().optional(),
      emailPassword: z.boolean().optional(),
      twoFactor: z.boolean().optional(),
      allowSignup: z.boolean().optional(),
      emailVerification: z.boolean().optional(),
    }),
  })
  .meta({
    id: "Meta",
    description: "Server version, protocol version, and enabled capabilities",
    examples: [
      {
        serverVersion: "0.1.0",
        protocol: 1,
        minClientVersion: "0.1.0",
        capabilities: { google: false, testAuth: false, mcp: true },
      },
    ],
  });
export type Meta = z.infer<typeof Meta>;
