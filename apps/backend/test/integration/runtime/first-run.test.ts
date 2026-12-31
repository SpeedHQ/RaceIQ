import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BOOT = Bun.resolveSync("../../../src/runtime/boot", import.meta.dir);
const SETTINGS = Bun.resolveSync("@raceiq/runtime-config/settings", import.meta.dir);
let dataDir = "";

afterEach(() => { rmSync(dataDir, { recursive: true, force: true }); });

function startsAsFirstRun(): boolean {
  const script = `import ${JSON.stringify(BOOT)}; import { isFirstRun, loadSettings } from ${JSON.stringify(SETTINGS)}; loadSettings(); console.log("first run: " + isFirstRun()); process.exit(0);`;
  const { stdout, stderr } = Bun.spawnSync([process.execPath, "-e", script], { env: { ...process.env, DATA_DIR: dataDir } });
  const answer = /first run: (true|false)/.exec(stdout.toString())?.[1];
  if (!answer) throw new Error(stderr.toString());
  return answer === "true";
}

test("a new install is a first run even though loading the server writes default settings", () => {
  dataDir = mkdtempSync(join(tmpdir(), "raceiq-first-run-"));
  expect(startsAsFirstRun()).toBe(true);
  expect(startsAsFirstRun()).toBe(false);
}, 60_000);
