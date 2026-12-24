import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { buildImportGraph, planTestSelection } from "../import-graph";

let root: string;

function write(path: string, content: string): void {
  const absolute = resolve(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
}

function ownerPackage(name: string): string {
  return JSON.stringify({ name, raceiq: {} });
}

beforeAll(() => {
  root = mkdtempSync(resolve(tmpdir(), "raceiq-file-selection-"));
  write("package.json", JSON.stringify({ private: true, workspaces: ["packages/*"], scripts: { "fx:seed": "bun packages/lib-a/scripts/seed.ts --clean", "fx:chain": "bun run fx:seed" } }));
  write("packages/lib-a/package.json", JSON.stringify({ name: "@fx/lib-a", exports: { ".": "./src/index.ts" } }));
  write("packages/lib-a/src/index.ts", "export { helper } from \"./helper\";\n");
  write("packages/lib-a/src/helper.ts", "export const helper = 1;\n");
  write("packages/lib-b/package.json", JSON.stringify({ name: "@fx/lib-b", exports: { "./*": "./src/*.ts" } }));
  write("packages/lib-b/src/util.ts", "export const util = 2;\n");
  write("packages/lib-b/src/unused.ts", "export const unused = 3;\n");
  write("packages/lib-b/src/data.json", "{}\n");
  write("packages/lib-b/src/loaded.ts", "import data from \"./imported.json\";\nexport const loaded = data;\n");
  write("packages/lib-b/src/imported.json", "{}\n");
  write("packages/owner/test/c.test.ts", "import { loaded } from \"@fx/lib-b/loaded\";\nexport const value = loaded;\n");
  write("packages/owner/test/d.test.ts", "export const path = \"fixtures/ref-me.txt\";\n");
  write("packages/owner/test/fixtures/ref-me.txt", "x\n");
  write("packages/owner/test/fixtures/orphan.txt", "x\n");
  write("packages/owner/test/fixtures/inert.txt", "x\n");
  write("packages/lib-b/src/stray.ts", "export const names = [\"orphan.txt\", \"data.json\"];\n");

  write("packages/owner/package.json", ownerPackage("@fx/owner"));
  write("packages/owner/test/unit-files.txt", "packages/owner/test/a.test.ts\npackages/owner/test/b.test.ts\npackages/owner/test/c.test.ts\npackages/owner/test/d.test.ts\n");
  write("packages/owner/test/a.test.ts", "import { helper } from \"@fx/lib-a\";\nexport const value = helper;\n");
  write("packages/owner/test/b.test.ts", "import { util } from \"@fx/lib-b/util\";\nexport const value = util;\n");

  write("packages/mocker/package.json", ownerPackage("@fx/mocker"));
  write("packages/mocker/test/unit-files.txt", "packages/mocker/test/m.test.ts\npackages/mocker/test/n.test.ts\n");
  write(
    "packages/mocker/test/m.test.ts",
    "import { mock } from \"bun:test\";\nimport { helper } from \"@fx/lib-a\";\n" + "mock" + ".module(\"./x\", () => ({}));\nexport const value = helper;\n",
  );
  write("packages/mocker/test/n.test.ts", "export const value = 1;\n");

  write("packages/lib-c/package.json", libCManifest());
  write("packages/lib-c/src/index.ts", "export const c = 1;\n");
  write("packages/lib-c/src/x.ts", "export const x = 1;\n");
  write("packages/lib-c/src/y.ts", "export const y = 1;\n");
  write("packages/npm-owner/test/u.test.ts", "import { x } from \"@fx/lib-c/x\";\nexport const value = x;\n");
  write("packages/npm-owner/test/v.test.ts", "import { y } from \"@fx/lib-c/y\";\nexport const value = y;\n");
  write("packages/npm-owner/package.json", npmOwnerManifest());
  write(
    "packages/npm-owner/test/unit-files.txt",
    ["p", "q", "r", "s", "t", "u", "v"].map((name) => `packages/npm-owner/test/${name}.test.ts`).join("\n") + "\n",
  );
  write("packages/npm-owner/test/integration-files.txt", "packages/npm-owner/test/r.test.ts\n");
  write("packages/npm-owner/test/p.test.ts", "import pad from \"left-pad\";\nexport const value = pad;\n");
  write("packages/npm-owner/test/q.test.ts", "import { sub } from \"@scope/pkg/sub\";\nexport const value = sub;\n");
  write("packages/npm-owner/test/r.test.ts", "import { readFileSync } from \"node:fs\";\nexport const value = readFileSync;\n");
  write("packages/npm-owner/test/s.test.ts", "export const key = process.env.SECRET_KEY;\n");
  write("packages/npm-owner/test/t.test.ts", "import { helper } from \"@fx/lib-a\";\nexport const value = helper;\n");

  write("packages/refs/package.json", ownerPackage("@fx/refs"));
  write(
    "packages/refs/test/unit-files.txt",
    [
      "packages/refs/test/url.test.ts",
      "packages/refs/test/worker.test.ts",
      "packages/refs/test/subprocess.test.ts",
      "packages/refs/test/relative.test.ts",
      "packages/refs/test/missing.test.ts",
    ].join("\n") + "\n",
  );
  write("packages/refs/src/url-target.ts", "export const urlTarget = 1;\n");
  write("packages/refs/src/worker-target.ts", "export const workerTarget = 2;\n");
  write("packages/refs/src/subprocess-target.ts", "export const subprocessTarget = 3;\n");
  write("packages/refs/src/relative-target.ts", "export const relativeTarget = 4;\n");
  write("packages/refs/test/url.test.ts", "export const ref = new URL(\"./../src/url-target.ts\", import.meta.url);\n");
  write("packages/refs/test/worker.test.ts", "export const ref = new Worker(\"./packages/refs/src/worker-target.ts\");\n");
  write(
    "packages/refs/test/subprocess.test.ts",
    "const root = process.cwd();\nexport const ref = resolve(root, \"packages/refs/src/subprocess-target.ts\");\n",
  );
  write(
    "packages/refs/test/relative.test.ts",
    "export const ref = resolve(import.meta.dir, \"../src/relative-target.ts\");\n",
  );
  write(
    "packages/refs/test/missing.test.ts",
    "export const refs = [\"./packages/refs/src/missing-target.ts\", \"packages/refs/src/missing-target.ts\"];\n",
  );

  write("NOTES.md", "x\n");
  write("packages/lib-a/ci/fixture.txt", "x\n");
  write("packages/lib-a/conf/settings.json", "{}\n");
  write("packages/lib-a/settings.json", "{}\n");
  write("packages/lib-a/scripts/seed.ts", "import \"../src/seed-dep\";\n");
  write("packages/lib-a/src/seed-dep.ts", "export const seed = 1;\n");
  write("packages/lib-a/src/gen-dep.ts", "export const gen = 1;\n");
  write("packages/scan/package.json", JSON.stringify({ ...JSON.parse(ownerPackage("@fx/scan")), scripts: { gen: "bun ./scripts/gen.ts" } }));
  write("packages/scan/scripts/gen.ts", "import \"../../lib-a/src/gen-dep\";\n");
  const scanTests = {
    "dot-scanner": "import { readdirSync } from \"node:fs\";\nexport const files = readdirSync(\"./specific\");\n",
    "notes-reader": "export const notes = \"NOTES.md\";\n",
    "ci-scanner": "import { readdirSync } from \"node:fs\";\nexport const files = readdirSync(join(root, \"ci\"));\n",
    "generic-settings": "export const settings = join(dataDir, \"settings.json\");\n",
    "conf-settings": "export const settings = \"packages/lib-a/conf/settings.json\";\n",
    "seed-spawner": "export const proc = Bun.spawn([\"bun\", \"run\", \"fx:seed\"]);\n",
    "shell-spawner": "export const proc = Bun.spawnSync([\"sh\", \"-c\", \"bun run fx:chain --verbose\"]);\n",
    "workspace-spawner": "export const proc = Bun.spawn([\"bun\", \"run\", \"gen\"]);\n",
    "scoped-settings": "export const pkg = \"@fx/lib-a/\";\nexport const settings = join(dir, \"settings.json\");\n",
    "workspace-settings": "export const settings = join(root, \"packages\", \"lib-a\", \"settings.json\");\n",
  };
  write("packages/scan/test/unit-files.txt", Object.keys(scanTests).map((name) => `packages/scan/test/${name}.test.ts`).join("\n") + "\n");
  for (const [name, content] of Object.entries(scanTests)) write(`packages/scan/test/${name}.test.ts`, content);
});

function libCManifest(exports: Record<string, unknown> = { ".": "./src/index.ts", "./x": "./src/x.ts", "./y": "./src/y.ts" }): string {
  return JSON.stringify({ name: "@fx/lib-c", exports });
}

function npmOwnerManifest(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: "@fx/npm-owner",
    raceiq: {},
    description: "d",
    scripts: { build: "x" },
    dependencies: { "left-pad": "1.0.0", "@scope/pkg": "1.0.0" },
    ...overrides,
  });
}

