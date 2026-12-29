import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import { z } from "zod";
import { TEST_ROUTES_MARKER } from "./src/http/test-routes/marker.ts";

const SERVER_DIR = import.meta.dirname;
const PackageJson = z.object({
  dependencies: z.record(z.string(), z.string()).optional(),
});

const FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: TEST_ROUTES_MARKER, pattern: new RegExp(TEST_ROUTES_MARKER) },
  { label: 'from "@tn/', pattern: /from\s+["']@tn\// },
  { label: 'import("@tn/', pattern: /import\(\s*["']@tn\// },
];

export interface BuildServerOptions {
  entryPoint?: string;
  outdir?: string;
}

/** The CLIs ship as their own bundles next to `server.js`. */
const CLI_ENTRIES = [
  { entry: path.join(SERVER_DIR, "src/cli/import-notion.main.ts"), outfile: "import-notion.js" },
  { entry: path.join(SERVER_DIR, "src/cli/setup-link.ts"), outfile: "setup-link.js" },
];

/** Returns all `@tn/server` runtime dependencies except workspace `@tn/*` packages (which are inlined). */
export function externalDeps(packageJsonPath = path.join(SERVER_DIR, "package.json")): string[] {
  const raw: unknown = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  const parsed = PackageJson.parse(raw);
  return Object.keys(parsed.dependencies ?? {}).filter((dep) => !dep.startsWith("@tn/"));
}

function listFilesRecursive(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFilesRecursive(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

/** Fails if any file under `outdir` contains `tn-test-auth` or an unbundled `@tn/*` specifier. */
export function scanDist(outdir: string): void {
  for (const file of listFilesRecursive(outdir)) {
    const content = fs.readFileSync(file, "utf8");
    for (const { label, pattern } of FORBIDDEN_PATTERNS) {
      if (pattern.test(content)) {
        throw new Error(`Forbidden token "${label}" found in built artifact ${file}`);
      }
    }
  }
}

/** Bundles `apps/server` (server and CLIs) for production, copies migrations, and scans every output file. */
export async function buildServer(opts: BuildServerOptions = {}): Promise<void> {
  const entryPoint = opts.entryPoint ?? path.join(SERVER_DIR, "src/main.ts");
  const outdir = opts.outdir ?? path.join(SERVER_DIR, "dist");
  fs.mkdirSync(outdir, { recursive: true });

  // A caller-supplied entry (the marker-scan test) builds that entry alone.
  const entries = [
    { entry: entryPoint, outfile: "server.js" },
    ...(opts.entryPoint === undefined ? CLI_ENTRIES : []),
  ];
  for (const { entry, outfile } of entries) {
    await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node26",
      outfile: path.join(outdir, outfile),
      external: [...externalDeps(), "vite"],
      minifySyntax: true,
      define: {
        "globalThis.__TN_TEST_ROUTES__": "false",
        "globalThis.__TN_BUNDLED__": "true",
      },
    });
  }

  fs.cpSync(path.join(SERVER_DIR, "src/db/migrations"), path.join(outdir, "migrations"), {
    recursive: true,
    force: true,
  });

  scanDist(outdir);
}

function parseCliArgs(argv: readonly string[]): BuildServerOptions {
  let outdir: string | undefined;
  let entryPoint: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--outdir" && next !== undefined) {
      outdir = path.resolve(process.cwd(), next);
      i += 1;
    } else if (arg === "--entry" && next !== undefined) {
      entryPoint = path.resolve(process.cwd(), next);
      i += 1;
    }
  }
  return {
    ...(outdir !== undefined ? { outdir } : {}),
    ...(entryPoint !== undefined ? { entryPoint } : {}),
  };
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
  buildServer(parseCliArgs(process.argv.slice(2))).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(message);
    process.exitCode = 1;
  });
}
