import { AsyncLocalStorage } from "node:async_hooks";
import { GOOGLE_EMAIL_TAKEN } from "./port.ts";

interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

/** Better Auth's failure for a known email whose account has no such Google login; it says so also for an unverified email */
const NOT_LINKED = "account_not_linked";

const callback = new AsyncLocalStorage<{ emailVerified: boolean }>();

export function googleProvider(client: GoogleClient) {
  return {
    ...client,
    mapProfileToUser: (profile: { email_verified: boolean }) => {
      const current = callback.getStore();
      if (current !== undefined) current.emailVerified = profile.email_verified === true;
      return {};
    },
  };
}

/** Names the "email already has an account" failure, and only when Google vouches that this person owns the email */
export async function withEmailTaken(handle: () => Promise<Response>): Promise<Response> {
  const seen = { emailVerified: false };
  const res = await callback.run(seen, handle);
  const query = new URL(res.headers.get("location") ?? "", "http://app.invalid").searchParams;
  if (!seen.emailVerified || !query.getAll("error").includes(NOT_LINKED)) return res;
  return new Response(null, { status: 302, headers: { location: `/sign-in?error=${GOOGLE_EMAIL_TAKEN}` } });
}