const npmOwnerFiles = (...names: string[]) => names.map((name) => `packages/npm-owner/test/${name}.test.ts`);

function history(before: Record<string, string>, after: Record<string, string>) {
  return [(path: string) => before[path], (path: string) => after[path]] as const;
}

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function plan(
  changed: string[],
  previousText?: (path: string) => string | undefined,
  currentText?: (path: string) => string | undefined,
) {
  return planTestSelection(root, changed, buildImportGraph(root), previousText, currentText);
}

describe("planTestSelection", () => {
  test("changed source selects only dependent tests", () => {
    const result = plan(["packages/lib-b/src/util.ts"]);
    expect(result.disabled).toBeUndefined();
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/b.test.ts"] });
    expect(result.owners["@fx/mocker"]?.unit).toEqual({ mode: "files", files: [] });
  });

  test("transitive change reaches the test through re-exports", () => {
    const result = plan(["packages/lib-a/src/helper.ts"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/a.test.ts"] });
  });

  test("unrelated change selects no files", () => {
    const result = plan(["packages/lib-b/src/unused.ts"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
    expect(result.owners["@fx/mocker"]?.unit).toEqual({ mode: "files", files: [] });
  });

  test("changed non-TS file no test closure can reach selects nothing", () => {
    const result = plan(["packages/owner/test/fixtures/orphan.txt"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
    expect(result.owners["@fx/mocker"]?.unit).toEqual({ mode: "files", files: [] });
  });

  test("changed non-TS file nothing mentions is inert", () => {
    const result = plan(["packages/owner/test/fixtures/inert.txt"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
  });

  test("changed non-TS file in a touched workspace without a reachable referrer selects nothing", () => {
    const result = plan(["packages/lib-b/src/data.json"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
  });

  test("imported JSON selects by closure only", () => {
    const result = plan(["packages/lib-b/src/imported.json"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/c.test.ts"] });
  });

  test("un-imported fixture selects tests that reference its basename", () => {
    const result = plan(["packages/owner/test/fixtures/ref-me.txt"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/d.test.ts"] });
  });

  test("root file matches by basename only, never by directory scans", () => {
    expect(plan(["NOTES.md"]).owners["@fx/scan"]?.unit).toEqual({ mode: "files", files: ["packages/scan/test/notes-reader.test.ts"] });
  });

  test("directory scans match whole path segments, not substrings", () => {
    expect(plan(["packages/lib-a/ci/fixture.txt"]).owners["@fx/scan"]?.unit).toEqual({
      mode: "files",
      files: ["packages/scan/test/ci-scanner.test.ts"],
    });
  });

  test("generic basename outside its workspace needs a directory mention", () => {
    expect(plan(["packages/lib-a/conf/settings.json"]).owners["@fx/scan"]?.unit).toEqual({
      mode: "files",
      files: ["packages/scan/test/conf-settings.test.ts"],
    });
  });

  test("spawned package script selects tests through its entry file's imports", () => {
    expect(plan(["packages/lib-a/src/seed-dep.ts"]).owners["@fx/scan"]?.unit).toEqual({
      mode: "files",
      files: ["packages/scan/test/seed-spawner.test.ts", "packages/scan/test/shell-spawner.test.ts"],
    });
  });

  test("workspace script spawned by name resolves against the spawning test's workspace", () => {
    expect(plan(["packages/lib-a/src/gen-dep.ts"]).owners["@fx/scan"]?.unit).toEqual({
      mode: "files",
      files: ["packages/scan/test/workspace-spawner.test.ts"],
    });
  });

  test("workspace folder counts as a directory mention only as a path, not inside a scoped package name", () => {
    expect(plan(["packages/lib-a/settings.json"]).owners["@fx/scan"]?.unit).toEqual({
      mode: "files",
      files: ["packages/scan/test/workspace-settings.test.ts"],
    });
  });

  test("dependency workspace package.json selects only tests reaching it; owner package.json selects all", () => {
    const dependency = plan(["packages/lib-a/package.json"]);
    expect(dependency.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/a.test.ts"] });
    expect(plan(["packages/owner/package.json"]).owners["@fx/owner"]?.unit?.mode).toBe("all");
  });

  test("changed manifest without history runs the whole suite", () => {
    expect(plan(["packages/owner/test/unit-files.txt"]).owners["@fx/owner"]?.unit?.mode).toBe("all");
    expect(plan(["packages/owner/test/unit-files.txt"], () => undefined).owners["@fx/owner"]?.unit?.mode).toBe("all");
  });

  test("manifest with history selects only newly listed entries", () => {
    const previous = "packages/owner/test/a.test.ts\npackages/owner/test/b.test.ts\npackages/owner/test/c.test.ts\n";
    const result = plan(["packages/owner/test/unit-files.txt"], () => previous);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/d.test.ts"] });
  });

  test("global input disables file-level selection", () => {
    expect(plan(["tsconfig.base.json"]).disabled).toContain("tsconfig.base.json");
    expect(plan(["packages/tooling/test/run-suite.ts", "packages/lib-b/src/util.ts"]).disabled).toContain("run-suite.ts");
    expect(plan(["bun.lock"]).disabled).toBeDefined();
  });

  test("test runner change without product changes keeps file-level selection", () => {
    const result = plan(["packages/tooling/test/run-suite.ts", "README.md"]);
    expect(result.disabled).toBeUndefined();
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
  });

  test("workspace-only bun.lock change does not disable selection", () => {
    const lock = (workspace: string) => `{\n  "workspaces": {\n${workspace}\n  },\n  "packages": {\n    "x": ["x@1"]\n  }\n}\n`;
    const result = plan(["bun.lock", "packages/lib-b/src/util.ts"], () => lock("a"), () => lock("b"));
    expect(result.disabled).toBeUndefined();
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/b.test.ts"] });
  });

  test("npm bump declared only by one workspace selects only tests reaching it", () => {
    const lock = (version: string, rootDependency = false) =>
      JSON.stringify({
        workspaces: {
          "": { name: "root", ...(rootDependency ? { dependencies: { x: "1" } } : {}) },
          "packages/lib-a": { name: "@fx/lib-a", dependencies: { "left-pad": "1" } },
        },
        packages: { "left-pad": [`left-pad@${version}`, "", {}, "hash"] },
      });
    const result = plan(["bun.lock"], () => lock("1"), () => lock("2"));
    expect(result.disabled).toBeUndefined();
    expect(result.owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: npmOwnerFiles("p") });
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
    const rootDependency = plan(["bun.lock"], () => lock("1", true), () => lock("2", true));
    expect(rootDependency.disabled).toBeUndefined();
  });

  describe("package.json diff", () => {
    const manifest = "packages/npm-owner/package.json";
    const run = (after: Record<string, unknown>, before: Record<string, unknown> = {}) => {
      const [previous, current] = history({ [manifest]: npmOwnerManifest(before) }, { [manifest]: npmOwnerManifest(after) });
      return plan([manifest], previous, current).owners["@fx/npm-owner"]!;
    };

    test("scripts and metadata-only changes select nothing", () => {
      const owner = run({ scripts: { build: "y" }, description: "e", version: "2.0.0", private: true });
      expect(owner.unit).toEqual({ mode: "files", files: [] });
      expect(owner.integration).toEqual({ mode: "files", files: [] });
    });

    test("changed npm dependency selects only its importers", () => {
      const owner = run({ dependencies: { "left-pad": "2.0.0", "@scope/pkg": "1.0.0" } });
      expect(owner.unit).toEqual({ mode: "files", files: npmOwnerFiles("p") });
    });

    test("added scoped npm dependency selects the importer of its subpath", () => {
      const owner = run({ devDependencies: { "@scope/pkg": "2.0.0" } });
      expect(owner.unit).toEqual({ mode: "files", files: npmOwnerFiles("q") });
    });

    test("changed workspace dependency selects tests reaching that workspace", () => {
      const owner = run({ dependencies: { "left-pad": "1.0.0", "@scope/pkg": "1.0.0", "@fx/lib-a": "workspace:*" } });
      expect(owner.unit).toEqual({ mode: "files", files: npmOwnerFiles("t") });
    });

    test("dependency on bun runtime or types runs the whole owner", () => {
      expect(run({ devDependencies: { "bun-types": "1" } }).unit?.mode).toBe("all");
    });

    test("exports, name, unknown fields, or missing history run the whole owner", () => {
      expect(run({ exports: "./x.ts" }).unit?.mode).toBe("all");
      expect(run({ name: "@fx/renamed" }).unit?.mode).toBe("all");
      expect(run({ raceiq: { preload: ["./x.ts"] } }).unit?.mode).toBe("all");
      expect(plan([manifest], () => undefined, () => npmOwnerManifest()).owners["@fx/npm-owner"]?.unit?.mode).toBe("all");
    });

    describe("exports", () => {
      const path = "packages/lib-c/package.json";
      const diff = (before: Record<string, unknown>, after: Record<string, unknown>) => {
        const [previous, current] = history({ [path]: libCManifest(before) }, { [path]: libCManifest(after) });
        return plan([path], previous, current).owners["@fx/npm-owner"]!.unit;
      };
      const full = { ".": "./src/index.ts", "./x": "./src/x.ts", "./y": "./src/y.ts" };
      const withoutY = { ".": "./src/index.ts", "./x": "./src/x.ts" };

      test("removing one key selects only tests reaching its target", () => {
        expect(diff(full, withoutY)).toEqual({ mode: "files", files: npmOwnerFiles("v") });
      });

      test("retargeting a key with conditions selects tests reaching old or new target", () => {
        expect(diff({ ...full, "./x": { bun: "./src/x.ts", default: "./src/index.ts" } }, full)).toEqual({
          mode: "files",
          files: npmOwnerFiles("u"),
        });
      });

      test("wildcard key change or unresolvable new target falls back to every test reaching the workspace", () => {
        expect(diff({ ...full, "./w/*": "./src/*.ts" }, full)).toEqual({ mode: "files", files: npmOwnerFiles("u", "v") });
        expect(diff(withoutY, { ...withoutY, "./z": "./src/missing.ts" })).toEqual({ mode: "files", files: npmOwnerFiles("u", "v") });
      });

      test("owner's own exports wildcard change runs the whole owner", () => {
        const own = "packages/npm-owner/package.json";
        const [previous, current] = history(
          { [own]: npmOwnerManifest({ exports: { "./*": "./src/*.ts" } }) },
          { [own]: npmOwnerManifest({ exports: { "./a/*": "./src/*.ts" } }) },
        );
        expect(plan([own], previous, current).owners["@fx/npm-owner"]?.unit?.mode).toBe("all");
      });
    });

    test("scripts-only change in a dependency workspace selects nothing", () => {
      const path = "packages/lib-a/package.json";
      const base = { name: "@fx/lib-a", exports: { ".": "./src/index.ts" } };
      const [previous, current] = history({ [path]: JSON.stringify(base) }, { [path]: JSON.stringify({ ...base, scripts: { x: "y" } }) });
      expect(plan([path], previous, current).owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
    });
  });

  describe("root bun.lock npm changes", () => {
    const lock = (version: Record<string, string>, rootDependencies: Record<string, string>) =>
      JSON.stringify({
        workspaces: { "": { name: "root", devDependencies: rootDependencies } },
        packages: Object.fromEntries(Object.entries(version).map(([name, v]) => [name, [`${name}@${v}`, "", {}, "hash"]])),
      });
    const run = (before: string, after: string) => plan(["bun.lock"], () => before, () => after);

    describe("workspace entries", () => {
      const lockWith = (version: string, entry: Record<string, unknown>, workspaceDir = "packages/npm-owner") =>
        JSON.stringify({
          workspaces: { "": { name: "root" }, [workspaceDir]: { name: "@fx/npm-owner", ...entry } },
          packages: { "left-pad": [`left-pad@${version}`, "", {}, "hash"] },
        });
      const result = (before: string, after: string) => plan(["bun.lock"], () => before, () => after);

      test("owner's own npm dependency bump selects only importers", () => {
        const owner = result(
          lockWith("1", { dependencies: { "left-pad": "1" } }),
          lockWith("2", { dependencies: { "left-pad": "1" } }),
        ).owners["@fx/npm-owner"];
        expect(owner?.unit).toEqual({ mode: "files", files: npmOwnerFiles("p") });
      });

      test("dependency workspace entry selects importers too", () => {
        const plans = result(
          lockWith("1", { dependencies: { "left-pad": "1" } }, "packages/lib-a"),
          lockWith("2", { dependencies: { "left-pad": "1" } }, "packages/lib-a"),
        );
        expect(plans.owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: npmOwnerFiles("p") });
        expect(plans.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
      });

      test("non-dependency workspace field change or bun types runs the whole owner", () => {
        const before = lockWith("1", { dependencies: { "left-pad": "1" } });
        expect(result(before, lockWith("2", { dependencies: { "left-pad": "1" }, bin: "x" })).owners["@fx/npm-owner"]?.unit?.mode).toBe("all");
        expect(result(before, lockWith("2", { dependencies: { "left-pad": "1", "bun-types": "1" } })).owners["@fx/npm-owner"]?.unit?.mode).toBe("all");
      });
    });

    test("changed npm package selects only tests importing it", () => {
      const deps = { "left-pad": "1", typescript: "5" };
      const result = run(lock({ "left-pad": "1", typescript: "5" }, deps), lock({ "left-pad": "2", typescript: "5" }, deps));
      expect(result.disabled).toBeUndefined();
      expect(result.owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: npmOwnerFiles("p") });
      expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
    });

    test("package no source imports is inert", () => {
      const deps = { typescript: "5" };
      const result = run(lock({ typescript: "5" }, deps), lock({ typescript: "6" }, deps));
      expect(result.disabled).toBeUndefined();
      expect(result.owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: [] });
    });

    test("bun types or unparseable lock keeps selection disabled", () => {
      const deps = { "bun-types": "1" };
      expect(run(lock({ "bun-types": "1" }, deps), lock({ "bun-types": "2" }, deps)).disabled).toBeDefined();
      expect(run("not json", lock({ "bun-types": "2" }, deps)).disabled).toBeDefined();
    });
  });

  describe("turbo.json", () => {
    const base = { globalEnv: ["A"], tasks: { test: { dependsOn: ["^build"] }, build: { outputs: ["dist"] } } };
    const rootTurbo = (after: unknown) => plan(["turbo.json"], () => JSON.stringify(base), () => JSON.stringify(after));

    test("test task inputs, outputs and cache keys are inert; env and dependsOn are not", () => {
      const withTest = (task: unknown) => ({ ...base, tasks: { ...base.tasks, test: task } });
      const inputs = { dependsOn: ["^build"], inputs: ["$TURBO_ROOT$/packages/lib-b/**"], outputs: [], cache: false };
      expect(rootTurbo(withTest(inputs)).disabled).toBeUndefined();
      expect(rootTurbo(withTest({ ...inputs, env: ["NEW"] })).disabled).toBeDefined();
      expect(rootTurbo(withTest({ dependsOn: ["build"] })).disabled).toBeDefined();
      const path = "packages/npm-owner/turbo.json";
      const previous = JSON.stringify({ extends: ["//"], tasks: { "test:unit": { inputs: ["a"] } } });
      const inert = history({ [path]: previous }, { [path]: JSON.stringify({ extends: ["//"], tasks: { "test:unit": { inputs: ["a", "b"] } } }) });
      expect(plan([path], ...inert).owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: [] });
      const env = history({ [path]: previous }, { [path]: JSON.stringify({ extends: ["//"], tasks: { "test:unit": { inputs: ["a"], env: ["X"] } } }) });
      expect(plan([path], ...env).owners["@fx/npm-owner"]?.unit?.mode).toBe("all");
    });

    test("root change outside env and test tasks is inert", () => {
      const result = rootTurbo({ ...base, cacheDir: ".x", tasks: { ...base.tasks, build: { outputs: ["out"] } } });
      expect(result.disabled).toBeUndefined();
      expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
    });

    test("root global env or test task change disables selection", () => {
      expect(rootTurbo({ ...base, globalEnv: ["B"] }).disabled).toBeDefined();
      expect(rootTurbo({ ...base, tasks: { ...base.tasks, "pkg#test:unit": {} } }).disabled).toBeDefined();
      expect(plan(["turbo.json"]).disabled).toBeDefined();
    });

    test("package turbo.json only matters to its owner when test tasks change", () => {
      const path = "packages/npm-owner/turbo.json";
      const before = JSON.stringify({ extends: ["//"], tasks: { test: {}, build: {} } });
      const inert = history({ [path]: before }, { [path]: JSON.stringify({ extends: ["//"], tasks: { test: {}, build: { cache: false } } }) });
      expect(plan([path], ...inert).owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: [] });
      const changed = history({ [path]: before }, { [path]: JSON.stringify({ extends: ["//"], tasks: { test: { env: ["X"] }, build: {} } }) });
      const result = plan([path], ...changed);
      expect(result.owners["@fx/npm-owner"]?.unit?.mode).toBe("all");
      expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
    });
  });

  test("suite bunfig forces that suite to run fully in every owner; root bunfig stays global", () => {
    const unit = plan(["bunfig.unit.toml"]);
    expect(unit.disabled).toBeUndefined();
    expect(unit.owners["@fx/owner"]?.unit?.mode).toBe("all");
    expect(unit.owners["@fx/npm-owner"]?.unit?.mode).toBe("all");
    expect(unit.owners["@fx/npm-owner"]?.integration).toEqual({ mode: "files", files: [] });
    expect(plan(["bunfig.integration.toml"]).owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: [] });
    expect(plan(["bunfig.toml"]).disabled).toBeDefined();
  });

  describe(".env.development", () => {
    const env = ".env.development";
    const run = (before: string | undefined, after: string) => plan([env], () => before, () => after);

    test("changed key selects tests whose closure mentions it", () => {
      const result = run("SECRET_KEY=a\nOTHER=1\n", "SECRET_KEY=b\nOTHER=1\n");
      expect(result.disabled).toBeUndefined();
      expect(result.owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: npmOwnerFiles("s") });
      expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
    });

    test("added or removed key counts as changed; comment-only change is inert", () => {
      expect(run("A=1\n", "A=1\nSECRET_KEY=x\n").owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: npmOwnerFiles("s") });
      expect(run("# a\nUNUSED=1\n", "# b\nUNUSED=1\n").owners["@fx/npm-owner"]?.unit).toEqual({ mode: "files", files: [] });
    });

    test("missing history or unparseable file disables selection", () => {
      expect(run(undefined, "A=1\n").disabled).toBeDefined();
      expect(run("A=1\n", "garbage line\n").disabled).toBeDefined();
    });
  });

  test("mocking tests rerun on any owner change while other tests keep closure selection", () => {
    expect(plan(["packages/lib-a/src/helper.ts"]).owners["@fx/mocker"]?.unit).toEqual({
      mode: "files",
      files: ["packages/mocker/test/m.test.ts"],
    });
    expect(plan(["packages/mocker/test/n.test.ts"]).owners["@fx/mocker"]?.unit).toEqual({
      mode: "files",
      files: ["packages/mocker/test/m.test.ts", "packages/mocker/test/n.test.ts"],
    });
  });

  test("URL and Worker string paths select the referencing test", () => {
    expect(plan(["packages/refs/src/url-target.ts"]).owners["@fx/refs"]?.unit).toEqual({
      mode: "files",
      files: ["packages/refs/test/url.test.ts"],
    });
    expect(plan(["packages/refs/src/worker-target.ts"]).owners["@fx/refs"]?.unit).toEqual({
      mode: "files",
      files: ["packages/refs/test/worker.test.ts"],
    });
  });

  test("repo-root and relative string-literal paths select the referencing test", () => {
    expect(plan(["packages/refs/src/subprocess-target.ts"]).owners["@fx/refs"]?.unit).toEqual({
      mode: "files",
      files: ["packages/refs/test/subprocess.test.ts"],
    });
    expect(plan(["packages/refs/src/relative-target.ts"]).owners["@fx/refs"]?.unit).toEqual({
      mode: "files",
      files: ["packages/refs/test/relative.test.ts"],
    });
  });

  test("string-literal paths to missing source files add no edge", () => {
    expect(plan(["packages/refs/src/missing-target.ts"]).owners["@fx/refs"]?.unit).toEqual({
      mode: "files",
      files: [],
    });
  });
});
