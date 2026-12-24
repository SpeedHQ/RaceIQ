import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ENGINEER_REPLAY_PRESETS } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import {
  BASELINE_DIR,
  CAPABILITIES_FILE,
  FROZEN_PRESETS,
  buildCapabilitySnapshot,
  buildReplaySnapshots,
  replayFile,
  spokenFile,
} from "../../scripts/live-engineer/write-callout-baselines";

const readBaseline = (name: string): unknown => JSON.parse(readFileSync(resolve(BASELINE_DIR, name), "utf8"));
/** Whole recordings take minutes, so only CI replays them; moments.test.ts covers callouts locally. */
const fullRecording = test.skipIf(!process.env.CI);
const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("callout baselines (pre-refactor behaviour)", () => {
  test("per-game capabilities and per-family gate ids (damage is any-of, all others all-of) match the pinned snapshot", () => {
    expect(roundTrip(buildCapabilitySnapshot())).toEqual(readBaseline(CAPABILITIES_FILE));
  });

  for (const preset of ENGINEER_REPLAY_PRESETS.filter(({ id }) => !FROZEN_PRESETS.has(id))) {
    fullRecording(`${preset.recordingGameId} ${preset.id}: replay emits the pinned trigger stream and the pinned spoken callout stream`, async () => {
      const snapshots = await buildReplaySnapshots(preset);
      expect(roundTrip(snapshots.spoken)).toEqual(readBaseline(spokenFile(preset.id)));
      expect(roundTrip(snapshots.events)).toEqual(readBaseline(replayFile(preset.id)));
    }, 1_200_000);
  }

  fullRecording("ac-evo ac-evo-multi-lap: keeps every originally recorded call and adds only mid-lap pace", async () => {
    const preset = ENGINEER_REPLAY_PRESETS.find(({ id }) => id === "ac-evo-multi-lap")!;
    const snapshots = await buildReplaySnapshots(preset);
    const split = (snapshot: unknown) => {
      const { events, ...head } = roundTrip(snapshot) as { events: unknown[] };
      const isPace = (event: unknown) => JSON.stringify(event).includes("pace-update");
      return { original: { ...head, events: events.filter((event) => !isPace(event)) }, pace: events.filter(isPace) };
    };
    const events = split(snapshots.events);
    const spoken = split(snapshots.spoken);
    expect(spoken.original).toEqual(readBaseline(spokenFile(preset.id)) as typeof spoken.original);
    expect(events.original).toEqual(readBaseline(replayFile(preset.id)) as typeof events.original);
    expect(events.pace).toEqual([
      [7556, "LapTimes", "pace-update", { lap: 2, deltaMs: -1732 }],
      [13808, "LapTimes", "pace-update", { lap: 3, deltaMs: -188 }],
    ]);
    expect(spoken.pace.flatMap((row) => (row as unknown[])[1] === "callout" ? [(row as unknown[])[6]] : [])).toEqual([
      "You're one point seven seconds quicker than last lap.",
      "That's two tenths faster than last lap.",
    ]);
  }, 1_200_000);
});
