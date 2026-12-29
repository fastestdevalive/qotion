# 0015: Passkey sign-in, with one-time setup links from the server

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** maintainers
- **Supersedes:** none (extends ADR-0003)
- **Affects contracts:** DB schema, REST

## Context

Google was the only product sign-in (ADR-0003), so a person running Qotion for themselves had to create a Google
OAuth client before they could get in at all. Passkeys need no outside service and no stored secret, but they raise
two questions that Google answered for us: who may create an account, and how someone gets back in after losing the
device.

## Decision

1. **Plugin:** `@better-auth/passkey`, pinned to the version of `better-auth`, behind the `Auth` port. Its own HTTP
   endpoints stay unmounted; `/api/v1` routes call it in process.
2. **Ceremonies:** relying party = host name of `APP_URL`, origin = `APP_URL`, discoverable credentials, user
   verification required both ways. A challenge is bound to one user or one setup link. Off when `APP_URL` is an IP
   address or plain http on anything but `localhost`, because browsers refuse passkeys there.
3. **No open sign-up.** The first account needs a one-time link that the server prints to its log at start, or
   `dist/setup-link.js`. The link stops working as soon as any user exists.
4. **Recovery** is the same link for an existing user: `dist/setup-link.js --email <address>`. It adds a passkey and
   signs in; it removes nothing.
5. **Links:** 256 random bits after `#`, so they reach no request log. The database keeps a SHA-256 hash, for one
   hour. A link is used up in the transaction that stores the user, the passkey and the session.
6. **Setup links skip `SIGNUP_MODE`.** Only someone who can read the server's log or run commands on it has one.
   Every other sign-up still goes through the gate.
7. **The email of the first account is unverified** and stays so: it never matches an invitation, a Google account or
   an email notification.
8. **Host names:** each passkey is stored with the host name it was created for (`rp_id`). Only passkeys of the current
   host count as a way to sign in; Settings lists the others and names their host.
9. The last way to sign in cannot be removed. A Google account counts only while Google is configured. A passkey of
   another host can always go while something usable remains. When nothing usable remains it stays too: the server may
   move back to that host, and the passkey is then the only way in.
10. **Adding or removing a passkey needs more than an open session**, which lasts 30 days. The server checks it:
    - A user with a passkey for the current host signs a new challenge with one of their own passkeys right before the
      change. The challenge is stored under the session and the exact change (add, or remove this passkey), works once,
      for 5 minutes, and opens no session. A recent sign-in does not replace it.
    - A user without one needs a session made in the last 5 minutes. The app sends them through Google again.
    - The first passkey made through a setup link needs neither: the link is the authorisation.
    Better Auth's own check always opens a session, so this one calls `@simplewebauthn/server`, the library behind it.
11. **Google sign-in with the email of an existing account** that has no such Google login is refused, with a message
    of its own. It is shown only when Google says this person has verified the email, so it tells them nothing about
    anyone else's address. With an unverified Google email the answer is the general one.

## Consequences

- Whoever can read the server log of an empty install can claim it. That person can already read its database.
- Passkeys belong to the host name. Changing the host in `APP_URL` makes them unusable until a recovery link adds
  new ones, or until the host changes back.
- For a user with Google only, the check is as strong as the Google session in the same browser: Google may let them
  through without asking anything.
- Someone who lost their only passkey for this host cannot remove it with Google alone. A recovery link adds a new
  passkey, and that one confirms the removal.
- A second person still needs Google: invitations do not create passkey accounts.
- Removing a passkey does not end sessions that are already open.
- Enforced by route tests with a software authenticator (foreign origin, replay, missing user verification, someone
  else's challenge, parallel links, a confirmation used for another change, user or session, a moved host, database
  errors) and by a browser test with a virtual one.

## Alternatives considered

- **No sign-in for a single user:** every page open in the same browser, and every device on the same network, could
  reach the notes, and MCP consent and API tokens need a user.
- **Passwords:** they need hashing rules, resets and mail, or a second factor, to be as safe.
- **A recent sign-in as the only check:** simpler, but with a Google session open in the same browser it is one click,
  also for someone who has a passkey.
- **Open passkey sign-up on an empty server:** the first visitor would own it
