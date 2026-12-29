# Runbook: running team-notes with Docker Compose

Placeholders only. Real secrets live in `.env` (git-ignored), never in this file or in commits.

## Profiles

| Command | Starts |
|---|---|
| `docker compose up -d db` | Postgres only (for local `pnpm dev:app`) |
| `docker compose --profile app up -d --build` | Postgres + the app image (`http://localhost:${APP_PORT:-3000}`) |
| `docker compose --profile dev up -d` | adds Mailpit (SMTP `127.0.0.1:1025`, UI `127.0.0.1:8025`) |
| `docker compose --profile s3 up -d` | adds MinIO (API `127.0.0.1:9000`, console `127.0.0.1:9001`) |

`db` runs with no profile. Every published port binds to `127.0.0.1`; nothing is reachable from the LAN directly.

## Required secrets (`.env`)

Compose refuses to start when these are unset (`${VAR:?…}`):

- `POSTGRES_PASSWORD`: used by Postgres and by the app's `DATABASE_URL`.
- `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`: only when the `s3` profile is used.

The app also needs (see `.env.example`):

- `BETTER_AUTH_SECRET`, `INVITE_SECRET`: at least 32 characters, never `change-me…`.
- `APP_URL`: the origin the browser uses. Compose defaults it to `http://localhost:${APP_PORT:-3000}`; any non-loopback origin (the Tailscale `*.ts.net` URL) must be https. Production accepts plain-http loopback only with `LOCAL_RELEASE=1`, which compose pins because it publishes the port on 127.0.0.1 only; a production server started outside compose needs https.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`: required when `PUSH=webpush` (the default in `.env.example`); run `pnpm vapid:gen` to generate them.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`: optional; without them people sign in with passkeys only (see `google-oauth.md`).

## Sign-up policy: `SIGNUP_MODE`

Applies to every sign-up except the first-account link below.

- `open`: any verified Google account can create a user.
- `domain:<a.com>,<b.com>`: only verified emails whose domain exactly matches a listed domain. Entries are lower-cased; empty entries are refused.
- `invite-only`: new users need the invite gate; with no gate, every new sign-up is denied.

## First account and lost passkey

Without Google sign-in, accounts are opened with one-time links. A link works once, for one hour; the database keeps only its hash.

- **First account:** while there are no users, the server logs `No accounts yet. Open this link …` at start. `docker compose exec app node dist/setup-link.js` prints another one. All first-account links stop working once any account exists.

### Lost passkey

```sh
docker compose exec app node dist/setup-link.js --email <address>
```

The link lets that person create a new passkey for their account and signs them in. Anyone who opens it gets into the account, so send it privately. A newer link for the same person replaces the older one. Afterwards, remove the lost passkey in **Settings**, under **My account**; the new passkey confirms it. This also goes for someone who has Google sign-in as well: while a passkey for this address is listed, only a passkey can change the list. Removing it does not end sessions that are already open; to sign that person out everywhere, run:

```sh
docker compose exec db psql -U tn -d tn -c "DELETE FROM session USING \"user\" u WHERE session.user_id = u.id AND u.email = '<address>'"
```

