import { expect, test } from "bun:test";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");

/**
 * Legacy `.bin` recordings kept only for the tests already built on them. New recording fixtures are dump-mode
 * `.riqdump` files (`bun run fixtures:create`), which keep the raw game data the pipeline is tested against.
 * Shrink-only: adding an entry fails review; removing a recording requires deleting its entry.
 */
const LEGACY_BIN_RECORDINGS = [
  "packages/game-lmu/test/fixtures/laps/lmu-2026-09-19T20-09-44-686Z.bin.gz",
  "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz",
  "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-grid-2026-10-22.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ac-evo-tourist-2026-10-10.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ac-evo-unknown-track-session17.bin.gz",
  "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-28-56-651Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-55-22-777Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-59-28-972Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/acc-2026-04-12T21-16-07-841Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/acc-2026-04-12T21-44-38-899Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z/acc-2026-04-23T16-42-16-158Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ams2-invalid-finish-pit-timer-clear/ams2-invalid-finish-pit-timer-clear.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ams2-legacy-owned-offset.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ams2-qualifying.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ams2-race-pit-stop/ams2-race-pit-stop.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ams2-time-trial.bin.gz",
  "packages/test-fixtures/artifacts/sessions/ams2-weekend-sparse-qualifying.bin.gz",
  "packages/test-fixtures/artifacts/sessions/evo-inline-bootstrap.bin.gz",
  "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z/f1-2025-2026-04-22T11-42-43-029Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-53-00-102Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z/fm-2023-2026-04-09T21-55-03-186Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/fm-2023-2026-09-21T02-02-34-009Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/fm-2023-with-pitting/fm-2023-with-pitting.bin.gz",
  "packages/test-fixtures/artifacts/sessions/iracing-daytona-am-vantage-gt3-pit.bin.gz",
  "packages/test-fixtures/artifacts/sessions/iracing-road-america-gt3/iracing-road-america-gt3.bin.gz",
  "packages/test-fixtures/artifacts/sessions/lmu-2026-09-22T21-18-23-218Z/lmu-2026-09-22T21-18-23-218Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/lmu-2026-10-22T21-59-41-929Z/lmu-2026-10-22T21-59-41-929Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/lmu-spa-iron-lynx-gte.bin.gz",
  "packages/test-fixtures/artifacts/sessions/session-ac-evo-menu-exit-2026-04-23T18-11-48-959Z.bin.gz",
  "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz",
];

test("new recording fixtures are .riqdump; committed .bin recordings are only the legacy ledger", () => {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--", "*.bin", "*.bin.gz", "*.bin.part*", "*.bin.gz.part*"], { cwd: ROOT });
  expect(listed.exitCode).toBe(0);
  // Large fixtures are committed as `.partN` pieces of one recording.
  const committed = [...new Set(listed.stdout.toString().split("\0").filter(Boolean).map((path) => path.replace(/\.part\d+$/, "")))].sort();
  expect(committed).toEqual([...LEGACY_BIN_RECORDINGS].sort());
});
