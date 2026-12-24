import { afterAll, expect, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { runNestedTurbo } from "@raceiq/tooling/test/fixtures/nested-turbo";
import { generateTurboInputs } from "@raceiq/tooling/test/turbo-inputs";

const project = resolve(import.meta.dir, "../../../..");

function tools(root: string) {
  const put = (path: string, data: string) => {
    const file = resolve(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.toString().trim();
  };
  const snapshot = (parent?: string) => {
    git("add", ".");
    const tree = git("write-tree");
    const data = `tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author Fixture <fixture@example.com> 1700000000 +0000\ncommitter Fixture <fixture@example.com> 1700000000 +0000\n\nfixture\n`;
    const result = Bun.spawnSync(["git", "hash-object", "-t", "commit", "-w", "--stdin"], {
      cwd: root, stdin: Buffer.from(data), stdout: "pipe", stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  // A branch ref is one sha in a file; writing it avoids a git spawn.
  const setRef = (name: string, sha: string) => put(`.git/refs/heads/${name}`, `${sha}\n`);
  return { put, git, snapshot, setRef };
}

function writeWorkspace(root: string) {
  const { put } = tools(root);
  put(".gitignore", "node_modules\n.turbo\n");
  put("package.json", JSON.stringify({ name: "fixture", private: true, packageManager: "npm@10.0.0", workspaces: ["apps/client", "packages/*"] }));
  put("package-lock.json", JSON.stringify({ name: "fixture", lockfileVersion: 3, packages: { "": { name: "fixture", workspaces: ["apps/client", "packages/*"] } } }));
  put("turbo.json", JSON.stringify({ futureFlags: { affectedUsingTaskInputs: true }, tasks: {
    transit: { dependsOn: ["^transit"], inputs: ["src/**"] },
    "test:unit": { dependsOn: ["transit"], inputs: ["test/**"], env: ["FIXTURE_VALUE"] },
    "test:integration": { dependsOn: ["transit"], inputs: ["test/**"] },
  } }));
  put("apps/client/package.json", JSON.stringify({ name: "client", version: "1.0.0", scripts: { "test:unit": "node -e \"console.log('suite executed')\"" } }));
  put("apps/client/test/example.test.ts", "// client test\n");
  put("apps/client/test/unit-files.txt", "apps/client/test/example.test.ts\n");
  for (const name of ["leaf", "consumer", "downstream", "unrelated"]) {
    const dependency = name === "consumer" ? "leaf" : name === "downstream" ? "consumer" : undefined;
    put(`packages/${name}/package.json`, JSON.stringify({ name, version: "1.0.0", scripts: { "test:unit": "node -e \"console.log('suite executed')\"", "test:integration": "node -e \"console.log('integration executed')\"" }, ...(dependency ? { dependencies: { [dependency]: "*" } } : {}) }));
    put(`packages/${name}/src/index.js`, dependency ? `export { name } from '${dependency}';\n` : `export const name = '${name}';\n`);
    put(`packages/${name}/test/unit-files.txt`, `packages/${name}/test/unit.test.ts\n`);
    put(`packages/${name}/test/unit.test.ts`, name === "leaf" ? "import './shared-helper.js';\n" : `// ${name}\n`);
    put(`packages/${name}/test/integration-files.txt`, `packages/${name}/test/integration.test.ts\n`);
    put(`packages/${name}/test/integration.test.ts`, name === "leaf" ? "import './shared-helper.js';\n" : `// ${name}\n`);
  }
  put("packages/leaf/test/shared-helper.js", "export const helper = true;\n");
  mkdirSync(resolve(root, "packages/tooling/test"), { recursive: true });
  for (const file of ["run-turbo", "owners", "check-shards", "list-test-files", "turbo-inputs", "import-graph"]) {
    copyFileSync(resolve(project, `packages/tooling/test/${file}.ts`), resolve(root, `packages/tooling/test/${file}.ts`));
  }
}

// The repository history is identical for every test, so build it once and copy it.
let template: { root: string; base: string; head: string } | undefined;
function buildTemplate() {
  if (template) return template;
  const root = mkdtempSync(resolve(tmpdir(), "turbo-template-"));
  writeWorkspace(root);
  const { put, git, snapshot } = tools(root);
  git("init", "-b", "main");
  const base = snapshot();
  git("update-ref", "refs/heads/main", base);
  put("packages/leaf/test/unit.test.ts", "// changed leaf\n");
  const head = snapshot(base);
  git("update-ref", "refs/heads/feature", head);
  git("symbolic-ref", "HEAD", "refs/heads/feature");
  git("reset", "--mixed", head);
  template = { root, base, head };
  return template;
}
afterAll(() => { if (template) rmSync(template.root, { recursive: true, force: true }); });

// For tests that never ask Turbo or git what changed.
function plainFixture() {
  const root = mkdtempSync(resolve(tmpdir(), "turbo-plain-"));
  writeWorkspace(root);
  return { root, put: tools(root).put, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function fixture() {
  const { base, head, root: source } = buildTemplate();
  const root = mkdtempSync(resolve(tmpdir(), "turbo-affected-"));
  cpSync(source, root, { recursive: true });
  symlinkSync(resolve(project, "node_modules"), resolve(root, "node_modules"), "junction");
  mkdirSync(resolve(root, "packages/tooling/node_modules/@raceiq"), { recursive: true });
  symlinkSync(resolve(project, "packages/test-support"), resolve(root, "packages/tooling/node_modules/@raceiq/test-support"), "junction");
  const { put, git, snapshot, setRef } = tools(root);
  const run = (args: string[], range: Record<string, string | undefined> = {}) =>
    runNestedTurbo(root, ["test:unit", ...args], range);
  const selected = (range: Record<string, string | undefined> = {}) => {
    const result = run(["--affected", "--dry=json"], range);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const json = JSON.parse(result.stdout.toString()) as { tasks: Array<{ task: string; package: string }> };
    return { result, packages: json.tasks.filter((task) => task.task === "test:unit").map((task) => task.package).sort() };
  };
  return { root, put, git, snapshot, setRef, base, head, run, selected, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("generated suite inputs do not mutate inherited or other owner tasks", () => {
  const f = plainFixture();
  try {
    const config = JSON.parse(generateTurboInputs(f.root)) as { tasks: Record<string, { inputs: string[] }> };
    expect(config.tasks["test:unit"]!.inputs).toEqual(["test/**"]);
    expect(config.tasks["leaf#test:unit"]!.inputs).toContain("!test/integration.test.ts");
    expect(config.tasks["leaf#test:unit"]!.inputs).not.toContain("!$TURBO_ROOT$/packages/consumer/test/integration.test.ts");
    expect(config.tasks["leaf#test:integration"]!.inputs).toContain("!test/unit.test.ts");
    expect(config.tasks["consumer#test:unit"]!.inputs).not.toContain("!$TURBO_ROOT$/packages/leaf/test/integration.test.ts");
  } finally { f.cleanup(); }
});

test("generated suite inputs refuse to replace a qualified root task", () => {
  const f = plainFixture();
  try {
    f.put("turbo.json", JSON.stringify({ tasks: {
      "test:unit": { inputs: ["test/**"] },
      "test:integration": { inputs: ["test/**"] },
      "leaf#test:unit": { inputs: ["special/**"] },
    } }));
    expect(() => generateTurboInputs(f.root)).toThrow("cannot generate leaf#test:unit over an existing task");
  } finally { f.cleanup(); }
});

test("package task overrides retain generated suite isolation", () => {
  const f = plainFixture();
  try {
    f.put("packages/leaf/turbo.json", JSON.stringify({
      extends: ["//"],
      tasks: { "test:unit": { inputs: ["$TURBO_EXTENDS$", "extra/**"] } },
    }));
    f.put("packages/leaf/extra/data.txt", "package-specific input\n");
    const generated = JSON.parse(generateTurboInputs(f.root)) as { tasks: Record<string, { inputs: string[] }> };
    expect(generated.tasks["leaf#test:unit"]!.inputs).toContain("extra/**");
    expect(generated.tasks["leaf#test:unit"]!.inputs).toContain("!test/integration.test.ts");
  } finally { f.cleanup(); }
});

test("native defaults select committed leaf tests", () => {
  const f = fixture();
  try {
    expect(f.selected().packages).toEqual(["leaf"]);
  } finally { f.cleanup(); }
});

test("the surrounding CI push event does not change fixture selection", () => {
  const f = fixture();
  f.put(".git/push-event.json", JSON.stringify({ ref: "refs/heads/main", before: "1".repeat(40), after: "2".repeat(40), commits: [] }));
  const pushEvent = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "push",
    GITHUB_EVENT_PATH: resolve(f.root, ".git/push-event.json"),
    GITHUB_REF_NAME: "main",
    GITHUB_SHA: "2".repeat(40),
  };
  const original = Object.fromEntries(Object.keys(pushEvent).map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, pushEvent);
    expect(f.selected().packages).toEqual(["leaf"]);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    f.cleanup();
  }
});

test("unassigned tests fail closed before Turbo selection", () => {
  const f = fixture();
  try {
    for (const path of ["packages/leaf/test/unknown.test.ts", "apps/client/src/unowned.test.ts"]) {
      f.put(path, "// unassigned\n");
      const result = f.run(["--affected", "--dry=json"]);
      expect(result.exitCode, path).not.toBe(0);
      expect(result.stderr.toString()).toContain(path);
      rmSync(resolve(f.root, path));
    }
  } finally { f.cleanup(); }
});

test("workspace test discovery preserves browser specs and excluded fixture conventions", () => {
  const f = plainFixture();
  try {
    f.put("apps/client/package.json", JSON.stringify({ name: "client", scripts: { test: "bun test ./test" } }));
    f.put("apps/client/test/example.test.ts", "// client test\n");
    f.put("apps/client/src/example.spec.tsx", "// browser spec\n");
    f.put("apps/client/src/fixtures/.hidden.test.ts", "// fixture\n");
    f.put("packages/leaf/src/example.spec.ts", "// browser spec\n");
    f.put("packages/disabled/package.json", JSON.stringify({ name: "disabled", raceiq: { testOwner: false } }));
    f.put("packages/disabled/src/example.test.ts", "// disabled owner\n");
    f.put("packages/disabled/.hidden/example.test.ts", "// disabled owner\n");
    f.put("packages/leaf/src/fixtures/example.test.ts", "// fixture\n");
    f.put("packages/leaf/src/artifacts/example.test.tsx", "// artifact\n");
    expect(() => generateTurboInputs(f.root)).not.toThrow();
  } finally { f.cleanup(); }
});

test("another suite's owned test and manifest do not select unit", () => {
  const f = fixture();
  try {
    f.setRef("main", f.head);
    f.put("packages/leaf/test/integration.test.ts", "// changed integration\n");
    f.put("packages/leaf/test/integration-files.txt", "# changed\npackages/leaf/test/integration.test.ts\n");
    expect(f.selected().packages).toEqual([]);
  } finally { f.cleanup(); }
});

test("an unknown base ref selects full", () => {
  const f = fixture();
  try {
    for (const range of [{ TURBO_SCM_BASE: "missing", TURBO_SCM_HEAD: f.head }]) {
      const selection = f.selected(range);
      expect(selection.packages).toEqual(["client", "consumer", "downstream", "leaf", "unrelated"]);
      expect(selection.result.stderr.toString()).toContain("running full task selection");
    }
  } finally { f.cleanup(); }
});

test("shallow history selects full even when the range is available", () => {
  const f = fixture();
  try {
    f.put(".git/shallow", `${f.base}\n`);
    const available = f.selected({ TURBO_SCM_BASE: f.base, TURBO_SCM_HEAD: f.head });
    expect(available.packages).toEqual(["client", "consumer", "downstream", "leaf", "unrelated"]);
    expect(available.result.stderr.toString()).toContain("running full task selection");
  } finally { f.cleanup(); }
});

test("test helper changes stay local to their owner", () => {
  const f = fixture();
  try {
    f.setRef("main", f.head);
    f.put("packages/leaf/test/shared-helper.js", "export const helper = false;\n");
    expect(f.selected().packages).toEqual(["leaf"]);
  } finally { f.cleanup(); }
});
