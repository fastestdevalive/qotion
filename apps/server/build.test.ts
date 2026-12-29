import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { externalDeps } from "./build.ts";
import { TEST_ROUTES_MARKER } from "./src/http/test-routes/marker.ts";

const SERVER_DIR = import.meta.dirname;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("prod build", () => {
  it("bundles server.js without test-auth marker or @tn/* imports and copies migrations", () => {
    const outdir = makeTempDir("tn-build-");
    execFileSync(process.execPath, ["build.ts", "--outdir", outdir], {
      cwd: SERVER_DIR,
      stdio: "pipe",
    });

    const bundlePath = path.join(outdir, "server.js");
    expect(fs.existsSync(bundlePath)).toBe(true);
    const bundle = fs.readFileSync(bundlePath, "utf8");
    expect(bundle).not.toContain(TEST_ROUTES_MARKER);
    expect(bundle).not.toMatch(/from\s+["']@tn\//);
    expect(bundle).not.toMatch(/import\(\s*["']@tn\//);
    expect(fs.existsSync(path.join(outdir, "migrations", "0000_init.sql"))).toBe(true);
    for (const cli of ["import-notion.js", "setup-link.js"]) expect(fs.existsSync(path.join(outdir, cli)), cli).toBe(true);
  });

  it("exits 1 when a fixture entry references the test-routes marker unguarded", () => {
    const tmp = makeTempDir("tn-build-fail-");
    const fixtureEntry = path.join(tmp, "entry.ts");
    const outdir = path.join(tmp, "out");
    fs.writeFileSync(
      fixtureEntry,
      `import { TEST_ROUTES_MARKER } from "${path.join(SERVER_DIR, "src/http/test-routes/marker.ts")}";\nconsole.log(TEST_ROUTES_MARKER);\n`,
      "utf8",
    );

    const res = spawnSync(process.execPath, ["build.ts", "--entry", fixtureEntry, "--outdir", outdir], {
      cwd: SERVER_DIR,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(TEST_ROUTES_MARKER);
  });

  it("excludes @tn/core from externals while keeping npm runtime dependencies external", () => {
    const externals = externalDeps();
    expect(externals).not.toContain("@tn/core");
    expect(externals).toContain("fastify");
    expect(externals).toContain("zod");
  });
});
