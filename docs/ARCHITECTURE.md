# team-notes architecture reference

Companion to the coding rules in `.claude/skills/team-notes-coding/SKILL.md`. Load on demand: when adding a module, package, table, stored format or
public contract. `SKILL.md` holds the rules; this file holds the map and the procedures.

## 1. Shape

A **modular monolith**: one deployable (Fastify server + static web app) over one Postgres.
Modules are bounded contexts inside the server, not services. Pure logic and every cross-process
or persisted shape live in one framework-free package, `@tn/core`, shared by web and server.

```
          ┌──────────── apps/web (React) ────────────┐
          │ features/*  → stores (plain TS) → api.ts │
          └───────────────┬──────────────────────────┘
                          ▼
   ┌───────────────────────────────────────────────────────┐
   │ @tn/core/domain     behaviour: query engine, formula, │
   │                     dates, property ops, can(), index │
   │ @tn/core/contracts  versioned shapes + upgraders      │
   └───────────────────────▲───────────────────────────────┘
                           │
 ┌─────────────────────────┴──────────────────────────────────┐
 │ apps/server                                                │
 │  inbound:  routes.ts  jobs.ts  mcp/  cli/  http/ (/ws)     │
 │      ▼                                                     │
 │  modules/<m>/service.ts   (createXService(deps))           │
 │      ▼                          ▼                          │
 │  modules/<m>/repo.ts       deps: infra ports, now, newId   │
 │  (Drizzle, own tables)     blob bus auth jobs mail push    │
 └────────────────────────────────────────────────────────────┘
```

| Layer | Framework-free? | Rationale |
|---|---|---|
| `@tn/core` | **Yes**, zod only | Shared by web, server, MCP, importer; outlives React/Fastify majors |
| `service.ts` | No Fastify, no vendor SDKs; Drizzle only via own repo | Same service serves REST, MCP, jobs, CLI |
| `repo.ts` | Drizzle + Postgres by design | Postgres is kept; repos are the rewrite surface if the ORM changes. No repo interfaces: tested on real Postgres |
| `infra/*` | Vendor code behind a port | Only for vendors we expect to swap |
| `routes.ts`, `mcp/`, `jobs.ts`, `http/` | Framework code | Thin: parse → service → reply |
| Web stores | Plain TS; React only in `useStore.ts` | Testable without React |

## 2. Directory tree and wiring

```
.
├─ apps/
│  ├─ web/src/
│  │  ├─ app/                    shell, router, providers, error boundary, service worker
│  │  ├─ features/<feature>/     database/ page/ sidebar/ search/ editor/ account/ …
│  │  │  ├─ <Feature>View.tsx    route-level view
│  │  │  ├─ store.ts             plain TS: state, actions, selectors
│  │  │  ├─ useStore.ts          useSyncExternalStore glue
│  │  │  ├─ api.ts               feature calls on the typed client
│  │  │  ├─ components/          props/selectors only; co-located <Component>.css
│  │  │  └─ *.test.ts
│  │  ├─ common/
│  │  │  ├─ ui/                  Popover, Icons, Button … (promoted on second use)
│  │  │  ├─ api/client.ts        typed fetch client from contracts
│  │  │  └─ realtime/socket.ts   the only /ws owner
│  │  └─ styles/                 tokens.css, base.css only
│  └─ server/src/
│     ├─ main.ts                 env, logger, migrate (advisory lock), listen
│     ├─ app.ts                  composition root: ports from env, createXService(deps), hooks
│     ├─ env.ts                  the only process.env reader
│     ├─ http/                   error mapping, ctx builder, OpenAPI, /ws socket, health, /meta
│     ├─ db/                     client.ts, withWrite.ts, scoped.ts, activity + counters, migrations/
│     ├─ modules/<module>/
│     │  ├─ index.ts             surface for outside importers (createXService, types, plugin)
│     │  ├─ routes.ts            Fastify plugin, /api/v1/<module>
│     │  ├─ service.ts           or <area>/service.ts as the module grows
│     │  ├─ repo.ts
│     │  ├─ tables.ts            Drizzle tables this module owns
│     │  ├─ jobs.ts              job handlers (optional)
│     │  └─ *.test.ts
│     ├─ mcp/                    server.ts + tools/<tool>.ts → services
│     ├─ infra/<port>/           port.ts (our interface + types) + one file per implementation
│     └─ cli/                    import, rebuild-derived, backfills → services
├─ packages/core/src/
│  ├─ contracts/
│  │  ├─ ids.ts                  branded ids
│  │  ├─ api/v1/<resource>.ts    REST schemas
│  │  ├─ events/v1.ts            /ws protocol
│  │  ├─ mcp/tools.ts            tool schemas
│  │  ├─ jobs.ts                 job payloads (versioned)
│  │  ├─ stored/                 view/property config, property values, notification payload, activity diff
│  │  ├─ doc/                    block names/props, schemaVersion, migrations/<N>.ts
│  │  ├─ index.ts
│  │  └─ __fixtures__/<schema>/v<N>.json   append-only
│  └─ domain/
│     ├─ query/ formula/ dates/ properties/ permissions/ position/
│     └─ index.ts
├─ docs/adr/                     NNNN-kebab-title.md, 0000-template.md
├─ scripts/                      *.ts: smoke, check-licenses, check-css-lines
└─ .dependency-cruiser.cjs       JS only if the tool can't load TS config (SKILL §7 exception)
```

