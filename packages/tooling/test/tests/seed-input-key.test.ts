import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "../../../..");
const dataScripts = resolve(repoRoot, "packages/tooling-data/src/data");

interface Graph { files: string[]; unresolved: string[]; hash: string }

// The graph scan is a CLI because it also runs before dependencies are installed (CI seed cache key).
function scan(script: string, args: string[]): Graph {
  const result = Bun.spawnSync([process.execPath, resolve(dataScripts, script), ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString()) as Graph;
}

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(resolve(tmpdir(), "raceiq-seed-key-"));
  roots.push(root);
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ private: true, workspaces: ["packages/*", "apps/*"] }),
    "packages/lib/package.json": JSON.stringify({ name: "@fixture/lib", exports: { "./thing": "./src/thing.ts", "./gone": "./src/missing.ts" } }),
    "packages/lib/src/thing.ts": `import { helper } from "./helper";\nexport const thing = helper;\n`,
    "packages/lib/src/helper.ts": `export const helper = 1;\n`,
    "packages/lib/src/worker.ts": `export {};\n`,
    "packages/lib/data/catalog.json": `{"cars":[]}\n`,
    "packages/lib/test/thing.test.ts": `export {};\n`,
    "apps/seed/package.json": JSON.stringify({ name: "@fixture/seed" }),
    "apps/seed/entry.ts": `import { thing } from "@fixture/lib/thing";\nnew Worker(new URL("../../packages/lib/src/worker", import.meta.url));\nconsole.log(thing);\n`,
    "apps/client/src/Screen.tsx": `export const Screen = () => null;\n`,
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(resolve(root, path)), { recursive: true });
    writeFileSync(resolve(root, path), content);
  }
  return root;
}

function graph(root: string): Graph {
  return scan("source-graph.ts", [root, "apps/seed/entry.ts"]);
}

function key(root: string): string {
  return graph(root).hash;
}

describe("seed input key", () => {
  test("changes when a file the seeder imports, spawns or reads changes", () => {
    const root = workspace({});
    const before = key(root);
    expect(key(root)).toBe(before);
    for (const [path, original, edited] of [
      ["packages/lib/src/helper.ts", "export const helper = 1;\n", "export const helper = 2;\n"],
      ["packages/lib/src/worker.ts", "export {};\n", "export const changed = true;\n"],
      ["packages/lib/data/catalog.json", `{"cars":[]}\n`, `{"cars":["x"]}\n`],
    ] as const) {
      writeFileSync(resolve(root, path), edited);
      expect(key(root)).not.toBe(before);
      writeFileSync(resolve(root, path), original);
      expect(key(root)).toBe(before);
    }
  });

  test("ignores client code and tests the seeder cannot reach", () => {
    const root = workspace({});
    const before = key(root);
    writeFileSync(resolve(root, "apps/client/src/Screen.tsx"), "export const Screen = () => 1;\n");
    writeFileSync(resolve(root, "packages/lib/test/thing.test.ts"), "export const changed = true;\n");
    writeFileSync(resolve(root, "packages/lib/src/unused.ts"), "export const unused = 1;\n");
    expect(key(root)).toBe(before);
  });

  test("includes the whole package when a workspace import cannot be resolved", () => {
    const root = workspace({
      "apps/seed/entry.ts": `import "@fixture/lib/gone";\n`,
      "packages/lib/src/unused.ts": "export const unused = 1;\n",
    });
    const { files, unresolved } = graph(root);
    expect(unresolved).toEqual(["apps/seed/entry.ts -> @fixture/lib/gone"]);
    expect(files).toContain("packages/lib/src/unused.ts");
    expect(files).not.toContain("packages/lib/test/thing.test.ts");
  });

  test("ignores gitignored run output inside a touched package", () => {
    const root = workspace({ ".gitignore": "packages/lib/out/\n" });
    expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
    const before = key(root);
    mkdirSync(resolve(root, "packages/lib/out"), { recursive: true });
    writeFileSync(resolve(root, "packages/lib/out/settings.json"), `{"run":1}\n`);
    expect(key(root)).toBe(before);
  });

  test("real seeder graph covers migrations and importers but not client code or tests", () => {
    const { files, unresolved } = scan("seed-fixture-key.ts", ["--files"]);
    expect(unresolved).toEqual([]);
    expect(files).toContain("packages/backend-core/db/migrations.ts");
    expect(files).toContain("apps/e2e/support/server/prepare-seeded-database.ts");
    expect(files).toContain("apps/backend/scripts/data/prepare-seed-splits.ts");
    expect(files.filter((file) => file.startsWith("client/") || /\.test\.[jt]sx?$/.test(file))).toEqual([]);
  });
});
