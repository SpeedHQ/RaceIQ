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
  write("package.json", JSON.stringify({ private: true, workspaces: ["packages/*"] }));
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
});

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

  test("changed unreferenced non-TS file inside the owner runs the whole owner", () => {
    const result = plan(["packages/owner/test/fixtures/orphan.txt"]);
    expect(result.owners["@fx/owner"]?.unit?.mode).toBe("all");
    expect(result.owners["@fx/mocker"]?.unit).toEqual({ mode: "files", files: [] });
  });

  test("changed non-TS file nothing mentions is inert", () => {
    const result = plan(["packages/owner/test/fixtures/inert.txt"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: [] });
  });

  test("changed unreferenced non-TS file in a touched workspace runs the whole owner", () => {
    const result = plan(["packages/lib-b/src/data.json"]);
    expect(result.owners["@fx/owner"]?.unit?.mode).toBe("all");
  });

  test("imported JSON selects by closure only", () => {
    const result = plan(["packages/lib-b/src/imported.json"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/c.test.ts"] });
  });

  test("un-imported fixture selects tests that reference its basename", () => {
    const result = plan(["packages/owner/test/fixtures/ref-me.txt"]);
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/d.test.ts"] });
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
    expect(plan(["packages/tooling/test/run-suite.ts"]).disabled).toBeDefined();
    expect(plan(["bun.lock"]).disabled).toBeDefined();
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
          "packages/lib-a": { name: "@fx/lib-a", dependencies: { x: "1" } },
        },
        packages: { x: [`x@${version}`, "", {}, "hash"] },
      });
    const result = plan(["bun.lock"], () => lock("1"), () => lock("2"));
    expect(result.disabled).toBeUndefined();
    expect(result.owners["@fx/owner"]?.unit).toEqual({ mode: "files", files: ["packages/owner/test/a.test.ts"] });
    const root = plan(["bun.lock"], () => lock("1", true), () => lock("2", true));
    expect(root.disabled).toBe("global input changed: bun.lock (root dependency)");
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
});