Wiring (one pattern everywhere):

```ts
// modules/content/rows/service.ts
export function createRowService(deps: { db: Db; jobs: Jobs; bus: Bus; workspaces: WorkspaceService }) {
  return {
    update: op("row.update", async (ctx, input: RowPatch) =>
      withWrite(deps, ctx, async (tx) => rowsRepo.patch(scoped(tx, ctx.workspaceId), input))),
  };
}
// app.ts: const rows = createRowService({ db, jobs, bus, workspaces });
```

## 3. Modules (initial map)

Imports point left only. A left module that must trigger a right module's work exposes a hook
(`onUserCreated(fn)`), and `app.ts` registers the right module's handler.

| Order | Module | Owns tables | Notes |
|---:|---|---|---|
| 1 | `identity` | Better Auth core + OAuth + `passkey` tables (generated into `tables.ts`), `setup_link` | Better Auth + multi-session + `@better-auth/oauth-provider`/`@better-auth/mcp` (1.7+; `oidcProvider` is gone). **No organization plugin.** Exposes `onUserCreated`, `onUserDeleted` |
| 2 | `workspaces` | `workspaces`, `workspace_members`, `invitations`, `teams`, `team_members`, `api_tokens`, `mcp_grants` | tenancy is ours; workspace/team permission facts. MCP consent: our workspace picker → `mcp_grants`, grant id carried in the token claim, re-checked against live membership on every tool call |
| 3 | `files` | `files` | BlobStore user; blob GC job |
| 4 | `content` | `pages`, `page_docs`, `blocks`, `collections`, `collection_properties`, `views`, `page_locks`, later page ACLs | sub-areas `pages/ rows/ views/ docs/ page-locks/ page-templates/` (built-in page templates as versioned code, no table; a database's row templates are pages, not these) `export/` (a page or workspace as a streamed Markdown ZIP); rows are pages, so one owner; page-level permission facts |
| 5 | `comments` | `comments`, `mentions` | |
| 5 | `search` | none (tsvector columns live in owners' migrations) | explicit text-search config (`simple` unless decided) |
| 6 | `notifications` | `notifications`, `push_subscriptions`, `notification_prefs` | fed by jobs |
| 7 | `importer` | none | services only; Notion export → contracts parse |

`db/` (platform) owns `activity` and `workspace_counters`: `withWrite` writes them, `/ws` replays from them.

## 4. Stored-data and contract evolution: procedures

### 4.1 Postgres schema

- Generated by drizzle-kit into `apps/server/src/db/migrations/`, reviewed as SQL, never edited after merge.
- **Default (one server):** a single migration may add, rename or drop, provided the data
  transform is SQL inside that migration and the code reading the new shape ships in the same
  commit. Self-hosted instances that skip releases replay the chain in order, so nothing is lost.
- **Expand → migrate → contract** only when a backfill is too big for a migration, or when more
  than one server runs (rolling deploys):
  1. Expand migration: new column nullable/defaulted; code writes both, reads old.
  2. Backfill job/CLI in batches; it records completion in `backfills_done`.
  3. Contract migration (a later release) **checks `backfills_done` and refuses to run** until
     its backfill has finished. This protects instances that jump N → N+3 in one boot.
- Boot: advisory lock → apply → refuse to start if the DB's chain (or pg-boss's schema version)
  is newer than this code.
- Better Auth schema changes arrive as a regenerated `identity/tables.ts` plus a normal migration;
  Better Auth never migrates at runtime.

### 4.2 JSONB documents and job payloads

```ts
// packages/core/src/contracts/stored/view-config.ts
const V1 = z.object({ v: z.literal(1), filters: … });
const V2 = z.object({ v: z.literal(2), filter: FilterTree, … });
export type ViewConfig = z.infer<typeof V2>;                    // latest only
export function parseViewConfig(raw: unknown): ViewConfig {     // upgrade chain
  const doc = z.discriminatedUnion("v", [V1, V2]).parse(raw);
  return doc.v === 1 ? v1toV2(doc) : doc;
}
```

- Repos `parseX` on read; write latest only. Optional backfill rewrites old rows.
- Upgrade steps are **kept forever** (a restored backup or a long-delayed job may hold v1).
- Every `v<N>` gets a fixture in `__fixtures__/<schema>/v<N>.json`.
- `activity.diff` is never rewritten (except redaction tombstones), so readers handle every version.
- Property values: select/status store option ids; date values per SKILL §5. A shape change means a
  new property type or a versioned property `config`; existing values are never reinterpreted.

### 4.3 Page bodies (Yjs + BlockNote)

- `page_docs.ydoc` is the source of truth; `page_docs.schema_version` mirrors `meta.schemaVersion`.
- Doc saves **merge** with the stored state (`Y.mergeUpdates(stored, incoming)`), so two servers or
  a late save never overwrite each other.
- A migration (`contracts/doc/migrations/<N>.ts`) makes **targeted edits on the `Y.XmlFragment`**
  (set an attribute, rename a node type in place), never a rebuild from JSON — a rebuild destroys
  item identity, so offline clients' edits land in deleted nodes.
- Apply in `onLoadDocument`, claimed by compare-and-set:
  `UPDATE page_docs SET schema_version = N WHERE page_id = $1 AND schema_version = N-1` — only the
  winner migrates, so multiple servers never double-apply.
- Editors send `editorSchemaVersion` in the Hocuspocus connection params **from day 1**. Missing or
  lower than the doc's → `connection.readOnly = true` and a reload prompt. Enforced server-side,
  because an old editor would drop unknown nodes and sync the deletion.
- Read-only does not cover the reload: the old editor has already dropped the node from its local copy, and the new
  one would sync that. So page content holding a node newer than the editor (`DOC_NODE_SINCE`) is not sent to it, and
  each schema version keeps its own IndexedDB copy, taking over what an older one left. A new block or inline type
  goes into `DOC_NODE_SINCE` with its version.
- BlockNote major upgrades that change default blocks are treated as schema bumps.
- `blocks` (derived JSON) and Markdown export are the escape hatch. `cli/rebuild-derived` rebuilds
  `blocks` and search columns from `page_docs`.
- **Golden corpus** (`modules/content/docs/__golden__/`): stored Y.Doc updates from each schema
  version load, migrate and convert to the same blocks JSON and Markdown after any BlockNote, Yjs
  or Hocuspocus upgrade.

### 4.4 REST `/api/v1`

- Additive only: endpoints, optional inputs, output fields. Never remove/rename a field, change its
  type or meaning, make an optional input required, tighten validation, or change an error code.
- New output enum values are breaking unless the client schema has an `unknown` fallback member.
- Writes: field-level `PATCH`, or `If-Match: <version>` rejected with `409 STALE_VERSION` when stale.
- `apps/server/openapi.v1.json` is committed; a test fails when the generated spec differs.
  Removals or type changes need a new route or `/api/v2` + ADR.
- `GET /api/v1/meta` → `{ serverVersion, protocol, capabilities, minClientVersion }`. Newer clients
  (app-store builds) check `capabilities` before using a feature.

### 4.5 `/ws` event protocol

- `hello { protocol, since, epoch }`. `epoch` identifies the DB lineage (set at install, changed on
  restore). Server sends `reset` when `epoch` differs or `since` > current max `seq`.
- Older `protocol` → terminal `upgrade_required` (client stops reconnecting, prompts reload).
  Keep N-1 support only once app-store builds exist (P7).
- Within a protocol: new event types and optional fields only; clients ignore unknowns (log once).
- `seq` comes from `UPDATE workspace_counters SET seq = seq + 1 … RETURNING seq` inside the write tx,
  so commit order equals seq order. Clients re-`hello` on a gap.
- Per-recipient authorization on live and replay paths (SKILL §8).

### 4.6 MCP tools

- Tool names, parameter names and output shapes are a public contract (agent prompts and user
  configs depend on them). Additive only; a tool-list snapshot test (names + input JSON schemas).
- Replace: add the new tool, mark the old one deprecated in its description, remove after 90 days
  in a major server release.

### 4.7 Jobs

- `Jobs.enqueue(tx, job)` uses pg-boss's `db: { executeSql }` option bound to the same `pg`
  client as the Drizzle transaction, so the job commits or rolls back with the write.
- Payloads carry `v` and use the §4.2 upgrade chain; jobs scheduled or retrying across many
  releases still parse.

### 4.8 Files and backups

- Blobs are deleted only by a GC job, with a grace period longer than backup retention, so a
  restored backup never points at a deleted blob.

- Only raster images, video and audio confirmed by the sniffer are served with their own type, and only images inline.
  Video and audio are streamed through the server with byte ranges, also with S3 storage; everything else on S3 is a redirect to a signed URL.

## 5. Fitness functions (CI)

| Check | Tool | Fails when | Lands |
|---|---|---|---|
| Layers, module order, no cycles, no deep imports | dependency-cruiser | rule broken | from the start |
| Banned imports (`@blocknote/xl-*`, vendor outside owner) | ESLint `no-restricted-imports` | import found | from the start |
| Size limits | ESLint, `scripts/check-css-lines` | hard limit exceeded | from the start |
| CSS rules | stylelint | class pattern / raw hex | from the start |
| Licences | `scripts/check-licenses` (`pnpm licenses list --json`) | outside allowlist | from the start |
| Migrations | empty → head; `drizzle-kit check` | drift or failure | from the start |
| Every service method is an `op` | unit test over module exports | unguarded method | from the start |
| Stored/wire fixtures | `__fixtures__` parse tests | old fixture fails | first versioned schema |
| Golden corpus | vitest | blocks/Markdown changed | with the editor |
| OpenAPI snapshot | vitest | spec changed without snapshot | with the REST API |
| MCP tool snapshot | vitest | tools changed without snapshot | with MCP |
| Upgrade from previous release | dump of last tag → head | migration fails | first tag |
