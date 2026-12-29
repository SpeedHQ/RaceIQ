import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

export function runNestedTurbo(
  cwd: string,
  args: string[],
  overrides: Record<string, string | undefined> = {},
  raw = false,
) {
  // On GitHub Actions, Turbo takes its comparison commit from the workflow event, which the fixture repository does not contain.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:(?:__)?TURBO_|GITHUB_)/i.test(key)));
  const command = raw ? [resolve(cwd, "node_modules/turbo/bin/turbo"), "run"] : [resolve(cwd, "packages/tooling/test/run-turbo.ts")];
  const capture = mkdtempSync(resolve(tmpdir(), "raceiq-nested-turbo-"));
  try {
    // The launcher, npm shim, and Turbo all inherit these handles. Regular
    // files avoid relying on Windows pipe draining and EOF for nested runs.
    const stdout = resolve(capture, "stdout");
    const stderr = resolve(capture, "stderr");
    const result = Bun.spawnSync([process.execPath, ...command, ...args, "--no-update-notifier"], {
      cwd,
      env: { ...env, DO_NOT_TRACK: "1", TURBO_CACHE: "local:", TURBO_UI: "stream", ...overrides },
      stdout: Bun.file(stdout),
      stderr: Bun.file(stderr),
    });
    return { exitCode: result.exitCode, stdout: readFileSync(stdout), stderr: readFileSync(stderr) };
  } finally {
    rmSync(capture, { recursive: true, force: true });
  }
}
