# Runbook: Notion Import

Placeholders only. Real secrets live in `.env` (git-ignored), never in this file or in commits.

## Prerequisites

1. In Notion (the workspace to import from): **Settings → Connections → Develop or manage integrations → New integration** (internal integration).
2. Grant **Read content** (read-only; the importer never writes to Notion). Grant **Read user information** only if mapping people in a future release.
3. Share both the **Event Planner** database (`<database-id>`) and its **parent page** with the integration.

## Environment (`.env`)

Set `NOTION_TOKEN` in `.env` (never commit `.env`; the CLI never prints the token and logs redact it):

```dotenv
NOTION_TOKEN=<notion-internal-integration-token>
```

- Missing `NOTION_TOKEN` with `--source api` fails with `IMPORT_SOURCE_UNAVAILABLE`.
- `--source fixture` is refused when `NODE_ENV=production` (`IMPORT_SOURCE_UNAVAILABLE`), because `scripts/notion-raw` is excluded from the production image.

## Running in production (Docker Compose)

Dry run first (computes the report without writing to Postgres or files):

```bash
docker compose exec app node dist/import-notion.js --source api --database <database-id> --workspace <slug> --team <name> --dry-run
```

Real run, with a database backup first. The import starts only if the backup was written and can be read back:

```bash
backup=before-import-$(date +%Y%m%d-%H%M%S).dump
docker compose exec -T db pg_dump -U tn -Fc tn > "$backup" \
  && docker compose exec -T db pg_restore -f /dev/null < "$backup" \
  && docker compose exec app node dist/import-notion.js --source api --database <database-id> --workspace <slug> --team <name>
```

The backup matters most when you import the same database again: that run overwrites values edited in Qotion since the last one, and cannot be undone. The file holds the whole database, sign-in sessions included, so keep it private. Uploaded files are not in it.

