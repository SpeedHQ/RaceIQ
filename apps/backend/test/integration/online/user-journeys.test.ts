import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("every Online user journey works end to end against a real database, and its failures are reported", async () => {
  // The journeys open their own database and end by closing it, so they run in a child process.
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-online-journeys-"));
  try {
    const journeys = Bun.spawn([process.execPath, "--no-env-file", fileURLToPath(new URL("../../fixtures/online-user-journeys-smoke.ts", import.meta.url))], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "test", RACEIQ_TEST_MODE: "1", DATA_DIR: dataDir },
      stdout: "pipe", stderr: "pipe", timeout: 30_000,
    });
    const [exitCode, stdout, stderr] = await Promise.all([journeys.exited, new Response(journeys.stdout).text(), new Response(journeys.stderr).text()]);
    expect(exitCode, [stdout, stderr].join("\n")).toBe(0);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}, 40_000);
