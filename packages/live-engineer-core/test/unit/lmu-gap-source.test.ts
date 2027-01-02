import { describe, expect, test } from "bun:test";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
 import { GapTrendTracker } from "../../src/gap-trend";
import { RaceEventDetector } from "../../src/race-events/detector";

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

  test("reads the native negative gap to the car ahead", () => {
    const result = run((t) => [-(3 - 0.02 * t), 2]);
    expect(result?.ahead?.direction).toBe("closing");
    expect(result?.ahead?.gapS).toBeCloseTo(2.6, 3);
  });

  test.each([
    { sent: "Kevin Estre", spoken: "Kevin Estre" }, { sent: "Player", spoken: undefined }, { sent: "", spoken: undefined },
  ])("a gap call names a rival sent as '$sent' as $spoken", ({ sent, spoken }) => {
    const tracker = new GapTrendTracker();
    const detector = new RaceEventDetector({ allowUnsupportedGame: true });
    const payloads: unknown[] = [];
    for (let seconds = 1; seconds <= 60; seconds += 0.5) {
      const base = lmuTrafficFrame("race", seconds);
      const gapS = 4 - 0.03 * seconds;
      const changed = new Map<string, unknown>([
        ["motion.competitor.speed", [40, 40]], ["race.competitor.in-pits", [false, false]], ["race.competitor.driver-name", ["Me", sent]],
        ["timing.gap.car-ahead", -gapS], ["timing.competitor.estimated-time", [30, 30 + gapS]],
      ]);
      const kept = base.values.filter(({ semanticId }) => !changed.has(semanticId));
      const values = [...kept, ...[...changed].map(([id, value]) => resolved(id, value))];
      const input = { ...base, ids: values.map(({ semanticId }) => semanticId), values };
      const { events } = detector.detect(input, { gapTrend: tracker.feed(input, seconds * 1000) });
      payloads.push(...events.filter(({ eventKey }) => eventKey === "gap-ahead-closing").map(({ payload }) => payload.driverName));
    }
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toBe(spoken);
  });

  describe("opponent track cuts", () => {
    interface Step { lateral: number | null; speed?: number; pits?: boolean }
    const drive = (steps: readonly Step[], stepMs = 500): LiveGapTrendData | null => {
      const tracker = new GapTrendTracker();
      let result: LiveGapTrendData | null = null;
      steps.forEach(({ lateral, speed = 40, pits = false }, index) => {
        const base = lmuTrafficFrame("race", 1);
        const extra: [string, unknown][] = [
          ["motion.competitor.speed", [40, speed]], ["race.competitor.in-pits", [false, pits]],
          ["motion.competitor.path-lateral", [9, lateral]], ["motion.competitor.track-edge", [5, lateral === null ? null : Math.sign(lateral) * 5]],
        ];
        const replaced = new Set(extra.map(([id]) => id));
        const kept = base.ids.flatMap((id, slot) => replaced.has(id) ? [] : [[id, base.values[slot]!] as const]);
        result = tracker.feed({
          ...base, ids: [...kept.map(([id]) => id), ...extra.map(([id]) => id)],
          values: [...kept.map(([, value]) => value), ...extra.map(([id, value]) => resolved(id, value))],
        }, 1000 + index * stepMs);
      });
      return result;
    };

    test("counts an excursion past either edge that rejoins at speed, never the player", () => {
      const result = drive([{ lateral: 3 }, { lateral: 8 }, { lateral: 3 }, { lateral: -8 }, { lateral: -3 }]);
      expect(result?.riskTracked).toBe(true);
      expect(result?.riskyCars).toMatchObject([{ carId: "2", trackCutCount: 2, incidentCount: 0, driverName: "Stopped" }]);
    });

    test.each<{ name: string; steps: readonly Step[]; stepMs?: number }>([
      { name: "running wide with wheels on track", steps: [{ lateral: 3 }, { lateral: 6.5 }, { lateral: 3 }] },
      { name: "slowing off track", steps: [{ lateral: 3 }, { lateral: 8 }, { lateral: 8, speed: 5 }, { lateral: 3 }] },
      { name: "the pit lane", steps: [{ lateral: 12, pits: true }, { lateral: 12 }, { lateral: 3 }] },
      { name: "a long excursion", steps: [{ lateral: 8 }, { lateral: 8 }, { lateral: 3 }], stepMs: 5000 },
    ])("ignores $name", ({ steps, stepMs }) => {
      expect(drive(steps, stepMs)?.riskyCars).toEqual([]);
    });

    test("does not grade risk when the capture has no track edge", () => {
      expect(drive([{ lateral: null }, { lateral: null }])?.riskTracked).toBe(false);
    });
  });

  test("player in the pit lane blocks the trend", () => {
    expect(run((t) => [3 - 0.02 * t, 2], true)?.ahead?.direction).toBeNull();
  });

  test.each([
    { lateral: -4, edge: -6, side: "left" }, { lateral: 1, edge: 6, side: "centre" }, { lateral: 9, edge: 6, side: "right" }, { lateral: null, edge: null, side: null },
  ])("a stopped car $lateral m from the centre path is on the $side", ({ lateral, edge, side }) => {
    const entry = lmuTrafficFrame("race", 1);
    const extra = [resolved("motion.competitor.path-lateral", [0, lateral]), resolved("motion.competitor.track-edge", [6, edge])];
    const result = new GapTrendTracker().feed({ ...entry, ids: [...entry.ids, "motion.competitor.path-lateral", "motion.competitor.track-edge"], values: [...entry.values, ...extra] }, 1000);
    expect(result?.trafficAhead).toMatchObject([{ carId: "2", side }]);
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
      detector.detect(firstFrame, { gapTrend: firstGap });
      const secondFrame = lmuTrafficFrame(sessionType, 40);
      const secondGap = tracker.feed(secondFrame, 40000);
      const batch = detector.detect(secondFrame, { gapTrend: secondGap });
      expect(batch.events.some((event) => event.family === "Timings" && event.eventKey === "hazard-stopped-ahead"), sessionType).toBe(true);
    }
  });
});
