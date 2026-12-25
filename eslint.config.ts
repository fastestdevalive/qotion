// Fitness functions for team-notes-coding §4/§6/§7. ESLint is not type-aware.
// Flat-config overrides REPLACE a rule's options, so every override of no-restricted-imports /
// no-restricted-syntax below repeats the global entries it keeps.
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

type ImportBan = { group: string[]; message: string };

const GLOBAL_IMPORT_BANS: ImportBan[] = [
  { group: ["@blocknote/xl-*"], message: "GPL — banned (team-notes-coding §4)" },
  { group: ["@tn/core/src/*", "**/packages/core/src/*"], message: "import @tn/core/contracts or @tn/core/domain" },
];
const EDITOR_VENDOR_BANS: ImportBan[] = [
  {
    group: ["@blocknote/*", "@mantine/*"],
    message: "BlockNote/Mantine only in apps/web/src/features/editor/ (team-notes-coding §4)",
  },
];
const CORE_IMPORT_BANS: ImportBan[] = [
  {
    group: [
      "react", "react/*", "react-dom", "react-dom/*", "@blocknote/*", "@mantine/*",
      "fastify", "fastify/*", "fastify-*", "@fastify/*", "drizzle-orm", "drizzle-orm/*",
      "pg", "pg/*", "node:*", "yjs", "yjs/*", "vite", "vite/*",
    ],
    message: "@tn/core is framework-free: contracts import zod only, domain imports contracts + zod",
  },
];
const WEB_IMPORT_BANS: ImportBan[] = [
  {
    group: [
      "drizzle-orm", "drizzle-orm/*", "pg", "pg/*", "fastify", "fastify/*", "fastify-*",
      "@fastify/*", "node:*", "@tn/server", "@tn/server/*",
    ],
    message: "apps/web never imports server-side code or Node built-ins",
  },
];

/** Secure-context-only members of `crypto` and `navigator`, in every way of reaching them. */
function secureContextSelector(): string {
  const members = { crypto: "randomUUID|subtle", navigator: "clipboard|share|credentials|mediaDevices|wakeLock" };
  return Object.entries(members)
    .flatMap(([host, names]) => {
      const match = `/^(${names})$/`;
      // `crypto.x`, `window.crypto.x`; computed `crypto["x"]`; destructured `const { x } = crypto`.
      return [`[object.name='${host}']`, `[object.property.name='${host}']`]
        .flatMap((object) => [`MemberExpression${object}[property.name=${match}]`, `MemberExpression${object}[property.value=${match}]`])
        .concat(
          [`[init.name='${host}']`, `[init.property.name='${host}']`].map(
            (init) => `VariableDeclarator${init} > ObjectPattern > Property[key.name=${match}]`,
          ),
        );
    })
    .join(", ");
}

const BANNED_SYNTAX = {
  html: { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "no dangerouslySetInnerHTML" },
  enums: { selector: "TSEnumDeclaration", message: "no TS enum" },
  env: {
    selector: "MemberExpression[object.name='process'][property.name='env']",
    message: "process.env only in apps/server/src/env.ts",
  },
  sqlRaw: {
    selector: "CallExpression[callee.object.name='sql'][callee.property.name='raw']",
    message: "sql.raw only in apps/server/src/db/**",
  },
  secureContext: {
    selector: secureContextSelector(),
    message: "undefined over plain http: use common/id/randomUuid or common/clipboard/copyText",
  },
  clock: {
    selector:
      "CallExpression[callee.object.name='Date'][callee.property.name='now'], NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.object.name='Math'][callee.property.name='random']",
    message: "domain never reads the clock/randomness",
  },
};

const TS_FILES = ["**/*.{ts,tsx}"];
const TEST_FILES = ["**/*.test.{ts,tsx}", "e2e/**/*.ts", "apps/server/test/**/*.ts"];
const CONFIG_FILES = ["**/*.config.ts"];

const importBans = (...bans: ImportBan[][]): ["error", { patterns: ImportBan[] }] => [
  "error",
  { patterns: bans.flat() },
];

