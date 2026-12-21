import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { ENGINEER_REPLAY_PRESETS } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { runLiveEngineerSessionReplay } from "@raceiq/live-engineer-core/live-engineer-replay";
import { RaceEnginePolicy, policyFor } from "@raceiq/live-engineer-core/race-engineer/policy";
import { readRecordedTelemetry } from "../../src/session-capture/replay-packets";
import { initServerGameAdapters } from "../../src/games/init";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");

const silencedPolicy: typeof policyFor = (game, spotterTiming) => {
  const policy = new RaceEnginePolicy(game, spotterTiming);
  const rules = policy.rules as Record<string, { speak: boolean }>;
  for (const key of Object.keys(rules)) rules[key] = { ...rules[key]!, speak: false };
  return policy;
};

const replayWith = (preset: (typeof ENGINEER_REPLAY_PRESETS)[number], policyFactory?: typeof policyFor) => {
  const { packets } = readRecordedTelemetry(preset.recordingGameId, resolve(REPO_ROOT, preset.recordingBin));
  return runLiveEngineerSessionReplay({
    session: { id: 0, gameId: preset.recordingGameId, trackId: packets[0]?.trackId, carId: packets[0]?.carId },
    packets,
    laps: [],
    compactTimeline: true,
    scenario: preset.backendScenario === "recorded-multi-lap" ? undefined : preset.backendScenario,
    sourceProfile: { gameId: preset.recordingGameId, captureKind: "recording", limitations: [], retainedPrefix: true, nativeSessionInfo: false, sourceClockCaptured: true, segmentCount: 1 },
    policyFactory,
  } as never);
};

const triggerRows = (replay: ReturnType<typeof replayWith>) =>
  replay.annotations.filter((annotation) => annotation.stage === "trigger").map((annotation) => [replay.frames[annotation.frameIndex]!.sourceSequence, annotation.family, annotation.action, annotation.payload]);

describe("race events are independent of the Race Engineer policy", () => {
  initServerGameAdapters();
  for (const preset of ENGINEER_REPLAY_PRESETS) {
    test(`${preset.id}: silencing every rule leaves the race-event stream unchanged`, () => {
      const speaking = replayWith(preset);
      const silent = replayWith(preset, silencedPolicy);
      expect(triggerRows(speaking).length).toBeGreaterThan(0);
      expect(triggerRows(silent)).toEqual(triggerRows(speaking));
    }, 600_000);
  }
});
