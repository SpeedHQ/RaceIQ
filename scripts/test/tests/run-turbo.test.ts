import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { runNestedTurbo } from "../fixtures/nested-turbo";

const cwd = resolve(import.meta.dir, "../../..");

test("screenshot render failure is unavailable comparison evidence", () => {
  const workflowOps = resolve(import.meta.dir, "../../ci/workflow-ops.ts");
  const result = Bun.spawnSync([process.execPath, workflowOps, "fail-render"], {
    cwd: resolve(import.meta.dir, "../../.."),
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
    cwd: resolve(import.meta.dir, "../../.."),
    env: { ...process.env, CURRENT_STATUS: "success", BASE_STATUS: "success" },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
});

test.each(["empty", "unavailable", "equal"])("%s SCM range selects full requested graph", (rangeKind) => {
  const ref = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd, stdout: "pipe" });
  expect(ref.exitCode).toBe(0);
  const commit = ref.stdout.toString().trim();
  const range = rangeKind === "empty"
    ? { TURBO_SCM_BASE: "", TURBO_SCM_HEAD: "" }
    : rangeKind === "unavailable"
      ? { TURBO_SCM_BASE: "missing-base", TURBO_SCM_HEAD: "missing-head" }
      : { TURBO_SCM_BASE: commit, TURBO_SCM_HEAD: commit };
  const tasks = ["test:unit", "test:tooling", "test:integration", "lint", "typecheck"];
  const result = runNestedTurbo(cwd, [...tasks, "--affected", "--dry=json"], range);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(result.stderr.toString()).toContain("running full task selection");
  const selection = JSON.parse(result.stdout.toString()) as { packages: string[]; tasks: Array<{ task: string }> };
  expect(selection.packages.length).toBeGreaterThan(0);
  for (const task of tasks) {
    expect(selection.tasks.some((selected) => selected.task === task), `${task} must be executable`).toBe(true);
  }
}, 120_000);

test("distinct valid SCM refs retain raw Turbo affected selection", () => {
  const refs = Bun.spawnSync(["git", "rev-list", "--max-count=2", "HEAD"], { cwd, stdout: "pipe" });
  expect(refs.exitCode).toBe(0);
  const [head, base] = refs.stdout.toString().trim().split(/\r?\n/);
  expect(base).toBeDefined();
  const env = { TURBO_SCM_BASE: base, TURBO_SCM_HEAD: head };
  const args = ["lint", "typecheck", "--affected", "--dry=json"];
  const runner = runNestedTurbo(cwd, args, env);
  expect(runner.exitCode, runner.stderr.toString()).toBe(0);
  const tasks = (output: string) => {
    const selection = JSON.parse(output) as { tasks: Array<{ task: string; package: string }> };
    return selection.tasks.map(({ task, package: packageName }) => `${packageName}#${task}`).sort();
  };
  const shallow = Bun.spawnSync(["git", "rev-parse", "--is-shallow-repository"], { cwd, stdout: "pipe" });
  const commonHistory = Bun.spawnSync(["git", "merge-base", base!, head!], { cwd, stdout: "ignore", stderr: "ignore" }).exitCode === 0;
  if (shallow.stdout.toString().trim() !== "false" || !commonHistory) {
    expect(runner.stderr.toString()).toContain("running full task selection");
    const full = runNestedTurbo(cwd, ["lint", "typecheck", "--dry=json"], env, true);
    expect(full.exitCode, full.stderr.toString()).toBe(0);
    expect(tasks(runner.stdout.toString())).toEqual(tasks(full.stdout.toString()));
  } else {
    const raw = runNestedTurbo(cwd, args, env, true);
    expect(raw.exitCode, raw.stderr.toString()).toBe(0);
    expect(tasks(runner.stdout.toString())).toEqual(tasks(raw.stdout.toString()));
  }
});
