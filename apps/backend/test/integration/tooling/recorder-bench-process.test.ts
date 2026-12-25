import { describe, expect, test } from "bun:test";
import { ProcessTreeSampler, readProcessOutput } from "../../benchmarks/recorder-bench-process";

describe("recorder process resources", () => {
  test("rejects missing sampling executables promptly", async () => {
    await expect(readProcessOutput("raceiq-nonexistent-process-sampler", [])).rejects.toThrow("Process sampling failed");
  }, 2_000);

  test("rejects failed sampling commands with stderr diagnostics", async () => {
    await expect(readProcessOutput(process.execPath, ["-e", 'console.error("sampling denied"); process.exit(7)']))
      .rejects.toThrow("sampling denied");
  });

  test("samples current-process resources using the native platform command", async () => {
    const sampler = new ProcessTreeSampler(process.pid, true);
    try {
      await sampler.start();
    } finally {
      const stats = await sampler.stop();
      expect(stats.peakRssBytes).toBeGreaterThan(0);
      expect(stats.cpuSeconds).toBeGreaterThanOrEqual(0);
    }
  }, 30_000);

  test("rejects unavailable initial root samples instead of reporting zero resources", async () => {
    const sampler = new ProcessTreeSampler(-1, true);
    await expect(sampler.mark()).rejects.toThrow("No process resource sample for root PID -1");
  });
});
