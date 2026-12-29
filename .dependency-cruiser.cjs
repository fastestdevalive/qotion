// CJS, not TS: dependency-cruiser cannot load a TypeScript config (team-notes-coding §7 exception).
// Layer rules from team-notes-coding §2 / ARCHITECTURE §5. npm + core modules stay in the
// graph as leaves (no includeOnly — it would drop them and make the zod/node rules vacuous).
const NON_LOCAL = ["npm", "npm-dev", "npm-peer", "npm-no-pkg", "npm-unknown", "core"];
// Test files (*.test.ts) may also import vitest and the node fs/path/url builtins for fixtures. Non-test
// files in the same layers keep the strict zod-only rule.
const TEST_FILE = "\\.test\\.ts$";
const TEST_EXTRA_ALLOWED = ["node_modules/vitest/", "^(node:)?(fs|path|url)$"];

// Server module build order (left may not import right). comments and search share a rank.
const MODULE_RANKS = [["identity"], ["workspaces"], ["files"], ["content"], ["comments", "search"], ["notifications"], ["importer"]];
const MODULES = MODULE_RANKS.flat();
const modulePath = (name) => `^apps/server/src/modules/${name}/`;

const moduleOrderRules = MODULE_RANKS.slice(0, -1).map((ranks, index) => ({
  name: `server-module-order`,
  comment: `modules/${ranks.join("|")} never import a module to its right (identity → workspaces → files → content → comments|search → notifications → importer)`,
  severity: "error",
  from: { path: ranks.map(modulePath) },
  to: { path: MODULE_RANKS.slice(index + 1).flat().map(modulePath) },
}));

