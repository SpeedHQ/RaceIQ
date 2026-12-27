import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { ENGINEER_REPLAY_PRESETS, type LiveEngineerSessionReplayV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import {
  BASELINE_DIR,
  CAPABILITIES_FILE,
  FROZEN_PRESETS,
  buildCapabilitySnapshot,
  buildReplaySnapshots,
  replayFile,
  spokenFile,
} from "../../scripts/write-callout-baselines";

initGameAdapters();

const readBaseline = (name: string): unknown => JSON.parse(readFileSync(resolve(BASELINE_DIR, name), "utf8"));
/** Whole recordings take minutes, so only CI replays them; moments.test.ts covers callouts locally. */
const fullRecording = test.skipIf(!process.env.CI);
const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

function expectForzaPitAdvice(replay: LiveEngineerSessionReplayV1): void {
  const fuel = replay.annotations.filter((event) => event.stage === "trigger" && event.family === "Fuel");
  expect(fuel.map((event) => event.action)).toEqual(["fuel-low", "fuel-critical", "pit-this-lap", "pit-pit-pit"]);
  const pit = fuel[2]!;
  expect(replay.frames[pit.frameIndex]!.values["timing.lap-number"]).toBe(Number(replay.frames[pit.frameIndex - 1]!.values["timing.lap-number"]) + 1);
  expect(replay.annotations.some((event) => event.audioLineId === "pit-this-lap" && event.candidateId === pit.candidateId)).toBe(true);
  const urgent = fuel[3]!;
  const distance = Number(replay.frames[urgent.frameIndex]!.values["timing.distance-traveled"]);
  expect(distance).toBeGreaterThanOrEqual(10_800);
  expect(distance).toBeLessThan(11_000);
  expect(replay.annotations.some((event) => event.audioLineId === "pit-pit-pit" && event.candidateId === urgent.candidateId)).toBe(true);
}

function expectF1OpponentPace(replay: LiveEngineerSessionReplayV1): void {
  expect(replay.sourceCounts.packets).toBe(185507);
  expect(replay.frames.at(-1)?.sourceSequence).toBe(185506);
  expect(replay.sourceProfile.segmentCount).toBe(2);
  const pace = replay.annotations.filter((event) => event.stage === "callout" && event.family === "opponent-pace");
  expect(pace.length).toBeGreaterThan(0);
  for (const event of pace) {
    const candidate = replay.annotations.find((item) => item.stage === "candidate" && item.candidateId === event.candidateId);
    expect(candidate?.evidence.length).toBeGreaterThan(0);
    expect(replay.frames[event.frameIndex]!.sourceSequence).toBeGreaterThan(100);
  }
}

function expectRecordedRace(replay: LiveEngineerSessionReplayV1, game: string): void {
  expect(replay.gameId as string).toBe(game);
  const laps = new Set(replay.frames.map((frame) => frame.values["timing.lap-number"]).filter((lap) => typeof lap === "number"));
  expect(laps.size).toBeGreaterThanOrEqual(3);
  if (game === "fm-2023") expectForzaPitAdvice(replay);
  if (game === "f1-2025") expectF1OpponentPace(replay);
}

describe("callout baselines (pre-refactor behaviour)", () => {
  test("per-game capabilities and per-family gate ids (damage is any-of, all others all-of) match the pinned snapshot", () => {
    expect(roundTrip(buildCapabilitySnapshot())).toEqual(readBaseline(CAPABILITIES_FILE));
  });

  for (const preset of ENGINEER_REPLAY_PRESETS.filter(({ id }) => !FROZEN_PRESETS.has(id))) {
    fullRecording(`${preset.recordingGameId} ${preset.id}: replay emits the pinned trigger stream and the pinned spoken callout stream`, async () => {
      const snapshots = await buildReplaySnapshots(preset);
      expect(roundTrip(snapshots.spoken)).toEqual(readBaseline(spokenFile(preset.id)));
      expect(roundTrip(snapshots.events)).toEqual(readBaseline(replayFile(preset.id)));
      expectRecordedRace(snapshots.replay, preset.recordingGameId);
    }, 1_200_000);
  }

  fullRecording("ac-evo ac-evo-multi-lap: keeps every originally recorded call and adds only mid-lap pace", async () => {
    const preset = ENGINEER_REPLAY_PRESETS.find(({ id }) => id === "ac-evo-multi-lap")!;
    const snapshots = await buildReplaySnapshots(preset);
    expectRecordedRace(snapshots.replay, preset.recordingGameId);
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
      "You're one point seven seconds up on last lap.",
      "You're two tenths quicker than last lap.",
    ]);
  }, 1_200_000);
});
