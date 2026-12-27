import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { runLiveEngineerSessionReplay } from "@raceiq/live-engineer-core/live-engineer-replay";
import { RaceEnginePolicy, policyFor } from "@raceiq/live-engineer-core/race-engineer/policy";
import { initServerGameAdapters } from "@raceiq/game-servers";
import { momentPackets } from "../../scripts/moment-snapshot";

initGameAdapters();
initServerGameAdapters();

const silencedPolicy: typeof policyFor = (game, spotterTiming) => {
  const policy = new RaceEnginePolicy(game, spotterTiming);
  const rules = policy.rules as Record<string, { speak: boolean }>;
  for (const key of Object.keys(rules)) rules[key] = { ...rules[key]!, speak: false };
  return policy;
};

const triggerRows = (packets: ReturnType<typeof momentPackets>, policyFactory?: typeof policyFor) => {
  const replay = runLiveEngineerSessionReplay({
    session: { id: 0, gameId: "ac-evo", trackId: packets[0]?.trackId, carId: packets[0]?.carId },
    packets,
    laps: [],
    compactTimeline: true,
    sourceProfile: { gameId: "ac-evo", captureKind: "recording", limitations: [], retainedPrefix: true, nativeSessionInfo: false, sourceClockCaptured: true, segmentCount: 1 },
    policyFactory,
  } as never);
  return replay.annotations.filter((annotation) => annotation.stage === "trigger").map((annotation) => [replay.frames[annotation.frameIndex]!.sourceSequence, annotation.family, annotation.action, annotation.payload]);
};

describe("race events are independent of the Race Engineer policy", () => {
  for (const name of ["crash-ahead", "closing-on-car-ahead", "race-finish", "fuel-to-finish"]) {
    test(`${name}: silencing every rule leaves the race-event stream unchanged`, () => {
      const packets = momentPackets(name);
      const speaking = triggerRows(packets);
      expect(speaking.length).toBeGreaterThan(0);
      expect(triggerRows(packets, silencedPolicy)).toEqual(speaking);
    });
  }
});
