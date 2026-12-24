import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { runPowerShellScript } from "@raceiq/runtime-config/platform/shell";

const SCRIPT = resolve(import.meta.dir, "../../../runtime/platform/credstore.ps1");
const run = (...args: string[]) => runPowerShellScript(SCRIPT, args, 20_000);

describe.skipIf(process.platform !== "win32")("credstore.ps1", () => {
  test("round-trips a secret and treats a missing one as empty", () => {
    const target = `RaceIQ-test:${randomUUID()}`;
    try {
      run("write", target, "sk-or-v1-example");
      expect(run("read", target)).toBe("sk-or-v1-example");
    } finally {
      run("delete", target);
    }
    expect(run("read", target)).toBe("");
    expect(() => run("delete", target)).not.toThrow();
  }, 60_000);

  test("fails when Windows rejects the write", () => {
    const largerThanWindowsAllows = "x".repeat(4000);
    expect(() => run("write", `RaceIQ-test:${randomUUID()}`, largerThanWindowsAllows)).toThrow();
  }, 60_000);
});
