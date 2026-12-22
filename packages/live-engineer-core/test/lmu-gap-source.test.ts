import { describe, expect, test } from "bun:test";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
 import { GapTrendTracker } from "../src/gap-trend";
import { RaceEventDetector } from "../src/race-events/detector";

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "test", limitations: [],
});

const frame = (seconds: number, ahead: number, behind: number, onPitRoad: boolean): LiveResolvedSemanticFrame => {
  const entries: [string, unknown][] = [
    ["race.on-pit-road", onPitRoad], ["timing.last-lap", 100], ["timing.gap.car-ahead", ahead], ["timing.gap.car-behind", behind],
  ];
  return {
    simulator: "lmu", sessionId: 1, streamId: "s", sequence: Math.round(seconds * 10),
    observedAt: { domain: "session", milliseconds: seconds * 1000 },
    ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
  };
};

const lmuTrafficFrame = (sessionType: string, sequence: number): LiveResolvedSemanticFrame => {
  const entries: [string, unknown][] = [
    ["session.session-type", sessionType],
    ["race.on-pit-road", false],
    ["motion.speed", 40],
    ["motion.position-x", 0],
    ["motion.position-z", 0],
    ["motion.yaw", 0],
    ["identity.player-car-index", 1],
    ["race.competitor.car-index", [1, 2]],
    ["motion.competitor.position-x", [0, 0]],
    ["motion.competitor.position-z", [0, 50]],
    ["motion.competitor.speed", [40, 0]],
    ["timing.last-lap", 90],
    ["timing.gap.car-ahead", 2],
    ["timing.gap.car-behind", 0],
    ["race.competitor.position", [1, 2]],
    ["race.competitor.driver-name", ["Player", "Stopped"]],
    ["race.competitor.car-class-id", ["GT3", "GT3"]],
    ["timing.competitor.last-lap-time", [90, 0]],
    ["timing.competitor.best-lap-time", [90, 0]],
  ];
  return {
    simulator: "lmu", sessionId: 1, streamId: `lmu-${sessionType}`, sequence,
    observedAt: { domain: "session", milliseconds: sequence * 1000 },
    ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
  };
};

const run = (gapAt: (t: number) => [number, number], onPitRoad = false): LiveGapTrendData | null => {
  const tracker = new GapTrendTracker();
  let result: LiveGapTrendData | null = null;
  for (let t = 0; t <= 20; t += 0.5) {
    const [ahead, behind] = gapAt(t);
    result = tracker.feed(frame(t, ahead, behind, onPitRoad), t * 1000);
  }
  return result;
};

describe("LMU native gap trend", () => {
  test("closing ahead and growing behind read from native seconds gaps", () => {
    const result = run((t) => [3 - 0.02 * t, 2 + 0.02 * t]);
    expect(result?.state).toBe("live");
    expect(result?.ahead?.direction).toBe("closing");
    expect(result?.ahead?.closingSPerS).toBeCloseTo(0.02, 4);
    expect(result?.ahead?.closingSPerLap).toBeCloseTo(2, 3);
    expect(result?.behind?.direction).toBe("opening");
    expect(result?.carsAhead.length).toBe(1);
    expect(result?.carsAhead[0]?.gapS).toBeCloseTo(2.6, 3);
  });

  test("steady gap reads stable and a non-positive gap reads no neighbour", () => {
    expect(run(() => [2, 2])?.ahead?.direction).toBe("stable");
    const none = run(() => [0, -1]);
    expect(none?.ahead).toBeNull();
    expect(none?.behind).toBeNull();
  });

  test("player in the pit lane blocks the trend", () => {
    expect(run((t) => [3 - 0.02 * t, 2], true)?.ahead?.direction).toBeNull();
  });

  test("derives stopped cars ahead from LMU positions for hazard callouts", () => {
    const result = new GapTrendTracker().feed(lmuTrafficFrame("practice-1", 1), 1000);
    expect(result?.trafficAhead).toMatchObject([{ carId: "2", kind: "stopped", speedMps: 0 }]);
    expect(result?.trafficAhead[0]?.distanceM).toBeCloseTo(50, 6);
    expect(result?.carsCloseAhead).toBe(1);
  });

  test.each([
    { name: "a car in the pits", id: "race.competitor.in-pits", value: [false, true], hazards: 0 },
    { name: "a car stopped on track", id: "race.competitor.in-pits", value: [false, false], hazards: 1 },
    { name: "a car with unknown pit state", id: "race.competitor.in-pits", value: [false, null], hazards: 1 },
    { name: "a car with unknown speed", id: "motion.competitor.speed", value: [40, null], hazards: 0 },
  ])("counts $name as $hazards hazard", ({ id, value, hazards }) => {
    const entry = lmuTrafficFrame("race", 1);
    const result = new GapTrendTracker().feed({
      ...entry, ids: [...entry.ids.filter((candidate) => candidate !== id), id],
      values: [...entry.values.filter((candidate) => candidate.semanticId !== id), resolved(id, value)],
    }, 1000);
    expect(result?.trafficAhead).toHaveLength(hazards);
    expect(result?.carsCloseAhead).toBe(hazards);
  });

  test("hazards emit for LMU practice, qualifying and race sessions", () => {
    for (const sessionType of ["practice-1", "practice-2", "qualifying", "race"]) {
      const tracker = new GapTrendTracker();
      const detector = new RaceEventDetector({ allowUnsupportedGame: true });
      const firstFrame = lmuTrafficFrame(sessionType, 1);
      const firstGap = tracker.feed(firstFrame, 1000);
      detector.detect(firstFrame, undefined, firstGap);
      const secondFrame = lmuTrafficFrame(sessionType, 40);
      const secondGap = tracker.feed(secondFrame, 40000);
      const batch = detector.detect(secondFrame, undefined, secondGap);
      expect(batch.events.some((event) => event.family === "Timings" && event.eventKey === "hazard-stopped-ahead"), sessionType).toBe(true);
    }
  });
});
