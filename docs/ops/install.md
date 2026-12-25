# Install Qotion on your own computer

This runs the published Qotion image with Postgres on `http://localhost:3000`. You need Docker with Compose; nothing else is installed on your computer. Google sign-in is the only way to sign in.

To build from the source code instead, see [Build it yourself](#build-it-yourself).

## 1. Create the Google OAuth client

The app uses a plain Google OAuth client, not the Firebase SDK, so there is no `google-services.json` or Firebase config to add.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and pick or create a project. A Firebase project works too: it is a Cloud project.
2. Under **Google Auth Platform → Branding**, set up the consent screen. Choose **External** and leave it in **Testing**.
3. Under **Audience → Test users**, add every Google account that will sign in.
4. Under **Clients**, create a client of type **Web application** with the authorised redirect URI `http://localhost:3000/api/auth/callback/google`.

## 2. Make a folder and add the client JSON

1. In the dialog shown after creating the client, click **Download JSON**. The file is named `client_secret_<id>.apps.googleusercontent.com.json`.
2. For an existing client: open it under **Clients**, click **Add secret**, then download the JSON for the new secret. Google shows a secret only when it is created.
3. Make a folder for Qotion and download the compose file into it:
   ```sh
   mkdir qotion && cd qotion
   curl -fLO https://github.com/fastestdevalive/qotion/releases/download/v0.0.2/compose.yaml
   ```
4. Move the JSON file into that folder. Keep its name.

The file holds a secret: never commit it or paste it anywhere.

## 3. Create `.env`

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/config" ghcr.io/fastestdevalive/qotion:0.0.2 \
  node setup/scripts/setup-env.ts --dir /config
```

This creates `.env`, generates the app secrets, database password and Web Push keys, and copies the client ID and secret from the JSON. It keeps values that are already set, except the two Google ones, which follow the JSON. It never prints them.

## 4. Start

```sh
docker compose up -d --wait
```

Open `http://localhost:3000` and sign in with Google. Use Chrome or Firefox: Safari does not keep secure cookies on plain-http localhost.

Stop with `docker compose down`. Your data is kept, in Docker volumes. To keep uploaded files in a folder of yours instead, create it and set `QOTION_FILES_DIR=/absolute/path` in `.env` before the first start. On Linux the folder must be writable by user id 1000: `sudo chown 1000 <folder>`.

## 5. Share it with your team over HTTPS (Tailscale)

Teammates on other computers need an https address. [Tailscale](https://tailscale.com) gives this computer one that only people in your tailnet can open; nothing is exposed to the internet.

1. Install Tailscale on this computer and sign in. In the [admin console](https://login.tailscale.com/admin/dns), turn on **MagicDNS** and **HTTPS Certificates**.
2. Serve the app over HTTPS (use the `APP_PORT` from `.env`; it is 3000 unless you changed it):
   ```sh
   tailscale serve --bg --https=443 http://127.0.0.1:3000    # https://<this-computer>.<tailnet>.ts.net
   tailscale serve --bg --https=8443 http://127.0.0.1:3000   # if 443 already serves something on this computer
   # On Linux, run these with sudo.
   tailscale serve status                          # shows the address
   ```
3. In `.env`, set `APP_URL` to that address, with `:8443` if you used it, e.g. `APP_URL=https://my-mac.example-tailnet.ts.net:8443`.
4. In your Google OAuth client, add `<APP_URL>/api/auth/callback/google` as an authorised redirect URI, and add each teammate's Google account as a test user.
5. Restart: `docker compose up -d`. Sign-in now works only at `APP_URL`, not at `localhost`.
6. Invite teammates to your tailnet (admin console → **Users** → **Invite**). They install Tailscale, sign in, and open `APP_URL`. To connect Claude, they follow **Settings → Connections** in Qotion.

More detail, checks and a dedicated name for Qotion: [`tailscale.md`](tailscale.md).

## Upgrade

1. Read the notes of the [new release](https://github.com/fastestdevalive/qotion/releases).
2. Back up the database and the uploaded files, and keep your current `compose.yaml` and `.env`:
   ```sh
   docker compose exec -T db pg_dump -U tn -Fc tn > qotion.dump
   docker compose exec -T app tar cz -C /app/.data/files . > qotion-files.tar.gz
   ```
3. Replace `compose.yaml` with the one from the new release, then run `docker compose up -d --wait`. The database is updated on start.

An upgraded database does not work with an older version. To go back, put the old `compose.yaml` back and restore the backup. This **replaces the current database**, so anything written since the backup is lost:

```sh
docker compose stop app
docker compose exec -T db dropdb -U tn --force tn
docker compose exec -T db createdb -U tn tn
docker compose exec -T db pg_restore -U tn -d tn --exit-on-error < qotion.dump
```

Before you start the app again, close all Qotion tabs and app windows on every device, then clear Qotion's site data in every browser that has used it since the backup. A browser keeps a copy of the pages it opened and syncs it back as soon as the app is up, which undoes the restore for those pages. Clearing it also drops offline edits that were not synced yet.

```sh
docker compose up -d --wait
docker compose exec -T app tar xz -C /app/.data/files < qotion-files.tar.gz    # only if files were lost
```

## Build it yourself

You need Node 26 or newer as well. Clone the repository, put the client JSON in its root (Git ignores it), then:

```sh
node scripts/setup-env.ts       # same as: pnpm setup:env
mkdir -p ~/qotion-data/files    # uploaded files are stored here
docker compose --profile app up -d --build
```

This uses the `compose.yaml` in the repository root, so add `--profile app` to the compose commands above.

## If something goes wrong

- **Port 3000 is taken:** set `APP_PORT=<port>` in `.env`, add `http://localhost:<port>/api/auth/callback/google` to the OAuth client, and use that port above.
- **`redirect_uri_mismatch`:** the redirect URI on the client must match the address in the browser exactly.
- **`access_denied`:** add the account as a test user.
- **The app does not start:** `docker compose logs app` names the invalid `.env` key.
- **Other devices:** a non-localhost address needs https; see step 5.
- **Signed out after setting `APP_URL`:** open the app at exactly `APP_URL`; `localhost` stops working for sign-in.
