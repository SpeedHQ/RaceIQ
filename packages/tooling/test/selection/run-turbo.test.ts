import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

test("screenshot render failure is unavailable comparison evidence", () => {
  const workflowOps = resolve(import.meta.dir, "../../ci/workflow-ops.ts");
  const result = Bun.spawnSync([process.execPath, workflowOps, "fail-render"], {
    cwd: resolve(import.meta.dir, "../../../.."),
    env: { ...process.env, CURRENT_STATUS: "success", BASE_STATUS: "failure" },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("comparison unavailable");
});

test("complete screenshot render remains available for comparison", () => {
  const workflowOps = resolve(import.meta.dir, "../../ci/workflow-ops.ts");
  const result = Bun.spawnSync([process.execPath, workflowOps, "fail-render"], {
    cwd: resolve(import.meta.dir, "../../../.."),
    env: { ...process.env, CURRENT_STATUS: "success", BASE_STATUS: "success" },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
});

describe("suite runs", () => {
  const project = resolve(import.meta.dir, "../../../..");
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(?:CI$|GIT_|GITHUB_|TURBO_|RACEIQ_|BUN_OPTIONS$|NODE_OPTIONS$)/i.test(key)),
  );
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

  // Records what the launcher passes to Turbo and leaves the run summary the test asks for.
  const fakeTurbo = `const fs = require("node:fs");
fs.writeFileSync("turbo-call.json", JSON.stringify({ args: process.argv.slice(2), env: process.env }));
if (fs.existsSync("next-summary.json")) {
  fs.mkdirSync(".turbo/runs", { recursive: true });
  fs.copyFileSync("next-summary.json", ".turbo/runs/run.json");
}
process.exit(Number(process.env.FAKE_TURBO_EXIT || 0));
`;

  function workspace() {
    const root = mkdtempSync(resolve(tmpdir(), "run-turbo-"));
    roots.push(root);
    const put = (path: string, data: string) => {
      mkdirSync(dirname(resolve(root, path)), { recursive: true });
      writeFileSync(resolve(root, path), data);
    };
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(
        ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", ...args],
        { cwd: root, env: inheritedEnv, stdout: "pipe", stderr: "pipe" },
      );
      if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
      return result.stdout.toString().trim();
    };
    put(".gitignore", "node_modules\n.turbo\nturbo-call.json\nnext-summary.json\nstep-summary.md\n");
    put("package.json", JSON.stringify({ name: "fixture", private: true, workspaces: ["apps/*", "packages/*"] }));
    put("turbo.json", JSON.stringify({ tasks: { "test:unit": { inputs: ["test/**"] } } }));
    put("apps/client/package.json", JSON.stringify({ name: "client" }));
    put("packages/leaf/package.json", JSON.stringify({ name: "leaf", scripts: { "test:unit": "true" } }));
    put("packages/leaf/test/unit-files.txt", "packages/leaf/test/one.test.ts\npackages/leaf/test/two.test.ts\n");
    put("packages/leaf/test/one.test.ts", "// one\n");
    put("packages/leaf/test/two.test.ts", "// two\n");
    for (const file of ["run-turbo", "owners", "check-shards", "list-test-files", "turbo-inputs", "import-graph"]) {
      mkdirSync(resolve(root, "packages/tooling/test"), { recursive: true });
      copyFileSync(resolve(project, `packages/tooling/test/${file}.ts`), resolve(root, `packages/tooling/test/${file}.ts`));
    }
    mkdirSync(resolve(root, "packages/tooling/node_modules/@raceiq"), { recursive: true });
    symlinkSync(resolve(project, "packages/test-support"), resolve(root, "packages/tooling/node_modules/@raceiq/test-support"), "junction");
    put("node_modules/turbo/bin/turbo", fakeTurbo);
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
    const run = (args: string[], env: Record<string, string> = {}) => {
      rmSync(resolve(root, "turbo-call.json"), { force: true });
      const result = Bun.spawnSync([process.execPath, "packages/tooling/test/run-turbo.ts", "test:unit", ...args], {
        cwd: root, env: { ...inheritedEnv, ...env }, stdout: "pipe", stderr: "pipe",
      });
      const call = resolve(root, "turbo-call.json");
      return {
        exitCode: result.exitCode,
        stderr: result.stderr.toString(),
        turbo: existsSync(call) ? JSON.parse(readFileSync(call, "utf8")) as { args: string[]; env: Record<string, string> } : undefined,
      };
    };
    return { root, put, run };
  }

  test("a local affected run narrows files and puts the selection in the cache key", () => {
    const { put, run } = workspace();
    put("packages/leaf/test/one.test.ts", "// changed\n");
    const { exitCode, stderr, turbo } = run(["--affected"]);
    expect(exitCode, stderr).toBe(0);
    expect(turbo!.args).toContain("--affected");
    expect(turbo!.env.RACEIQ_TEST_SELECTION).toBeString();
    expect(turbo!.env.RACEIQ_TEST_SELECTION_DIGEST).toMatch(/^[0-9a-f]{64}$/);
  });

  test("CI runs affected packages whole, even with an inherited selection", () => {
    const { put, run } = workspace();
    put("packages/leaf/test/one.test.ts", "// changed\n");
    const { exitCode, stderr, turbo } = run(["--affected"], {
      CI: "true", RACEIQ_TEST_SELECTION: "stale.json", RACEIQ_TEST_SELECTION_DIGEST: "stale",
    });
    expect(exitCode, stderr).toBe(0);
    expect(turbo!.args).toContain("--affected");
    expect(Object.keys(turbo!.env).filter((key) => key.startsWith("RACEIQ_TEST_SELECTION"))).toEqual([]);
  });

  test("an empty affected range starts no tests in CI or locally", () => {
    const { run } = workspace();
    const environments: Array<Record<string, string>> = [{}, { CI: "true" }];
    for (const env of environments) {
      const { exitCode, stderr, turbo } = run(["--affected"], env);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toContain("running zero test files");
      expect(turbo).toBeUndefined();
    }
  });

  test("fixtures from a local checkout bypass the cache in CI, also when the run is already forced", () => {
    const { root, run } = workspace();
    const { exitCode, stderr, turbo } = run(["--force"], { CI: "true", RACEIQ_FIXTURES_DIR: root });
    expect(exitCode, stderr).toBe(0);
    expect(turbo!.args.filter((arg) => arg === "--force" || arg === "--no-cache")).toEqual(["--force", "--no-cache"]);
  });

  const summary = JSON.stringify({ tasks: [
    { task: "transit", command: "<NONEXISTENT>", hash: "aaaa", cache: { status: "MISS", timeSaved: 0 } },
    { task: "test:unit", command: "true", hash: "bbbb", cache: { status: "HIT", timeSaved: 90_000 } },
    { task: "test:unit", command: "true", hash: "cccc", cache: { status: "MISS", timeSaved: 0 } },
  ] });

  test("a passing CI run reports reuse and keeps only the cache entries it used", () => {
    const { root, put, run } = workspace();
    put("next-summary.json", summary);
    for (const file of ["bbbb.tar.zst", "bbbb-meta.json", "cccc.tar.zst", "dddd.tar.zst", "dddd-meta.json"]) put(`.turbo/cache/${file}`, "");
    const { exitCode, stderr } = run([], { CI: "true", GITHUB_STEP_SUMMARY: resolve(root, "step-summary.md") });
    expect(exitCode, stderr).toBe(0);
    expect(readFileSync(resolve(root, "step-summary.md"), "utf8")).toContain("1 cached, 1 executed, 1.5 minutes");
    expect(readdirSync(resolve(root, ".turbo/cache")).sort()).toEqual(["bbbb-meta.json", "bbbb.tar.zst", "cccc.tar.zst"]);
  });

  test("a failing CI run keeps its exit code and the whole cache, with or without a run summary", () => {
    const { root, put, run } = workspace();
    const env = { CI: "true", GITHUB_STEP_SUMMARY: resolve(root, "step-summary.md"), FAKE_TURBO_EXIT: "3" };
    put(".turbo/cache/dddd.tar.zst", "");
    expect(run([], env).exitCode).toBe(3);
    put("next-summary.json", summary);
    expect(run([], env).exitCode).toBe(3);
    expect(readFileSync(resolve(root, "step-summary.md"), "utf8")).toContain("1 cached, 1 executed");
    expect(readdirSync(resolve(root, ".turbo/cache"))).toEqual(["dddd.tar.zst"]);
  });
});
