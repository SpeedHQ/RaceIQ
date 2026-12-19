import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ENGINEER_REPLAY_PRESETS } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import {
  BASELINE_DIR,
  CAPABILITIES_FILE,
  buildCapabilitySnapshot,
  buildReplaySnapshot,
  replayFile,
} from "../../scripts/live-engineer/write-callout-baselines";

const readBaseline = (name: string): unknown => JSON.parse(readFileSync(resolve(BASELINE_DIR, name), "utf8"));
const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("callout baselines (pre-refactor behaviour)", () => {
  test("per-game capabilities and per-family gate ids (damage is any-of, all others all-of) match the pinned snapshot", () => {
    expect(roundTrip(buildCapabilitySnapshot())).toEqual(readBaseline(CAPABILITIES_FILE));
  });

  for (const preset of ENGINEER_REPLAY_PRESETS) {
    test(`${preset.recordingGameId} ${preset.id}: replay emits exactly the pinned ordered (sequence, family, eventKey, payload) trigger stream`, async () => {
      expect(roundTrip(await buildReplaySnapshot(preset))).toEqual(readBaseline(replayFile(preset.id)));
    }, 600_000);
  }
});
