import { expect, test } from "bun:test";
import { resolve } from "node:path";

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