The same command is the way back in after the host name in `APP_URL` changes, because passkeys belong to the host name (see [install.md](install.md#when-app_url-changes)). In a source checkout started with compose, add `--profile app`.

## Session lifetime

A session lasts 30 days from sign-in (`SESSION_EXPIRES_IN_SECONDS`, `apps/server/src/infra/auth/cookies.ts`), then that account must sign in again. There is no sliding refresh: sessions are resolved from the device cookies, never through Better Auth's `getSession`, so activity does not extend them.

## `TRUST_PROXY` and the two-hop chain

Requests reach the app along this path:

`browser → tailscale serve (adds X-Forwarded-For) → Docker gateway 172.31.250.1 → app container`

So the only trusted proxy the app sees is the Docker gateway. Compose sets `TRUST_PROXY: 172.31.250.1` for the app, which equals the pinned `tn` network gateway. Rules:

- `TRUST_PROXY` must be IP or CIDR entries. `*`, `true`, `0.0.0.0/0` and `::/0` are refused.
- If the gateway address changes, change both `compose.yaml` (subnet/gateway/`TRUST_PROXY`) together.
- Client IPs for rate limiting come from `X-Forwarded-For` only when the peer is in `TRUST_PROXY`.

### Verify the chain (two tailnet devices)

After first boot, open `APP_URL` from two tailnet devices and check the app's request log: each device must show its own client IP, and the two IPs must differ. If both show the gateway address `172.31.250.1`, `TRUST_PROXY` does not match the peer (Docker Desktop), and every client shares one stage-A and one `auth` rate-limit bucket. Fix the `TRUST_PROXY` and gateway pairing in `compose.yaml` before inviting the team.

## First boot

1. `cp .env.example .env` and fill in the required values above, including `APP_URL` for a tailnet deployment (uncomment it; a non-loopback origin must be https). Leave the commented dev-only keys (`NODE_ENV`, `HOST`, `PORT`, `DATABASE_URL`, `API_DOCS`, `WEB_DIST_DIR`, `STORAGE`) commented: compose pins `NODE_ENV`, `HOST`, `PORT`, `DATABASE_URL`, `TRUST_PROXY`, `LOCAL_RELEASE`, `API_DOCS=off`, `WEB_DIST_DIR=/app/web` and `STORAGE=local:/app/.data/files` for the app container, because the container reads `.env` too and a dev value there would turn API docs on, break the web build lookup, or point uploads at the read-only root FS.
2. `docker compose up -d db` and wait until `docker compose ps` shows `db` healthy.
3. `docker compose --profile app up -d --build`. The app refuses to boot on invalid env; the error names the key, never the value.
4. Check `curl -fsS http://localhost:${APP_PORT:-3000}/healthz`.
5. Expose it on the tailnet: `pnpm tailscale:serve` (see `tailscale.md`).

## Logs and state

- `docker compose logs -f app` for the app; `docker compose logs -f db` for Postgres.
- Secrets and SQL are never logged.
- The database lives in the named volume `pgdata`; other app state lives in the named volume `appdata` (`/app/.data`). `docker compose down` keeps them; `docker compose down -v` deletes them.
- Uploaded files (local `STORAGE`) live in a plain host folder bind-mounted at `/app/.data/files`: `QOTION_FILES_DIR` in `.env`, default `~/qotion-data/files`. Create it before the first `up` (`mkdir -p ~/qotion-data/files`). It is a normal folder, easy to back up, and untouched by `down -v`. Moving from an older setup that kept files inside `appdata`: stop the app, copy once with `docker run --rm -v tn_appdata:/from -v "$QOTION_FILES_DIR":/to node:26-bookworm-slim cp -a /from/files/. /to/`, then start it again.

## Container hardening and image digests

The app container runs as `node` with `cap_drop: [ALL]`, `no-new-privileges`, a read-only root filesystem and a tmpfs `/tmp`; only the `appdata` volume (`/app/.data`) and the files bind mount (`/app/.data/files`) are writable. If a future feature needs another writable path, add a volume for it instead of dropping `read_only`.

Base images are pinned by digest (`Dockerfile`, `compose.yaml`: `node:26-bookworm-slim`, `postgres:17`, `axllent/mailpit`), so a rebuild never pulls a different image. To update on purpose: `docker buildx imagetools inspect <image:tag>`, copy the top-level `Digest:` into every place the image is named, rebuild, and run the smoke gate. The MinIO tag is not digest-pinned yet (its registry digest was not resolvable when this was written); pin it the same way before using the `s3` profile in production.

## Notifications

Push, email and the bell are described in `notifications.md`: the `PUSH`, `VAPID_*` and `SMTP_URL` keys, `pnpm vapid:gen`, Mailpit for local mail and Resend for real mail, iOS Home Screen setup, shared devices and the delivery limits (20 immediate pushes and 20 immediate emails per recipient per hour).

Operational checks:

- After changing `VAPID_*` keys, recreate the app container so it reads them: `docker compose --profile app up -d`.
- Push subscriptions that the push service reports as gone are removed automatically; nothing to clean up by hand.
- Logs show push and email refusals by endpoint host and counts, never subscription keys or the SMTP password.

## Backup and restore

**Risk:** the only copy of Qotion data is the Postgres volume (`pgdata`) and the uploaded-files folder (`QOTION_FILES_DIR`, default `~/qotion-data/files`) on the host. A backup of your home folder may cover the files folder but not `pgdata`, which sits inside Docker's VM disk. A disk failure, a deleted volume or a stolen machine loses everything since the last backup.

**Mitigation:** run the two commands below after each working session and keep the output off the host (a second disk or another machine you control). They use the compose project name `tn`, so the database volume is `tn_pgdata`.

Database dump (custom format, restorable with `pg_restore`):

```sh
docker compose exec -T db pg_dump -U tn -Fc tn > qotion-$(date +%F).dump
```

Files directory (uploads and attachments):

```sh
tar czf qotion-files-$(date +%F).tar.gz -C "${QOTION_FILES_DIR:-$HOME/qotion-data/files}" .
```

Restore (the app must be stopped first: `docker compose --profile app stop app`):

```sh
docker compose exec -T db dropdb -U tn --force tn     # replaces the current database
docker compose exec -T db createdb -U tn tn
docker compose exec -T db pg_restore -U tn -d tn --exit-on-error < qotion-<DATE>.dump
tar xzf <FILES-ARCHIVE> -C "${QOTION_FILES_DIR:-$HOME/qotion-data/files}"
```

**Before you start the app again**, close all Qotion tabs and app windows on every device, then clear Qotion's site data in every browser that has used it since the backup. A browser keeps a copy of the pages it opened and syncs it back as soon as the app is up, which undoes the restore for those pages. Clearing it also drops offline edits that were not synced yet.

```sh
docker compose --profile app up -d
```

- [ ] Restore is tested once on a scratch stack before you rely on it. A backup you have never restored is not a backup.
