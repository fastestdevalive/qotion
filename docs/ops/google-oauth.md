# Google OAuth client setup

Optional: without it, people sign in with passkeys (see [`install.md`](install.md)). Placeholders only. Never paste real client IDs or secrets into this file.

## Create the client

1. In Google Cloud Console, create (or pick) a project and configure the OAuth consent screen.
2. Set the publishing status to **Testing** while the team is small; add team members as test users.
3. Create an OAuth client ID of type **Web application**.

## Redirect URIs

Add both, matching the origins you run the app on:

- Local dev: `http://localhost:<PORT>/api/auth/callback/google`
- Tailnet / production: `$APP_URL/api/auth/callback/google` (for example `https://<host>.<tailnet>.ts.net/api/auth/callback/google`)

Google requires `https://` on a real domain or `localhost`; a bare Tailscale IP is refused. Use the `ts.net` name from `tailscale.md`.

## Environment

Download the client's JSON, place it at the repository root and run `pnpm setup:env` (see [`install.md`](install.md)), or set these in `.env` yourself:

- `GOOGLE_CLIENT_ID=<from console>`
- `GOOGLE_CLIENT_SECRET=<from console>`

Both must be set together; with either missing, Google sign-in is disabled.

## Notes

- The app only accepts Google accounts whose profile reports `email_verified: true`.
- Testing mode limits sign-in to listed test users; that is expected until the app is published.
