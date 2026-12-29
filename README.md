<div align="center">

<img src="apps/web/public/icons/icon.svg" width="72" alt="">

# Qotion

**The open-source, self-hosted Notion alternative that your AI agents can use too.**

<img src="https://img.shields.io/badge/license-MIT-191919?style=flat-square" alt="license: MIT">
<img src="https://img.shields.io/badge/self--hosted-Docker-191919?style=flat-square" alt="self-hosted: Docker">
<img src="https://img.shields.io/badge/MCP-built%20in-191919?style=flat-square" alt="MCP: built in">
<img src="https://img.shields.io/github/v/release/fastestdevalive/qotion?style=flat-square&label=version&color=191919" alt="latest version">

[Quick start](#quick-start) · [Features](#features) · [Architecture](#architecture) · [Connect Claude](#connect-claude) · [Docs](#documentation)

</div>

![A team home page in Qotion, with a cover, a checklist and an inline project database](docs/images/home.webp)

Qotion is a workspace for docs, databases and team discussion that runs on your own computer or server. Everyone edits together live, and Claude, Cursor and other agents work on the same pages with the access you give them.

## Features

| | |
|---|---|
| 📝 **Live pages** | Write together in real time, with callouts, checklists, tables, code and covers |
| 🗂️ **Databases** | Table, board, calendar and list views, with relations, rollups and formulas |
| 🤖 **MCP server** | Agents search, read, create and edit in the workspaces you choose |
| 💬 **Comments** | Threads, mentions and an inbox, with push and email alerts |
| 👥 **Teamspaces** | A shared area for each team and a private one for each person |
| ✨ **Templates** | Five built-in starting points, with live previews and one-step undo |
| ✈️ **Offline** | Pages you have opened stay editable and sync when you are back |
| 🔒 **Self-hosted** | One app container and Postgres, with your files on your own disk |

## Screenshots

<table>
<tr>
<td width="50%" valign="top">
<a href="docs/images/table.webp"><img src="docs/images/table.webp" alt="A task database grouped by area"></a>
<br><b>Databases</b><br>Every row is a page. Group, filter and sort it any way you like.
</td>
<td width="50%" valign="top">
<a href="docs/images/comments.webp"><img src="docs/images/comments.webp" alt="A launch brief with threaded comments"></a>
<br><b>Comments</b><br>Threads sit beside the sentence they are about.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/images/search.webp"><img src="docs/images/search.webp" alt="Search results for the word notes"></a>
<br><b>Search</b><br>Pages and database rows in one place, on <kbd>⌘K</kbd>.
</td>
<td width="50%" valign="top" align="center">
<img src="docs/images/mobile-page.webp" width="31%" alt="Team home on a phone">
<img src="docs/images/mobile-board.webp" width="31%" alt="Task board on a phone">
<img src="docs/images/mobile-calendar.webp" width="31%" alt="Content calendar on a phone">
<div align="left"><b>Mobile</b><br>The same workspace, laid out for a phone.</div>
</td>
</tr>
</table>

### Built with Qotion

Qotion comes with a template for each of these setups: open **Templates** in the sidebar, pick one and make it your own. The screenshots show finished examples.

<table>
<tr>
<td width="50%" valign="top">
<a href="docs/images/template-project-tracker.webp"><img src="docs/images/template-project-tracker.webp" alt="Project tracker board"></a>
<br><b>Project tracker</b><br>A board, a table and a calendar over one task list.
</td>
<td width="50%" valign="top">
<a href="docs/images/template-content-calendar.webp"><img src="docs/images/template-content-calendar.webp" alt="Content calendar month view"></a>
<br><b>Content calendar</b><br>Every post for every channel, on the day it goes out.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/images/template-personal-finance.webp"><img src="docs/images/template-personal-finance.webp" alt="Monthly budget table"></a>
<br><b>Personal finance</b><br>Rollups add up spending. Formulas show what is left.
</td>
<td width="50%" valign="top">
<a href="docs/images/template-habit-tracker.webp"><img src="docs/images/template-habit-tracker.webp" alt="Habit tracker in dark mode"></a>
<br><b>Habit tracker</b><br>A checkbox per day and a formula for the progress dots.
</td>
</tr>
<tr>
<td colspan="2" valign="top">
<a href="docs/images/template-second-brain.webp"><img src="docs/images/template-second-brain.webp" alt="Second brain board in dark mode"></a>
<br><b>Second brain</b><br>Notes move from the inbox to projects, areas and a library.
</td>
</tr>
</table>

## Quick start

You need Docker with Compose and a [Google OAuth client](docs/ops/install.md#1-create-the-google-oauth-client) for sign-in.

```sh
mkdir qotion && cd qotion
curl -fLO https://github.com/fastestdevalive/qotion/releases/latest/download/compose.yaml
# move the Google client's JSON file into this folder, then:
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/config" "$(grep -o 'ghcr.io/[^ ]*' compose.yaml)" \
  node setup/scripts/setup-env.ts --dir /config     # writes .env with fresh secrets
docker compose up -d --wait
```

Open `http://localhost:3000` in Chrome or Firefox and sign in.

- **First time?** Follow the [install guide](docs/ops/install.md) step by step.
- **Sharing with a team?** [Serve it over HTTPS with Tailscale](docs/ops/install.md#5-share-it-with-your-team-over-https-tailscale), without exposing it to the internet.
- **Coming from Notion?** Open **Templates → Import from Notion**, and your own AI app copies a page over with its text, databases and views. Admins can also [import a database from the command line](docs/ops/import.md).

## Connect Claude

```sh
claude mcp add --scope user --transport http qotion <your-qotion-address>/mcp
```

Run `/mcp` in Claude Code to sign in and pick the workspaces it may use. For Claude Desktop, Cursor and API tokens, see the [MCP guide](docs/ops/mcp.md) or **Settings → Connections** in the app.

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture-dark.svg">
  <img src="docs/images/architecture-light.svg" alt="People reach the Qotion server through the REST API, live updates and co-editing. AI agents reach it through the MCP server. Both pass the same permission checks and use the same services, backed by Postgres and file storage.">
</picture>

- **One server.** The API, live updates, co-editing, MCP and background jobs run in a single app container.
- **Agents are not a side door.** MCP tools call the same services as the web app, and access is checked again on every call.
- **Postgres does the heavy lifting.** It holds content, the search index and the job queue, so there is no Redis or search server to run.

| Layer | Built with |
|---|---|
| Web | React, Vite, BlockNote, Yjs |
| Server | Node.js, Fastify, Hocuspocus, Better Auth, MCP SDK |
| Data | Postgres, Drizzle, pg-boss |
| Shared | TypeScript and Zod contracts in `packages/core` |

More in the [architecture reference](docs/ARCHITECTURE.md) and [decision records](docs/adr/).

## Documentation

| Guide | What it covers |
|---|---|
| [Install](docs/ops/install.md) | Google sign-in, first run, sharing with your team, troubleshooting |
| [Changelog](CHANGELOG.md) | What changed in each release |
| [Runbook](docs/ops/runbook.md) | Backups, migrations, image digests, health checks |
| [Google OAuth](docs/ops/google-oauth.md) | OAuth client setup in detail |
| [Tailscale](docs/ops/tailscale.md) | HTTPS for your team, checks, a dedicated name |
| [Notion import](docs/ops/import.md) | Bringing a Notion database into Qotion |
| [MCP](docs/ops/mcp.md) | Connecting Claude, Cursor and other agents |
| [Phone app](docs/ops/mobile.md) | The Android and iOS app: installing, building, signing in |
| [Native phone apps](docs/ops/native-apps.md) | The Kotlin and Swift apps: signing in, building, installing |
| [Notifications](docs/ops/notifications.md) | Web Push keys and email |
| [Architecture](docs/ARCHITECTURE.md) | How the code is organised, with [decision records](docs/adr/) |
| [API reference](docs/api/v1.md) | The REST API |

## Development

```sh
pnpm install
pnpm setup:env                  # creates .env; add DATABASE_URL=postgres://tn:<POSTGRES_PASSWORD>@127.0.0.1:55433/tn
docker compose up -d db         # Postgres 17 on 127.0.0.1:55433 (add --profile dev for Mailpit)
pnpm dev:app                    # Fastify + Vite middleware on http://localhost:4319
```

For sign-in without Google during development or e2e runs:

```sh
TEST_AUTH=1 MAILER=memory PUSH=memory pnpm dev:app
```

See [CONTRIBUTING](CONTRIBUTING.md) to help, and [SECURITY](SECURITY.md) to report a vulnerability. To cut a release, see the [release runbook](docs/ops/release.md).

<details>
<summary>Checks to run before a change goes in</summary>

```sh
pnpm -r build                   # tsc + vite across packages/core, apps/web, apps/server
pnpm -r test                    # vitest across core, web, server (server needs DATABASE_URL)
pnpm typecheck:tools            # tsc for scripts, configs, and e2e
pnpm lint                       # eslint + stylelint + css line/import checks
pnpm lint:deps                  # dependency-cruiser layer and module boundaries
pnpm check:licenses             # allowlist + no @blocknote/xl-*
pnpm check:migrations           # drizzle-kit check
pnpm api:docs:check             # OpenAPI + docs/api/v1.md up to date
pnpm check:kotlin-gen           # OpenAPI Kotlin multiplatform client generation (requires JVM)
pnpm smoke                      # Playwright CUJ suite against BASE_URL
```

</details>

Test fixtures and the screenshots above use invented people and data. Do not commit real exports, screenshots of real workspaces, reports or personal data.

## License

[MIT](LICENSE). Qotion is an independent project and is not affiliated with Notion.