// Outside modules/<m>/, only modules/<m>/index.ts is importable. Exempt: the test harness, db/tables.ts (the
// documented schema aggregation point), another module's tables.ts (FK references) and test-helpers.ts
// (fixtures), and test-helpers.ts / the sign-in test-route test as importers (pre-M3 code).
const moduleViaIndexRules = MODULES.map((name) => ({
  name: "server-module-via-index",
  comment: `modules/${name} is imported through modules/${name}/index.ts only`,
  severity: "error",
  from: { pathNot: [modulePath(name), "^apps/server/test/harness/", "^apps/server/src/db/tables\\.ts$", "^apps/server/src/http/test-routes/sign-in\\.test\\.ts$", "^apps/server/src/modules/[^/]+/test-helpers\\.ts$"] },
  to: { path: modulePath(name), pathNot: [`^apps/server/src/modules/${name}/(index|tables|test-helpers)\\.ts$`] },
}));

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    { name: "not-to-unresolvable", severity: "error", from: {}, to: { couldNotResolve: true } },
    {
      name: "contracts-only-zod",
      comment: "@tn/core/contracts imports zod only",
      severity: "error",
      from: { path: "^packages/core/src/contracts", pathNot: TEST_FILE },
      to: { dependencyTypes: NON_LOCAL, pathNot: "node_modules/zod/" },
    },
    {
      name: "contracts-only-zod-tests",
      comment: "contracts test files: zod, plus vitest and node fs/path/url fixtures",
      severity: "error",
      from: { path: "^packages/core/src/contracts/.*\\.test\\.ts$" },
      to: { dependencyTypes: NON_LOCAL, pathNot: ["node_modules/zod/", ...TEST_EXTRA_ALLOWED] },
    },
    {
      name: "contracts-not-domain",
      severity: "error",
      from: { path: "^packages/core/src/contracts" },
      to: { path: "^packages/core/src/domain" },
    },
    {
      name: "domain-only-zod",
      comment: "@tn/core/domain imports contracts and zod only",
      severity: "error",
      from: { path: "^packages/core/src/domain", pathNot: TEST_FILE },
      to: { dependencyTypes: NON_LOCAL, pathNot: "node_modules/zod/" },
    },
    {
      name: "domain-only-zod-tests",
      comment: "domain test files: zod, plus vitest and node fs/path/url fixtures",
      severity: "error",
      from: { path: "^packages/core/src/domain/.*\\.test\\.ts$" },
      to: { dependencyTypes: NON_LOCAL, pathNot: ["node_modules/zod/", ...TEST_EXTRA_ALLOWED] },
    },
    {
      name: "vendor-better-auth",
      comment: "Better Auth and its WebAuthn library are contained in infra/auth (+ the schema-generation script)",
      severity: "error",
      from: { pathNot: "^apps/server/(src/infra/auth/|scripts/auth-schema\\.ts)" },
      to: { path: "node_modules/(better-auth|@better-auth|@simplewebauthn/server)/" },
    },
    {
      name: "vendor-pg-boss",
      severity: "error",
      from: { pathNot: "^apps/server/src/infra/jobs/" },
      to: { path: "node_modules/pg-boss/" },
    },
    {
      name: "vendor-nodemailer",
      severity: "error",
      from: { pathNot: "^apps/server/src/infra/mail/" },
      to: { path: "node_modules/(nodemailer|@types/nodemailer)/" },
    },
    {
      name: "fastify-only-adapters",
      comment: "fastify and its plugins only in the HTTP adapter layer",
      severity: "error",
      from: {
        pathNot:
          "^apps/server/(src/(app|main|dev)\\.ts|src/http/|src/modules/.+/routes\\.ts|test/|src/.+\\.test\\.ts$)",
      },
      to: { path: "node_modules/(fastify|@fastify/[^/]+|fastify-[^/]+)/" },
    },
    {
      name: "db-may-ref-workspaces-tables",
      comment: "only db/tables.ts reaches into modules/workspaces/tables.ts; other db/ files never import modules",
      severity: "error",
      from: { path: "^apps/server/src/db/", pathNot: ["^apps/server/src/db/tables\\.ts$", TEST_FILE] },
      to: { path: "^apps/server/src/modules/" },
    },
    {
      name: "db-tables-only-workspaces-tables",
      severity: "error",
      from: { path: "^apps/server/src/db/tables\\.ts$" },
      to: { path: "^apps/server/src/modules/", pathNot: "^apps/server/src/modules/workspaces/tables\\.ts$" },
    },
    {
      name: "module-order",
      comment: "identity never imports workspaces",
      severity: "error",
      from: { path: "^apps/server/src/modules/identity/" },
      to: { path: "^apps/server/src/modules/workspaces/" },
    },
    ...moduleOrderRules,
    ...moduleViaIndexRules,
    { name: "core-not-apps", severity: "error", from: { path: "^packages/core" }, to: { path: "^apps/" } },
    {
      name: "no-deep-core",
      comment: "import @tn/core/contracts or @tn/core/domain",
      severity: "error",
      from: { pathNot: "^packages/core" },
      to: { path: "^packages/core/src/", pathNot: "^packages/core/src/(contracts|domain)/index\\.ts$" },
    },
    { name: "web-not-server", severity: "error", from: { path: "^apps/web" }, to: { path: "^apps/server" } },
    {
      name: "server-not-web-src",
      severity: "error",
      from: { path: "^apps/server/src" },
      to: { path: "^apps/web/src" },
    },
    {
      name: "web-no-node-builtins",
      severity: "error",
      from: { path: "^apps/web/src" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "feature-via-index",
      comment: "another feature is imported through its index.ts only",
      severity: "error",
      from: { path: "^apps/web/src/features/([^/]+)/" },
      to: {
        path: "^apps/web/src/features/",
        pathNot: ["^apps/web/src/features/$1/", "^apps/web/src/features/[^/]+/index\\.ts$"],
      },
    },
    {
      name: "routes-only-from-app",
      severity: "error",
      from: { pathNot: "^apps/web/src/(app/|features/([^/]+)/)" },
      to: { path: "^apps/web/src/features/[^/]+/routes\\.ts$" },
    },
    {
      name: "common-not-features-or-app",
      severity: "error",
      from: { path: "^apps/web/src/common" },
      to: { path: "^apps/web/src/(features|app)/" },
    },
    {
      name: "features-not-app",
      severity: "error",
      from: { path: "^apps/web/src/features" },
      to: { path: "^apps/web/src/app/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // Our build output only: an unanchored "dist/" would also drop npm leaves resolved into node_modules/*/dist/.
    exclude: { path: "^(apps|packages)/[^/]+/dist/" },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "default"],
      extensions: [".ts", ".tsx", ".json"],
    },
  },
};
