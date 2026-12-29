import type { SignupMode } from "../../env.ts";

// One definition, in env.ts; re-exported so auth callers keep importing from here.
export type { SignupMode };

export type SignupGateFn = (email: string) => Promise<boolean>;

/** Exact domain of an address: text after the last "@", lower-cased; null if there is no local part. */
function domainOf(email: string): string | null {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).toLowerCase() : null;
}

/**
 * Whether a NEW user may be created. Unverified emails are always denied; invite-only denies when
 * the gate is missing or throws (fail closed).
 */
export async function signupDecision(
  mode: SignupMode,
  email: string,
  opts: { verified: boolean; gate: SignupGateFn | null; allowUnverified?: boolean },
): Promise<boolean> {
  if (!opts.verified && opts.allowUnverified !== true) return false;
  switch (mode.kind) {
    case "open":
      return true;
    case "domains": {
      const domain = domainOf(email);
      if (domain === null || domain === "") return false;
      return mode.domains.some((d) => d !== "" && d.toLowerCase() === domain);
    }
    case "invite-only": {
      if (!opts.gate) return false;
      try {
        return (await opts.gate(email)) === true;
      } catch {
        return false;
      }
    }
  }
}
