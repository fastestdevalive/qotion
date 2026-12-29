# Toolchain

What the monorepo's build, lint and test tools are, which versions are pinned, and why some
non-obvious settings exist. Recorded on 2026-12-09.

## Layout

| Package | Path | Role |
|---|---|---|
| `@tn/core` | `packages/core` | contracts + domain; exports TS source (`./contracts`, `./domain`) |
| `@tn/web` | `apps/web` | React + Vite UI |
| `@tn/server` | `apps/server` | Fastify server, Drizzle migrations |
| root | `.` | repo tooling and e2e |

## Root scripts

| Script | Runs |
|---|---|
| `dev:app` | `pnpm --filter @tn/server dev` — the app (renamed to `dev` later) |
| `typecheck:tools` | `tsc -p tsconfig.tools.json` (configs, `scripts/*.ts`, `e2e/`) |
| `lint` | `eslint .` + `stylelint --allow-empty-input "apps/**/*.css"` + `node scripts/check-css-lines.ts` |
| `lint:deps` | `depcruise apps packages --config .dependency-cruiser.cjs` |
| `check:licenses` | `node scripts/check-licenses.ts` |
| `check:migrations` | `pnpm --filter @tn/server exec drizzle-kit check` |
| `smoke` | **`playwright test`**  |

Gate: `pnpm -r build && pnpm -r test && pnpm typecheck:tools && pnpm lint && pnpm lint:deps && pnpm check:licenses && pnpm check:migrations`.

## Pinned versions

Node `>=26` (`.nvmrc` 26; installed 26.12.0), pnpm `12.14.0` (`packageManager`). All versions exact.
"Newest mature" = newest release at least 7 days old on 2026-12-09 (`minimumReleaseAge`).

| Package | Version | Where |
|---|---|---|
| typescript | 7.0.2 | root, all packages (the compiler) |
| typescript (JS API) | 5.9.3 | only inside typescript-eslint, `@typescript-eslint/*`, ts-api-utils, dependency-cruiser (see below) |
| react / react-dom | 19.3.1 | root, web |
| @blocknote/core, /mantine, /react | 0.57.1 | root, web |
| @mantine/core, /hooks | 8.3.18 | root, web |
| vite | 8.4.2 | root, web, server (dev) |
| @vitejs/plugin-react | 6.3.1 | root, web |
| vitest | 5.1.2 | root, all packages |
| @types/node | 26.6.11 | root, server |
| @types/react / @types/react-dom | 19.3.3 / 19.3.0 | root, web |
| playwright-core / @playwright/test | 1.65.2 | root |
| zod | 4.6.7 | core, server |
| fastify | 5.12.8 | server |
| @fastify/middie | 9.4.0 | server |
| @fastify/static | 11.0.0 | server |
| @fastify/swagger | 9.9.5 | server |
| @scalar/fastify-api-reference | 1.86.1 | server |
| fastify-plugin | 6.0.1 | server |
| fastify-type-provider-zod | 7.0.0 | server |
| pg / @types/pg | 8.23.1 / 8.23.1 | server |
| drizzle-orm / drizzle-kit | 0.45.4 / 0.31.11 | server (drizzle 1.x is a major → ADR) |
| openapi-types | 12.1.3 | server (dev) |
| eslint / @eslint/js | 10.16.0 / 10.0.1 | root |
| typescript-eslint | 8.74.0 | root |
| eslint-plugin-react-hooks | 7.1.1 | root |
| globals | 17.15.0 | root |
| jiti | 2.7.0 | root (ESLint needs it to load `eslint.config.ts`) |
| stylelint / stylelint-config-standard | 18.1.0 / 41.1.0 | root |
| dependency-cruiser | 18.9.0 | root |


## pnpm settings (pnpm 12)

All in `pnpm-workspace.yaml`. pnpm 12 does **not** read `engine-strict` / `save-exact` from
`.npmrc` (`pnpm config get` returns undefined); `.npmrc` keeps them only for npm-compatible tools.

| Setting | Value | Note |
|---|---|---|
| `packages` | `apps/*`, `packages/*` | |
| `minimumReleaseAge` | `10080` (minutes = 7 days) | |
| `minimumReleaseAgeExclude` | `vite@8.4.2` + 41 entries | versions already in the lockfile when the age gate landed (BlockNote 0.57.1, tiptap 3.35.2, rolldown 1.4.0, …). Excluded so no locked version changes; drop entries once they are older than 7 days |
| `saveExact` | `true` | |
| `engineStrict` | `true` | |
| `allowBuilds` | `esbuild: true` | the only install script we need (drizzle-kit, vite tooling). `onlyBuiltDependencies` is also accepted by pnpm 12 |

