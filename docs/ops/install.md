# Install Qotion on your own computer

This runs the published Qotion image with Postgres on `http://localhost:3000`. You need Docker with Compose; nothing else is installed on your computer. You sign in with a passkey (Touch ID, Windows Hello, a phone or a security key). [Google sign-in](#google-sign-in-optional) is optional, and needed only when other people join you.

To build from the source code instead, see [Build it yourself](#build-it-yourself).

## 1. Create `.env`

Make a folder for Qotion, download the compose file into it and create the settings:

```sh
mkdir qotion && cd qotion
curl -fLO https://github.com/fastestdevalive/qotion/releases/latest/download/compose.yaml
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/config" "$(grep -o 'ghcr.io/[^ ]*' compose.yaml)" \
  node setup/scripts/setup-env.ts --dir /config
```

This creates `.env` with the app secrets, database password and Web Push keys. It keeps values that are already set and never prints them.

## 2. Start

```sh
docker compose up -d --wait
```

Stop with `docker compose down`. Your data is kept, in Docker volumes. To keep uploaded files in a folder of yours instead, create it and set `QOTION_FILES_DIR=/absolute/path` in `.env` before the first start. On Linux the folder must be writable by user id 1000: `sudo chown 1000 <folder>`.

## 3. Create your account

While there are no accounts, the server prints a one-time link to its log each time it starts:

```sh
docker compose logs app | grep /setup
```

Open the link, enter your name and email, and confirm with your fingerprint, face or device PIN. Use Chrome or Firefox: Safari does not keep secure cookies on plain-http localhost.

The link works once, for one hour. For a new one, run `docker compose exec app node dist/setup-link.js`. Anyone who has the link can take the empty server, so do not share the log before you have used it.

- The email is shown to people you share a workspace with, and you need it to [get back in](runbook.md#lost-passkey) after losing your passkey. It is not verified: Qotion sends no mail to it, and it cannot accept invitations sent to that address (invite links work).
- Add a second passkey, for example on your phone, in **Settings**, under **My account**.
- Qotion asks for a passkey you already have before it adds or removes one. That way an open browser is not enough to change how you sign in.
- Passkeys belong to the host name in `APP_URL`. If you plan to use an https address (step 4), set it up before you create your account. If you already have one, see [When `APP_URL` changes](#when-app_url-changes). Passkeys do not work when `APP_URL` is an IP address.

## 4. Share it with your team over HTTPS (Tailscale)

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
4. Turn on [Google sign-in](#google-sign-in-optional): teammates cannot create an account with a passkey, only add one after their first sign-in.
5. Restart: `docker compose up -d`. Sign-in now works only at `APP_URL`, not at `localhost`. A passkey you made at `localhost` does not work there: see [When `APP_URL` changes](#when-app_url-changes).
6. Invite teammates to your tailnet (admin console → **Users** → **Invite**). They install Tailscale, sign in, and open `APP_URL`. To connect Claude, they follow **Settings → Connections** in Qotion.

More detail, checks and a dedicated name for Qotion: [`tailscale.md`](tailscale.md).

## When `APP_URL` changes

A passkey works only on the host name it was created for. After you change the host in `APP_URL`, for example from `localhost` to a Tailscale address, add a new one. A different port on the same host changes nothing.

1. Restart with the new address: `docker compose up -d`.
2. Print a link for your account, with the email you gave when you created it:
   ```sh
   docker compose exec app node dist/setup-link.js --email <address>
   ```
3. Open the link and create a passkey. It also signs you in. Your notes and your account stay the same.
4. In **Settings**, **My account**, the old passkey now says which host it works at. Remove it, or keep it in case you move back.

Everyone who signs in only with a passkey needs such a link. People who use Google sign in as before, once the new address is a redirect URI of the [Google client](#google-sign-in-optional).

## Google sign-in (optional)

The app uses a plain Google OAuth client, not the Firebase SDK, so there is no `google-services.json` or Firebase config to add.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and pick or create a project. A Firebase project works too: it is a Cloud project.
2. Under **Google Auth Platform**, **Branding**, set up the consent screen. Choose **External** and leave it in **Testing**.
3. Under **Audience**, **Test users**, add every Google account that will sign in.
4. Under **Clients**, create a client of type **Web application** with the authorised redirect URI `<APP_URL>/api/auth/callback/google`, which is `http://localhost:3000/api/auth/callback/google` unless you changed the address.
5. In the dialog shown after creating the client, click **Download JSON**. For an existing client: open it under **Clients**, click **Add secret**, then download the JSON for the new secret. Google shows a secret only when it is created.
6. Move the file into your Qotion folder and keep its name (`client_secret_<id>.apps.googleusercontent.com.json`). It holds a secret: never commit it or paste it anywhere.
7. Run the `setup-env.ts` command from step 1 again. It copies the client ID and secret into `.env` and keeps everything else. Then run `docker compose up -d`.

An account made with a passkey and a Google account stay separate, also when the email is the same: Google sign-in with that email is refused, and the sign-in page says why.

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

You need Node 26 or newer as well. Clone the repository, then:

```sh
node scripts/setup-env.ts       # same as: pnpm setup:env
mkdir -p ~/qotion-data/files    # uploaded files are stored here
docker compose --profile app up -d --build
```

This uses the `compose.yaml` in the repository root, so add `--profile app` to the compose commands above.

## If something goes wrong

- **Port 3000 is taken:** set `APP_PORT=<port>` in `.env` and use that port above. With Google sign-in, also add `http://localhost:<port>/api/auth/callback/google` to the OAuth client.
- **"This link doesn't work":** the setup link was used, is older than an hour, or an account already exists. Step 3 shows how to get a new one.
- **"Passkeys only work at this server's own address":** open Qotion at exactly `APP_URL`, for example `localhost` and not `127.0.0.1`.
- **`redirect_uri_mismatch`:** the redirect URI on the client must match the address in the browser exactly.
- **`access_denied`:** add the account as a test user.
- **The app does not start:** `docker compose logs app` names the invalid `.env` key.
- **Other devices:** a non-localhost address needs https; see step 4.
- **Signed out after setting `APP_URL`:** open the app at exactly `APP_URL`; `localhost` stops working for sign-in.
