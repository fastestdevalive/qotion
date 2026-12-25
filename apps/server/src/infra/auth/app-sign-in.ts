import crypto from "node:crypto";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

const CODE_TTL_MS = 60_000;
const CreateBody = z.object({ userId: z.string(), codeChallenge: z.string() });
const RedeemBody = z.object({ code: z.string(), codeVerifier: z.string() });
const StoredCode = z.object({ userId: z.string(), codeChallenge: z.string() });

const sha256 = (value: string): string => crypto.createHash("sha256").update(value).digest("base64url");
/** Only a hash is stored, so a read of the table yields no usable code. */
const identifierOf = (code: string): string => `tn-app-sign-in:${sha256(code)}`;

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Moves a sign-in from the system browser to the phone app. Google refuses to sign in inside an app's web
 * view, and the browser's cookies are not visible to the app, so the browser gets a single-use code and the
 * app trades it, with its PKCE verifier, for a session of its own. Called in-process only: `isHandleAllowed`
 * does not list these paths, so neither is reachable through Better Auth's router.
 */
export function appSignInPlugin() {
  return {
    id: "tn-app-sign-in" as const,
    endpoints: {
      createAppSignInCode: createAuthEndpoint("/tn-app-sign-in/code", { method: "POST", body: CreateBody }, async (ctx) => {
        const code = crypto.randomBytes(32).toString("base64url");
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: identifierOf(code),
          value: JSON.stringify(ctx.body),
          expiresAt: new Date(Date.now() + CODE_TTL_MS),
        });
        return ctx.json({ code });
      }),
      redeemAppSignInCode: createAuthEndpoint("/tn-app-sign-in/redeem", { method: "POST", body: RedeemBody }, async (ctx) => {
        const refuse = () => new APIError("UNAUTHORIZED", { code: "INVALID_TOKEN", message: "Invalid or used code" });
        // Consumed before the verifier is checked: a wrong guess burns the code.
        const row = await ctx.context.internalAdapter.consumeVerificationValue(identifierOf(ctx.body.code));
        if (row === null) throw refuse();
        const stored = StoredCode.parse(JSON.parse(row.value));
        if (!sameText(sha256(ctx.body.codeVerifier), stored.codeChallenge)) throw refuse();
        const user = await ctx.context.internalAdapter.findUserById(stored.userId);
        if (user === null) throw refuse();
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ sessionId: session.id });
      }),
    },
  };
}