export default defineConfig(
  {
    ignores: [
      "scripts/notion-raw/**", "**/dist/**", "**/node_modules/**", "docs/**", "test-results/**",
      "playwright-report/**", ".claude/**",
      // Native projects that `expo prebuild` generates.
      "apps/mobile/android/**", "apps/mobile/ios/**",
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["**/*.{mjs,cjs,js}"],
    languageOptions: { globals: globals.node },
  },
  {
    files: TS_FILES,
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "max-lines": ["error", { max: 300, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 60, skipBlankLines: true, skipComments: true }],
      "max-params": ["error", 3],
      "max-depth": ["error", 3],
      complexity: ["error", 12],
      "no-restricted-syntax": ["error", BANNED_SYNTAX.html, BANNED_SYNTAX.enums, BANNED_SYNTAX.env, BANNED_SYNTAX.sqlRaw],
      "no-restricted-imports": importBans(GLOBAL_IMPORT_BANS),
      "no-restricted-exports": [
        "error",
        {
          restrictDefaultExports: { direct: true, named: true, defaultFrom: true, namedFrom: true, namespaceFrom: true },
        },
      ],
    },
  },
  {
    files: ["**/*.tsx"],
    extends: [reactHooks.configs.flat.recommended],
    rules: { "max-lines-per-function": ["error", { max: 120, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ["apps/server/src/modules/*/routes.ts", "apps/server/src/mcp/tools/*.ts"],
    rules: { "max-lines": ["error", { max: 250, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ["**/service.ts", "**/repo.ts", "**/*.service.ts", "packages/core/src/domain/{query,formula}/**/*.ts"],
    rules: { "max-lines": ["error", { max: 1000, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ["packages/core/**/*.ts"],
    rules: { "no-restricted-imports": importBans(GLOBAL_IMPORT_BANS, CORE_IMPORT_BANS) },
  },
  {
    files: ["packages/core/src/domain/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error", BANNED_SYNTAX.html, BANNED_SYNTAX.enums, BANNED_SYNTAX.env, BANNED_SYNTAX.sqlRaw, BANNED_SYNTAX.clock,
      ],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": importBans(GLOBAL_IMPORT_BANS, WEB_IMPORT_BANS) },
  },
  {
    files: ["apps/web/src/**/*.{ts,tsx}"],
    ignores: ["apps/web/src/features/editor/**"],
    rules: { "no-restricted-imports": importBans(GLOBAL_IMPORT_BANS, WEB_IMPORT_BANS, EDITOR_VENDOR_BANS) },
  },
  {
    files: ["apps/web/src/**/*.{ts,tsx}"],
    ignores: ["apps/web/src/common/clipboard/**", "apps/web/src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error", BANNED_SYNTAX.html, BANNED_SYNTAX.enums, BANNED_SYNTAX.env, BANNED_SYNTAX.sqlRaw, BANNED_SYNTAX.secureContext,
      ],
    },
  },
  {
    files: [
      "apps/server/src/env.ts", ...CONFIG_FILES, "playwright.config.ts", "scripts/**/*.ts", "e2e/**/*.ts",
      "apps/server/build.ts", "apps/server/scripts/**/*.ts",
    ],
    rules: { "no-restricted-syntax": ["error", BANNED_SYNTAX.html, BANNED_SYNTAX.enums, BANNED_SYNTAX.sqlRaw] },
  },
  {
    files: ["apps/server/src/db/**/*.ts"],
    rules: { "no-restricted-syntax": ["error", BANNED_SYNTAX.html, BANNED_SYNTAX.enums, BANNED_SYNTAX.env] },
  },
  {
    files: [...CONFIG_FILES, "apps/server/test/harness/global-setup.ts"],
    rules: { "no-restricted-exports": "off" },
  },
  {
    files: TEST_FILES,
    rules: {
      "max-lines": ["error", { max: 600, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": "off",
      "@typescript-eslint/consistent-type-assertions": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
);
