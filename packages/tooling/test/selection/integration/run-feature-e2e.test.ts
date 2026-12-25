import { afterAll, describe, expect, test } from "bun:test";
import { evaluateReceipts, receiptFileName } from "@raceiq/tooling/ci/e2e-receipt";
import type { RunnerUnit } from "@raceiq/tooling/ci/e2e-runner-plan";
import { parseUnits, runFeatures } from "@raceiq/tooling/ci/run-feature-e2e";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const directory = mkdtempSync(resolve(tmpdir(), "raceiq-feature-runner-"));
const fake = join(directory, "playwright.js");
// Stands in for Playwright: `tunes` fails, `setups` hangs, every other project passes two tests.
writeFileSync(fake, `
const fs = require("node:fs");
if (process.argv.includes("--list")) process.exit(0);
const project = process.env.PLAYWRIGHT_PROJECTS;
if (project === "--project=setups") await Bun.sleep(60_000);
const failed = project === "--project=tunes";
fs.mkdirSync(require("node:path").dirname(process.env.E2E_REPORT_FILE), { recursive: true });
fs.writeFileSync(process.env.E2E_REPORT_FILE, JSON.stringify({ stats: { expected: failed ? 1 : 2, unexpected: failed ? 1 : 0, flaky: 0, skipped: 0 } }));
process.exit(failed ? 1 : 0);
`);
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const unit = (feature: string, timeLimitSeconds = 30): RunnerUnit =>
  ({ feature, part: 1, parts: 1, serverSet: "seeded", projects: [feature], files: [], timeLimitSeconds });
const run = (units: RunnerUnit[], ports: number[] = []) =>
  runFeatures({ units, directory, command: [process.execPath, fake], ports, portReleaseMs: 100 });

describe("feature runner", () => {
  test("continues after a failure and a timeout and writes a receipt for each feature", async () => {
    const units = [unit("tunes"), unit("setups", 1), unit("settings")];
    const receipts = await run(units);
    expect(receipts.map(({ feature, status, tests, passed }) => ({ feature, status, tests, passed }))).toEqual([
      { feature: "tunes", status: "failed", tests: 2, passed: 1 },
      { feature: "setups", status: "timed-out", tests: 0, passed: 0 },
      { feature: "settings", status: "passed", tests: 2, passed: 2 },
    ]);
    const stored = units.map((planned) => JSON.parse(readFileSync(join(directory, "test-results", "receipts", receiptFileName(planned)), "utf8")));
    expect(stored).toEqual(receipts);
  });

  test("does not start a feature while a server port is still in use", async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const receipts = await run([unit("settings")], [(server.address() as { port: number }).port]);
      expect(receipts.map(({ status }) => status)).toEqual(["not-started"]);
    } finally {
      server.close();
    }
  });

  test("a planned feature without a receipt is reported by name", async () => {
    await run([unit("settings")]);
    const missing = { ...unit("lap-replay"), part: 2, parts: 2 };
    const { problems, summary } = evaluateReceipts([unit("settings"), missing], join(directory, "test-results", "receipts"));
    expect(problems).toEqual(["lap-replay 2/2: no receipt"]);
    expect(summary).toHaveLength(1);
  });

  test("rejects a bare or unknown project before it can become a file filter", () => {
    for (const projects of [["--project=settings"], ["setting"], []]) {
      expect(() => parseUnits(JSON.stringify([{ ...unit("settings"), projects }]))).toThrow("E2E_UNITS");
    }
    expect(parseUnits(JSON.stringify([unit("settings")]))).toHaveLength(1);
  });
});