To go back, follow the restore steps in [Backup and restore](runbook.md#backup-and-restore) with this file, without the `tar` line: an import only adds uploaded files. It returns the whole database to that moment, so everything written in any workspace since the backup is lost.

## Running in development

Live Notion API:

```bash
pnpm import:notion --source api --database <database-id> --workspace <slug> --team <name> --dry-run
pnpm import:notion --source api --database <database-id> --workspace <slug> --team <name>
```

Local fixture (`scripts/notion-raw/**`, dev/test only):

```bash
pnpm import:notion --source fixture --workspace <slug> --team <name> --dry-run
pnpm import:notion --source fixture --workspace <slug> --team <name>
```

## Flags

| Flag | Required | Default | Description |
|---|---|---|---|
| `--source` | yes | — | `api` (Notion API) or `fixture` (local `scripts/notion-raw/**`; dev/test only) |
| `--database` | when `--source api` | — | Notion database id (32 hex characters from the database URL) |
| `--dir` | no | repo `scripts/notion-raw` | Override root directory for `--source fixture` |
| `--workspace` | yes | — | Target Qotion workspace slug |
| `--team` | no | `"General"` | Target team name within the workspace |
| `--as` | no | workspace owner | Email of the acting user (must be workspace owner or admin) |
| `--dry-run` | no | `false` | Compute and print the report without writing any changes |
| `--refresh-bodies` | no | `false` | Re-write bodies of existing rows (otherwise bodies are written only for new rows) |
| `--refresh-views` | no | `false` | Re-apply view definitions (otherwise views are created once and left alone) |
| `--json` | no | `false` | Print the `ImportReport` JSON instead of the human-readable summary table |

## Re-run semantics & crash recovery

- **External refs:** Qotion stores a mapping from each Notion id (`collection`, `property`, `option`, `view`, `row`, `file`) to its Qotion target id.
- **In-place updates:** Live targets are updated in place. Select/status options add missing entries and never delete existing ones. Row properties are patched only where the mapped value differs (last-write-wins).
- **Views & bodies:** Views are created once and left alone unless `--refresh-views` is passed. Row bodies are written only for new rows, and for rows a stopped run left unfinished, unless `--refresh-bodies` is passed.

Stale-ref handling when a previously imported target was changed in Qotion:

| Target state in Qotion | Action | Report |
|---|---|---|
| `live` | Update in place | `updated` / `unchanged` |
| `trashed` (`trashedAt` set, or soft-deleted property) | Skip; never resurrect (child bodies/files skipped too) | `skipped` + warning `"<type> <name>" is in trash in Qotion; skipped` |
| `missing` / purged | Recreate, update ref with new `targetId`, increment `meta.generation` | `created` |
| Collection `trashed` | Stop run after reporting | `collection.action = "skip"` + warning |

**Crash safety:** Creates use a deterministic `clientMutationId` (`import:notion:<targetType>:<externalId>:g<generation>`). If a run crashes after a content write but before saving the ref, re-running replays the create idempotently and records the ref without duplicating items. If a run stops before every row is complete, re-running also writes the bodies, covers, files, database icon and cover, and templates it left out. It fills only what is still empty: text, icons and covers added in Qotion since are kept, and so are files in a property that holds uploaded files in Notion. Other property values follow Notion, as on every re-run. A body left out because the page already has text is reported as a warning. An import that stopped on 0.0.1 left no such mark: re-run it once with `--refresh-bodies`, which also replaces text edited in Qotion. Because idempotency is scoped per actor, **always re-run as the same `--as` user** after a crash.

## Exit codes & reading the report

- `0`: Import (or dry run) completed.
- `1`: Invalid arguments, unavailable source (`IMPORT_SOURCE_UNAVAILABLE`), permission/target lookup failure, or source fetch failure (`IMPORT_SOURCE_FAILED`).

With `--json`, stdout is `ImportReport` (`v: 1`):
- `collection`: `{ action: "create" | "update" | "skip", collectionId, pageId }`
- `properties`, `options`, `views`, `rows`: `{ created, updated, unchanged, skipped }`
- `bodies`: `{ written, skipped }`
- `files`: `{ downloaded, linked, failed }`
- `unsupported`: items skipped or degraded (e.g. `people` properties, unsupported blocks/filters/formulas) with `{ kind, name, notionType, detail }`
- `warnings`: human-readable notices (e.g. trashed targets skipped, property renames)

## Known gaps

- **Views:** The API source reads views through Notion's Views API (`Notion-Version` 2025-09-03). On a 4xx it falls back to the saved file `apps/server/src/modules/importer/views/<databaseId>.json`, and warns when there is none. The saved file is read from the source tree, so the production bundle has no fallback.
- **View types:** table, board, calendar and list are imported. Others (gallery, timeline, ...) are skipped and reported. Filters on a specific Notion user are dropped and reported.
- **Created/edited properties:** created/edited time and by are computed by Qotion. Imported rows keep Notion's created and last edited times (on create only); the "by" values show the importing user.
- **People properties:** Notion `people` properties are recorded in `unsupported` and omitted; rows are still created.
- **Placeholders:** References in runbooks and examples use `$APP_URL` / `<slug>` / `<name>` placeholders only.

## Test route (`POST /api/test/import`, dev/test only)

Available only in dev/test builds (`__TN_TEST_ROUTES__`); compiled out of production bundles and excluded from `openapi.v1.json`. Runs the fixture import into the target workspace.

```text
POST /api/test/import            (test-only; not in openapi.v1.json)
  headers: Cookie (test-auth session), X-TN-Account, X-TN-User, Origin == APP_URL, Content-Type: application/json
  body TestImportRequest  { workspaceSlug: string(1..64), teamName?: string(1..80), dryRun?: boolean, refreshBodies?: boolean, fixture?: "event-planner" | "task-list" }
  200 TestImportResponse  { report: ImportReport, collectionPageId: string | null }
  400 VALIDATION_FAILED · 401 ACCOUNT_NOT_SIGNED_IN · 403 FORBIDDEN (op: not workspace owner/admin) · 404 NOT_FOUND (workspace/team)
  409 ACCOUNT_MISMATCH · 500 IMPORT_SOURCE_FAILED
  errors use the standard error shape { error: { code, message, requestId } }
```