## TS 7 and lint tooling (spike)

TS 7's npm package has no classic JS API (`require("typescript")` exposes only version info).
typescript-eslint throws `typescript-eslint does not support TS 7.0.`; dependency-cruiser silently
cruises 0 TypeScript modules (its layer rules would pass vacuously).

| Option | Result |
|---|---|
| (a) latest typescript-eslint + dependency-cruiser as-is | ✗ — errors above |
| (b) `overrides` `"<pkg>>typescript": "5.9.3"` for every `@typescript-eslint/*` | ✗ — overrides don't change peer resolution; the `typescript` peer still resolves from the workspace root (7.0.2). `packageExtensions` adding the dependency or rewriting the peer range: ✗ for the same reason. `packageExtensions` on dependency-cruiser alone: ✓ (it has no peer) |
| (c) TS 5.9.3 in `apps/*`/`packages/*` only | ✗ — ESLint runs from the root, whose `typescript` must stay 7.0.2 |
| **`.pnpmfile.mjs` `readPackage` hook** | ✓ — adopted |

`.pnpmfile.mjs`: for `typescript-eslint`, `@typescript-eslint/*`, `ts-api-utils` and
`dependency-cruiser` it deletes the `typescript` peer and adds `dependencies.typescript: "5.9.3"`.
The root and every package keep `typescript@7.0.2` as the compiler. ESLint stays **not**
type-aware (no `parserOptions.project`). Remove the hook when typescript-eslint supports TS ≥ 7.1
(typescript-eslint issue #10940).

## Other spike results

- **Node type stripping through the workspace symlink:** `cd apps/server && node --input-type=module -e "await import('@tn/core/contracts')"` → `strip-ok` (pnpm links `apps/server/node_modules/@tn/core` → `packages/core`, outside `node_modules`, so Node strips it).
- **ESLint TS config:** ESLint 10 loads `eslint.config.ts` only through `jiti` (native loading needs `--flag unstable_native_nodejs_ts_config` on every call), so `jiti` is a root devDependency.
- **stylelint TS config:** stylelint 18 loads `stylelint.config.ts` directly (no `.mjs` fallback needed). `--allow-empty-input` keeps `pnpm lint` green until CSS exists.
- **Drizzle empty chain:** `drizzle-kit generate` with no `tables.ts` errors (`No schema files found`) and writes nothing. `apps/server/src/db/migrations/meta/_journal.json` is therefore hand-written in the kit 0.31 format `{ "version": "7", "dialect": "postgresql", "entries": [] }`; `drizzle-kit check` accepts it ("Everything's fine") and `drizzle-orm/migrator` `readMigrationFiles` reads 0 migrations. No `scripts/check-migrations.ts` fallback was needed. Once a `tables.ts` exists, `generate` appends to this journal.
- **Type-provider probe** (fastify 5.12.8 + @fastify/swagger 9.9.5 + fastify-type-provider-zod 7.0.0 + zod 4.6.7, `jsonSchemaTransform` + `jsonSchemaTransformObject`): a response schema with `.meta({ id: "Probe" })` produces `components.schemas.Probe` and the route response is `{ "$ref": "#/components/schemas/Probe" }`. The provider also emits a `ProbeInput` component (input variant) — phase 19's snapshot will show both.
- **dependency-cruiser `exclude`:** the planned `(^|/)dist/` also dropped npm leaves whose entry is `node_modules/<pkg>/dist/…` (vitest, @vitejs/plugin-react), removing their edges from the graph. It is anchored to our own output: `^(apps|packages)/[^/]+/dist/`.
- **Playwright with no specs:** `playwright test --list` exits 1 ("No tests found") until `e2e/` has a spec; `--pass-with-no-tests` exits 0. `smoke` deliberately does not pass that flag.
- **Scalar API reference:** `@scalar/fastify-api-reference` 1.86.1 bundles its script and serves it at `/api/docs/js/scalar.js` — no CDN reference, so it needs no pinning. Bare `/api/docs` answers 301 → `/api/docs/` (relative asset URLs need the slash); the page itself is `/api/docs/`. The provider suffixes every input-registry id with `Input`, so a contracts id `X` collides with another id `XInput` (spec build throws) — never name a registry schema `<Other>Input`.

## Licences

`scripts/check-licenses.ts` reads `pnpm -r licenses list --json --prod` and `--dev`. Allowlist:
MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, MPL-2.0 (SPDX `OR` passes if any part is
allowed, `AND` needs all, `X WITH e` counts as X). `@blocknote/xl-*` fails regardless.

Exceptions (exact name + licence + scope), each with a reason in the script:

| Licence | Packages | Scope | Why allowed |
|---|---|---|---|
| BlueOak-1.0.0 | glob, path-scurry, lru-cache, minimatch, minipass, @isaacs/nonrecursive-glob-match | prod (via @fastify/static) | permissive, OSI-approved |
| BlueOak-1.0.0 | @isaacs/nonrecursive-glob-match, graceful-fs, minimatch | dev | permissive, OSI-approved |
| MIT-0 | @csstools/css-syntax-patches-for-csstree, @csstools/selector-resolve-nested, @csstools/selector-specificity | dev | MIT without attribution |
| PSF-2.0 | argparse | dev | permissive; lint tooling only |
| CC-BY-4.0 | caniuse-lite | dev | browser data at build time; not shipped |
| CC0-1.0 | mdn-data | dev | public domain |

## Auth and workspace dependencies

Exact versions, newest older than `minimumReleaseAge` at install time. `apps/server` prod: `better-auth` 1.7.29,
`@better-auth/oauth-provider` 1.7.29, `@better-auth/mcp` 1.7.29, `@better-auth/passkey` 1.7.29, `@simplewebauthn/server` 13.3.3 (the server half of that plugin, already in the lockfile
through it; `infra/auth/` calls it for a passkey check that opens no session), `pg-boss` 12.40.1, `nodemailer` 10.6.2,
`@fastify/rate-limit` 11.3.0. Dev: `@better-auth/cli` 1.4.21 (deprecated upstream but the only CLI release line
for `auth:schema`), `@types/nodemailer` 8.0.2, `esbuild` 0.28.2, `yaml` 2.9.1. `apps/web`: `@simplewebauthn/browser` 13.3.0 (the browser half of the passkey plugin, already in the lockfile through it;
only `common/webauthn/` imports it).

- `@better-auth/cli` drags in `@prisma/client` and `better-sqlite3`; their install scripts are denied in `allowBuilds` (not needed, dev only).
- `nodemailer` is MIT-0: added to the licence exceptions (prod, behind `infra/mail`).
- New dependency-cruiser rules: `vendor-better-auth`, `vendor-pg-boss`, `vendor-nodemailer`, `fastify-only-adapters`,
  `db-may-ref-workspaces-tables` (+ `db-tables-only-workspaces-tables`), `module-order` (identity does not import workspaces).
- `apps/server` scripts `db:generate` and `auth:schema` added; `tsconfig.tools.json` now covers `apps/server/{build.ts,scripts/**}` and `scripts/tailscale-serve.ts`; ESLint gives those files the scripts env exemption.
- Server tests need `DATABASE_URL` in the environment (global setup validates env).

## Contained vendors

Each of these has one owner and no port (SKILL §4: a vendor is either wrapped or contained). Do not
import it anywhere else; test helpers of the owning module may.

| Vendor | Owner | Why contained, not wrapped |
|---|---|---|
| `sharp` | `apps/server/src/modules/files/thumbnail-job.ts` | one caller (the thumbnail job); the job is already the boundary, and a port would only mirror sharp's resize pipeline |
| `file-type` | `apps/server/src/modules/files/sniff.ts` | one function over one call; `sniff.ts` is the wrapper in all but name and there is no second implementation |
| `@react-email/*` (with `react` on the server) | `modules/notifications/emails/` and `modules/workspaces/invitations/emails/` (templates only) | templates are the vendor's own element trees; each exposes a render function returning subject, HTML and text, so callers and `infra/mail` never see React |

`@react-email/*` is the one exception to a single owner: each module owns its own email templates.

## CI (`.github/workflows/ci.yml`)

GitHub Actions runs two jobs on `main` pushes and pull requests:

1. **`gate`** (with a `postgres:17` service): `pnpm install --frozen-lockfile`, `pnpm -r build`, `pnpm -r test`, `pnpm typecheck:tools`, `pnpm lint`, `pnpm lint:deps`, `pnpm check:licenses`, `pnpm check:migrations`, `pnpm api:docs:check`, plus `actions/setup-java` (Temurin 21) + `@openapitools/openapi-generator-cli` + `pnpm check:kotlin-gen`.
2. **`smoke`** (depends on `gate`, with a fresh `postgres:17` service): builds `@tn/core`, `@tn/server`, and `@tn/web` into a temporary `WEB_DIST_DIR`, boots `apps/server/dist/server.js` with `WEB_MODE=prod PUSH=memory MAILER=memory TEST_AUTH=1`, waits for `/readyz`, and runs `pnpm smoke`.
